#!/usr/bin/env node
// Settings › Import against a running Core (e2e/README.md), signed in as admin / vigil-admin-pw, from the
// stand-ins of the tools (packages/core/test/fake-portainer.ts, fake-komodo.ts) on loopback: the four tools; Read with
// nothing typed says what is missing under each field; a self-signed Portainer shows its certificate's SHA-256
// fingerprint and is read once it is trusted, with a password asked under the rows that need one; Change on the first
// step ends that session; Komodo read, one row's choice changed to Skip (the count follows it), imported; the done step
// with its counts, the hand-over (the stand-in is told), the install command with an onboarding key, the YAML download;
// the language switched live; Finish, then "Imported before". It imports for real into that Core (its own data dir),
// and nothing is deployed: names carry the prefix sets-imp-. No console error and no failed request; the calls the old
// page made are made. Exits non-zero on a failure.
//   node e2e/settings-import.mjs <core> [<out dir>]
//   SHOTS=1 WIDTH=390 LANG_UI=de node e2e/settings-import.mjs <core> <out dir>   each step's frames, light and dark, at
//   that width (one width a run: crossing the desktop width draws the page anew, and its steps with it)
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { startFakeKomodo } from '../packages/core/test/fake-komodo.ts';
import { startFakePortainer } from '../packages/core/test/fake-portainer.ts';

const core = process.argv[2] ?? 'http://127.0.0.1:8498';
const out = process.argv[3] ?? fileURLToPath(new URL('.artifacts/settings-import', import.meta.url));
const lang = process.env.LANG_UI === 'de' ? 'de' : 'en';
const shots = !!process.env.SHOTS;
const width = Number(process.env.WIDTH ?? 1440);
const P = 'sets-imp-';
mkdirSync(out, { recursive: true });
const failures = [];
const check = (ok, what) => {
  console.log(ok ? '  ok  ' : '  FAIL', what);
  if (!ok) failures.push(what);
};

// the tools: a self-signed Portainer (its 9443) and a Komodo over http on this machine
const certDir = mkdtempSync(join(tmpdir(), 'sets-imp-cert-'));
execFileSync(
  'openssl',
  [
    ...['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(certDir, 'k.pem'), '-out', join(certDir, 'c.pem')],
    ...['-days', '2', '-subj', '/CN=portainer.lan', '-addext', 'subjectAltName=IP:127.0.0.1'],
  ],
  { stdio: 'ignore' },
);
const cert = readFileSync(join(certDir, 'c.pem'), 'utf8');
const portainer = await startFakePortainer({ prefix: `${P}p-`, tls: { key: readFileSync(join(certDir, 'k.pem'), 'utf8'), cert } });
const komodo = await startFakeKomodo({ prefix: `${P}k-`, serverName: `${P}edge` });

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width, height: 900 }, acceptDownloads: true });
await ctx.addInitScript(() => {
  try {
    if (!localStorage.getItem('vigil:theme')) localStorage.setItem('vigil:theme', 'light');
  } catch {}
});
check((await ctx.request.post(`${core}/auth/login`, { data: { username: 'admin', password: 'vigil-admin-pw' } })).ok(), 'signed in');
await ctx.request.post(`${core}/api/v1/SetUserLanguage`, { data: { language: lang } });
const page = await ctx.newPage();
const errors = [];
const calls = [];
// the browser says each answer of 4xx in the console too: as many 409s as the certificate asked are expected
let asked = 0;
const said409 = [];
page.on('console', (m) => {
  if (m.type() !== 'error') return;
  if (/status of 409/.test(m.text())) said409.push(m.text());
  else errors.push(m.text());
});
page.on('pageerror', (e) => errors.push(String(e)));
page.on('requestfailed', (r) => !/\/ws$/.test(r.url()) && errors.push(`failed ${r.url()} ${r.failure()?.errorText}`));
page.on('request', (r) => {
  const m = /\/api\/v1\/(\w+)/.exec(r.url());
  if (m) calls.push(m[1]);
});
// a refusal the page answers (the certificate to trust) is a 409 of ConnectImportSource; anything else is a failure
page.on('response', (r) => {
  if (r.status() < 400) return;
  if (r.status() === 409 && /ConnectImportSource/.test(r.url())) return void asked++;
  errors.push(`${r.status()} ${r.url()}`);
});
const settle = (ms = 700) => page.waitForTimeout(ms);
const step = (n) => page.locator(`[data-page-slot] li[data-step="${n}"]`);
const now = (n) => page.locator(`[data-page-slot] li[data-step="${n}"][data-state=now]`);
const dark = () => page.evaluate(() => document.documentElement.classList.contains('dark'));
let frame = 0;
/** a step's frames: light and dark, the whole page */
const shoot = async (name) => {
  if (!shots) return;
  frame++;
  for (const theme of ['light', 'dark']) {
    if ((await dark()) !== (theme === 'dark')) {
      await page.locator('header [data-slot=theme-toggle]').first().click();
      await settle(900);
    }
    // the page scrolls in the shell's box, not the document: the window grows to hold all of it (its height only)
    const tall = await page.evaluate(() => {
      for (let el = document.querySelector('#page'); el && el !== document.body; el = el.parentElement) {
        if (/(auto|scroll)/.test(getComputedStyle(el).overflowY)) return el.scrollHeight + window.innerHeight - el.clientHeight;
      }
      return window.innerHeight;
    });
    await page.setViewportSize({ width, height: Math.max(900, Math.min(tall, 6000)) });
    await settle(400);
    await page.screenshot({ path: join(out, `${String(frame).padStart(2, '0')}-${name}-${lang}-${width}-${theme}.png`) });
    await page.setViewportSize({ width, height: 900 });
  }
  if (await dark()) await page.locator('header [data-slot=theme-toggle]').first().click();
  await settle(500);
};

