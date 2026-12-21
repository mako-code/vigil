// Every route of the web app, opened in a browser: what each page shows and does, to look at and to hold a change
// against. The routes come from the route table (scripts/route-inventory.mjs), a `:param` from what
// e2e/route-sweep-seed.mjs makes (names start with rs-). Each page is opened in a dark and a light window side by side
// (1440 × 900, Reduce motion), and so is each tab of its first tab row. For every view it writes:
//   screens/<view>-dark.png, screens/<view>-light.png
//   the calls the view made: POST /api/v1/<Name> as "POST Name", /auth/… by path, the socket's streams as "WS stream <kind>"
//   the calls Core refused (status ≥ 400), console errors and uncaught exceptions
//   whether it rendered: `rendered`, `not-found` (the app's not-found or error page), `signed-out`, `blank`
//   text it cuts off: a text clipped by an ancestor with no ellipsis and no way to read it whole, and a box that
//   scrolls sideways with no cue that it does (e2e/route-clip.mjs, which also says what is left alone on purpose)
// and report.json and report.md over all of them in <outdir>.
//
//   npm run test:routes -- [--out <outdir>] [--workers 4]    temporary Core, strict, with accessibility checks
//   node e2e/route-sweep.mjs <base> <outdir> [--user admin --pass vigil-admin-pw] [--prefix rs-] [--no-seed]
//                            [--routes packages/web/src/routes.tsx] [--only /apps,/servers/:id] [--no-tabs]
//                            [--webkit] [--locale de-DE] [--mobile] [--width 320 --height 720] [--axe] [--strict]
//   node e2e/route-sweep.mjs <base> --clean [--user … --pass …]       removes what the seed made
//
// Core must reach a Docker (the dind) for the apps, and run msb or the stand-in for the sandbox
// (VIGIL_MSB_BIN=<fakeMsb(dir).bin> VIGIL_MSB_HYPERVISOR=assume, packages/core/test/fake-msb.ts).
//
// A page with [data-not-found] has no accessible record. Sweep the first tab list outside navigation and dialogs.
import { chromium, webkit } from 'playwright-core';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { checkMenus } from './route-menus.mjs';
import { DELIBERATE, findClipped } from './route-clip.mjs';
import { trackTraffic } from './route-traffic.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { routeInventory, DEFAULT_ROUTES } from '../scripts/route-inventory.mjs';
import { seed, clean, paths, VARIANTS, signIn } from './route-sweep-seed.mjs';

const string = { type: 'string' };
const boolean = { type: 'boolean' };
const { values: args, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    temporary: boolean,
    workers: string,
    out: string,
    user: string,
    pass: string,
    prefix: string,
    routes: string,
    only: string,
    locale: string,
    width: string,
    height: string,
    clean: boolean,
    'no-seed': boolean,
    'no-tabs': boolean,
    mobile: boolean,
    webkit: boolean,
    axe: boolean,
    menus: boolean,
    strict: boolean,
  },
});
if (positionals.length > 2) throw new Error('Expected only the Core URL and the output directory');
const address = (positionals[0] ?? 'http://localhost:8460').replace(/\/$/, '');
const { user = 'admin', pass = 'vigil-admin-pw', prefix: P = 'rs-', mobile = false, axe: accessibility = false } = args;
if (args.temporary && (positionals.length || args.clean || args['no-seed'] || args.user || args.pass || args.prefix))
  throw new Error('Temporary mode owns its Core and seed. Use --out for the report directory.');
if (args.clean) {
  await clean(address, user, pass, P);
  process.exit(0);
}
const engine = args.webkit ? webkit : chromium;
const locale = new Intl.Locale(args.locale ?? 'en-US');
const viewport = { width: Number(args.width ?? (mobile ? 390 : 1440)), height: Number(args.height ?? (mobile ? 844 : 900)) };
if (!Object.values(viewport).every((n) => Number.isSafeInteger(n) && n > 0))
  throw new Error('Expected positive integer viewport dimensions');
