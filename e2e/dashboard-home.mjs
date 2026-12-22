#!/usr/bin/env node
// The Dashboard (/) against a running Core (e2e/README.md), signed in as admin / vigil-admin-pw.
//
//   node e2e/dashboard-home.mjs <core> [--fresh <empty core>] [--out <dir>]   seed, drive it and take its frames
//   node e2e/dashboard-home.mjs <core> --seed     only make what the dashboard shows, every name `dash-*` (idempotent)
//   node e2e/dashboard-home.mjs <core> --down     remove what the seed made
//
// The seed makes, on the dind the Core uses (VIGIL_TEST_DOCKER_HOST) and with no network of its own (every app runs on
// `network_mode: none` or the default bridge): apps dash-web and dash-api (running, tagged dash-team), dash-stopped
// (stopped), dash-sick (unhealthy), dash-broken (its deploy fails: an open alert), an image app dash-img from a
// registry of its own on the dind (dash-registry, port 15481: a newer image under its tag is ready to apply), a server
// nothing answers for (dash-gone), blueprints with changes waiting with an alert (dash-sync) and without (dash-sync2),
// a workflow that deploys dash-api (dash-flow), a secret DASH_TOKEN in Base and in the environment dash-staging, a
// second person dash-bob who signs in once and fails once, may view dash-broken and apply dash-sync2, and asks to
// deploy the protected dash-guarded (the admin decides: dash-approvers).
//
// The run seeds first (what it used up last time comes back), then checks, at 1440 x 900 in English: every call the
// Dashboard reads its data with; the health line; the figures and their exception links; Dismiss and Apply blueprint on an alert row;
// Update from Ready to apply; a run arriving live in What changed and its state turning done; a fold opening; "Show N
// new" while the pointer is in the card; the tag filter; the secrets and security cards' rows and links; rows opening
// their pages; the language switched live; what dash-bob may and may not do. Then frames in English and German, light
// and dark, at 390, 1440 and 1920 (`home-<lang>-<theme>-<width>.png`), with no console error and no failed request;
// with --fresh, the checklist of a fresh install (`home-fresh-…`). Every German frame is read for English a person would
// see (e2e/leak-words.mjs). Frames go to --out (/tmp/vigil-shots/dash).
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { dind } from '../packages/core/test/dind.ts';
import { germanLeaks } from './leak-words.mjs';

const args = process.argv.slice(2);
const core = args[0] ?? 'http://127.0.0.1:8481';
const opt = (k) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
const fresh = opt('--fresh');
const out = opt('--out') ?? '/tmp/vigil-shots/dash';
const REG = 15481;
const IMG = `localhost:${REG}/dash-img:1`;
const P = 'dash-';