await page.goto(`${core}/settings/import`);
await page.waitForSelector('[data-page-slot] [data-source=komodo]', { timeout: 20000 });
await settle(1000);
check((await page.locator('[data-page-slot] [data-source]').count()) === 4, 'the four tools to import from');
check(calls.includes('ListImportedItems'), 'what was imported before is read');
await shoot('1-pick');

// ---------------------------------------------------------------- Portainer, self-signed
await page.locator('[data-page-slot] [data-source=portainer]').click();
await now(2).waitFor();
await page.locator('[data-page-slot] li[data-step="2"] button[type=submit]').click();
await settle(300);
check((await now(2).locator('[role=alert]').count()) === 2, 'Read with nothing typed says what each field lacks');
await shoot('2-connect-missing');
const fields = now(2).locator('input');
await fields.nth(0).fill(portainer.url);
await fields.nth(1).fill(portainer.key);
await now(2).locator('button[type=submit]').click();
await now(2).locator('[data-act=trust]').waitFor({ timeout: 20000 });
const fp = new X509Certificate(cert).fingerprint256;
check((await now(2).innerText()).includes(fp), 'the certificate is shown by its SHA-256 fingerprint');
check(portainer.requests.length === 0, 'no key went to the tool before the certificate was trusted');
await shoot('2-connect-certificate');
await now(2).locator('[data-act=trust]').click();
await now(3).waitFor({ timeout: 30000 });
await settle(800);
check((await step(2).getAttribute('data-state')) === 'done', 'the connect step folds once read');
check((await now(3).locator('[role=row] input[type=password]').count()) > 0, 'a password the tool never returns is asked under its row');
await shoot('3-preview-portainer');
// Change on the first step ends the session
const ends = calls.filter((c) => c === 'EndImport').length;
await step(1).locator('button').click();
await now(1).waitFor();
await settle(500);
check(calls.filter((c) => c === 'EndImport').length === ends + 1, 'Change on the first step ends the session');

// ---------------------------------------------------------------- Komodo, imported
await page.locator('[data-page-slot] [data-source=komodo]').click();
await now(2).waitFor();
await now(2).locator('input').nth(0).fill(komodo.url);
await now(2).locator('input').nth(1).fill(komodo.key);
await now(2).locator('input').nth(2).fill(komodo.secret);
await now(2).locator('input').nth(2).press('Enter');
await now(3).waitFor({ timeout: 30000 });
await settle(800);
const importBtn = page.locator('[data-page-slot] [data-act=import]');
const count = async () => Number(((await importBtn.innerText()).match(/\d+/) ?? ['0'])[0]);
const before = await count();
check(before > 0, `the preview offers items to import (${before})`);
// a row that offers Skip, not a server's (the done step's install command wants the server imported)
const skipWord = lang === 'de' ? 'Auslassen' : 'Skip';
const row = now(3)
  .locator('[role=row][data-choice=import]:not([data-row^="Server:"])')
  .filter({ has: page.getByRole('radio', { name: skipWord }) })
  .last();
