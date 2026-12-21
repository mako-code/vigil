// Sandboxes, end to end in the real UI against a real Core whose server runs microsandbox for real (a Vigil agent on a
// Mac with Apple Silicon, or a Linux host with /dev/kvm), checked through the API and the DOM.
//
//   node e2e/sandbox-check.mjs [ui] [core] [server]          prints PASS/FAIL per check
//
// It makes, drives and removes sandboxes named vigil-test-* only (never touches any other), and records a video of
// the dark run. Frames (both themes) and the video go to e2e/.artifacts/shots/sandbox.
//
// How it was run (2026-11-18, msb 0.7.11 on an M-series Mac):
//   VIGIL_MSB_BIN=/opt/none DOCKER_HOST=tcp://127.0.0.1:23750 VIGIL_DATA_DIR=/tmp/vigil-msb-core VIGIL_PORT=9131 node packages/core/src/main.ts
//   DOCKER_HOST=tcp://127.0.0.1:23750 VIGIL_ROOT_DIR=/tmp/vigil-msb-agent VIGIL_PORT=8131 VIGIL_BIND=127.0.0.1 agent/bin/vigil-agent
//   CreateServer { name: 'mac', config: { address: 'ws://127.0.0.1:8131' } }, then this script with server "mac".
//
// With the stand-in msb (packages/core/test/fake-msb.ts, as CLAUDE.md prescribes: VIGIL_MSB_BIN=<its msb> and
// VIGIL_MSB_HYPERVISOR=assume for Core, the same VIGIL_MSB_BIN for this script, server "local"), a command runs on this
// machine rather than in a Linux guest: its output says this host's kernel (hello-from-Darwin on a Mac) and there is no
// /etc/alpine-release, so those two expectations follow the stand-in.
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { signInPage } from './sign-in-form.mjs';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, renameSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { vigil } from './api.mjs';

const UI = process.argv[2] ?? 'http://127.0.0.1:9131';
const CORE = process.argv[3] ?? UI;
const SERVER = process.argv[4] ?? 'mac';
const NAME = 'vigil-test-e2e';
const HAND = 'vigil-test-handmade';
const SECRET = 'e2e-sandbox-secret-5150';
const SHOTS = join(fileURLToPath(new URL('.', import.meta.url)), '.artifacts', 'shots', 'sandbox');
mkdirSync(SHOTS, { recursive: true });
const MSB = process.env.VIGIL_MSB_BIN || join(homedir(), '.microsandbox', 'bin', 'msb');
/** the stand-in keeps its sandboxes in a state.json beside its msb; a real msb boots a Linux guest */
const STAND_IN = existsSync(join(dirname(MSB), 'state.json'));
const HELLO = STAND_IN ? /hello-from-\w+/ : /hello-from-Linux/;

const admin = await vigil(CORE, 'admin', 'vigil-admin-pw');
const results = [];
const check = (what, ok, detail = '') => {
  results.push({ what, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}${detail ? `  (${detail})` : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 30_000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn().catch(() => undefined);
    if (v) return v;
    if (Date.now() > end) return v;
    await sleep(300);
  }
}
const listed = async () => (await admin.read('ListSandboxes')).find((x) => x.name === NAME);
/** msb's own listing on this machine (only to check what Vigil did; nothing is changed through it but our own) */
const msbNames = () => {
  try {
    return JSON.parse(execFileSync(MSB, ['ls', '--format', 'json'], { encoding: 'utf8' })).map((x) => x.name);
  } catch {
    return null;
  }
};

// ------------------------------------------------------------------ before: nothing of ours left from a run before
for (const x of (await admin.read('ListSandboxes')).filter((x) => x.name.startsWith('vigil-test-')))
  await admin.write('DeleteSandbox', { sandbox: x.id }).catch(() => {});
if (msbNames()?.includes(HAND)) execFileSync(MSB, ['rm', '--force', HAND], { stdio: 'ignore' });
await admin.write('CreateSecret', { name: 'E2E_SANDBOX_SECRET', value: SECRET, is_secret: true }).catch(() => {});
const server = (await admin.read('ListServers')).find((s) => s.name === SERVER);
const where = (await admin.read('ListMicrosandboxServers')).find((s) => s.name === SERVER);
check(
  `${SERVER} runs microsandbox`,
  !!where?.available,
  where ? `msb ${where.version} on ${where.platform} ${where.arch}${where.reason ? `: ${where.reason}` : ''}` : 'no such server',
);
if (!where?.available) process.exit(1);

const browser = await chromium.launch();
const errors = [];
const ctx = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  colorScheme: 'dark',
  deviceScaleFactor: 2,
  recordVideo: { dir: SHOTS, size: { width: 1440, height: 900 } },
});
const page = await ctx.newPage();
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(UI);
await signInPage(page, 'admin', 'vigil-admin-pw', { timeout: 20_000 });
const nav = async (p, wait = 1500) => {
  await page.evaluate((p) => {
    history.pushState({}, '', p);
    dispatchEvent(new PopStateEvent('popstate'));
  }, p);
  await page.waitForTimeout(wait);
};
const P = '[data-page-slot]';
/** the page's header (Etro's PageHeader: its title, state and actions) */
const HEAD = `${P} [data-page-part="0"]`;
/** the creation flow's open step (Etro's step-form) and its Continue (the last step's names the outcome) */
const openStep = () => page.locator(`${P} [data-slot=step-form-step][aria-current=step]`);
const cont = async () => {
  await openStep().locator('[data-slot=step-form-continue]').click();
  await page.waitForTimeout(700);
};
const text = () =>
  page
    .locator(P)
    .innerText()
    .catch(() => '');