// ------------------------------------------------------------------ talking to Core and the dind
async function session(base, username = 'admin', password = 'vigil-admin-pw') {
  const r = await fetch(`${base}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: base },
    body: JSON.stringify({ username, password }),
  });
  if (!r.ok) throw new Error(`sign in as ${username}: ${r.status} ${await r.text()}`);
  const cookie = r.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
  return async (name, params = {}) => {
    const x = await fetch(`${base}/api/v1/${name}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie, origin: base },
      body: JSON.stringify(params),
    });
    const text = await x.text();
    if (!x.ok) throw new Error(`${name}: ${x.status} ${text.slice(0, 300)}`);
    return text ? JSON.parse(text) : null;
  };
}
const docker = (...a) => {
  try {
    return dind(...a).trim();
  } catch (e) {
    return `ERR ${e.stderr || e.message}`;
  }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const quiet = (p) => p.catch((e) => console.log(`  (${String(e.message).slice(0, 200)})`));

const call = await session(core);
const wait = async (u) => {
  for (let i = 0; i < 400; i++) {
    const x = await call('GetRun', { id: u.id });
    if (x.status === 'Complete') return x;
    await sleep(400);
  }
  throw new Error(`${u.operation} never ended`);
};
const all = async () => (await call('ListAllResources')) ?? {};
const find = async (type, name) => ((await all())[type] ?? []).find((r) => r.name === name);
const made = async (type, name, create, params) => (await find(type, name)) ?? (await call(create, { name, ...params }));
/** a newer image under dash-img's tag: a commit of busybox that differs from the last, pushed */
const newerImage = () => {
  const src = docker('ps', '-a', '--filter', `name=^${P}img-src$`, '--format', '{{.Names}}');
  if (!src) docker('create', '--name', `${P}img-src`, 'busybox:1.37', 'true');
  docker('commit', '--change', `ENV DASH=${Date.now()}`, `${P}img-src`, IMG);
  return docker('push', IMG);
};

const sleeper = 'services:\n  app:\n    image: busybox:1.37\n    command: ["sleep", "3600"]\n    network_mode: none\n';
const declares = (name) =>
  `kind: App\nname: ${name}\nconfig:\n  server: local\n  compose: |\n${sleeper
    .trimEnd()
    .split('\n')
    .map((l) => `    ${l}`)
    .join('\n')}\n`;

if (args.includes('--down')) {
  const res = await all();
  // dash-guarded is protected: removing it waits for someone else's approval, so the admin opens a break-glass window
  // for the removal (Core's own way past a policy, in the audit log), and ends it after
  const ours = (res.App ?? []).filter((a) => a.name.startsWith(P));
  const policies = ((await quiet(call('ListApprovalPolicies'))) ?? []).filter((x) => ours.some((a) => a.id === x.target?.id));
  if (policies.length)
    await quiet(call('StartBreakGlass', { reason: 'Remove the dashboard check’s seeded apps', minutes: 5, password: 'vigil-admin-pw' }));
  for (const a of ours) {
    await quiet(call('DestroyApp', { app: a.id }).then((u) => u?.id && wait(u)));
    await quiet(call('DeleteApp', { app: a.id }));
  }
  if (policies.length) await quiet(call('EndBreakGlass', {}));
  for (const [type, del] of [
    ['Server', 'DeleteServer'],
    ['Blueprint', 'DeleteBlueprint'],
    ['Workflow', 'DeleteWorkflow'],
  ])
    for (const r of res[type] ?? []) if (r.name.startsWith(P)) await quiet(call(del, { [type.toLowerCase()]: r.id }));
  for (const tg of (await quiet(call('ListTags'))) ?? []) if (tg.name.startsWith(P)) await quiet(call('DeleteTag', { tag: tg.id }));
  for (const u of (await quiet(call('ListUsers'))) ?? []) if (u.username.startsWith(P)) await quiet(call('DeleteUser', { user: u.id }));
  for (const g of (await quiet(call('ListUserGroups'))) ?? [])
    if (g.name.startsWith(P)) await quiet(call('DeleteUserGroup', { user_group: g.id }));
  const { secrets = [] } = (await quiet(call('ListStoredSecrets', { recursive: true }))) ?? {};
  for (const s of secrets) if (s.name.startsWith('DASH_')) await quiet(call('DeleteSecret', { id: s.id }));
  const { environments = [] } = (await quiet(call('ListSecretEnvironments'))) ?? {};
  for (const e of environments) if (e.name.startsWith(P)) await quiet(call('DeleteSecretEnvironment', { env: e.slug, confirm: e.slug }));
  for (const c of [`${P}registry`, `${P}img-src`]) docker('rm', '-f', '-v', c);
  docker('rmi', '-f', IMG);
  console.log('dash: removed');
  process.exit(0);
}

async function seed() {
  // a tag of the person's own, on two apps (the tag filter is offered once something is tagged)
  const tag =
    ((await call('ListTags')) ?? []).find((x) => x.name === `${P}team`) ?? (await call('CreateTag', { name: `${P}team`, color: 'Teal' }));
  for (const name of ['web', 'api']) {
    const app = await made('App', `${P}${name}`, 'CreateApp', { config: { server_id: 'local', compose: sleeper, verify_s: 0 } });
    await call('UpdateResourceDetails', { target: { type: 'App', id: app.id }, tags: [tag.id] });
    if (app.state !== 'Running') await quiet(call('DeployApp', { app: app.id }).then(wait));
  }
  const stopped = await made('App', `${P}stopped`, 'CreateApp', { config: { server_id: 'local', compose: sleeper, verify_s: 0 } });
  if (stopped.state !== 'Stopped') {
    await quiet(call('DeployApp', { app: stopped.id }).then(wait));
    await quiet(call('StopApp', { app: stopped.id }).then(wait));
  }
  // its compose file is not YAML: its deploy fails (a failed run, an open AppDeployFailed)
  const broken = await made('App', `${P}broken`, 'CreateApp', {
    config: { server_id: 'local', compose: 'services:\n  app:\n    image: busybox:1.37\n  - this is not yaml\n' },
  });
  await quiet(call('DeployApp', { app: broken.id }).then(wait));
  // its health check never passes: unhealthy (the apps' figure links it to the list's unhealthy ones)
  const sick = await made('App', `${P}sick`, 'CreateApp', {
    config: {
      server_id: 'local',
      verify_s: 0,
      compose: `${sleeper}    healthcheck:\n      test: ["CMD", "false"]\n      interval: 2s\n      timeout: 1s\n      retries: 1\n`,
    },
  });
  if (sick.state !== 'Unhealthy') await quiet(call('DeployApp', { app: sick.id }).then(wait));
  // an image app from a registry of its own on the dind: a newer image under its tag is ready to apply
  if (!docker('ps', '--filter', `name=^${P}registry$`, '--format', '{{.Names}}'))
    console.log(docker('run', '-d', '--name', `${P}registry`, '-p', `${REG}:5000`, 'registry:2'));
  for (let i = 0; i < 30 && newerImage().startsWith('ERR'); i++) await sleep(1000);
  const img = await made('App', `${P}img`, 'CreateApp', {
    config: {
      server_id: 'local',
      source: 'image',
      service: { image: IMG, networks: 'bridge', command: 'sleep 3600', restart: 'no', stop_timeout_s: 1 },
      check_updates: true,
    },
  });
  if (img.state !== 'Running') await quiet(call('DeployApp', { app: img.id }).then(wait));
  newerImage();
  await quiet(call('CheckAppForUpdate', { app: img.id }));
  // a server nothing answers for: ServerUnreachable stays open
  await made('Server', `${P}gone`, 'CreateServer', { config: { address: 'http://127.0.0.1:9449', enabled: true } });
  // blueprints with changes waiting: one says so in an alert, one only waits (ready to apply)
  for (const [name, alert] of [
    ['sync', true],
    ['sync2', false],
  ]) {
    const bp = await made('Blueprint', `${P}${name}`, 'CreateBlueprint', {
      config: { file_contents: declares(`${P}declared-${name}`), alert_while_pending: alert, script_steps: true },
    });
    // applied by an earlier run: its app goes, so its changes wait again
    const declared = await find('App', `${P}declared-${name}`);
    if (declared) {
      await quiet(call('DestroyApp', { app: declared.id }).then(wait));
      await quiet(call('DeleteApp', { app: declared.id }));
    }
    await quiet(call('RefreshBlueprintPlan', { blueprint: bp.id }));
  }
  // a workflow whose run deploys dash-api: one change, told by the workflow, with what it started
  const flow = await made('Workflow', `${P}flow`, 'CreateWorkflow', {
    config: { steps: [{ kind: 'call', name: 'Deploy', call: 'DeployApp', params: { app: `${P}api` } }] },
  });
  await quiet(call('RunWorkflow', { workflow: flow.id }).then(wait));
  // a secret set in Base and in dash-staging: two changes of one name, one line that opens to both
  const envs = (await call('ListSecretEnvironments')).environments;
  const staging = envs.find((e) => e.name === `${P}staging`) ?? (await call('CreateSecretEnvironment', { name: `${P}staging` }));
  const have = ((await call('ListStoredSecrets', { recursive: true })).secrets ?? []).some((s) => s.name === 'DASH_TOKEN');
  if (!have)
    for (const env of ['base', staging.slug])
      await call('SetSecrets', { env, changes: [{ path: '/', name: 'DASH_TOKEN', value: `night-${env}` }], source: 'ui' });
  // a second person: signs in once, and fails once (the security card)
  if (!((await call('ListUsers')) ?? []).some((u) => u.username === `${P}bob`))
    await call('CreateLocalUser', { username: `${P}bob`, password: 'Night-watch-42' });
  const bob = ((await call('ListUsers')) ?? []).find((u) => u.username === `${P}bob`);
  const bobs = await session(core, `${P}bob`, 'Night-watch-42');
  await quiet(session(core, `${P}bob`, 'not-the-password'));
  // what dash-bob may do: see dash-broken (its alert, without Dismiss), apply dash-sync2, deploy dash-guarded
  const grant = (type, id, permission) =>
    call('GrantOnResource', { user_target: { type: 'User', id: bob.id }, resource_target: { type, id }, permission });
  await grant('App', broken.id, 'View');
  await grant('Blueprint', (await find('Blueprint', `${P}sync2`)).id, 'Operate');
  // a protected app (on the server nothing answers for, so nothing ever runs): dash-bob asks to deploy it, the admin decides
  const approvers =
    ((await call('ListUserGroups')) ?? []).find((g) => g.name === `${P}approvers`) ??
    (await call('CreateUserGroup', { name: `${P}approvers` }));
  await quiet(
    call('AddUserToUserGroup', { user_group: approvers.id, user: (await call('ListUsers')).find((u) => u.username === 'admin').id }),
  );
  const guarded = await made('App', `${P}guarded`, 'CreateApp', {
    config: { server_id: (await find('Server', `${P}gone`)).id, compose: sleeper },
  });
  await grant('App', guarded.id, 'Operate');
  await quiet(call('SetApprovalPolicy', { target: { type: 'App', id: guarded.id }, approver_groups: [approvers.id], required: 1 }));
  const asked = ((await call('ListApprovalRequests', { status: 'pending' })) ?? []).some((r) => r.target?.id === guarded.id);
  if (!asked) await quiet(bobs('DeployApp', { app: guarded.id }));
  const open = await call('ListAlerts', { query: { resolved: false } });
  console.log(`dash: seeded; ${open.length} open alerts (${[...new Set(open.map((a) => a.type))].join(', ')})`);
  console.log(`dash: networks on the dind: ${docker('network', 'ls', '-q').split('\n').length}`);
}
await seed();
if (args.includes('--seed')) process.exit(0);

// ------------------------------------------------------------------ the run
mkdirSync(out, { recursive: true });
const failures = [];
const check = (ok, what) => {
  console.log(ok ? '  ok  ' : '  FAIL', what);
  if (!ok) failures.push(what);
};
const until = async (f, ms = 30_000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await f().catch(() => undefined);
    if (v) return v;
    if (Date.now() > end) return undefined;
    await sleep(300);
  }
};
const browser = await chromium.launch();