if (!['de', 'en'].includes(locale.language)) throw new Error('Use an English or German locale');
const routes = routeInventory(resolve(args.routes ?? DEFAULT_ROUTES));
const only = args.only?.split(',');
for (const pattern of only ?? []) {
  if (!routes.some((r) => r.pattern === pattern)) throw new Error(`Unknown route pattern ${pattern}`);
}
const workers = Number(args.workers ?? (args.temporary ? 4 : 1));
if (!Number.isSafeInteger(workers) || workers < 1) throw new Error('Expected a positive integer worker count');
const out = resolve(args.out ?? positionals[1] ?? 'e2e/.artifacts/route-sweep');
const screens = join(out, 'screens');
mkdirSync(screens, { recursive: true });

async function windowFor(browser, base, cookies, theme) {
  const ctx = await browser.newContext({
    viewport,
    isMobile: mobile,
    hasTouch: mobile,
    serviceWorkers: 'block',
    colorScheme: theme,
    reducedMotion: 'reduce',
    locale: locale.toString(),
  });
  await ctx.addCookies(cookies);
  if (accessibility) await ctx.addInitScript({ path: fileURLToPath(import.meta.resolve('axe-core/axe.min.js')) });
  await ctx.addInitScript((t) => {
    try {
      localStorage.setItem('vigil:theme', t);
    } catch {}
  }, theme);
  const page = await ctx.newPage();
  return { base, theme, page, traffic: trackTraffic(page, base, theme) };
}

/**
 * quiet: the window has drawn something, then no API call has been open for 700 ms (at most 12 s), then a beat for
 * the page to draw. Without the first wait a page whose script has not asked for anything yet looks quiet.
 */
async function settle(w, trace) {
  const end = Date.now() + 12_000;
  await w.page.waitForLoadState('load');
  await w.page.waitForFunction(() => (document.body?.innerText ?? '').trim().length > 20, null, { timeout: 10_000 }).catch(() => {});
  while (Date.now() < end && (trace.inflight.size > 0 || Date.now() - trace.last < 700)) await w.page.waitForTimeout(100);
  if (trace.inflight.size) throw new Error(`${trace.inflight.size} API requests still running after 12 seconds`);
  await w.page.waitForTimeout(500);
}

/** what the window shows: rendered, not-found, signed-out, blank; the page's title */
const classify = (w) =>
  w.page.evaluate(() => {
    const vis = (el) => !!el && el.getClientRects().length > 0;
    const ntf = document.querySelector('[data-not-found]');
    const title = (document.querySelector('main h1, [role=main] h1, h1')?.textContent ?? '').trim().slice(0, 120);
    if (vis(ntf)) return { state: 'not-found', detail: `${ntf.getAttribute('data-not-found')}: ${title}`, title };
    if (vis(document.querySelector('form[data-sign-in]'))) return { state: 'signed-out', detail: 'a sign-in form', title };
    const main = document.querySelector('main, [role=main]') ?? document.body;
    const text = (main.innerText ?? '').trim();
    if (text.length < 20) return { state: 'blank', detail: `${text.length} characters on the page`, title };
    return { state: 'rendered', detail: '', title };
  });

/** the first row of tabs outside the sidebar: [{ index, id, label, selected }] */
const tabsOf = (w) =>
  w.page.evaluate(() => {
    const list = [...document.querySelectorAll('[role=tablist]')].find((l) => !l.closest('nav, aside, [role=navigation], [role=dialog]'));
    if (!list) return [];
    return [...list.querySelectorAll('[role=tab]')].map((t, index) => ({
      index,
      id: t.dataset.tab ?? t.dataset.value ?? t.getAttribute('aria-controls') ?? '',
      label: (t.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 40),
      selected: t.getAttribute('aria-selected') === 'true',
    }));
  });

/** open the n-th tab: a click when it is on screen, else its ?tab= */
async function openTab(w, path, tab) {
  const el = w.page
    .locator('[role=tablist]:not(nav [role=tablist]):not(aside [role=tablist])')
    .first()
    .locator('[role=tab]')
    .nth(tab.index);
  if (await el.isVisible().catch(() => false)) await el.click({ timeout: 5000 });
  else if (tab.id) await w.traffic.navigate(`${w.base}${path}${path.includes('?') ? '&' : '?'}tab=${encodeURIComponent(tab.id)}`);
  else throw new Error('the tab is not on screen and has no id');
}

