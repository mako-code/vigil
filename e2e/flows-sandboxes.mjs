#!/usr/bin/env node
// Sandboxes against a running Core whose sandboxes are the stand-in msb (packages/core/test/fake-msb.ts:
// VIGIL_MSB_BIN, VIGIL_MSB_HYPERVISOR=assume; never a real msb), signed in as admin / vigil-admin-pw. The list, then
// New sandbox through to its page in English and in German (each boot followed to done before the page opens), and on
// the page: a command run in Run with its output, the logs following it, a terminal typed into, Stop (which asks
// first), Start and Restart followed to their end, Inspect, a setting saved and read back, every tab drawn in both
// languages, the language switched live; no console error and no failed request. Frames of the list, New sandbox and
// every tab in English and German, light and dark, at 390, 1440 and 1920 go to <out dir>. Everything it makes is named
// flows-sbx-<run>-* and destroyed and deleted at the end.
//   node e2e/flows-sandboxes.mjs <core> [<out dir>] [--no-shots]
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import enSandbox from '../packages/web/src/i18n/en/sandbox.ts';
import deSandbox from '../packages/web/src/i18n/de/sandbox.ts';
import enParts from '../packages/web/src/i18n/en/parts.ts';
import deParts from '../packages/web/src/i18n/de/parts.ts';
import enApppage from '../packages/web/src/i18n/en/apppage.ts';
import deApppage from '../packages/web/src/i18n/de/apppage.ts';
import enState from '../packages/web/src/i18n/en/state.ts';
import deState from '../packages/web/src/i18n/de/state.ts';

/** a message in a language, as the page says it ({x} filled in; the keys used here have no plural or select) */
const WORDS = { en: { ...enSandbox, ...enParts, ...enApppage, ...enState }, de: { ...deSandbox, ...deParts, ...deApppage, ...deState } };
const w = (lang, key, values = {}) => WORDS[lang][key].replace(/\{(\w+)\}/g, (m, k) => (k in values ? String(values[k]) : m));
const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const shots = !process.argv.includes('--no-shots');
const core = args[0] ?? 'http://127.0.0.1:8596';
const out = args[1] ?? '/tmp/vigil-shots/flows';
mkdirSync(out, { recursive: true });
const run = Date.now().toString(36).slice(-5);
const NAME = (lang) => `flows-sbx-${run}-${lang}`;
const failures = [];
const check = (ok, what) => {
  console.log(ok ? '  ok  ' : '  FAIL', what);
  if (!ok) failures.push(what);
};

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
await ctx.addInitScript(() => {
  try {
    if (!localStorage.getItem('vigil:theme')) localStorage.setItem('vigil:theme', 'light');
  } catch {}
});
check((await ctx.request.post(`${core}/auth/login`, { data: { username: 'admin', password: 'vigil-admin-pw' } })).ok(), 'signed in');
const call = async (n, params = {}) => {
  const r = await ctx.request.post(`${core}/api/v1/${n}`, { data: params });
  return r.ok() ? r.json() : { error: r.status(), body: await r.text() };
};
await call('SetUserLanguage', { language: 'en' });
const servers = await call('ListMicrosandboxServers');
check(Array.isArray(servers) && servers.some((s) => s.available), 'a server runs sandboxes (the stand-in msb)');
const made = [];

