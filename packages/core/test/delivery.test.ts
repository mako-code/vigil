import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseYamlDocs } from '@vigil/shared/sync-format';
import { startCore } from './helpers.ts';
import { clientFile, standaloneClient } from '../../../scripts/standalone-client.mts';

const compose = (filename: string) => parseYamlDocs(readFileSync(new URL('../../../' + filename, import.meta.url), 'utf8')).docs[0]!.toJS();

test('the Compose quick start only publishes Core on loopback and keeps privilege escalation disabled', () => {
  for (const filename of ['compose.yaml', 'compose.tailscale.yaml']) {
    const { services } = compose(filename);
    assert.deepEqual(services.vigil.ports ?? [], filename === 'compose.yaml' ? ['127.0.0.1:8460:8460'] : []);
    assert.ok(services.vigil.security_opt.includes('no-new-privileges:true'));
  }
});

test('private Compose configures tailnet HTTPS and mounts the enrollment key only on the sidecar', () => {
  const { vigil, tailscale } = compose('compose.tailscale.yaml').services;
  assert.deepEqual(tailscale.ports ?? [], []);
  assert.equal(vigil.network_mode, 'service:tailscale');
  assert.equal(vigil.environment.VIGIL_TRUSTED_PROXIES, 'loopback');
  assert.equal(vigil.environment.VIGIL_TAILSCALE_SERVE, 'sidecar');
  assert.deepEqual(vigil.secrets ?? [], []);
  assert.deepEqual(tailscale.secrets, ['tailscale_authkey']);
  assert.equal(tailscale.environment.TS_AUTHKEY, 'file:/run/secrets/tailscale_authkey');
  assert.match(tailscale.image, /@sha256:[a-f0-9]{64}$/);
  assert.equal(tailscale.environment.TS_SERVE_CONFIG, '/config/serve.json');
  assert.ok(tailscale.volumes.includes('./deploy/tailscale:/config:ro'));
  const serve = JSON.parse(readFileSync(new URL('../../../deploy/tailscale/serve.json', import.meta.url), 'utf8'));
  assert.deepEqual(serve.TCP, { 443: { HTTPS: true } });
  assert.equal(serve.Web['${TS_CERT_DOMAIN}:443'].Handlers['/'].Proxy, 'http://127.0.0.1:8460');
  assert.deepEqual(serve.AllowFunnel ?? {}, {});
});

test('the documented proxy setup trusts the gateway of the network it gives Core, which is where the proxy comes from', () => {
  const page = readFileSync(new URL('../../../docs/site/start/installation.md', import.meta.url), 'utf8');
  const [, yaml] = /```yaml\n((?:(?!```)[\s\S])*VIGIL_TRUSTED_PROXIES[\s\S]*?)```/.exec(page)!;
  const { services, networks } = parseYamlDocs(yaml!).docs[0]!.toJS();
  assert.deepEqual(services.vigil.ports, ['127.0.0.1:8460:8460']);
  assert.equal(services.vigil.environment.VIGIL_TRUSTED_PROXIES, networks.default.ipam.config[0].gateway);
});

test('a proxy Core does not trust is said once in the log, with the setting to make, and listed in Diagnostics', async () => {
  const login = (url: string) =>
    fetch(`${url}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.7' },
      body: '{"username":"nobody","password":"wrong"}',
    }).then((r) => r.text());
  const listed = async (v: Awaited<ReturnType<typeof startCore>>) => (await v.read<any>('GetDiagnostics')).core.untrusted_forwarders;
  // (Diagnostics asks github.com and docker.io whether they answer: here nothing on loopback stands for them)
  const env = { VIGIL_LOCAL_AGENT: 'false', VIGIL_REACH_PROBE_URL: 'http://127.0.0.1:1' };
  const v = await startCore({ env });
  try {
    // (nobody has to be signed in, and a request with no such header says nothing)
    assert.deepEqual(await listed(v), []);
    await login(v.url);
    await login(v.url);
    assert.equal(v.output().match(/127\.0\.0\.1 names clients in X-Forwarded-For/g)?.length, 1, v.output());
    assert.match(v.output(), /set VIGIL_TRUSTED_PROXIES=127\.0\.0\.1/);
    assert.deepEqual(await listed(v), ['127.0.0.1']);
  } finally {
    await v.stop();
  }
  const told = await startCore({ env: { ...env, VIGIL_TRUSTED_PROXIES: 'loopback' } });
  try {
    await login(told.url);
    assert.deepEqual(await listed(told), []);
    assert.doesNotMatch(told.output(), /names clients/);
  } finally {
    await told.stop();
  }
});

test('Core sends the browser policy for an HTTPS public URL', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'vigil-https-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'index.html'), 'Vigil shell');
  const v = await startCore({ env: { VIGIL_WEB_DIR: dir, VIGIL_PUBLIC_URL: 'https://vigil.example.com', VIGIL_FRAME_ANCESTORS: '' } });
  t.after(() => v.stop());
  const { status, headers } = await v.fetch('/');
  assert.equal(status, 200);
  assert.match(headers.get('strict-transport-security') ?? '', /max-age=[1-9]\d*/);
  assert.equal(headers.get('x-content-type-options'), 'nosniff');
  assert.equal(headers.get('referrer-policy'), 'same-origin');
  assert.equal(headers.get('x-frame-options'), 'DENY');
  const policy = headers
    .get('content-security-policy')
    ?.split(';')
    .map((part) => part.trim());
  for (const rule of ["script-src 'self'", "frame-ancestors 'none'", "object-src 'none'", "base-uri 'self'", "form-action 'self'"]) {
    assert.ok(policy?.includes(rule), rule);
  }
});

