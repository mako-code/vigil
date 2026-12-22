#!/usr/bin/env node
// Settings › GitHub App, driven in a real browser against a Core and the fake GitHub
// (packages/core/test/fake-github.ts, started here; nothing touches the real GitHub). Checks, in order:
//   1 no app: Create the GitHub App, what it asks for, the addresses; Create unavailable with its reason until the form
//     is whole; the notice that GitHub cannot reach this Vigil exactly when Core's public URL is a local one
//   2 an app entered by hand: a key GitHub refuses is said in the dialog; GitHub's own key keeps it ("entered
//     manually"); Remove asks first, then the page offers to create one again
//   3 the manifest round trip: Create the GitHub App for an organisation → GitHub → back, said once in a toast, the
//     address clean again, the app shown with Install on an account
//   4 the install round trip: Install on an account → GitHub → back, the installation and its repositories listed;
//     an installation made on GitHub meanwhile comes in with Refresh, and the header counts both
//   5 what a push runs: an app that takes the app's pushes, and one that does not, with the note
//   6 deliveries: a push shows up without a reload, linked to the run it started; an installation change brings its
//     new repository in without a reload
//   7 the app turned public on GitHub: Refresh says so, with the way to make it private
//   8 the language switched live on the page; someone who is not an admin is told it is for admins
//   9 Core not answering: the page says so, with Try again, and comes back
//  10 Remove the app: asks first, then no app
// Every state is shot in English and German, light and dark, at 390, 1440 and 1920 (fullPage); no console error and
// no failed request outside the two steps that fail on purpose.
//
//   node e2e/settings-github.mjs [<core>] [<out dir>]
//
// Core runs with the fake's addresses (it listens on FAKE_GITHUB_PORT, default 8499), for example:
//   VIGIL_GITHUB_URL=http://127.0.0.1:8499 VIGIL_GITHUB_API_URL=http://127.0.0.1:8499/api/v3 \
//   VIGIL_PUBLIC_URL=http://vigil.example.com:8497 VIGIL_PORT=8497 node packages/core/src/main.ts
// A core on another name than localhost is mapped to 127.0.0.1 in Chromium, so its public URL looks like one GitHub
// could reach. What it makes on the shared Docker is named sets-gh-* (SETTINGS_GITHUB_PREFIX) and removed at the end.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { generateKeyPairSync } from 'node:crypto';
import { chromium } from 'playwright-core';
import { FakeGithub } from '../packages/core/test/fake-github.ts';

const base = (process.argv[2] ?? 'http://vigil.example.com:8497').replace(/\/+$/, '');
const out = process.argv[3] ?? '/tmp/vigil-shots/sets/github';
const PREFIX = process.env.SETTINGS_GITHUB_PREFIX ?? 'sets-gh';
const host = new URL(base);
const direct = `http://127.0.0.1:${host.port || 80}`;
const local = ['localhost', '127.0.0.1'].includes(host.hostname);
mkdirSync(out, { recursive: true });

const failures = [];
const check = (ok, what) => {
  console.log(ok ? '  ok  ' : '  FAIL', what);
  if (!ok) failures.push(what);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 20000, every = 400) {
  const t0 = Date.now();
  for (;;) {
    const x = await fn().catch(() => null);
    if (x) return x;
    if (Date.now() - t0 > ms) return null;
    await sleep(every);
  }
}

// ---------------------------------------------------------------- the fake GitHub, and the API as the admin
const fake = await new FakeGithub().start(Number(process.env.FAKE_GITHUB_PORT ?? 8499));
const COMPOSE = (msg) =>
  `services:\n  web:\n    image: busybox:1.37\n    command: ["sleep", "3600"]\n    environment:\n      MSG: "${msg}"\n`;
fake.addRepo('acme/app', { 'compose.yaml': COMPOSE('one') });
fake.addRepo('acme/site', { 'compose.yaml': COMPOSE('site') });
fake.addRepo('acme/tools', { 'compose.yaml': COMPOSE('tools') });

