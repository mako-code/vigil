#!/usr/bin/env node
// Settings › Core and Settings › Diagnostics, driven in a real browser against a Core, with a stand-in release
// channel (packages/core/test/fake-registry.ts, started here: the version after this checkout's is out), a second agent
// of its own (sets-core-edge, the Go agent started here, outbound, so it is behind the channel) and a server nothing
// answers (sets-core-gone).
// Checks, in order:
//   1 Core: its version, the versions' rows, identity and addresses, the agents with the one behind
//   2 Check now: the run ends, the newest Core and agent are read, the header says it is out, Upgrade agents
//     offers the one behind; it asks first (cancelled), then runs (and fails: an agent outside a container is upgraded
//     by hand, said in a toast)
//   3 a release channel whose registry gives no token (the answer rewritten in the browser): one sentence, its words
//     under Details
//   4 Upgrade Core when Core runs in a container (the answer rewritten in the browser: this Core runs from a checkout),
//     its dialog with the compose file's line, cancelled; never run
//   5 the default language set to Deutsch and back; pre-releases on and off; unsigned images asked first (kept
//     refused), then allowed (the header says so) and refused again
//   6 upkeep: each asked first; Rotate Core's key and Clear the git cache cancelled, Rotate server keys and Clear the git
//     cache run, each with its last run under it
//   7 Diagnostics: the figures, the checks worst first with their fixes, each engine's facts, what failed last; Check
//     again reads afresh (fresh: true); what no vault key opens and a proxy Core does not trust, named; the edge agent stopped: its check fails without a reload
//   8 someone who is not an admin: no Check now, no upgrade settings, no upkeep, the language as a value; Diagnostics
//     without Core's reach to git and registries
//   9 the language switched live on both pages; Rotate Core's key run last (the fingerprint changes)
// Every page is shot as an admin and as someone who is not, in English and German, light and dark, at 390, 1440 and
// 1920 (the page's whole height): <out>/<page>-<who>-<lang>-<theme>-<width>.png; no console error and no failed request
// outside the steps that fail on purpose. Every call these pages are for is made.
//
//   node e2e/settings-core.mjs [<core>] [<out dir>]
//
// Core runs with the stand-in channel (it listens on SETTINGS_CORE_REGISTRY_PORT, default 8496), for example:
//   VIGIL_UPDATE_REGISTRY=127.0.0.1:8496 VIGIL_UPDATE_CORE_IMAGE=127.0.0.1:8496/mako-code/vigil-core \
//   VIGIL_UPDATE_AGENT_IMAGE=127.0.0.1:8496/mako-code/vigil-agent VIGIL_PORT=8494 node packages/core/src/main.ts
// Everything it makes is named sets-core-* (SETTINGS_CORE_PREFIX) and removed at the end.
import { DIND } from '../packages/core/test/dind.ts';
import { fileURLToPath } from 'node:url';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright-core';
import { fakeRegistry } from '../packages/core/test/fake-registry.ts';

const base = (process.argv[2] ?? 'http://localhost:8494').replace(/\/+$/, '');
const out = process.argv[3] ?? '/tmp/vigil-shots/sets';
const PREFIX = process.env.SETTINGS_CORE_PREFIX ?? 'sets-core';
const REG_PORT = Number(process.env.SETTINGS_CORE_REGISTRY_PORT ?? 8496);
const ROOT = fileURLToPath(new URL('..', import.meta.url));
for (const d of ['core', 'diagnostics']) mkdirSync(join(out, d), { recursive: true });

const failures = [];
const check = (ok, what) => {
  console.log(ok ? '  ok  ' : '  FAIL', what);
  if (!ok) failures.push(what);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 20000, every = 300) {
  const t0 = Date.now();
  for (;;) {
    const x = await fn().catch(() => null);
    if (x) return x;
    if (Date.now() - t0 > ms) return null;
    await sleep(every);
  }
}