const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
page.on('pageerror', (e) => errors.push(String(e)));
page.on('requestfailed', (r) => !/\/ws$/.test(r.url()) && errors.push(`failed ${r.url()} ${r.failure()?.errorText}`));
page.on('response', (r) => r.status() >= 400 && errors.push(`${r.status()} ${r.url()}`));
// every call and stream the pages make: each one listed below (what these pages are for) must be made
const calls = new Set();
page.on('request', (r) => {
  const m = /\/api\/v1\/(\w+)/.exec(r.url());
  if (m) calls.add(m[1]);
});
page.on('websocket', (ws) =>
  ws.on('framesent', (f) => {
    const m = /"t":"stream".*?"kind":"(\w+)"/.exec(String(f.payload));
    if (m) calls.add(`WS ${m[1]}`);
  }),
);
const settle = (ms = 700) => page.waitForTimeout(ms);
const slot = () => page.locator('[data-page-slot]').first();
const openStep = () => slot().locator('[data-slot=step-form-step][aria-current=step]');
const cont = () => openStep().locator('[data-slot=step-form-continue]').click();
const header = async () => ((await slot().locator('[data-page-part="0"]').first().innerText()) || '').replace(/\s+/g, ' ');
const tabTo = async (lang, key) => {
  await slot()
    .getByRole('tab', { name: w(lang, key), exact: true })
    .click();
  await settle(900);
};
/** the header says the state's word (the store follows Core's events) */
const waitState = async (word, timeout = 30000) => {
  const from = Date.now();
  while (Date.now() - from < timeout) {
    if ((await header()).includes(word)) return true;
    await page.waitForTimeout(300);
  }
  return false;
};
const waitText = async (re, timeout = 20000, where = () => slot()) => {
  const from = Date.now();
  while (Date.now() - from < timeout) {
    if (re.test(await where().innerText())) return true;
    await page.waitForTimeout(400);
  }
  return false;
};
/** a run started by a header button reaches its end (the store's runs) */
const lastRunOf = async (id, op) => {
  const all = await call('ListActivity', { target: { type: 'Sandbox', id }, limit: 20 });
  return (Array.isArray(all) ? all : []).find((u) => u.operation === op);
};
const waitRun = async (id, op, timeout = 60000) => {
  const from = Date.now();
  while (Date.now() - from < timeout) {
    const u = await lastRunOf(id, op);
    if (u && u.status === 'Complete') return u;
    await page.waitForTimeout(500);
  }
  return null;
};

// ------------------------------------------------------------------ the list
await page.goto(`${core}/sandboxes`);
await settle(2000);
check((await header()).includes('Sandboxes'), 'the list opens with its name');

// ------------------------------------------------------------------ New sandbox: its steps
await page.goto(`${core}/sandboxes/new`);
await openStep().waitFor({ timeout: 15000 });
await settle(1200);
check((await slot().locator('[data-slot=flow-summary]').innerText()).includes('alpine-'), 'the name is filled in from the image');
// a summary row opens its step
await slot().locator('[data-slot=flow-summary] li[data-key="size"] button').first().click();
await settle();
check(/Size/.test(await openStep().innerText()), 'a summary row opens its step');
await slot()
  .getByRole('radio', { name: /Medium/ })
  .first()
  .click();
await settle(400);
check((await slot().locator('[data-slot=flow-summary]').innerText()).includes('2 vCPU'), 'a size chosen shows in "The new sandbox"');
// something was chosen: leaving asks first, and staying keeps it
await page.locator('a[href="/sandboxes"]').first().click();
await page.locator('[role=alertdialog]').waitFor({ timeout: 5000 });
check(true, 'leaving after a choice asks first');
await page.locator('[role=alertdialog] [data-slot=alert-dialog-cancel]').click();
await settle();
check(/\/sandboxes\/new/.test(page.url()), 'and staying keeps the flow');
await page.goto(`${core}/sandboxes/new?image=python`);
await openStep().waitFor({ timeout: 15000 });
await settle(800);
check((await slot().locator('[data-slot=flow-summary]').innerText()).includes('python:3.13-slim'), '?image=python chooses the image');

