// The calls the app makes that Core would refuse: every route of the app (e2e/seeded-routes.mjs) and each of its tabs is
// opened, and each header action and More menu is pressed, with every change stubbed (stub-changes.mjs, nothing is
// changed). A read goes to Core: a refusal of its params (400 err.api.param*) or any answer of 500 is listed. A
// stubbed change is checked here against the params schema Core checks it with (/openapi.json, packages/core/src/params.ts).
// Run it on a seeded Core (e2e/motion-seed.mjs, e2e/i18n-seed.mjs); start Core with VIGIL_LOG_LEVEL=debug to see the
// refusals in its log too.
//   node e2e/call-sweep.mjs <core> [out=e2e/.artifacts/call-sweep.md]
import { chromium } from 'playwright-core';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { signIn } from './first-admin.mjs';
import { routes } from './seeded-routes.mjs';
import { paramsFault } from '../packages/core/src/params.ts';

const base = process.argv[2] ?? 'http://localhost:8460';
const out = process.argv[3] ?? 'e2e/.artifacts/call-sweep.md';
const { cookie } = await signIn(base, process.env.UX_USER ?? 'admin', process.env.UX_PASS ?? 'vigil-admin-pw');
const doc = await (await fetch(`${base}/openapi.json`)).json();
const calls = new Map(
  Object.entries(doc.paths).map(([p, o]) => [
    p.slice('/api/v1/'.length),
    { kind: o.post.tags[0], schema: o.post.requestBody?.content?.['application/json']?.schema },
  ]),
);

/** what was refused, once per call and reason, with where it was seen */
const found = new Map();
let where = '';
const note = (name, why) => {
  const k = `${name} ${why}`;
  if (!found.has(k)) found.set(k, { name, why, where: new Set() });
  found.get(k).where.add(where);
};

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
await ctx.addCookies(
  cookie.split('; ').map((c) => {
    const [name, ...v] = c.split('=');
    return { name, value: v.join('='), url: base };
  }),
);
await ctx.route(/\/api\/v1\//, async (route) => {
  const req = route.request();
  const name = new URL(req.url()).pathname.slice('/api/v1/'.length);
  const call = calls.get(name);
  let params = {};
  try {
    params = JSON.parse(req.postData() || '{}');
  } catch {
    note(name, 'a body that is not JSON');
  }
  if (!call) {
    note(name, 'not a call Core registers');
    return route.fulfill({ status: 404, contentType: 'application/json', body: '{"error":"no such call"}' });
  }
  if (call.kind === 'read') {
    const r = await route.fetch();
    if (r.status() === 400 || r.status() >= 500) {
      const b = await r.json().catch(() => ({}));
      if (r.status() >= 500 || String(b.code ?? '').startsWith('err.api.'))
        note(name, `${r.status()} ${b.code ?? ''} ${JSON.stringify(b.params ?? {})}`);
    }
    return route.fulfill({ response: r });
  }
  // a change: checked as Core would check it, then answered without reaching Core
  const why = paramsFault(call.schema, params);
  if (why) note(name, `params: ${why} (sent ${JSON.stringify(params).slice(0, 160)})`);
  return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
});
const page = await ctx.newPage();
page.on('pageerror', (e) => note('(page)', `uncaught: ${String(e.message).slice(0, 160)}`));

const visit = async (p) => {
  where = p;
  try {
    await page.goto(base + p, { waitUntil: 'domcontentloaded' });
    // the window drew the page into its slot
    await page.waitForSelector('[data-page-slot] > *', { timeout: 20000 });
    await page.waitForTimeout(1500);
    return true;
  } catch {
    return false;
  }
};
/** a page's own tabs: the ones in its header (a resource's Overview | Settings | Runs, a list's Workflows | Schedules) */
const TABS = '[data-page-part="0"] [data-slot=tabs-trigger]';
/** the page header's actions (Etro's PageHeader) */
const ACTIONS = '[data-page-part="0"] [data-slot=page-header-actions] :is(button, a[role=button])';
/** each action of the page's header (and its More menu's items), pressed one by one, then closed */
async function pressActions() {
  const n = await page.locator(ACTIONS).count();
  for (let i = 0; i < n; i++) {
    const b = page.locator(ACTIONS).nth(i);
    if (!(await b.isVisible().catch(() => false)) || (await b.isDisabled().catch(() => true))) continue;
    await b.click({ timeout: 3000 }).catch(() => {});
    await page.waitForTimeout(700);
    // a menu: each item once (it may open a dialog), then away
    const items = await page.locator('[role=menu] [role=menuitem]').count();
    for (let j = 0; j < items; j++) {
      const it = page.locator('[role=menu] [role=menuitem]').nth(j);
      if (!(await it.isVisible().catch(() => false))) break;
      await it.click({ timeout: 3000 }).catch(() => {});
      await page.waitForTimeout(700);
      await page.keyboard.press('Escape');
      await page.waitForTimeout(300);
      if (j + 1 < items) {
        await b.click({ timeout: 3000 }).catch(() => {});
        await page.waitForTimeout(500);
      }
    }
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
    if (!page.url().startsWith(base + where.split('?')[0])) await visit(where);
  }
}

const paths = [...new Set([...(await routes(base)).map(([, p]) => p), ...(process.env.SWEEP_PATHS ?? '').split(',').filter(Boolean)])];
let pages = 0;
for (const p of paths) {
  if (!(await visit(p))) continue;
  pages++;
  await pressActions();
  // every other tab, opened as a person opens it (the address says which after: ?tab=…)
  await visit(p);
  const n = await page.locator(TABS).count();
  for (let k = 1; k < n; k++) {
    const opened = await page
      .locator(TABS)
      .nth(k)
      .click({ timeout: 5000 })
      .then(() => true)
      .catch(() => false);
    if (!opened) continue;
    await page.waitForTimeout(1500);
    const u = new URL(page.url());
    where = u.pathname + u.search;
    pages++;
  }
}
await browser.close();
const rows = [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
mkdirSync(dirname(out), { recursive: true });
writeFileSync(
  out,
  `# Calls Core would refuse (${new Date().toISOString().slice(0, 16)})\n\n${pages} pages and tabs, their header actions pressed, changes stubbed.\n\n${rows.length ? rows.map((r) => `- **${r.name}** ${r.why}\n  - ${[...r.where].slice(0, 4).join(', ')}`).join('\n') : 'None.'}\n`,
);
console.log(`call-sweep: ${pages} pages and tabs, ${rows.length} refused → ${out}`);
process.exit(rows.length ? 1 : 0);