const shot = (name) => page.screenshot({ path: join(SHOTS, `${name}-dark.png`) });
const tab = async (label) => {
  await page
    .locator(`${P} [role=tab]`, { hasText: new RegExp(`^${label}`) })
    .first()
    .click();
  await page.waitForTimeout(900);
};

// ------------------------------------------------------------------ the list, the new-sandbox flow
await nav('/sandboxes');
await shot('01-list-empty');
// a list's main action sits in its header, found by its words; an empty list boots one at once instead, and its More
// settings opens the flow with the server and image it picked (at the size): the steps are walked from the first
const newSandbox = page.locator(`${HEAD} :is(a, button)`, { hasText: /New sandbox/ }).first();
const fromEmpty = !(await newSandbox.count());
if (!fromEmpty) await newSandbox.click();
else
  await page
    .locator(`${P} a`, { hasText: /More settings/ })
    .first()
    .click();
await page.waitForURL(/\/sandboxes\/new/);
await page.waitForTimeout(1500);
check('the new-sandbox flow opens', (await text()).includes('New sandbox'));
if (fromEmpty) {
  check('More settings carries the image it picked', /alpine/.test(await page.locator(`${P} [data-slot=flow-summary]`).innerText()));
  // a fresh load: the flow on the page keeps its step across an address it pushes itself
  await page.goto(new URL('/sandboxes/new', UI).href);
  await openStep().waitFor({ timeout: 15000 });
  await page.waitForTimeout(1200);
}
await openStep()
  .getByText(SERVER, { exact: true })
  .first()
  .click()
  .catch(() => {});
await shot('02-new-server');
// each server that cannot run sandboxes says why on its card, in the line under its name ("Not connected", what msb lacks)
const unable = (await admin.read('ListMicrosandboxServers')).filter((x) => !x.available);
const stepLines = (await openStep().innerText()).split('\n').map((l) => l.trim());
const unsaid = unable.filter((x) => {
  const at = stepLines.indexOf(x.name);
  return at < 0 || !stepLines[at + 1] || unable.some((y) => y.name === stepLines[at + 1]);
});
check(
  'servers that cannot run sandboxes say why',
  !unsaid.length,
  unable.map((x) => `${x.name}: ${stepLines[stepLines.indexOf(x.name) + 1] ?? '—'}`).join('; ') || 'every server can',
);
await cont();
await shot('03-new-image');
await cont();
await shot('04-new-size');
await cont();
await openStep().getByLabel('Name', { exact: true }).first().fill(NAME);
// Ports sit behind the last step's "Command, ports and internet access" fold
if (
  !(await openStep()
    .getByLabel('Ports', { exact: true })
    .isVisible()
    .catch(() => false))
) {
  await openStep()
    .getByRole('button', { name: /Command, ports and internet access/ })
    .first()
    .click();
  await page.waitForTimeout(600);
}
await openStep().getByLabel('Ports', { exact: true }).fill('18091:8000');
await shot('05-new-review');
const t0 = Date.now();
await openStep().locator('[data-slot=step-form-continue]').click();
const landed = await until(async () => /\/sandboxes\/[0-9a-f]{12,}/.test(page.url()) && (await listed())?.state === 'Running', 90_000);
check('Create and deploy boots the microVM and hands over to its page', !!landed, `${((Date.now() - t0) / 1000).toFixed(1)} s`);
check('msb lists it', !!msbNames()?.includes(NAME));
const sb = await listed();
await page.waitForTimeout(2500);
await shot('06-page-overview');
check('the header says Running', !!(await until(async () => (await page.locator(HEAD).first().innerText()).includes('Running'), 15_000)));
check('live load on the overview', !!(await until(async () => /Load/.test(await text()) && /of its \d+ vCPU/.test(await text()), 15_000)));
check('a loopback port is shown, not linked', (await text()).includes('127.0.0.1:18091'));

