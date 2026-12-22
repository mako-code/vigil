#!/usr/bin/env node
// The fleet area against a running Core (e2e/README.md), signed in as admin / vigil-admin-pw, on what
// e2e/fleet-seed.mjs makes: the Containers list (the state filter and the search, a row growing into the
// container's page), every tab of a container's page, a shell in it that runs a command, Stop asking first (Keep it
// running, then Stop) and the state turning to Exited and back to Running over the socket with no reload; a service's
// Shell tab; Terminals (the kept session, New terminal into a container, its page's one line, typing in it, Close
// session asking first and the row gone); a fresh shell's own page; the language switched to German live and back; the
// dark theme; with no console error and no failed request. Then the swarm's half, e2e/fleet-swarm.mjs. Frames go
// to the folder given (default e2e/.artifacts/fleet). Shells are typed into only inside containers, never a
// server's own shell (on the local server that is this machine's).
//   node e2e/fleet.mjs <core> [<out dir>] [<prefix>]
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const core = process.argv[2] ?? 'http://127.0.0.1:8484';
const out = process.argv[3] ?? fileURLToPath(new URL('.artifacts/fleet', import.meta.url));
const P = process.argv[4] ?? 'fleet-';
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
const containers = await call('ListAllContainers', {});
const web = containers.find((c) => c.name === `${P}web-web-1`);
const loose = containers.find((c) => c.name === `${P}loose`);
check(!!web && !!loose, `the seed's containers are there (${P}web-web-1, ${P}loose: e2e/fleet-seed.mjs)`);
if (!web || !loose) process.exit(1);
const server = web.server_id;
const app = (await call('ListApps')).find((a) => a.name === `${P}web`);
// the loose container starts running, so Stop has something to change
if (loose.state !== 'running') await call('StartContainer', { server, container: loose.name });

const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
page.on('pageerror', (e) => errors.push(String(e)));
page.on(
  'requestfailed',
  (r) =>
    !/\/ws$/.test(r.url()) && r.failure()?.errorText !== 'net::ERR_ABORTED' && errors.push(`failed ${r.url()} ${r.failure()?.errorText}`),
);
page.on('response', (r) => r.status() >= 500 && errors.push(`${r.status()} ${r.url()}`));
const shot = (n) => page.screenshot({ path: join(out, `${n}.png`) });
const settle = (ms = 800) => page.waitForTimeout(ms);
const slot = page.locator('[data-page-slot]');
const headerState = () =>
  slot
    .locator('[data-morph-target] [data-slot=status-mark]')
    .first()
    .innerText()
    .catch(() => '');
/** the terminal's screen as text (xterm draws its rows in the DOM) */
const screen = (scope) =>
  scope
    .locator('.xterm-rows')
    .first()
    .innerText()
    .catch(() => '');
const until = async (fn, ms = 15000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return true;
    await page.waitForTimeout(300);
  }
  return false;
};
/** type a harmless command into the focused terminal and see what it printed */
const typeIn = async (scope, what) => {
  await scope.locator('.xterm').first().click();
  await page.keyboard.type(`echo ${what}-$((40+2))\n`);
  return until(async () => (await screen(scope)).includes(`${what}-42`));
};

