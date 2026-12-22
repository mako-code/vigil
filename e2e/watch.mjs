#!/usr/bin/env node
// The Watch pages against a running Core seeded by e2e/watch-seed.mjs, signed in as admin / vigil-admin-pw
// (or VIGIL_E2E_USER / VIGIL_E2E_PASS, an admin of its own, so a run keeps its language apart from another's):
// Activity (Runs and changes, Docker events), a run's page, Alerts (Open, History, Channels), a new notification channel
// and a channel's page. Each part's flows are a module of e2e/watch/ (activity, alerts, channels); every page is
// opened in English on the light theme and in German on the dark one, at 390, 1440 and 1920 px, with no console error
// and no failed request. Frames go to the folder given (default /tmp/vigil-shots/watch).
// The channels' tests post to a webhook receiver on 127.0.0.1:18487, which this script starts when nothing listens there
// (the seed's webhook channel posts to it too when seeded with VIGIL_WATCH_HOOK=http://127.0.0.1:18487/hook).
//   node e2e/watch.mjs <core> [<out dir>] [activity|alerts|channels]
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const core = process.argv[2] ?? 'http://localhost:8487';
const out = process.argv[3] ?? '/tmp/vigil-shots/watch';
const only = process.argv[4];
const SIGN_IN = { username: process.env.VIGIL_E2E_USER ?? 'admin', password: process.env.VIGIL_E2E_PASS ?? 'vigil-admin-pw' };
mkdirSync(out, { recursive: true });
const failures = [];
const check = (ok, what) => {
  console.log(ok ? '  ok  ' : '  FAIL', what);
  if (!ok) failures.push(what);
};
const browser = await chromium.launch();

/** the webhook receiver the channels post to: every request read and answered 200 (none when the port is taken) */
const receiver = await new Promise((done) => {
  const server = createServer((req, res) => {
    req.resume();
    req.on('end', () => res.writeHead(200, { 'content-type': 'text/plain' }).end('ok'));
  });
  server.once('error', () => done(null));
  server.listen(18487, '127.0.0.1', () => done(server));
});

/** a signed-in page in a language, a theme and a width; `errors` collects console errors and failed requests */
async function open({ lang = 'en', theme = 'light', width = 1440, height = 900 } = {}) {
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
    (r) =>
      !/\/ws$/.test(r.url()) && !r.failure()?.errorText.includes('ABORTED') && errors.push(`failed ${r.url()} ${r.failure()?.errorText}`),
  );
  page.on('response', (r) => r.status() >= 500 && errors.push(`${r.status()} ${r.url()}`));
  const res = await ctx.request.post(`${core}/auth/login`, { data: SIGN_IN });
  if (!res.ok()) throw new Error(`could not sign in: ${res.status()}`);
  await ctx.request.post(`${core}/api/v1/SetUserLanguage`, { data: { language: lang } });
  return { ctx, page, errors };
}

/** a frame of the page as it is, named for where and how it was taken */
const shot = async (page, name) => {
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(out, `${name}.png`), fullPage: false });
};

/** the API as admin, for what a check needs to know (ids, counts) */
const api = async (name, params = {}) => {
  const ctx = await browser.newContext();
  await ctx.request.post(`${core}/auth/login`, { data: SIGN_IN });
  const r = await ctx.request.post(`${core}/api/v1/${name}`, { data: params });
  const body = r.ok() ? await r.json().catch(() => null) : null;
  await ctx.close();
  if (!r.ok()) throw new Error(`${name}: ${r.status()}`);
  return body;
};

/**
 * The language switched live on a page (the account menu's language), then every word of `de` shows and none of `en`
 * stays; and back. `en` and `de` are the same words in each language (a tab's name, a heading).
 */
async function liveSwitch(page, what, en, de) {
  for (const [name, want, gone] of [
    ['Deutsch', de, en],
    ['English', en, de],
  ]) {
    await page
      .locator('aside, [data-slot=page-shell]')
      .locator('[data-slot=popover-trigger]')
      .filter({ hasText: SIGN_IN.username })
      .first()
      .click();
    await page.waitForTimeout(400);
    await page.getByRole('radio', { name }).click();
    await page.waitForTimeout(1200);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
    const text = await page.locator('[data-page-kind]').innerText();
    const missing = want.filter((w) => !text.includes(w));
    const left = gone.filter((w) => text.includes(w));
    check(
      !missing.length && !left.length,
      `${what}: switched live to ${name} (missing: ${missing.join(', ') || 'none'}; left: ${left.join(', ') || 'none'})`,
    );
  }
}

const PARTS = ['activity', 'alerts', 'channels'];
for (const part of PARTS) {
  if (only && only !== part) continue;
  console.log(`— ${part}`);
  const mod = await import(`./watch/${part}.mjs`).catch((e) => (e.code === 'ERR_MODULE_NOT_FOUND' ? null : Promise.reject(e)));
  if (!mod) {
    console.log('  (not written yet)');
    continue;
  }
  await mod.default({ core, open, shot, check, api, out, liveSwitch });
}

await browser.close();
receiver?.close();
if (failures.length) {
  console.log(`\n${failures.length} failed:\n${failures.map((f) => `  ${f}`).join('\n')}`);
  process.exit(1);
}
console.log('\nevery check passed');