const slug = (s) =>
  s
    .replace(/^\//, '')
    .replace(/[^A-Za-z0-9_-]+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 120) || 'root';
const tally = (xs) => Object.entries(xs.reduce((m, x) => ((m[x] = (m[x] ?? 0) + 1), m), {})).map(([k, n]) => (n > 1 ? `${k} ×${n}` : k));

async function inspect(page) {
  const result = await page.evaluate(async (withAxe) => {
    const overflow = Math.max(0, document.documentElement.scrollWidth - innerWidth);
    const language = document.documentElement.lang;
    const theme = document.documentElement.classList.contains('dark') ? 'dark' : 'light';
    const checks = { overflow, language, theme };
    if (withAxe) {
      const result = await window.axe.run({
        runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] },
      });
      checks.violations = result.violations.map(({ id, impact, nodes }) => ({ id, impact, targets: nodes.map((n) => n.target) }));
    }
    return checks;
  }, accessibility);
  const unnamed = await page.getByRole('table', { name: /^\s*$/ }).count();
  const clipped = await page.evaluate(findClipped, DELIBERATE);
  return { ...result, unnamedTables: unnamed, clipped: clipped.found, clippedMore: clipped.more, clippedOnPurpose: clipped.deliberate };
}

/** One view in one window. A late reply stays with this trace until both windows are closed. */
async function capture(w, name, act, tab) {
  const trace = w.traffic.begin(name);
  const file = `${name}-${w.theme}.png`;
  let cls, checks, screenshot;
  try {
    await act();
    await settle(w, trace);
    cls = await classify(w);
    if (tab && cls.state === 'rendered' && !(await tabsOf(w))[tab.index]?.selected)
      throw new Error(`Selected tab does not match ${tab.label}`);
    checks = await inspect(w.page);
  } catch (e) {
    cls = { state: 'error', detail: String(e.message).split('\n')[0], title: '' };
  }
  try {
    await w.page.screenshot({ path: join(screens, file) });
    screenshot = `screens/${file}`;
    if (args.menus && checks && cls.state === 'rendered') checks.menus = await checkMenus(w.page);
  } catch (e) {
    cls = {
      ...cls,
      state: 'error',
      detail: [cls.detail, `Screenshot failed: ${String(e.message).split('\n')[0]}`].filter(Boolean).join(' · '),
    };
  }
  return { ...cls, url: w.page.url().replace(w.base, ''), trace, screenshot, checks };
}

async function captureRoute(r, dark, light) {
  const both = async (name, act, tab) => {
    const [d, l] = await Promise.all([capture(dark, name, () => act(dark), tab), capture(light, name, () => act(light), tab)]);
    return { dark: d, light: l };
  };

  const row = { pattern: r.pattern, views: [], why: r.why };
  for (const [i, v] of r.views.entries()) {
    // named by pattern, not by id, so a later sweep of another Core (or of a rewrite) writes the same file names
    const name = `${slug(r.pattern.replace(/:/g, ''))}${i ? `--v${i}` : ''}`;
    const main = await both(name, (w) => w.traffic.navigate(`${w.base}${v.path}`, { waitUntil: 'domcontentloaded' }));
    const view = { path: v.path, label: v.label, tab: null, ...merge(main), tabs: [] };
    row.views.push(view);
    const tabs = args['no-tabs'] || view.state !== 'rendered' ? [] : await tabsOf(dark);
    view.tab_ids = tabs.map((t) => t.id || t.label);
    for (const t of tabs.filter((x) => !x.selected)) {
      const tname = `${name}--tab-${slug(t.id || String(t.index))}`;
      const res = await both(tname, (w) => openTab(w, v.path, t), t);
      view.tabs.push({ path: v.path, tab: t.id || t.label, label: t.label, ...merge(res) });
    }
    console.log(`${v.path} ${view.state}${tabs.length ? ` (${tabs.length} tabs)` : ''}`);
  }
  const all = row.views.flatMap((v) => [v, ...v.tabs]);
  row.status = !r.views.length ? 'not-opened' : all.every((v) => v.state === 'rendered') ? 'rendered' : 'failed';
  if (row.status === 'failed')
    row.why = all
      .filter((v) => v.state !== 'rendered')
      .map((v) => `${v.path}${v.tab ? ` tab ${v.tab}` : ''}: ${v.state} ${v.detail}`)
      .join('; ');
  return row;
}

