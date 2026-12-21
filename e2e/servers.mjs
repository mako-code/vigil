#!/usr/bin/env node
// The Servers area against a running Core (e2e/README.md), signed in as admin / vigil-admin-pw, on the
// server named `local`:
//   the list      /servers draws the server, Connect a server leads to /servers/new, a card opens the server's page
//   the header    its name, state and facts; Clean up's prunes, each asked first (and kept: never confirmed on a shared
//                 Docker); Terminal; More with every container's start, restart and stop and Rotate keys (its dialog
//                 opened and closed, nothing rotated)
//   Overview      On this server, the usage meters and lines (Live, then 1 h reads the kept stats), Details, Recent
//                 runs, the processes opened from their fold
//   tabs          Containers (the compose projects), Images, Networks, Volumes, Runs and Settings each drawn
//   Settings      a region saved and put back (the save bar, Cmd/Ctrl-S), the maintenance windows' editor
// in English on the light theme and in German on the dark one, at 1440 and 390 wide, with no console error and no
// failed request. The language is the browser's alone (Core's /auth/me is answered with it), so the admin's own choice
// in a shared Core never changes. `--all` then runs the area's other scripts (servers-docker, servers-volumes,
// servers-new) against the same Core.
//   node e2e/servers.mjs <core> [<out dir>] [--all]
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const core = args[0] ?? 'http://127.0.0.1:8483';
const out = args[1] ?? fileURLToPath(new URL('.artifacts/servers', import.meta.url));
mkdirSync(out, { recursive: true });

const failures = [];
const check = (ok, what) => {
  console.log(ok ? '  ok  ' : '  FAIL', what);
  if (!ok) failures.push(what);
};
const browser = await chromium.launch();
let serverId;

async function open({ lang = 'en', theme = 'light', width = 1440, height = 900 } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, colorScheme: theme });
  await ctx.addInitScript(
    ([l, th]) => {
      try {
        localStorage.setItem('vigil:lang', l);
        localStorage.setItem('vigil:theme', th);
      } catch {}
    },
    [lang, theme],
  );
  await ctx.route('**/auth/me', async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    if (body?.user) body.user.language = lang;
    await route.fulfill({ response: res, json: body });
  });
  await ctx.route('**/api/v1/SetUserLanguage', (route) => route.fulfill({ json: {} }));
  const page = await ctx.newPage();
  const errors = [];
  const elsewhere = [];
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    // the window's own (src/shell, lib/router's page loader, i18n's Msg) is not this area's: said at the end, not counted
    (/\/src\/shell\/|at Loaded \(|It was passed a child from Msg/.test(m.text()) ? elsewhere : errors).push(m.text().split('\n')[0]);
  });
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('requestfailed', (r) => !/\/ws$/.test(r.url()) && errors.push(`failed ${r.url()} ${r.failure()?.errorText}`));
  page.on('response', (r) => r.status() >= 400 && errors.push(`${r.status()} ${r.url()}`));
  const res = await ctx.request.post(`${core}/auth/login`, { data: { username: 'admin', password: 'vigil-admin-pw' } });
  check(res.ok(), `signed in (${lang}, ${theme}, ${width})`);
  if (!serverId) {
    const servers = await (await ctx.request.post(`${core}/api/v1/ListServers`, { data: {} })).json();
    serverId = servers.find((s) => s.name === 'local')?.id;
    check(!!serverId, 'the server named local is there');
  }
  return { ctx, page, errors, elsewhere };
}
const settle = (page, ms = 800) => page.waitForTimeout(ms);
const at = (page, q = '') => page.goto(`${core}/servers/${serverId}${q}`);
const body = (page) => page.locator('[data-tab-body]');
const shot = (page, name) => page.screenshot({ path: join(out, `${name}.png`) });
const asked = (page) => page.getByRole('alertdialog');
const done = (errors, elsewhere, what) => {
  check(
    !errors.length,
    `${what}: no console error and no failed request${errors.length ? `: ${[...new Set(errors)].slice(0, 4).join(' | ')}` : ''}`,
  );
  if (elsewhere.length) console.log(`  note ${what}: the window's own: ${[...new Set(elsewhere)].slice(0, 2).join(' | ')}`);
};