// ---------------------------------------------------------------- the Containers list
await page.goto(`${core}/containers`);
const row = slot.locator(`tr[data-morph-key="ctr:${server}:${web.name}"]`);
await row.waitFor({ timeout: 15000 });
await settle(1500);
check(await row.isVisible(), 'the list shows the container, its row carrying its morph key');
await shot('containers-en-light');
// the states are each on or off: none on is every one, several on are any of them
const states = slot.getByRole('group', { name: 'Which containers' });
const stateChip = (name) => states.getByRole('button', { name });
const pressed = async (name) => (await stateChip(name).getAttribute('aria-pressed')) === 'true';
const stopped = containers.find((c) => c.server_id === server && c.state !== 'running');
const stoppedRow = stopped ? slot.locator(`tr[data-morph-key="ctr:${server}:${stopped.name}"]`) : null;
await stateChip(/^Running/).click();
await settle();
check(/state=running(&|$)/.test(page.url()), 'the state filter is in the address');
check(await row.isVisible(), 'Running keeps the running container');
check(!stoppedRow || !(await stoppedRow.isVisible().catch(() => false)), 'Running alone leaves a stopped one out');
await stateChip(/^Not running/).click();
await settle();
check(/state=running(%2C|,)stopped/.test(page.url()), 'a second state joins the first in the address');
check((await row.isVisible()) && (!stoppedRow || (await stoppedRow.isVisible())), 'Running and Not running together show both');
await stateChip(/^Running/).click();
await settle();
check(!(await row.isVisible().catch(() => false)), 'Not running alone leaves the running one out');
// an old link with two states opens exactly those
await page.goto(`${core}/containers?state=running,unhealthy`);
await row.waitFor({ timeout: 15000 });
await settle();
check(
  (await pressed(/^Running/)) && (await pressed(/^Unhealthy/)) && !(await pressed(/^Not running/)) && !(await pressed(/^All/)),
  'an old two-state link opens exactly its states',
);
await stateChip(/^All/).click();
await settle();
check((await pressed(/^All/)) && !/state=/.test(page.url()), 'All turns every state off');
await slot.getByRole('searchbox').first().fill(`${P}db`);
await settle();
check(
  (await slot.locator('tbody tr[data-row-id]').count()) >= 1 && !(await row.isVisible().catch(() => false)),
  'the search narrows the list',
);
await slot.getByRole('searchbox').first().fill('');
await settle();
await row.locator('td').nth(2).click();
await page.waitForURL(new RegExp(`/containers/${server}/${web.name}`));
await page.waitForSelector(`[data-page-slot] [data-morph-target][data-morph-key="ctr:${server}:${web.name}"]`, { timeout: 15000 });
check(true, 'a row opens the container, whose header carries its morph key');
await settle(1500);

// ---------------------------------------------------------------- the container's page
const tabs = await slot.locator('[role=tab]').allInnerTexts();
check(tabs.join('|') === 'Overview|Logs|Inspect|Processes|Shell', `the page has its five tabs (${tabs.join(', ')})`);
await shot('container-overview-en-light');
check((await slot.getByText('web tick').count()) > 0, 'the Overview shows its latest lines');
for (const [i, label] of tabs.entries()) {
  if (label === 'Shell') continue;
  await slot.locator('[role=tab]').nth(i).click();
  await settle(1200);
  await shot(`container-tab-${label.toLowerCase()}-en-light`);
}
await slot.getByRole('tab', { name: 'Shell' }).click();
check(
  await until(async () => (await slot.locator('[data-slot=status-mark]').allInnerTexts()).some((x) => /Connected/.test(x))),
  'the shell connects',
);
check(await typeIn(slot, 'fleet-e2e'), 'a command typed in the shell runs in the container');
await shot('container-shell-en-light');

// Stop asks first: keeping it leaves it running; stopping turns it to Exited over the socket, Start back to Running
await page.goto(`${core}/containers/${server}/${loose.name}`);
await page.waitForSelector('[data-page-slot] [data-morph-target]', { timeout: 15000 });
await until(async () => /Running/.test(await headerState()));
await slot.getByRole('button', { name: 'Stop', exact: true }).click();
await page.getByRole('alertdialog').waitFor({ timeout: 5000 });
await shot('container-stop-asks-en-light');
await page.getByRole('button', { name: 'Keep it running' }).click();
await settle(1500);
check(/Running/.test(await headerState()), 'Keep it running leaves it running');
await slot.getByRole('button', { name: 'Stop', exact: true }).click();
await page.getByRole('alertdialog').getByRole('button', { name: 'Stop', exact: true }).click();
check(await until(async () => /Exited/.test(await headerState()), 30000), 'Stop turns it to Exited with no reload');
await slot.getByRole('button', { name: 'Start', exact: true }).click();
check(await until(async () => /Running/.test(await headerState()), 30000), 'Start turns it to Running with no reload');

// ---------------------------------------------------------------- a service's Shell
if (app) {
  await page.goto(`${core}/apps/${app.id}/services/web?tab=shell`);
  await page.waitForSelector('[data-page-slot] [data-morph-target]', { timeout: 15000 });
  check(
    await until(async () => (await slot.locator('[data-slot=status-mark]').allInnerTexts()).some((x) => /Connected/.test(x))),
    "a service's Shell tab connects",
  );
  check(await typeIn(slot, 'fleet-svc'), "a command runs in the service's container");
  await shot('service-shell-en-light');
  await page.goto(`${core}/apps/${app.id}`);
  await page.waitForSelector('[data-page-slot] [data-morph-target]', { timeout: 15000 });
  check((await slot.locator(`a[href="/apps/${app.id}/services/web?tab=shell"]`).count()) > 0, "the service's row has its shell again");
}

