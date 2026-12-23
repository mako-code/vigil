#!/usr/bin/env node
/**
 * The web app's download budget (a step of ci.yml): fails when the built app (packages/web/dist,
 * `npm run build -w web` first) grows past it. Count the HTML, boot script and styles, plus the modules
 * preloaded for each session. The dashboard and resource list limits also include the signed-in shell.
 *
 * - every JavaScript chunk and stylesheet, brotli-compressed: none larger than CHUNK_MAX_BR (the code editor's and the
 *   terminal's own chunks have theirs, in LARGE);
 * - the English words in the first download: no more than WORDS_MAX_BR of i18n/en (each area comes with the code
 *   that says it: vite.config.ts i18nAreas);
 * - every JS and CSS file has its .br and .gz beside it (Core serves those, packages/web/compress.mjs);
 * - no chunks import each other (a cycle keeps the app from starting);
 * - no Etro icon in the first download that the window does not draw (etro-icons.json, packages/web/etro-icons.mjs);
 * - Core's own pages (dist/own-pages, a build of its own: packages/web/vite.own.config.ts): each document and every
 *   script and sheet it names, no more than its OWN_KB. The share link's page is opened by people who are not signed
 *   in, once, so all of it is a first download; its faces are not counted, as the app's are not.
 *
 * Raise a budget only with a reason in the same change (what grew and why it has to be in that chunk). A chunk of the
 * first download over CHUNK_MAX_BR usually means the window imports a module that sits beside page-only code (a page's
 * module, or '../ui' naming a heavy piece): move what the window needs into a module of its own.
 *   node scripts/bundle-budget.mjs [--json]
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { brotliCompressSync, gzipSync, constants } from 'node:zlib';

const DIST = process.argv.includes('--dist')
  ? resolve(process.argv[process.argv.indexOf('--dist') + 1])
  : resolve(import.meta.dirname, '../packages/web/dist');
const KB = 1024;
// December 2026 production build, including the HTML and boot script. Base 316 KiB, sign-in 351,
// signed-in shell 421, dashboard 493 and resource lists 585. Hold each path to its own limit.
// Resource lists went from 600 to 606 with the fixes after 1.1.4, all in code a list's first load needs: signing in through
// a provider over the open page, runs followed without their output, and controls a View-only person cannot press.
const BUDGET_KB = { base: 326, login: 362, shell: 432, home: 506, list: 606 };
const CHUNK_MAX_BR = 110 * KB;
const LARGE = { codemirror: 120 * KB, Terminal: 90 * KB };
/** the English words in the first download, brotli */
const WORDS_MAX_BR = 20 * KB;
// Core's own pages, December 2026, on Motion 15 and Vite 8.4. The share page is 143.4 KiB: its document, the theme
// script, what the own pages share (React is 57 of it; Etro's provider, card, button and credit with Motion's animate
// the rest), its own script (the copy button with Etro's icons, the alert, the empty state, its words) and the sheet
// (one colour pair of Etro's 33). The GitHub App hand-over is 128.5: the same without the share page's own script.
const OWN_KB = { share: 146, 'github-app': 131 };

if (!existsSync(join(DIST, 'index.html'))) {
  console.error('bundle-budget: packages/web/dist/index.html is not there: build the web first (npm run build -w web)');
  process.exit(1);
}
const br = (b, quality = 11) => brotliCompressSync(b, { params: { [constants.BROTLI_PARAM_QUALITY]: quality } }).length;
const sizes = new Map();
const sizeOf = (file) => {
  if (!sizes.has(file)) {
    const path = join(DIST, file);
    const raw = statSync(path).size;
    if (file.startsWith('assets/') || (file.startsWith('own-pages/') && !file.endsWith('.html'))) {
      // Core serves the compressed copies where available. Files under 1 KiB are sent as-is.
      const bytes = (suffix) => statSync(path + suffix, { throwIfNoEntry: false })?.size ?? raw;
      sizes.set(file, { raw, gz: bytes('.gz'), br: bytes('.br') });
    } else {
      const b = readFileSync(path);
      sizes.set(file, { raw, gz: gzipSync(b).length, br: br(b, 4) });
    }
  }
  return sizes.get(file);
};
const problems = [];
const kb = (n) => `${(n / KB).toFixed(1)} KiB`;

