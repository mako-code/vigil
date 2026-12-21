#!/usr/bin/env node
// A secret's page (/secrets/s/:id) and an environment's page (/secrets/e/:slug) against a running Core
// (e2e/README.md). As admin / vigil-admin-pw, through the API, it makes an unprotected and a protected environment,
// a secret with values in the base and the unprotected one, a plain value, a person to grant to, and two admins of its
// own, all named sec-pages-*; the first drives the pages (a person's language is their own, and other runs on the
// same Core switch admin's). Then, on the secret's page: the header and its tabs; a value revealed with its
// eye (RevealSecret); Set value (a new version); a value of its own on a server (Add a value for a server); Share (a
// one-view link); Rotate now (asks first); History: Compare two versions (the same or not, then both values) and Roll
// back (asks first, a new version); Runs; Settings saved; Move to another folder. On a protected environment Set value
// waits: the admin who asked sees Withdraw and never Approve, and the second admin approves it from the environment's
// page. On the environment's page: the figures, a snapshot taken, a value changed, the snapshot restored (its preview
// first) and removed; Changes (a change's names open under it, Revert); Access (a grant added for the person, its
// level changed, removed); Settings (the name saved, the order, the protection); Rotate data key. Then both pages in
// English and German, light and dark, at 390, 1440 and 1920 px, the language switched live, and no console error and
// no failed request anywhere (the window's own warnings on every page are printed and not counted). Everything it made
// is removed.
//   node e2e/security-secret-pages.mjs <core> [<ui>] [<out dir>]
// <ui> is where the page is served: Core itself once the web is built into it (the default), or a Vite dev server that
// passes the API on to Core. Frames go to <out dir> (default e2e/.artifacts/security-secret-pages).
import { fileURLToPath } from 'node:url';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const core = (args[0] ?? 'http://127.0.0.1:8460').replace(/\/$/, '');
const ui = (args[1] ?? core).replace(/\/$/, '');
const out = args[2] ?? fileURLToPath(new URL('.artifacts/security-secret-pages', import.meta.url));
mkdirSync(out, { recursive: true });
const tag = `sec-pages-${Date.now().toString(36).slice(-5)}`;
const PASSWORD = 'Quiet-Harbor-7319!';
const ADMIN_PW = 'vigil-admin-pw';

const failures = [];
const check = (ok, what) => {
  console.log(ok ? '  ok  ' : '  FAIL', what);
  if (!ok) failures.push(what);
};
/**
 * A message the window itself says on every page under the Vite dev server (not these pages': /apps says them too),
 * printed when seen and left out of the count: React's about use() in the router's page loader in German (lib/router.tsx Loaded).
 */
const SHELL = [/This library called use\(\) to suspend/];
const shellSaid = new Set();

// ------------------------------------------------------------------ the browser and the API
const browser = await chromium.launch();
const traffic = new WeakMap();
/** a browser context signed in as `username`, the theme set before any page loads, with its own error and call lists */
async function open(username = 'admin', password = ADMIN_PW, { theme = 'light', width = 1440, height = 900 } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, permissions: ['clipboard-read', 'clipboard-write'] });
  await ctx.addInitScript((th) => {
    try {
      if (!sessionStorage.getItem('e2e-theme-set')) {
        localStorage.setItem('vigil:theme', th);
        sessionStorage.setItem('e2e-theme-set', '1');
      }
    } catch {}
  }, theme);
  const res = await ctx.request.post(`${ui}/auth/login`, { data: { username, password } });
  if (!res.ok()) throw new Error(`${username} could not sign in: ${res.status()}`);
  const page = await ctx.newPage();
  const pending = new Set();
  const activity = { pending, last: 0 };
  traffic.set(page, activity);
  const done = (r) => {
    if (pending.delete(r)) activity.last = Date.now();
  };
  page.on('requestfinished', done);
  page.on('requestfailed', done);
  const errors = [];
  /** the API calls the page made, by name, with their params */
  const calls = [];
  const said = (text) => {
    const shell = SHELL.find((re) => re.test(text));
    if (shell) shellSaid.add(text.split('\n')[0].slice(0, 120));
    else errors.push(text.split('\n')[0]);
  };
  page.on('console', (m) => m.type() === 'error' && said(m.text()));
  page.on('pageerror', (e) => said(String(e)));
  page.on('requestfailed', (r) => !/\/ws$/.test(r.url()) && errors.push(`failed ${r.url()} ${r.failure()?.errorText}`));
  page.on('response', (r) => r.status() >= 400 && errors.push(`${r.status()} ${r.url()}`));
  page.on('request', (r) => {
    const m = /\/api\/v1\/(\w+)$/.exec(r.url());
    if (m) {
      pending.add(r);
      calls.push({ name: m[1], params: r.postDataJSON?.() ?? {} });
    }
  });
  const call = async (name, params = {}) => {
    const r = await ctx.request.post(`${ui}/api/v1/${name}`, { data: params });
    const body = await r.json().catch(() => null);
    if (!r.ok()) throw new Error(`${name}: ${r.status()} ${JSON.stringify(body)}`);
    return body;
  };
  return { ctx, page, errors, calls, call };
}
/** admin / vigil-admin-pw: the seed and the clean-up, through the API (other runs on this Core switch its language) */
const root = await open();
const { call } = root;
/** the admin who drives the pages: one of this run's own, so its language is its own */
let admin = root;
let page = root.page;
const shot = (p, n) => p.screenshot({ path: join(out, `${n}.png`) });
const settle = (p, ms = 700) => p.waitForTimeout(ms);
/** the page drawn now (a page that leaves stays in the DOM while it fades) */
const slot = (p) => p.locator('[data-page-slot]').last();
/** the header: the title, its facts, the tabs and the actions (the page's first part) */
const header = (p) => slot(p).locator('[data-page-part="0"]').first();
/** goes to `path` and waits for its header's tabs */
async function to(p, path) {
  // A mutation can start follow-up reads after its toast or URL change. A hard navigation would cancel them.
  const activity = traffic.get(p);
  const deadline = Date.now() + 10000;
  while (activity.pending.size || Date.now() - activity.last < 250) {
    if (Date.now() > deadline) throw new Error('API reads did not settle before opening ' + path);
    await p.waitForTimeout(50);
  }
  await p.goto(`${ui}${path}`);
  await header(p).locator('[role=tab]').first().waitFor({ timeout: 20000 });
  await settle(p, 900);
}
const tabs = (p) => header(p).locator('[role=tab]').allInnerTexts();
/** the toast that says `text` shows */
const toasted = (p, text) =>
  p
    .locator('[data-slot=toast]', { hasText: text })
    .first()
    .waitFor({ timeout: 10000 })
    .then(
      () => true,
      () => false,
    );
