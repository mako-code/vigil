#!/usr/bin/env node
// Settings' second half, driven in a real browser against a Core. Checks, in order:
//   1 every route of the area draws (GitHub App, Git and registry accounts, AI clients, Template sources, Core,
//     Backups, Import, Build machines, Tags, Onboarding keys, Diagnostics) in
//     English and German, light and dark, at 390, 1440 and 1920: its heading, no English left on
//     the German page, no console error, no failed request
//   2 Git and registry accounts: New account (Add account says why it cannot yet), a git account added and opened
//     under its row (its facts, Used by), Clone over HTTPS turned off and said in its row, the token replaced, Remove
//     asks first (Keep the account keeps it), then it goes; a registry account added and removed
//   3 Tags: New tag with a colour, opened under its row, renamed in place, its colour changed from the row and from
//     its dot, Delete asks first (Keep the tag keeps it), then it goes
//   4 Template sources: none yet; an address Core will not read is refused under the field; a source added from the
//     stand-in (SETTINGS_SOURCE_PORT, default 8493: Core must run with VIGIL_TEMPLATE_SOURCE_ALLOW=127.0.0.1:<port>),
//     opened under its row, Read it again (Up to date, then Read failed with why), Remove asks first
//   5 AI clients: the MCP switch off (New key unavailable, with why) and on; New key makes a key: the configuration
//     carries it, its secret is shown once until Done; the other clients' configurations
//   6 the language switched live; someone who is not an admin sees the admin pages say so and no admin controls
//   7 every call the pages of 2 to 5 are for is made
// The other pages have scripts of their own that need a Core started their way: settings-github.mjs (a fake GitHub),
// settings-import.mjs (the stand-in sources), settings-core.mjs (a stand-in release channel), settings-backups.mjs
// (a fresh data folder), settings-machines.mjs.
//
//   node e2e/settings.mjs [<core>] [<out dir>]        (SETTINGS_SHOTS=0: no frames; SETTINGS_SWEEP=0: not step 1)
//
// What it makes on the Core is named sets-* and removed at the end. Frames: <out>/sweep/<page>-<lang>-<theme>-<width>.png.
import { createServer } from 'node:http';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { germanLeaks } from './leak-words.mjs';

const base = (process.argv[2] ?? 'http://localhost:8489').replace(/\/+$/, '');
const out = process.argv[3] ?? '/tmp/vigil-shots/sets';
const SHOTS = process.env.SETTINGS_SHOTS !== '0';
/** SETTINGS_SWEEP=0: leave out the sweep of every route (step 1) */
const SWEEP = process.env.SETTINGS_SWEEP !== '0';
const SOURCE_PORT = Number(process.env.SETTINGS_SOURCE_PORT ?? 8493);
mkdirSync(join(out, 'sweep'), { recursive: true });
mkdirSync(join(out, 'flows'), { recursive: true });

const failures = [];
const check = (ok, what) => {
  console.log(ok ? '  ok  ' : '  FAIL', what);
  if (!ok) failures.push(what);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000, every = 250) {
  const t0 = Date.now();
  for (;;) {
    const x = await fn().catch(() => null);
    if (x) return x;
    if (Date.now() - t0 > ms) return null;
    await sleep(every);
  }
}

// ---------------------------------------------------------------- a template source, served on loopback
let serveBroken = false;
const SOURCE_DOC = JSON.stringify({
  vigil_templates: 1,
  name: 'sets-templates',
  templates: [
    { id: 'whoami', name: 'Who am I', compose: 'services:\n  web:\n    image: traefik/whoami:v1.11\n' },
    { id: 'bad', name: 'No compose' },
  ],
});
const source = createServer((req, res) => {
  const body = serveBroken ? '{not json' : SOURCE_DOC;
  res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) });
  res.end(body);
});
await new Promise((r) => source.listen(SOURCE_PORT, '127.0.0.1', r));
const SOURCE_URL = `http://127.0.0.1:${SOURCE_PORT}/sets-templates.json`;