async function sweep(base, user, pass, P) {
  const resolved = await paths(base, user, pass, P);

  /** the views to open for each pattern: its paths, or why there are none */
  const plan = routes
    .filter((r) => !only || only.includes(r.pattern))
    .map((r) => {
      if (!r.pattern.includes(':')) return { pattern: r.pattern, views: [{ path: r.pattern, label: '' }, ...(VARIANTS[r.pattern] ?? [])] };
      const x = resolved[r.pattern];
      if (!x) return { pattern: r.pattern, views: [], why: 'no row in e2e/route-sweep-seed.mjs paths() for this pattern' };
      return Array.isArray(x) ? { pattern: r.pattern, views: x } : { pattern: r.pattern, views: [], why: x.why };
    });

  // ------------------------------------------------------------------ the browser
  const { cookie } = await signIn(base, user, pass);
  const cookies = cookie.split('; ').map((c) => {
    const at = c.indexOf('=');
    return { name: c.slice(0, at), value: c.slice(at + 1), url: base };
  });
  const report = {
    base,
    when: new Date().toISOString(),
    routes_file: args.routes ?? 'packages/web/src/routes.tsx',
    prefix: P,
    engine: engine.name(),
    viewport,
    locale: locale.toString(),
    mobile,
    accessibility,
    routes: new Array(plan.length),
    navigation_cancellations: [],
  };
  const browser = await engine.launch();
  const windows = [];
  const work = plan.entries();
  async function worker() {
    const dark = await windowFor(browser, base, cookies, 'dark');
    const light = await windowFor(browser, base, cookies, 'light');
    windows.push(dark, light);
    // Each route stays in the same pair of windows until every tab has been captured.
    for (const [index, route] of work) {
      report.routes[index] = await captureRoute(route, dark, light);
    }
    await Promise.all([dark.page.context().close(), light.page.context().close()]);
  }
  try {
    await Promise.all(Array.from({ length: Math.min(plan.length, workers) }, worker));
  } finally {
    await browser.close();
  }
  report.navigation_cancellations = windows.flatMap((w) => w.traffic.navigationCancellations);
  return report;
}

/** a view's two windows as one row: the dark window's calls (both make the same), either window's failure */
function merge({ dark: d, light: l }) {
  const bad = [d, l].find((x) => x.state !== 'rendered');
  return {
    state: bad?.state ?? 'rendered',
    detail: bad ? `${bad === d ? 'dark' : 'light'}: ${bad.detail}` : '',
    title: d.title,
    url: d.url,
    traces: { dark: d.trace, light: l.trace },
    checks: { dark: d.checks, light: l.checks },
    screenshots: { dark: d.screenshot, light: l.screenshot },
  };
}

// ------------------------------------------------------------------ the report
async function run() {
  if (args.temporary) {
    const { withRouteFixture } = await import('./route-fixture.mjs');
    return withRouteFixture(sweep);
  }
  if (!args['no-seed']) await seed(address, user, pass, P);
  return sweep(address, user, pass, P);
}