// ------------------------------------------------------------------ New sandbox, through to its page
/** New sandbox in a language: every step, the name typed, Create and boot, the boot to done, the page */
const create = async (lang) => {
  await call('SetUserLanguage', { language: lang });
  await page.goto(`${core}/sandboxes/new`);
  await openStep().waitFor({ timeout: 15000 });
  await settle(1200);
  check((await header()).includes(w(lang, 'sandbox.newSandbox')), `${lang}: New sandbox opens`);
  await cont(); // the server: the first that runs sandboxes is chosen
  await settle();
  await cont(); // the image: Alpine
  await settle();
  await cont(); // the size: Small
  await settle();
  const field = openStep().getByLabel(w(lang, 'parts.name'), { exact: true }).first();
  await field.fill(NAME(lang));
  await settle(400);
  const summary = await slot().locator('[data-slot=flow-summary]').innerText();
  check(summary.includes(NAME(lang)) && summary.includes('alpine'), `${lang}: "The new sandbox" says its name and image`);
  const finish = openStep().locator('[data-slot=step-form-continue]');
  check((await finish.innerText()).includes(w(lang, 'sandbox.createAndDeploy')), `${lang}: the last button names the outcome`);
  await finish.click();
  const ended = await page
    .waitForSelector('[data-page-slot] [data-flow-state="done"], [data-page-slot] [data-flow-state="failed"]', { timeout: 120000 })
    .then((el) => el.getAttribute('data-flow-state'))
    .catch(() => 'never');
  check(ended === 'done', `${lang}: the boot reaches done on the page (${ended})`);
  await page.waitForURL(/\/sandboxes\/[a-f0-9]{24}/, { timeout: 30000 });
  const id = page.url().match(/\/sandboxes\/([a-f0-9]{24})/)[1];
  made.push(id);
  await page.waitForSelector(`[data-page-slot] [data-morph-key="${id}"]`, { timeout: 30000 });
  await settle(1500);
  check((await header()).includes(NAME(lang)), `${lang}: the new sandbox's page opens with its name`);
  check(await waitState(w(lang, 'state.Running')), `${lang}: it runs`);
  return id;
};
const id = await create('en');

// ------------------------------------------------------------------ the page, in English
const en = 'en';
// the Overview: its load read live, how to reach it, the microVM, its runs
check(await waitText(/Load/), 'Overview: its load');
check(await waitText(/of its 1 vCPU/), 'Overview: CPU as a share of its vCPUs');
check(await waitText(/How to reach it/), 'Overview: how to reach it');
check((await waitText(/The microVM/)) && /msb 0\.7/.test(await slot().innerText()), 'Overview: the microVM and its runtime');
check(await waitText(/Recent runs/), 'Overview: its recent runs');

// Run: a command, its output
await tabTo(en, 'sandbox.run');
check(/tab=run\b/.test(page.url()), 'Run opens from its tab');
const word = `hello-flows-${run}`;
await slot().locator('.cm-content').first().click();
await page.keyboard.type(`echo ${word}`);
await slot()
  .getByRole('button', { name: w(en, 'sandbox.run'), exact: true })
  .click();
check(await waitText(new RegExp(word), 30000), 'Run: the command ran and its output shows');
check(await waitText(new RegExp(w(en, 'sandbox.ofTheCommandYouRan'))), 'Run: the output is of the command you ran');

// Logs: what it printed, followed
await tabTo(en, 'sandbox.logs');
check(await waitText(new RegExp(word), 20000), "Logs: the command's output is in its log");

// Terminal: a shell typed into
await tabTo(en, 'sandbox.terminal');
await page.waitForSelector('[data-page-slot] .xterm', { timeout: 20000 });
check(await waitText(/Connected/, 15000), 'Terminal: connected');
await slot().locator('.xterm').first().click();
const termWord = `term-${run}`;
await page.keyboard.type(`echo ${termWord}-$((6*7))`);
await page.keyboard.press('Enter');
check(await waitText(new RegExp(`${termWord}-42`), 15000), 'Terminal: typed into, its answer shows');

// Stop (asks first), Start, Restart
await tabTo(en, 'sandbox.overview');
await slot()
  .locator('[data-page-part="0"]')
  .getByRole('button', { name: w(en, 'sandbox.stop'), exact: true })
  .click();
await page.locator('[role=alertdialog]').waitFor({ timeout: 5000 });
check(true, 'Stop asks first');
await page
  .locator('[role=alertdialog]')
  .getByRole('button', { name: w(en, 'apppage.stopNameNow', { name: NAME(en) }) })
  .click();
check(!!(await waitRun(id, 'StopSandbox')), 'Stop: its run ends');
check(await waitState('Stopped'), 'Stop: the header says Stopped');
check(await waitText(/Not running/), 'Stop: the Overview says it is not running');
await slot()
  .locator('[data-page-part="0"]')
  .getByRole('button', { name: w(en, 'sandbox.start'), exact: true })
  .click();