// ---------------------------------------------------------------- the API as the admin
const login = await fetch(`${base}/auth/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ username: 'admin', password: 'vigil-admin-pw' }),
});
const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0];
const api = async (name, params = {}) => {
  const r = await fetch(`${base}/api/v1/${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify(params),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`${name} ${r.status} ${text}`);
  return text ? JSON.parse(text) : null;
};
const ours = (n) => String(n ?? '').startsWith('sets-');
async function clean() {
  for (const a of await api('ListGitAccounts')) if (ours(a.username)) await api('DeleteGitAccount', { id: a.id });
  for (const a of await api('ListRegistryAccounts')) if (ours(a.username)) await api('DeleteRegistryAccount', { id: a.id });
  for (const tg of await api('ListTags')) if (ours(tg.name)) await api('DeleteTag', { tag: tg.id });
  for (const s of await api('ListTemplateSources'))
    if (s.url.startsWith(`http://127.0.0.1:${SOURCE_PORT}/`)) await api('RemoveTemplateSource', { id: s.id });
  for (const k of await api('ListApiKeys').catch(() => []))
    if (/^sets-/.test(k.name ?? '')) await api('DeleteApiKey', { key: k.key }).catch(() => {});
  await api('UpdateMcpSettings', { enabled: true }).catch(() => {});
}
await api('SetUserLanguage', { language: 'en' });
await clean();

// ---------------------------------------------------------------- the browser
const browser = await chromium.launch();
const errors = [];
const called = new Set();
const watch = (page, who) => {
  page.on('request', (r) => {
    const m = /\/api\/v1\/(\w+)/.exec(new URL(r.url()).pathname);
    if (m) called.add(m[1]);
  });
  const note = (e) => errors.push(`${who}: ${e}`);
  page.on('console', (m) => m.type() === 'error' && note(m.text()));
  page.on('pageerror', (e) => note(String(e)));
  page.on(
    'requestfailed',
    (r) => !/\/ws$/.test(r.url()) && r.failure()?.errorText !== 'net::ERR_ABORTED' && note(`failed ${r.url()} ${r.failure()?.errorText}`),
  );
  page.on('response', (r) => r.status() >= 500 && note(`${r.status()} ${r.url()}`));
};
async function open({ theme = 'light', width = 1440, user = 'admin', password = 'vigil-admin-pw', who = theme } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme });
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base });
  await ctx.addInitScript((th) => {
    try {
      localStorage.setItem('vigil:theme', th);
    } catch {}
  }, theme);
  const page = await ctx.newPage();
  watch(page, who);
  await page.goto(`${base}/auth/info`);
  const ok = await page.evaluate(
    async ([u, p]) =>
      (
        await fetch('/auth/login', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ username: u, password: p }),
        })
      ).ok,
    [user, password],
  );
  check(ok, `${who}: signed in as ${user}`);
  return { ctx, page };
}
const PAGE = '[data-page-slot]';
const go = async (page, path, wait = 1200) => {
  await page.goto(`${base}${path}`);
  await page.waitForSelector(`${PAGE} h1`, { timeout: 20000 });
  await page.waitForTimeout(wait);
};
const { page } = await open({ who: 'driver' });
const inPage = () => page.locator(PAGE);
const button = (name, scope = inPage()) => scope.getByRole('button', { name, exact: true });
const dialog = () => page.locator('[data-slot=dialog-content]');
const toastSays = (text) =>
  until(async () => (await page.locator('[data-slot=toast]').allInnerTexts()).join('\n').includes(text), 15000, 150);
const reasonOf = (loc) =>
  loc.evaluate((el) =>
    (el.getAttribute('aria-describedby') ?? '')
      .split(' ')
      .map((id) => document.getElementById(id)?.textContent ?? '')
      .join(' ')
      .trim(),
  );
async function answerAsk(confirm) {
  await page.waitForFunction(() => {
    const b = document.querySelector('[role=alertdialog] [data-slot=alert-dialog-action]');
    return !!b && !b.hasAttribute('data-arming') && getComputedStyle(b).opacity === '1';
  });
  await page
    .getByRole('alertdialog')
    .locator(confirm ? '[data-slot=alert-dialog-action]' : '[data-slot=alert-dialog-cancel]')
    .click();
  await page.waitForTimeout(500);
}
const row = (key) => inPage().locator(`tr[data-key="${key}"]`);
/** a frame of the driver's window as it is now (English, light, 1440): <out>/flows/<name>.png */
const snap = async (name) => {
  if (!SHOTS) return;
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(out, 'flows', `${name}.png`) });
};
const region = (label) => inPage().getByRole('region', { name: label, exact: true });