const report = await run();
const views = report.routes.flatMap((r) => r.views.flatMap((v) => [v, ...v.tabs]));
for (const v of views) {
  const { dark, light } = v.traces;
  v.calls = tally(dark.calls);
  const alt = tally(light.calls);
  if (alt.join() !== v.calls.join()) v.calls_light = alt;
  v.refused = [...new Set([...dark.refused, ...light.refused])];
  v.console_errors = [...new Set([...dark.errors, ...light.errors])];
  delete v.traces;
  v.issues = [];
  for (const [theme, checks] of Object.entries(v.checks)) {
    if (!checks) continue;
    for (const menu of checks.menus ?? []) if (menu.error) v.issues.push(`${theme} ${menu.kind} ${menu.label}: ${menu.error}`);
    if (checks.theme !== theme) v.issues.push(`Expected ${theme} but rendered ${checks.theme}`);
    if (checks.unnamedTables) v.issues.push(`${theme} has ${checks.unnamedTables} unnamed tables`);
    if (checks.overflow > 1) v.issues.push(`${theme} overflows by ${checks.overflow}px`);
    for (const c of checks.clipped ?? [])
      v.issues.push(
        c.kind === 'scroll'
          ? `${theme} scrolls sideways with no cue (${c.px}px more): ${c.where} "${c.text}"`
          : `${theme} cuts text off ${c.axis} by ${c.px}px with no ellipsis or title: "${c.text}" in ${c.where}, cut by ${c.by}`,
      );
    if (checks.clippedMore) v.issues.push(`${theme} cuts off ${checks.clippedMore} more texts`);
    if (!checks.language || checks.language.split('-')[0] !== locale.language)
      v.issues.push(`${theme} uses ${checks.language || 'an undeclared language'} instead of ${locale.language}`);
    for (const finding of checks.violations ?? []) v.issues.push(`${theme} ${finding.id} (${finding.targets.length})`);
  }
}
const loads = report.routes.flatMap((r) => r.views).filter((v) => v.state === 'rendered');
const shell = loads.length
  ? loads.map((v) => new Set(v.calls.map((c) => c.replace(/ ×\d+$/, '')))).reduce((a, b) => new Set([...a].filter((x) => b.has(x))))
  : new Set();
