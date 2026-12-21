import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { readCoreConfig } from '../src/config.ts';
import { startCore, type Vigil } from './helpers.ts';

async function status(core: Vigil) {
  for (let i = 0; i < 100; i++) {
    const { tailscale } = await core.read('GetCoreInfo');
    if (tailscale?.state !== 'starting') return tailscale;
    await delay(50);
  }
  assert.fail('Serve is still starting');
}

test('Serve is opt-in, defaults to loopback and validates its port and sidecar origin', (t) => {
  const original = process.env;
  t.after(() => {
    process.env = original;
  });
  process.env = {};
  assert.equal(readCoreConfig().bind, '0.0.0.0');
  assert.equal(readCoreConfig().tailscale_serve, 'off');
  for (const invalid of ['0', '65536', 'on', '-1', '443.5', '443 --bg']) {
    process.env.VIGIL_TAILSCALE_SERVE = invalid;
    assert.throws(() => readCoreConfig(), /VIGIL_TAILSCALE_SERVE/);
  }
  process.env.VIGIL_TAILSCALE_SERVE = '443';
  assert.equal(readCoreConfig().bind, '127.0.0.1');
  process.env.VIGIL_TAILSCALE_SERVE = 'sidecar';
  for (const invalid of ['https://vigil.test.ts.net.example.org', 'http://vigil.test.ts.net', 'https://other.invalid']) {
    process.env.VIGIL_PUBLIC_URL = invalid;
    assert.throws(() => readCoreConfig(), /VIGIL_PUBLIC_URL/);
  }
  process.env.VIGIL_PUBLIC_URL = 'https://vigil.test.ts.net';
  assert.equal(readCoreConfig().tailscale_serve, 'sidecar');
});

test('Core owns only its foreground Serve session and shows the announced private URL only to admins', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'vigil-serve-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cli = join(dir, 'tailscale');
  writeFileSync(
    cli,
    `#!/bin/sh
if [ "$2" = status ]; then echo '{}'; exit 0; fi
echo "$@" > "${dir}/args"
echo "https://login.example.org/private"
echo "https://wrong.test.ts.net:9999/"
echo "https://vigil.test.ts.net:9443/"
trap 'touch "${dir}/stopped"; exit 0' TERM
while true; do sleep 0.05; done
`,
    { mode: 0o700 },
  );
  const env = { PATH: dir + ':/usr/bin:/bin', VIGIL_TAILSCALE_SERVE: '9443', VIGIL_TRUSTED_PROXIES: '' };
  const core = await startCore({ env, approveSignUps: true });
  try {
    assert.deepEqual(await status(core), { state: 'ready', url: 'https://vigil.test.ts.net:9443' });
    assert.equal(readFileSync(join(dir, 'args'), 'utf8').trim(), 'serve --https=9443 ' + core.url);
    assert.doesNotMatch(core.output(), /login\.example\.org/i);
    const other = await core.as('reader', 'reader-password-1');
    assert.equal((await other.read('GetCoreInfo')).tailscale, undefined);
    // Serve reaches Core from 127.0.0.1. With no VIGIL_TRUSTED_PROXIES, Core still reads each client's
    // address from the header Serve sets, and says so when it starts
    assert.match(core.output(), /Tailscale Serve reaches Core over loopback: loopback is a trusted proxy/);
    const seen = (ip: string) =>
      core
        .fetch('/api/v1/GetSecurityPolicy', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
          body: '{}',
        })
        .then((r) => r.json() as Promise<{ your_address: string; trusted_proxies: boolean }>);
    const first = await seen('100.64.0.7');
    assert.deepEqual([first.your_address, first.trusted_proxies], ['100.64.0.7', true]);
    assert.equal((await seen('fd7a:115c:a1e0::7')).your_address, 'fd7a:115c:a1e0::7');
    // ...so five wrong passwords from one tailnet device keep that device out of the account, and nobody else
    const signIn = (ip: string, password: string) =>
      fetch(core.url + '/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
        body: JSON.stringify({ username: 'reader', password }),
      }).then((r) => r.status);
    for (let i = 0; i < 5; i++) assert.equal(await signIn('100.64.0.7', 'wrong-' + i), 401);
    assert.equal(await signIn('100.64.0.7', 'reader-password-1'), 429);
    assert.equal(await signIn('100.64.0.8', 'reader-password-1'), 200);
  } finally {
    await core.stop();
  }
  for (let i = 0; i < 50 && !existsSync(join(dir, 'stopped')); i++) await delay(50);
  assert.ok(existsSync(join(dir, 'stopped')));
  writeFileSync(
    cli,
    `#!/bin/sh
if [ "$2" = status ]; then echo '{"Foreground":{"another":{"TCP":{"9443":{"HTTPS":true}}}}}'; exit 0; fi
touch "${dir}/overwritten"
`,
  );
  const busy = await startCore({ env });
  try {
    assert.deepEqual(await status(busy), { state: 'failed' });
    assert.ok(!existsSync(join(dir, 'overwritten')));
  } finally {
    await busy.stop();
  }
});

test('Core stays available when the CLI is missing', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'vigil-no-serve-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const core = await startCore({ env: { PATH: dir, VIGIL_TAILSCALE_SERVE: '443' } });
  try {
    assert.deepEqual(await status(core), { state: 'missing' });
  } finally {
    await core.stop();
  }
});

test('a Core that starts no Serve believes no forwarded address unless it is told which proxy to trust', async () => {
  const address = (core: Vigil) =>
    core
      .fetch('/api/v1/GetSecurityPolicy', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '100.64.0.7' },
        body: '{}',
      })
      .then((r) => r.json() as Promise<{ your_address: string; trusted_proxies: boolean }>);
  const plain = await startCore({ env: { VIGIL_TRUSTED_PROXIES: '', VIGIL_LOCAL_AGENT: 'false' } });
  try {
    const seen = await address(plain);
    assert.deepEqual([seen.your_address, seen.trusted_proxies], ['127.0.0.1', false]);
    assert.ok(!plain.output().includes('trusted proxy'));
  } finally {
    await plain.stop();
  }
});