// ------------------------------------------------------------------ English, light: every flow
{
  const { ctx, page, errors, elsewhere } = await open();
  // the list
  await page.goto(`${core}/servers`);
  const card = page.locator('[data-morph-key]').filter({ hasText: 'local' }).first();
  await card.waitFor({ timeout: 20000 });
  check(
    await page
      .getByRole('link', { name: /Connect a server/ })
      .or(page.getByRole('button', { name: /Connect a server/ }))
      .first()
      .isVisible(),
    'list: Connect a server is offered',
  );
  await card.click();
  await page.waitForURL(/\/servers\/[^/?]+/, { timeout: 10000 });
  check(page.url().includes(`/servers/${serverId}`), 'list: the card opens the server page');

  // the header
  await page.getByRole('heading', { name: 'local' }).first().waitFor({ timeout: 15000 });
  await page.getByText('Server on Core’s own host').first().waitFor({ timeout: 15000 });
  check(true, 'header: says where it is');
  check(
    await page
      .getByText(/agent v\d/)
      .first()
      .isVisible(),
    "header: says its agent's version",
  );
  await page.getByRole('button', { name: /Clean up/ }).click();
  await page.getByRole('menuitem').first().waitFor({ timeout: 5000 });
  const prunes = [
    'Prune stopped containers',
    'Prune images',
    'Prune unused networks',
    'Remove unused anonymous volumes',
    'Prune build cache',
    'Prune everything unused',
  ];
  for (const p of prunes) check(await page.getByRole('menuitem', { name: p, exact: true }).isVisible(), `Clean up: ${p}`);
  await page.getByRole('menuitem', { name: 'Prune stopped containers' }).click();
  await asked(page).waitFor({ timeout: 5000 });
  check(/Prune stopped containers on local\?/.test(await asked(page).innerText()), 'Clean up: a prune asks first, naming the server');
  await asked(page).getByRole('button', { name: 'Cancel' }).click();
  await settle(page, 400);
  check(!(await asked(page).isVisible()), 'Clean up: Cancel keeps it');
  check(await page.getByRole('link', { name: 'Terminal' }).first().isVisible(), 'header: Terminal is the filled button');
  await page.getByRole('button', { name: 'More' }).first().click();
  await page.getByRole('menuitem').first().waitFor({ timeout: 5000 });
  for (const m of ['Start all containers', 'Restart all containers', 'Stop all containers', 'Rotate keys…', 'Rename…'])
    check(await page.getByRole('menuitem', { name: m, exact: true }).isVisible(), `More: ${m}`);
  check(!(await page.getByRole('menuitem', { name: /Delete/ }).count()), 'More: the local server cannot be deleted');
  await page.getByRole('menuitem', { name: 'Rotate keys…' }).click();
  const keys = page.getByRole('dialog', { name: /Rotate keys on local/ });
  await keys.waitFor({ timeout: 5000 });
  check(/Current key/.test(await keys.innerText()), 'Rotate keys: says the current key');
  await keys.getByRole('button', { name: 'Cancel' }).click();
  await settle(page, 400);

  // Overview
  await body(page).getByText('On this server').first().waitFor({ timeout: 15000 });
  check(await body(page).getByText('Usage').first().isVisible(), 'Overview: Usage');
  check(await body(page).getByText('Details').first().isVisible(), 'Overview: Details');
  check(await body(page).getByText('Recent runs').first().isVisible(), 'Overview: Recent runs');
  const history = page.waitForRequest((r) => r.url().endsWith('/GetServerStatsHistory') && /"hours":1\b/.test(r.postData() ?? ''), {
    timeout: 10000,
  });
  await page.getByRole('radio', { name: '1 h' }).click();
  check(!!(await history.catch(() => null)), 'Overview: 1 h reads the kept stats');
  await page.getByRole('radio', { name: 'Live' }).click();
  const procs = page.waitForRequest((r) => r.url().endsWith('/ListServerProcesses'), { timeout: 10000 });
  await page.getByRole('button', { name: 'Show processes' }).click();
  check(!!(await procs.catch(() => null)), 'Overview: Show processes reads them');
  const procRows = page.locator('#processes table tbody tr');
  await procRows.first().waitFor({ timeout: 10000 });
  check((await procRows.count()) > 0, 'Overview: the processes are listed');
  await shot(page, 'overview-en-light-1440');

  // the tabs
  for (const [q, text] of [
    ['?tab=containers', 'Compose projects'],
    ['?tab=images', 'Images'],
    ['?tab=networks', 'Networks'],
    ['?tab=volumes', 'Volumes'],
    ['?tab=runs', 'All runs'],
  ]) {
    await at(page, q);
    const ok = await body(page)
      .getByText(text)
      .first()
      .waitFor({ timeout: 15000 })
      .then(() => true)
      .catch(() => false);
    check(ok, `${q} draws ${text}`);
  }

  // Settings: a region saved and put back
  await at(page, '?tab=settings');
  const region = page.getByRole('textbox', { name: 'Region' });
  await region.waitFor({ timeout: 15000 });
  const was = await region.inputValue();
  await region.fill('srv-e2e');
  await page.getByRole('button', { name: /^Save/ }).click();
  await page
    .getByText('Saved')
    .first()
    .waitFor({ timeout: 10000 })
    .catch(() => {});
  const saved = await (await ctx.request.post(`${core}/api/v1/GetServer`, { data: { server: serverId } })).json();
  check(saved.config?.region === 'srv-e2e', 'Settings: the region is saved');
  await settle(page, 1500);
  await region.fill(was);
  await settle(page, 300);
  const bar = await page
    .getByRole('button', { name: /^Save/ })
    .innerText()
    .catch(() => '?');
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s');
  await settle(page, 1500);
  console.log(`  note the save bar before Cmd/Ctrl-S said: ${bar.replace(/\s+/g, ' ')}`);
  const back = await (await ctx.request.post(`${core}/api/v1/GetServer`, { data: { server: serverId } })).json();
  check((back.config?.region ?? '') === was, 'Settings: Cmd/Ctrl-S puts it back');
  check(await page.getByRole('button', { name: 'Add a window' }).isVisible(), 'Settings: maintenance windows can be added');
  await shot(page, 'settings-en-light-1440');
  done(errors, elsewhere, 'English, light');
  await ctx.close();
}

