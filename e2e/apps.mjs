#!/usr/bin/env node
// The Apps list and an app's page against a running Core (e2e/README.md), signed in as admin /
// vigil-admin-pw: the list shows the app, its row grows into the app's page (the header carries the row's morph key),
// every tab of the page draws, Deploy runs and the state on the page turns from stopped to Running over the socket
// with no reload, Stop asks first and turns it to Stopped, the page in German and on the dark theme, with no console
// error and no failed request. Frames go to the folder given (default e2e/.artifacts/apps).
// Any app will do, a slow one too: e2e/motion-seed.mjs's busybox sleepers take about 10 s to stop, and the app is
// stopped (the run waited for) before Deploy is pressed.
//   node e2e/apps.mjs <core> <app name> [<out dir>]
import { fileURLToPath } from 'node:url';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { vigil } from './api.mjs';

const core = process.argv[2] ?? 'http://127.0.0.1:8462';
const name = process.argv[3] ?? 'etro-web';
const out = process.argv[4] ?? fileURLToPath(new URL('.artifacts/apps', import.meta.url));
mkdirSync(out, { recursive: true });
const failures = [];
const check = (ok, what) => {
  console.log(ok ? '  ok  ' : '  FAIL', what);
  if (!ok) failures.push(what);
};
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
// light to start with; a theme set later (the dark half below) is kept across loads
await ctx.addInitScript(() => {
  try {
    if (!localStorage.getItem('vigil:theme')) localStorage.setItem('vigil:theme', 'light');
  } catch {}
});
const dark = () => page.evaluate(() => document.documentElement.classList.contains('dark'));
check((await ctx.request.post(`${core}/auth/login`, { data: { username: 'admin', password: 'vigil-admin-pw' } })).ok(), 'signed in');
await ctx.request.post(`${core}/api/v1/SetUserLanguage`, { data: { language: 'en' } });
const call = async (n, params = {}) => (await ctx.request.post(`${core}/api/v1/${n}`, { data: params })).json();
const app = (await call('ListApps')).find((a) => a.name === name);
check(!!app, `the app ${name} exists`);
if (!app) process.exit(1);
// it starts stopped, so Deploy has something to change: the stop's run is waited for (a Deploy pressed while the app
// still stops is refused, "App is stopping"), and one already going (another stop, a deploy) is waited out first
const RUNNING = /^(Running|Deploying|Restarting|Unhealthy|Paused)$/;
const v = await vigil(core, 'admin', 'vigil-admin-pw');
const stateNow = async () => (await call('ListApps')).find((a) => a.id === app.id)?.state ?? '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
for (let tries = 0; RUNNING.test(await stateNow()); tries++) {
  if (tries === 5) {
    check(false, `${name} stops before the deploy (still ${await stateNow()})`);
    process.exit(1);
  }
  // refused while another run holds the app: that run is waited out below, then the stop is asked again
  await v.run('StopApp', { app: app.id }, 180_000).catch((e) => console.log(`  (stop: ${e.message.slice(0, 120)})`));
  for (let i = 0; i < 60 && RUNNING.test(await stateNow()); i++) await sleep(1000);
}
check(true, `${name} is stopped before the deploy (${await stateNow()})`);
const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
page.on('pageerror', (e) => errors.push(String(e)));
page.on('requestfailed', (r) => !/\/ws$/.test(r.url()) && errors.push(`failed ${r.url()} ${r.failure()?.errorText}`));
page.on('response', (r) => r.status() >= 500 && errors.push(`${r.status()} ${r.url()}`));
const shot = (n) => page.screenshot({ path: join(out, `${n}.png`) });
const settle = (ms = 800) => page.waitForTimeout(ms);
const stateOnPage = () =>
  page
    .locator('[data-page-slot] header [data-slot=status-mark]')
    .first()
    .innerText()
    .catch(() => '');