// ---------------------------------------------------------------- Terminals
await page.goto(`${core}/terminals`);
await slot.getByText(`${P}term`).first().waitFor({ timeout: 15000 });
await settle();
check(true, 'Terminals lists the kept session');
await shot('terminals-en-light');
await slot.getByRole('button', { name: 'New terminal' }).click();
const dialog = page.getByRole('dialog');
await dialog.waitFor();
await dialog.getByRole('radio', { name: 'In a container' }).click();
await dialog.locator('#nt-container').click();
await page.getByRole('option', { name: `${P}db-db-1` }).click();
await dialog.locator('#nt-name').fill(`${P}e2e-ctr`);
await shot('terminals-new-en-light');
await dialog.getByRole('button', { name: 'Open' }).click();
await page.waitForURL(/\/terminals\/session\?/, { timeout: 15000 });
await page.waitForSelector('[data-page-slot] [data-morph-target]', { timeout: 15000 });
check(
  await until(async () => (await slot.locator('[data-slot=status-mark]').allInnerTexts()).some((x) => /Connected/.test(x))),
  'the new session connects on its page',
);
check(await typeIn(slot, 'fleet-kept'), 'a command runs in the kept session');
const line = await slot.locator('[data-morph-target]').first().boundingBox();
check(!!line && line.height < 80, `the terminal page's header is one line (${Math.round(line?.height ?? 0)} px)`);
await shot('terminal-session-en-light');
await slot.getByRole('button', { name: 'Close session' }).click();
await page.getByRole('alertdialog').getByRole('button', { name: 'Close session' }).click();
await page.waitForURL(/\/terminals$/, { timeout: 15000 });
await settle(1500);
check((await slot.getByText(`${P}e2e-ctr`).count()) === 0, 'Close session asks first and the session is gone');

// a fresh shell's own page
await page.goto(`${core}/terminals/exec?server=${server}&container=${web.name}`);
await page.waitForSelector('[data-page-slot] [data-morph-target]', { timeout: 15000 });
check(
  await until(async () => (await slot.locator('[data-slot=status-mark]').allInnerTexts()).some((x) => /Connected/.test(x))),
  'a fresh shell in a container connects on its page',
);
await shot('terminal-exec-en-light');

// ---------------------------------------------------------------- German, live, and back; then dark
await page.goto(`${core}/containers/${server}/${web.name}`);
await page.waitForSelector('[data-page-slot] [data-morph-target]', { timeout: 15000 });
await settle();
for (const [lang, word, tab] of [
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
  check((await slot.locator('[role=tab]').first().innerText()).trim() === tab, `the tabs follow it (${tab})`);
  if (lang === 'de') await shot('container-overview-de-light');
}
await page.evaluate(() => localStorage.setItem('vigil:theme', 'dark'));
for (const [path, name] of [
  ['/containers', 'containers-en-dark'],
  [`/containers/${server}/${web.name}`, 'container-overview-en-dark'],
  ['/terminals', 'terminals-en-dark'],
]) {
  await page.goto(`${core}${path}`);
  await settle(2000);
  await shot(name);
}
check(await page.evaluate(() => document.documentElement.classList.contains('dark')), 'the dark theme is worn');

check(errors.length === 0, `no console error and no failed request${errors.length ? `: ${errors.slice(0, 5).join(' | ')}` : ''}`);
await browser.close();

// ---------------------------------------------------------------- the swarm's half
try {
  execFileSync(process.execPath, [fileURLToPath(new URL('fleet-swarm.mjs', import.meta.url)), core, `${P}swarm`, join(out, 'swarm')], {
    stdio: 'inherit',
  });
  check(true, 'the swarm e2e passes');
} catch {
  check(false, 'the swarm e2e passes');
}
console.log(failures.length ? `\n${failures.length} failed` : '\nall passed');
process.exit(failures.length ? 1 : 0);