async function open(
  base,
  { lang = 'en', theme = 'light', width = 1440, height = 900, username = 'admin', password = 'vigil-admin-pw' } = {},
) {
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
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on(
    'requestfailed',
    (r) => !/\/ws$/.test(r.url()) && !r.failure()?.errorText.includes('ERR_ABORTED') && errors.push(`failed ${r.url()}`),
  );
  page.on('response', (r) => r.status() >= 400 && errors.push(`${r.status()} ${r.url()}`));
  // the calls the page makes, by name
  const calls = new Set();
  page.on('request', (r) => {
    const m = /\/api\/v1\/(\w+)/.exec(r.url());
    if (m) calls.add(m[1]);
  });
  const res = await ctx.request.post(`${base}/auth/login`, { data: { username, password } });
  check(res.ok(), `signed in as ${username}`);
  await ctx.request.post(`${base}/api/v1/SetUserLanguage`, { data: { language: lang } });
  await page.goto(`${base}/`);
  return { ctx, page, errors, calls };
}
// The dashboard reads needed for the populated admin view, including its shared lists.
const DASHBOARD_CALLS = [
  'ListSecretChanges',
  'ListGitAccounts',
  'ListUsers',
  'GetActivityTimeline',
  'ListSecretEnvironments',
  'ListResourcesWithChangedSecrets',
  'ListSecretUses',
  'GetAuditSummary',
  'GetServerStatsHistory',
  'GetGithubApp',
  'ListActivity',
  'ListStoredSecrets',
];
const ready = (page, sel = '[data-stat=apps]') => page.waitForSelector(sel, { timeout: 20_000 });
const shot = (page, name) => page.screenshot({ path: join(out, `${name}.png`) });
const articles = (page) =>
  page.locator('[data-dash=changes] [role=article]').evaluateAll((as) => as.map((a) => a.getAttribute('aria-label') ?? ''));
