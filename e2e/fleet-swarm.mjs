#!/usr/bin/env node
// The Swarms list and a swarm's page against a running Core or the dev server in front of one
// (e2e/README.md), signed in as admin / vigil-admin-pw, on the swarm e2e/fleet-seed.mjs makes (fleet-swarm,
// with the stack fleet-stack): the list shows the swarm and its row grows into the page; every one of the seven tabs
// draws; a node's menu inspects it; the
// services are grouped by stack, a service opens its tasks and its logs under its row and "All tasks" opens every
// service's; a service inspects; Add a node shows the join command; a config named fleet-sw-* is made, rotated (its four
// steps) and removed (asking first); a maintenance window added to Settings' draft and discarded; the language is switched to German live on the page and back; the dark theme;
// with no console error and no failed request. Frames go to the folder given (default e2e/.artifacts/fleet-swarm).
//   node e2e/fleet-swarm.mjs <core> [<swarm name>] [<out dir>]
import { fileURLToPath } from 'node:url';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const core = process.argv[2] ?? 'http://localhost:5494';
const name = process.argv[3] ?? 'fleet-swarm';
const out = process.argv[4] ?? fileURLToPath(new URL('.artifacts/fleet-swarm', import.meta.url));
mkdirSync(out, { recursive: true });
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
await ctx.request.post(`${core}/api/v1/SetUserLanguage`, { data: { language: 'en' } });
const call = async (n, params = {}) => (await ctx.request.post(`${core}/api/v1/${n}`, { data: params })).json();
const swarm = (await call('ListSwarms')).find((s) => s.name === name);
check(!!swarm, `the swarm ${name} exists (e2e/fleet-seed.mjs makes it)`);
if (!swarm) process.exit(1);
const node = (await call('ListSwarmNodes', { swarm: swarm.id }))[0];
const stack = (await call('ListSwarmStacks', { swarm: swarm.id }))[0];
const services = await call('ListSwarmServices', { swarm: swarm.id });
const svc = services.find((s) => s.stack === stack?.name && s.replicas_desired > 1) ?? services[0];
// a config of this run's own, removed again at the end whatever happens
const config = `fleet-sw-${Date.now().toString(36)}`;

const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
page.on('pageerror', (e) => errors.push(String(e)));
page.on('requestfailed', (r) => !/\/ws$/.test(r.url()) && errors.push(`failed ${r.url()} ${r.failure()?.errorText}`));
page.on('response', (r) => r.status() >= 400 && errors.push(`${r.status()} ${r.url()}`));
const shot = (n) => page.screenshot({ path: join(out, `${n}.png`), fullPage: true });
const settle = (ms = 800) => page.waitForTimeout(ms);
const slot = page.locator('[data-page-slot]');
const tab = (label) => slot.getByRole('tab', { name: new RegExp(`^${label}`) });
const selected = async () => (await slot.locator('[role=tab][aria-selected=true]').first().innerText()).replace(/\s*\d+$/, '').trim();
const dialog = page.locator('[role=dialog]').last();

