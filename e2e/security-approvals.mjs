#!/usr/bin/env node
// Approvals (Security › Approvals: /approvals and /approvals/:id) against a running Core (e2e/README.md),
// signed in as admin / vigil-admin-pw. It makes, through the API, a person who asks (<tag>-ana), an approver group with
// the admin in it, a protected app (its deploys and config changes wait; nothing is deployed, nothing runs on the
// Docker host) and a protected secret environment, then has the person ask for a deploy, a config change and a secret
// change. Then, in the browser:
//   the list: the three requests wait for the admin (amber), the views Waiting, Decided and Asked by me in ?view=, the
//     Protected and Break glass sections; a row grows into its request's page;
//   who may act: the person who asked sees Withdraw and no Approve or Reject, why in a line, no Break glass, and no
//     call of the past windows;
//   approve: the config change, with a comment, in the admin's window, while the person's window shows the same request
//     and turns Approved by itself (no reload);
//   reject: the deploy, whose config changed under it: its Approve stays, unavailable with its reason, Reject closes it;
//   withdraw: the secret change, by the person who asked (it asks first; Keep it waiting keeps it), its names and its
//     environment's link, while the admin's list loses it by itself;
//   break-glass: started from the dialog (a reason, the password), the open window with its time left and End, a
//     protected environment deleted inside it, ended, then the past window with the action that went through, and
//     ?show=break-glass bringing the windows into view; for an admin who has a password and an authenticator app, the
//     dialog asks for both together, Start says which is still missing, Core refuses the password alone, and the two
//     together start it;
//   the language switched live; every page in English and German, light and dark, at 390, 1440 and 1920 px, with no
//     sideways scroll, no console error and no failed request.
// Everything it made is removed (an environment left behind by a stopped run inside a break-glass window of its own).
//   node e2e/security-approvals.mjs <core> [<ui>] [<out dir>] [--docs]
// <ui> is where the pages are served (Core itself once the web is built into it, the default, or a Vite dev server
// that passes the API on). Frames go to <out dir> (default e2e/.artifacts/security-approvals); --docs also writes the
// user docs' screenshots (docs/site/public/shots/approvals-, approval-request- and approvals-break-glass-{light,dark}.jpg,
// 1440 × 900).
import { fileURLToPath } from 'node:url';
import { createHmac } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const docs = process.argv.includes('--docs');
const core = (args[0] ?? 'http://127.0.0.1:8460').replace(/\/$/, '');
const ui = (args[1] ?? core).replace(/\/$/, '');
const out = args[2] ?? fileURLToPath(new URL('.artifacts/security-approvals', import.meta.url));
mkdirSync(out, { recursive: true });
const tag = `sec-approvals-${Date.now().toString(36).slice(-5)}`;
const ADMIN_PW = 'vigil-admin-pw';
const PASSWORD = 'Quiet-Harbor-7319!';

