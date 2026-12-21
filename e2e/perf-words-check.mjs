// perf: the words come with the code that says them (packages/web/i18n-areas.mjs, i18n/t.ts): no page asks for a
// word that is not here. Every route of the app (e2e/seeded-routes.mjs) and every tab of each, in English and in German,
// each route loaded on its own (a first load: only the first download and that page's chunks) and then reached from
// another page inside the app; any word t() had to fetch (window.__vigilMissedWords) or any message key left on the
// page as text fails the check. Changes nothing (writes and executions are stubbed).
//   node e2e/perf-words-check.mjs <base> [--lang en,de]
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { CORE_EN } from '../packages/shared/src/i18n/core/en.ts';
import { signIn } from './first-admin.mjs';
import { routes } from './seeded-routes.mjs';
import { stubChanges } from './stub-changes.mjs';

const base = process.argv[2] ?? 'http://localhost:9760';
const langs = (process.argv.includes('--lang') ? process.argv[process.argv.indexOf('--lang') + 1] : 'en,de').split(',');
const EN = fileURLToPath(new URL('../packages/web/src/i18n/en', import.meta.url));
const keys = new Set(Object.keys(CORE_EN));
for (const f of readdirSync(EN).filter((f) => f.endsWith('.ts') && f !== 'index.ts'))
  for (const k of Object.keys((await import(pathToFileURL(join(EN, f)).href)).default)) keys.add(k);

const { cookie } = await signIn(base, process.env.UX_USER ?? 'admin', process.env.UX_PASS ?? 'vigil-admin-pw');
const list = (await routes(base)).filter(([, p], i, a) => a.findIndex(([, q]) => q === p) === i);
const browser = await chromium.launch();
const problems = [];
const texts = () =>
  document.body.innerText +
  ' ' +
  [...document.querySelectorAll('[title],[aria-label],[placeholder]')]
    .map((e) => `${e.getAttribute('title') ?? ''} ${e.getAttribute('aria-label') ?? ''} ${e.getAttribute('placeholder') ?? ''}`)
    .join(' ');
for (const lang of langs) {
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 }, locale: lang === 'de' ? 'de-DE' : 'en-US' });
  await ctx.addCookies(cookie.split('; ').map((c) => ({ name: c.split('=')[0], value: c.split('=').slice(1).join('='), url: base })));
  await ctx.addInitScript((l) => {
    window.__vigilMissedWords = [];
    try {
      localStorage.setItem('vigil:lang', l);
    } catch {}
  }, lang);
  await stubChanges(ctx);
  const page = await ctx.newPage();
  const look = async (where) => {
    await page.waitForTimeout(700);
    const missed = await page.evaluate(() => window.__vigilMissedWords.splice(0));
    for (const m of missed) problems.push(`${lang} ${where}: asked for a word that was not here: ${m}`);
    const text = await page.evaluate(texts);
    for (const m of text.matchAll(/\b[a-z][\w-]*\.[A-Za-z][\w.-]*\b/g))
      if (keys.has(m[0])) problems.push(`${lang} ${where}: a key on the page: ${m[0]}`);
  };
  const tabs = async (where) => {
    const n = await page.locator('[data-page-part="0"] [data-slot=tabs-trigger]').count();
    for (let i = 1; i < n; i++) {
      await page
        .locator('[data-page-part="0"] [data-slot=tabs-trigger]')
        .nth(i)
        .click({ timeout: 3000 })
        .catch(() => {});
      await look(`${where} tab ${i}`);
    }
  };
  for (const [name, path] of list) {
    // a first load of the route
    await page.goto(base + path);
    await page.waitForSelector('[data-slot=page-shell]', { timeout: 30000 }).catch(() => {});
    await look(`${name} (load)`);
    await tabs(name);
  }
  // inside the app: from the dashboard to each route
  await page.goto(base + '/');
  await page.waitForSelector('[data-slot=page-shell]', { timeout: 30000 });
  for (const [name, path] of list) {
    await page.evaluate((p) => {
      history.pushState({}, '', p);
      dispatchEvent(new PopStateEvent('popstate'));
    }, path);
    await look(`${name} (in the app)`);
  }
  console.log(`${lang}: ${list.length} routes walked`);
  await ctx.close();
}
await browser.close();
if (problems.length) {
  for (const p of [...new Set(problems)]) console.log(p);
  console.log(`perf-words-check: ${new Set(problems).size} problems`);
  process.exit(1);
}
console.log('perf-words-check: every word was here when it was asked for, no key on any page');