// ------------------------------------------------------------------ a secret in its environment, a command run in it
await admin.write('UpdateSandbox', { sandbox: sb.id, config: { environment: `GREETING=hello\nTOKEN=\${{ secrets.E2E_SANDBOX_SECRET }}` } });
const re = await admin.run('DeploySandbox', { sandbox: sb.id });
check(
  'Redeploy replaces it with its new environment',
  re.success && /--replace/.test(JSON.stringify(re.logs)) && !JSON.stringify(re).includes(SECRET),
);
await until(async () => (await listed())?.state === 'Running');
await tab('Run');
await page.locator(`${P} .cm-content`).first().click();
await page.keyboard.type(`echo hello-from-$(uname -s); ${STAND_IN ? '' : 'cat /etc/alpine-release; '}echo "token=$TOKEN"`);
await page.locator(P).getByRole('button', { name: 'Run', exact: true }).click();
const out = await until(async () => HELLO.test(await text()) && /token=«secret»/.test(await text()), 30_000);
check('Run: the command runs in the microVM, its output streamed into the page', !!out);
check('Run: the secret comes back hidden', !(await text()).includes(SECRET));
await page.waitForTimeout(800);
await shot('07-run');
const fail = await admin.run('RunSandboxCommand', { sandbox: sb.id, command: 'echo before; exit 7' });
check('a failing command is a failed run with its exit code', !fail.success && fail.logs.some((l) => /exit 7/.test(l.stage)));

// ------------------------------------------------------------------ logs, terminal
await tab('Logs');
const logged = await until(async () => HELLO.test(await text()), 20_000);
check('Logs: followed live, the commands’ output in them', !!logged);
await admin.run('RunSandboxCommand', { sandbox: sb.id, command: 'echo arrived-while-watching' });
check('Logs: a new line arrives while watching', !!(await until(async () => /arrived-while-watching/.test(await text()), 20_000)));
check('Logs: no secret', !(await text()).includes(SECRET));
await shot('08-logs');
await tab('Terminal');
await page.waitForTimeout(2500);
await page.locator(`${P} .xterm`).first().click();
await page.keyboard.type('echo term-$((6*7)); cat /etc/os-release | head -1\n');
const term = await until(
  async () =>
    /term-42/.test(
      await page
        .locator(`${P} .xterm-rows`)
        .innerText()
        .catch(() => ''),
    ),
  20_000,
);
check('Terminal: a shell in the microVM (msb exec -t)', !!term);
await page.waitForTimeout(600);
await shot('09-terminal');

// ------------------------------------------------------------------ the server's Sandboxes tab, an unmanaged one
execFileSync(MSB, ['create', '--name', HAND, '-m', '256M', 'alpine'], { stdio: 'ignore' });
await nav(`/servers/${server.id}?tab=sandboxes`, 2500);
const both = await until(async () => (await text()).includes(HAND) && (await text()).includes(NAME), 20_000);
check('The server lists its sandboxes: ours, and one made by hand as unmanaged', !!both && /unmanaged/.test(await text()));
check('The server says msb’s version and hypervisor', /msb 0\.7\.\d+/.test(await text()));
await shot('10-server-sandboxes');
// the row flies into the sandbox's page
await page.locator(`${P} [data-morph-key="${sb.id}"]`).first().click();
await page.waitForTimeout(1800);
check('A managed row opens its sandbox', page.url().includes(`/sandboxes/${sb.id}`));

// ------------------------------------------------------------------ stop, start, restart, destroy from the header
await page.locator(HEAD).getByRole('button', { name: 'Stop', exact: true }).click();
// Stop asks first
await page
  .locator('[role=alertdialog]')
  .getByRole('button', { name: `Stop ${NAME}` })
  .click();