test('the app shell revalidates across routes and reflects a replacement build', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'vigil-entry-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const shell = '<title>Vigil</title>'.repeat(100);
  const startup = 'window.ready = true;\n'.repeat(100);
  writeFileSync(join(dir, 'index.html'), shell);
  writeFileSync(join(dir, 'boot.js'), startup);
  const v = await startCore({ env: { VIGIL_WEB_DIR: dir, VIGIL_LOCAL_AGENT: 'false' } });
  t.after(() => v.stop());
  const request = (path: string, encoding: string, tag?: string) =>
    fetch(v.url + path, { headers: { 'Accept-Encoding': encoding, ...(tag && { 'If-None-Match': tag }) } });

  for (const [file, content, type] of [
    ['index.html', shell, 'text/html'],
    ['boot.js', startup, 'text/javascript'],
  ] as const) {
    const path = '/' + file;
    const plain = await request(path, 'identity');
    assert.equal(await plain.text(), content);
    const tag = plain.headers.get('etag');
    assert.ok(tag);
    for (const encoding of ['br', 'gzip']) {
      const first = await request(path, encoding);
      assert.equal(first.status, 200);
      assert.equal(first.headers.get('cache-control'), 'no-cache');
      assert.equal(first.headers.get('etag'), tag);
      assert.match(first.headers.get('vary') ?? '', /accept-encoding/i);
      assert.equal(first.headers.get('content-type')?.split(';')[0], type);
      assert.equal(first.headers.get('content-encoding'), encoding);
      assert.equal(await first.text(), content);
    }

    for (const route of file === 'index.html' ? ['/', path, '/apps', '/settings/users'] : [path]) {
      const cached = await request(route, 'br', tag);
      assert.equal(cached.status, 304, route);
      assert.equal(cached.headers.get('etag'), tag);
      assert.equal(await cached.text(), '');
    }
    const replacement = content + ' ';
    writeFileSync(join(dir, file), replacement);
    const updated = await request(file === 'index.html' ? '/apps' : path, 'gzip', tag);
    assert.equal(updated.status, 200);
    assert.notEqual(updated.headers.get('etag'), tag);
    assert.equal(await updated.text(), replacement);
    if (file === 'boot.js') {
      rmSync(join(dir, file));
      assert.equal((await request(path, 'br')).status, 404);
    }
  }
});

test('Core keeps responses with user data out of caches and reserves immutable caching for successful assets', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'vigil-web-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'assets'));
  writeFileSync(join(dir, 'index.html'), 'Vigil shell');
  writeFileSync(join(dir, 'assets/window-12345678.js'), 'window.example = 1');
  writeFileSync(join(dir, 'boot.js'), 'window.example = 2');
  const v = await startCore({ env: { VIGIL_WEB_DIR: dir } });
  t.after(() => v.stop());
  const address = `${v.url}/${clientFile}`;
  assert.equal((await fetch(address)).status, 404, 'a missing download must never be the app shell');
  const source = standaloneClient();
  writeFileSync(join(dir, clientFile), source);
  const client = await fetch(address, { headers: { 'Accept-Encoding': 'gzip' } });
  assert.equal(client.status, 200);
  assert.equal(client.headers.get('content-disposition'), 'attachment; filename="vigil-client.ts"');
  assert.equal(client.headers.get('content-encoding'), 'gzip');
  assert.match(client.headers.get('content-type')!, /^text\/plain/);
  assert.equal(await client.text(), source);
  const unchanged = await fetch(address, { headers: { 'If-None-Match': client.headers.get('etag')! } });
  assert.equal(unchanged.status, 304);
  const replacement = source + '\n';
  writeFileSync(join(dir, clientFile), replacement);
  const refreshed = await fetch(address, { headers: { 'If-None-Match': client.headers.get('etag')! } });
  assert.equal(refreshed.status, 200);
  assert.equal(await refreshed.text(), replacement);
  rmSync(join(dir, clientFile));
  assert.equal((await fetch(address)).status, 404);
  for (const path of ['/auth/me', '/api/v1/GetCoreInfo']) {
    const init = path.startsWith('/api/') ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' } : {};
    const res = await v.fetch(path, init);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store', path);
  }
  const denied = await fetch(v.url + '/api/v1/GetCoreInfo', { method: 'POST' });
  assert.equal(denied.status, 401);
  assert.equal(denied.headers.get('cache-control'), 'no-store');
  for (const path of ['/', '/apps', '/index.html', '/boot.js']) {
    const res = await v.fetch(path);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-cache', path);
  }
  const js = await v.fetch('/assets/window-12345678.js');
  assert.match(js.headers.get('cache-control') ?? '', /immutable/);
  const missing = await v.fetch('/assets/missing.js');
  assert.equal(missing.status, 404);
  assert.equal(missing.headers.get('cache-control'), 'no-store');
  assert.notEqual(await missing.text(), 'Vigil shell');
});