const row = (page, card, text) => page.locator(`[data-dash=${card}] li`).filter({ hasText: text });
const account = (page) =>
  page.locator('aside, [data-slot=page-shell]').locator('[data-slot=popover-trigger]').filter({ hasText: 'admin' }).first();

const res = await all();
const id = (type, name) => res[type]?.find((r) => r.name === name)?.id;
/** the names people gave things here: never a leak */
const NAMES = [
  ...Object.values(res).flatMap((xs) => (xs ?? []).map((r) => r.name)),
  'admin',
  `${P}bob`,
  `${P}staging`,
  `${P}team`,
  `${P}approvers`,
  'DASH_TOKEN',
  'Base',
  'local',
];
/** a German page holds no English a person reads (e2e/leak-words.mjs) */
async function noEnglish(page, where) {
  const found = await germanLeaks(page, { names: NAMES });
  check(
    !found.length,
    `${where}: no English on the German page${found.length ? `:\n        ${found.map((f) => `${f.line}  [${f.words.join(', ')}]`).join('\n        ')}` : ''}`,
  );
}

// ---- the admin's dashboard, in English
{
  const { ctx, page, errors, calls } = await open(core);
  await ready(page);
  await page.waitForTimeout(2500);
  const missing = DASHBOARD_CALLS.filter((c) => !calls.has(c));
  check(
    !missing.length,
    `the dashboard reads each data source (${missing.length ? `missing ${missing.join(', ')}` : [...calls].sort().join(', ')})`,
  );
  const line = await page.locator('[data-page-part="0"]').innerText();
  check(
    /\d+ apps, \d+ running/.test(line) && /\d+ servers?, 1 unreachable/.test(line) && /open alerts?/.test(line),
    `the health line (${line.split('\n')[1]})`,
  );
  check(/waits? for your decision/.test(line), 'the health line counts the requests that wait for the admin');
  // the figures: one compact row, each exception a link to the list filtered to it
  const box = await page.locator('[data-stat=apps]').boundingBox();
  check(!!box && box.height <= 100, `the figures are compact (${Math.round(box?.height ?? 0)} px)`);
  for (const [fig, href] of [
    ['apps', '/apps?state=unhealthy'],
    ['servers', '/servers?state=away'],
    ['runs', '/activity?show=failed'],
  ])
    check((await page.locator(`[data-stat=${fig}] a[href="${href}"]`).count()) === 1, `the ${fig} figure links its exception to ${href}`);
  await page.locator('[data-stat=apps] a[href="/apps?state=unhealthy"]').first().click();
  await page.waitForURL(/\/apps\?state=unhealthy$/);
  check(true, 'an exception word opens the list filtered to it');
  await page.goBack();
  await ready(page);
  // what wants the admin, above the fold: the open alerts and the request beside them
  await page.waitForTimeout(800);
  const alertsTop = (await page.locator('[data-dash=alerts]').boundingBox())?.y ?? 9999;
  const decide = await page.getByText(`Deploy ${P}guarded`).first().boundingBox();
  check(
    alertsTop < 900 && !!decide && decide.y < 900,
    `open alerts (y ${Math.round(alertsTop)}) and the request (y ${Math.round(decide?.y ?? 0)}) above the fold`,
  );
  // Dismiss on an alert row, never on a request's own alert (it closes with the request)
  check(
    (await row(page, 'alerts', `${P}guarded`)
      .getByRole('button', { name: /Dismiss/ })
      .count()) === 0,
    'a request’s alert has no Dismiss',
  );
  check((await row(page, 'alerts', `${P}broken`).count()) === 1, 'the failed deploy is an open alert');
  await row(page, 'alerts', `${P}broken`)
    .getByRole('button', { name: /Dismiss/ })
    .click();
  check(!!(await until(async () => (await row(page, 'alerts', `${P}broken`).count()) === 0)), 'Dismiss ends the alert, and its row leaves');
  // Apply blueprint in place on its alert row
  const apply = row(page, 'alerts', `Blueprint ${P}sync `).getByRole('button', { name: 'Apply blueprint' });
  check((await apply.count()) === 1, 'the blueprint’s alert carries Apply blueprint');
  await apply.click();
  check(
    !!(await until(async () => (await row(page, 'alerts', `Blueprint ${P}sync `).count()) === 0, 90_000)),
    'Apply blueprint runs from the row, and the alert closes',
  );
  // Update in place on Ready to apply
  check((await row(page, 'apply', `${P}img`).count()) === 1, 'a newer image is ready to apply');
  await row(page, 'apply', `${P}img`).getByRole('button', { name: 'Update' }).click();
  check(
    !!(await until(async () => (await row(page, 'apply', `${P}img`).count()) === 0, 90_000)),
    'Update deploys it from the row, and the row leaves',
  );
  // What changed: a run arrives live while the pointer is away, and its state turns done
  await page.mouse.move(5, 5);
  const u = await call('DeployApp', { app: id('App', `${P}web`) });
  const arrived = await until(
    async () => (await articles(page)).find((a) => a.startsWith(`Deploy ${P}web.`) && !/Done in/.test(a)),
    15_000,
  );
  check(!!arrived, `a run arrives live in What changed (${arrived})`);
  await wait(u);
  const done = await until(async () => (await articles(page)).find((a) => a.startsWith(`Deploy ${P}web.`) && /Done in/.test(a)), 15_000);
  check(!!done, `its state turns done (${done})`);
  // a fold opens: the same secret changed in two environments is one line
  const staging = (await call('ListSecretEnvironments')).environments.find((e) => e.name === `${P}staging`);
  for (const env of [staging.slug, 'base'])
    await call('SetSecrets', { env, changes: [{ path: '/', name: 'DASH_TOKEN', value: `night-${Date.now()}` }], source: 'ui' });
  const fold = page.locator('[data-dash=changes] [role=article]').filter({ hasText: 'DASH_TOKEN' }).first();
  const folded = await until(async () => (await fold.getAttribute('aria-label'))?.startsWith('Changed DASH_TOKEN.'), 15_000);
  check(!!folded, `the secret's two changes are one line (${await fold.getAttribute('aria-label')})`);
  await fold.getByRole('button', { name: /Show the 2 changes/ }).click();
  await page.waitForTimeout(400);
  const parts = await fold.locator('li').allInnerTexts();
  check(
    parts.some((x) => x.includes(`${P}staging`)) && parts.some((x) => x.includes('Base')),
    `the folded line opens to both environments (${parts.join(' | ').replace(/\n/g, ' ')})`,
  );
  // each part of the opened line opens its own environment
  const partLinks = await fold.locator('li a').evaluateAll((as) => as.map((a) => a.getAttribute('href')));
  check(
    partLinks.length === 2 && partLinks.includes(`/secrets/e/${encodeURIComponent(staging.slug)}`) && partLinks.includes('/secrets/e/base'),
    `each part of the folded line is a link to its own environment (${partLinks.join(', ')})`,
  );
  await shot(page, 'home-en-light-1440-fold');
  // the place "Show N new" takes while nothing waits is no band between the filters and the first line
  const gap = await page.locator('[data-dash=changes]').evaluate((el) => {
    const head = el.querySelector('[data-slot=recent-activity] > div')?.getBoundingClientRect();
    const first = el.querySelector('[role=article]')?.getBoundingClientRect();
    return head && first ? Math.round(first.top - head.bottom) : -1;
  });
  check(gap >= 0 && gap <= 16, `no empty band above What changed's first line (${gap} px)`);
  // new changes wait behind "Show N new" while the pointer is in the card
  await page.locator('[data-dash=changes]').hover();
  const before = (await articles(page)).length;
  const firstTop = () =>
    page
      .locator('[data-dash=changes] [role=article]')
      .first()
      .evaluate((el) => el.getBoundingClientRect().top);
  const topBefore = await firstTop();
  const u2 = await call('DeployApp', { app: id('App', `${P}api`) });
  const waiting = page.locator('[data-dash=changes]').getByRole('button', { name: /Show \d+ new/ });
  check(
    !!(await until(async () => (await waiting.count()) === 1, 15_000)),
    'a new change waits behind Show N new while the pointer is in the card',
  );
  check((await articles(page)).length === before, 'nothing moves under the pointer');
  check(Math.abs((await firstTop()) - topBefore) < 1, 'the waiting count floats over the list: the first line keeps its place');
  await shot(page, 'home-en-light-1440-held');
  await waiting.click();
  check(
    !!(await until(async () => (await articles(page)).some((a) => a.startsWith(`Deploy ${P}api.`)), 10_000)),
    'Show N new brings it in',
  );
  await wait(u2);
  // the tag filter narrows every section to what carries the tag
  await page
    .locator('[data-page-part="0"] [role=group]')
    .getByRole('button', { name: `${P}team` })
    .click();
  await page.waitForURL(/tags=/);
  await page.waitForTimeout(600);
  const appsNow = await page.locator('[data-stat=apps] [data-slot=stat-value] .sr-only').innerText();
  const appRows = await page.locator('[data-dash=apps] tbody tr').count();
  check(appsNow === '2' && appRows === 2, `the tag filter narrows the figures and the apps (${appsNow} apps, ${appRows} rows)`);
  await shot(page, 'home-en-light-1440-tagged');
  await page.locator('[data-page-part="0"] [role=group]').getByRole('button', { name: 'Clear' }).click();
  await page.waitForURL((url) => !url.search.includes('tags='));
  // the secrets and security cards: what wants a look, each row leading where it is
  check(
    (await page
      .locator('[data-dash=secrets] a[href="/secrets"]')
      .filter({ hasText: /secrets? no app uses/ })
      .count()) === 1,
    'Secrets says the secret no app uses, leading to Secrets',
  );
  const sec = page.locator('[data-dash=security]');
  check(
    (await sec
      .locator('a[href="/audit?group=auth&range=day"]')
      .filter({ hasText: /sign-ins? by \d+ (person|people)/ })
      .count()) === 1,
    'Security counts the sign-ins and opens the audit log on them',
  );
  check(
    (await sec
      .locator('a[href="/audit?group=auth&outcome=failure&range=day"]')
      .filter({ hasText: /failed sign-in/ })
      .count()) === 1,
    'Security counts the failed sign-in and opens the audit log on it',
  );
  // rows open their pages, growing into the header
  const appId = id('App', `${P}web`);
  await page.locator(`[data-dash=apps] tr[data-morph-key="${appId}"] td`).nth(1).click();
  await page.waitForURL(new RegExp(`/apps/${appId}$`));
  await page.waitForTimeout(800);
  check((await page.locator(`[data-morph-target][data-morph-key="${appId}"]`).count()) === 1, 'an app’s row opens its page');
  await page.goBack();
  await ready(page);
  const serverId = id('Server', `${P}gone`);
  const srv = page.locator(`[data-dash=servers] tr[data-morph-key="${serverId}"]`);
  const why = (await srv.locator('td').nth(1).getAttribute('title')) ?? '';
  check(why.length > 0, `a server that does not answer says why on hover (${why})`);
  await srv.locator('td').nth(1).click();
  await page.waitForURL(new RegExp(`/servers/${serverId}$`));
  check(true, 'a server’s row opens its page');
  await page.goBack();
  await ready(page);
  // the language switched live: the page's words follow it
  await account(page).click();
  await page.getByRole('radio', { name: 'Deutsch' }).click();
  await page.keyboard.press('Escape');
  await page.waitForTimeout(1200);
  const de = await page.locator('[data-page-kind]').first().innerText();
  check(
    /Runs, letzte 24 Stunden/.test(de) &&
      /Offene Alerts/.test(de) &&
      /Änderungen/.test(de) &&
      !/Open alerts|What changed|Ready to apply/.test(de),
    'the language switches live to German',
  );
  await shot(page, 'home-en-switched-to-de');
  await account(page).click();
  await page.getByRole('radio', { name: 'English' }).click();
  await page.keyboard.press('Escape');
  await page.waitForTimeout(800);
  check(errors.length === 0, `no console errors and no failed requests (${errors.slice(0, 4).join(' | ')})`);
  await ctx.close();
}

