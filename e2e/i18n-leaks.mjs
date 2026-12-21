// English left on German pages, as a check: every route of the app (e2e/seeded-routes.mjs, the same list the layout checks
// read) and every tab of each, opened in German as admin; the words a person reads (text, titles, aria-labels,
// placeholders) are read and any English in them is a leak. Fails on any.
//
// What is English (e2e/leak-words.mjs, the logic every page check shares): a word on its English lists (words German never uses, function words and the UI's common
// words), in a line that is not German (a German sentence may hold an English term: „Der App läuft“). What is not
// a leak:
// - the words German uses as the glossary gives them (docs/i18n/GLOSSARY.de.md › Nomen: Secret, Secrets, Alert…);
// - what is not language: code, logs, commands, Docker's and git's own output, MCP's catalog, schedules as written
//   (an element marked `translate="no"` or `lang="en"`, `pre`, `code`, editors, terminals, log rows, and anything set in
//   monospace: the system sets commands, ids, paths and code in mono);
// - names people and Docker give things: every resource's name, Docker's names, and e2e/i18n-allow.txt (one token or
//   /regex/ a line: names, ids, versions, units).
// Changes nothing (writes and executions are stubbed).
//   node e2e/i18n-leaks.mjs [base=http://localhost:9420] [out=e2e/.artifacts/i18n-leaks.md]
// Env: UX_USER / UX_PASS (default admin / vigil-admin-pw), LEAK_WIDTH (default 2560: fewer tabs fold into More),
// LEAK_PATHS (more paths, comma-separated: e2e/i18n-seed.mjs prints the ones it adds).
import { chromium } from 'playwright-core';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { signIn } from './first-admin.mjs';
import { routes } from './seeded-routes.mjs';
import { stubChanges } from './stub-changes.mjs';
import { englishIn, pageWords } from './leak-words.mjs';

const base = process.argv[2] ?? 'http://localhost:9420';
const out = process.argv[3] ?? 'e2e/.artifacts/i18n-leaks.md';
const user = process.env.UX_USER ?? 'admin';
const pass = process.env.UX_PASS ?? 'vigil-admin-pw';
const ROOT = join(import.meta.dirname, '..');

// what counts as English, the glossary's German and the allow-list: e2e/leak-words.mjs, one logic for every check

// signed in once; the names people gave things (stripped from what is read: a name is not a leak)
const { cookie } = await signIn(base, user, pass);
const api = async (name, params = {}) => {
  const r = await fetch(`${base}/api/v1/${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie, origin: base },
    body: JSON.stringify(params),
  });
  return r.ok ? r.json() : null;
};
await fetch(`${base}/api/v1/SetUserLanguage`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', cookie, origin: base },
  body: JSON.stringify({ language: 'de' }),
});
const names = new Set();
// Core's own descriptions (packages/web/src/lib/seeded.ts): the UI says these in German, so they are never stripped
const SEEDED = new Set(
  [...readFileSync(join(ROOT, 'packages/web/src/lib/seeded.ts'), 'utf8').matchAll(/^  '([^']+)': 'seeded\./gm)].map((m) => m[1]),
);
const all = (await api('ListAllResources')) ?? {};
// a resource's name and its description are a person's words (Core's own seeded ones are said in the UI's language)
for (const list of Object.values(all))
  for (const r of list ?? []) {
    if (r?.name) names.add(r.name);
    if (r?.description && !SEEDED.has(r.description)) names.add(r.description);
  }
for (const s of all.Server ?? []) {
  for (const [read, key] of [
    ['ListNetworks', 'name'],
    ['ListVolumes', 'name'],
    ['ListContainers', 'name'],
    ['ListImages', 'name'],
  ]) {
    const xs = await api(read, { server: s.id });
    for (const x of Array.isArray(xs) ? xs : []) if (x?.[key]) names.add(String(x[key]).replace(/^\//, ''));
  }
}
for (const r of (await api('ListUsers')) ?? []) if (r?.username) names.add(r.username);
// a group's and a role's name and what a role is for are a person's words (Settings › Groups and roles)
for (const g of (await api('ListUserGroups')) ?? []) if (g?.name) names.add(g.name);
for (const r of (await api('ListRoles')) ?? []) {
  if (r?.name) names.add(r.name);
  if (r?.description) names.add(r.description);
}
// a stored secret's name and what it is for are a person's words too (the Secrets place)
for (const x of (await api('ListStoredSecrets', { recursive: true }))?.secrets ?? []) {
  if (x?.name) names.add(x.name);
  if (x?.description) names.add(x.description);
}
const nameList = [...names].filter((n) => n.length > 1).sort((a, b) => b.length - a.length);

const english = (line) => englishIn(line, nameList);

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: Number(process.env.LEAK_WIDTH ?? 2560), height: 1300 }, locale: 'de-DE' });
await ctx.addCookies(
  cookie.split('; ').map((c) => {
    const [name, ...v] = c.split('=');
    return { name, value: v.join('='), url: base };
  }),
);
await stubChanges(ctx);
const page = await ctx.newPage();

const read = () => pageWords(page);
// a page's own tabs: the ones in its header (a resource's Overview | Settings | Runs, a list's Workflows | Schedules)
const TABS = '[data-page-part="0"] [data-slot=tabs-trigger]';

const visit = async (p) => {
  try {
    await page.goto(base + p, { waitUntil: 'domcontentloaded' });
    // the window drew the page into its slot
    await page.waitForSelector('[data-page-slot] > *', { timeout: 20000 });
    await page.waitForTimeout(1800);
    return true;
  } catch {
    return false;
  }
};

// LEAK_PATHS: more paths to read, comma-separated (a seed's volume with a backup, a page no route list picks)
const extra = (process.env.LEAK_PATHS ?? '')
  .split(',')
  .map((x) => x.trim())
  .filter(Boolean);
const paths = [...new Set([...(await routes(base)).map(([, p]) => p), ...extra, '/nowhere'])];
const report = [];
const seenLines = new Set();
let pages = 0;
const check = async (p) => {
  pages++;
  const bad = [];
  for (const s of await read()) {
    if (seenLines.has(s)) continue;
    const en = english(s);
    if (en.length) {
      seenLines.add(s);
      bad.push(`${s.slice(0, 160)}  ← ${[...new Set(en)].join(', ')}`);
    }
  }
  if (bad.length) report.push(`## ${p}\n${bad.map((b) => `- ${b}`).join('\n')}\n`);
};
for (const p of paths) {
  if (!(await visit(p))) continue;
  await check(p);
  // every other tab, opened as a person opens it (the address says which after: ?tab=…)
  const n = await page.locator(TABS).count();
  for (let k = 1; k < n; k++) {
    try {
      await page.locator(TABS).nth(k).click({ timeout: 5000 });
      await page.waitForTimeout(1500);
      const u = new URL(page.url());
      await check(u.pathname + u.search);
    } catch {
      report.push(`## ${p}\n- tab ${k + 1} of ${n} could not be opened\n`);
    }
  }
}
await browser.close();
// the admin's language back to the browser's (as before the walk)
await fetch(`${base}/api/v1/SetUserLanguage`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', cookie, origin: base },
  body: JSON.stringify({ language: null }),
});
mkdirSync(dirname(out), { recursive: true });
writeFileSync(
  out,
  `# English on German pages (${new Date().toISOString().slice(0, 16)})\n\n${pages} pages and tabs read in German.\n\n${report.length ? report.join('\n') : 'None found.'}\n`,
);
console.log(`i18n-leaks: ${pages} pages and tabs, ${report.length} with English → ${out}`);
process.exit(report.length ? 1 : 0);