await page.goto(`${core}/apps`);
const row = page.locator(`[data-page-slot] [data-morph-key="${app.id}"]`).first();
await row.waitFor({ timeout: 15000 });
await settle();
check(await row.isVisible(), 'the list shows the app');
await shot('apps-list-en-light');
await row.locator(`a[href="/apps/${app.id}"], :scope`).first().click();
await page.waitForURL(new RegExp(`/apps/${app.id}`));
await page.waitForSelector(`[data-page-slot] [data-morph-target][data-morph-key="${app.id}"]`, { timeout: 15000 });
await settle(1200);
check(true, 'the row opens the app, whose header carries its morph key');
const crumbs = (
  await page
    .locator('header nav')
    .first()
    .innerText()
    .catch(() => '')
).replace(/\s+/g, ' ');
check(crumbs.includes(name), `the crumbs name the app (${crumbs})`);
await shot('app-overview-en-light');
// every tab draws
const tabs = await page.locator('[data-page-slot] [role=tab]').allInnerTexts();
check(tabs.length >= 4, `the page has its tabs (${tabs.join(', ')})`);
for (const [i, label] of tabs.entries()) {
  await page.locator('[data-page-slot] [role=tab]').nth(i).click();
  await settle(900);
  await shot(`app-tab-${i}-${label.toLowerCase().replace(/[^a-z]+/g, '-')}-en-light`);
}
// at rest, after pointer presses, the tab row draws the chosen tab's line and nothing else: no focus ring, no ring
// left on a tab that is not chosen
const ringsShown = () =>
  page.evaluate(
    () =>
      [...document.querySelectorAll('[data-page-slot] [data-slot=page-header-bar] .etro-ring')].filter(
        (r) => Number(getComputedStyle(r).opacity) > 0,
      ).length,
  );
const lines = await page.locator('[data-page-slot] [data-slot=page-header-bar] [data-slot=tabs-indicator]').count();
const rings = await ringsShown();
check(lines === 1 && rings === 0, `at rest the tab row draws one line and no ring (${lines} lines, ${rings} rings)`);
// reached by the keyboard, the first tab's ring draws whole: nothing of it outside the box the tabs scroll in
await page.locator('[data-page-slot] [role=tab]').first().focus();
await page.keyboard.press('Shift');
await settle(900);
const ring = await page.evaluate(() => {
  const tab = document.querySelector('[data-page-slot] [data-slot=page-header-bar] [role=tab]');
  const list = tab.closest('[data-slot=tabs-list]');
  const r = tab.querySelector('.etro-ring')?.getBoundingClientRect();
  const l = list.getBoundingClientRect();
  if (!r) return { ok: false, why: 'no ring' };
  // the ring is an outline 2px wide, 2px out from its box
  const out = 4;
  return {
    ok: r.left - out >= l.left && r.top - out >= l.top && r.bottom + out <= l.bottom + 0.5,
    why: `ring ${Math.round(r.left - out)},${Math.round(r.top - out)}–${Math.round(r.bottom + out)} in ${Math.round(l.left)},${Math.round(l.top)}–${Math.round(l.bottom)}`,
  };
});
check(ring.ok, `a focused first tab's ring is whole (${ring.why})`);
await shot('app-tab-focus-ring-en-light');
// what you typed stays when the window crosses the desktop width (the sidebar becomes a drawer and back): the page is
// never drawn anew. A word typed into Settings, the window narrowed to 800 and widened to 1440, the word still there
await page.locator('[data-page-slot] [role=tab]', { hasText: 'Settings' }).click();
await settle(900);
const field = page.locator('[data-page-slot] input[type=text]:not([readonly]):not([disabled])').first();
const was = await field.inputValue().catch(() => null);
if (was === null) check(false, 'a text field in Settings to type into');
else {
  await field.fill(`${was}-kept`);
  for (const w of [800, 1440]) {
    await page.setViewportSize({ width: w, height: 900 });
    await settle(900);
  }
  const now = await field.inputValue().catch(() => '');
  check(now === `${was}-kept`, `what you typed stays when the window narrows and widens again (${JSON.stringify(now)})`);
  await field.fill(was);
  await settle(600);
}
await page.locator('[data-page-slot] [role=tab]').first().click();
await settle();
// Deploy: the state turns from stopped to Running over the socket. Every state the header shows is recorded, so a
// Deploy that did not start (the header Running throughout) fails here, not at a later step
await page.evaluate(() => {
  const read = () => (document.querySelector('[data-page-slot] header [data-slot=status-mark]')?.textContent ?? '').trim();
  const seen = [read()];
  new MutationObserver(() => {
    const s = read();
    if (s && s !== seen.at(-1)) seen.push(s);
  }).observe(document.querySelector('[data-page-slot]'), { subtree: true, childList: true, characterData: true });
  window.__states = seen;
});
await page
  .locator('[data-page-slot] [data-slot=page-header-actions]')
  .getByRole('button', { name: /^(Deploy|Redeploy)$/ })
  .first()
  .click();