// ---- someone who may only look at most of it: no Dismiss, no Security card, no Deploy an app; what they may run stays
{
  const { ctx, page, errors } = await open(core, { username: `${P}bob`, password: 'Night-watch-42' });
  await ready(page);
  await page.waitForTimeout(2500);
  check((await page.locator('[data-dash=security]').count()) === 0, 'dash-bob: no Security card (no audit log)');
  check((await page.getByRole('button', { name: 'Deploy an app' }).count()) === 0, 'dash-bob: no Deploy an app');
  check(
    (await page
      .locator('[data-dash=alerts]')
      .getByRole('button', { name: /Dismiss/ })
      .count()) === 0,
    'dash-bob: no Dismiss on what they may only view',
  );
  check(
    (await row(page, 'apply', `${P}sync2`).getByRole('button', { name: 'Apply blueprint' }).count()) === 1,
    'dash-bob: Apply blueprint where they may operate',
  );
  await shot(page, 'home-en-light-1440-viewer');
  check(errors.length === 0, `dash-bob: no console errors (${errors.slice(0, 4).join(' | ')})`);
  await ctx.close();
}

// ---- the frames: English and German, light and dark, a phone, a laptop and a large display
for (const lang of ['en', 'de'])
  for (const theme of ['light', 'dark'])
    for (const [width, height] of [
      [390, 844],
      [1440, 900],
      [1920, 1080],
    ]) {
      const { ctx, page, errors } = await open(core, { lang, theme, width, height });
      await ready(page);
      await page.waitForTimeout(2000);
      if (width === 390) {
        const alerts = await page.locator('[data-dash=alerts]').boundingBox();
        check(
          !!alerts && alerts.y < height,
          `${lang} ${theme} 390: the open alerts start on the first screen (y ${Math.round(alerts?.y ?? 0)})`,
        );
      }
      await shot(page, `home-${lang}-${theme}-${width}`);
      check(errors.length === 0, `${lang} ${theme} ${width}: no console errors and no failed requests (${errors.slice(0, 3).join(' | ')})`);
      if (lang === 'de') await noEnglish(page, `de ${theme} ${width}`);
      await ctx.close();
    }

