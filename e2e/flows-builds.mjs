#!/usr/bin/env node
// Builds against a running Core (e2e/README.md), signed in as admin / vigil-admin-pw: the Builds list
// (with its link to Settings › Build machines), New build from a repository on a git host of its own on loopback
// (packages/core/test/git-http.ts) through to the build's first run and its page, Build pressed on the page and its run
// followed to done with no reload, every tab of the page, a refusal from Core said in Core's words (a commit the git
// host will not take), the page in German (and the language switched live on it), with no console error and no failed
// request. Removes what it made: the build, its images on the server, its git host. Frames go to the folder given
// (default e2e/.artifacts/flows-builds).
// The Core must run on this machine (its agent clones from 127.0.0.1) with an image the Dockerfile builds FROM:
// busybox:1.37, which `npm test` pulls into the dind (packages/core/test/images.ts).
//   node e2e/flows-builds.mjs <core> [<out dir>]
import { fileURLToPath } from 'node:url';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { gitHost } from '../packages/core/test/git-http.ts';
import { vigil } from './api.mjs';

const core = process.argv[2] ?? 'http://127.0.0.1:8583';
const out = process.argv[3] ?? fileURLToPath(new URL('.artifacts/flows-builds', import.meta.url));
mkdirSync(out, { recursive: true });
const failures = [];
const check = (ok, what) => {
  console.log(ok ? '  ok  ' : '  FAIL', what);
  if (!ok) failures.push(what);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tag = Date.now().toString(36).slice(-5);
const name = `flows-builds-e2e-${tag}`;

// the repository New build reads: a Dockerfile at its top and another in web/
const host = await gitHost();
host.repo(`flows-builds/site-${tag}`, {
  main: {
    Dockerfile: 'FROM busybox:1.37\nARG GREETING=hello\nRUN echo "$GREETING" > /greeting\nCMD ["sh", "-c", "cat /greeting; sleep 3600"]\n',
    'web/Dockerfile': 'FROM busybox:1.37\nCMD ["sh", "-c", "echo web; sleep 3600"]\n',
  },
});
const address = `http://127.0.0.1:${host.port}/flows-builds/site-${tag}.git`;

const v = await vigil(core, 'admin', 'vigil-admin-pw');
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
await ctx.addInitScript(() => {
  try {
    if (!localStorage.getItem('vigil:theme')) localStorage.setItem('vigil:theme', 'light');
  } catch {}
});
check((await ctx.request.post(`${core}/auth/login`, { data: { username: 'admin', password: 'vigil-admin-pw' } })).ok(), 'signed in');
await ctx.request.post(`${core}/api/v1/SetUserLanguage`, { data: { language: 'en' } });
const page = await ctx.newPage();
const errors = [];
// the refused commit's 400 is said in the console too: that one is asked for
page.on('console', (m) => m.type() === 'error' && !/WriteBuildFile/.test(m.location()?.url ?? '') && errors.push(m.text()));
page.on('pageerror', (e) => errors.push(String(e)));
page.on('requestfailed', (r) => !/\/ws$/.test(r.url()) && errors.push(`failed ${r.url()} ${r.failure()?.errorText}`));
// a refusal the script asks for (the commit) answers 400: anything else at 400 or over is an error
const refusals = [];
page.on('response', (r) => {
  if (r.status() < 400) return;
  if (/WriteBuildFile/.test(r.url())) refusals.push(r.status());
  else errors.push(`${r.status()} ${r.url()}`);
});
const shot = (n) => page.screenshot({ path: join(out, `${n}.png`) });
const settle = (ms = 800) => page.waitForTimeout(ms);
const pane = page.locator('[data-page-slot]');
let buildId = '';

try {
  // ---------------------------------------------------------------- the list
  await page.goto(`${core}/builds`);
  await pane.getByRole('heading', { name: 'Builds' }).first().waitFor({ timeout: 15000 });
  await settle();
  check(await pane.locator('a[href="/settings/builds"]').first().isVisible(), 'the list links to Settings › Build machines');
  await shot('builds-list-en-light');

  // ---------------------------------------------------------------- New build
  // a list with builds has New build in its header; an empty one starts from its first-run card instead
  const newBuild = pane.getByRole('button', { name: 'New build' }).first();
  if (await newBuild.isVisible()) await newBuild.click();
  else await pane.getByText('From a git address', { exact: true }).first().click();
  await page.waitForURL(/\/builds\/new/);
  await pane.getByRole('heading', { name: 'New build' }).first().waitFor({ timeout: 15000 });
  await settle();
  await shot('builds-new-en-light');
  // pressed with nothing chosen: the button refuses at the step that wants something, never drawn disabled
  const search = pane.getByPlaceholder(/paste an address/i).first();
  await search.fill(address);
  await search.press('Enter');
  await pane.locator('[data-slot=flow-choice][data-value="Dockerfile"]').waitFor({ timeout: 30000 });
  check(
    await pane.locator('[data-slot=flow-choice][data-value="web/Dockerfile"]').isVisible(),
    'the repository is read: both Dockerfiles are offered',
  );
  await pane.getByRole('textbox', { name: 'Name' }).fill(name);
  await settle(400);
  await shot('builds-new-source-en-light');
  await pane.getByRole('button', { name: 'Continue' }).first().click();
  await settle();
  // Runs on: the local server is chosen already
  check(await pane.locator('[data-slot=flow-choice] [data-checked]').first().isVisible(), 'Runs on has a place chosen');
  await pane.getByRole('button', { name: 'Continue' }).first().click();
  await settle();
  await shot('builds-new-image-en-light');
  const summary = (await pane.locator('[data-slot=flow-summary]').innerText()).replace(/\s+/g, ' ');
  check(summary.includes(name) && summary.includes('docker build -f Dockerfile'), `the new build is summed up (${summary.slice(0, 160)})`);
  await pane.getByRole('button', { name: 'Create and build' }).first().click();
  await pane.locator('[data-slot=flow-run]').waitFor({ timeout: 15000 });
  await settle(1500);
  await shot('builds-new-running-en-light');
  // the build runs in place of the steps, then its page opens
  await page.waitForURL(/\/builds\/[0-9a-f]{24}/, { timeout: 300_000 });
  buildId = page.url().match(/\/builds\/([0-9a-f]{24})/)[1];
  check(true, `New build made ${name} and built it, then opened its page`);
  await pane.locator(`[data-morph-target][data-morph-key="${buildId}"]`).waitFor({ timeout: 15000 });
  await settle(1500);
  const first = (await v.read('ListBuildVersions', { build: buildId })).length;
  check(first === 1, `its first build made a version (${first})`);

  // ---------------------------------------------------------------- Build, from the page
  await shot('build-overview-en-light');
  const header = pane.locator('[data-page-part="0"]').first();
  await header.getByRole('button', { name: 'Build', exact: true }).click();
  // the state follows the run over the socket: Building (a working mark), then OK again, with no reload
  const state = () =>
    header
      .locator('[data-slot=status-mark]')
      .first()
      .getAttribute('data-status')
      .catch(() => '');
  const seen = [];
  for (let i = 0; i < 240; i++) {
    const s = await state();
    if (seen.at(-1) !== s) seen.push(s);
    if (seen.length > 1 && s === 'healthy') break;
    await sleep(500);
  }
  check(
    seen.some((x) => x !== 'healthy'),
    `the header said Building while it built (${seen.join(' → ')})`,
  );
  check((await state()) === 'healthy', 'and OK once it was built');
  await settle(1500);
  await shot('build-overview-built-en-light');

  // ---------------------------------------------------------------- the header's other actions
  // Deploy: the latest version to an app that runs it, or a new app of it
  await header.getByRole('button', { name: /^Deploy/ }).click();
  const deployItem = page.getByRole('menuitem', { name: /A new app of this version/ });
  await deployItem.waitFor({ timeout: 5000 });
  check(await page.getByText('Deploy 0.0.2 to').isVisible(), 'Deploy offers the latest version, 0.0.2');
  await page.keyboard.press('Escape');
  await settle(400);
  // More › Reload the Dockerfile reads it again from the repository (ReadBuildSource)
  const reread = page.waitForResponse((r) => /ReadBuildSource/.test(r.url()), { timeout: 30_000 });
  await header.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Reload the Dockerfile' }).click();
  check((await reread).ok(), 'More › Reload the Dockerfile reads it again');
  await settle(600);

  // ---------------------------------------------------------------- every tab
  const tabs = ['Overview', 'Dockerfile', 'Versions', 'Runs', 'Settings'];
  for (const label of tabs) {
    await pane.getByRole('tab', { name: new RegExp(`^${label}`) }).click();
    await settle(1200);
    await shot(`build-tab-${label.toLowerCase()}-en-light`);
    if (label === 'Versions') {
      const rows = await pane.locator('tbody tr').count();
      check(rows === 2, `Versions lists both versions (${rows})`);
      check((await pane.locator('[data-slot=digest-chip]').count()) === 2, 'each version shows its commit in a digest chip');
    }
    if (label === 'Runs') {
      await pane.locator('[data-slot=runs-view]').waitFor({ timeout: 10000 });
      const opened = await pane.locator('[data-slot=runs-view] button[data-key][aria-expanded=true]').count();
      check(opened === 1, 'the newest build is open with its log');
      const log = (await pane.locator('[data-slot=runs-view]').innerText()).replace(/\s+/g, ' ');
      check(/Build 0\.0\.2/.test(log) && /Build 0\.0\.1/.test(log), `both builds are listed by their versions (${log.slice(0, 160)})`);
    }
    if (label === 'Dockerfile') {
      const card = (await pane.innerText()).replace(/\s+/g, ' ');
      check(card.includes('GREETING') || card.includes('FROM busybox'), 'the Dockerfile is read from the repository');
    }
  }

  // ---------------------------------------------------------------- Settings saves
  await pane.getByRole('tab', { name: /^Settings/ }).click();
  await settle(1000);
  await pane.getByRole('textbox', { name: 'Extra image tag' }).fill('e2e');
  await page.locator('[data-slot=save-bar]').getByRole('button', { name: 'Save' }).click();
  await page.locator('[data-slot=save-bar][data-clean]').waitFor({ timeout: 15_000 });
  const saved = await v.read('GetBuild', { build: buildId });
  check(saved.config.image_tag === 'e2e', `Settings saves (extra tag ${saved.config.image_tag})`);
  await shot('build-settings-saved-en-light');

  // ---------------------------------------------------------------- a refusal, in Core's words
  // the git host takes no pushes: Commit is refused, and the save bar says Core's reason
  await pane.getByRole('tab', { name: /^Dockerfile/ }).click();
  await settle(1200);
  await pane.locator('.cm-content').first().click();
  await page.keyboard.press('End');
  await page.keyboard.type('\nLABEL e2e=yes');
  await settle(300);
  await page.locator('[data-slot=save-bar]').getByRole('button', { name: 'Commit' }).click();
  const bar = page.locator('[data-slot=save-bar] [role=alert]');
  await bar.waitFor({ timeout: 60_000 });
  const said = (await bar.innerText()).replace(/\s+/g, ' ');
  check(refusals.length > 0 && /Not saved/.test(said) && said.length > 20, `a refused commit says Core's reason (${said.slice(0, 160)})`);
  await shot('build-dockerfile-refused-en-light');
  await page.locator('[data-slot=save-bar]').getByRole('button', { name: 'Discard' }).click();
  await settle(400);

  // ---------------------------------------------------------------- German, live and fresh, on the dark theme
  await page.evaluate(() => localStorage.setItem('vigil:theme', 'dark'));
  await page.goto(`${core}/builds/${buildId}`);
  await pane.locator(`[data-morph-target][data-morph-key="${buildId}"]`).waitFor({ timeout: 15000 });
  await settle(1200);
  await page.getByRole('button', { name: /Your account$/ }).click();
  await settle(500);
  await page.getByRole('radio', { name: 'Deutsch' }).click();
  await page.waitForTimeout(1200);
  await page.keyboard.press('Escape');
  await settle();
  const deTabs = (await pane.getByRole('tab').allInnerTexts()).join('|');
  check(/Versionen/.test(deTabs) && /Einstellungen/.test(deTabs), `the page follows the language live (${deTabs})`);
  for (const [tab, n] of [
    ['', 'overview'],
    ['?tab=dockerfile', 'dockerfile'],
    ['?tab=versions', 'versions'],
    ['?tab=runs', 'runs'],
    ['?tab=settings', 'settings'],
  ]) {
    await page.goto(`${core}/builds/${buildId}${tab}`);
    await pane.locator(`[data-morph-target][data-morph-key="${buildId}"]`).waitFor({ timeout: 15000 });
    await settle(1500);
    await shot(`build-tab-${n}-de-dark`);
  }
  await page.goto(`${core}/builds`);
  await settle(1500);
  await shot('builds-list-de-dark');
  await page.goto(`${core}/builds/new`);
  await settle(1500);
  check((await pane.innerText()).includes('Neuer Build'), 'New build is in German');
  await shot('builds-new-de-dark');
} catch (e) {
  check(false, `the run went through (${e.message.split('\n')[0]})`);
  await shot('failed').catch(() => {});
} finally {
  await ctx.request.post(`${core}/api/v1/SetUserLanguage`, { data: { language: 'en' } });
  check(errors.length === 0, `no console error and no failed request${errors.length ? `: ${errors.slice(0, 5).join(' | ')}` : ''}`);
  // ---------------------------------------------------------------- what it made goes
  if (buildId) {
    const b = await v.read('GetBuild', { build: buildId }).catch(() => null);
    const image = b ? (await v.read('ListBuilds')).find((x) => x.id === buildId)?.info?.image : '';
    const server = b?.config?.server_id;
    await v.write('DeleteBuild', { build: buildId }).catch((e) => console.log(`  (delete: ${e.message.slice(0, 120)})`));
    if (server && image) {
      for (const img of await v.read('ListImages', { server }).catch(() => []))
        if (img.tags.some((x) => x.split(':')[0] === image))
          await v
            .run('DeleteImage', { server, image: img.id, force: true })
            .catch((e) => console.log(`  (image: ${e.message.slice(0, 120)})`));
    }
    const left = (await v.read('ListBuilds')).some((x) => x.id === buildId);
    check(!left, 'the build it made is gone');
  }
  await browser.close();
  await host.close();
}
console.log(failures.length ? `\n${failures.length} failed` : '\nall passed');
process.exit(failures.length ? 1 : 0);