// ---------------------------------------------------------------- the API, as someone
async function signIn(username, password) {
  const r = await fetch(`${base}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  if (!r.ok) throw new Error(`sign-in as ${username}: ${r.status}`);
  const cookie = (r.headers.get('set-cookie') ?? '').split(';')[0];
  return async (name, params = {}) => {
    const res = await fetch(`${base}/api/v1/${name}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify(params),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`${name} ${res.status} ${text}`);
    return text ? JSON.parse(text) : null;
  };
}
const api = await signIn('admin', 'vigil-admin-pw');
const runEnds = (id, ms = 60000) =>
  until(async () => {
    const r = await api('GetRun', { id });
    return r.status === 'Complete' ? r : null;
  }, ms);

// ---------------------------------------------------------------- the stand-in channel, the edge agent, the gone server
// what is out: the version after the one this checkout runs, so there is always something to upgrade to
const NEXT = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version.replace(
  /^(\d+\.\d+\.)(\d+).*$/,
  (_, line, patch) => `${line}${Number(patch) + 1}`,
);
const tags = ['1.0.0-rc.4', '1.0.0', NEXT];
const registry = await fakeRegistry({ port: REG_PORT, repos: { 'mako-code/vigil-core': tags, 'mako-code/vigil-agent': tags } });
const ours = (n) => n.startsWith(`${PREFIX}-`);
async function cleanServers() {
  for (const s of await api('ListServers')) if (ours(s.name)) await api('DeleteServer', { server: s.id }).catch(() => {});
}
async function cleanUsers() {
  const users = await api('ListUsers');
  for (const u of users.users ?? users)
    if (ours(u.username))
      await api('DeleteUser', { user: u.id, force: true }).catch((e) => console.log(`  (left ${u.username}: ${e.message})`));
}
async function cleanKeys() {
  for (const k of await api('ListOnboardingKeys')) if (ours(k.name)) await api('DeleteOnboardingKey', { id: k.id }).catch(() => {});
}
await api('SetUserLanguage', { language: 'en' });
await api('SetDefaultLanguage', { language: 'en' });
await api('UpdateUpgradeSettings', { prereleases: false, allow_unsigned: false });
await cleanServers();
await cleanUsers();
await cleanKeys();

const edgeDir = `/tmp/${PREFIX}-edge`;
rmSync(edgeDir, { recursive: true, force: true });
const coreInfo = await api('GetCoreInfo');
const onboarding = await api('CreateOnboardingKey', { name: `${PREFIX}-key`, tags: [] });
let edge = spawn(join(ROOT, 'agent/bin/vigil-agent'), [], {
  env: {
    PATH: process.env.PATH ?? '',
    HOME: process.env.HOME ?? '',
    DOCKER_HOST: DIND,
    VIGIL_ROOT_DIR: edgeDir,
    VIGIL_PORT: '0',
    VIGIL_PING_SECONDS: '2',
    VIGIL_CORE_ADDRESS: `ws://${new URL(base).host}`,
    VIGIL_ONBOARDING_KEY: onboarding.key,
    VIGIL_CONNECT_AS: `${PREFIX}-edge`,
    VIGIL_CORE_PUBLIC_KEYS: coreInfo.public_key,
  },
  stdio: 'ignore',
});
// a run stopped half way leaves no agent behind
process.on('exit', () => edge?.kill());
const edgeServer = await until(async () => (await api('ListServers')).find((s) => s.name === `${PREFIX}-edge` && s.state === 'Ok'), 30000);
check(!!edgeServer, `the edge agent connected (${PREFIX}-edge)`);
await api('CreateServer', { name: `${PREFIX}-gone`, config: { address: 'http://127.0.0.1:9459' } });
const viewer = `${PREFIX}-viewer`;
const viewerPassword = 'Night-watch-42-long';
const made = await api('CreateLocalUser', { username: viewer, password: viewerPassword });
await api('GrantOnType', {
  user_target: { type: 'User', id: made.id },
  resource_type: 'Server',
  permission: { level: 'View', specific: [] },
});
const viewerApi = await signIn(viewer, viewerPassword);
await viewerApi('SetUserLanguage', { language: 'en' });