check(!!(await waitRun(id, 'StartSandbox')), 'Start: its run ends');
check(await waitState('Running'), 'Start: the header says Running');
await slot()
  .locator('[data-page-part="0"]')
  .getByRole('button', { name: w(en, 'sandbox.restart'), exact: true })
  .click();
check(!!(await waitRun(id, 'RestartSandbox')), 'Restart: its run ends');
check(await waitState('Running'), 'Restart: it runs again');

// Runs: every run, the latest open on its log
await tabTo(en, 'sandbox.runs');
check(await waitText(/Run history/), 'Runs: how its runs go');
check(await waitText(/Restart/), 'Runs: its runs listed');

// Inspect: what msb records
await tabTo(en, 'sandbox.inspect');
check(await waitText(/From msb/), 'Inspect: what msb says');
check(await waitText(new RegExp(`flows-sbx-${run}-en|"name"`), 15000), 'Inspect: the JSON shows');

// Settings: a setting saved and read back
await tabTo(en, 'sandbox.settings');
const idle = slot().getByLabel(w(en, 'sandbox.stopWhenIdleFor'), { exact: true }).first();
await idle.fill('5');
await idle.press('Tab');
await settle(400);
await page
  .locator('[data-slot=save-bar]')
  .getByRole('button', { name: w(en, 'parts.save'), exact: true })
  .click();
check(await waitText(new RegExp(w(en, 'parts.saved')), 10000, () => page.locator('[data-slot=save-bar]').first()), 'Settings: Saved');
const saved = await call('GetSandbox', { sandbox: id });
check(saved?.config?.idle_timeout_minutes === 5, `Settings: the setting was saved (${saved?.config?.idle_timeout_minutes})`);
await tabTo(en, 'sandbox.overview');
check(await waitText(/stops after 5/), 'Overview: the saved setting shows on the microVM');

// ------------------------------------------------------------------ the list's row opens the page
await page.goto(`${core}/sandboxes`);
await settle(1500);
await slot().locator(`[data-morph-key="${id}"]`).first().click();
await page.waitForURL(new RegExp(`/sandboxes/${id}`), { timeout: 10000 });
await settle(1200);
check((await header()).includes(NAME(en)), "the list's row opens the sandbox's page");

// ------------------------------------------------------------------ who may act: someone who may only look
const viewer = { username: `flows-sbx-${run}-viewer`, password: `Night-watch-${run}-4471!` };
const person = await call('CreateLocalUser', viewer);
check(!!person?.id, 'a person who may only look');
await call('GrantOnResource', {
  user_target: { type: 'User', id: person.id },
  resource_target: { type: 'Sandbox', id },
  permission: 'View',
});
const vctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
check(
  (await vctx.request.post(`${core}/auth/login`, { data: { username: viewer.username, password: viewer.password } })).ok(),
  'they sign in',
);
const vpage = await vctx.newPage();
vpage.on('pageerror', (e) => errors.push(`viewer: ${String(e)}`));
await vpage.goto(`${core}/sandboxes/${id}`);
await vpage.waitForSelector(`[data-page-slot] [data-morph-key="${id}"]`, { timeout: 20000 });
await vpage.waitForTimeout(2500);
const vhead = vpage.locator('[data-page-slot] [data-page-part="0"]').first();
const buttons = (await vhead.getByRole('button').allInnerTexts()).join(' | ');
check(
  !/\b(Stop|Start|Restart|Redeploy|Deploy)\b/.test(buttons),
  `View: Start, Stop, Restart and Deploy are not drawn (${buttons.replace(/\s+/g, ' ')})`,
);
check((await vpage.locator('[data-page-slot]').getByRole('tab', { name: 'Inspect', exact: true }).count()) === 0, 'View: no Inspect tab');
await vpage.goto(`${core}/sandboxes/${id}?tab=run`);
await vpage.waitForTimeout(1500);
check(
  (await vpage.locator('[data-page-slot]').innerText()).includes(w(en, 'sandbox.commandsNeedExecuteAndTerminal')),
  'View: Run says what it needs',
);
await vpage.goto(`${core}/sandboxes/${id}?tab=settings`);
await vpage.waitForTimeout(1500);
check(
  (await vpage
    .getByRole('note')
    .filter({ hasText: w(en, 'parts.youCanReadThisNot') })
    .isVisible()) && (await vpage.locator('[data-slot=save-bar]').count()) === 0,
  'View: the settings read as values, no save bar',
);
await vctx.close();
await call('DeleteUser', { user: person.id });

