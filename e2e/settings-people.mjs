#!/usr/bin/env node
// Settings, people and sign-in (e2e/README.md, area `setp`) against a running Core, signed in as admin /
// vigil-admin-pw: each part in e2e/settings-people/ drives its pages' main flows (made things are named `setp-…` and removed
// again). Every page is visited with no console error and no failed request. Frames go to the folder given (default
// e2e/.artifacts/settings-people).
//   node e2e/settings-people.mjs <core> [<out dir>] [<part>…]
//
// The Core must run with VIGIL_CI_AUDIENCE set (or VIGIL_PUBLIC_URL): 30-policies makes a CI trust rule, and a Core
// with neither saves none (the audience a job's token must carry; docs/site/start/configuration.md). For example:
//   VIGIL_CI_AUDIENCE=https://vigil.example DOCKER_HOST=tcp://127.0.0.1:23750 VIGIL_DATA_DIR=/tmp/vigil-setp \
//     VIGIL_PORT=8488 VIGIL_INIT_ADMIN_USERNAME=admin VIGIL_INIT_ADMIN_PASSWORD=vigil-admin-pw node packages/core/src/main.ts
//
// A part is `export default async function (t)`, with t = { core, page, api, check, shot, settle, go, open }:
//   page          a Playwright page signed in as admin, English, light, 1440 × 900
//   api(name, p)  a call to Core as admin (POST /api/v1/<name>), its JSON answer; throws on a refusal
//   check(ok, w)  says ok or FAIL; a FAIL fails the run
//   shot(name)    a frame of the page;  settle()  waits for the page to settle;  go(path)  opens a path and waits
//   open(o)       another signed-in page: { lang, theme, width, height, user, password } (closed at the end)
import { fileURLToPath } from 'node:url';
import { mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const core = process.argv[2] ?? 'http://127.0.0.1:8488';
const out = process.argv[3] ?? fileURLToPath(new URL('.artifacts/settings-people', import.meta.url));
const only = process.argv.slice(4);
mkdirSync(out, { recursive: true });
const failures = [];
const check = (ok, what) => {
  console.log(ok ? '  ok  ' : '  FAIL', what);
  if (!ok) failures.push(what);
  return !!ok;
};
const browser = await chromium.launch();
const contexts = [];

async function open({ lang = 'en', theme = 'light', width = 1440, height = 900, user = 'admin', password = 'vigil-admin-pw' } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, colorScheme: theme });
  contexts.push(ctx);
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
      !/\/ws$/.test(r.url()) && r.failure()?.errorText !== 'net::ERR_ABORTED' && errors.push(`failed ${r.url()} ${r.failure()?.errorText}`),
  );
  page.on('response', (r) => r.status() >= 500 && errors.push(`${r.status()} ${r.url()}`));
  const res = await ctx.request.post(`${core}/auth/login`, { data: { username: user, password } });
  check(res.ok(), `signed in as ${user} (${lang}, ${theme})`);
  await ctx.request.post(`${core}/api/v1/SetUserLanguage`, { data: { language: lang } });
  return { ctx, page, errors };
}

const main = await open();
const api = async (name, params = {}) => {
  const r = await main.ctx.request.post(`${core}/api/v1/${name}`, { data: params });
  const body = await r.json().catch(() => null);
  if (!r.ok()) throw new Error(`${name}: ${r.status()} ${body?.error ?? ''}`);
  return body;
};
const settle = (page = main.page) => page.waitForTimeout(600);
const go = async (path, page = main.page) => {
  await page.goto(`${core}${path}`);
  await page.waitForSelector('[data-page-part="0"]', { timeout: 15000 });
  await settle(page);
};
const shot = (name, page = main.page) => page.screenshot({ path: join(out, `${name}.png`), fullPage: true });

const dir = fileURLToPath(new URL('settings-people/', import.meta.url));
const parts = readdirSync(dir)
  .filter((f) => f.endsWith('.mjs'))
  .sort()
  .filter((f) => !only.length || only.includes(f.replace(/\.mjs$/, '')));
for (const f of parts) {
  console.log(`\n${f}`);
  const errorsBefore = main.errors.length;
  try {
    const run = (await import(join(dir, f))).default;
    await run({ core, page: main.page, api, check, shot, settle, go, open });
  } catch (e) {
    check(false, `${f}: ${e?.stack ?? e}`);
  }
  const errs = main.errors.slice(errorsBefore);
  check(!errs.length, `${f}: no console error and no failed request${errs.length ? `: ${errs.slice(0, 5).join(' | ')}` : ''}`);
}
for (const c of contexts) await c.close();
await browser.close();
console.log(failures.length ? `\n${failures.length} failed` : '\nall passed');
process.exit(failures.length ? 1 : 0);
