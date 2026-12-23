#!/usr/bin/env node
// The audit log (Security › Audit log, /audit) against a running Core (e2e/README.md), signed in as admin /
// vigil-admin-pw. It makes a few audited actions through the API (a user created, a wrong password, sign-ins), then:
// the Events tab lists them; the outcome, kind, time and the search narrow them; a row opens the whole event in a
// sheet; Export CSV and Export JSONL download a file; a new event waits behind "N new events" while the pointer is on
// the rows and arrives by itself when it is not. Forwarding: a webhook sink pointing at a server of this script's own
// on 127.0.0.1 is added, tested (the server gets the signed test event), renamed, and removed (which asks first);
// the retention is changed and put back; Verify chain says the chain is intact. A person who is neither an admin nor an
// auditor gets "You cannot read the audit log" and no call of the log; given the Auditor role, they read it and see
// nothing that changes it. Then the page in English and German, light and dark, at 390, 1440 and 1920 px, with the
// language switched live, and no console error and no failed request anywhere. Every user and sink it made is removed
// and the retention is what it was.
//   node e2e/security-audit.mjs <core> [<ui>] [<out dir>] [--docs]
// <ui> is where the page is served: Core itself once the web is built into it (the default), or a Vite dev server
// that passes the API on to Core (it does not pass /audit-export/ on, so the script fetches an export's file from
// Core itself). Frames go to <out dir> (default e2e/.artifacts/security-audit); --docs also writes the user docs'
// screenshots (docs/site/public/shots/audit-log-{light,dark}.jpg, 1440 × 900).
import { fileURLToPath } from 'node:url';
import { mkdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const docs = process.argv.includes('--docs');
const core = (args[0] ?? 'http://127.0.0.1:8460').replace(/\/$/, '');
const ui = (args[1] ?? core).replace(/\/$/, '');
const out = args[2] ?? fileURLToPath(new URL('.artifacts/security-audit', import.meta.url));
mkdirSync(out, { recursive: true });
const tag = `sec-audit-${Date.now().toString(36).slice(-5)}`;
const PASSWORD = 'Quiet-Harbor-7319!';

const failures = [];
const check = (ok, what) => {
  console.log(ok ? '  ok  ' : '  FAIL', what);
  if (!ok) failures.push(what);
};
/**
 * A message the window itself says on every page under the Vite dev server (not this page's: /apps says them too),
 * printed when seen and left out of the page's count: React's about use() in the router's page loader in German (lib/router.tsx Loaded).
 */
const SHELL = [/This library called use\(\) to suspend/];
const shellSaid = new Set();

// ------------------------------------------------------------------ a webhook receiver of our own
const received = [];
const hook = createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    try {
      received.push({ signature: req.headers['x-vigil-signature'] ?? '', events: JSON.parse(body).events ?? [] });
    } catch {
      received.push({ signature: '', events: [] });
    }
    res.writeHead(200).end('ok');
  });
});
await new Promise((r) => hook.listen(0, '127.0.0.1', r));
const hookUrl = `http://127.0.0.1:${hook.address().port}/vigil`;

// ------------------------------------------------------------------ the browser and the API
const browser = await chromium.launch();
/** a browser context signed in as `username`, the theme set before any page loads, with its own error list */
async function open(username = 'admin', password = 'vigil-admin-pw', { theme = 'light', width = 1440, height = 900 } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, acceptDownloads: true });
  await ctx.addInitScript((th) => {
    try {
      if (!sessionStorage.getItem('e2e-theme-set')) {
        localStorage.setItem('vigil:theme', th);
        sessionStorage.setItem('e2e-theme-set', '1');
      }
    } catch {}
  }, theme);
  const res = await ctx.request.post(`${ui}/auth/login`, { data: { username, password } });
  check(res.ok(), `${username} signs in`);
  const page = await ctx.newPage();
  const errors = [];
  const said = (text) => {
    const shell = SHELL.find((re) => re.test(text));
    if (shell) shellSaid.add(text.split('\n')[0].slice(0, 120));
    else errors.push(text.split('\n')[0]);
  };
  page.on('console', (m) => m.type() === 'error' && said(m.text()));
  page.on('pageerror', (e) => said(String(e)));
  page.on('requestfailed', (r) => !/\/ws$/.test(r.url()) && errors.push(`failed ${r.url()} ${r.failure()?.errorText}`));
  page.on('response', (r) => r.status() >= 400 && errors.push(`${r.status()} ${r.url()}`));
  const call = async (name, params = {}) => {
    const r = await ctx.request.post(`${ui}/api/v1/${name}`, { data: params });
    const body = await r.json().catch(() => null);
    if (!r.ok()) throw new Error(`${name}: ${r.status()} ${JSON.stringify(body)}`);
    return body;
  };
  return { ctx, page, errors, call };
}
const admin = await open();
/**
 * What an export's download holds. Under a dev server, which does not pass /audit-export/ on, the browser saves the dev
 * server's page: the file is then read from Core itself, by the name the browser was given, with the same session.
 */