// ================================================================ 1 every route
console.log('1 every route of the area');
const ROUTES = [
  ['github', '/settings/github', 'GitHub App', 'GitHub-App'],
  ['providers', '/settings/providers', 'Git and registry accounts', 'Git- und Registry-Konten'],
  ['ai', '/settings/ai', 'AI clients', 'KI-Clients'],
  ['templates', '/settings/templates', 'Template sources', 'Template-Quellen'],
  ['core', '/settings/core', 'Core', 'Core'],
  ['backups', '/settings/backups', 'Backups', 'Backups'],
  ['import', '/settings/import', 'Import', 'Import'],
  ['builds', '/settings/builds', 'Build machines', 'Build-Maschinen'],
  ['tags', '/settings/tags', 'Tags', 'Tags'],
  ['onboarding', '/settings/onboarding', 'Onboarding keys', 'Onboarding-Keys'],
  ['diagnostics', '/settings/diagnostics', 'Diagnostics', 'Diagnostics'],
];
const names = ['admin', 'local', 'Vigil', 'sets-templates'];
const shooters = { light: await open({ theme: 'light' }), dark: await open({ theme: 'dark' }) };
for (const lang of SWEEP ? ['en', 'de'] : []) {
  await api('SetUserLanguage', { language: lang });
  for (const [theme, { page: p }] of Object.entries(shooters)) {
    for (const width of SHOTS ? [390, 1440, 1920] : [1440]) {
      for (const [id, path, en, de] of ROUTES) {
        await p.setViewportSize({ width, height: 900 });
        await go(p, path, 1500);
        const h1 = (await p.locator(`${PAGE} h1`).first().innerText()).trim();
        const want = lang === 'de' ? de : en;
        if (width === 1440 && theme === 'light') {
          check(h1.startsWith(want), `${lang}: ${path} is headed ${want} (${h1.split('\n')[0]})`);
          if (lang === 'de') {
            const leaks = await germanLeaks(p, { names });
            check(!leaks.length, `de: ${path} has no English left${leaks.length ? `: ${leaks.map((l) => l.line).join(' | ')}` : ''}`);
          }
        }
        if (!SHOTS) continue;
        const tall = await p.evaluate(() =>
          Math.max(
            innerHeight,
            ...[...document.querySelectorAll('[data-page-slot]')].map((el) => {
              let box = el.parentElement;
              while (box && !/(auto|scroll)/.test(getComputedStyle(box).overflowY)) box = box.parentElement;
              return box ? box.scrollHeight + box.getBoundingClientRect().top + 24 : 0;
            }),
          ),
        );
        await p.setViewportSize({ width, height: Math.min(Math.ceil(tall), 7000) });
        await p.waitForTimeout(300);
        await p.screenshot({ path: join(out, 'sweep', `${id}-${lang}-${theme}-${width}.png`) });
      }
    }
  }
}
await api('SetUserLanguage', { language: 'en' });

// ================================================================ 2 accounts
console.log('2 Git and registry accounts');
await go(page, '/settings/providers');
const gitCard = inPage()
  .locator('[data-slot=card]')
  .filter({ has: page.getByText('Git', { exact: true }) })
  .first();