// ---------------------------------------------------------------- the browser
const browser = await chromium.launch();
const errors = [];
/** what fails on purpose right now: its errors are expected */
let expected = null;
/** the calls the browser made (with whether a GetDiagnostics was fresh) */
const called = new Set();
let freshReads = 0;
const watch = (page, who) => {
  page.on('request', (r) => {
    const m = /\/api\/v1\/(\w+)/.exec(new URL(r.url()).pathname);
    if (!m) return;
    called.add(m[1]);
    if (m[1] === 'GetDiagnostics' && /"fresh":true/.test(r.postData() ?? '')) freshReads++;
  });
  const note = (e) => {
    if (expected && expected.test(e)) return;
    errors.push(`${who}: ${e}`);
  };
  page.on('console', (m) => m.type() === 'error' && note(m.text()));
  page.on('pageerror', (e) => note(String(e)));
  page.on('requestfailed', (r) => !/\/ws$/.test(r.url()) && note(`failed ${r.url()} ${r.failure()?.errorText}`));
  page.on('response', (r) => r.status() >= 500 && note(`${r.status()} ${r.url()}`));
};
async function open({ theme = 'light', width = 1440, user = 'admin', password = 'vigil-admin-pw', who = `${user} ${theme}` } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme });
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
  check(ok, `${who}: signed in`);
  return { ctx, page };
}
const PAGE = '[data-page-slot]';
const go = async (page, path, wait = 1500) => {
  await page.goto(`${base}${path}`);
  await page.waitForSelector(`${PAGE} h1`, { timeout: 20000 });
  await page.waitForTimeout(wait);
};
const { page } = await open({ who: 'driver' });
const inPage = () => page.locator(PAGE);
const button = (name, scope = inPage()) => scope.getByRole('button', { name, exact: true });
const has = (text, scope = inPage()) =>
  scope
    .getByText(text, { exact: true })
    .count()
    .then((n) => n > 0);
const toastSays = (text) =>
  until(async () => (await page.locator('[data-slot=toast]').allInnerTexts()).join('\n').includes(text), 20000, 150);
/** the ask-first dialog's answer, once it is armed */
async function answer(name) {
  const ask = page.getByRole('alertdialog');
  await ask.waitFor({ timeout: 5000 });
  await page.waitForFunction(() => {
    const b = document.querySelector('[role=alertdialog] [data-slot=alert-dialog-action]');
    return !!b && !b.hasAttribute('data-arming') && getComputedStyle(b).opacity === '1';
  });
  const b = ask.getByRole('button', { name, exact: true });
  const found = (await b.count()) === 1;
  if (found) await b.click();
  await ask.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
  return found;
}
/** a frame as tall as the page's scroll box */
async function shoot(p, path, width) {
  await p.setViewportSize({ width, height: 900 });
  await p.waitForTimeout(300);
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
  await p.waitForTimeout(500);
  await p.screenshot({ path });
}
/** both pages as someone, in both languages and themes, at every width */
async function shootAll(who, user, password, say) {
  const shooters = { light: await open({ theme: 'light', user, password }), dark: await open({ theme: 'dark', user, password }) };
  for (const lang of ['en', 'de']) {
    await say('SetUserLanguage', { language: lang });
    for (const [theme, { page: p }] of Object.entries(shooters))
      for (const [dir, path] of [
        ['core', '/settings/core'],
        ['diagnostics', '/settings/diagnostics'],
      ])
        for (const width of [390, 1440, 1920]) {
          await p.setViewportSize({ width, height: 900 });
          await go(p, path, 1800);
          await shoot(p, join(out, dir, `${dir}-${who}-${lang}-${theme}-${width}.png`), width);
        }
  }
  await say('SetUserLanguage', { language: 'en' });
  for (const { ctx } of Object.values(shooters)) await ctx.close();
  console.log(`  shot ${who}`);
}
/** the text of a form row's value, by its label */
const rowValue = (label) =>
  inPage()
    .locator('[data-slot=form-row]')
    .filter({ has: page.locator('label', { hasText: new RegExp(`^${label}$`) }) })
    .first()
    .innerText()
    .then((s) => s.replace(label, '').trim());