async function exported(dl) {
  if (ui === core) return readFileSync(await dl.path(), 'utf8');
  const cookie = (await admin.ctx.cookies(ui)).map((c) => `${c.name}=${c.value}`).join('; ');
  return (await admin.ctx.request.get(`${core}/audit-export/${dl.suggestedFilename()}`, { headers: { cookie } })).text();
}
const { page, call } = admin;
await call('SetUserLanguage', { language: 'en' });
const shot = (p, n) => p.screenshot({ path: join(out, `${n}.png`) });
const settle = (p, ms = 700) => p.waitForTimeout(ms);
/** the "What happened" words of the rows drawn now */
const whats = (p) => p.locator('[data-page-slot] tbody td[data-col="action"]').allInnerTexts();
/** how many events the page holds (the bar's count: the table draws only the rows in its window) */
const rowCount = async (p) => Number((await p.locator('[data-filter-bar] [role=status]').innerText()).replace(/\D/g, ''));
/** a sign-in of `username` from its own client (a wrong password when `password` is wrong): an audited event */
async function signIn(username, password) {
  const c = await browser.newContext();
  const r = await c.request.post(`${ui}/auth/login`, { data: { username, password } });
  await c.close();
  return r.status();
}
/** picks `option` from the filter bar's select named `label` */
async function choose(p, label, option) {
  await p.locator(`[data-filter-bar] [aria-label="${label}"]`).click();
  await p.getByRole('option', { name: option, exact: true }).click();
  await settle(p, 900);
}