/** the dialog open now */
const dialog = (p) => p.locator('[role=dialog]').last();
/** answers the ask-first dialog with its confirming button, once it may be pressed; returns what it said */
async function confirm(p) {
  const asked = p.locator('[role=alertdialog]');
  await asked.waitFor({ timeout: 5000 });
  const text = await asked.innerText();
  await p.waitForFunction(() => {
    const b = document.querySelector('[role=alertdialog] [data-slot=alert-dialog-action]');
    return !!b && !b.hasAttribute('data-arming') && getComputedStyle(b).opacity === '1';
  });
  await asked.locator('[data-slot=alert-dialog-action]').click();
  await asked.waitFor({ state: 'hidden', timeout: 5000 });
  return text;
}
/** picks `option` in the Etro select opened by `trigger` */
async function choose(p, trigger, option) {
  await trigger.click();
  await p.getByRole('option', { name: option, exact: true }).click();
  await settle(p, 400);
}
const called = (who, name, since = 0) => who.calls.slice(since).some((c) => c.name === name);

const made = { envs: [], users: [], secrets: [] };
let ada;
try {
  // ---------------------------------------------------------------- the seed
  const stage = await call('CreateSecretEnvironment', { name: `${tag}-stage`, slug: `${tag}-stage`, protected: false });
  made.envs.push(stage.slug);
  const prod = await call('CreateSecretEnvironment', { name: `${tag}-prod`, slug: `${tag}-prod`, protected: true });
  made.envs.push(prod.slug);
  const folder = `/${tag}`;
  const tok = await call('CreateSecret', {
    path: folder,
    name: 'API_TOKEN',
    env: 'base',
    value: 'first-value-1',
    is_secret: true,
    description: 'The payment provider’s key',
  });
  made.secrets.push(tok.id);
  await call('SetSecrets', { env: stage.slug, changes: [{ path: folder, name: 'API_TOKEN', value: 'stage-value-1' }], source: 'api' });
  const plain = await call('CreateSecret', { path: folder, name: 'LOG_LEVEL', env: 'base', value: 'info', is_secret: false });
  made.secrets.push(plain.id);
  const ben = await call('CreateLocalUser', { username: `${tag}-ben`, password: PASSWORD });
  made.users.push(ben.id);
  const adaUser = await call('CreateLocalUser', { username: `${tag}-ada`, password: PASSWORD });
  made.users.push(adaUser.id);
  await call('UpdateUserAdmin', { user: adaUser.id, admin: true });
  const amyUser = await call('CreateLocalUser', { username: `${tag}-amy`, password: PASSWORD });
  made.users.push(amyUser.id);
  await call('UpdateUserAdmin', { user: amyUser.id, admin: true });
  admin = await open(`${tag}-amy`, PASSWORD);
  page = admin.page;
  await admin.call('SetUserLanguage', { language: 'en' });
  const server = (await call('ListServers')).find((s) => s.info?.local) ?? (await call('ListServers'))[0];
  const versions = (env) => call('ListSecretVersions', { id: tok.id, env });
  check(!!server, 'a server to give a value of its own');

  // ---------------------------------------------------------------- the secret's page
  let mark = admin.calls.length;
  await to(page, `/secrets/s/${tok.id}`);
  const h = await header(page).innerText();
  check(
    h.includes('API_TOKEN') && h.includes(`Secret in ${folder}`),
    `the header names it and where it lives (${h.split('\n').slice(0, 3).join(' · ')})`,
  );
  check((await tabs(page)).join('|') === 'Overview|History|Runs|Settings', `its tabs (${(await tabs(page)).join(', ')})`);
  check(
    ['GetSecret', 'ListSecretEnvironments', 'GetSecretsPolicy'].every((n) => called(admin, n, mark)),
    'it reads GetSecret, ListSecretEnvironments and GetSecretsPolicy',
  );
  check(
    (await header(page).locator('[data-share-secret]').count()) === 1 && (await header(page).locator('[data-rotate]').count()) === 1,
    'Share and Rotate now are in the header',
  );
  const values = slot(page).locator('[data-values]');
  check(
    (await values.locator(`[data-key="base"]`).count()) === 1 &&
      (await values.locator(`[data-key="${stage.slug}"]`).count()) === 1 &&
      (await values.locator(`[data-key="${prod.slug}"]`).count()) === 1,
    'Values has a row for the base and each new environment',
  );
  check((await values.locator(`[data-key="${prod.slug}"]`).innerText()).includes('From base'), 'the protected one falls back to the base');
  check(!(await values.innerText()).includes('first-value-1'), 'no value is on the page before the eye');
  await shot(page, 'secret-overview');

  // the eye: one value, read with RevealSecret
  mark = admin.calls.length;
  await values.locator('[data-key="base"] [data-reveal]').click();
  await page.waitForFunction(
    () => document.querySelector('[data-values] [data-key="base"]')?.textContent?.includes('first-value-1'),
    null,
    {
      timeout: 8000,
    },
  );
  const revealed = admin.calls.slice(mark).filter((c) => c.name === 'RevealSecret');
  check(revealed.length === 1 && revealed[0].params.env === 'base', 'the eye reads that one value with RevealSecret and shows it');
  await shot(page, 'secret-revealed');
  await values.locator('[data-key="base"] [data-reveal]').click();
  await settle(page, 1200);
  check(!(await values.innerText()).includes('first-value-1'), 'the eye masks it again');

  // Set value: a new version in the unprotected environment
  await values.locator(`[data-change="${stage.slug}"]`).click();
  await dialog(page).waitFor({ timeout: 5000 });
  check((await dialog(page).innerText()).includes(`API_TOKEN in ${tag}-stage`), 'Change opens Set value for that environment');
  await dialog(page).locator('[data-new-value]').fill('stage-value-2');
  await settle(page, 500);
  await shot(page, 'secret-set-value');
  await dialog(page).locator('[data-save-value]').click();
  check(await toasted(page, `Saved API_TOKEN in ${tag}-stage`), 'Save says so');
  await settle(page, 1000);
  let vs = await versions(stage.slug);
  check(vs.find((v) => v.current)?.version === 2, `the environment has version 2 now (${vs.map((v) => v.version).join(', ')})`);
  check((await values.locator(`[data-key="${stage.slug}"]`).innerText()).includes('version 2'), 'its row says version 2');

  // a value of its own on a server
  await slot(page).locator('[data-add-override]').click();
  await dialog(page).waitFor({ timeout: 5000 });
  await choose(page, dialog(page).locator('[data-override-target]'), server.name);
  await dialog(page).locator('[data-override-value]').fill('on-this-server-1');
  await settle(page, 500);
  await shot(page, 'secret-add-override');
  await dialog(page).getByRole('button', { name: 'Save', exact: true }).click();
  check(await toasted(page, "Saved the server's value"), 'the override is saved');
  await slot(page).locator(`[data-overrides] [data-key="Server:${server.id}"]`).waitFor({ timeout: 8000 });
  check(true, `the server ${server.name} is listed with its own value`);

  // Rotate now: asks first, then a new value in the base and the unprotected environment
  await header(page).locator('[data-rotate]').click();
  const rot = await confirm(page);
  check(rot.includes('Rotate API_TOKEN') && rot.includes(`${tag}-stage`), `Rotate now asks first, naming where (${rot.split('\n')[0]})`);
  check(await toasted(page, 'Rotated in 2 environments'), 'it rotated in the base and the unprotected environment');
  vs = await versions(stage.slug);
  check(vs.find((v) => v.current)?.version === 3, 'the environment has version 3 now');

  // Share: a one-view link to one value
  await header(page).locator('[data-share-secret]').click();
  await dialog(page).waitFor({ timeout: 5000 });
  await dialog(page).locator('[data-make-link]').click();
  await dialog(page).locator('[data-share-url]').waitFor({ timeout: 8000 });
  const url = await dialog(page).locator('[data-share-url]').innerText();
  check(/\/s\//.test(url) || /#/.test(url), `Share makes a link (${url.slice(0, 40)}…)`);
  await settle(page, 500);
  await shot(page, 'secret-share');
  await dialog(page).getByRole('button', { name: 'Done' }).click();
  await dialog(page).waitFor({ state: 'hidden', timeout: 5000 });

  // History: compare and roll back
  mark = admin.calls.length;
  await header(page).getByRole('tab', { name: 'History' }).click();
  await slot(page).locator('[data-versions]').waitFor({ timeout: 8000 });
  check(called(admin, 'ListSecretVersions', mark), 'History reads ListSecretVersions');
  await slot(page).locator(`[data-env="${stage.slug}"]`).click();
  await page.waitForURL(new RegExp(`env=${stage.slug}`));
  await settle(page);
  const rows = await slot(page).locator('[data-versions] > li').count();
  check(rows === 3, `${tag}-stage has 3 versions (${rows})`);
  await slot(page).locator('[data-versions] [data-compare="1"]').click();
  const cmp = slot(page).locator('[data-compare-view]');
  await cmp.waitFor({ timeout: 5000 });
  await page.waitForFunction(() => /different value|same value/i.test(document.querySelector('[data-compare-view]')?.textContent ?? ''));
  check((await cmp.innerText()).includes('A different value'), 'Compare says v1 and the current one differ (by digest)');
  check(!(await cmp.innerText()).includes('stage-value-1'), 'no value is shown before Show both values');
  await cmp.locator('[data-show-values]').click();
  await page.waitForFunction(() => document.querySelector('[data-compare-view]')?.textContent?.includes('stage-value-1'), null, {
    timeout: 8000,
  });
  check(
    admin.calls.some((c) => c.name === 'DiffSecretVersions' && c.params.values === true),
    'Show both values reads them (DiffSecretVersions with values) and shows them',
  );
  await shot(page, 'secret-history-compare');
  await slot(page).locator('[data-versions] [data-rollback="1"]').click();
  const rb = await confirm(page);
  check(rb.includes('Roll back to version 1'), 'Roll back asks first');
  check(await toasted(page, 'Back to version 1'), 'Roll back says so');
  vs = await versions(stage.slug);
  check(vs.find((v) => v.current)?.version === 4, 'a roll back is a new version (4)');

  // Runs: every change, read and share of it
  mark = admin.calls.length;
  await header(page).getByRole('tab', { name: 'Runs' }).click();
  await settle(page, 1200);
  check(
    admin.calls.slice(mark).some((c) => c.name === 'ListActivity' && c.params.mentions === `${folder}/API_TOKEN`),
    'Runs reads the runs that name it (ListActivity by mention)',
  );
  const runRows = slot(page).locator('[data-slot=runs-view] button[data-key]');
  await runRows.first().waitFor({ timeout: 8000 });
  const runCount = await runRows.count();
  check(runCount >= 2, `Runs lists the secret's runs (${runCount})`);
  check((await runRows.first().getAttribute('aria-expanded')) === 'true', 'the newest run is open, its log under it');
  // another run opens its log under its row (GetRun)
  const second = runRows.nth(1);
  const secondId = await second.getAttribute('data-key');
  mark = admin.calls.length;
  await second.click();
  await settle(page, 1200);
  check((await second.getAttribute('aria-expanded')) === 'true', 'a press opens another run');
  check(
    admin.calls.slice(mark).some((c) => c.name === 'GetRun' && c.params.id === secondId),
    'its log is read (GetRun) and shown under its row',
  );
  check(await slot(page).locator(`[data-slot=runs-view] [role=group]`).isVisible(), "the run's log stands under its row");
  await shot(page, 'secret-runs');

  // Settings: what it is for, saved
  await header(page).getByRole('tab', { name: 'Settings' }).click();
  const form = slot(page).locator('[data-secret-settings]');
  await form.waitFor({ timeout: 5000 });
  await form.locator('textarea').first().fill('The payment provider’s key, rotated monthly');
  await page.locator('[data-slot=save-bar]').getByRole('button', { name: 'Save' }).click();
  await page.locator('[data-slot=save-bar][data-clean]').waitFor({ timeout: 8000 });
  check(
    (await call('GetSecret', { id: tok.id })).description === 'The payment provider’s key, rotated monthly',
    'Settings saves what it is for',
  );
  await shot(page, 'secret-settings');

  // Move: to another folder (its reference changes with it)
  await header(page).getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: 'Move…' }).click();
  await dialog(page).waitFor({ timeout: 5000 });
  await dialog(page).locator('input').first().fill(`${folder}/moved`);
  await dialog(page).getByRole('button', { name: 'Move', exact: true }).click();
  await dialog(page).waitFor({ state: 'hidden', timeout: 8000 });
  await settle(page, 1000);
  check((await call('GetSecret', { id: tok.id })).path === `${folder}/moved`, 'Move puts it in the other folder');
  await page.waitForFunction(
    (f) => [...document.querySelectorAll('[data-page-slot] [data-slot=page-header]')].pop()?.textContent?.includes(f),
    `${folder}/moved`,
    {
      timeout: 8000,
    },
  );
  check(true, 'the header follows it there');

  // ---------------------------------------------------------------- a protected environment: the change waits
  await to(page, `/secrets/s/${tok.id}`);
  await values.locator(`[data-change="${prod.slug}"]`).click();
  await dialog(page).waitFor({ timeout: 5000 });
  check(
    (await dialog(page).innerText()).includes('waits until someone else approves it'),
    'Set value in a protected environment says it waits',
  );
  await dialog(page).locator('[data-new-value]').fill('prod-value-1');
  await dialog(page).locator('[data-save-value]').click();
  check(await toasted(page, `The change waits in ${tag}-prod`), 'the change waits, and says so');
  const waiting = slot(page).locator('[data-waiting]');
  await waiting.locator('[data-withdraw]').waitFor({ timeout: 10000 });
  check(
    (await waiting.locator('[data-apply]').count()) === 0 && (await waiting.locator('[data-withdraw]').count()) === 1,
    'whoever asked sees Withdraw and never Approve',
  );
  check((await waiting.innerText()).includes('Someone else approves it'), 'it says someone else approves it');
  check((await header(page).innerText()).includes('1 change waits'), 'the header counts it');
  await shot(page, 'secret-waiting');

  ada = await open(`${tag}-ada`, PASSWORD);
  await ada.call('SetUserLanguage', { language: 'en' });
  await to(ada.page, `/secrets/e/${prod.slug}`);
  const adaWaiting = slot(ada.page).locator('[data-waiting]');
  await adaWaiting.locator('[data-apply]').waitFor({ timeout: 10000 });
  check((await adaWaiting.innerText()).includes(`Asked for by ${tag}-amy`), 'the second admin sees who asked');
  await shot(ada.page, 'env-waiting-second-admin');
  const beforeApproval = ada.calls.length;
  await adaWaiting.locator('[data-apply]').click();
  const approval = ada.page.getByRole('dialog', { name: 'Approve this request?' });
  await approval.waitFor({ timeout: 5000 });
  const review = await approval.innerText();
  check(
    review.includes(`1 change in ${prod.name}`) && review.includes(`${folder}/moved/API_TOKEN`) && !review.includes('prod-value-1'),
    'the inline confirmation names the environment and key and hides the value',
  );
  check(review.includes('0 of 1 approval') && review.includes('final approval'), 'the deciding vote explains immediate application');
  await approval.locator('[data-decision-comment]').fill('Cancelled comment');
  await approval.getByRole('button', { name: 'Cancel', exact: true }).click();
  await approval.waitFor({ state: 'hidden', timeout: 5000 });
  check(!called(ada, 'ApproveRequest', beforeApproval), 'opening and cancelling never submits a vote');
  await adaWaiting.locator('[data-apply]').click();
  const comment = approval.locator('[data-decision-comment]');
  check((await comment.inputValue()) === '', 'a cancelled comment is cleared');
  await comment.fill('Checked the new key');
  await approval.getByRole('button', { name: 'Approve and apply', exact: true }).click();
  check(await toasted(ada.page, 'Approved: the change is applied'), 'the second admin approves it');
  const votes = ada.calls.slice(beforeApproval).filter((c) => c.name === 'ApproveRequest');
  check(votes.length === 1 && votes[0].params.comment === 'Checked the new key', 'confirming records one vote with the comment');
  await ada.page.waitForFunction(() => document.querySelector('[data-waiting] [data-status="applied"]'), null, { timeout: 8000 });
  check(true, 'it shows applied where it was');
  vs = await versions(prod.slug);
  check(
    vs.some((v) => v.current && v.version === 1),
    'the protected environment has its value now',
  );
  // a second change waits, and the second admin rejects it (asks first)
  await call('SetSecrets', {
    env: prod.slug,
    changes: [{ path: `${folder}/moved`, name: 'API_TOKEN', value: 'prod-value-2' }],
    comment: 'Not this one',
    source: 'api',
  });
  // The pending list updates live. A full navigation here can abort the refresh triggered by the change.
  await header(ada.page)
    .getByRole('tab', { name: /Changes/ })
    .click();
  const toReject = slot(ada.page).locator('[data-waiting] [data-reject]');
  await toReject.waitFor({ timeout: 10000 });
  check((await slot(ada.page).locator('[data-waiting]').innerText()).includes('Not this one'), 'a waiting change shows its comment');
  await toReject.click();
  const rej = await confirm(ada.page);
  check(rej.includes('Reject'), 'Reject asks first');
  check(await toasted(ada.page, 'Rejected'), 'the second admin rejects it');
  await ada.page.waitForFunction(() => document.querySelector('[data-waiting] [data-status="rejected"]'), null, { timeout: 8000 });
  check((await call('ListSecretChanges', { env: prod.slug, status: 'pending' })).length === 0, 'nothing waits any more');
  check(ada.errors.length === 0, `the second admin: no console errors or failed requests (${ada.errors.slice(0, 5).join(' | ')})`);
  await ada.ctx.close();
  ada = undefined;

  // ---------------------------------------------------------------- the environment's page
  mark = admin.calls.length;
  await to(page, `/secrets/e/${stage.slug}`);
  check((await tabs(page)).join('|') === 'Overview|Changes|Snapshots|Access|Settings', `its tabs (${(await tabs(page)).join(', ')})`);
  check(
    ['ListSecretEnvironments', 'ListSecretChanges', 'ListSecretSnapshots'].every((n) => called(admin, n, mark)),
    'it reads ListSecretEnvironments, ListSecretChanges and ListSecretSnapshots',
  );
  const eh = await header(page).innerText();
  check(
    eh.includes(`${tag}-stage`) && eh.includes('1 secret'),
    `the header names it and counts its secrets (${eh.split('\n').slice(0, 3).join(' · ')})`,
  );
  await shot(page, 'env-overview');

  // a snapshot, then a change, then back to it
  await header(page).locator('[data-snapshot]').click();
  await dialog(page).waitFor({ timeout: 5000 });
  await dialog(page).locator('input').fill(`${tag} before the switch`);
  await dialog(page).locator('[data-take-snapshot]').click();
  check(await toasted(page, `${tag} before the switch`), 'Take a snapshot says so');
  const snaps = await call('ListSecretSnapshots', { env: stage.slug });
  check(snaps.length === 1, 'the snapshot is there');
  await call('SetSecrets', {
    env: stage.slug,
    changes: [{ path: `${folder}/moved`, name: 'API_TOKEN', value: 'after-the-snapshot' }],
    source: 'api',
  });
  await header(page)
    .getByRole('tab', { name: /Snapshots/ })
    .click();
  await slot(page).locator(`[data-restore="${snaps[0].id}"]`).click();
  await dialog(page).locator('[data-restore-lines]').waitFor({ timeout: 8000 });
  const preview = await dialog(page).innerText();
  check(
    preview.includes(`${folder}/moved/API_TOKEN`) && preview.includes('back to its value then'),
    'Restore shows what it would change back first',
  );
  check(!preview.includes('after-the-snapshot'), 'the preview holds no value');
  await settle(page, 500);
  await shot(page, 'env-restore');
  await dialog(page).locator('[data-restore-go]').click();
  check(await toasted(page, `is as it was at “${tag} before the switch”`), 'Restore says so');
  await page.waitForTimeout(800);
  await slot(page).locator(`[data-drop-snapshot="${snaps[0].id}"]`).click();
  const dropAsk = await confirm(page);
  check(dropAsk.includes(`${tag} before the switch`), 'removing a snapshot asks first');
  await page.waitForFunction(() => !document.querySelector('[data-snapshots]'), null, { timeout: 8000 });
  check((await call('ListSecretSnapshots', { env: stage.slug })).length === 0, 'the snapshot is removed');

  // Changes: a change opens its names; Revert
  await header(page)
    .getByRole('tab', { name: /Changes/ })
    .click();
  const changes = slot(page).locator('[data-changes]');
  await changes.waitFor({ timeout: 8000 });
  check((await changes.locator('> li').count()) >= 5, `every change is listed (${await changes.locator('> li').count()})`);
  await changes.locator('> li').first().locator('button[aria-expanded]').click();
  await settle(page, 400);
  check((await changes.locator('> li').first().innerText()).includes('API_TOKEN'), 'a change opens its names under it');
  await shot(page, 'env-changes');
  const before = (await versions(stage.slug)).find((v) => v.current)?.version;
  await changes.locator('> li').first().locator('[data-revert]').click();
  await confirm(page);
  check(await toasted(page, 'Reverted'), 'Revert says so');
  const after = (await versions(stage.slug)).find((v) => v.current)?.version;
  check(after === (before ?? 0) + 1, `Revert is a new version (${before} → ${after})`);

  // Access: a grant added, changed, removed
  mark = admin.calls.length;
  await header(page).getByRole('tab', { name: 'Access' }).click();
  await slot(page).locator('[data-add-grant]').waitFor({ timeout: 8000 });
  await settle(page);
  check(
    ['ListSecretGrants', 'ListUsers', 'ListUserGroups'].every((n) => called(admin, n, mark)),
    'Access reads the grants, people and groups',
  );
  await slot(page).locator('[data-add-grant]').click();
  await dialog(page).waitFor({ timeout: 5000 });
  await choose(page, dialog(page).locator('[data-grant-who]'), `${tag}-ben`);
  await settle(page, 500);
  await shot(page, 'env-add-grant');
  await dialog(page).locator('[data-grant-add]').click();
  check(await toasted(page, 'Grant saved'), 'the grant is added');
  const grantRow = slot(page).locator(`[data-grant="User:${ben.id}"]`);
  await grantRow.waitFor({ timeout: 8000 });
  const g0 = (await call('ListSecretGrants')).find((g) => g.subject.id === ben.id);
  check(g0?.pattern === `${stage.slug}:/**` && g0.level === 'Operate', `${tag}-ben may use ${tag}-stage`);
  await choose(page, grantRow.locator('[data-grant-level]'), 'Manage');
  await settle(page, 800);
  check((await call('ListSecretGrants')).find((g) => g.subject.id === ben.id)?.level === 'Manage', 'its level changes in place');
  await shot(page, 'env-access');
  await grantRow.locator('[data-remove-grant]').click();
  await grantRow.waitFor({ state: 'detached', timeout: 8000 });
  check(!(await call('ListSecretGrants')).some((g) => g.subject.id === ben.id), 'the grant is removed');

  // who may act: someone who may only use them (the Everyone grant) sees no action that changes them
  const benView = await open(`${tag}-ben`, PASSWORD);
  await benView.call('SetUserLanguage', { language: 'en' });
  await to(benView.page, `/secrets/s/${tok.id}`);
  const bh = header(benView.page);
  check(
    (await bh.locator('[data-rotate]').count()) === 0 && (await bh.locator('[data-share-secret]').count()) === 0,
    'someone who may only use it sees neither Rotate now nor Share (a secret is shared by who may reveal it)',
  );
  check((await slot(benView.page).locator('[data-values] [data-change]').count()) === 0, 'nor Change on a value');
  check((await slot(benView.page).locator('[data-values] [data-reveal]').count()) === 0, 'nor the eye');
  await bh.getByRole('button', { name: 'More actions' }).click();
  await benView.page.getByRole('menuitem').first().waitFor({ timeout: 5000 });
  const items = await benView.page.getByRole('menuitem').allInnerTexts();
  check(items.length === 1 && items[0].startsWith('Copy'), `More holds only Copy the reference (${items.join(', ')})`);
  await benView.page.keyboard.press('Escape');
  await to(benView.page, `/secrets/s/${tok.id}?tab=settings`);
  check(
    (await benView.page.locator('[data-slot=save-bar]').count()) === 0 &&
      (await benView.page.getByRole('note').filter({ hasText: 'You can read this' }).isVisible()),
    'its Settings are read-only for them',
  );
  await shot(benView.page, 'secret-settings-read-only');
  await to(benView.page, `/secrets/e/${stage.slug}`);
  check((await tabs(benView.page)).join('|') === 'Overview|Changes|Snapshots|Settings', 'the environment has no Access tab for them');
  check(
    (await header(benView.page).locator('[data-snapshot]').count()) === 0 &&
      (await header(benView.page).getByRole('button', { name: 'More actions' }).count()) === 0,
    'nor Take a snapshot, nor More',
  );
  await shot(benView.page, 'env-overview-may-use');
  check(
    benView.errors.length === 0,
    `someone who may use: no console errors or failed requests (${benView.errors.slice(0, 5).join(' | ')})`,
  );
  await benView.ctx.close();

  // Settings: the name, the order, the protection
  await header(page).getByRole('tab', { name: 'Settings' }).click();
  const es = slot(page).locator('[data-env-settings]');
  await es.waitFor({ timeout: 8000 });
  await es.locator('input').first().fill(`${tag}-staging`);
  await page.locator('[data-slot=save-bar]').getByRole('button', { name: 'Save' }).click();
  await page.locator('[data-slot=save-bar][data-clean]').waitFor({ timeout: 8000 });
  await page.waitForFunction(
    (n) => [...document.querySelectorAll('[data-page-slot] [data-slot=page-header] h1')].pop()?.textContent?.includes(n),
    `${tag}-staging`,
    {
      timeout: 8000,
    },
  );
  check(true, 'Settings renames it, and the header follows');
  check(
    (await es.innerText()).includes('Place in the order') && (await es.locator('[data-order]').count()) === 2,
    'Earlier and Later are there',
  );
  check((await slot(page).innerText()).includes('Protection'), 'the protection is under the settings');
  await shot(page, 'env-settings');

  // Rotate data key (admins)
  await header(page).getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: 'Rotate data key…' }).click();
  await confirm(page);
  check(await toasted(page, 'A new data key'), 'Rotate data key seals its values again');

  // the protected environment's page as the admin who asked: Approve is not theirs
  await to(page, `/secrets/e/${prod.slug}`);
  check((await header(page).innerText()).includes('Protected'), 'a protected environment says so in its header');

  // ---------------------------------------------------------------- the language switched live
  // (as the second admin: a person's language is theirs, and other runs on this Core switch admin's)
  const viewer = `${tag}-ada`;
  const live = await open(viewer, PASSWORD);
  await live.call('SetUserLanguage', { language: 'en' });
  await to(live.page, `/secrets/s/${tok.id}`);
  for (const [lang, name, want, word] of [
    ['de', 'Deutsch', 'Übersicht|Verlauf|Runs|Einstellungen', 'Werte'],
    ['en', 'English', 'Overview|History|Runs|Settings', 'Values'],
  ]) {
    await live.page.getByRole('button', { name: /(Your account|Dein Konto)$/ }).click();
    await settle(live.page);
    await live.page.getByRole('radio', { name }).click();
    await live.page.waitForTimeout(1500);
    await live.page.keyboard.press('Escape');
    await settle(live.page);
    const tb = (await tabs(live.page)).join('|');
    const body = await slot(live.page).innerText();
    check(tb === want && body.includes(word), `the page follows the switch to ${name} live (${tb})`);
    await shot(live.page, `switched-to-${lang}`);
  }
  check(live.errors.length === 0, `the switch: no console errors or failed requests (${live.errors.slice(0, 5).join(' | ')})`);
  await live.ctx.close();

  // ---------------------------------------------------------------- every language, theme and width
  const pages = [
    ['secret', `/secrets/s/${tok.id}`, ['overview', 'history', 'runs', 'settings']],
    ['env', `/secrets/e/${stage.slug}`, ['overview', 'changes', 'snapshots', 'access', 'settings']],
  ];
  for (const lang of ['en', 'de'])
    for (const theme of ['light', 'dark']) {
      const v = await open(viewer, PASSWORD, { theme });
      await v.call('SetUserLanguage', { language: lang });
      for (const width of [390, 1440, 1920]) {
        await v.page.setViewportSize({ width, height: 900 });
        for (const [kind, path, its] of pages)
          for (const tab of its) {
            // every tab at 1440; the Overview and Settings at 390 and 1920 too
            if (width !== 1440 && tab !== 'overview' && tab !== 'settings') continue;
            await to(v.page, `${path}${tab === 'overview' ? '' : `?tab=${tab}`}`);
            await settle(v.page, 600);
            check(
              (await v.page.evaluate(() => document.documentElement.lang)) === lang,
              `${kind} ${tab} ${lang} ${theme} ${width}: in ${lang}`,
            );
            const wide = await v.page.evaluate(() => {
              const s = [...document.querySelectorAll('[data-page-slot]')].pop();
              return Math.max(document.documentElement.scrollWidth - window.innerWidth, s ? s.scrollWidth - s.clientWidth : 0);
            });
            check(wide <= 0, `${kind} ${tab} ${lang} ${theme} ${width}: no sideways scroll (${wide})`);
            await shot(v.page, `${kind}-${tab}-${lang}-${theme}-${width}`);
          }
      }
      check(v.errors.length === 0, `${lang} ${theme}: no console errors or failed requests (${v.errors.slice(0, 5).join(' | ')})`);
      await v.call('SetUserLanguage', { language: 'en' });
      await v.ctx.close();
    }

  // ---------------------------------------------------------------- Delete asks first and goes back to the list
  await to(page, `/secrets/s/${plain.id}`);
  check((await header(page).locator('[data-share-secret]').count()) === 1, 'a plain value may be shared too');
  await header(page).getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: 'Delete…' }).click();
  const del = await confirm(page);
  check(del.includes('Delete LOG_LEVEL'), 'Delete asks first');
  await page.waitForURL(/\/secrets(\?|$)/, { timeout: 8000 });
  check(
    !(await call('ListStoredSecrets', { path: folder })).secrets.some((s) => s.id === plain.id),
    'Delete removes it and goes back to the list',
  );
  made.secrets = made.secrets.filter((x) => x !== plain.id);

  // ---------------------------------------------------------------- deleting an environment: its slug is typed first
  await to(page, `/secrets/e/${stage.slug}`);
  await header(page).getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: 'Delete the environment…' }).click();
  await dialog(page).waitFor({ timeout: 5000 });
  const goBtn = dialog(page).locator('[data-delete-env]');
  check((await goBtn.getAttribute('aria-disabled')) === 'true', 'Delete for good waits for the slug');
  await dialog(page).locator('input').fill(stage.slug);
  await settle(page, 300);
  await shot(page, 'env-delete');
  await goBtn.click();
  await page.waitForURL(/\/secrets(\?|$)/, { timeout: 8000 });
  check(!(await call('ListSecretEnvironments')).environments.some((e) => e.slug === stage.slug), 'Delete for good removes it');
  made.envs = made.envs.filter((x) => x !== stage.slug);

  check(admin.errors.length === 0, `admin: no console errors or failed requests (${admin.errors.slice(0, 5).join(' | ')})`);
} catch (e) {
  check(false, `the run stopped: ${e.message}`);
  await shot(page, 'stopped').catch(() => {});
} finally {
  // remove what was made: what waits is withdrawn, the shares revoked, the secrets and environments deleted (a
  // protected one inside a break-glass window of its own: deleting it waits for approval otherwise)
  const quiet = (p, what) => p.catch((e) => check(false, `${what}: ${e.message}`));
  if (ada) await ada.ctx.close().catch(() => {});
  for (const r of await call('ListApprovalRequests', { status: 'pending' }).catch(() => []))
    if (r.target_name.startsWith(tag)) await quiet(call('WithdrawApprovalRequest', { id: r.id }), `withdraw ${r.id}`);
  for (const s of await call('ListSecretShares').catch(() => []))
    if (String(s.source).includes(tag)) await quiet(call('RevokeSecretShare', { id: s.id }), `revoke the share ${s.id}`);
  for (const g of await call('ListSecretGrants').catch(() => []))
    if (made.users.includes(g.subject.id)) await quiet(call('DeleteSecretGrant', { id: g.id }), `remove the grant ${g.id}`);
  // the environments first (their values go with them: a secret with a value in a protected one is not deleted)
  if (made.envs.length) {
    await quiet(
      call('StartBreakGlass', { reason: `removing the e2e environments ${tag}`, minutes: 5, password: ADMIN_PW }),
      'open a window',
    );
    for (const env of made.envs) await quiet(call('DeleteSecretEnvironment', { env, confirm: env }), `remove the environment ${env}`);
    await quiet(call('EndBreakGlass', {}), 'end the window');
  }
  for (const id of made.secrets) await quiet(call('DeleteSecret', { id }), `remove the secret ${id}`);
  for (const id of made.users) await quiet(call('DeleteUser', { user: id, force: true }), `remove the user ${id}`);
  const glass = await call('GetBreakGlass').catch(() => null);
  if (glass?.mine) await call('EndBreakGlass', {}).catch(() => {});
  await call('SetUserLanguage', { language: 'en' }).catch(() => {});
  await browser.close();
}
if (shellSaid.size) console.log(`\nsaid by the window on every page, not this one's:\n  ${[...shellSaid].join('\n  ')}`);
console.log(failures.length ? `\n${failures.length} failed` : '\nall passed');
process.exit(failures.length ? 1 : 0);
