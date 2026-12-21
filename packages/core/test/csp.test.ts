/**
 * The Content-Security-Policy names Core's own origin for calls and sockets and nothing else,
 * and images come from Core, from data: and blob:, and from the few hosts Core names (the https logo an operator set,
 * the avatars of the accounts a GitHub App is installed on): never from any https host.
 *
 * What a browser does with it (the live socket and a terminal still connect under `connect-src 'self'`, in Chromium
 * and WebKit, over http and behind TLS) is e2e/csp-sockets.mjs.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initCore } from '../src/core.ts';
import { addImageSources, contentSecurityPolicy, httpsOrigin, imageOrigins, imageSourcesChanged } from '../src/csp.ts';
import { startCore, type Vigil } from './helpers.ts';

let v: Vigil | undefined;
const dirs: string[] = [];
after(async () => {
  await v?.stop();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
const directives = (policy: string) => Object.fromEntries(policy.split('; ').map((d) => [d.split(' ')[0], d.split(' ').slice(1)]));

test('every page Core serves allows calls and sockets to Core alone, and images from named hosts only', async () => {
  v = await startCore({ env: { VIGIL_LOCAL_AGENT: 'false', VIGIL_LOGO_URL: 'https://cdn.example.net/brand/logo.svg?v=3' } });
  const want =
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://cdn.example.net; " +
    "font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'";
  // the app's page, a page that is not there, an API refusal, the sign-in facts, a share link's one view and the docs
  // (a share link's page has a tighter policy of its own: own-pages.test.ts)
  for (const path of ['/', '/apps', '/api/v1/NoSuchCall', '/auth/info', '/health']) {
    const r = await fetch(`${v.url}${path}`, path.startsWith('/api/') ? { method: 'POST', body: '{}' } : {});
    await r.arrayBuffer();
    assert.equal(r.headers.get('content-security-policy'), want, path);
  }
  const view = await fetch(`${v.url}/share/AAAAAAAAAAAAAAAAAAAAAA`, { headers: { accept: 'application/json' } });
  await view.arrayBuffer();
  assert.equal(view.headers.get('content-security-policy'), want, "a share link's one view");
  const d = directives(want);
  // before: connect-src 'self' ws: wss: (a socket to any host) and img-src … https: (an image, so a request, to any host)
  assert.deepEqual(d['connect-src'], ["'self'"]);
  assert.ok(!d['img-src']!.includes('https:'), 'images may come from any https host');
  for (const scheme of ['ws:', 'wss:', 'https:', 'http:', '*'])
    for (const [name, sources] of Object.entries(d)) assert.ok(!sources.includes(scheme), `${name} allows ${scheme}`);
  // the logo the page is given is the one the policy lets it load
  const info = (await (await fetch(`${v.url}/auth/info`)).json()) as { logo_url: string };
  assert.equal(new URL(info.logo_url).origin, 'https://cdn.example.net');

  // Core still takes the socket the page opens to its own origin (what `'self'` covers): a signed-in upgrade is accepted
  const { WebSocket } = await import('ws');
  const opened = await new Promise<boolean>((resolve) => {
    const ws = new WebSocket(`${v!.url.replace(/^http/, 'ws')}/ws`, { headers: { cookie: v!.cookie, origin: v!.url } });
    ws.once('open', () => (ws.close(), resolve(true)));
    ws.once('error', () => resolve(false));
  });
  assert.ok(opened, 'the live socket was refused');
});

test('an image host is an https origin Core was given, and nothing a header could be bent with', () => {
  assert.equal(httpsOrigin('https://avatars.githubusercontent.com/u/9919?v=4'), 'https://avatars.githubusercontent.com');
  assert.equal(httpsOrigin('https://ghe.example.org:8443/avatars/u/2'), 'https://ghe.example.org:8443');
  assert.equal(httpsOrigin('HTTPS://CDN.Example.NET/logo.png'), 'https://cdn.example.net');
  // not https, not an address, or an address that tries to carry a directive of its own
  for (const no of [
    '',
    undefined,
    null,
    '/logo.svg',
    'data:image/png;base64,AAAA',
    'http://plain.example.net/a.png',
    'javascript:alert(1)',
    'https://',
    'https://evil.example.net; script-src *',
    "https://evil.example.net 'unsafe-inline'",
    'https://a.example.net,https://b.example.net',
  ]) {
    const o = httpsOrigin(no);
    assert.ok(o === undefined || /^https:\/\/[a-z0-9.-]+(:\d+)?$/.test(o), `${no} became ${o}`);
    if (o) assert.ok(!/[\s;,']/.test(o));
  }
  assert.equal(httpsOrigin('http://plain.example.net/a.png'), undefined);
  assert.equal(httpsOrigin('https://evil.example.net; script-src *'), undefined);

  // a Core with no logo names no host at all; one whose module shows images from GitHub names GitHub's avatar hosts
  const dir = mkdtempSync(join(tmpdir(), 'vigil-csp-'));
  dirs.push(dir);
  initCore({ data_dir: dir, public_url: 'http://127.0.0.1:1' });
  assert.deepEqual(imageOrigins(), []);
  assert.match(contentSecurityPolicy(), /; img-src 'self' data: blob:; /);
  let avatars = ['https://avatars.githubusercontent.com/u/1?v=4', 'http://127.0.0.1:9/avatars/acme.png', '', 'javascript:alert(1)'];
  addImageSources(() => avatars);
  assert.match(contentSecurityPolicy(), /; img-src 'self' data: blob: https:\/\/avatars\.githubusercontent\.com; /);
  // an installation on a GitHub Enterprise Server: its avatars come from its own host, named once told
  avatars = [...avatars, 'https://ghe.example.org/avatars/u/2', 'https://ghe.example.org/avatars/u/3'];
  assert.match(contentSecurityPolicy(), /blob: https:\/\/avatars\.githubusercontent\.com; /, 'the policy changed before it was told');
  imageSourcesChanged();
  assert.match(
    contentSecurityPolicy(),
    /; img-src 'self' data: blob: https:\/\/avatars\.githubusercontent\.com https:\/\/ghe\.example\.org; /,
  );
  // a module that fails to say names nothing, and the page still gets its policy
  addImageSources(() => {
    throw new Error('no table yet');
  });
  assert.match(contentSecurityPolicy(), /connect-src 'self'; frame-ancestors 'none'/);
  // frames: the origins VIGIL_FRAME_ANCESTORS lists, as before
  initCore({ data_dir: dir, public_url: 'http://127.0.0.1:1', frame_ancestors: ['https://dash.example.com'] });
  assert.match(contentSecurityPolicy(), /; frame-ancestors https:\/\/dash\.example\.com; /);
});