await page.waitForFunction(() => /Running/.test(window.__states.at(-1) ?? ''), null, { timeout: 180000 }).catch(() => {});
const states = await page.evaluate(() => window.__states);
const toasts = await page
  .locator('[data-slot=toast]')
  .allInnerTexts()
  .catch(() => []);
check(
  states.length >= 2 && !/Running|Deploying/.test(states[0]) && /Running/.test(states.at(-1)),
  `Deploy turns the state live from stopped (${states.join(' → ')})${toasts.length ? ` [toasts: ${toasts.join(' | ')}]` : ''}`,
);
// the services follow without a reload: every service of the app is counted running
await page.waitForFunction(() => /(\d+) of \1 running/.test(document.querySelector('[data-page-slot]')?.textContent ?? ''), null, {
  timeout: 60000,
});
check(true, 'the services count follows the deploy (n of n running)');
await settle(1500);
await shot('app-deployed-en-light');
// Stop asks first, then turns it to Stopped
await page.locator('[data-page-slot] [data-slot=page-header-actions]').getByRole('button', { name: 'Stop', exact: true }).first().click();
const ask = page.locator('[role=alertdialog]');
await ask.waitFor({ timeout: 5000 });
// the confirming button arms for a quarter of a second (Etro's alert-dialog: a double click never falls through), then
// stands at full strength: the frame is taken once it has
const confirm = ask.locator('[data-slot=alert-dialog-action]');
await page.waitForFunction(() => {
  const b = document.querySelector('[role=alertdialog] [data-slot=alert-dialog-action]');
  return !!b && !b.hasAttribute('data-arming') && getComputedStyle(b).opacity === '1';
});
check(!(await confirm.getAttribute('data-arming')), 'the confirming Stop stands at full strength once armed');
check(await ask.isVisible(), 'Stop asks first');
await shot('app-stop-asks-en-light');
await page.waitForTimeout(400);
await ask.locator('button').last().click();
await page.waitForFunction(
  () => !/Running|Läuft/.test(document.querySelector('[data-page-slot] header [data-slot=status-mark]')?.textContent ?? 'Running'),
  null,
  { timeout: 120000 },
);
check(true, `Stop turns the state live (now ${(await stateOnPage()).trim()})`);
await settle(1500);
await shot('app-stopped-en-light');
// back to the list: the row says the new state without a reload
await page.goBack();
await settle(1500);
await shot('apps-list-after-en-light');
// German and dark, on the page
await ctx.request.post(`${core}/api/v1/SetUserLanguage`, { data: { language: 'de' } });
await page.evaluate(() => localStorage.setItem('vigil:theme', 'dark'));
await page.goto(`${core}/apps/${app.id}`);
await page.waitForSelector(`[data-page-slot] [data-morph-target]`, { timeout: 15000 });
await settle(1500);
check((await page.evaluate(() => document.documentElement.lang)) === 'de', 'the page in German');
check(await dark(), 'the page is dark after the navigation');
await shot('app-overview-de-dark');
await page.goto(`${core}/apps`);
await settle(1500);
check(await dark(), 'the list is dark after the navigation');
await shot('apps-list-de-dark');
await ctx.request.post(`${core}/api/v1/SetUserLanguage`, { data: { language: 'en' } });
check(errors.length === 0, `no console errors or failed requests (${errors.slice(0, 5).join(' | ')})`);
await browser.close();
console.log(failures.length ? `\n${failures.length} failed` : '\nall passed');
process.exit(failures.length ? 1 : 0);
