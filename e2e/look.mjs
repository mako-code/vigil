#!/usr/bin/env node
// A look at pages of a running Core: each path in a language, a theme and a width, its frame
// saved, its console errors and failed requests said. Clicks first when a step says so.
//   node e2e/look.mjs <core> <out dir> <lang> <theme> <width> <path>[@<name>][!<selector to click>]…
// Signs in as VIGIL_E2E_USER / VIGIL_E2E_PASS (default admin / vigil-admin-pw). A name ending in .jpg writes that file as a
// docs screenshot (the window, JPEG): node e2e/look.mjs <core> docs/site/public/shots en light 1440 /alerts@alerts-light.jpg
// VIGIL_SHOTS_FORBID=a,b (any case): a page that says one of them anywhere (text, titles, labels, field values) is not
// framed and the run fails, as docs/site/scripts/app-shots.mjs does (your host's name, your user's). VIGIL_SHOTS_KERNEL=
// <version> shows that kernel for every server, as app-shots.mjs does.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const [core, out, lang = 'en', theme = 'light', width = '1440', ...paths] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: Number(width), height: 900 }, colorScheme: theme });
await ctx.addInitScript(
  ([l, th]) => {
    try {
      localStorage.setItem('vigil:lang', l);
      localStorage.setItem('vigil:theme', th);
    } catch {}
  },
  [lang, theme],
);
const user = { username: process.env.VIGIL_E2E_USER ?? 'admin', password: process.env.VIGIL_E2E_PASS ?? 'vigil-admin-pw' };
const res = await ctx.request.post(`${core}/auth/login`, { data: user });
if (!res.ok()) throw new Error(`sign-in: ${res.status()}`);
await ctx.request.post(`${core}/api/v1/SetUserLanguage`, { data: { language: lang } });
// the kernel the frames show (VIGIL_SHOTS_KERNEL), in place of the one the servers report
const KERNEL = process.env.VIGIL_SHOTS_KERNEL?.trim();
if (KERNEL)
  await ctx.route(/\/api\/v1\/(GetServerSystem|GetDiagnostics)$/, async (route) => {
    const answer = await route.fetch();
    const body = await answer.json().catch(() => null);
    if (body?.kernel) body.kernel = KERNEL;
    for (const s of body?.servers ?? []) if (s.agent?.kernel) s.agent.kernel = KERNEL;
    return route.fulfill({ response: answer, json: body });
  });
const page = await ctx.newPage();
const errors = [];
const FORBID = (process.env.VIGIL_SHOTS_FORBID ?? '')
  .split(',')
  .map((x) => x.trim().toLowerCase())
  .filter(Boolean);
let forbidden = 0;
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
page.on('pageerror', (e) => errors.push(String(e)));
page.on('requestfailed', (r) => !/\/ws$/.test(r.url()) && errors.push(`failed ${r.url()} ${r.failure()?.errorText}`));
page.on('response', (r) => r.status() >= 400 && errors.push(`${r.status()} ${r.url()}`));
for (const step of paths) {
  const [where, ...clicks] = step.split('!');
  const [path, name] = where.split('@');
  await page.goto(`${core}${path}`);
  await page.waitForLoadState('networkidle').catch(() => {});
  await page.waitForTimeout(700);
  for (const sel of clicks) {
    await page.locator(sel).first().click();
    await page.waitForTimeout(500);
  }
  // a name ending in .jpg is a docs screenshot: that file, the window only, as docs/site/scripts/app-shots.mjs writes them
  const leaked = FORBID.length
    ? await page.evaluate((words) => {
        const parts = [document.title, document.body.innerText];
        for (const el of document.querySelectorAll('[title], [aria-label], [placeholder], [alt], input, textarea'))
          parts.push(
            el.getAttribute('title') ?? '',
            el.getAttribute('aria-label') ?? '',
            el.getAttribute('placeholder') ?? '',
            el.getAttribute('alt') ?? '',
            'value' in el ? String(el.value ?? '') : '',
          );
        const text = parts.join('\n').toLowerCase();
        return words.filter((w) => text.includes(w));
      }, FORBID)
    : [];
  if (leaked.length) {
    forbidden++;
    console.log(`FAILED ${path}: the page says ${leaked.join(', ')}`);
    continue;
  }
  const docs = name?.endsWith('.jpg');
  const file = join(out, docs ? name : `${name ?? path.replace(/[^a-z0-9]+/gi, '_')}-${lang}-${theme}-${width}.png`);
  await page.screenshot(docs ? { path: file, type: 'jpeg', quality: 82 } : { path: file, fullPage: true });
  console.log(file);
}
console.log(errors.length ? `ERRORS:\n${errors.join('\n')}` : 'no errors');
await browser.close();
if (forbidden) process.exit(1);