report.summary = {
  routes: report.routes.length,
  rendered: report.routes.filter((r) => r.status === 'rendered').length,
  failed: report.routes.filter((r) => r.status === 'failed').length,
  not_opened: report.routes.filter((r) => r.status === 'not-opened').length,
  views: views.length,
  views_with_console_errors: views.filter((v) => v.console_errors.length).length,
  views_with_refusals: views.filter((v) => v.refused.length).length,
  views_with_issues: views.filter((v) => v.issues.length).length,
  // text cut off with nothing standing in for it, and boxes that scroll sideways with no cue (e2e/route-clip.mjs)
  views_that_cut_text: views.filter((v) => Object.values(v.checks).some((c) => c?.clipped?.length)).length,
  cut_text: [
    ...new Map(
      views.flatMap((v) =>
        Object.values(v.checks).flatMap((c) =>
          (c?.clipped ?? []).map((x) => [`${v.path}|${v.tab ?? ''}|${x.kind}|${x.where}|${x.text}`, { path: v.path, tab: v.tab, ...x }]),
        ),
      ),
    ).values(),
  ],
  cut_on_purpose: Object.entries(
    views
      .flatMap((v) => Object.values(v.checks).flatMap((c) => c?.clippedOnPurpose ?? []))
      .reduce((m, x) => ((m[x.why] = (m[x.why] ?? 0) + 1), m), {}),
  ).map(([why, n]) => ({ why, n })),
  screenshots: views.reduce((n, v) => n + Object.values(v.screenshots).filter(Boolean).length, 0),
  calls_on_every_page_load: [...shell].sort(),
};
writeFileSync(join(out, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);

const s = report.summary;
const md = [
  `# Route sweep`,
  '',
  `${report.base} on ${report.when}, routes from \`${report.routes_file}\`, seed prefix \`${report.prefix}\`. ${report.engine}, ${report.locale}, ${viewport.width} × ${viewport.height}, light and dark, reduced motion.`,
  '',
  `- ${s.routes} routes: ${s.rendered} rendered, ${s.failed} failed, ${s.not_opened} not opened`,
  `- ${s.views} views (pages and their tabs), ${s.views_with_console_errors} with console errors`,
  '',
  `- ${s.screenshots} screenshots, ${s.views_with_issues} views with layout, language or accessibility issues, ${s.views_with_refusals} with failed requests.`,
  `- ${report.navigation_cancellations.length} requests cancelled during navigation. See report.json for their originating views.`,
  '',
  ...(s.failed + s.not_opened
    ? [
        '## Routes that did not render',
        '',
        '| Route | Status | Why |',
        '|---|---|---|',
        ...report.routes
          .filter((r) => r.status !== 'rendered')
          .map((r) => `| \`${r.pattern}\` | ${r.status} | ${(r.why ?? '').replaceAll('\\', '\\\\').replaceAll('|', '\\|')} |`),
        '',
      ]
    : []),
  '## Text cut off',
  '',
  s.cut_text.length
    ? `${s.cut_text.length} places on ${s.views_that_cut_text} views cut a text off with no ellipsis and no way to read it whole, or scroll sideways with no cue (e2e/route-clip.mjs).`
    : 'No view cuts a text off with no ellipsis and no way to read it whole, and none scrolls sideways with no cue (e2e/route-clip.mjs).',
  '',
  ...(s.cut_text.length
    ? [
        '| View | What | Text | Where | By |',
        '|---|---|---|---|---|',
        ...s.cut_text.map(
          (c) =>
            `| \`${c.path}\`${c.tab ? ` › ${c.tab}` : ''} | ${c.kind === 'scroll' ? `scrolls sideways, ${c.px}px more` : `cut ${c.axis} by ${c.px}px`} | ${c.text.replaceAll('\\', '\\\\').replaceAll('|', '\\|')} | \`${c.where}\` | \`${c.by}\` |`,
        ),
        '',
      ]
    : []),
  ...(s.cut_on_purpose.length ? ['Left alone on purpose:', '', ...s.cut_on_purpose.map((c) => `- ${c.n} × ${c.why}`), ''] : []),
  '## Every route',
  '',
  '| Route | Path | State | Tabs | Calls | Refused | Console errors |',
  '|---|---|---|---|---|---|---|',
  ...report.routes.flatMap((r) =>
    r.views.length
      ? r.views.map(
          (v) =>
            `| \`${r.pattern}\` | \`${v.path}\` | ${v.state} | ${v.tab_ids?.join(', ') ?? ''} | ${v.calls.filter((c) => !shell.has(c.replace(/ ×\d+$/, ''))).length} own | ${v.refused.length + v.tabs.reduce((n, t) => n + t.refused.length, 0)} | ${v.console_errors.length + v.tabs.reduce((n, t) => n + t.console_errors.length, 0)} |`,
        )
      : [`| \`${r.pattern}\` | | ${r.status} | | | | |`],
  ),
  '',
  '## Calls on every page load',
  '',
  'Made by the window around the pages (a full load of any route); left out of the per-view lists below.',
  '',
  [...shell]
    .sort()
    .map((c) => `\`${c}\``)
    .join(', ') || '(none)',
  '',
  '## Each view',
  '',
  ...views.map((v) =>
    [
      `### \`${v.path}\`${v.tab ? ` › ${v.tab}` : ''}${v.state === 'rendered' ? '' : ` (${v.state})`}`,
      '',
      v.title ? `Title: ${v.title}. ` : '',
      Object.entries(v.screenshots)
        .map(([theme, path]) => (path ? `[${theme}](${path})` : `${theme} screenshot missing`))
        .join(' · '),
      ...v.issues.map((issue) => `- ${issue}`),
      '',
      `Calls: ${
        v.calls
          .filter((c) => !shell.has(c.replace(/ ×\d+$/, '')))
          .map((c) => `\`${c}\``)
          .join(', ') || "(only the shell's)"
      }`,
      ...(v.refused.length ? ['', `Refused: ${v.refused.map((c) => `\`${c}\``).join(', ')}`] : []),
      ...(v.console_errors.length ? ['', 'Console errors:', '', ...v.console_errors.map((e) => `- ${e.replace(/\n/g, ' ')}`)] : []),
      ...(v.state !== 'rendered' ? ['', `Why: ${v.detail}`] : []),
      '',
    ].join('\n'),
  ),
].join('\n');
writeFileSync(join(out, 'report.md'), md);
console.log(
  `\n${s.routes} routes: ${s.rendered} rendered, ${s.failed} failed, ${s.not_opened} not opened; ${s.views} views → ${out}/report.md`,
);

if (
  args.strict &&
  (!s.routes ||
    !s.views ||
    s.failed ||
    s.not_opened ||
    s.views_with_console_errors ||
    s.views_with_refusals ||
    s.views_with_issues ||
    s.screenshots !== 2 * s.views)
)
  process.exitCode = 1;
