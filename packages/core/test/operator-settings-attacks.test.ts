/**
 * Operator settings, attacked: the sign-up door, the password minimum, reset-password, *_FILE secrets, frame origins,
 * /metrics and /schema/vigil.json. Against real Cores; no Docker container is made (VIGIL_LOCAL_AGENT=false), nothing
 * leaves the machine.
 *
 *   VIGIL_TEST_PORT_BASE=23200 VIGIL_TEST_PORT_COUNT=50 VIGIL_TEST_DATA_PREFIX=/tmp/vigil-sf14- \
 *     node --test --test-concurrency=1 packages/core/test/operator-settings-attacks.test.ts
 */
import { fileURLToPath } from 'node:url';
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startCore, type Vigil } from './helpers.ts';
import { parseFrameAncestors } from '../src/config.ts';
import { envOrFile, prefixedWithFiles } from '@vigil/shared/node/env';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));

let a: Vigil;
before(async () => {
  a = await startCore({
    port: 23205,
    env: {
      VIGIL_LOCAL_AGENT: 'false',
      VIGIL_SIGN_UPS: 'off',
      VIGIL_METRICS_TOKEN: 'sr14b-metrics-token-0123456789',
      VIGIL_PASSWORD_MIN_LENGTH: '12',
    },
    admin: ['sr14b-admin', 'sr14b-admin-password'],
  });
});
after(async () => {
  await a?.stop();
});

test('sign-up doors and the password minimum', async () => {
  // local sign-up closed (the policy's sign-ups off)
  const s = await fetch(`${a.url}/auth/signup`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'sr14b-local', password: 'sr14b-password-long' }),
  });
  assert.equal(s.status, 403);
  // the minimum counts characters (code points), not bytes or UTF-16 units
  await assert.rejects(a.write('CreateLocalUser', { username: 'sr14b-short', password: 'elevenchars' }), /400/);
  await a.write('CreateLocalUser', { username: 'sr14b-emoji', password: '😀'.repeat(12) });
  await assert.rejects(a.write('CreateLocalUser', { username: 'sr14b-emoji2', password: '😀'.repeat(11) }), /400/);
  await assert.rejects(a.write('CreateLocalUser', { username: 'sr14b-obj', password: { length: 99 } as never }), /400/);
  // a 12 MB password is refused by the policy's maximum (128 characters unless set), before any hashing: no amplification
  const t0 = Date.now();
  await assert.rejects(
    a.write('CreateLocalUser', { username: 'sr14b-huge', password: 'x'.repeat(12 * 1024 * 1024) }),
    /400: A password can have at most 128 characters/,
  );
  console.log('sr14b 12 MB password, refused in ms:', Date.now() - t0);
  // the longest one the policy takes is taken
  await a.write('CreateLocalUser', { username: 'sr14b-long', password: 'x7'.repeat(64) });
});