const made = { users: [] };
const settings0 = await call('GetAuditSettings');
try {
  // ---------------------------------------------------------------- audited actions to read
  const ada = await call('CreateLocalUser', { username: `${tag}-ada`, password: PASSWORD });
  made.users.push(ada.id);
  check((await signIn(`${tag}-ada`, 'not-the-password')) === 401, 'a wrong password is refused (an audited failure)');
  check((await signIn(`${tag}-ada`, PASSWORD)) === 200, `${tag}-ada signs in (audited)`);

  // ---------------------------------------------------------------- Events
  await page.goto(`${ui}/audit`);
  await page.locator('[data-page-slot] tbody td[data-col="action"]').first().waitFor({ timeout: 20000 });
  await settle(page, 1200);
  let w = await whats(page);
  check(
    w.includes('User created') && w.includes('Sign-in failed') && w.includes('Signed in'),
    `the events list them (${w.slice(0, 6).join(', ')}…)`,
  );
  check(
    (await page.locator('[data-page-slot] [role=tab]').allInnerTexts()).join('|') === 'Events|Forwarding',
    'the tabs are Events and Forwarding',
  );
  const rowH = await page
    .locator('[data-page-slot] tbody tr[data-row-id]')
    .first()
    .evaluate((el) => el.getBoundingClientRect().height);
  check(Math.round(rowH) === 32, `a row is 32 px tall (${rowH})`);
  await shot(page, 'events-en-light-1440');
  const all = await rowCount(page);

  await choose(page, 'Outcome', 'Failed');
  w = await whats(page);
  const outcomes = await page.locator('[data-page-slot] tbody td[data-col="outcome"]').allInnerTexts();
  check(w.includes('Sign-in failed') && outcomes.every((o) => o.trim() === 'Failed'), `Outcome › Failed leaves the failures (${w.length})`);
  await shot(page, 'events-failed');
  await choose(page, 'Outcome', 'All outcomes');

  await choose(page, 'Kind', 'Users');
  w = await whats(page);
  check(w.includes('User created') && !w.includes('Signed in'), `Kind › Users leaves the users' events (${w.join(', ')})`);
  await choose(page, 'Kind', 'All kinds');

  await choose(page, 'Time', 'Last 24 hours');
  check((await rowCount(page)) > 0, 'Time › Last 24 hours keeps today’s events');
  await choose(page, 'Time', 'Last 7 days');

  await page.locator('[data-filter-bar] input[type=search]').fill(`${tag}-ada`);
  await page.waitForFunction(
    (n) => Number(document.querySelector('[data-filter-bar] [role=status]')?.textContent?.replace(/\D/g, '') ?? 0) < n,
    all,
    { timeout: 10000 },
  );
  await settle(page);
  w = await whats(page);
  const texts = await page.locator('[data-page-slot] tbody tr[data-row-id]').allInnerTexts();
  check(
    w.includes('User created') && texts.every((x) => x.includes(`${tag}-ada`) || /Session started/.test(x)),
    `the search narrows them to ${tag}-ada (${w.length} of ${all})`,
  );
  check(/\d+ events?/.test(await page.locator('[data-filter-bar] [role=status]').innerText()), 'the bar counts them');
  await shot(page, 'events-searched');

  // the words a row shows are found, in the reader's language (Core knows the actions by their names only)
  for (const [lang, term] of [
    ['en', 'Signed in'],
    ['de', 'Angemeldet'],
  ]) {
    await call('SetUserLanguage', { language: lang });
    await page.goto(`${ui}/audit`);
    await page.locator('[data-page-slot] tbody td[data-col="action"]').first().waitFor({ timeout: 20000 });
    await page.locator('[data-filter-bar] input[type=search]').fill(term);
    await settle(page, 1500);
    w = await whats(page);
    check(w.length > 0 && w.every((x) => x.toLowerCase().includes(term.toLowerCase())), `the search finds “${term}” (${w.length} rows)`);
  }
  await call('SetUserLanguage', { language: 'en' });
  await page.goto(`${ui}/audit`);
  await page.locator('[data-page-slot] tbody td[data-col="action"]').first().waitFor({ timeout: 20000 });
  await page.locator('[data-filter-bar] input[type=search]').fill(`${tag}-ada`);
  await settle(page, 1500);

  // an event, whole
  await page.locator('[data-page-slot] tbody td[data-col="action"] button', { hasText: 'User created' }).first().click();
  const sheet = page.getByRole('dialog', { name: 'User created' });
  await sheet.waitFor({ timeout: 5000 });
  await settle(page, 900);
  const said = await sheet.innerText();
  check(
    said.includes('user.created') && said.includes('In the chain') && said.includes('Hash before it'),
    'a row opens its event: its name, its outcome, its place in the chain',
  );
  check(said.includes(`${tag}-ada`) && said.includes('Open the person'), 'the event names its target, with Open the person for an admin');
  await shot(page, 'event-sheet');
  await page.keyboard.press('Escape');
  await sheet.waitFor({ state: 'hidden', timeout: 5000 });
  await page.locator('[data-filter-bar] input[type=search]').fill('');
  await settle(page, 1200);

  // new events wait while the pointer is on the rows, and arrive by themselves when it is not
  const before = await rowCount(page);
  await page.locator('[data-page-slot] tbody tr[data-row-id]').nth(1).hover();
  await signIn(`${tag}-ada`, PASSWORD);
  const pill = page.locator('[data-page-slot] button', { hasText: /new events?/ });
  await pill.waitFor({ timeout: 20000 });
  check((await rowCount(page)) === before, `new events wait behind “${(await pill.innerText()).trim()}” while the pointer is on the rows`);
  await shot(page, 'events-new-waiting');
  await pill.click();
  await settle(page);
  check((await rowCount(page)) > before && !(await pill.count()), 'pressing it brings them in');
  await page.mouse.move(4, 400);
  const now = await rowCount(page);
  await signIn(`${tag}-ada`, PASSWORD);
  await page.waitForFunction(
    (n) => Number(document.querySelector('[data-filter-bar] [role=status]')?.textContent?.replace(/\D/g, '') ?? 0) > n,
    now,
    { timeout: 20000 },
  );
  check(!(await pill.count()), 'at the top, untouched, new events arrive directly');

  // export
  const [csv] = await Promise.all([
    page.waitForEvent('download', { timeout: 40000 }),
    page.getByRole('button', { name: 'Export CSV' }).click(),
  ]);
  const csvText = await exported(csv);
  check(/\.csv$/.test(csv.suggestedFilename()) && csvText.startsWith('record,seq'), `Export CSV downloads ${csv.suggestedFilename()}`);
  // the log is read again (the export is an event itself): its rows glide into place first
  await settle(page, 1500);
  await shot(page, 'events-exported');
  await page.getByRole('button', { name: 'Other formats' }).click();
  const [jsonl] = await Promise.all([
    page.waitForEvent('download', { timeout: 40000 }),
    page.getByRole('menuitem', { name: 'Export JSONL' }).click(),
  ]);
  const head = JSON.parse((await exported(jsonl)).split('\n')[0]);
  check(/\.jsonl$/.test(jsonl.suggestedFilename()) && head.vigil_audit_export === 1, `Export JSONL downloads ${jsonl.suggestedFilename()}`);
  await settle(page, 1500);
  w = await whats(page);
  check(w.includes('Audit log exported'), 'the export is in the log itself');

  // ---------------------------------------------------------------- Forwarding
  await page.getByRole('tab', { name: 'Forwarding' }).click();
  await page.getByText('Kept for').waitFor({ timeout: 10000 });
  await settle(page);
  check(new URL(page.url()).searchParams.get('tab') === 'forwarding', 'the tab is in the address');
  check(await page.getByText('How forwarding works').isVisible(), 'how forwarding works is said');
  await shot(page, 'forwarding-en-light-1440');
  const sinkName = `${tag}-sink`;
  await page.getByRole('button', { name: 'Add a sink' }).click();
  let dialog = page.getByRole('dialog', { name: 'Add a sink' });
  await dialog.waitFor({ timeout: 5000 });
  await settle(page);
  await dialog.getByLabel('Name').fill(sinkName);
  await dialog.locator('#au-sink-kind').click();
  await page.getByRole('option', { name: 'Webhook' }).click();
  await dialog.getByLabel('Address').fill(hookUrl);
  await dialog.getByLabel('Signing secret').fill('short');
  check(await dialog.getByText('At least 16 characters').first().isVisible(), 'a short signing secret is said under its field');
  await dialog.getByLabel('Signing secret').fill(`${tag}-signing-secret`);
  await settle(page, 900);
  await shot(page, 'sink-dialog');
  await dialog.getByRole('button', { name: 'Add a sink' }).click();
  const row = page.locator('[data-page-slot]').getByText(sinkName, { exact: true });
  await row.waitFor({ timeout: 10000 });
  await dialog.waitFor({ state: 'hidden', timeout: 5000 });
  await settle(page, 900);
  const sinkText = await row.locator('xpath=ancestor::div[contains(@class,"border-b")][1]').innerText();
  check(
    sinkText.includes('Webhook') && sinkText.includes('Signed') && sinkText.includes(hookUrl),
    `the sink is listed: webhook, signed, its address (${sinkText.replace(/\s+/g, ' ')})`,
  );
  await shot(page, 'forwarding-sink');

  const sinkRow = row.locator('xpath=ancestor::div[contains(@class,"border-b")][1]');
  await sinkRow.getByRole('button', { name: 'Test' }).click();
  await page.waitForFunction(() => /accepted the test event|did not accept/.test(document.body.innerText), null, { timeout: 30000 });
  check(await page.getByText(`${sinkName} accepted the test event`).first().isVisible(), 'Test: the sink accepted the test event');
  check(
    received.some((r) => /^t=\d+,v1=[0-9a-f]{64}$/.test(r.signature)),
    `our receiver got a signed POST (${received.length})`,
  );

  await sinkRow.getByRole('button', { name: 'Edit' }).click();
  dialog = page.getByRole('dialog', { name: `Edit ${sinkName}` });
  await dialog.waitFor({ timeout: 5000 });
  check(true, 'Edit opens the sink');
  await dialog.getByLabel('Name').fill(`${sinkName}-2`);
  await dialog.getByRole('button', { name: 'Save' }).click();
  await page.locator('[data-page-slot]').getByText(`${sinkName}-2`, { exact: true }).waitFor({ timeout: 10000 });
  check(true, 'the sink is renamed');

  const row2 = page
    .locator('[data-page-slot]')
    .getByText(`${sinkName}-2`, { exact: true })
    .locator('xpath=ancestor::div[contains(@class,"border-b")][1]');
  await row2.getByRole('button', { name: 'Remove' }).click();
  const askd = page.locator('[role=alertdialog]');
  await askd.waitFor({ timeout: 5000 });
  check((await askd.innerText()).includes(`Remove ${sinkName}-2?`), 'Remove asks first');
  await page.waitForFunction(() => {
    const b = document.querySelector('[role=alertdialog] [data-slot=alert-dialog-action]');
    return !!b && !b.hasAttribute('data-arming') && getComputedStyle(b).opacity === '1';
  });
  await shot(page, 'sink-remove-asks');
  await askd.locator('[data-slot=alert-dialog-action]').click();
  await page.locator('[data-page-slot]').getByText(`${sinkName}-2`, { exact: true }).waitFor({ state: 'detached', timeout: 10000 });
  check(!(await call('ListAuditSinks')).some((s) => s.name.startsWith(tag)), 'the sink is removed');

  // retention, changed and put back
  const keep0 = settings0.keep_days;
  for (const days of [keep0 === 400 ? 401 : 400, keep0]) {
    await page.getByRole('button', { name: 'Change retention' }).click();
    dialog = page.getByRole('dialog', { name: 'Change retention' });
    await dialog.waitFor({ timeout: 5000 });
    await dialog.getByLabel('Days to keep').fill(String(days));
    if (days !== keep0) await settle(page, 900).then(() => shot(page, 'retention-dialog'));
    await dialog.getByRole('button', { name: 'Save' }).click();
    await dialog.waitFor({ state: 'hidden', timeout: 5000 });
    await settle(page);
    const kept = (await call('GetAuditSettings')).keep_days;
    const words = days ? `${days} days` : 'For ever';
    check(
      kept === days && (await page.getByText(words, { exact: true }).isVisible()),
      `retention ${days}: saved, and Kept for says ${words}`,
    );
  }

  await page.getByRole('button', { name: 'Verify chain' }).click();
  await page.getByText(/The chain is intact/).waitFor({ timeout: 15000 });
  check(true, 'Verify chain: the chain is intact');
  await shot(page, 'forwarding-verified');
  check(admin.errors.length === 0, `admin: no console errors or failed requests (${admin.errors.slice(0, 5).join(' | ')})`);

  // ---------------------------------------------------------------- who may read it
  const bob = await call('CreateLocalUser', { username: `${tag}-bob`, password: PASSWORD });
  made.users.push(bob.id);
  const b = await open(`${tag}-bob`, PASSWORD);
  const asked = [];
  b.page.on('request', (r) => /\/api\/v1\/(ListAuditEvents|ListAuditSinks|GetAuditSettings)/.test(r.url()) && asked.push(r.url()));
  await b.page.goto(`${ui}/audit`);
  await b.page.getByText('You cannot read the audit log').waitFor({ timeout: 15000 });
  await settle(b.page);
  check(asked.length === 0, 'someone who is neither admin nor auditor gets “You cannot read the audit log”, and no call of it');
  check(!(await b.page.locator('nav a[href="/audit"]').count()), 'their sidebar has no Audit log');
  await shot(b.page, 'not-for-you');
  const auditor = (await call('ListRoles')).find((r) => (r.capabilities ?? []).includes('audit.read'));
  await call('BindRole', { role: auditor.id, user_target: { type: 'User', id: bob.id } });
  await b.page.reload();
  await b.page.locator('[data-page-slot] tbody td[data-col="action"]').first().waitFor({ timeout: 15000 });
  check(true, 'given the Auditor role, they read the events');
  await b.page.getByRole('tab', { name: 'Forwarding' }).click();
  await b.page.getByText('Kept for').waitFor({ timeout: 10000 });
  await settle(b.page);
  const theirs = await b.page.locator('[data-page-slot]').innerText();
  check(
    !/Add a sink|Change retention/.test(theirs) && (await b.page.getByRole('button', { name: 'Verify chain' }).isVisible()),
    'an auditor verifies, and sees nothing that changes anything',
  );
  await shot(b.page, 'auditor-forwarding');
  check(b.errors.length === 0, `the other person: no console errors or failed requests (${b.errors.slice(0, 5).join(' | ')})`);
  await b.ctx.close();

  // ---------------------------------------------------------------- the language switched live
  await page.goto(`${ui}/audit`);
  await page.locator('[data-page-slot] tbody td[data-col="action"]').first().waitFor({ timeout: 15000 });
  await settle(page);
  for (const [lang, name, tab, col] of [
    ['de', 'Deutsch', 'Weiterleitung', 'Ereignis'],
    ['en', 'English', 'Forwarding', 'What happened'],
  ]) {
    await page.locator('aside, [data-slot=page-shell]').locator('[data-slot=popover-trigger]').filter({ hasText: 'admin' }).first().click();
    await settle(page);
    await page.getByRole('radio', { name }).click();
    await page.waitForTimeout(1500);
    await page.keyboard.press('Escape');
    await settle(page);
    const tabs = await page.locator('[data-page-slot] [role=tab]').allInnerTexts();
    const heads = await page.locator('[data-page-slot] thead th').allInnerTexts();
    check(
      tabs.includes(tab) && heads.includes(col),
      `the page follows the switch to ${name} live (${tabs.join(', ')}; ${heads.join(', ')})`,
    );
    await shot(page, `switched-to-${lang}`);
  }

  // ---------------------------------------------------------------- every language, theme and width
  for (const lang of ['en', 'de'])
    for (const theme of ['light', 'dark']) {
      const v = await open('admin', 'vigil-admin-pw', { theme });
      await v.call('SetUserLanguage', { language: lang });
      for (const width of [390, 1440, 1920]) {
        await v.page.setViewportSize({ width, height: 900 });
        for (const tab of ['events', 'forwarding']) {
          await v.page.goto(`${ui}/audit${tab === 'events' ? '' : '?tab=forwarding'}`);
          await v.page
            .locator(tab === 'events' ? '[data-page-slot] tbody tr[data-row-id]' : '[data-page-slot] dl')
            .first()
            .waitFor({ timeout: 15000 });
          await settle(v.page, 1200);
          check((await v.page.evaluate(() => document.documentElement.lang)) === lang, `${tab} ${lang} ${theme} ${width}: in ${lang}`);
          const wide = await v.page.evaluate(() => {
            const slot = document.querySelector('[data-page-slot]');
            return Math.max(document.documentElement.scrollWidth - window.innerWidth, slot ? slot.scrollWidth - slot.clientWidth : 0);
          });
          check(wide <= 0, `${tab} ${lang} ${theme} ${width}: no sideways scroll (${wide})`);
          await shot(v.page, `${tab}-${lang}-${theme}-${width}`);
          if (docs && tab === 'events' && lang === 'en' && width === 1440)
            await v.page.screenshot({
              path: fileURLToPath(new URL(`../docs/site/public/shots/audit-log-${theme}.jpg`, import.meta.url)),
              type: 'jpeg',
              quality: 85,
            });
        }
      }
      check(v.errors.length === 0, `${lang} ${theme}: no console errors or failed requests (${v.errors.slice(0, 5).join(' | ')})`);
      await v.call('SetUserLanguage', { language: 'en' });
      await v.ctx.close();
    }
} catch (e) {
  check(false, `the run stopped: ${e.message}`);
  await shot(page, 'stopped').catch(() => {});
} finally {
  // put back what was changed, and remove what was made
  for (const s of (await call('ListAuditSinks').catch(() => [])).filter((s) => s.name.startsWith(tag)))
    await call('DeleteAuditSink', { id: s.id }).catch((e) => check(false, `remove the sink ${s.name}: ${e.message}`));
  if ((await call('GetAuditSettings').catch(() => settings0)).keep_days !== settings0.keep_days)
    await call('UpdateAuditSettings', { keep_days: settings0.keep_days }).catch((e) =>
      check(false, `put the retention back: ${e.message}`),
    );
  for (const id of made.users)
    await call('DeleteUser', { user: id, force: true }).catch((e) => check(false, `remove the user ${id}: ${e.message}`));
  await call('SetUserLanguage', { language: 'en' }).catch(() => {});
  await browser.close();
  hook.close();
}
if (shellSaid.size) console.log(`\nsaid by the window on every page, not this one's:\n  ${[...shellSaid].join('\n  ')}`);
console.log(failures.length ? `\n${failures.length} failed` : '\nall passed');
process.exit(failures.length ? 1 : 0);
