// The code editor in the running app (components/CodeEditor.tsx): each page loads only the language it shows (each in
// its own chunk), the merge view only where a diff is drawn, the completion list only where completions are offered,
// and the editor works:
//   1. an app's Compose tab: YAML highlighted, typed into, saved with ⌘S/Ctrl+S (UpdateApp), the text back after
//      a reload, search (Mod-F) opens its panel;
//   2. a workflow's script step: TypeScript highlighted, completions of Vigil's client (`vigil.` offers read, write…);
//   3. a blueprint's YAML (its Files tab), ${{ secrets.VARIABLES }} marked;
//   4. the volume file viewer (read-only): a JSON file highlighted, the editor not editable;
//   5. a diff: a blueprint's pending change drawn side by side by the merge view, changed lines marked.
// Seeds what it needs (names `ed-<run>-…`: an app, a workflow, a blueprint, a volume on the Core's server; removed after).
// Frames at 1440 (dark) in <out>. Prints the JS each page loaded (the editor's chunks by name) and the gzip of all JS
// the compose tab loaded.
//   node e2e/editor-check.mjs <base> [out=/tmp/editor-check] [dist=packages/web/dist] [--measure]
// Env: UX_USER / UX_PASS (admin / vigil-admin-pw); VIGIL_TEST_DOCKER_HOST or DOCKER_HOST for the volume (the Core's Docker).
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { signInPage, WINDOW } from './sign-in-form.mjs';
import { mkdirSync, readFileSync, existsSync } from 'node:fs';
import { docker } from './preview-docker.mjs';
import { gzipSync } from 'node:zlib';
import { join } from 'node:path';