check('Stop', !!(await until(async () => (await listed())?.state === 'Stopped', 60_000)));
await page.waitForTimeout(1500);
await shot('11-stopped');
await page.locator(HEAD).getByRole('button', { name: 'Start', exact: true }).click();
check('Start', !!(await until(async () => (await listed())?.state === 'Running', 60_000)));
await page.waitForTimeout(1500);
await page.locator(HEAD).getByRole('button', { name: 'Restart', exact: true }).click();
const restarted = await until(
  async () =>
    (await admin.read('ListActivity', { target: { type: 'Sandbox', id: sb.id }, limit: 5 })).find(
      (u) => u.operation === 'RestartSandbox' && u.status === 'Complete',
    ),
  60_000,
);
check('Restart', !!restarted?.success && (await listed())?.state === 'Running');
await page.waitForTimeout(1500);
await tab('Settings');
await shot('12-settings');
await tab('Runs');
await shot('13-runs');
check(
  'No SandboxStopped alert for stops Vigil asked for',
  !(await admin.read('ListAlerts', { limit: 200 })).some((a) => a.type === 'SandboxStopped' && a.target.id === sb.id),
);
// Destroy is in More, set apart, and asks first
await page.locator(HEAD).getByRole('button', { name: 'More' }).click();
await page.getByRole('menuitem', { name: 'Destroy' }).click();
await page.waitForTimeout(700);
await shot('14-destroy-confirm');
await page.locator('[role=alertdialog]').getByRole('button', { name: 'Destroy', exact: true }).click();
check(
  'Destroy (asked first) removes the microVM',
  !!(await until(async () => (await listed())?.state === 'NotDeployed' && !msbNames()?.includes(NAME), 60_000)),
);
await page.waitForTimeout(1500);
await shot('15-destroyed');
check('The hand-made sandbox is untouched', !!msbNames()?.includes(HAND));

// ------------------------------------------------------------------ light theme: the same places
const lctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light', deviceScaleFactor: 2 });
const lp = await lctx.newPage();
lp.on('pageerror', (e) => errors.push(`light: ${e.message}`));
await lp.goto(UI);
await signInPage(lp, 'admin', 'vigil-admin-pw', { timeout: 20_000 });
assert: {
  const deploy = await admin.run('DeploySandbox', { sandbox: sb.id });
  if (!deploy.success) break assert;
  const lnav = async (p, wait = 2500) => {
    await lp.evaluate((p) => {
      history.pushState({}, '', p);
      dispatchEvent(new PopStateEvent('popstate'));
    }, p);
    await lp.waitForTimeout(wait);
  };
  for (const [name, path] of [
    ['list', '/sandboxes'],
    ['page-overview', `/sandboxes/${sb.id}`],
    ['run', `/sandboxes/${sb.id}?tab=run`],
    ['logs', `/sandboxes/${sb.id}?tab=logs`],
    ['terminal', `/sandboxes/${sb.id}?tab=terminal`],
    ['settings', `/sandboxes/${sb.id}?tab=settings`],
    ['server-sandboxes', `/servers/${server.id}?tab=sandboxes`],
    ['new', `/sandboxes/new?server=${server.id}`],
  ]) {
    await lnav(path, name === 'page-overview' ? 4000 : 2500);
    await lp.screenshot({ path: join(SHOTS, `${name}-light.png`) });
  }
  await nav('/sandboxes', 2500);
  await shot('16-list');
}
await lctx.close();

// ------------------------------------------------------------------ after: ours removed
await admin.write('DeleteSandbox', { sandbox: sb.id });
check('Deleting the resource removes its microVM', !!(await until(async () => !msbNames()?.includes(NAME), 30_000)));
execFileSync(MSB, ['rm', '--force', HAND], { stdio: 'ignore' });
check('Nothing named vigil-test-* is left in msb', !(msbNames() ?? []).some((n) => n.startsWith('vigil-test-')));
const video = page.video();
await ctx.close();
if (video) {
  const p = await video.path();
  if (existsSync(p)) renameSync(p, join(SHOTS, 'sandbox-flow-dark.webm'));
}
await browser.close();
for (const f of readdirSync(SHOTS)) if (/^[0-9a-f]{32}\.webm$/.test(f)) console.log('stray video', f);
console.log(errors.length ? `page errors:\n${[...new Set(errors)].join('\n')}` : 'no page errors');
console.log(`${results.filter((r) => r.ok).length}/${results.length} passed · frames and video in ${SHOTS}`);
process.exit(results.every((r) => r.ok) && !errors.length ? 0 : 1);