// ---- a fresh install: the checklist, read from what is true, and no figures
if (fresh) {
  for (const [lang, theme] of [
    ['en', 'light'],
    ['de', 'dark'],
  ]) {
    const { ctx, page, errors } = await open(fresh, { lang, theme });
    await ready(page, '[data-dash=setup]');
    await page.waitForTimeout(1500);
    check((await page.locator('[data-stat]').count()) === 0, `fresh ${lang}: no figures`);
    const steps = await page.locator('[data-dash=setup] li').allInnerTexts();
    check(steps.length === 2, `fresh ${lang}: the two steps (${steps.map((s) => s.split('\n')[0]).join(', ')})`);
    if (lang === 'en') {
      await page
        .locator('[data-dash=setup-line]')
        .getByRole('link', { name: /Send alerts somewhere/ })
        .click();
      await page.waitForURL(/\/alerts\/channels\/new$/);
      check(true, 'fresh: a suggestion leads to where it is done (/alerts/channels/new)');
      await page.goBack();
      await ready(page, '[data-dash=setup]');
    }
    for (const [width, height] of [
      [390, 844],
      [1440, 900],
    ]) {
      await page.setViewportSize({ width, height });
      await page.waitForTimeout(600);
      await shot(page, `home-fresh-${lang}-${theme}-${width}`);
      if (lang === 'de') await noEnglish(page, `fresh de ${width}`);
    }
    check(errors.length === 0, `fresh ${lang}: no console errors (${errors.slice(0, 3).join(' | ')})`);
    await ctx.close();
  }
}

await browser.close();
console.log(failures.length ? `\n${failures.length} failed` : '\nevery check passed');
process.exit(failures.length ? 1 : 0);
