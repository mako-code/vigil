/**
 * Core's own pages as Core serves them (own-pages.ts): the built documents at their modules' addresses (a share
 * link's page at /share/<id>, the GitHub App hand-over at /auth/github-app/new) and their files at /own-pages/<file>,
 * each under a policy of its own. What the share page does in a browser is e2e/secret-share-check.mjs; what it is made
 * of, packages/web/test/own-pages.test.ts.
 *
 * The web directory here is a stand-in the test writes (the suite also runs where the web app is not built), with
 * documents that name two inline sheets as the build does and try to name a third thing that is no hash.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { brotliCompressSync } from 'node:zlib';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startCore, type Vigil } from './helpers.ts';

const cores: Vigil[] = [];
const dirs: string[] = [];
after(async () => {
  for (const c of cores) await c.stop();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
const directives = (policy: string) => Object.fromEntries(policy.split('; ').map((d) => [d.split(' ')[0], d.split(' ').slice(1)]));

const HASH_A = `sha256-${randomBytes(32).toString('base64')}`;
const HASH_B = `sha256-${randomBytes(32).toString('base64')}`;
const DOCUMENT = `<!doctype html>
<html lang="en">
  <head>
    <meta name="robots" content="noindex, nofollow" />
    <meta name="vigil-style-hashes" content="${HASH_A} 'unsafe-inline' ${HASH_B} https://elsewhere.example; script-src * sha256-short=" />
    <script src="/own-pages/theme.js"></script>
    <script type="module" src="/own-pages/share-abc123.js"></script>
    <link rel="stylesheet" href="/own-pages/share-abc123.css">
  </head>
  <body><div id="root"></div></body>
</html>
`;
const HAND_OVER = `<!doctype html>
<html lang="en">
  <head>
    <meta name="vigil-style-hashes" content="${HASH_A}" />
    <script type="module" src="/own-pages/github-app-abc123.js"></script>
  </head>
  <body>
    <noscript><form method="post" action="{{vigil:action}}"><input type="hidden" name="manifest" value="{{vigil:manifest}}" /></form></noscript>
    <div id="root" data-action="{{vigil:action}}" data-manifest="{{vigil:manifest}}" data-other="{{vigil:nothing}}"></div>
  </body>
</html>
`;

const OUTSIDE = 'a file outside the folders Core serves';
const SCRIPT = `/* share */ ${'x'.repeat(4000)}`;
const SCRIPT_BR = brotliCompressSync(SCRIPT);
function webDir(): string {
  const root = mkdtempSync(join(tmpdir(), 'vigil-share-web-'));
  dirs.push(root);
  // beside the web directory, and one level above the share page's folder: neither is ever read
  writeFileSync(join(root, 'outside.js'), OUTSIDE);
  const dir = join(root, 'web');
  const files = join(dir, 'own-pages');
  mkdirSync(join(files, 'nested'), { recursive: true });
  writeFileSync(join(dir, 'index.html'), '<!doctype html><title>the app</title><div id="root"></div>');
  writeFileSync(join(files, 'share.html'), DOCUMENT);
  writeFileSync(join(files, 'github-app.html'), HAND_OVER);
  writeFileSync(join(files, 'theme.js'), '/* theme */');
  writeFileSync(join(files, 'share-abc123.js'), SCRIPT);
  // (the build writes a script's compressed copies beside it)
  writeFileSync(join(files, 'share-abc123.js.br'), SCRIPT_BR);
  writeFileSync(join(files, 'share-abc123.css'), ':root{color-scheme:light dark}');
  writeFileSync(join(files, 'inter-latin.woff2'), randomBytes(64));
  writeFileSync(join(files, 'notes.txt'), 'not a kind the page is made of');
  writeFileSync(join(files, 'nested', 'deep.js'), '/* not served */');
  return dir;
}

test('the share page is the built document, never stored, under a policy tighter than the app, and asking for it spends nothing', async () => {
  const v = await startCore({
    env: { VIGIL_WEB_DIR: webDir(), VIGIL_LOCAL_AGENT: 'false', VIGIL_FRAME_ANCESTORS: 'https://portal.example.com' },
  });
  cores.push(v);
  const link = await v.write<any>('CreateSecretShare', { ciphertext: randomBytes(60).toString('base64url'), hours: 1 });

  // whatever asks for a page gets the document: a browser, a chat app's preview, something that says nothing
  for (const accept of ['text/html,application/xhtml+xml', '*/*', '', 'text/html, application/json']) {
    const page = await fetch(`${v.url}${link.path}`, { headers: accept ? { accept } : {} });
    assert.equal(page.status, 200, accept);
    assert.equal(await page.text(), DOCUMENT);
    assert.equal(page.headers.get('content-type'), 'text/html; charset=UTF-8');
    // never kept by a browser or anything between, and so no validator to ask again with
    assert.equal(page.headers.get('cache-control'), 'no-store');
    assert.equal(page.headers.get('etag'), null);
    assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(page.headers.get('x-robots-tag'), 'noindex, nofollow');
    assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
    // in no frame, whatever VIGIL_FRAME_ANCESTORS lets the app into
    assert.equal(page.headers.get('x-frame-options'), 'DENY');
    // (this Core's public address is plain http: a browser would ignore the opener policy there, and say so)
    assert.equal(page.headers.get('cross-origin-opener-policy'), null);
    const policy = page.headers.get('content-security-policy')!;
    const d = directives(policy);
    assert.deepEqual(d['default-src'], ["'none'"]);
    assert.deepEqual(d['script-src'], ["'self'"]);
    // Core's own files and the two sheets the build named by hash: nothing else the document tried to name
    assert.deepEqual(d['style-src'], ["'self'", `'${HASH_A}'`, `'${HASH_B}'`]);
    // it asks Core, and Core alone, for the one view
    assert.deepEqual(d['connect-src'], ["'self'"]);
    assert.deepEqual(d['img-src'], ["'self'"]);
    assert.deepEqual(d['frame-ancestors'], ["'none'"]);
    assert.deepEqual(d['base-uri'], ["'none'"]);
    assert.deepEqual(d['form-action'], ["'none'"]);
    assert.ok(!/unsafe-inline|unsafe-eval|https:|http:|\*|elsewhere/.test(policy), policy);
  }
  // an If-None-Match gets the whole document again, not a 304 that would rely on a kept copy
  const again = await fetch(`${v.url}${link.path}`, { headers: { 'if-none-match': '*' } });
  assert.equal(again.status, 200);
  // the app's own page keeps the app's policy (and the frame the operator allowed)
  const app = await fetch(`${v.url}/`);
  assert.match(app.headers.get('content-security-policy')!, /style-src 'self' 'unsafe-inline'/);
  assert.match(app.headers.get('content-security-policy')!, /frame-ancestors https:\/\/portal\.example\.com/);

  // none of that was a view: the link is whole, and then opens once
  assert.ok((await v.read<any[]>('ListSecretShares')).some((s) => s.id === link.id));
  const view = () => fetch(`${v.url}${link.path}`, { headers: { accept: 'application/json' } });
  const first = await view();
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('cache-control'), 'no-store');
  assert.equal(first.headers.get('referrer-policy'), 'no-referrer');
  assert.equal((await view()).status, 404);
});

test("the share page's files are served by name from its own folder, checked again on every visit, and nothing else is", async () => {
  const v = await startCore({ env: { VIGIL_WEB_DIR: webDir(), VIGIL_LOCAL_AGENT: 'false' } });
  cores.push(v);
  const get = (path: string, headers: Record<string, string> = {}) => fetch(`${v.url}/own-pages/${path}`, { headers });
  for (const [name, type] of [
    ['theme.js', 'text/javascript; charset=UTF-8'],
    ['share-abc123.js', 'text/javascript; charset=UTF-8'],
    ['share-abc123.css', 'text/css; charset=UTF-8'],
    ['inter-latin.woff2', 'font/woff2'],
  ] as const) {
    const r = await get(name);
    assert.equal(r.status, 200, name);
    assert.equal(r.headers.get('content-type'), type);
    assert.equal(r.headers.get('cache-control'), 'no-cache');
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(r.headers.get('x-robots-tag'), 'noindex, nofollow');
    assert.equal(r.headers.get('cross-origin-resource-policy'), 'same-origin');
    await r.arrayBuffer();
    const tag = r.headers.get('etag')!;
    assert.match(tag, /^W\/"/);
    assert.equal((await get(name, { 'if-none-match': tag })).status, 304);
  }
  // text is compressed for a browser that takes it (a script as the build compressed it); a face is compressed already
  const script = await get('share-abc123.js', { 'accept-encoding': 'br' });
  assert.equal(script.headers.get('content-encoding'), 'br');
  assert.equal(script.headers.get('content-length'), String(SCRIPT_BR.length));
  assert.equal(await script.text(), SCRIPT);
  const sheet = await get('share-abc123.css', { 'accept-encoding': 'gzip' });
  assert.equal(sheet.headers.get('content-encoding'), 'gzip');
  await sheet.arrayBuffer();
  const face = await get('inter-latin.woff2', { 'accept-encoding': 'br, gzip' });
  assert.equal(face.headers.get('content-encoding'), null);
  await face.arrayBuffer();
  // the document is only ever served at /share/<id>; another kind, a folder below, a name that is no name: not there
  for (const path of [
    'share.html',
    'github-app.html',
    'notes.txt',
    'nested/deep.js',
    'missing.js',
    '.hidden.js',
    'share-abc123.js.br',
    '',
  ]) {
    const r = await get(path);
    assert.equal(r.status, 404, path);
    await r.arrayBuffer();
  }
  // and no name leads out of the folder, however it is written
  for (const path of [
    '..%2F..%2Foutside.js',
    '..%2f..%2foutside.js',
    '%2e%2e%2f%2e%2e%2foutside.js',
    '..%5C..%5Coutside.js',
    '....//....//outside.js',
  ]) {
    const r = await get(path);
    assert.equal(r.status, 404, path);
    assert.ok(!(await r.text()).includes(OUTSIDE), path);
  }
});

test('a Core whose web app is not built says so for a share link, in plain words, and spends nothing', async () => {
  const empty = mkdtempSync(join(tmpdir(), 'vigil-share-noweb-'));
  dirs.push(empty);
  const v = await startCore({ env: { VIGIL_WEB_DIR: empty, VIGIL_LOCAL_AGENT: 'false' } });
  cores.push(v);
  const link = await v.write<any>('CreateSecretShare', { ciphertext: randomBytes(60).toString('base64url'), hours: 1 });
  const page = await fetch(`${v.url}${link.path}`);
  assert.equal(page.status, 503);
  assert.match(page.headers.get('content-type')!, /^text\/plain/);
  assert.match(await page.text(), /web app is not built\. The link has not been used\./);
  assert.equal(page.headers.get('cache-control'), 'no-store');
  assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(page.headers.get('x-robots-tag'), 'noindex, nofollow');
  assert.equal(page.headers.get('x-frame-options'), 'DENY');
  assert.equal(directives(page.headers.get('content-security-policy')!)['style-src']!.join(' '), "'self'");
  assert.equal((await fetch(`${v.url}/own-pages/theme.js`)).status, 404);
  // the link is whole: the one view is Core's own and needs no page
  const view = await fetch(`${v.url}${link.path}`, { headers: { accept: 'application/json' } });
  assert.equal(view.status, 200);
});

test('the GitHub App hand-over is the built document with the form\u2019s address and the manifest written in, and its policy lets the form go to GitHub alone', async () => {
  const github = 'https://github.example.test';
  const v = await startCore({
    env: { VIGIL_WEB_DIR: webDir(), VIGIL_LOCAL_AGENT: 'false', VIGIL_GITHUB_URL: github, VIGIL_GITHUB_API_URL: `${github}/api/v3` },
  });
  cores.push(v);
  // a name with everything an attribute must not take as it is
  const start = await v.write<any>('StartGithubAppManifest', { name: `Vigil "<own>" & 'page'`, org: 'acme' });
  assert.ok(start.action.startsWith(`${github}/organizations/acme/settings/apps/new?state=`));
  const nav = (cookie: string) => fetch(`${v.url}${start.url}`, { headers: { cookie }, redirect: 'manual' });
  const page = await nav(v.cookie);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type')!, /^text\/html/);
  assert.equal(page.headers.get('cache-control'), 'no-store');
  assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(page.headers.get('x-robots-tag'), 'noindex, nofollow');
  assert.equal(page.headers.get('x-frame-options'), 'DENY');
  const policy = page.headers.get('content-security-policy')!;
  const d = directives(policy);
  assert.deepEqual(d['default-src'], ["'none'"]);
  // no inline script any more (it was a nonce), no inline style but the sheet named by hash (it was 'unsafe-inline')
  assert.deepEqual(d['script-src'], ["'self'"]);
  assert.deepEqual(d['style-src'], ["'self'", `'${HASH_A}'`]);
  // the form goes to GitHub and, after it, back to Core: nowhere else. The page asks nothing of anyone
  assert.deepEqual(d['form-action'], [github, "'self'", v.url]);
  assert.equal(d['connect-src'], undefined);
  assert.deepEqual(d['frame-ancestors'], ["'none'"]);
  assert.ok(!/unsafe|nonce/.test(policy), policy);
  // the address and the manifest, in the page's form and in the one for a browser without scripts, each escaped
  const html = await page.text();
  const attr = (text: string) =>
    text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const manifest = JSON.stringify(start.manifest);
  assert.ok(manifest.includes(`Vigil \\"<own>\\" & 'page'`));
  assert.equal(html.split(`action="${attr(start.action)}"`).length, 3, 'the address, twice');
  assert.equal(html.split(`value="${attr(manifest)}"`).length + html.split(`data-manifest="${attr(manifest)}"`).length, 4);
  assert.ok(!html.includes('<own>') && !html.includes('{{vigil:action}}') && !html.includes('{{vigil:manifest}}'));
  // a mark Core has no value for is emptied, never left for the page to read
  assert.ok(html.includes('data-other=""'));
  // not without the admin's session: sent back to Settings with the refusal, the page never shown
  const signedOut = await nav('');
  assert.equal(signedOut.status, 302);
  assert.match(signedOut.headers.get('location')!, /^\/settings\/github\?flash=/);
});

test('a Core whose web app is not built has no hand-over page: the start still answers the manifest, the page sends back', async () => {
  const empty = mkdtempSync(join(tmpdir(), 'vigil-own-noweb-'));
  dirs.push(empty);
  const v = await startCore({ env: { VIGIL_WEB_DIR: empty, VIGIL_LOCAL_AGENT: 'false', VIGIL_GITHUB_URL: 'https://github.example.test' } });
  cores.push(v);
  const start = await v.write<any>('StartGithubAppManifest', { name: 'Vigil test' });
  assert.equal(start.manifest.name, 'Vigil test');
  const page = await fetch(`${v.url}${start.url}`, { headers: { cookie: v.cookie }, redirect: 'manual' });
  assert.equal(page.status, 302);
  const flash = new URL(page.headers.get('location')!, v.url).searchParams.get('flash')!;
  const said = (await (await fetch(`${v.url}/auth/github-app/flash?f=${flash}`, { headers: { cookie: v.cookie } })).json()) as {
    error?: string;
  };
  assert.match(said.error ?? '', /web app is not built/);
});

test('behind https a share page also keeps the window that opened it from holding on to it', async () => {
  const v = await startCore({
    env: { VIGIL_WEB_DIR: webDir(), VIGIL_LOCAL_AGENT: 'false', VIGIL_PUBLIC_URL: 'https://vigil.example.com' },
  });
  cores.push(v);
  const page = await fetch(`${v.url}/share/AAAAAAAAAAAAAAAAAAAAAA`);
  assert.equal(page.status, 200);
  assert.equal(page.headers.get('cross-origin-opener-policy'), 'same-origin');
  assert.match(page.headers.get('strict-transport-security') ?? '', /max-age=/);
  assert.equal(page.headers.get('cache-control'), 'no-store');
});