/** a code of an authenticator app with this base32 secret, for a 30-second step */
function totp(base32, step) {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0;
  let v = 0;
  const bytes = [];
  for (const c of base32.replace(/\s/g, '')) {
    v = (v << 5) | A.indexOf(c);
    bits += 5;
    if (bits >= 8) bytes.push((v >>> (bits -= 8)) & 255);
  }
  const m = Buffer.alloc(8);
  m.writeBigUInt64BE(BigInt(step));
  const h = createHmac('sha1', Buffer.from(bytes)).update(m).digest();
  const o = h[19] & 15;
  return String((((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1e6).padStart(6, '0');
}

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
/** a browser context signed in as `username`, the theme set before any page loads, with its own error list */
async function open(username = 'admin', password = ADMIN_PW, { theme = 'light', width = 1440, height = 900, scale = 1 } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: scale });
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
const { page, call } = admin;
await call('SetUserLanguage', { language: 'en' });
const shot = (p, n) => p.screenshot({ path: join(out, `${n}.png`) });
const settle = (p, ms = 700) => p.waitForTimeout(ms);
/** the page drawn now (a page that leaves stays in the DOM while it fades) */
const slot = (p) => p.locator('[data-page-slot]').last();
/** goes to `path` and waits for its header */
async function to(p, path) {
  await p.goto(`${ui}${path}`);
  await slot(p).locator('[data-slot=page-header] h1').first().waitFor({ timeout: 20000 });
  await settle(p, 900);
}
const headerText = (p) => slot(p).locator('[data-slot=page-header]').first().innerText();
const statusOf = (p) => slot(p).locator('[data-slot=page-header] [data-status]').first().getAttribute('data-status');
/** the request rows of this run in the table drawn now, by id */
const rowOf = (p, id) => slot(p).locator(`[data-requests] tbody tr[data-row-id="${id}"]`);

const made = { app: null, env: null, group: null, users: [] };
let ana;
let root;
try {
  // ---------------------------------------------------------------- the seed
  const server = (await call('ListServers')).find((s) => s.info?.local) ?? (await call('ListServers'))[0];
  const app = await call('CreateApp', {
    name: `${tag}-shop`,
    config: {
      server_id: server.id,
      compose: 'services:\n  web:\n    image: nginx:1.27\n  worker:\n    image: busybox:1.37\n    command: sleep 1d\n',
    },
  });
  made.app = app.id;
  const anaUser = await call('CreateLocalUser', { username: `${tag}-ana`, password: PASSWORD });
  made.users.push(anaUser.id);
  const group = await call('CreateUserGroup', { name: `${tag}-approvers` });
  made.group = group.id;
  const me = (await call('GetUser')).id;
  await call('AddUserToUserGroup', { user_group: group.id, user: me });
  await call('GrantOnResource', {
    user_target: { type: 'User', id: anaUser.id },
    resource_target: { type: 'App', id: app.id },
    permission: 'Manage',
  });
  // deploys and config changes wait; a destroy does not, so the app goes at the end without a request
  await call('SetApprovalPolicy', {
    target: { type: 'App', id: app.id },
    approver_groups: [group.id],
    required: 1,
    covers: ['deploy', 'config'],
  });
  const env = await call('CreateSecretEnvironment', { name: `${tag}-prod`, slug: `${tag}-prod`, protected: true });
  made.env = env.slug;
  await call('SetApprovalPolicy', { target: { type: 'SecretEnvironment', id: env.id }, required: 2 });
  await call('SetSecretGrant', { subject: { type: 'User', id: anaUser.id }, pattern: `${env.slug}:/**`, level: 'Manage' });

  ana = await open(`${tag}-ana`, PASSWORD);
  await ana.call('SetUserLanguage', { language: 'en' });
  await to(ana.page, `/apps/${app.id}/services/web`);
  await slot(ana.page).getByRole('group', { name: 'Request deploy', exact: true }).waitFor({ timeout: 10000 });
  check(true, 'the protected service offers a deploy request');
  await ana.call('DeployApp', { app: app.id, approval_comment: 'The checkout fix from this morning. Tested on staging.' });
  await ana.call('UpdateApp', {
    app: app.id,
    config: { compose: 'services:\n  web:\n    image: nginx:1.28\n  worker:\n    image: busybox:1.37\n    command: sleep 1d\n' },
  });
  await ana.call('SetSecrets', {
    env: env.slug,
    changes: [
      { path: '/shop', name: 'STRIPE_KEY', value: 'not-a-real-key-1' },
      { path: '/shop', name: 'DB_PASSWORD', value: 'not-a-real-password-1' },
    ],
    comment: 'Rotated at the provider',
  });
  const waiting = await call('ListApprovalRequests', { status: 'pending' });
  const deploy = waiting.find((r) => r.target.id === app.id && r.operation === 'DeployApp');
  const change = waiting.find((r) => r.target.id === app.id && r.operation === 'UpdateApp');
  const secret = waiting.find((r) => r.target.id === env.id && r.kind === 'secret_change');
  check(!!(deploy && change && secret), `${tag}-ana asked for a deploy, a config change and a secret change: three requests wait`);

  // ---------------------------------------------------------------- the list
  await to(page, '/approvals');
  await rowOf(page, change.id).waitFor({ timeout: 15000 });
  for (const [r, title] of [
    [deploy, `Deploy ${tag}-shop`],
    [change, `Change the config of ${tag}-shop`],
    [secret, `Change secrets in ${tag}-prod`],
  ]) {
    const text = await rowOf(page, r.id).innerText();
    check(
      text.includes(title) && text.includes('Waits for you') && text.includes(`0 of ${r.required}`),
      `the list has “${title}”, waiting for the admin, 0 of ${r.required}`,
    );
  }
  check((await rowOf(page, change.id).locator('[data-yours]').count()) === 1, 'a request the admin may decide is marked as theirs (amber)');
  check(/\d+ waits? for you, \d+ waiting in all/.test(await headerText(page)), 'the header counts what waits for you and in all');
  const protectedText = await slot(page).locator('[data-protected]').innerText();
  check(
    protectedText.includes(`${tag}-shop`) && protectedText.includes(`1 of ${tag}-approvers approves`),
    'Protected lists the app and who approves',
  );
  check(
    (await slot(page)
      .locator('[data-protected] a')
      .filter({ hasText: `${tag}-shop` })
      .getAttribute('href')) === `/apps/${app.id}?tab=settings`,
    'a protected app opens its Settings (where its protection is)',
  );
  check((await slot(page).getByRole('button', { name: 'Break glass' }).count()) === 1, 'an admin has Break glass');
  await shot(page, 'list-waiting');

  await slot(page).getByRole('radio', { name: 'Decided' }).click();
  await settle(page, 900);
  check(new URL(page.url()).searchParams.get('view') === 'decided', 'Decided is in the address (?view=decided)');
  check(!(await rowOf(page, change.id).count()), 'Decided does not list what waits');
  await slot(page).getByRole('radio', { name: 'Asked by me' }).click();
  await settle(page, 900);
  check(new URL(page.url()).searchParams.get('view') === 'mine', 'Asked by me is in the address (?view=mine)');
  check(!(await rowOf(page, change.id).count()), 'the admin asked for none of them');
  await slot(page).getByRole('radio', { name: 'Waiting' }).click();
  await rowOf(page, change.id).waitFor({ timeout: 10000 });
  check(page.url().endsWith('/approvals'), 'Waiting has no ?view=');

  // a row grows into its request's page
  await rowOf(page, change.id).locator('a').first().click();
  await page.waitForURL(`**/approvals/${change.id}`, { timeout: 10000 });
  await slot(page).getByText('As it will be').first().waitFor({ timeout: 15000 });
  await settle(page, 900);
  check(true, 'a row opens its request: the config before and after');
  const head = await headerText(page);
  check(
    head.includes(`Change the config of ${tag}-shop`) && head.includes('Waits for you') && head.includes('0 of 1 approval'),
    'its header: what is asked, waits for you, 0 of 1 approval',
  );
  check(
    (await slot(page).locator('[data-approve]').count()) === 1 &&
      (await slot(page).locator('[data-reject]').count()) === 1 &&
      (await slot(page).locator('[data-withdraw]').count()) === 1,
    'an approver who is an admin sees Approve, Reject and Withdraw',
  );
  const side = await slot(page).locator('dl').first().innerText();
  check(
    side.includes(`${tag}-approvers`) && side.includes(`${tag}-ana`) && side.includes('manually'),
    'the request’s facts: who approves, who asked, how',
  );

  // ---------------------------------------------------------------- who may act: the person who asked
  const anaCalls = [];
  ana.page.on('request', (r) => /\/api\/v1\/ListBreakGlass/.test(r.url()) && anaCalls.push(r.url()));
  await to(ana.page, '/approvals');
  await rowOf(ana.page, change.id).waitFor({ timeout: 15000 });
  const theirs = await rowOf(ana.page, change.id).innerText();
  check(
    theirs.includes('Waiting') && !theirs.includes('Waits for you'),
    'to the person who asked, their request is Waiting, not theirs to decide',
  );
  check(
    (await slot(ana.page).getByRole('button', { name: 'Break glass' }).count()) === 0,
    'someone who is not an admin has no Break glass',
  );
  await slot(ana.page).getByRole('radio', { name: 'Asked by me' }).click();
  await rowOf(ana.page, secret.id).waitFor({ timeout: 10000 });
  check(
    (await rowOf(ana.page, deploy.id).count()) === 1 && (await rowOf(ana.page, change.id).count()) === 1,
    'Asked by me lists their three requests',
  );
  await shot(ana.page, 'asker-mine');
  await to(ana.page, `/approvals/${change.id}`);
  await slot(ana.page).getByText('As it will be').first().waitFor({ timeout: 15000 });
  check(
    (await slot(ana.page).locator('[data-approve]').count()) === 0 && (await slot(ana.page).locator('[data-reject]').count()) === 0,
    'the person who asked sees no Approve and no Reject',
  );
  check((await slot(ana.page).locator('[data-withdraw]').count()) === 1, 'they may Withdraw it');
  check(
    await slot(ana.page).getByText(`You asked for this yourself. It is decided by ${tag}-approvers.`).isVisible(),
    'a line says why: they asked for it themselves, and who decides',
  );
  await shot(ana.page, 'asker-request');
  check(anaCalls.length === 0, 'the person who asked reads no break-glass history');

  // ---------------------------------------------------------------- approve, seen live in the other window
  await slot(page).locator('[data-approve]').click();
  let dialog = page.getByRole('dialog', { name: 'Approve this request?' });
  await dialog.waitFor({ timeout: 5000 });
  check(
    (await dialog.innerText()).includes(`With enough approvals the change is applied at once, on behalf of ${tag}-ana`),
    'the approve dialog says what happens',
  );
  await dialog.locator('[data-decision-comment]').fill('Looks right: nginx 1.28');
  await settle(page, 500);
  await shot(page, 'approve-dialog');
  await dialog.locator('[data-decide]').click();
  await page.getByText('Approved: the change is applied').first().waitFor({ timeout: 10000 });
  check(true, 'Approve: “Approved: the change is applied”');
  await page
    .waitForFunction(
      () =>
        [...document.querySelectorAll('[data-page-slot] [data-slot=page-header] [data-status]')].some(
          (e) => e.getAttribute('data-status') === 'approved',
        ),
      null,
      { timeout: 10000 },
    )
    .catch(() => {});
  check((await statusOf(page)) === 'approved', 'the request is Approved');
  const decisions = await slot(page).locator('[data-decisions]').innerText();
  check(decisions.includes('admin') && decisions.includes('Looks right: nginx 1.28'), 'its decision is listed, with the comment');
  check(await slot(page).getByText('It had its approvals.').isVisible(), 'a line says why it closed');
  check(
    (await slot(page).locator('[data-approve], [data-reject], [data-withdraw]').count()) === 0,
    'a closed request has no decision to make',
  );
  await shot(page, 'request-approved');
  await ana.page.waitForFunction(
    () =>
      [...document.querySelectorAll('[data-page-slot] [data-slot=page-header] [data-status]')].some(
        (e) => e.getAttribute('data-status') === 'approved',
      ),
    null,
    { timeout: 15000 },
  );
  check(true, 'the person’s window shows it Approved by itself, without a reload');
  await settle(ana.page, 600);
  check((await slot(ana.page).locator('[data-withdraw]').count()) === 0, '… and Withdraw is gone from it');
  const stored = await call('GetApp', { app: app.id }).catch(() => null);
  check(JSON.stringify(stored ?? {}).includes('nginx:1.28'), 'the change is made: the app’s config says nginx:1.28');

  // ---------------------------------------------------------------- reject a request whose config changed under it
  await to(page, `/approvals/${deploy.id}`);
  await slot(page).getByText('The config changed since this was asked for').first().waitFor({ timeout: 15000 });
  check(true, 'the deploy says its config changed since it was asked for');
  const approve = slot(page).locator('[data-approve]');
  check(
    (await approve.count()) === 1 && (await approve.getAttribute('aria-disabled')) === 'true',
    'its Approve stays, unavailable (aria-disabled)',
  );
  const why = await approve.getAttribute('aria-describedby');
  const reason = why ? await page.locator(`[id="${why.split(' ').pop()}"]`).textContent() : '';
  check(reason === 'What it asks about changed since: it can no longer be approved.', `… with its reason (${reason})`);
  await approve.click({ force: true });
  await settle(page, 500);
  check(!(await page.getByRole('dialog', { name: 'Approve this request?' }).count()), '… and pressing it opens nothing');
  await shot(page, 'request-changed');
  await slot(page).locator('[data-reject]').click();
  dialog = page.getByRole('dialog', { name: 'Reject this request?' });
  await dialog.waitFor({ timeout: 5000 });
  check((await dialog.innerText()).includes('It closes, and nothing happens.'), 'the reject dialog says what happens');
  await dialog.locator('[data-decision-comment]').fill('Ask again with the new config');
  await dialog.locator('[data-decide]').click();
  await page.getByText('Request rejected').first().waitFor({ timeout: 10000 });
  await settle(page, 600);
  check((await statusOf(page)) === 'rejected', 'Reject: “Request rejected”, and the request is Rejected');
  check(await slot(page).getByText('An approver turned it down.').isVisible(), 'a line says an approver turned it down');

  // An intermediate approval records the vote and leaves the protected change waiting.
  await to(page, `/approvals/${secret.id}`);
  await slot(page).locator('[data-approve]').click();
  dialog = page.getByRole('dialog', { name: 'Approve this request?' });
  await dialog.getByText('/shop/STRIPE_KEY', { exact: true }).waitFor({ timeout: 5000 });
  const review = await dialog.innerText();
  check(
    review.includes(`2 changes in ${env.name}`) && review.includes('/shop/DB_PASSWORD') && !review.includes('not-a-real'),
    'approval reviews the environment and both affected keys without their values',
  );
  check(
    review.includes('0 of 2 approvals') &&
      review.includes('1 more approval is needed') &&
      (await dialog.locator('[data-decide]').innerText()) === 'Approve',
    'an intermediate vote says how many more approvals the change needs',
  );
  await dialog.locator('[data-decide]').click();
  await page.getByText('Approved: 1 of 2').first().waitFor({ timeout: 10000 });
  const partiallyApproved = await call('GetApprovalRequest', { id: secret.id });
  check(partiallyApproved.status === 'pending' && partiallyApproved.approvals === 1, 'one vote leaves the request pending');

  // ---------------------------------------------------------------- withdraw, seen live in the admin's list
  await to(page, '/approvals');
  await rowOf(page, secret.id).waitFor({ timeout: 15000 });
  await to(ana.page, `/approvals/${secret.id}`);
  await slot(ana.page).getByText('STRIPE_KEY').first().waitFor({ timeout: 15000 });
  const lines = await slot(ana.page).locator('table').first().innerText();
  check(
    lines.includes('/shop/STRIPE_KEY') && lines.includes('/shop/DB_PASSWORD') && lines.includes('New'),
    'the secret change lists its names (never a value)',
  );
  check(!lines.includes('not-a-real'), '… and no value');
  check(
    (await slot(ana.page)
      .locator('dl a')
      .filter({ hasText: `${tag}-prod` })
      .first()
      .getAttribute('href')) === `/secrets/e/${env.slug}`,
    'its environment links to the environment’s page',
  );
  await slot(ana.page).locator('[data-withdraw]').click();
  let asked = ana.page.locator('[role=alertdialog]');
  await asked.waitFor({ timeout: 5000 });
  check((await asked.innerText()).includes('Withdraw this request?'), 'Withdraw asks first');
  await ana.page.waitForFunction(() => {
    const b = document.querySelector('[role=alertdialog] [data-slot=alert-dialog-action]');
    return !!b && !b.hasAttribute('data-arming') && getComputedStyle(b).opacity === '1';
  });
  await shot(ana.page, 'withdraw-asks');
  await asked.getByRole('button', { name: 'Keep it waiting' }).click();
  await asked.waitFor({ state: 'hidden', timeout: 5000 });
  await settle(ana.page, 600);
  check((await statusOf(ana.page)) === 'pending', 'Keep it waiting keeps it');
  await slot(ana.page).locator('[data-withdraw]').click();
  asked = ana.page.locator('[role=alertdialog]');
  await asked.waitFor({ timeout: 5000 });
  await ana.page.waitForFunction(() => {
    const b = document.querySelector('[role=alertdialog] [data-slot=alert-dialog-action]');
    return !!b && !b.hasAttribute('data-arming') && getComputedStyle(b).opacity === '1';
  });
  await asked.locator('[data-slot=alert-dialog-action]').click();
  await ana.page.waitForFunction(
    () =>
      [...document.querySelectorAll('[data-page-slot] [data-slot=page-header] [data-status]')].some(
        (e) => e.getAttribute('data-status') === 'withdrawn',
      ),
    null,
    { timeout: 10000 },
  );
  await settle(ana.page, 600);
  check(await slot(ana.page).getByText('Whoever asked took it back.').isVisible(), 'Withdraw: the request is Withdrawn, and says so');
  await rowOf(page, secret.id).waitFor({ state: 'detached', timeout: 15000 });
  check(true, 'the admin’s list loses it by itself, without a reload');

  // ---------------------------------------------------------------- the decided ones
  await slot(page).getByRole('radio', { name: 'Decided' }).click();
  await rowOf(page, change.id).waitFor({ timeout: 10000 });
  const decided = await Promise.all([change, deploy, secret].map((r) => rowOf(page, r.id).innerText()));
  check(
    decided[0].includes('Approved') && decided[1].includes('Rejected') && decided[2].includes('Withdrawn'),
    'Decided lists them: Approved, Rejected, Withdrawn',
  );
  await shot(page, 'list-decided');
  check(ana.errors.length === 0, `the person who asked: no console errors or failed requests (${ana.errors.slice(0, 5).join(' | ')})`);
  await ana.ctx.close();
  ana = undefined;

  // ---------------------------------------------------------------- break-glass
  await to(page, '/approvals');
  await slot(page).getByRole('button', { name: 'Break glass' }).click();
  dialog = page.getByRole('dialog', { name: 'Break glass' });
  await dialog.waitFor({ timeout: 5000 });
  const start = dialog.locator('[data-break-glass]');
  /** the reason Start gives while it waits (its aria-describedby), said on hover and focus */
  const reasonOf = () =>
    start.evaluate((el) =>
      (el.getAttribute('aria-describedby') ?? '')
        .split(' ')
        .map((id) => document.getElementById(id)?.textContent ?? '')
        .join(' ')
        .trim(),
    );
  check(
    (await start.isDisabled()) && /reason of at least \d+ characters/.test(await reasonOf()),
    `Start break-glass waits for a reason, and says so (${await reasonOf()})`,
  );
  await dialog.getByLabel('Reason').fill('Checkout is down and the release managers are not reachable');
  await settle(page, 300);
  check(
    (await start.isDisabled()) && (await reasonOf()) === 'Enter your password',
    `… then for the password, and says so (${await reasonOf()})`,
  );
  await dialog.locator('input[type=password]').fill(ADMIN_PW);
  await settle(page, 500);
  check(!(await start.isDisabled()) && (await reasonOf()) === '', '… and is ready with them');
  await shot(page, 'break-glass-dialog');
  await start.click();
  await dialog.waitFor({ state: 'hidden', timeout: 10000 });
  const open_ = slot(page).locator('[data-glass-open] li').filter({ hasText: 'admin' });
  await open_.first().waitFor({ timeout: 10000 });
  const openText = await open_.first().innerText();
  check(
    openText.includes('Checkout is down') && /\d+\s(min|s)\b.*\sleft/.test(openText),
    `the open window: who, why, its time left (${openText.replace(/\s+/g, ' ')})`,
  );
  check(
    (await slot(page).getByRole('button', { name: 'Break glass' }).count()) === 0,
    'while it is open, Break glass is not offered again',
  );
  await shot(page, 'break-glass-open');
  // inside the window, a protected environment goes without a request: one action through
  await call('DeleteSecretEnvironment', { env: env.slug, confirm: env.slug });
  made.env = null;
  check(true, 'inside the window, the protected environment is deleted without a request');
  await open_.first().locator('[data-end-break-glass]').click();
  await open_.first().waitFor({ state: 'detached', timeout: 10000 });
  const past = slot(page).locator('[data-glass-past] li').filter({ hasText: 'Checkout is down' }).first();
  await past.waitFor({ timeout: 10000 });
  const pastText = await past.innerText();
  check(/1 action went through/.test(pastText), `End: the window is past, with what went through (${pastText.replace(/\s+/g, ' ')})`);
  check((await slot(page).getByRole('button', { name: 'Break glass' }).count()) === 1, 'Break glass is offered again');
  await shot(page, 'break-glass-past');
  await page.goto(`${ui}/approvals?show=break-glass`);
  await slot(page).locator('#break-glass').waitFor({ timeout: 15000 });
  await settle(page, 1200);
  const shown = await slot(page)
    .locator('#break-glass')
    .evaluate((el) => {
      const r = el.getBoundingClientRect();
      return r.top >= 0 && r.top < innerHeight;
    });
  check(shown, '?show=break-glass brings the windows into view');

  // ---------------------------------------------------------------- break-glass, for an admin with a second step
  // an admin with a password and an authenticator app is asked for both together: one of the two starts nothing
  const rootUser = await call('CreateLocalUser', { username: `${tag}-root`, password: PASSWORD });
  made.users.push(rootUser.id);
  await call('UpdateUserAdmin', { user: rootUser.id, admin: true });
  root = await open(`${tag}-root`, PASSWORD);
  const enrolled = await (await root.ctx.request.post(`${ui}/auth/totp/enroll`, { data: { password: PASSWORD } })).json();
  // (a code of the step before now is within the window, and leaves this step's code for the dialog)
  const turnedOn = await root.ctx.request.post(`${ui}/auth/totp/confirm`, {
    data: { code: totp(enrolled.secret, Math.floor(Date.now() / 30000) - 1) },
  });
  check(turnedOn.ok(), 'a second admin has a password and an authenticator app');
  const rootAsks = JSON.stringify((await root.call('GetBreakGlass')).asks);
  check(
    rootAsks === '{"password":true,"code":true,"key":false,"recent":false}',
    `Core says break-glass asks that account for both (${rootAsks})`,
  );
  await to(root.page, '/approvals');
  await slot(root.page).getByRole('button', { name: 'Break glass' }).click();
  const both = root.page.getByRole('dialog', { name: 'Break glass' });
  await both.waitFor({ timeout: 5000 });
  const go2 = both.locator('[data-break-glass]');
  const waits = () =>
    go2.evaluate((el) =>
      (el.getAttribute('aria-describedby') ?? '')
        .split(' ')
        .map((id) => document.getElementById(id)?.textContent ?? '')
        .join(' ')
        .trim(),
    );
  check(
    (await both.locator('[data-strong-proof=password]').count()) === 1 &&
      (await both.locator('[data-strong-proof=code]').count()) === 1 &&
      /your password and your second step together/.test(await both.locator('[data-strong-proof=both]').innerText()),
    'its dialog shows the password and the code together, and says both are asked',
  );
  check(/recovery code is not accepted here/.test(await both.innerText()), 'and that a recovery code is not accepted here');
  await both.getByLabel('Reason').fill('The queue is stuck and nobody who approves is awake');
  await settle(root.page, 300);
  check((await go2.isDisabled()) && (await waits()) === 'Enter your password', `Start waits for the password (${await waits()})`);
  await both.locator('[data-strong-proof=password]').fill(PASSWORD);
  await settle(root.page, 300);
  check(
    (await go2.isDisabled()) && (await waits()) === 'Enter a code from your authenticator app',
    `… and with the password typed, still for the code: the password alone starts nothing (${await waits()})`,
  );
  const alone = await root.ctx.request.post(`${ui}/api/v1/StartBreakGlass`, {
    data: { reason: 'The queue is stuck and nobody who approves is awake', minutes: 5, password: PASSWORD },
  });
  const aloneSaid = (await alone.json().catch(() => null))?.code;
  check(
    alone.status() === 403 && aloneSaid === 'err.authExtra.strongNeedsACodeToo',
    `Core refuses the password alone too, and says what is missing (${alone.status()} ${aloneSaid})`,
  );
  await both.locator('[data-strong-proof=code]').fill(totp(enrolled.secret, Math.floor(Date.now() / 30000)));
  await settle(root.page, 500);
  check(!(await go2.isDisabled()) && (await waits()) === '', '… and is ready with both');
  await shot(root.page, 'break-glass-both');
  await go2.click();
  await both.waitFor({ state: 'hidden', timeout: 10000 });
  check(!!(await root.call('GetBreakGlass')).mine, 'the password and a code together start it');
  await root.call('EndBreakGlass', {});
  // (the refusal Core gave the password alone is the one answer of 400 or more this page's run may hold)
  const rootErrors = root.errors.filter((e) => !/403 .*StartBreakGlass/.test(e));
  check(rootErrors.length === 0, `that admin: no console errors or failed requests (${rootErrors.slice(0, 5).join(' | ')})`);
  await root.ctx.close();
  root = undefined;

  // ---------------------------------------------------------------- the language switched live
  for (const [lang, name, view] of [
    ['de', 'Deutsch', 'Entschieden'],
    ['en', 'English', 'Decided'],
  ]) {
    await page.getByRole('button', { name: /(Your account|Dein Konto)$/ }).click();
    await settle(page);
    await page.getByRole('radio', { name }).click();
    await page.waitForTimeout(1500);
    await page.keyboard.press('Escape');
    await settle(page);
    check(await slot(page).getByRole('radio', { name: view }).isVisible(), `the page follows the switch to ${name} live (${view})`);
    await shot(page, `switched-to-${lang}`);
  }
  check(admin.errors.length === 0, `admin: no console errors or failed requests (${admin.errors.slice(0, 5).join(' | ')})`);

  // ---------------------------------------------------------------- every language, theme and width
  // a request that waits, for the frames
  const asker = await open(`${tag}-ana`, PASSWORD);
  await asker.call('UpdateApp', {
    app: app.id,
    config: { compose: 'services:\n  web:\n    image: nginx:1.29\n  worker:\n    image: busybox:1.37\n    command: sleep 1d\n' },
  });
  await asker.ctx.close();
  const again = (await call('ListApprovalRequests', { status: 'pending' })).find((r) => r.target.id === app.id);
  for (const lang of ['en', 'de'])
    for (const theme of ['light', 'dark']) {
      const v = await open('admin', ADMIN_PW, { theme });
      await v.call('SetUserLanguage', { language: lang });
      for (const width of [320, 390, 1440, 1920]) {
        await v.page.setViewportSize({ width, height: width <= 390 ? 844 : width === 1920 ? 1080 : 900 });
        for (const [name, path] of [
          ['list', '/approvals'],
          ['request', `/approvals/${again.id}`],
          ['decided', `/approvals/${change.id}`],
        ]) {
          await to(v.page, path);
          if (name !== 'list') await slot(v.page).locator('[data-decisions], [data-slot=card]').first().waitFor({ timeout: 15000 });
          await settle(v.page, 1200);
          check((await v.page.evaluate(() => document.documentElement.lang)) === lang, `${name} ${lang} ${theme} ${width}: in ${lang}`);
          const wide = await v.page.evaluate(() => {
            const s = document.querySelector('[data-page-slot]');
            return Math.max(document.documentElement.scrollWidth - window.innerWidth, s ? s.scrollWidth - s.clientWidth : 0);
          });
          check(wide <= 0, `${name} ${lang} ${theme} ${width}: no sideways scroll (${wide})`);
          if (width === 320 && name === 'list') {
            const row = rowOf(v.page, again.id);
            await row.waitFor();
            check(
              await row.evaluate((tr) => {
                const link = tr.querySelector('a');
                const status = tr.querySelector('[data-col=state]');
                return (
                  link.scrollHeight <= link.clientHeight + 1 &&
                  link.scrollWidth <= link.clientWidth + 1 &&
                  status.getBoundingClientRect().top >= link.getBoundingClientRect().bottom
                );
              }),
              `${lang} ${theme} the full request title fits above its status`,
            );
          }
          await shot(v.page, `${name}-${lang}-${theme}-${width}`);
        }
      }
      check(v.errors.length === 0, `${lang} ${theme}: no console errors or failed requests (${v.errors.slice(0, 5).join(' | ')})`);
      await v.call('SetUserLanguage', { language: 'en' });
      await v.ctx.close();
    }

  // ---------------------------------------------------------------- the user docs' screenshots (1440 × 900)
  if (docs)
    for (const theme of ['light', 'dark']) {
      const v = await open('admin', ADMIN_PW, { theme });
      const docShot = (n) =>
        v.page.screenshot({
          path: fileURLToPath(new URL(`../docs/site/public/shots/${n}-${theme}.jpg`, import.meta.url)),
          type: 'jpeg',
          quality: 85,
        });
      await to(v.page, '/approvals');
      await settle(v.page, 800);
      await docShot('approvals');
      await to(v.page, `/approvals/${again.id}`);
      await slot(v.page).getByText('As it will be').first().waitFor({ timeout: 15000 });
      await settle(v.page, 1200);
      await docShot('approval-request');
      await to(v.page, '/approvals');
      await slot(v.page).getByRole('button', { name: 'Break glass' }).click();
      const d = v.page.getByRole('dialog', { name: 'Break glass' });
      await d.waitFor({ timeout: 5000 });
      await d.getByLabel('Reason').fill('Checkout is down and the release managers are not reachable');
      await d.locator('input[type=password]').fill(ADMIN_PW);
      await settle(v.page, 900);
      await docShot('approvals-break-glass');
      await v.page.keyboard.press('Escape');
      await v.ctx.close();
      check(true, `the docs' screenshots, ${theme}`);
    }
} catch (e) {
  check(false, `the run stopped: ${e.message}`);
  await shot(page, 'stopped').catch(() => {});
} finally {
  // remove what was made: what waits is withdrawn, the app goes (its policy with it), an environment left behind goes
  // inside a break-glass window of its own (deleting a protected one waits for approval otherwise)
  const quiet = (p, what) => p.catch((e) => check(false, `${what}: ${e.message}`));
  if (ana) await ana.ctx.close().catch(() => {});
  if (root) await root.ctx.close().catch(() => {});
  for (const r of await call('ListApprovalRequests', { status: 'pending' }).catch(() => []))
    if (r.target_name.startsWith(tag)) await quiet(call('WithdrawApprovalRequest', { id: r.id }), `withdraw ${r.id}`);
  if (made.app) await quiet(call('DeleteApp', { app: made.app }), 'remove the app');
  if (made.env) {
    await quiet(
      call('StartBreakGlass', { reason: `removing the e2e environment ${made.env}`, minutes: 5, password: ADMIN_PW }),
      'open a window',
    );
    await quiet(call('DeleteSecretEnvironment', { env: made.env, confirm: made.env }), 'remove the environment');
    await quiet(call('EndBreakGlass', {}), 'end the window');
  }
  for (const id of made.users) await quiet(call('DeleteUser', { user: id, force: true }), `remove the user ${id}`);
  if (made.group) await quiet(call('DeleteUserGroup', { user_group: made.group }), 'remove the group');
  const glass = await call('GetBreakGlass').catch(() => null);
  if (glass?.mine) await call('EndBreakGlass', {}).catch(() => {});
  await call('SetUserLanguage', { language: 'en' }).catch(() => {});
  await browser.close();
}
if (shellSaid.size) console.log(`\nsaid by the window on every page, not this one's:\n  ${[...shellSaid].join('\n  ')}`);
console.log(failures.length ? `\n${failures.length} failed` : '\nall passed');
process.exit(failures.length ? 1 : 0);