// ------------------------------------------------------------------ the language switched live
const switchTo = async (name) => {
  await page.locator('aside, [data-slot=page-shell]').locator('[data-slot=popover-trigger]').filter({ hasText: 'admin' }).first().click();
  await settle();
  await page.getByRole('radio', { name }).click();
  await page.waitForTimeout(1200);
  await page.keyboard.press('Escape');
  await settle();
};
await switchTo('Deutsch');
const german = (await slot().innerText()).replace(/\s+/g, ' ');
check(
  (await page.evaluate(() => document.documentElement.lang)) === 'de' &&
    german.includes(w('de', 'sandbox.theMicrovm')) &&
    german.includes(w('de', 'sandbox.howToReachIt')) &&
    !/\b(How to reach it|Recent runs|Settings|Terminal tab)\b/.test(german),
  'the language switched live: the page in German',
);
await switchTo('English');

// ------------------------------------------------------------------ New sandbox and every tab, in German
const idDe = await create('de');
for (const key of [
  'sandbox.logs',
  'sandbox.terminal',
  'sandbox.run',
  'sandbox.runs',
  'sandbox.inspect',
  'sandbox.settings',
  'sandbox.overview',
]) {
  await tabTo('de', key);
  check(true, `de: ${w('de', key)} opens`);
}
await call('SetUserLanguage', { language: 'en' });

// ------------------------------------------------------------------ frames
const shot = async (n) => {
  await page.waitForTimeout(1300);
  await page.screenshot({ path: join(out, `sandboxes-${n}.png`) });
};
const TABS = ['overview', 'logs', 'terminal', 'run', 'runs', 'inspect', 'settings'];
if (shots)
  for (const lang of ['en', 'de']) {
    await call('SetUserLanguage', { language: lang });
    for (const theme of ['light', 'dark']) {
      await page.evaluate((t) => localStorage.setItem('vigil:theme', t), theme);
      for (const width of [390, 1440, 1920]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`${core}/sandboxes`);
        await settle(1500);
        await shot(`list-${lang}-${theme}-${width}`);
        await page.goto(`${core}/sandboxes/new`);
        await openStep().waitFor({ timeout: 15000 });
        await shot(`new-${lang}-${theme}-${width}`);
        for (const tab of TABS) {
          await page.goto(`${core}/sandboxes/${lang === 'de' ? idDe : id}${tab === 'overview' ? '' : `?tab=${tab}`}`);
          await settle(2500);
          await shot(`page-${tab}-${lang}-${theme}-${width}`);
        }
      }
    }
  }
await call('SetUserLanguage', { language: 'en' });
await page.evaluate(() => localStorage.setItem('vigil:theme', 'light'));

// ------------------------------------------------------------------ what it made goes
for (const x of made) {
  const r = await call('DestroySandbox', { sandbox: x });
  for (let i = 0; r?.id && i < 60; i++) {
    const u = await call('GetRun', { id: r.id });
    if (u && u.status === 'Complete') break;
    await new Promise((res) => setTimeout(res, 500));
  }
  const d = await call('DeleteSandbox', { sandbox: x });
  check(!d.error, `cleaned up ${x}`);
}
const PAGE_CALLS = [
  'GetListActivity',
  'ListMicrosandboxServers',
  'GetSandbox',
  'GetSandboxStatus',
  'GetSandboxStats',
  'NoteRecentlyViewed',
  'InspectSandbox',
  'GetRun',
  'WS sandbox_logs',
  'WS sandbox_exec',
];
const missing = PAGE_CALLS.filter((x) => !calls.has(x));
check(!missing.length, `every call these pages are for is made${missing.length ? `; not: ${missing.join(', ')}` : ''}`);
check(errors.length === 0, `no console errors or failed requests${errors.length ? `: ${errors.slice(0, 6).join(' | ')}` : ''}`);
await browser.close();
console.log(failures.length ? `\n${failures.length} failed` : '\nevery check passed');
process.exit(failures.length ? 1 : 0);