// ---------------------------------------------------------------- 1 Core
console.log('1 Core');
await go(page, '/settings/core');
check((await inPage().locator('h1').first().innerText()).trim().startsWith('Core'), 'the page is Core');
check(await has(`Version ${coreInfo.version}`), `the header says the version (${coreInfo.version})`);
check((await rowValue('This Core')).includes(coreInfo.version), 'Versions: this Core');
check(await has('ghcr.io/mako-code/vigil-core').then((x) => !x), 'Versions: the release channel is the stand-in');
check(await has(coreInfo.fingerprint), 'Identity: the key fingerprint');
check(await has(coreInfo.public_url), 'Identity: the public address');
check(await has('Upgrade Core manually'), 'Core from a checkout: the way to upgrade by hand');
check(
  (await inPage()
    .getByRole('link', { name: `${PREFIX}-edge` })
    .count()) === 1,
  'Agents: the edge agent',
);
check(
  (await inPage()
    .getByRole('link', { name: `${PREFIX}-gone` })
    .count()) === 1,
  'Agents: the server nothing answers',
);
check(await has('Release notes'), 'Versions: release notes, breaking changes, how to upgrade');

// ---------------------------------------------------------------- 2 Check now
console.log('2 Check now');
await button('Check now').click();
check(!!(await until(async () => (await rowValue('Newest Core')) === NEXT, 30000)), `Check now: the newest Core is read (${NEXT})`);
check((await rowValue('Newest agent')) === NEXT, `Check now: the newest agent is read (${NEXT})`);
check(!!(await until(() => has(`${NEXT} out`), 10000)), `the header says ${NEXT} is out`);
check(!!(await until(() => has('1 of 2 behind'), 10000)), 'Agents: 1 of 2 behind (the facts line)');
check(
  !!(await until(async () => (await inPage().getByText('Check for upgrades').count()) >= 1, 10000)),
  'Upgrades and checks: the check is listed',
);
await button('Upgrade agents').click();
const dialog = page.getByRole('dialog');
await dialog.waitFor({ timeout: 5000 });
check((await dialog.innerText()).includes(`Upgrade 1 agent to ${NEXT}`), 'Upgrade agents asks first, step by step');
await page.waitForTimeout(400);
await page.screenshot({ path: join(out, 'core', 'flow-upgrade-agents-en-light-1440.png') });
await button('Cancel', dialog).click();
await dialog.waitFor({ state: 'hidden' });
expected = /Upgrade agents/;
await button('Upgrade agents').click();
await dialog.waitFor({ timeout: 5000 });
await button(`Upgrade to ${NEXT}`, dialog).click();
check(!!(await toastSays('Upgrade agents failed')), 'Upgrade agents runs: an agent outside a container is said to fail in a toast');
expected = null;