const rowId = await row.getAttribute('data-row');
await row.getByRole('radio', { name: skipWord }).click();
await settle(400);
check(
  (await page.locator(`[data-page-slot] [role=row][data-row="${rowId}"]`).getAttribute('data-choice')) === 'skip',
  `a row's choice changes to Skip (${rowId})`,
);
check((await count()) === before - 1, `the count follows the choice (${before} → ${await count()})`);
await shoot('3-preview-komodo');
await importBtn.click();
await now(4).waitFor({ timeout: 120000 });
await settle(1200);
check(calls.includes('RunImport') && calls.includes('GetImportPreview'), 'Import runs, then the session is read again');
const imported = Number(await page.locator('[data-page-slot] [data-status=imported] [data-slot=stat-value] .sr-only').innerText());
const already = Number(await page.locator('[data-page-slot] [data-status=already] [data-slot=stat-value] .sr-only').innerText());
check(imported + already > 0, `the done step counts what came over (${imported} imported, ${already} before)`);
check(
  (await page.locator('[data-page-slot] [data-status=skipped] [data-slot=stat-value] .sr-only').innerText()) !== '0',
  'the row left out is counted as left out',
);
const runLink = await page.locator('[data-page-slot] a[href^="/activity/"]').first().getAttribute('href');
check(!!runLink && runLink !== '/activity/', `the run is linked (${runLink})`);
await shoot('4-done');

// the install command, with an onboarding key made on the press
await page.locator('#import-servers [data-act=show-command]').click();
await page.locator('#import-servers pre').first().waitFor({ timeout: 15000 });
const command = await page.locator('#import-servers pre').first().innerText();
check(
  /VIGIL_ONBOARDING_KEY=\S+/.test(command) && command.includes(`VIGIL_CONNECT_AS=${P}edge`),
  'the install command carries an onboarding key and the server name',
);
check(calls.includes('CreateOnboardingKey') && calls.includes('GetCoreInfo'), 'the key is made on the press, Core said where it is');
// the YAML
const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#import-yaml [data-act=download-yaml]').click()]);
const yaml = readFileSync(await download.path(), 'utf8');
check(/kind:\s*App/.test(yaml) && download.suggestedFilename() === 'vigil-from-komodo.yaml', 'the YAML downloads, with the apps');
// the hand-over
const writesBefore = komodo.writes.length;
await page.locator('#import-hand-over header button').click();
await page.waitForFunction(() => !document.querySelector('#import-hand-over [role=switch]'), null, { timeout: 60000 });
await settle(800);
check(komodo.writes.length > writesBefore, `the old tool is told to stop managing them (${komodo.writes.length - writesBefore} calls)`);
check(calls.includes('HandOverImport'), 'the hand-over runs');
await shoot('4-done-handed-over');

// the language switched live on the page: every word follows it (from the account menu in the sidebar, on a desktop)
if (width >= 1080) {
  const other = lang === 'en' ? 'de' : 'en';
  const words = () => now(4).locator('h2').innerText();
  const was = await words();
  await page.locator('aside, [data-slot=page-shell]').locator('[data-slot=popover-trigger]').filter({ hasText: 'admin' }).first().click();
  await settle();
  await page.getByRole('radio', { name: other === 'de' ? 'Deutsch' : 'English' }).click();
  await settle(1200);
  await page.keyboard.press('Escape');
  check(
    (await page.evaluate(() => document.documentElement.lang)) === other && (await words()) !== was,
    `the page follows the language live (${was} → ${await words()})`,
  );
  await page.locator('aside, [data-slot=page-shell]').locator('[data-slot=popover-trigger]').filter({ hasText: 'admin' }).first().click();
  await settle();
  await page.getByRole('radio', { name: lang === 'de' ? 'Deutsch' : 'English' }).click();
  await settle(1200);
  await page.keyboard.press('Escape');
}

// Finish: the session ends, and what came over is "Imported before"
await page.locator('[data-page-slot] [data-act=end]').click();
await now(1).waitFor();
await page.locator('#import-before').waitFor({ timeout: 15000 });
check(true, 'Finish ends the session; what came over is listed as imported before');
await shoot('1-pick-after');

for (const c of [
  'ListImportedItems',
  'ConnectImportSource',
  'GetImportPreview',
  'RunImport',
  'HandOverImport',
  'EndImport',
  'CreateOnboardingKey',
  'GetCoreInfo',
  'ExportResources',
])
  check(calls.includes(c), `the page calls ${c}`);
errors.push(...said409.slice(asked));
check(errors.length === 0, `no console errors or failed requests (${errors.slice(0, 5).join(' | ')})`);

await browser.close();
await portainer.close();
await komodo.close();
rmSync(certDir, { recursive: true, force: true });
console.log(failures.length ? `\n${failures.length} failed` : '\nall passed');
process.exit(failures.length ? 1 : 0);