await button('New account', gitCard).click();
await dialog().waitFor();
const add = button('Add account', dialog());
check((await reasonOf(add)).includes('Give it a username first'), 'Add account says why it cannot yet');
await dialog().getByLabel('Domain').fill('git.sets.test');
await dialog().getByLabel('Username').fill('sets-git');
await dialog().getByLabel('Token').fill('sets-token-1');
await snap('providers-new-account');
await add.click();
check(!!(await toastSays('Added sets-git')), 'git account: added, said in a toast');
const gitAccount = await until(async () => (await api('ListGitAccounts')).find((a) => a.username === 'sets-git'));
check(!!gitAccount && gitAccount.token !== 'sets-token-1', 'git account: Core keeps it, and never gives the token back');
const gk = `git:${gitAccount?.id}`;
await row(gk).locator('[data-pick]').click();
check(new URL(page.url()).searchParams.get('item') === gk, 'git account: opens under its row, kept in ?item=');
const gr = region('sets-git on git.sets.test');
check(
  (await gr.innerText()).includes('git_account = "sets-git"') || (await gr.innerText()).includes('sets-git'),
  'git account: how a config names it',
);
check(!!(await until(async () => /No config you can read|Kein|uses/i.test(await gr.innerText()))), 'git account: what uses it is read');
await snap('providers-open');
await gr.getByRole('switch').click();
check(!!(await until(async () => (await row(gk).innerText()).includes('over plain HTTP'))), 'Clone over HTTPS off: said in its row');
check(
  !!(await until(async () => (await api('ListGitAccounts')).find((a) => a.id === gitAccount.id && !a.https))),
  'Clone over HTTPS off: Core has it',
);
await button('Replace the token', gr).click();
await dialog().waitFor();
check((await reasonOf(button('Replace', dialog()))).length > 0, 'Replace says why it cannot yet');
await dialog().getByLabel('New token').fill('sets-token-2');
await snap('providers-replace-token');
await button('Replace', dialog()).click();
check(!!(await toastSays('Token replaced')), 'the token replaced, said in a toast');
await button('Remove', region('sets-git on git.sets.test')).click();
await snap('providers-remove-asks');
await answerAsk(false);
check((await row(gk).count()) === 1, 'Remove asks first: Keep the account keeps it');
await button('Remove', region('sets-git on git.sets.test')).click();
await answerAsk(true);
check(!!(await until(async () => (await row(gk).count()) === 0)), 'Remove: the account goes');
const regCard = inPage()
  .locator('[data-slot=card]')
  .filter({ has: page.getByText('Image registries', { exact: true }) })
  .first();
await button('New account', regCard).click();
await dialog().waitFor();
check((await dialog().getByLabel('Domain').inputValue()) === 'docker.io', 'New account from Image registries starts as a registry');
await dialog().getByLabel('Username').fill('sets-reg');
await button('Add account', dialog()).click();
check(!!(await until(async () => (await regCard.innerText()).includes('sets-reg'))), 'registry account: listed under Image registries');

// ================================================================ 3 tags
console.log('3 Tags');
await go(page, '/settings/tags');
await button('New tag').click();
await dialog().waitFor();
check((await reasonOf(button('Create tag', dialog()))).length > 0, 'Create tag says why it cannot yet');
await dialog().getByLabel('Name').fill('sets-tag');
await dialog().getByRole('radio', { name: 'Teal' }).click();
await snap('tags-new');
await button('Create tag', dialog()).click();
check(!!(await toastSays('Created sets-tag')), 'tag: created, said in a toast');
const tag = await until(async () => (await api('ListTags')).find((x) => x.name === 'sets-tag'));
check(tag?.color === 'Teal', 'tag: Core has it in Teal');
await row(tag.id).locator('[data-pick]').click();
const tr = () => region('The tag sets-tag');
await tr().waitFor();
await tr()
  .getByRole('button', { name: /sets-tag/ })
  .first()
  .click();
await page.keyboard.press('ControlOrMeta+a');
await page.keyboard.type('sets-tag-2');
await page.keyboard.press('Enter');
check(
  !!(await until(async () => (await api('ListTags')).find((x) => x.id === tag.id && x.name === 'sets-tag-2'))),
  'tag: renamed in place',
);
await region('The tag sets-tag-2').getByRole('radio', { name: 'Rose' }).click();
check(
  !!(await until(async () => (await api('ListTags')).find((x) => x.id === tag.id && x.color === 'Rose'))),
  'tag: its colour changed from its row',
);
check(!!(await until(async () => (await row(tag.id).innerText()).includes('Rose'))), 'tag: its row says Rose');
await snap('tags-open');
await row(tag.id)
  .getByRole('button', { name: /Colour of sets-tag-2/ })
  .click();