const html = readFileSync(join(DIST, 'index.html'), 'utf8');
if (!html.includes('src="/boot.js"')) problems.push('Missing boot.js in index.html');
const base = ['index.html', 'boot.js', ...Array.from(html.matchAll(/(?:src|href)="\/(assets\/[^"]+\.(?:js|css))"/g), (m) => m[1])];
function hints(name) {
  const value = html.match(new RegExp(`data-${name}="([^"]+)"`))?.[1];
  if (!value) {
    problems.push(`Missing preload list for ${name} in index.html`);
    return [];
  }
  return value.split(' ').map((path) => path.slice(1));
}
const first = [...base, ...hints('shell')];
const paths = {
  base,
  login: [...base, ...hints('login')],
  shell: first,
  home: [...first, ...hints('home')],
  list: [...first, ...hints('list')],
};
const downloads = {};
for (const [name, files] of Object.entries(paths)) {
  const total = { files: files.length, raw: 0, gz: 0, br: 0 };
  if (new Set(files).size !== files.length) problems.push(`Duplicate preload for ${name}`);
  for (const f of files) {
    const size = sizeOf(f);
    total.raw += size.raw;
    total.gz += size.gz;
    total.br += size.br;
  }
  const max = BUDGET_KB[name] * KB;
  if (total.br > max) problems.push(`${name} is ${kb(total.br)} brotli, over ${kb(max)}`);
  downloads[name] = total;
}

// Core's own pages (the share link's, the GitHub App hand-over): each document and what it names
const own = {};
for (const [name, max] of Object.entries(OWN_KB)) {
  const document = `own-pages/${name}.html`;
  if (!existsSync(join(DIST, document))) {
    problems.push(`${document} is missing: the web build makes Core's own pages after the app (scripts/build-ui.mjs)`);
    continue;
  }
  const page = readFileSync(join(DIST, document), 'utf8');
  const named = [...new Set(Array.from(page.matchAll(/(?:src|href)="\/(own-pages\/[^"]+\.(?:js|css))"/g), (m) => m[1]))];
  const total = { files: named.length + 1, raw: 0, gz: 0, br: 0 };
  for (const f of [document, ...named]) {
    const size = sizeOf(f);
    total.raw += size.raw;
    total.gz += size.gz;
    total.br += size.br;
    if (size.raw >= 1024 && /\.(js|css)$/.test(f))
      for (const ext of ['.br', '.gz'])
        if (!existsSync(join(DIST, f + ext))) problems.push(`${f}${ext} is missing (packages/web/compress.mjs makes it as the build ends)`);
  }
  if (!named.some((f) => f.endsWith('.js')) || !named.some((f) => f.endsWith('.css')))
    problems.push(`${document} names no script or no sheet`);
  if (total.br > max * KB) problems.push(`${document} is ${kb(total.br)} brotli, over ${kb(max * KB)}`);
  // a page outside the app loads nothing of the app's and nothing from elsewhere
  const stray = Array.from(page.matchAll(/(?:src|href)="(\/assets\/[^"]+|https?:[^"]+)"/g), (m) => m[1]);
  if (stray.length) problems.push(`${document} loads ${stray.join(', ')}: Core's own pages are made of their own files only`);
  own[name] = total;
}

// every chunk
const assets = readdirSync(join(DIST, 'assets')).filter((f) => /\.(js|css)$/.test(f));
const rows = [];
for (const f of assets) {
  const s = sizeOf(`assets/${f}`);
  const name = f.replace(/-[A-Za-z0-9_-]{8}\.(js|css)$/, '');
  const max = LARGE[name] ?? CHUNK_MAX_BR;
  rows.push({ file: f, ...s, max });
  if (s.br > max) problems.push(`assets/${f} is ${kb(s.br)} brotli, over ${kb(max)}`);
  if (s.raw >= 1024)
    for (const ext of ['.br', '.gz'])
      if (!existsSync(join(DIST, 'assets', f + ext)))
        problems.push(`assets/${f}${ext} is missing (packages/web/compress.mjs makes it as the build ends)`);
}

// the English words in the first download: every message of the web's catalogs whose key is there (as the build writes
// a catalog: "key":"text")
const enDir = resolve(import.meta.dirname, '../packages/web/src/i18n/en');
const catalog = {};
for (const f of readdirSync(enDir).filter((f) => f.endsWith('.ts') && f !== 'index.ts'))
  Object.assign(catalog, (await import(pathToFileURL(join(enDir, f)).href)).default);
const firstJs = first
  .filter((f) => f.endsWith('.js'))
  .map((f) => readFileSync(join(DIST, f), 'utf8'))
  .join('\n');
const inFirst = Object.keys(catalog).filter((k) => firstJs.includes(`${JSON.stringify(k)}:`));
const wordsBr = br(Buffer.from(inFirst.map((k) => `${JSON.stringify(k)}:${JSON.stringify(catalog[k])}`).join(',')));
if (wordsBr > WORDS_MAX_BR)
  problems.push(`the English words in the first download (${inFirst.length} messages) are ${kb(wordsBr)} brotli, over ${kb(WORDS_MAX_BR)}`);

// no two chunks import each other, however far round: a cycle leaves one reading an export the other has not set up
// yet, and the app does not start (a library's chunk group without its dependencies did that, vite.config.ts VENDOR)
{
  const js = assets.filter((f) => f.endsWith('.js'));
  const deps = new Map(
    js.map((f) => [
      f,
      [...readFileSync(join(DIST, 'assets', f), 'utf8').matchAll(/(?:from|import)\s*"\.\/([^"]+\.js)"/g)].map((m) => m[1]),
    ]),
  );
  const state = new Map();
  const walk = (f, path) => {
    if (state.get(f) === 'done') return;
    if (state.get(f) === 'open') return void problems.push(`chunks import each other: ${[...path.slice(path.indexOf(f)), f].join(' → ')}`);
    state.set(f, 'open');
    for (const d of deps.get(f) ?? []) walk(d, [...path, f]);
    state.set(f, 'done');
  };
  for (const f of js) walk(f, []);
}

// the icons in the first download are the window's own: an Etro icon only a page draws comes with that page
// (packages/web/etro-icons.mjs splits Etro's icon categories into a module per icon and writes etro-icons.json)
let icons = { first: [], window: [] };
if (!existsSync(join(DIST, 'etro-icons.json')))
  problems.push('etro-icons.json is missing: the build splits Etro’s icons with packages/web/etro-icons.mjs (vite.config.ts)');
else {
  icons = JSON.parse(readFileSync(join(DIST, 'etro-icons.json'), 'utf8'));
  const drawn = new Set(icons.window);
  const stray = icons.first.filter((n) => !drawn.has(n));
  if (stray.length)
    problems.push(
      `icons in the first download the window does not draw: ${stray.join(', ')} (a module the window loads brings it: import it in the page that draws it)`,
    );
}

if (process.argv.includes('--json'))
  console.log(
    JSON.stringify({ first: downloads.shell, downloads, own, messages_in_first: inFirst.length, words_br: wordsBr, chunks: rows }, null, 2),
  );
else {
  for (const [name, total] of Object.entries(downloads)) {
    console.log(
      `${name}: ${total.files} files, ${kb(total.raw)} raw, ${kb(total.gz)} gzip, ${kb(total.br)} brotli (budget ${kb(BUDGET_KB[name] * KB)})`,
    );
  }
  for (const [name, total] of Object.entries(own)) {
    console.log(
      `own page ${name}: ${total.files} files, ${kb(total.raw)} raw, ${kb(total.gz)} gzip, ${kb(total.br)} brotli (budget ${kb(OWN_KB[name] * KB)})`,
    );
  }
  console.log(
    `English words in the signed-in shell: ${inFirst.length} of ${Object.keys(catalog).length} messages, ${kb(wordsBr)} brotli (budget ${kb(WORDS_MAX_BR)})`,
  );
  console.log(`Etro icons in the entry: ${icons.first.length}, the ones the window draws`);
  const big = rows.sort((a, b) => b.br - a.br).slice(0, 5);
  console.log(`largest chunks (brotli): ${big.map((r) => `${r.file} ${kb(r.br)}`).join(', ')}`);
}
if (problems.length) {
  for (const p of problems) console.error(`bundle-budget: ${p}`);
  process.exitCode = 1;
} else if (!process.argv.includes('--json')) console.log(`bundle-budget: ${assets.length} chunks within their budgets`);