// ---------------------------------------------------------------- 3 the channel gives no token
console.log('3 the channel gives no token');
// Core keeps what a registry said for a while: the answer is rewritten in the browser, as Core gives it then
const noToken = async (route) => {
  const res = await route.fetch();
  const body = await res.json();
  body.channel.error = '127.0.0.1:8496/mako-code/vigil-core: 127.0.0.1:8496 gave no token for mako-code/vigil-core (403)';
  body.channel.error_code = 'private';
  await route.fulfill({ response: res, json: body });
};
await page.route('**/api/v1/GetUpgradeStatus', noToken);
await go(page, '/settings/core');
check(
  (await inPage()
    .getByText(/^The update check fails: the release channel's registry gave Vigil no token\. Checked .+\.$/)
    .count()) === 1,
  'the update check fails: said in one sentence',
);
await inPage().getByRole('button', { name: 'Details' }).first().click();
await page.waitForTimeout(500);
check(
  /release channel could not be read/i.test(await inPage().innerText()) && /gave no token for mako-code/.test(await inPage().innerText()),
  '…its own words under Details',
);
await page.screenshot({ path: join(out, 'core', 'flow-channel-fails-en-light-1440.png'), fullPage: true });
await page.unroute('**/api/v1/GetUpgradeStatus');
await go(page, '/settings/core');
check(!(await has('Details')), 'the channel answers: no notice');

// ---------------------------------------------------------------- 4 Upgrade Core, when Core runs in a container
console.log('4 Upgrade Core (never run)');
const inContainer = async (route) => {
  const res = await route.fetch();
  const body = await res.json();
  body.core.how = { kind: 'container', container: 'vigil-core', image: '127.0.0.1:8496/mako-code/vigil-core:1.0.0-rc.4' };
  body.core.by_hand_commands = undefined;
  body.core.compose = {
    before: {
      line: `image: 127.0.0.1:8496/mako-code/vigil-core:${NEXT}`,
      text: 'Core runs from compose.yaml; after the upgrade, change its image line to the new tag.',
    },
  };
  await route.fulfill({ response: res, json: body });
};
await page.route('**/api/v1/GetUpgradeStatus', inContainer);
await go(page, '/settings/core');
check(!(await has('Upgrade Core manually')), 'in a container: no way by hand');
check(!!(await until(() => has('Copy the line'), 5000)), 'in a container run by compose: the line its file needs');
await button('Upgrade Core').click();
await dialog.waitFor({ timeout: 5000 });
check((await dialog.innerText()).includes(`Upgrade Core to ${NEXT}`), 'Upgrade Core asks first, with what happens');
await page.waitForTimeout(400);
await page.screenshot({ path: join(out, 'core', 'flow-upgrade-core-en-light-1440.png') });
await button('Cancel', dialog).click();
await dialog.waitFor({ state: 'hidden' });
await page.unroute('**/api/v1/GetUpgradeStatus');

// ---------------------------------------------------------------- 5 the language, pre-releases, unsigned images
console.log('5 language, pre-releases, unsigned images');
await go(page, '/settings/core');
await inPage().getByRole('radio', { name: 'Deutsch' }).click();
check(!!(await toastSays('Default language saved')), 'the default language: Deutsch, saved');
check((await api('GetLanguageSettings')).default_language === 'de', '…Core says de');
await inPage().getByRole('radio', { name: 'English' }).click();
check(!!(await until(async () => (await api('GetLanguageSettings')).default_language === 'en', 10000)), 'and back to English');
const pre = inPage().getByRole('switch', { name: 'Offer pre-releases' });
await pre.click();
check(!!(await toastSays('Pre-releases are offered')), 'pre-releases on: said');
check((await api('GetUpgradeStatus')).channel.prereleases === true, '…Core offers them');
await pre.click();
check(!!(await until(async () => (await api('GetUpgradeStatus')).channel.prereleases === false, 10000)), 'pre-releases off again');
const unsigned = inPage().getByRole('switch', { name: 'Allow unsigned images' });
await unsigned.click();
check(await answer('Keep refusing them'), 'unsigned images: asked first, kept refused');
check((await api('GetUpgradeStatus')).channel.allow_unsigned === false, '…Core still refuses them');
check((await unsigned.getAttribute('aria-checked')) === 'false', '…the switch is off');
await unsigned.click();
check(await answer('Allow unsigned images'), 'unsigned images allowed after the question');
check(!!(await until(() => has('Unsigned images are allowed'), 10000)), '…the header says so');
await page.screenshot({ path: join(out, 'core', 'flow-unsigned-en-light-1440.png'), fullPage: true });
await unsigned.click();
check(
  !!(await until(async () => (await api('GetUpgradeStatus')).channel.allow_unsigned === false, 10000)),
  'unsigned images refused again (no question)',
);

// ---------------------------------------------------------------- 6 upkeep
console.log('6 upkeep');
await button("Rotate Core's key").click();
check(await answer('Keep the key'), "Rotate Core's key: asked first, cancelled");
await button('Clear the cache').click();
check(await answer('Keep the cache'), 'Clear the git cache: asked first, cancelled');
await page.screenshot({ path: join(out, 'core', 'flow-upkeep-en-light-1440.png'), fullPage: true });
await button('Clear the cache').click();
check(await answer('Clear the cache'), 'Clear the git cache: confirmed');
check(
  !!(await until(
    () =>
      inPage()
        .getByRole('link', { name: /^Last done .* by admin$/ })
        .count(),
    30000,
  )),
  '…its last run under it',
);
await button('Rotate server keys').click();
check(await answer('Rotate server keys'), 'Rotate server keys: confirmed');
check(
  !!(await until(
    async () =>
      (await inPage()
        .getByRole('link', { name: /^Last done .* by admin$/ })
        .count()) >= 2,
    30000,
  )),
  '…its last run under it',
);

// ---------------------------------------------------------------- 7 Diagnostics
console.log('7 Diagnostics');
await go(page, '/settings/diagnostics');
check((await inPage().locator('h1').first().innerText()).trim() === 'Diagnostics', 'the page is Diagnostics');
check(await has('Servers connected'), 'the figures');
const checkRows = () => inPage().locator('ul[aria-label=Checks] > li');
const first = await checkRows().first().innerText();
check(
  first.includes(`Core reaches ${PREFIX}-gone`) && first.includes('Check that the agent'),
  `the worst check first, with its fix (${first.split('\n')[0]})`,
);
check((await inPage().locator('ul[aria-label=Engines] > li').count()) >= 2, 'each engine with its facts');
check(await has('What failed last'), 'what failed last');
check(!!(await until(async () => (await inPage().getByText('Upgrade agents').count()) >= 1, 10000)), '…the failed upgrade among them');
const before = freshReads;
await button('Check again').click();
check(!!(await until(() => has('Checked'), 15000)), 'Check again: Checked');
check(freshReads > before, 'Check again reads afresh (fresh: true)');
await page.screenshot({ path: join(out, 'diagnostics', 'flow-check-again-en-light-1440.png'), fullPage: true });
// what no vault key opens and a proxy Core does not trust (the answer rewritten in the browser): named, with what to do
await page.route('**/api/v1/GetDiagnostics', async (route) => {
  const res = await route.fetch();
  const body = await res.json();
  body.core.unopened = {
    secrets: [{ key: '/shop/DB_PW', env: 'production' }],
    accounts: ['ada'],
    others: [{ kind: 'resource', type: 'NotificationChannel', name: 'ops' }],
  };
  body.core.untrusted_forwarders = ['172.30.84.1'];
  await route.fulfill({ response: res, json: body });
});
await go(page, '/settings/diagnostics');
const rowSays = async (name, ...words) => {
  const text = await checkRows().filter({ hasText: name }).first().innerText();
  return words.every((w) => text.includes(w));
};
check(
  await rowSays('The stored secrets open', '/shop/DB_PW (production)', 'Enter these secrets again'),
  'a secret that does not open is named',
);
check(await rowSays('Codes from authenticator apps', 'ada', 'Reset the two-step sign-in'), 'and whose authenticator cannot be checked');
check(await rowSays('The other values Vigil keeps sealed', 'ops'), 'and what else is entered again');
check(await rowSays("Core sees each client's own address", '172.30.84.1', 'VIGIL_TRUSTED_PROXIES'), 'a proxy Core does not trust is named');
await page.screenshot({ path: join(out, 'diagnostics', 'flow-does-not-open-en-light-1440.png'), fullPage: true });
await page.unroute('**/api/v1/GetDiagnostics');
await go(page, '/settings/diagnostics');
expected = new RegExp(`${PREFIX}-edge`);
edge.kill();
await new Promise((r) => edge.once('exit', r));
edge = null;
const edgeFailed = await until(async () => {
  const row = checkRows().filter({ hasText: `Core reaches ${PREFIX}-edge` });
  return (await row.count()) === 1 && (await row.getAttribute('data-state')) === 'failed';
}, 40000);
check(!!edgeFailed, 'the edge agent stopped: its check fails without a reload');
expected = null;

// ---------------------------------------------------------------- 8 someone not an admin
console.log('8 not an admin');
const { ctx: vctx, page: vpage } = await open({ user: viewer, password: viewerPassword, who: 'viewer' });
await go(vpage, '/settings/core');
const vin = vpage.locator(PAGE);
check((await vin.getByRole('button', { name: 'Check now' }).count()) === 0, 'not an admin: no Check now');
check((await vin.getByText('Offer pre-releases').count()) === 0, 'not an admin: no upgrade settings');
check((await vin.getByText('Upkeep', { exact: true }).count()) === 0, 'not an admin: no upkeep');
check((await vin.getByText('Admins choose it').count()) === 1, 'not an admin: the language as a value');
check((await vin.getByRole('link', { name: `${PREFIX}-edge` }).count()) === 1, 'not an admin: the agents they may view');
await go(vpage, '/settings/diagnostics');
check((await vin.getByText('Git and registries').count()) === 0, 'not an admin: no reach to git and registries');
check((await vin.locator('ul[aria-label=Checks] > li').count()) > 0, 'not an admin: the checks of the servers they may view');
await vctx.close();

// ---------------------------------------------------------------- 9 the language live, and Core's key
console.log("9 the language live; Rotate Core's key");
for (const path of ['/settings/core', '/settings/diagnostics'])
  for (const [radio, heading] of [
    ['Deutsch', path === '/settings/core' ? 'Versionen' : 'Prüfungen'],
    ['English', path === '/settings/core' ? 'Versions' : 'Checks'],
  ]) {
    await go(page, path);
    await page.locator('aside, [data-slot=page-shell]').locator('[data-slot=popover-trigger]').filter({ hasText: 'admin' }).first().click();
    await page.waitForTimeout(600);
    await page.locator('[data-slot=popover-content]').getByRole('radio', { name: radio }).click();
    await page.waitForTimeout(1200);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(600);
    check((await inPage().getByText(heading, { exact: true }).count()) >= 1, `${path}: switched live to ${radio} (${heading})`);
  }
await api('SetUserLanguage', { language: 'en' });
await go(page, '/settings/core');
await button("Rotate Core's key").click();
check(await answer("Rotate Core's key"), "Rotate Core's key: confirmed");
check(
  !!(await until(async () => !(await has(coreInfo.fingerprint)) && (await api('GetCoreInfo')).fingerprint !== coreInfo.fingerprint, 30000)),
  '…the new fingerprint is shown',
);

// ---------------------------------------------------------------- every state, every way
await shootAll('admin', 'admin', 'vigil-admin-pw', api);
await shootAll('viewer', viewer, viewerPassword, viewerApi);

// ---------------------------------------------------------------- leave it as it was
await browser.close();
await cleanServers();
await cleanUsers();
await cleanKeys();
// the Core asked with keep-alive: its sockets end with this process
void registry.close();
rmSync(edgeDir, { recursive: true, force: true });

const CALLS = [
  'GetUpgradeStatus',
  'GetCoreInfo',
  'GetLanguageSettings',
  'SetDefaultLanguage',
  'UpdateUpgradeSettings',
  'CheckForUpgrades',
  'UpgradeAgents',
  'RotateAllServerKeys',
  'RotateCoreKeys',
  'ClearGitCache',
  'ListActivity',
  'GetDiagnostics',
];
const missing = CALLS.filter((c) => !called.has(c));
check(!missing.length, `every call these pages are for is made${missing.length ? ` (missing: ${missing.join(', ')})` : ''}`);
check(!errors.length, `no console error or failed request${errors.length ? `:\n    ${errors.slice(0, 12).join('\n    ')}` : ''}`);
console.log(failures.length ? `\n${failures.length} failed` : '\nall passed');
process.exit(failures.length ? 1 : 0);