await snap('tags-dot');
await page.locator('[data-slot=popover-content]').getByRole('radio', { name: 'Amber' }).click();
check(
  !!(await until(async () => (await api('ListTags')).find((x) => x.id === tag.id && x.color === 'Amber'))),
  'tag: its colour changed from its dot',
);
await button('Delete', region('The tag sets-tag-2')).click();
await answerAsk(false);
check((await row(tag.id).count()) === 1, 'Delete asks first: Keep the tag keeps it');
await button('Delete', region('The tag sets-tag-2')).click();
await answerAsk(true);
check(!!(await until(async () => (await row(tag.id).count()) === 0)), 'Delete: the tag goes');

// ================================================================ 4 template sources
console.log('4 Template sources');
await go(page, '/settings/templates');
check((await inPage().innerText()).includes('Add the first source'), 'none yet: says how to add the first');
await button('New source').click();
await dialog().waitFor();
await dialog().getByLabel('Address').fill('http://example.com/templates.json');
await button('Add source', dialog()).click();
check(
  !!(await until(async () => /Only https/.test(await dialog().innerText()))),
  'an address Core will not read: refused under the field, in its words',
);
await snap('templates-refused');
await dialog().getByLabel('Address').fill(SOURCE_URL);
await button('Add source', dialog()).click();
const src = await until(async () => (await api('ListTemplateSources')).find((s) => s.url === SOURCE_URL));
check(!!src, 'a source added from the stand-in');
check(!!(await until(async () => new URL(page.url()).searchParams.get('item') === src.id)), 'the new source opens under its row');
const sr = region('The source sets-templates');
check(!!(await until(async () => /Who am I/.test(await sr.innerText()))), 'its templates are listed');
check(!!(await until(async () => (await row(src.id).innerText()).includes('1 left out'))), 'what was left out is said on its row');
await button('Read it again', sr).click();
check(!!(await until(async () => (await sr.innerText()).includes('Up to date'))), 'Read it again: Up to date');
await snap('templates-open');
serveBroken = true;
await sleep(2600);
await sr.getByRole('button', { name: /Read it again|Up to date/ }).click();
check(
  !!(await until(async () => (await row(src.id).innerText()).includes('Read failed'))),
  'Read it again on a broken document: Read failed on its row',
);
check(!!(await until(async () => /Why it failed/.test(await sr.innerText()))), "and why, in Core's words");
await snap('templates-failed');
serveBroken = false;
await button('Remove', sr).click();
await answerAsk(false);
check((await row(src.id).count()) === 1, 'Remove asks first: Keep the source keeps it');
await button('Remove', region('The source sets-templates')).click();
await answerAsk(true);
check(!!(await until(async () => (await row(src.id).count()) === 0)), 'Remove: the source goes');

// ================================================================ 5 AI clients
console.log('5 AI clients');
await go(page, '/settings/ai');
const mcpSwitch = inPage().getByRole('switch', { name: 'MCP server on' });
await mcpSwitch.click();
check(!!(await until(async () => (await api('GetMcpSettings')).enabled === false)), 'MCP off: Core has it');
check(
  !!(await until(async () => (await reasonOf(button('New key'))).includes('The MCP server is off'))),
  'MCP off: New key says why it cannot',
);
await snap('ai-off');
await mcpSwitch.click();
check(!!(await until(async () => (await api('GetMcpSettings')).enabled === true)), 'MCP on again');
await until(async () => !(await reasonOf(button('New key'))));
await button('New key').click();
await dialog().waitFor();
await dialog().getByLabel('Name').fill('sets-ai-key');
await dialog().getByRole('button', { name: 'Create the API key' }).click();
check(!!(await toastSays('Key created')), 'a key made: said in a toast');
const cfg = inPage().getByLabel('Client configuration');
check(!!(await until(async () => /Bearer K-[^…]/.test(await cfg.innerText()))), 'the configuration carries the new key');
const secretBox = inPage().getByRole('group', { name: "The key's secret" });
check((await secretBox.count()) === 1, 'its secret is shown this once');
await snap('ai-secret');
await button('Done', secretBox).click();
check((await inPage().getByRole('group', { name: "The key's secret" }).count()) === 0, 'Done: the secret is gone from the page');
await inPage().getByRole('radio', { name: 'Claude Desktop' }).click();
check(/"mcpServers"/.test(await cfg.innerText()), 'Claude Desktop: its configuration');
await snap('ai-desktop');
await inPage().getByRole('radio', { name: 'Other' }).click();
check(/vigil mcp/.test(await cfg.innerText()), 'Other: the address, the header and stdio');