const base = process.argv[2] ?? 'http://localhost:8460';
const out = process.argv[3] ?? '/tmp/editor-check';
const dist = process.argv[4] ?? fileURLToPath(new URL('../packages/web/dist', import.meta.url));
// --measure: only what the compose tab loads (works on any build: the numbers before and after a change)
const MEASURE = process.argv.includes('--measure');
const RUN = `ed-${Date.now().toString(36).slice(-5)}`;
mkdirSync(out, { recursive: true });
let failed = 0;
let passed = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (ok) passed++;
  else failed++;
};

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' });
await ctx.addInitScript(() => {
  try {
    localStorage.setItem('vigil:theme', 'dark');
  } catch {}
});
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(base);
await signInPage(page, process.env.UX_USER ?? 'admin', process.env.UX_PASS ?? 'vigil-admin-pw', { timeout: 30000 });
const api = async (kind, name, body = {}) => {
  const r = await page.evaluate(
    async ([k, n, b]) => {
      const r = await fetch(`/api/v1/${n}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
      return { status: r.status, body: await r.json().catch(() => null) };
    },
    [kind, name, body],
  );
  if (r.status !== 200) throw new Error(`${name}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};

const EDITOR = /^(codemirror|cm-[a-z-]+|toml|dockerfile|shell|properties|CodeEditor|vigil-completions)$/;

// ------------------------------------------------------------------ seed
const servers = await api('read', 'ListServers');
const server = servers.find((s) => s.config?.local || s.info?.local) ?? servers.find((s) => s.state === 'Ok') ?? servers[0];
const compose = 'services:\n  web:\n    image: busybox:1.37\n    command: ["sleep", "3600"]\n';
const app = await api('write', 'CreateApp', { name: `${RUN}-web`, config: { server_id: server.id, compose: compose } });
// what the compose tab loads
{
  const mctx = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    colorScheme: 'dark',
    storageState: await ctx.storageState(),
  });
  const mp = await mctx.newPage();
  const js = [];
  mp.on('request', (r) => {
    const u = new URL(r.url());
    if (u.pathname.startsWith('/assets/') && u.pathname.endsWith('.js')) js.push(u.pathname.slice('/assets/'.length));
  });
  await mp.goto(`${base}/apps/${app.id}?tab=compose`);
  await mp.waitForSelector('[data-slot=code-editor] .cm-content', { timeout: 30000 });
  await mp
    .waitForFunction(() => document.querySelectorAll('[data-slot=code-editor] .cm-content span[class^="ͼ"]').length > 3, null, {
      timeout: 15000,
    })
    .catch(() => {});
  await mp.waitForTimeout(1500);
  const sizes = js.map((f) => [f, existsSync(join(dist, 'assets', f)) ? gzipSync(readFileSync(join(dist, 'assets', f))).length : 0]);
  const total = sizes.reduce((a, [, b]) => a + b, 0);
  const ed = sizes.filter(([f]) => EDITOR.test(f.replace(/-[A-Za-z0-9_-]{8}\.js$/, '')));
  console.log(
    `compose tab: ${js.length} JS files, ${(total / 1024).toFixed(1)} KB gzip; the editor's: ${ed.map(([f, b]) => `${f.replace(/-[A-Za-z0-9_-]{8}\.js$/, '')} ${(b / 1024).toFixed(1)}`).join(', ')} (${(ed.reduce((a, [, b]) => a + b, 0) / 1024).toFixed(1)} KB)`,
  );
  // and the dashboard, a page with no editor, for comparison
  js.length = 0;
  await mp.goto(`${base}/`);
  await mp.waitForSelector(WINDOW, { timeout: 30000 });
  await mp.waitForTimeout(2500);
  const dash = js.reduce(
    (a, f) => a + (existsSync(join(dist, 'assets', f)) ? gzipSync(readFileSync(join(dist, 'assets', f))).length : 0),
    0,
  );
  console.log(`dashboard: ${js.length} JS files, ${(dash / 1024).toFixed(1)} KB gzip`);
  await mctx.close();
}
if (MEASURE) {
  await api('write', 'DeleteApp', { app: app.id }).catch(() => {});
  await browser.close();
  process.exit(0);
}
const action = await api('write', 'CreateWorkflow', {
  name: `${RUN}-report`,
  config: {
    steps: [{ kind: 'script', name: 'Report', source: "const apps = await vigil.read('ListApps', {});\nconsole.log(apps.length);\n" }],
  },
});
const yaml = `# the ${RUN} workflow, as declared here\nkind: Workflow\nname: ${RUN}-report\nconfig:\n  steps:\n    - kind: script\n      name: Report\n      source: |\n        console.log("\${{ secrets.GREETING }}");\n`;
// its file declares a script step: the blueprint must allow them (Script steps, off by default)
const sync = await api('write', 'CreateBlueprint', {
  name: `${RUN}-blueprint`,
  config: { file_contents: yaml, managed: false, script_steps: true },
});
await api('write', 'RefreshBlueprintPlan', { blueprint: sync.id });
const vol = `${RUN}-data`;
docker('volume', 'create', vol);
docker(
  'run',
  '--rm',
  '-v',
  `${vol}:/data`,
  'busybox:1.37',
  'sh',
  '-c',
  'printf \'{\\n  "name": "web",\\n  "port": 8080,\\n  "debug": false\\n}\\n\' > /data/config.json',
);

// ------------------------------------------------------------------ helpers
/** open a path in a fresh page load, recording the JS it fetches */
async function visit(path, ready) {
  const js = [];
  const onReq = (r) => {
    const u = new URL(r.url());
    if (u.pathname.startsWith('/assets/') && u.pathname.endsWith('.js')) js.push(u.pathname.slice('/assets/'.length));
  };
  page.on('request', onReq);
  await page.goto(base + path);
  await page.waitForSelector(WINDOW, { timeout: 30000 });
  await ready();
  await page.waitForTimeout(1500);
  page.off('request', onReq);
  return js;
}
const named = (files) => files.map((f) => f.replace(/-[A-Za-z0-9_-]{8}\.js$/, ''));
const editorChunks = (files) => [...new Set(named(files).filter((n) => EDITOR.test(n)))].sort();
/** spans the language's highlighter styled, in the editor whose content is in `lang` (data-language: the language is on) */
const highlighted = (lang, within = '') => page.locator(`${within} .cm-content[data-language="${lang}"] span[class^="ͼ"]`).count();
const ed = (lang) => page.locator(`.cm-content[data-language="${lang}"]`).first();
const shot = (name) => page.screenshot({ path: join(out, `${name}-1440-dark.png`) });
const mod = process.platform === 'darwin' ? 'Meta' : 'Control';

// 1. compose
const composeJs = await visit(`/apps/${app.id}?tab=compose`, () =>
  page.waitForSelector('.cm-content[data-language="yaml"]', { timeout: 20000 }),
);
const cChunks = editorChunks(composeJs);
console.log(`compose tab (with the idle preload): ${composeJs.length} JS files; editor chunks: ${cChunks.join(' ')}`);
check(
  'the compose tab loads the editor and YAML; no other language, merge view or completion list (even with every page preloaded)',
  cChunks.includes('codemirror') &&
    cChunks.includes('cm-yaml') &&
    !cChunks.some((c) => /typescript|json|toml|merge|autocomplete|completions|dockerfile|shell|properties/.test(c)),
  cChunks.join(' '),
);
check('… its YAML is highlighted', (await highlighted('yaml')) > 3, `${await highlighted('yaml')} spans`);
await ed('yaml').click();
await page.keyboard.press(`${mod}+End`);
await page.keyboard.type('    restart: unless-stopped\n');
await page.waitForTimeout(300);
await shot('compose-edited');
await page.keyboard.press(`${mod}+s`);
await page.waitForTimeout(1500);
const saved = (await api('read', 'GetApp', { app: app.id })).config.compose;
check('typed YAML is saved with the save key (UpdateApp)', saved.includes('restart: unless-stopped'), JSON.stringify(saved.slice(-60)));
await page.reload();
await page.waitForSelector('.cm-content[data-language="yaml"]', { timeout: 20000 });
await page.waitForTimeout(800);
check('… and is there after a reload', (await ed('yaml').innerText()).includes('restart: unless-stopped'));
await ed('yaml').click();
await page.keyboard.press(`${mod}+f`);
await page.waitForTimeout(300);
check('search opens its panel', (await page.locator('[data-slot=code-editor] .cm-search').count()) > 0);
await page.keyboard.press('Escape');

// 2. the workflow's script step
const actionJs = await visit(`/workflows/${action.id}?tab=steps`, () =>
  page.waitForSelector('.cm-content[data-language="ts"]', { timeout: 20000 }),
);
const aChunks = editorChunks(actionJs);
console.log(`workflow page: editor chunks: ${aChunks.join(' ')}`);
check(
  "the workflow page loads TypeScript, the completion list and Vigil's completions, not YAML or the merge view",
  aChunks.includes('cm-typescript') &&
    aChunks.includes('cm-autocomplete') &&
    aChunks.includes('vigil-completions') &&
    !aChunks.some((c) => /yaml|merge|toml/.test(c)),
  aChunks.join(' '),
);
check('… its TypeScript is highlighted', (await highlighted('ts')) > 3, `${await highlighted('ts')} spans`);
await ed('ts').click();
await page.keyboard.press(`${mod}+End`);
await page.keyboard.type('vigil.');
await page.waitForSelector('.cm-vigil-complete', { timeout: 5000 }).catch(() => {});
const options = await page.locator('.cm-vigil-complete .cm-completionLabel').allTextContents();
check("typing `vigil.` offers the client's calls", options.includes('read') && options.includes('write'), options.slice(0, 8).join(', '));
await shot('action-completions');
await page.keyboard.type("read('ListAp");
await page.waitForTimeout(300);
// inside the quotes the list opens when asked (the page says: ⌘ Space completes every call by name)
if (!(await page.locator('.cm-vigil-complete').count())) await page.keyboard.press(`${mod}+Space`);
await page.waitForTimeout(500);
const calls = await page.locator('.cm-vigil-complete .cm-completionLabel').allTextContents();
check(
  "… and inside read('…') the read calls",
  calls.some((c) => c.startsWith('ListApps')),
  calls.slice(0, 6).join(', '),
);
await shot('action-completions-calls');
await page.keyboard.press('Escape');

// 3. the sync's YAML
const syncJs = await visit(`/blueprints/${sync.id}?tab=files`, () =>
  page.waitForSelector('.cm-content[data-language="yaml"]', { timeout: 20000 }),
);
const sChunks = editorChunks(syncJs);
console.log(`sync page: editor chunks: ${sChunks.join(' ')}`);
check(
  "the sync's Files tab loads YAML, not TypeScript, TOML or the merge view",
  sChunks.includes('cm-yaml') && !sChunks.some((c) => /typescript|toml|merge/.test(c)),
  sChunks.join(' '),
);
check(
  '… its YAML is highlighted, ${{ secrets.GREETING }} marked as a variable',
  (await highlighted('yaml')) > 2 && (await page.locator('.cm-content[data-language="yaml"] .cm-vigil-var').count()) > 0,
  `${await highlighted('yaml')} spans`,
);
await shot('sync-yaml');

// 4. the volume file viewer
// the files as columns (pages/volume/columns.tsx), a file opened in the read-only viewer beside them
const PREVIEW = '[data-slot=code-editor][data-readonly]';
await visit(`/volumes/${server.id}/${vol}?tab=files`, () => page.waitForSelector('[data-col]', { timeout: 20000 }));
await page.locator('[data-col]').filter({ hasText: 'config.json' }).first().click();
await page.waitForSelector(`${PREVIEW} .cm-content[data-language="json"]`, { timeout: 20000 });
await page.waitForTimeout(1200);
check(
  'the volume viewer shows a JSON file highlighted, read only',
  (await highlighted('json', PREVIEW)) > 2 && (await page.locator(`${PREVIEW} .cm-content`).getAttribute('contenteditable')) === 'false',
  `${await highlighted('json', PREVIEW)} spans`,
);
check('… its text is the file', (await page.locator(`${PREVIEW} .cm-content`).innerText()).includes('"port": 8080'));
await shot('volume-json');

// 5. a diff: the sync's pending change (its row on the Overview opens the change: the workflow now beside the file's)
const DIFF = '[data-slot=code-diff]';
const diffJs = await visit(`/blueprints/${sync.id}`, () =>
  page.getByText(`${RUN}-report`, { exact: true }).first().waitFor({ timeout: 20000 }),
);
if (!(await page.locator(DIFF).count())) await page.getByText(`${RUN}-report`, { exact: true }).first().click();
await page.waitForSelector(`${DIFF} .cm-editor`, { timeout: 15000 }).catch(() => {});
await page.waitForTimeout(800);
const dChunks = editorChunks(diffJs);
console.log(`sync pending: editor chunks: ${dChunks.join(' ')}`);
check('the pending change loads the merge view (and YAML)', dChunks.includes('cm-merge') && dChunks.includes('cm-yaml'), dChunks.join(' '));
check(
  '… which draws both sides, the change marked, in YAML',
  (await page.locator(`${DIFF} .cm-editor`).count()) === 2 &&
    (await page.locator(`${DIFF} .cm-changedLine, ${DIFF} .cm-deletedChunk`).count()) > 0 &&
    (await page.locator(`${DIFF} .cm-content[data-language="yaml"]`).count()) === 2,
  `${await page.locator(`${DIFF} .cm-editor`).count()} editors`,
);
await page
  .locator(DIFF)
  .scrollIntoViewIfNeeded()
  .catch(() => {});
await shot('sync-diff');

check('no page errors', !errors.length, errors.join('; '));

// ------------------------------------------------------------------ clean up
await api('write', 'DeleteApp', { app: app.id }).catch(() => {});
await api('write', 'DeleteBlueprint', { blueprint: sync.id }).catch(() => {});
await api('write', 'DeleteWorkflow', { workflow: action.id }).catch(() => {});
try {
  docker('volume', 'rm', vol);
} catch {}
await browser.close();
console.log(failed ? `\n${failed} failed, ${passed} passed` : `\nall passed (${passed})`);
process.exit(failed ? 1 : 0);
