import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';

test('the download report includes shared scripts exactly once and stays parseable on failure', (t) => {
  const dist = mkdtempSync(join(tmpdir(), 'vigil budget '));
  t.after(() => rmSync(dist, { recursive: true, force: true }));
  const script = resolve(import.meta.dirname, '../../../scripts/bundle-budget.mjs');
  const check = () => spawnSync(process.execPath, [script, '--json', '--dist', dist], { encoding: 'utf8' });
  const put = (file: string, value: string | Buffer) => writeFileSync(join(dist, file), value);
  mkdirSync(join(dist, 'assets'));
  mkdirSync(join(dist, 'own-pages'));
  // (what both own pages use is named twice in a document: once to load it early, once by the page's own script)
  const ownPage = (name: string) =>
    `<script src="/own-pages/theme.js"></script><script type="module" src="/own-pages/${name}.js"></script>` +
    '<link rel="modulepreload" href="/own-pages/own.js"><link rel="stylesheet" href="/own-pages/own.css">';
  const sharePage = ownPage('share');
  put('own-pages/share.html', sharePage);
  put('own-pages/github-app.html', ownPage('github-app'));
  for (const name of ['theme.js', 'share.js', 'github-app.js', 'own.js', 'own.css']) put('own-pages/' + name, name);
  put('etro-icons.json', JSON.stringify({ first: [], window: [] }));
  const html = `<script src="/boot.js" data-shell="/assets/shell.js" data-login="/assets/login.js"
    data-home="/assets/home.js" data-list="/assets/list.js"></script>
    <link rel="stylesheet" href="/assets/style.css"><script src="/assets/app.js"></script>`;
  put('index.html', html);
  put('boot.js', '/* boot */');
  for (const name of ['app', 'login', 'shell', 'home', 'list']) put('assets/' + name + '.js', name);
  const css = '.demo { color: red }\n'.repeat(100);
  put('assets/style.css', css);
  put('assets/style.css.gz', gzipSync(css));
  const compressed = brotliCompressSync(css);
  put('assets/style.css.br', compressed);
  const result = check();
  assert.equal(result.status, 0, result.stderr);
  const { downloads, first, own } = JSON.parse(result.stdout);
  const publicBytes = (text: string) => brotliCompressSync(text, { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } }).length;
  assert.equal(downloads.base.br, publicBytes(html) + publicBytes('/* boot */') + 'app'.length + compressed.length);
  assert.equal(downloads.login.br, downloads.base.br + 'login'.length);
  assert.deepEqual(first, downloads.shell);
  // each of Core's own pages: its document and the four files it names, and nothing of the app's
  assert.equal(own.share.files, 5);
  assert.equal(own.share.br, publicBytes(sharePage) + 'theme.js'.length + 'share.js'.length + 'own.js'.length + 'own.css'.length);
  assert.equal(own['github-app'].files, 5);
  assert.equal(downloads.shell.br, downloads.base.br + 'shell'.length);
  assert.equal(downloads.home.br, downloads.shell.br + 'home'.length);
  assert.equal(downloads.list.br, downloads.shell.br + 'list'.length);
  put('index.html', html.replace('data-login=', 'data-other=').replace('list.js', 'shell.js'));
  const failed = check();
  assert.equal(failed.status, 1);
  assert.ok(JSON.parse(failed.stdout).downloads.base);
  assert.match(failed.stderr, /Missing preload list for login/);
  assert.match(failed.stderr, /Duplicate preload for list/);
  put('own-pages/share.html', sharePage + '<script type="module" src="/assets/app.js"></script>');
  assert.match(check().stderr, /own-pages\/share\.html loads \/assets\/app\.js/);
  rmSync(join(dist, 'own-pages'), { recursive: true });
  const none = check().stderr;
  assert.match(none, /own-pages\/share\.html is missing/);
  assert.match(none, /own-pages\/github-app\.html is missing/);
});