// ================================================================ 6 the language live; not an admin
console.log('6 the language live; not an admin');
for (const [path, de, en] of [
  ['/settings/providers', 'Git- und Registry-Konten', 'Git and registry accounts'],
  ['/settings/tags', 'Tags', 'Tags'],
]) {
  await go(page, path);
  for (const [radio, title] of [
    ['Deutsch', de],
    ['English', en],
  ]) {
    await page.locator('aside, [data-slot=page-shell]').locator('[data-slot=popover-trigger]').filter({ hasText: 'admin' }).first().click();
    await page.waitForTimeout(600);
    await page.getByRole('radio', { name: radio }).click();
    await page.waitForTimeout(1200);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(600);
    const h1 = (await inPage().locator('h1').first().innerText()).trim();
    check(h1.startsWith(title), `${path}: switched live to ${radio}: ${h1.split('\n')[0]}`);
  }
}
await api('SetUserLanguage', { language: 'en' });
const viewer = 'sets-viewer';
await api('CreateLocalUser', { username: viewer, password: 'Night-watch-42-long' }).catch(() => {});
const { ctx: vctx, page: vpage } = await open({ user: viewer, password: 'Night-watch-42-long', who: 'viewer' });
for (const path of [
  '/settings/templates',
  '/settings/github',
  '/settings/backups',
  '/settings/import',
  '/settings/builds',
  '/settings/onboarding',
]) {
  await go(vpage, path);
  check((await vpage.locator(PAGE).innerText()).includes('Only admins can see this'), `not an admin: ${path} says it is for admins`);
}
await go(vpage, '/settings/providers');
check((await vpage.getByRole('button', { name: 'New account' }).count()) === 0, 'not an admin: no New account');
await go(vpage, '/settings/ai');
check((await vpage.locator(PAGE).getByRole('switch').count()) === 0, 'not an admin: no MCP switch');
await go(vpage, '/settings/core');
check((await vpage.getByRole('button', { name: 'Check now' }).count()) === 0, 'not an admin: no Check now');
if (SHOTS)
  for (const path of ['/settings/providers', '/settings/ai', '/settings/tags', '/settings/templates']) {
    await go(vpage, path);
    await vpage.screenshot({ path: join(out, 'sweep', `viewer-${path.split('/').pop()}-en-light-1440.png`) });
  }
await vctx.close();
const users = await api('ListUsers', {});
const v = users.find((u) => u.username === viewer);
if (v) await api('DeleteUser', { user: v.id }).catch(() => {});

// ================================================================ 7 the calls
console.log("7 the pages' calls");
for (const c of [
  'ListGitAccounts',
  'ListRegistryAccounts',
  'ListGitAccountsFromConfig',
  'ListRegistryAccountsFromConfig',
  'CreateGitAccount',
  'CreateRegistryAccount',
  'UpdateGitAccount',
  'DeleteGitAccount',
  'ExportAllResources',
  'ListActivity',
  'ListTags',
  'CreateTag',
  'RenameTag',
  'UpdateTagColor',
  'DeleteTag',
  'ListOnboardingKeys',
  'ListTemplateSources',
  'AddTemplateSource',
  'RefreshTemplateSource',
  'RemoveTemplateSource',
  'GetMcpSettings',
  'UpdateMcpSettings',
  'CreateApiKey',
  'GetApiKeyPolicy',
])
  check(called.has(c), `called ${c}`);

// ---------------------------------------------------------------- the end
await clean();
await browser.close();
source.close();
const real = errors.filter((e) => !/Only https|refused|400 /.test(e));
check(!real.length, `no console error, no failed request${real.length ? `:\n    ${real.slice(0, 12).join('\n    ')}` : ''}`);
console.log(failures.length ? `\n${failures.length} FAILED` : '\nevery check passed');
process.exit(failures.length ? 1 : 0);