const login = await fetch(`${direct}/auth/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ username: 'admin', password: 'vigil-admin-pw' }),
});
const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0];
const api = async (name, params = {}) => {
  const r = await fetch(`${direct}/api/v1/${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify(params),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`${name} ${r.status} ${text}`);
  return text ? JSON.parse(text) : null;
};
const ours = (n) => n.startsWith(`${PREFIX}-`);
async function cleanApps() {
  for (const a of await api('ListApps')) {
    if (!ours(a.name)) continue;
    await api('DestroyApp', { app: a.id }).catch(() => {});
    await until(async () => {
      const runs = await api('ListActivity', { limit: 30 });
      return !(runs.updates ?? runs).some((u) => u.target?.id === a.id && u.status !== 'Complete');
    }, 60000);
    await api('DeleteApp', { app: a.id }).catch(() => {});
  }
}
// a clean start: no app, nothing of ours
await api('SetUserLanguage', { language: 'en' });
if ((await api('GetGithubApp')).app) await api('RemoveGithubApp');
await cleanApps();
const reachable = (await api('GetGithubApp')).reachable;

// ---------------------------------------------------------------- the browser
const browser = await chromium.launch({ args: local ? [] : [`--host-resolver-rules=MAP ${host.hostname} 127.0.0.1`] });
const errors = [];
/** what fails on purpose right now (a refused key, Core made unreachable): its errors are expected */
let expected = null;
/** the calls the browser made: every call this page is for must be among them */
const called = new Set();
const watch = (page, who) => {
  page.on('request', (r) => {
    const m = /\/api\/v1\/(\w+)|\/auth\/(github-app\/flash)/.exec(new URL(r.url()).pathname);
    if (m) called.add(m[1] ?? m[2]);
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
/** a browser signed in as someone, on a theme: signed in from the page (the browser maps the public name) */
async function open({ theme = 'light', width = 1440, user = 'admin', password = 'vigil-admin-pw', who = theme } = {}) {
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
  check(ok, `${who}: signed in as ${user}`);
  return { ctx, page };
}
const PAGE = '[data-page-slot]';
const go = async (page, wait = 1500) => {
  await page.goto(`${base}/settings/github`);
  await page.waitForSelector(`${PAGE} h1`, { timeout: 20000 });
  await page.waitForTimeout(wait);
};
const { page } = await open({ who: 'driver' });
const shooters = { light: await open({ theme: 'light' }), dark: await open({ theme: 'dark' }) };
const inPage = () => page.locator(PAGE);
const button = (name, scope = inPage()) => scope.getByRole('button', { name, exact: true });
const toastSays = (text) =>
  until(async () => (await page.locator('[data-slot=toast]').allInnerTexts()).join('\n').includes(text), 15000, 150);

/**
 * The page as it is now, in every language, theme and width: <out>/<state>-<lang>-<theme>-<width>.png. `before` runs
 * in each browser first (a route that makes Core unreachable).
 */
async function shootAll(state, before) {
  for (const lang of ['en', 'de']) {
    await api('SetUserLanguage', { language: lang });
    for (const [theme, { page: p }] of Object.entries(shooters)) {
      if (before) await before(p);
      for (const width of [390, 1440, 1920]) {
        await p.setViewportSize({ width, height: 900 });
        await go(p, 1800);
        // the page scrolls inside the window, not the document: the frame is as tall as the page's scroll box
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
        await p.screenshot({ path: join(out, `${state}-${lang}-${theme}-${width}.png`) });
      }
    }
  }
  await api('SetUserLanguage', { language: 'en' });
  console.log(`  shot ${state}`);
}
/** the reason a control unavailable now gives (its aria-describedby) */
const reasonOf = (loc) =>
  loc.evaluate((el) =>
    (el.getAttribute('aria-describedby') ?? '')
      .split(' ')
      .map((id) => document.getElementById(id)?.textContent ?? '')
      .join(' ')
      .trim(),
  );

// ---------------------------------------------------------------- 1 no app
console.log('1 no app');
await go(page);
check((await button('Create the GitHub App').count()) === 1, 'no app: the page offers Create the GitHub App');
check((await inPage().getByText('No app yet', { exact: true }).count()) === 1, 'no app: the header says No app yet');
const asks = await inPage().locator('section, [data-slot=card]').filter({ hasText: 'What it asks for' }).locator('li').allInnerTexts();
check(
  asks.length === 4 && /Contents/.test(asks[0]) && /Commit statuses/.test(asks.join()) && /push, release/.test(asks.join()),
  `no app: what it asks for (${asks.length} rows)`,
);
const addresses = await inPage()
  .locator('code[title]')
  .evaluateAll((els) => els.map((e) => e.getAttribute('title')));
check(
  addresses.some((a) => a.endsWith('/listener/github-app')) &&
    addresses.some((a) => a.endsWith('/auth/github-app/installed')) &&
    addresses.some((a) => a.endsWith('/auth/github-app/created')),
  `no app: the three addresses GitHub is given (${addresses.length})`,
);
const unreachableShown = (await inPage().getByText('GitHub cannot reach this Vigil').count()) === 1;
check(unreachableShown === !reachable, `the "cannot reach" notice shows exactly when Core's public URL is local (reachable: ${reachable})`);
if (unreachableShown) {
  await inPage().getByRole('button', { name: 'Details' }).first().click();
  await page.waitForTimeout(500);
  check((await inPage().getByText('VIGIL_PUBLIC_URL').count()) >= 1, 'the notice opens to say how to fix it');
}
// Create is unavailable with its reason until the form is whole
const create = button('Create the GitHub App');
const name = inPage().getByRole('textbox', { name: 'Name', exact: true });
check((await name.inputValue()).length > 0, `the name is suggested (${await name.inputValue()})`);
await name.fill('');
check((await create.getAttribute('aria-disabled')) === 'true', 'an empty name: Create is unavailable');
check((await reasonOf(create)) === 'The app needs a name', `…and says why (${await reasonOf(create)})`);
await name.fill(`${PREFIX} Vigil e2e`);
await inPage().getByRole('radio', { name: 'An organisation' }).click();
check(
  (await reasonOf(create)) === "Enter the organisation's login",
  `an organisation without its login: says why (${await reasonOf(create)})`,
);
await inPage().getByRole('textbox', { name: 'Organisation' }).fill('acme');
await inPage().getByRole('switch', { name: 'On GitHub Enterprise Server' }).click();
check(/http:\/\/ or https:\/\//.test(await reasonOf(create)), 'Enterprise Server without an address: says why');
await inPage().getByRole('textbox', { name: 'Server address' }).fill('https://github.example.com');
check((await create.getAttribute('aria-disabled')) !== 'true', 'the form whole: Create is available');
await inPage().getByRole('switch', { name: 'On GitHub Enterprise Server' }).click();
// the chip, the switch and the fields settle before the frame
await page.waitForTimeout(900);
await page.screenshot({ path: join(out, 'flow-create-org-en-light-1440.png'), fullPage: true });
await shootAll('none');

// ---------------------------------------------------------------- 2 an app entered by hand
console.log('2 an app entered by hand');
await go(page);
await button('Enter an existing app').click();
const dialog = page.getByRole('dialog');
await dialog.waitFor({ timeout: 5000 });
const keep = button('Keep this app', dialog);
check((await keep.getAttribute('aria-disabled')) === 'true', 'the dialog: Keep this app is unavailable while it is empty');
check(/App ID/.test(await reasonOf(keep)), `…and says why (${await reasonOf(keep)})`);
const stranger = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs1', format: 'pem' }).toString();
await dialog.getByRole('textbox', { name: 'App ID' }).fill('424242');
await dialog.getByRole('textbox', { name: 'Private key' }).fill(stranger);
await dialog.getByLabel('Webhook secret').fill('not-the-secret');
await page.waitForTimeout(900);
await page.screenshot({ path: join(out, 'flow-manual-dialog-en-light-1440.png') });
expected = /status of 400|RegisterGithubApp/;
await keep.click();
const refused = await until(async () => (await dialog.getByRole('alert').innerText()).trim(), 15000);
expected = null;
check(!!refused && /key/i.test(refused), `a key GitHub refuses is said in the dialog (${refused})`);
const made = fake.makeApp(
  {
    name: `${PREFIX} manual`,
    hook_attributes: { url: `${direct}/listener/github-app` },
    default_permissions: { contents: 'read', metadata: 'read', statuses: 'write' },
    default_events: ['push', 'release'],
    public: false,
  },
  { login: 'gina', type: 'User' },
);
await dialog.getByRole('textbox', { name: 'App ID' }).fill(String(made.id));
await dialog.getByRole('textbox', { name: 'Private key' }).fill(made.pem);
await dialog.getByLabel('Webhook secret').fill(made.webhook_secret);
await keep.click();
check(!!(await toastSays('The GitHub App is kept')), 'GitHub accepted its key: said in a toast');
await until(async () => (await inPage().getByText('Entered manually', { exact: true }).count()) === 1, 15000);
check((await inPage().getByText('Entered manually', { exact: true }).count()) === 1, 'the app shows, entered manually');
check((await api('GetGithubApp')).app?.source === 'manual', 'Core keeps it as entered by hand');
// Remove asks first
await button('Remove the app').click();
const askRemove = page.getByRole('alertdialog');
await askRemove.waitFor({ timeout: 5000 });
check(/Remove sets-gh manual\?/.test(await askRemove.innerText()), 'Remove asks first, naming the app');
await page.waitForFunction(() => {
  const b = document.querySelector('[role=alertdialog] [data-slot=alert-dialog-action]');
  return !!b && !b.hasAttribute('data-arming') && getComputedStyle(b).opacity === '1';
});
await page.screenshot({ path: join(out, 'flow-remove-asks-en-light-1440.png') });
await askRemove.locator('[data-slot=alert-dialog-action]').click();
check(!!(await toastSays(`Removed ${PREFIX} manual`)), 'removed: said in a toast');
check(
  !!(await until(async () => (await button('Create the GitHub App').count()) === 1, 10000)),
  'removed: the page offers to create one again',
);
check((await api('GetGithubApp')).app === null, 'Core no longer has an app');

// ---------------------------------------------------------------- 3 the manifest round trip
console.log('3 the manifest round trip');
await inPage().getByRole('radio', { name: 'An organisation' }).click();
await inPage().getByRole('textbox', { name: 'Organisation' }).fill('acme');
await inPage().getByRole('textbox', { name: 'Name', exact: true }).fill(`${PREFIX} Vigil e2e`);
await button('Create the GitHub App').click();
await page.waitForURL((u) => u.pathname === '/settings/github', { timeout: 20000 }).catch(() => {});
const app = await until(async () => (await api('GetGithubApp')).app);
check(
  app?.name === `${PREFIX} Vigil e2e` && app.owner === 'acme' && app.key_ok === true,
  `GitHub made the app and Core kept it (${app?.name})`,
);
check(!!(await toastSays(`${PREFIX} Vigil e2e is created`)), 'back from GitHub: said once in a toast');
await page.waitForTimeout(800);
check(new URL(page.url()).search === '', `the address is clean again (${page.url()})`);
check((await button('Install on an account').count()) === 1, 'the app: Install on an account');
check((await inPage().getByText('Not installed anywhere yet').count()) === 1, 'the app: not installed anywhere yet');
check((await inPage().getByText('Nothing deploys from these repositories yet').count()) === 1, 'the app: nothing deploys yet');
const open_ = inPage().getByRole('link', { name: 'Open on GitHub' });
check((await open_.getAttribute('href')) === `${fake.base}/apps/${app?.slug}`, 'Open on GitHub goes to the app on GitHub');
await shootAll('app');

// ---------------------------------------------------------------- 4 the install round trip
console.log('4 the install round trip');
fake.installAs = { account: 'acme', type: 'Organization', selection: 'selected', repos: ['acme/app', 'acme/site'] };
await go(page);
await button('Install on an account').click();
await page.waitForURL((u) => u.pathname === '/settings/github', { timeout: 20000 }).catch(() => {});
check(!!(await toastSays('Installed on acme')), 'back from GitHub: Installed on acme');
const acmeRow = inPage().locator('tr', { hasText: 'acme' }).filter({ hasText: 'Configure on GitHub' });
check(!!(await until(async () => (await acmeRow.count()) === 1, 10000)), 'the installation is listed with Configure on GitHub');
check(/2 repositories: acme\/app, acme\/site/.test(await acmeRow.innerText()), 'its repositories are named');
const chip = inPage().getByRole('link', { name: 'acme/app', exact: true });
check(
  (await chip.getAttribute('href')) === `/apps/new?from=git&repo=acme%2Fapp&provider=${encodeURIComponent(new URL(fake.base).host)}`,
  `a repository opens Deploy an app on it (${await chip.getAttribute('href')})`,
);
// an installation made on GitHub meanwhile comes in with Refresh
fake.install({ account: 'gina', type: 'User', selection: 'all' });
await inPage().getByRole('button', { name: 'Refresh' }).click();
check(
  !!(await until(async () => (await inPage().locator('tr', { hasText: 'gina' }).count()) === 1, 10000)),
  'Refresh brings in an installation made on GitHub',
);
check(/All repositories/.test(await inPage().locator('tr', { hasText: 'gina' }).innerText()), 'all its repositories');
check(
  !!(await until(async () => (await inPage().getByText('2 installations').count()) >= 1, 8000)),
  'the header counts both installations',
);

// ---------------------------------------------------------------- 5 what a push runs
console.log('5 what a push runs');
const web = await api('CreateApp', {
  name: `${PREFIX}-web`,
  config: {
    server_id: 'local',
    git_provider: fake.host,
    git_https: false,
    git_account: '',
    repo: 'acme/app',
    branch: 'main',
    deploy_on: { github_app: true },
  },
});
await api('CreateApp', {
  name: `${PREFIX}-site`,
  config: { server_id: 'local', git_provider: fake.host, git_https: false, git_account: '', repo: 'acme/site', branch: 'main' },
});
await go(page);
const webRow = inPage().locator('tr', { hasText: `${PREFIX}-web` });
const siteRow = inPage().locator('tr', { hasText: `${PREFIX}-site` });
check(/Runs on push/.test(await webRow.innerText().catch(() => '')), 'an app that takes the pushes: Runs on push');
check(/Its own webhook only/.test(await siteRow.innerText().catch(() => '')), 'one that does not: Its own webhook only');
check((await inPage().getByText('A push runs only what turned on').count()) === 1, 'the note says how to turn it on');
check((await webRow.getByRole('link', { name: `${PREFIX}-web` }).getAttribute('href')) === `/apps/${web.id}`, 'its name opens the app');
check(
  /1 of 2 resources/.test(
    await inPage()
      .getByText(/of 2 resources/)
      .innerText(),
  ),
  'counted: 1 of 2 resources',
);
await shootAll('installed');

// ---------------------------------------------------------------- 6 deliveries, live
console.log('6 deliveries');
await go(page);
check((await inPage().getByText('Nothing yet', { exact: true }).count()) === 1, 'no delivery yet');
const acme = fake.installations.find((i) => i.account === 'acme');
const sha = fake.commit('acme/app', { 'compose.yaml': COMPOSE('two') }, 'two');
const pushed = await fake.deliver('push', fake.pushPayload(acme, 'acme/app', sha), { url: `${direct}/listener/github-app` });
const ran = pushed.body?.triggered?.find((x) => x.name === `${PREFIX}-web`);
check(pushed.status === 202 && !!ran?.run_id, `the push was taken and ran the app (${pushed.status})`);
const runLink = inPage().locator(`a[href="/activity/${ran?.run_id}"]`);
check(!!(await until(async () => (await runLink.count()) === 1, 15000)), 'the push shows up without a reload, linked to its run');
check(/on sets-gh-web/.test(await runLink.innerText().catch(() => '')), `the run in words (${await runLink.innerText().catch(() => '')})`);
check((await inPage().locator('tr', { hasText: 'push' }).filter({ hasText: 'DeployApp' }).count()) === 0, 'no API name in the rows');
// Core takes a delivery once (its body's hash, kept for days): each run's bodies are its own
const nonce = Date.now();
await fake.deliver('release', fake.releasePayload(acme, 'acme/app', `v1.0.${nonce % 100000}`), { url: `${direct}/listener/github-app` });
acme.repos.push('acme/tools');
await fake.deliver(
  'installation_repositories',
  {
    action: 'added',
    installation: { id: acme.id },
    repository_selection: 'selected',
    repositories_added: [{ full_name: 'acme/tools' }],
    repositories_removed: [],
    sender: { login: 'gina', id: nonce },
  },
  { url: `${direct}/listener/github-app` },
);
check(
  !!(await until(async () => (await inPage().getByRole('link', { name: 'acme/tools', exact: true }).count()) === 1, 20000)),
  'an installation change brings its new repository in without a reload',
);
check(
  !!(await until(async () => (await inPage().locator('code', { hasText: 'installation_repositories.added' }).count()) === 1, 10000)),
  'the installation change is listed, by its event',
);

// ---------------------------------------------------------------- 7 the app turned public
console.log('7 the app turned public');
fake.app.manifest.public = true;
await inPage().getByRole('button', { name: 'Refresh' }).click();
check(
  !!(await until(async () => (await inPage().getByText(`${PREFIX} Vigil e2e is public`).count()) === 1, 10000)),
  'Refresh says the app is public',
);
await inPage().getByRole('button', { name: 'Details' }).last().click();
await page.waitForTimeout(500);
const advanced = inPage().getByRole('link', { name: 'Advanced' });
check((await advanced.getAttribute('href'))?.endsWith('/advanced'), 'with the way to make it private on GitHub');
await page.screenshot({ path: join(out, 'flow-public-en-light-1440.png'), fullPage: true });
await shootAll('deliveries');

// ---------------------------------------------------------------- 8 the language live, and someone not an admin
console.log('8 the language live; not an admin');
await go(page);
for (const [radio, title, heading] of [
  ['Deutsch', 'GitHub-App', 'Installationen'],
  ['English', 'GitHub App', 'Installations'],
]) {
  await page.locator('aside, [data-slot=page-shell]').locator('[data-slot=popover-trigger]').filter({ hasText: 'admin' }).first().click();
  await page.waitForTimeout(600);
  await page.getByRole('radio', { name: radio }).click();
  await page.waitForTimeout(1200);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(600);
  const h1 = (await inPage().locator('h1').first().innerText()).trim();
  check(h1.startsWith(title) && (await inPage().getByText(heading, { exact: true }).count()) >= 1, `switched live to ${radio}: ${h1}`);
}
await api('SetUserLanguage', { language: 'en' });
const viewer = `${PREFIX}-viewer`;
await api('CreateLocalUser', { username: viewer, password: 'Night-watch-42-long' }).catch(() => {});
const { ctx: vctx, page: vpage } = await open({ user: viewer, password: 'Night-watch-42-long', who: 'viewer' });
await go(vpage);
check((await vpage.locator(PAGE).getByText('Only admins can see this').count()) === 1, 'not an admin: told it is for admins');
check((await vpage.locator(PAGE).getByRole('button', { name: 'Create the GitHub App' }).count()) === 0, 'not an admin: nothing to press');
await vpage.screenshot({ path: join(out, 'flow-not-admin-en-light-1440.png'), fullPage: true });
await vctx.close();
const users = await api('ListUsers');
const v = (users.users ?? users).find((u) => u.username === viewer);
if (v) await api('DeleteUser', { user: v.id, force: true }).catch((e) => console.log(`  (left ${viewer}: ${e.message})`));

// ---------------------------------------------------------------- 9 Core not answering
console.log('9 Core not answering');
const down = (p) => p.route('**/api/v1/GetGithubApp', (r) => r.abort('connectionrefused'));
expected = /GetGithubApp|ERR_CONNECTION_REFUSED/;
await down(page);
await go(page);
check((await inPage().getByText('Vigil could not read its GitHub App.').count()) === 1, 'Core not answering: the header says so');
const again = inPage().getByRole('button', { name: 'Try again' });
check((await again.count()) === 1, '…with Try again');
await shootAll('core-down', down);
for (const { page: p } of Object.values(shooters)) await p.unroute('**/api/v1/GetGithubApp');
await page.unroute('**/api/v1/GetGithubApp');
await again.click();
check(!!(await until(async () => (await button('Install on an account').count()) === 1, 10000)), 'Try again: the app is back');
expected = null;

// ---------------------------------------------------------------- 10 Remove the app
console.log('10 Remove the app');
await button('Remove the app').click();
const ask = page.getByRole('alertdialog');
await ask.waitFor({ timeout: 5000 });
check((await ask.getByRole('button', { name: 'Keep the app' }).count()) === 1, 'Remove asks first: Keep the app or Remove the app');
await page.waitForFunction(() => {
  const b = document.querySelector('[role=alertdialog] [data-slot=alert-dialog-action]');
  return !!b && !b.hasAttribute('data-arming') && getComputedStyle(b).opacity === '1';
});
await ask.locator('[data-slot=alert-dialog-action]').click();
check(!!(await toastSays(`Removed ${PREFIX} Vigil e2e`)), 'removed: said in a toast');
check(!!(await until(async () => (await button('Create the GitHub App').count()) === 1, 10000)), 'removed: no app again');

// ---------------------------------------------------------------- leave the Docker as it was
const run = ran?.run_id && (await until(async () => (await api('GetRun', { id: ran.run_id })).status === 'Complete', 120000));
check(!!run, 'the push’s run finished');
await cleanApps();
await browser.close();
await fake.stop();
const CALLS = [
  'GetGithubApp',
  'StartGithubAppManifest',
  'RegisterGithubApp',
  'StartGithubAppInstall',
  'ListGithubAppInstallations',
  'ListGithubAppRepos',
  'ListGithubAppDeliveries',
  'ListGithubAppPushTargets',
  'RefreshGithubAppInstallations',
  'RemoveGithubApp',
  'github-app/flash',
];
const missing = CALLS.filter((x) => !called.has(x));
check(!missing.length, `the page made every call it is for (${missing.length ? `missing ${missing.join(', ')}` : CALLS.length})`);
check(errors.length === 0, `no console errors or failed requests (${[...new Set(errors)].slice(0, 6).join(' | ')})`);
console.log(`frames in ${out}`);
console.log(failures.length ? `\n${failures.length} failed` : '\nall passed');
process.exit(failures.length ? 1 : 0);
