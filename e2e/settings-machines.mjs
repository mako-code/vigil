#!/usr/bin/env node
// Settings › Build machines and Settings › Onboarding keys, driven in a real browser against a Core with no build
// machine and no onboarding key yet (its first checks read the empty lists: a fresh one, or e2e/suite-env.sh core). Checks, in
// order:
//   Build machines
//   1 none yet: the page says so, with New build machine and what a machine is given (Open Builds)
//   2 New build machine: Add machine unavailable with its reason until the form is whole (a name, a valid name, the
//     agent's address); added, it opens under its row (?item=), its facts said
//   3 Try it on an agent machine nothing answers: "No answer", and "Why it failed" in Core's words
//   4 an AWS machine (no instance is ever started: Core has no AWS credentials, so Try it stops before EC2): its fields
//     in the dialog, "Core has none in its environment" and Try it's reason in "Why it failed"
//   5 Change: the name stays, the description changes
//   6 Remove asks first (Keep the machine keeps it), then it goes
//   Onboarding keys
//   7 none yet: the page says so, with how a server joins
//   8 New onboarding key: name, works for, a server's settings to copy, a new tag, privileged; the key shown once with
//     the docker run Connect a server gives (Core's address, its key, the agent image at its version, the name the
//     server joins as, which follows the field); Copy the command copies it; once closed, the key is nowhere on the page
//   9 the key opens under its row with its facts; Works turns it off and on again, said in a toast and in the row
//  10 a key made elsewhere comes in without a reload
//  11 an agent started with a key (this checkout's agent, as a process with Docker off: it touches no Docker) adds its
//     server: the key's row and "Added by keys" show it, linked
//  12 Delete key asks first (Keep the key keeps it), then it goes
//   Both
//  13 the language switched live on the page; someone who is not an admin is told it is for admins
//  14 Core not answering: each list says so with Try again, never "none yet"
// Every state is shot in English and German, light and dark, at 390, 1440 and 1920; no console error and no failed
// request outside the step that fails on purpose; every call these pages are for is made.
//
//   node e2e/settings-machines.mjs [<core>] [<out dir>]
//
// What it makes on the Core is named sets-mach-* (SETTINGS_MACHINES_PREFIX) and removed at the end.
import { fileURLToPath } from 'node:url';
import { mkdirSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright-core';

const base = (process.argv[2] ?? 'http://localhost:8498').replace(/\/+$/, '');
const out = process.argv[3] ?? '/tmp/vigil-shots/sets';
const PREFIX = process.env.SETTINGS_MACHINES_PREFIX ?? 'sets-mach';
const SHOTS = process.env.SETTINGS_MACHINES_SHOTS !== '0';
const AGENT = fileURLToPath(new URL('../agent/bin/vigil-agent', import.meta.url));
mkdirSync(join(out, 'builds'), { recursive: true });
mkdirSync(join(out, 'onboarding'), { recursive: true });

const failures = [];
const check = (ok, what) => {
  console.log(ok ? '  ok  ' : '  FAIL', what);
  if (!ok) failures.push(what);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000, every = 300) {
  const t0 = Date.now();
  for (;;) {
    const x = await fn().catch(() => null);
    if (x) return x;
    if (Date.now() - t0 > ms) return null;
    await sleep(every);
  }
}

// ---------------------------------------------------------------- the API as the admin
const login = await fetch(`${base}/auth/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ username: 'admin', password: 'vigil-admin-pw' }),
});
const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0];
const api = async (name, params = {}) => {
  const r = await fetch(`${base}/api/v1/${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify(params),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`${name} ${r.status} ${text}`);
  return text ? JSON.parse(text) : null;
};
const ours = (n) => n.startsWith(`${PREFIX}-`);
async function clean() {
  for (const m of await api('ListBuildMachines')) if (ours(m.name)) await api('DeleteBuildMachine', { name: m.name });
  for (const k of await api('ListOnboardingKeys')) if (ours(k.name)) await api('DeleteOnboardingKey', { id: k.id });
  for (const s of await api('ListServers')) if (ours(s.name)) await api('DeleteServer', { server: s.id }).catch(() => {});
  for (const tg of await api('ListTags')) if (ours(tg.name)) await api('DeleteTag', { tag: tg.id }).catch(() => {});
}
await api('SetUserLanguage', { language: 'en' });
await clean();
const coreInfo = await api('GetCoreInfo');

// ---------------------------------------------------------------- the browser
const browser = await chromium.launch();
const errors = [];
/** what fails on purpose right now (Core made unreachable): its errors are expected */
let expected = null;
/** the calls the browser made: every call these pages are for must be among them */
const called = new Set();
const watch = (page, who) => {
  page.on('request', (r) => {
    const m = /\/api\/v1\/(\w+)/.exec(new URL(r.url()).pathname);
    if (m) called.add(m[1]);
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
async function open({ theme = 'light', width = 1440, user = 'admin', password = 'vigil-admin-pw', who = theme } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme });
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base });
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
const go = async (page, path, wait = 1200) => {
  await page.goto(`${base}${path}`);
  await page.waitForSelector(`${PAGE} h1`, { timeout: 20000 });
  await page.waitForTimeout(wait);
};
const { page } = await open({ who: 'driver' });
const shooters = { light: await open({ theme: 'light' }), dark: await open({ theme: 'dark' }) };
const inPage = () => page.locator(PAGE);
const button = (name, scope = inPage()) => scope.getByRole('button', { name, exact: true });
const toastSays = (text) =>
  until(async () => (await page.locator('[data-slot=toast]').allInnerTexts()).join('\n').includes(text), 15000, 150);
/** the reason a control unavailable now gives (its aria-describedby) */
const reasonOf = (loc) =>
  loc.evaluate((el) =>
    (el.getAttribute('aria-describedby') ?? '')
      .split(' ')
      .map((id) => document.getElementById(id)?.textContent ?? '')
      .join(' ')
      .trim(),
  );
/** confirm the open ask-first dialog (its button arms first) */
async function confirmAsk() {
  await page.waitForFunction(() => {
    const b = document.querySelector('[role=alertdialog] [data-slot=alert-dialog-action]');
    return !!b && !b.hasAttribute('data-arming') && getComputedStyle(b).opacity === '1';
  });
  await page.getByRole('alertdialog').locator('[data-slot=alert-dialog-action]').click();
}

/**
 * The page as it is now, in every language, theme and width: <out>/<area>/<state>-<lang>-<theme>-<width>.png. `then`
 * opens a dialog after the page is drawn (the frame is then the window with the dialog over the page).
 */
async function shootAll(area, state, path, then) {
  if (!SHOTS) return;
  for (const lang of ['en', 'de']) {
    await api('SetUserLanguage', { language: lang });
    for (const [theme, { page: p }] of Object.entries(shooters)) {
      for (const width of [390, 1440, 1920]) {
        await p.setViewportSize({ width, height: then ? 1200 : 900 });
        await go(p, path, 1400);
        if (then) {
          await then(p);
          await p.waitForTimeout(900);
        } else {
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
          await p.waitForTimeout(400);
        }
        await p.screenshot({ path: join(out, area, `${state}-${lang}-${theme}-${width}.png`) });
        if (then) await p.keyboard.press('Escape');
      }
    }
  }
  await api('SetUserLanguage', { language: 'en' });
  console.log(`  shot ${area}/${state}`);
}
const pageButton = (p, en, de) =>
  p
    .locator(PAGE)
    .getByRole('button', { name: new RegExp(`^(${en}|${de})$`) })
    .first();

// ================================================================ Build machines
const M = `${PREFIX}-e2e`;
const MAWS = `${PREFIX}-e2e-aws`;
const B = '/settings/builds';
const row = (key) => inPage().locator(`tr[data-key="${key}"]`);
const machineRegion = (name) => inPage().getByRole('region', { name: `The build machine ${name}` });

console.log('1 build machines: none yet');
await go(page, B);
check((await inPage().getByText('No build machine yet', { exact: true }).count()) === 1, 'none yet: the list says so');
check((await button('New build machine').count()) === 1, 'none yet: New build machine');
check(
  (await inPage().getByRole('link', { name: 'Open Builds' }).getAttribute('href')) === '/builds',
  'what a machine is given, with Open Builds',
);
await shootAll('builds', 'empty', B);

console.log('2 New build machine');
await button('New build machine').click();
let dialog = page.getByRole('dialog');
await dialog.waitFor({ timeout: 5000 });
const add = button('Add machine', dialog);
check((await add.getAttribute('aria-disabled')) === 'true', 'the dialog: Add machine is unavailable while it is empty');
check((await reasonOf(add)) === 'Give the machine a name', `…and says why (${await reasonOf(add)})`);
await dialog.getByRole('textbox', { name: 'Name', exact: true }).fill('Bad_Name');
check(
  (await dialog.getByRole('alert').innerText()).includes('A name is lower case letters, digits and -'),
  'a name with capitals: the rule under the field',
);
check((await reasonOf(add)).startsWith('A name is lower case'), '…and Add machine says it');
await dialog.getByRole('textbox', { name: 'Name', exact: true }).fill(M);
check((await reasonOf(add)) === "Enter the agent's address", `an agent machine without its address: says why (${await reasonOf(add)})`);
await dialog.getByRole('textbox', { name: 'Description' }).fill('ARM builds, 16 cores');
await dialog.getByRole('textbox', { name: 'Address' }).fill('ws://127.0.0.1:9');
check((await add.getAttribute('aria-disabled')) !== 'true', 'the form whole: Add machine is available');
await add.click();
check(!!(await until(async () => !(await page.getByRole('dialog').isVisible()), 10000)), 'added: the dialog closes');
check(!!(await until(async () => (await row(M).count()) === 1)), 'added: its row');
check(!!(await until(async () => page.url().includes(`item=${M}`))), 'added: it opens under its row (?item=)');
let region = machineRegion(M);
check(!!(await until(async () => (await region.innerText()).includes('ws://127.0.0.1:9'))), 'open: its address');
check((await region.innerText()).includes('Pinned at first contact'), 'open: its agent key, pinned at first contact');
check((await region.innerText()).includes('Builds an admin set up only'), 'open: which builds it accepts');
await shootAll('builds', 'dialog-new', B, async (p) => {
  await pageButton(p, 'New build machine', 'Neue Build-Maschine').click();
  await p.getByRole('dialog').waitFor({ timeout: 5000 });
});

console.log('3 Try it');
await button('Try it', region).click();
check(!!(await until(async () => (await button('No answer', region).count()) === 1, 20000, 100)), 'Try it: No answer');
check(
  !!(await until(async () => /Why it failed[\s\S]*Could not reach the agent/.test(await region.innerText()))),
  'Try it: why it failed, in Core’s words',
);
check((await row(M).getByText('Failed last time').count()) === 1, 'the row says it failed last time');
await shootAll('builds', 'item', `${B}?item=${M}`);

console.log('4 an AWS machine');
await button('New build machine').click();
dialog = page.getByRole('dialog');
await dialog.waitFor({ timeout: 5000 });
await dialog.getByRole('textbox', { name: 'Name', exact: true }).fill(MAWS);
await dialog.getByRole('radio', { name: 'An AWS instance per build' }).click();
for (const f of ['Region', 'Instance type', 'AMI', 'Disk (GB)', 'Agent port', 'Subnet', 'Key pair', 'Security groups', 'User data'])
  check((await dialog.getByRole('textbox', { name: f, exact: true }).count()) === 1, `aws: the ${f} field`);
for (const s of ['Give the instance a public address', 'Core reaches it at its public address', 'The agent answers over TLS (wss://)'])
  check((await dialog.getByRole('switch', { name: s }).count()) === 1, `aws: the switch ${s}`);
check(
  (await dialog.getByRole('textbox', { name: 'Region', exact: true }).inputValue()) === 'us-east-1',
  'aws: the region starts at us-east-1',
);
await dialog.getByRole('textbox', { name: 'Region', exact: true }).fill('');
check((await reasonOf(button('Add machine', dialog))) === 'Enter its AWS region', 'aws without a region: says why');
await dialog.getByRole('textbox', { name: 'Region', exact: true }).fill('eu-west-1');
await dialog.getByRole('textbox', { name: 'AMI', exact: true }).fill('ami-0abc');
await dialog.getByRole('textbox', { name: 'Security groups' }).fill('sg-1, sg-2');
await dialog.getByRole('switch', { name: 'Any build may run here' }).click();
await button('Add machine', dialog).click();
check(!!(await until(async () => page.url().includes(`item=${MAWS}`))), 'aws: added and open');
const aws = (await api('ListBuildMachines')).find((m) => m.name === MAWS);
check(
  aws?.kind === 'aws' && aws.region === 'eu-west-1' && aws.any_build && aws.security_group_ids?.join() === 'sg-1,sg-2',
  'aws: Core keeps what the dialog said',
);
region = machineRegion(MAWS);
check((await region.innerText()).includes('c5.2xlarge in eu-west-1'), 'aws: its instance');
check((await region.innerText()).includes('Core has none in its environment'), 'aws: no AWS credentials, said');
check((await row(MAWS).getByText('Any build').count()) === 1, 'aws: the row says any build');
await button('Try it', region).click();
check(
  !!(await until(async () => /Why it failed[\s\S]*Core has no AWS credentials/.test(await region.innerText()), 15000)),
  'aws: Try it’s reason in Why it failed',
);
await shootAll('builds', 'dialog-change-aws', `${B}?item=${MAWS}`, async (p) => {
  await p
    .locator(PAGE)
    .getByRole('region')
    .getByRole('button', { name: /^(Change|Ändern)$/ })
    .click();
  await p.getByRole('dialog').waitFor({ timeout: 5000 });
});

console.log('5 Change');
await row(M).getByRole('button', { name: M }).click();
region = machineRegion(M);
await button('Change', region).click();
dialog = page.getByRole('dialog');
await dialog.waitFor({ timeout: 5000 });
check((await dialog.getByRole('heading', { name: `Change ${M}` }).count()) === 1, 'Change: the dialog names the machine');
check((await dialog.getByRole('textbox', { name: 'Name', exact: true }).count()) === 0, 'Change: the name stays');
check((await dialog.getByRole('textbox', { name: 'Address' }).inputValue()) === 'ws://127.0.0.1:9', 'Change: starts from the machine');
await dialog.getByRole('textbox', { name: 'Description' }).fill('changed by e2e');
await button('Save', dialog).click();
check(!!(await until(async () => (await row(M).innerText()).includes('changed by e2e'))), 'Change: saved, the row says it');

console.log('6 Remove');
await button('Remove', machineRegion(M)).click();
let ask = page.getByRole('alertdialog');
await ask.waitFor({ timeout: 5000 });
check((await ask.innerText()).includes('No build runs on it'), 'Remove asks first, saying nothing builds there');
await ask.getByRole('button', { name: 'Keep the machine' }).click();
await page.waitForTimeout(600);
check((await row(M).count()) === 1, 'Keep the machine: it stays');
await button('Remove', machineRegion(M)).click();
await confirmAsk();
check(!!(await toastSays(`Removed ${M}`)), 'removed: said in a toast');
check(!!(await until(async () => (await row(M).count()) === 0)), 'removed: its row is gone');

// ================================================================ Onboarding keys
const O = '/settings/onboarding';
const K = `${PREFIX}-e2e-key`;
const keyRow = (name) =>
  inPage()
    .locator('tr[data-key]')
    .filter({ has: page.getByRole('button', { name, exact: true }) });
const keyRegion = (name) => inPage().getByRole('region', { name: `The key ${name}` });

console.log('7 onboarding keys: none yet');
await go(page, O);
check((await inPage().getByText('No onboarding key yet', { exact: true }).count()) === 1, 'none yet: the list says so');
check((await inPage().getByText('How a server joins', { exact: true }).count()) === 1, 'how a server joins');
await shootAll('onboarding', 'empty', O);

console.log('8 New onboarding key');
await button('New onboarding key').click();
dialog = page.getByRole('dialog');
await dialog.waitFor({ timeout: 5000 });
await dialog.getByRole('textbox', { name: 'Name', exact: true }).fill(K);
await dialog.getByRole('combobox', { name: 'Works for' }).click();
await page.getByRole('option', { name: 'A week' }).click();
const servers = await api('ListServers');
await dialog.getByRole('combobox', { name: 'New servers copy' }).click();
await page.getByRole('option', { name: servers[0].name, exact: true }).click();
await dialog.getByRole('textbox', { name: 'New tag' }).fill(`${PREFIX}-tag`);
await dialog.getByRole('textbox', { name: 'New tag' }).press('Enter');
check(
  !!(await until(async () => (await dialog.locator(`button[data-tag="${PREFIX}-tag"][aria-pressed=true]`).count()) === 1)),
  'a new tag is made and chosen',
);
await dialog.getByRole('switch', { name: 'Privileged' }).click();
await button('Create key', dialog).click();
const made = page.getByRole('dialog').filter({ hasText: `${K} is ready` });
check(!!(await until(async () => (await made.count()) === 1)), 'made: the key is shown once');
const secret = await made.getByRole('textbox', { name: 'Onboarding key' }).inputValue();
check(/^ob[0-9a-f]{12}\.\S+$/.test(secret), 'made: the key');
const command = () => made.getByLabel('docker run command').innerText();
let cmd = await command();
check(
  cmd.includes(`VIGIL_ONBOARDING_KEY=${secret}`) && cmd.includes('VIGIL_CONNECT_AS=my-server'),
  'the command carries the key and my-server',
);
check(cmd.includes(`VIGIL_CORE_PUBLIC_KEYS=${coreInfo.public_key}`), 'the command pins Core’s key');
check(cmd.includes(coreInfo.agent_image ?? `vigil-agent:${coreInfo.version}`), `the command names the agent at Core’s version`);
check(
  cmd.includes('-v /etc/vigil:/etc/vigil') && /VIGIL_CORE_ADDRESS=ws:\/\//.test(cmd),
  'the command is Connect a server’s (its folder, Core’s ws address)',
);
await made.getByRole('textbox', { name: "The server's name" }).fill(`${PREFIX}-srv`);
cmd = await command();
check(cmd.includes(`VIGIL_CONNECT_AS=${PREFIX}-srv`), 'the name follows the field');
await made.getByRole('button', { name: 'Copy the command' }).click();
check(!!(await until(async () => (await page.evaluate(() => navigator.clipboard.readText())) === cmd, 5000)), 'Copy the command copies it');
await made.getByRole('button', { name: 'Done' }).click();
check(!!(await until(async () => (await page.getByRole('dialog').count()) === 0)), 'Done closes it');
check((await page.content()).includes(secret) === false, 'closed: the key is nowhere on the page');
const created = (await api('ListOnboardingKeys')).find((k) => k.name === K);
check(
  !!created &&
    created.privileged &&
    created.copy_settings_of === servers[0].id &&
    created.tags.length === 1 &&
    Math.abs(created.expires - Date.now() - 7 * 86400000) < 120000,
  'Core keeps what the dialog said (a week, the server to copy, the tag, privileged)',
);
await shootAll('onboarding', 'dialog-new', O, async (p) => {
  await pageButton(p, 'New onboarding key', 'Neuer Onboarding-Key').click();
  await p.getByRole('dialog').waitFor({ timeout: 5000 });
});
await shootAll('onboarding', 'dialog-made', O, async (p) => {
  await pageButton(p, 'New onboarding key', 'Neuer Onboarding-Key').click();
  const d = p.getByRole('dialog');
  await d.waitFor({ timeout: 5000 });
  await d.getByRole('textbox').first().fill(`${PREFIX}-shot`);
  await d.locator('[data-slot=dialog-footer] button').last().click();
  await p
    .getByRole('dialog')
    .getByLabel(/docker.run/)
    .waitFor({ timeout: 8000 });
});
// the keys the frames made go again
for (const k of await api('ListOnboardingKeys')) if (k.name === `${PREFIX}-shot`) await api('DeleteOnboardingKey', { id: k.id });

console.log('9 the key, open; Works off and on');
await keyRow(K).getByRole('button', { name: K }).click();
check(!!(await until(async () => page.url().includes(`item=${created.id}`))), 'open: under its row (?item=)');
region = keyRegion(K);
const facts = await region.innerText();
check(facts.includes('Yes: may re-key a server with the same name'), 'open: privileged');
check(facts.includes(servers[0].name) && facts.includes(`${PREFIX}-tag`), 'open: the server to copy and the tag');
check((await keyRow(K).getByText('Privileged').count()) === 1, 'the row says privileged');
const works = region.getByRole('switch', { name: `${K} works` });
check((await works.getAttribute('aria-checked')) === 'true', 'Works: on');
await works.click();
check(!!(await toastSays(`${K} no longer works`)), 'Works off: said in a toast');
check(!!(await until(async () => (await keyRow(K).getByText('Off', { exact: true }).count()) === 1)), 'Works off: the row says Off');
check((await api('ListOnboardingKeys')).find((k) => k.id === created.id)?.enabled === false, 'Works off: Core has it off');
await shootAll('onboarding', 'item', `${O}?item=${created.id}`);
await keyRegion(K)
  .getByRole('switch', { name: `${K} works` })
  .click();
check(!!(await toastSays(`${K} works again`)), 'Works on: said in a toast');
check(!!(await until(async () => (await keyRow(K).getByText('Off', { exact: true }).count()) === 0)), 'Works on: the row is plain again');

console.log('10 a key made elsewhere');
await api('CreateOnboardingKey', { name: `${PREFIX}-live` });
check(!!(await until(async () => (await keyRow(`${PREFIX}-live`).count()) === 1, 10000)), 'a key made elsewhere comes in without a reload');

console.log('11 an agent joins with a key');
let agent = null;
if (existsSync(AGENT)) {
  const root = `/tmp/${PREFIX}-agent-root`;
  rmSync(root, { recursive: true, force: true });
  agent = spawn(AGENT, [], {
    env: {
      PATH: process.env.PATH,
      VIGIL_ROOT_DIR: root,
      VIGIL_PORT: '0',
      VIGIL_DOCKER: 'off',
      VIGIL_CORE_ADDRESS: base.replace(/^http/, 'ws'),
      VIGIL_ONBOARDING_KEY: secret,
      VIGIL_CONNECT_AS: `${PREFIX}-srv`,
      VIGIL_CORE_PUBLIC_KEYS: coreInfo.public_key,
    },
    stdio: 'ignore',
  });
  const srv = await until(async () => (await api('ListServers')).find((s) => s.name === `${PREFIX}-srv`), 30000, 500);
  check(!!srv, 'the agent added its server');
  check(
    !!(await until(async () => (await keyRow(K).innerText()).includes('1 server added'), 15000)),
    'the key’s row counts it without a reload',
  );
  check(
    (await inPage()
      .getByRole('link', { name: `${PREFIX}-srv` })
      .first()
      .getAttribute('href')) === `/servers/${srv?.id}`,
    'Added by keys: the server, linked',
  );
  await keyRow(K).getByRole('button', { name: K }).click();
  if (!page.url().includes(`item=${created.id}`)) await keyRow(K).getByRole('button', { name: K }).click();
  check(
    !!(await until(
      async () =>
        (await keyRegion(K)
          .getByRole('link', { name: `${PREFIX}-srv` })
          .count()) === 1,
    )),
    'open: Servers it added, linked',
  );
  await shootAll('onboarding', 'item-joined', `${O}?item=${created.id}`);
  agent.kill();
  await new Promise((r) => (agent.exitCode !== null ? r() : agent.once('exit', r)));
  if (srv) await api('DeleteServer', { server: srv.id }).catch((e) => console.log(`  (left ${PREFIX}-srv: ${e.message})`));
  rmSync(root, { recursive: true, force: true });
} else console.log(`  skipped: no agent at ${AGENT} (npm run agent:go)`);
await shootAll('onboarding', 'items', O);

console.log('12 Delete key');
await go(page, `${O}?item=${created.id}`);
await button('Delete key', keyRegion(K)).click();
ask = page.getByRole('alertdialog');
await ask.waitFor({ timeout: 5000 });
check((await ask.innerText()).includes('Servers it added stay'), 'Delete asks first, saying servers stay');
await ask.getByRole('button', { name: 'Keep the key' }).click();
await page.waitForTimeout(600);
check((await keyRow(K).count()) === 1, 'Keep the key: it stays');
await button('Delete key', keyRegion(K)).click();
await confirmAsk();
check(!!(await toastSays(`Deleted ${K}`)), 'deleted: said in a toast');
check(!!(await until(async () => (await keyRow(K).count()) === 0)), 'deleted: its row is gone');
check(!(await api('ListOnboardingKeys')).some((k) => k.id === created.id), 'deleted: Core has it no more');

// ================================================================ both
console.log('13 the language live; not an admin');
for (const [path, de, en] of [
  [B, 'Build-Maschinen', 'Build machines'],
  [O, 'Onboarding-Keys', 'Onboarding keys'],
]) {
  await go(page, path);
  for (const [radio, title] of [
    ['Deutsch', de],
    ['English', en],
  ]) {
    await page.locator('aside, [data-slot=page-shell]').locator('[data-slot=popover-trigger]').filter({ hasText: 'admin' }).first().click();
    await page.waitForTimeout(600);
    await page.getByRole('radio', { name: radio }).click();
    await page.waitForTimeout(1200);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(600);
    const h1 = (await inPage().locator('h1').first().innerText()).trim();
    check(h1.startsWith(title), `${path}: switched live to ${radio}: ${h1}`);
  }
}
await api('SetUserLanguage', { language: 'en' });
const viewer = `${PREFIX}-viewer`;
await api('CreateLocalUser', { username: viewer, password: 'Night-watch-42-long' }).catch(() => {});
const { ctx: vctx, page: vpage } = await open({ user: viewer, password: 'Night-watch-42-long', who: 'viewer' });
for (const [path, act] of [
  [B, 'New build machine'],
  [O, 'New onboarding key'],
]) {
  await go(vpage, path);
  check((await vpage.locator(PAGE).getByText('Only admins can see this').count()) === 1, `${path}, not an admin: told it is for admins`);
  check((await vpage.locator(PAGE).getByRole('button', { name: act }).count()) === 0, `${path}, not an admin: nothing to press`);
}
await vctx.close();
const users = await api('ListUsers');
const v = (users.users ?? users).find((u) => u.username === viewer);
if (v) await api('DeleteUser', { user: v.id, force: true }).catch((e) => console.log(`  (left ${viewer}: ${e.message})`));

console.log('14 Core not answering');
expected = /ListBuildMachines|ListOnboardingKeys|ERR_CONNECTION_REFUSED/;
for (const [path, call, none] of [
  [B, 'ListBuildMachines', 'No build machine yet'],
  [O, 'ListOnboardingKeys', 'No onboarding key yet'],
]) {
  await page.route(`**/api/v1/${call}`, (r) => r.abort('connectionrefused'));
  await go(page, path, 2000);
  const again = inPage().getByRole('button', { name: 'Try again' }).first();
  check((await again.count()) === 1, `${call} unanswered: the list says so, with Try again`);
  check((await inPage().getByText(none).count()) === 0, `${call} unanswered: never "none yet"`);
  await page.unroute(`**/api/v1/${call}`);
  await again.click();
  check(
    !!(await until(async () => (await inPage().getByRole('button', { name: 'Try again' }).count()) === 0, 10000)),
    `${call}: Try again reads it`,
  );
}
expected = null;

// ---------------------------------------------------------------- leave the Core as it was
await clean();
await browser.close();
const CALLS = [
  'ListBuildMachines',
  'CreateBuildMachine',
  'UpdateBuildMachine',
  'TestBuildMachine',
  'DeleteBuildMachine',
  'ListOnboardingKeys',
  'CreateOnboardingKey',
  'UpdateOnboardingKey',
  'DeleteOnboardingKey',
  'GetCoreInfo',
  'ListActivity',
  'ListTags',
  'CreateTag',
];
const missing = CALLS.filter((x) => !called.has(x));
check(!missing.length, `the pages made every call they are for (${missing.length ? `missing ${missing.join(', ')}` : CALLS.length})`);
check(errors.length === 0, `no console errors or failed requests (${[...new Set(errors)].slice(0, 6).join(' | ')})`);
console.log(`frames in ${out}`);
console.log(failures.length ? `\n${failures.length} failed` : '\nall passed');
process.exit(failures.length ? 1 : 0);