// ------------------------------------------------------------------ German, dark: the words
{
  const { ctx, page, errors, elsewhere } = await open({ lang: 'de', theme: 'dark' });
  await at(page);
  await body(page).getByText('Auf diesem Server').first().waitFor({ timeout: 20000 });
  check(await page.getByRole('button', { name: /Aufräumen/ }).isVisible(), 'German: Clean up says Aufräumen');
  for (const w of ['Übersicht', 'Einstellungen']) check(await page.getByRole('tab', { name: w }).isVisible(), `German: the tab ${w}`);
  await shot(page, 'overview-de-dark-1440');
  done(errors, elsewhere, 'German, dark');
  await ctx.close();
}

// ------------------------------------------------------------------ a phone
{
  const { ctx, page, errors, elsewhere } = await open({ width: 390, height: 844 });
  await at(page);
  await body(page).getByText('On this server').first().waitFor({ timeout: 20000 });
  const wide = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  check(!wide, 'phone: no sideways scroll on the page');
  await shot(page, 'overview-en-light-390');
  done(errors, elsewhere, 'phone');
  await ctx.close();
}
await browser.close();

if (process.argv.includes('--all'))
  for (const s of ['servers-docker.mjs', 'servers-volumes.mjs', 'servers-new.mjs']) {
    console.log(`\n${s}`);
    try {
      execFileSync(process.execPath, [fileURLToPath(new URL(s, import.meta.url)), core], { stdio: 'inherit' });
    } catch {
      failures.push(s);
    }
  }

if (failures.length) {
  console.log(`\n${failures.length} failed`);
  process.exit(1);
}
console.log('\nall passed');