try {
  // the list, and its row growing into the page
  await page.goto(`${core}/swarms`);
  const row = slot.locator(`[data-morph-key="${swarm.id}"]`).first();
  await row.waitFor({ timeout: 15000 });
  await settle();
  check(await row.isVisible(), 'the Swarms list shows the swarm');
  await shot('swarms-list-en-light');
  await row.click();
  await page.waitForURL(new RegExp(`/swarms/${swarm.id}`));
  await page.waitForSelector(`[data-page-slot] [data-morph-target][data-morph-key="${swarm.id}"]`, { timeout: 15000 });
  await settle(1200);
  check(true, 'the row opens the swarm, whose header carries its morph key');
  check((await page.title()).includes(name), `the tab names the swarm (${await page.title()})`);

  // the seven tabs
  const labels = (await slot.locator('[role=tab]').allInnerTexts()).map((s) => s.replace(/\s*\d+$/, '').trim());
  const want = ['Overview', 'Nodes', 'Services', 'Configs and secrets', 'Networks', 'Runs', 'Settings'];
  check(labels.join('|') === want.join('|'), `seven tabs (${labels.join(', ')})`);
  await page.waitForFunction(() => /of \d+ node/.test(document.querySelector('[data-page-slot]')?.textContent ?? ''), null, {
    timeout: 15000,
  });
  check(
    (await slot.getByText('Vigil runs here').count()) > 0 && (await slot.getByText('Its managers').count()) > 0,
    'the Overview says what Vigil runs here and its managers',
  );
  await shot('swarm-overview-en-light');
  for (const label of want.slice(1)) {
    await tab(label).click();
    await settle(1200);
    check((await selected()) === label, `the ${label} tab opens`);
    await shot(`swarm-tab-${label.toLowerCase().replace(/[^a-z]+/g, '-')}-en-light`);
  }

  // a node's menu: Inspect
  await page.goto(`${core}/swarms/${swarm.id}?tab=nodes`);
  const menu = slot.getByRole('button', { name: `Act on ${node.hostname}` });
  await menu.waitFor({ timeout: 15000 });
  await menu.click();
  await page.getByRole('menuitem').first().waitFor({ timeout: 10000 });
  for (const item of ['Inspect…', 'Edit labels…', 'Remove from the swarm…'])
    check((await page.getByRole('menuitem', { name: item }).count()) === 1, `the node's menu offers ${item}`);
  check(
    (await page.getByRole('menuitem', { name: node.role === 'manager' ? 'Demote to worker' : 'Promote to manager' }).count()) === 1,
    "the node's menu offers its role's change",
  );
  await shot('swarm-node-menu-en-light');
  await page.getByRole('menuitem', { name: 'Inspect…' }).click();
  await dialog.waitFor({ timeout: 10000 });
  await dialog.getByRole('tab', { name: 'Everything' }).waitFor({ timeout: 15000 });
  check((await dialog.getByText(node.engine_version ?? '').count()) > 0, "the node's inspect says its engine");
  await settle();
  await shot('swarm-node-inspect-en-light');
  await dialog.getByRole('tab', { name: 'Everything' }).click();
  await settle();
  await shot('swarm-node-inspect-everything-en-light');
  await page.keyboard.press('Escape');
  await settle();

  // the services grouped by stack, a service's tasks and logs under its row, every task at once
  await page.goto(`${core}/swarms/${swarm.id}?tab=services`);
  const group = slot.locator(`tbody[data-stack="${stack.name}"]`);
  await group.waitFor({ timeout: 15000 });
  check((await group.getByRole('button', { name: 'Remove', exact: true }).count()) === 1, "the stack's Remove sits on its group's head");
  await group.getByRole('button', { name: `${svc.name}: its tasks and logs` }).click();
  await page.waitForFunction(() => document.querySelectorAll('[data-page-slot] tr[data-task]').length > 0, null, { timeout: 15000 });
  const opened = await slot.locator('tr[data-task]').count();
  check(opened >= Math.min(1, svc.replicas_desired), `the service opens its tasks under its row (${opened})`);
  await slot
    .getByRole('log')
    .first()
    .waitFor({ timeout: 15000 })
    .catch(() => {});
  check((await slot.getByLabel(`${svc.name} logs`).count()) > 0, "the service's logs open under its tasks");
  await settle(1500);
  await shot('swarm-services-open-en-light');
  await slot.getByRole('switch', { name: 'All tasks' }).click();
  await settle(800);
  const every = await slot.locator('tr[data-task]').count();
  check(every > opened || services.length === 1, `All tasks opens every service's tasks (${opened} → ${every})`);
  await shot('swarm-services-every-task-en-light');
  await slot.getByRole('button', { name: `Inspect ${svc.name}` }).click();
  await dialog.getByRole('tab', { name: 'Placement' }).waitFor({ timeout: 15000 });
  await dialog.getByRole('tab', { name: 'Placement' }).click();
  await settle();
  check((await dialog.getByText('Constraints').count()) > 0, "a service's inspect has its placement");
  await shot('swarm-service-inspect-en-light');
  await page.keyboard.press('Escape');
  await settle();

  // Add a node: the join command
  await slot.locator('[data-slot=page-header-actions]').getByRole('button', { name: 'Add a node' }).click();
  await page.locator('[data-join-command]').waitFor({ timeout: 15000 });
  check(/docker swarm join/.test(await page.locator('[data-join-command]').innerText()), 'Add a node shows the join command');
  await shot('swarm-join-en-light');
  await page.keyboard.press('Escape');
  await settle();

  // Settings: a maintenance window added to the draft, then discarded (nothing saved)
  await tab('Settings').click();
  await slot.getByRole('button', { name: 'Add a window' }).click();
  await settle();
  check((await slot.getByRole('radiogroup', { name: 'Repeats' }).count()) === 1, 'Settings adds a maintenance window to the draft');
  await shot('swarm-settings-window-en-light');
  await page.getByRole('button', { name: 'Discard' }).click();
  await settle();
  check((await slot.getByRole('radiogroup', { name: 'Repeats' }).count()) === 0, 'Discard takes the window away again');

  // a config made, rotated and removed
  await tab('Configs and secrets').click();
  await slot.getByRole('button', { name: 'New config' }).click();
  await dialog.locator('#swarm-item-name').fill(config);
  await dialog.locator('.cm-content').click();
  await page.keyboard.type('level: debug\n');
  await shot('swarm-config-new-en-light');
  await dialog.getByRole('button', { name: 'Create config' }).click();
  const item = slot.locator(`li[data-item="${config}"]`);
  await item.waitFor({ timeout: 60000 });
  check(true, `New config makes ${config}`);
  await item.getByRole('button', { name: 'Rotate' }).click();
  await dialog.locator('.cm-content').click();
  await page.keyboard.type('level: info\n');
  check((await dialog.locator('li[data-step]').count()) === 4, 'Rotate shows its four steps');
  await dialog.getByRole('button', { name: 'Rotate', exact: true }).click();
  await dialog.getByRole('button', { name: 'Close', exact: true }).last().waitFor({ timeout: 120000 });
  await page.waitForFunction(() => document.querySelectorAll('[role=dialog] li[data-step="done"]').length >= 1, null, { timeout: 120000 });
  const steps = await dialog.locator('li[data-step]').evaluateAll((xs) => xs.map((x) => x.getAttribute('data-step')));
  check(!steps.includes('failed'), `the rotation's steps land (${steps.join(', ')})`);
  await shot('swarm-config-rotated-en-light');
  await dialog.getByRole('button', { name: 'Close', exact: true }).last().click();
  await settle();
  await slot.locator(`li[data-item="${config}"]`).getByRole('button', { name: 'Remove' }).click();
  const ask = page.locator('[role=alertdialog]');
  await ask.waitFor({ timeout: 5000 });
  check(/Remove the config/.test(await ask.innerText()), 'Remove asks first');
  await page.waitForFunction(() => {
    const b = document.querySelector('[role=alertdialog] [data-slot=alert-dialog-action]');
    return !!b && !b.hasAttribute('data-arming') && getComputedStyle(b).opacity === '1';
  });
  await shot('swarm-config-remove-asks-en-light');
  await ask.locator('[data-slot=alert-dialog-action]').click();
  await slot.locator(`li[data-item="${config}"]`).waitFor({ state: 'detached', timeout: 60000 });
  check(true, `Remove takes ${config} away`);

  // German, switched live on the page from the account popover, then back
  await tab('Services').click();
  await settle();
  for (const [lang, word, tabWord] of [
    ['de', 'Deutsch', 'Übersicht'],
    ['en', 'English', 'Overview'],
  ]) {
    await page.locator('aside, [data-slot=page-shell]').locator('[data-slot=popover-trigger]').filter({ hasText: 'admin' }).first().click();
    await settle();
    await page.getByRole('radio', { name: word }).click();
    await page.waitForTimeout(1500);
    await page.keyboard.press('Escape');
    await settle();
    check((await page.evaluate(() => document.documentElement.lang)) === lang, `the language switches live to ${word}`);
    check((await slot.locator('[role=tab]').first().innerText()).trim() === tabWord, `the tabs follow it (${tabWord})`);
    if (lang === 'de') {
      check((await slot.getByText('Alle Tasks').count()) > 0, 'the Services tab follows it (Alle Tasks)');
      await shot('swarm-services-de-light');
    }
  }

  // dark
  await page.evaluate(() => localStorage.setItem('vigil:theme', 'dark'));
  await page.goto(`${core}/swarms/${swarm.id}`);
  await page.waitForSelector('[data-page-slot] [data-morph-target]', { timeout: 15000 });
  await settle(1500);
  check(await page.evaluate(() => document.documentElement.classList.contains('dark')), 'the page is dark');
  await shot('swarm-overview-en-dark');
  await tab('Services').click();
  await settle(1200);
  await shot('swarm-services-en-dark');
} catch (e) {
  check(false, `the run went through (${String(e.message ?? e).split('\n')[0]})`);
  await shot('failed').catch(() => {});
} finally {
  // the config of this run goes, whatever happened
  const left = ((await call('ListSwarmConfigs', { swarm: swarm.id })) ?? []).filter((c) => c.name === config);
  if (left.length) await call('RemoveSwarmConfigs', { swarm: swarm.id, configs: left.map((c) => c.id) });
  await ctx.request.post(`${core}/api/v1/SetUserLanguage`, { data: { language: 'en' } });
}
// React's development build says two things a production build never does, both from files outside this page (they
// are reported to their owners): Msg's element parts in components/AutomateKit.tsx RunRow (a list without keys), and
// lib/router.tsx Loaded calling use() only while its chunk loads. Against the dev server they are listed, not failed.
const KNOWN = [/Check the render method of `RunRow`/, /called use\(\) to suspend in a previous render but did not call use\(\)/];
const known = errors.filter((e) => KNOWN.some((k) => k.test(e)));
for (const e of new Set(known.map((x) => x.split('\n')[0].slice(0, 120))))
  console.log('  note', `dev-build warning from outside this page: ${e}`);
const others = errors.filter((e) => !known.includes(e));
check(others.length === 0, `no console errors or failed requests (${others.slice(0, 5).join(' | ')})`);
await browser.close();
console.log(failures.length ? `\n${failures.length} failed` : '\nall passed');
process.exit(failures.length ? 1 : 0);