test('/metrics: bearer only, escaped labels, no secrets; /schema has no instance data', async () => {
  await a.write('CreateServer', { name: 'sr14b "q" \\ srv', config: { address: '' } });
  await a.write('CreateApp', { name: 'sr14b-app-name-xyz', config: { environment: 'SR14B_SECRET=hunter2-sr14b' } });
  const T = 'sr14b-metrics-token-0123456789';
  assert.equal((await fetch(`${a.url}/metrics`)).status, 401);
  assert.equal((await fetch(`${a.url}/metrics?token=${T}`)).status, 401);
  assert.equal((await fetch(`${a.url}/metrics`, { headers: { authorization: `Bearer ${T.slice(0, -1)}` } })).status, 401);
  assert.equal((await fetch(`${a.url}/metrics`, { headers: { cookie: a.cookie } })).status, 401, 'an admin session is not the token');
  const r = await fetch(`${a.url}/metrics`, { headers: { authorization: `Bearer ${T}` } });
  assert.equal(r.status, 200);
  const text = await r.text();
  assert.match(text, /vigil_server_up\{server="sr14b \\"q\\" \\\\ srv"\} 0/);
  for (const line of text.split('\n').filter(Boolean))
    assert.match(line, /^(# (HELP|TYPE) .*|[a-z_][a-z0-9_]*(\{([a-z_]+="([^"\\\n]|\\.)*",?)*\})? \S+)$/, line);
  assert.doesNotMatch(text, /hunter2|sr14b-app-name-xyz|SR14B_SECRET/);
  const schema = await fetch(`${a.url}/schema/vigil.json`);
  assert.equal(schema.status, 200);
  assert.equal(schema.headers.get('access-control-allow-origin'), '*');
  const st = await schema.text();
  assert.doesNotMatch(st, /hunter2|sr14b|127\.0\.0\.1|SR14B_SECRET/);
  // wrong tokens go through the sign-in limiter: after five, even the right one waits (429)
  for (let i = 0; i < 5; i++)
    assert.equal((await fetch(`${a.url}/metrics`, { headers: { authorization: `Bearer guess-${i}-${'x'.repeat(24)}` } })).status, 401);
  const slowed = await fetch(`${a.url}/metrics`, { headers: { authorization: `Bearer ${T}` } });
  assert.equal(slowed.status, 429);
  assert.match(((await slowed.json()) as any).error, /Too many attempts/);
});

test('VIGIL_FRAME_ANCESTORS takes origins only (no header injection); wide wildcards are refused', () => {
  for (const bad of [
    'https://a.example.com;script-src *',
    "'unsafe-inline'",
    '*',
    'https:',
    'data:',
    'https://a.example.com/x',
    'https://[::1]',
    'https://a.example.com\u0000',
    'javascript:alert(1)',
    'https://*.com',
    'https://a.example.com:0',
    'https://a.example.com:70000',
    'https://*.co.uk',
    'https://*.github.io',
  ]) {
    assert.throws(() => parseFrameAncestors(bad), /not an origin/, bad);
  }
  // split at whitespace: a CR/LF in the value makes two items, each checked
  assert.throws(() => parseFrameAncestors('https://a.example.com\r\nSet-Cookie: x=y'));
  assert.deepEqual(parseFrameAncestors('https://*.apps.example.com http://localhost:3000'), [
    'https://*.apps.example.com',
    'http://localhost:3000',
  ]);
});

test('*_FILE secrets: env only; a file is read (trimmed), never shown; a FIFO, a device or a big file is refused', () => {
  const d = mkdtempSync('/tmp/vigil-sr14b-env-');
  try {
    writeFileSync(join(d, 'tok'), '  s3cr3t-sr14b\n\n');
    writeFileSync(join(d, 'big'), Buffer.alloc(1024 * 1024 + 1));
    symlinkSync('/dev/zero', join(d, 'zero'));
    execFileSync('mkfifo', [join(d, 'fifo')]);
    assert.equal(envOrFile('VIGIL_X', { VIGIL_X_FILE: join(d, 'tok') }), 's3cr3t-sr14b');
    for (const f of ['big', 'zero', 'fifo', 'missing']) {
      assert.throws(
        () => envOrFile('VIGIL_X', { VIGIL_X_FILE: join(d, f) }),
        (e: Error) => !/s3cr3t/.test(e.message),
        f,
      );
    }
    // behaviour change: a secret literally named SSH_KEY_FILE (its value a path) is now read as a file, under SSH_KEY
    const now = prefixedWithFiles('VIGIL_SECRET_', { VIGIL_SECRET_SSH_KEY_FILE: join(d, 'tok') }, { valid: /^[A-Za-z_][A-Za-z0-9_.-]*$/ });
    console.log('sr14b VIGIL_SECRET_SSH_KEY_FILE=<path> now gives', now, '(before g2: SSH_KEY_FILE = the path)');
    assert.deepEqual(Object.keys(now), ['SSH_KEY']);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test('reset-password ends sessions, says how many API keys still work, and --revoke-keys deletes them', async () => {
  const key = await a.write('CreateApiKey', { name: 'sr14b-key' });
  const withKey = () =>
    fetch(`${a.url}/api/v1/GetUser`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': key.key, 'x-api-secret': key.secret },
      body: '{}',
    });
  assert.equal((await withKey()).status, 200);
  const reset = (...more: string[]) =>
    spawnSync(
      process.execPath,
      [join(ROOT, 'packages/core/src/main.ts'), 'reset-password', 'sr14b-admin', '--data-dir', a.dataDir, ...more],
      { encoding: 'utf8', env: { ...process.env, VIGIL_PASSWORD_MIN_LENGTH: '12' } },
    );
  const r = reset();
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Their 1 API key still works: run this again with --revoke-keys to delete it/);
  const old = await fetch(`${a.url}/api/v1/GetUser`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: a.cookie, origin: a.url },
    body: '{}',
  });
  assert.equal(old.status, 401);
  assert.equal((await withKey()).status, 200, 'without --revoke-keys a key keeps working (and the command says so)');
  // with it: the key is gone
  const r2 = reset('--revoke-keys');
  assert.equal(r2.status, 0, r2.stderr);
  assert.match(r2.stdout, /Their 1 API key was deleted/);
  assert.equal((await withKey()).status, 401);
  const pw = /\n\n {2}(\S+)\n\n/.exec(r2.stdout)?.[1] ?? '';
  assert.ok(pw.length >= 24, r2.stdout);
  const login = await fetch(`${a.url}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'sr14b-admin', password: pw }),
  });
  const ck = (login.headers.get('set-cookie') ?? '').split(';')[0];
  assert.ok(ck, `login with the new password: ${login.status}`);
  const ups = await fetch(`${a.url}/api/v1/ListActivity`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: ck, origin: a.url },
    body: JSON.stringify({ limit: 50 }),
  }).then((x) => x.text());
  assert.ok(ups.includes('ResetPasswordFromShell'));
  const last = (JSON.parse(ups) as { id: string; operation: string }[]).find((x) => x.operation === 'ResetPasswordFromShell')!;
  const full = await fetch(`${a.url}/api/v1/GetRun`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: ck, origin: a.url },
    body: JSON.stringify({ id: last.id }),
  }).then((x) => x.text());
  assert.match(full, /their sessions ended; 1 API key deleted/);
  assert.ok(!ups.includes(pw) && !full.includes(pw), 'the password is in a run');
  // a folder with no database is refused
  const other = mkdtempSync(`${process.env.VIGIL_TEST_DATA_PREFIX ?? '/tmp/vigil-sf14-'}nodb-`);
  mkdirSync(join(other, 'x'));
  const r3 = spawnSync(
    process.execPath,
    [join(ROOT, 'packages/core/src/main.ts'), 'reset-password', 'sr14b-admin', '--data-dir', join(other, 'x')],
    { encoding: 'utf8' },
  );
  assert.equal(r3.status, 1);
  rmSync(other, { recursive: true, force: true });
});
