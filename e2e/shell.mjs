#!/usr/bin/env node
// The window against a running Core (e2e/README.md), signed in as admin / vigil-admin-pw: in English on the
// light theme and in German on the dark one, every place of lib/places.ts in the sidebar, the Built with Etro credit in the account menu,
// G then a letter, the command bar (Command K), the shortcut sheet, the account popover, Activity, the drawer under
// 840 px, the theme switch and the language switched live, with no console error. Frames go to the folder given
// (default e2e/.artifacts/shell).
//   node e2e/shell.mjs <core> [<out dir>] [en|de]
import { fileURLToPath } from 'node:url';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, request } from 'playwright-core';

const core = process.argv[2] ?? 'http://127.0.0.1:8462';
const out = process.argv[3] ?? fileURLToPath(new URL('.artifacts/shell', import.meta.url));
const only = process.argv[4];
mkdirSync(out, { recursive: true });
const failures = [];
const check = (ok, what) => {
  console.log(ok ? '  ok  ' : '  FAIL', what);
  if (!ok) failures.push(what);
};
const browser = await chromium.launch();

async function open({ lang = 'en', theme = 'light', width = 1440, height = 900 } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, colorScheme: theme, serviceWorkers: 'allow' });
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
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text() + ' ' + m.location().url));
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('requestfailed', (r) => !/\/ws$/.test(r.url()) && errors.push(`failed ${r.url()} ${r.failure()?.errorText}`));
  page.on('response', (r) => r.status() >= 500 && errors.push(`${r.status()} ${r.url()}`));
  // signed in through the API: the session cookie, then the app
  const res = await ctx.request.post(`${core}/auth/login`, { data: { username: 'admin', password: 'vigil-admin-pw' } });
  check(res.ok(), `signed in (${lang}, ${theme})`);
  return { ctx, page, errors };
}
/** every word the window says (the sidebar's places, group headings, search, account, the page) */
const words = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('[data-slot=page-shell] :is(nav, button, [data-page-slot]) :is(span, a, h1, h2, p, div):not(:has(*))')]
      .map((e) => e.textContent?.trim())
      .filter(Boolean),
  );
/** words with their figures masked (`26 sign-ins by 1 person` → `# sign-ins by # person`): a figure is live data */
const masked = (ws) => ws.map((w) => w.replace(/\d+/g, '#'));
/**
 * every count the window shows (the places' counts in the sidebar, the top bar's badges: Activity's new runs, open
 * alerts) as written: a whole number, or 99+ at most
 */
const counts = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('[data-slot=page-shell] :is([data-slot=sidebar-menu-badge], [data-slot=badge])')].map((e) =>
      (e.textContent ?? '').trim(),
    ),
  );
const countsWhole = (xs) => xs.every((x) => /^(0|[1-9]\d*)\+?$/.test(x));
/**
 * the window's words once it has settled: the socket live and every section read (no line still saying it is on its
 * way, as "Reading the audit log…" and "Connecting…" do, nothing marked busy), and the same words twice, half a second
 * apart (a count still arriving). Gives up waiting after 15 s and returns what it reads then.
 */
async function settled(page, ms = 15000) {
  const t0 = Date.now();
  let last = null;
  for (;;) {
    const ws = await words(page);
    const busy = await page.locator('[data-page-slot] [aria-busy=true]').count();
    const reading = ws.some((w) => w.endsWith('…'));
    if (!busy && !reading && last === ws.join('|')) return ws;
    if (Date.now() - t0 > ms) return ws;
    last = ws.join('|');
    await page.waitForTimeout(500);
  }
}
/** the window's words in a language, from a fresh load of `/` in it, once it has settled */
async function freshWords(lang) {
  const { ctx, page } = await open({ lang });
  await ctx.request.post(`${core}/api/v1/SetUserLanguage`, { data: { language: lang } });
  await page.goto(`${core}/`);
  await page.waitForSelector('nav[aria-label] a[href="/apps"]', { timeout: 15000 });
  const w = await settled(page);
  const c = await counts(page);
  check(countsWhole(c), `${lang}: every count a fresh window shows is a whole number, never below 0 (${c.join(', ')})`);
  await ctx.close();
  return w;
}
// Activity's count of new runs is cleared by looking (the popover checks below open it): what came since the last look
// is seen first, so a fresh load and the window that looked say the same (a scheduled run at 03:00 had a fresh load
// say "3" beside Activity that the window under test, having looked, no longer did)
{
  const api = await request.newContext({ baseURL: core });
  await api.post('/auth/login', { data: { username: 'admin', password: 'vigil-admin-pw' } });
  check((await api.post('/api/v1/SetLastSeenActivity', { data: {} })).ok(), 'the runs so far are seen');
  await api.dispose();
}
const fresh = { en: await freshWords('en'), de: await freshWords('de') };
check(fresh.en.join('|') !== fresh.de.join('|'), 'English and German windows differ');
const shot = (page, name) => page.screenshot({ path: join(out, `${name}.png`) });
const settle = (page) => page.waitForTimeout(700);

for (const [lang, theme] of [
  ['en', 'light'],
  ['de', 'dark'],
]) {
  if (only && only !== lang) continue;
  const { ctx, page, errors } = await open({ lang, theme });
  // the person's language is kept in Core (SetUserLanguage): set it as the account popover does
  await ctx.request.post(`${core}/api/v1/SetUserLanguage`, { data: { language: lang } });
  await page.goto(`${core}/`);
  await page.waitForSelector('nav[aria-label] a[href="/apps"]', { timeout: 15000 });
  await settle(page);
  check((await page.evaluate(() => document.documentElement.lang)) === lang, `${lang}: <html lang> is ${lang}`);
  check(
    (await page.evaluate(() => document.documentElement.classList.contains('dark'))) === (theme === 'dark'),
    `${lang}: the ${theme} theme is worn`,
  );
  check(
    (await page.locator('[data-page-slot] [data-page-part="0"]').count()) > 0 && (await page.locator('[data-not-found]').count()) === 0,
    `${lang}: the dashboard draws`,
  );
  await shot(page, `shell-${lang}-${theme}-dashboard`);
  // every place of lib/places.ts in the sidebar (Schedules and Events are tabs of Workflows and Activity, not places)
  const places = await page.locator('nav[aria-label] a').evaluateAll((as) => as.map((a) => a.getAttribute('href')));
  check(
    ['/', '/apps', '/builds', '/sandboxes', '/servers', '/containers', '/swarms', '/terminals', '/workflows', '/blueprints', '/secrets']
      .concat(['/approvals', '/audit', '/activity', '/alerts'])
      .every((h) => places.includes(h)) &&
      !places.includes('/schedules') &&
      !places.includes('/events'),
    `${lang}: the places (${places.join(' ')})`,
  );
  await page.goto(`${core}/`);
  await page.waitForSelector('nav[aria-label] a[href="/apps"]', { timeout: 15000 });
  await settle(page);
  // Etro's credit: not in the sidebar's foot, at the foot of the account menu, linking to Etro
  check(
    (await page.locator('aside a[data-slot=built-with-etro], [data-slot=sidebar] a[data-slot=built-with-etro]').count()) === 0,
    `${lang}: no credit in the sidebar's foot`,
  );
  await page.locator('aside, [data-slot=page-shell]').locator('[data-slot=popover-trigger]').filter({ hasText: 'admin' }).first().click();
  await page.waitForTimeout(500);
  const credit = page.locator('[data-slot=popover-content] a[data-slot=built-with-etro]');
  check(
    (await credit.count()) === 1 &&
      (await credit.getAttribute('href')) === 'https://etro.mako-code.dev' &&
      /Built with Etro/.test(await credit.innerText()),
    `${lang}: the Built with Etro credit at the foot of the account menu`,
  );
  await shot(page, `shell-${lang}-${theme}-account-credit`);
  await page.keyboard.press('Escape');
  await settle(page);
  // G then a letter
  await page.keyboard.press('g');
  await page.keyboard.press('s');
  await page.waitForURL(/\/servers$/);
  await settle(page);
  check(page.url().endsWith('/servers'), `${lang}: G S goes to Servers`);
  // the tab and the crumbs say the page's name from its data, never the header's text
  const crumbs = (await page.locator('header nav').first().innerText()).replace(/\s+/g, ' ');
  check(
    /^Server(s)? · /.test(await page.title()) && /Server(s)?/.test(crumbs),
    `${lang}: the tab and the crumbs name the place (${await page.title()} | ${crumbs})`,
  );
  await shot(page, `shell-${lang}-${theme}-servers`);
  // ⌘K
  await page.keyboard.press('Meta+k');
  await page.waitForSelector('[role=dialog] input', { timeout: 5000 });
  await settle(page);
  await shot(page, `shell-${lang}-${theme}-command-bar`);
  await page.keyboard.type('set');
  await settle(page);
  await shot(page, `shell-${lang}-${theme}-command-bar-typed`);
  await page.keyboard.press('Escape');
  await settle(page);
  // a page that is a tab of a place (or of Your account) is found in the command bar by its name, in the language worn
  // and in English, and leads to its tab
  const tabNames =
    lang === 'de'
      ? [
          ['Benachrichtigungen', '/alerts?tab=channels'],
          ['Notifications', '/alerts?tab=channels'],
          ['Darstellung', '/profile?tab=appearance'],
        ]
      : [
          ['Notifications', '/alerts?tab=channels'],
          ['Appearance', '/profile?tab=appearance'],
        ];
  for (const [q, to] of [['Schedules', '/workflows?tab=schedules'], ['Events', '/activity?tab=events'], ...tabNames]) {
    await page.keyboard.press('Meta+k');
    await page.waitForSelector('[role=dialog] input', { timeout: 5000 });
    // the bar empties its field as it opens (Etro's command bar, an effect after the first paint): type after that
    await page.waitForTimeout(200);
    await page.keyboard.type(q);
    await page.waitForTimeout(400);
    await page.keyboard.press('Enter');
    await page.waitForTimeout(800);
    const at = new URL(page.url());
    check(at.pathname + at.search === to, `${lang}: "${q}" in the command bar leads to ${to} (${at.pathname + at.search})`);
  }
  // every settings page is found by its name
  await page.keyboard.press('Meta+k');
  await page.waitForSelector('[role=dialog] input', { timeout: 5000 });
  await page.waitForTimeout(200);
  await page.keyboard.type(lang === 'de' ? 'Sicherheitsrichtlinie' : 'Security policy');
  await page.waitForTimeout(400);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(800);
  check(new URL(page.url()).pathname === '/settings/security', `${lang}: a settings page is found by its name (${page.url()})`);
  await page.goto(`${core}/servers`);
  await page.waitForSelector('nav[aria-label] a[href="/apps"]', { timeout: 15000 });
  await settle(page);
  // the keys sheet
  await page.keyboard.press('Shift+?');
  await page.waitForSelector('[role=dialog]', { timeout: 5000 });
  await settle(page);
  await shot(page, `shell-${lang}-${theme}-keys`);
  await page.keyboard.press('Escape');
  await settle(page);
  // the account menu: the theme, the language, then what is the person's own, and sign out (Settings is not in it)
  await page.locator('aside, [data-slot=page-shell]').locator('[data-slot=popover-trigger]').filter({ hasText: 'admin' }).first().click();
  await settle(page);
  await shot(page, `shell-${lang}-${theme}-account`);
  const items = (await page.locator('[data-slot=popover-content] nav button').allInnerTexts()).map((s) => s.replace(/\s+/g, ' ').trim());
  const want =
    lang === 'de'
      ? ['Dein Konto', 'Darstellung…', 'Tastenkürzel ?', 'API-Referenz', 'Dokumentation', 'Abmelden']
      : ['Your account', 'Appearance…', 'Keyboard shortcuts ?', 'API reference', 'Documentation', 'Sign out'];
  check(items.join('|') === want.join('|'), `${lang}: the account menu's items (${items.join(', ')})`);
  check(
    (await page.locator('[data-slot=popover-content] [role=radiogroup]').count()) >= 2,
    `${lang}: the account menu's theme and language`,
  );
  // the colour: seven pairs, each a swatch in its own colour; one pressed is worn at once and kept
  check(
    (await page.locator('[data-slot=popover-content] [data-pair]').count()) === 7,
    `${lang}: the account menu offers seven colour pairs`,
  );
  const wear = lang === 'de' ? 'azure' : 'fuchsia';
  await page.locator(`[data-slot=popover-content] [data-pair=${wear}]`).click();
  await page.waitForTimeout(1200);
  const worn = await page.evaluate(() => [document.documentElement.dataset.palette, localStorage.getItem('vigil:palette')]);
  check(worn[0] === wear && worn[1] === wear, `${lang}: a swatch wears its pair and keeps it (${worn.join(', ')})`);
  await shot(page, `shell-${lang}-${theme}-account-${wear}`);
  await page.locator('[data-slot=popover-content] [data-pair=current]').click();
  await page.waitForTimeout(900);
  await page.keyboard.press('Escape');
  // Settings: one vertical nav at a time; its pages in five groups in place of the places, "Back to Vigil" at its top
  await page.locator('a[href="/settings"]').first().click();
  await page.waitForSelector('[data-settings-nav]', { timeout: 10000 });
  await settle(page);
  const settingsLinks = await page.locator('[data-settings-nav] a').evaluateAll((as) => as.map((a) => a.getAttribute('href')));
  check(
    settingsLinks.length === 19 &&
      settingsLinks[0] === '/servers' &&
      (await page.locator('nav[aria-label] a[href="/apps"]').count()) === 0 &&
      (await page.locator('[data-settings-nav] [role=group]').count()) === 5,
    `${lang}: Settings shows its 18 pages in 5 groups in place of the places (${settingsLinks.join(' ')})`,
  );
  await shot(page, `shell-${lang}-${theme}-settings`);
  await page.locator('[data-back-to-vigil]').click();
  await page.waitForURL(/\/servers$/, { timeout: 10000 });
  await settle(page);
  check(
    (await page.locator('nav[aria-label] a[href="/apps"]').count()) === 1,
    `${lang}: Back to Vigil goes back to Servers and its places`,
  );
  // Activity and alerts
  await page.locator('header button[title]').nth(0).click();
  await settle(page);
  await shot(page, `shell-${lang}-${theme}-activity`);
  await page.keyboard.press('Escape');
  // the drawer under 840 px
  await page.setViewportSize({ width: 700, height: 900 });
  await settle(page);
  await shot(page, `shell-${lang}-${theme}-narrow`);
  await page.locator('header button').first().click();
  await settle(page);
  await shot(page, `shell-${lang}-${theme}-narrow-drawer`);
  // a phone (390 px): bottom tabs Dashboard, Apps, Servers, Alerts and More; More opens the drawer with every place
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${core}/`);
  await page.waitForSelector('[data-slot=bottom-tabs]', { timeout: 15000 });
  await settle(page);
  const tabs = (await page.locator('[data-slot=bottom-tabs-tab]').allInnerTexts()).map((s) => s.trim());
  check(
    tabs.join('|') === (lang === 'de' ? 'Dashboard|Apps|Server|Alerts|Mehr' : 'Dashboard|Apps|Servers|Alerts|More'),
    `${lang}: the phone's bottom tabs (${tabs.join(', ')})`,
  );
  await shot(page, `shell-${lang}-${theme}-phone`);
  await page.locator('[data-slot=bottom-tabs-tab][data-tab=apps]').click();
  await page.waitForURL(/\/apps$/, { timeout: 10000 });
  await settle(page);
  check(
    (await page.locator('[data-slot=bottom-tabs-tab][data-tab=apps]').getAttribute('aria-current')) === 'page',
    `${lang}: the Apps tab goes to Apps and is lit`,
  );
  await page.locator('[data-slot=bottom-tabs-tab][data-tab=more]').click();
  await settle(page);
  check(
    (await page.locator('[role=dialog] nav[aria-label] a[href="/workflows"]').count()) === 1,
    `${lang}: More opens the drawer with every place`,
  );
  await shot(page, `shell-${lang}-${theme}-phone-more`);
  await page.keyboard.press('Escape');
  await settle(page);
  // the theme switch in the top bar, and the language switched live from the account popover
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.keyboard.press('Escape');
  await settle(page);
  const was = await page.evaluate(() => document.documentElement.classList.contains('dark'));
  await page.locator('header [data-slot=theme-toggle], header button[aria-pressed]').last().click();
  await page.waitForTimeout(1200);
  check(
    (await page.evaluate(() => document.documentElement.classList.contains('dark'))) !== was,
    `${lang}: the theme switch turns the theme`,
  );
  await shot(page, `shell-${lang}-theme-switched`);
  // the account menu shows the theme chosen elsewhere (one choice: theme.ts themeChoice), and sets it back
  await page.locator('aside, [data-slot=page-shell]').locator('[data-slot=popover-trigger]').filter({ hasText: 'admin' }).first().click();
  await settle(page);
  const shown = await page.locator('[data-slot=popover-content] [role=radiogroup]').first().locator('[aria-checked=true]').innerText();
  check(
    shown.trim() === (was ? (lang === 'de' ? 'Hell' : 'Light') : lang === 'de' ? 'Dunkel' : 'Dark'),
    `${lang}: the account menu shows the theme just chosen (${shown})`,
  );
  await page
    .locator('[data-slot=popover-content] [role=radiogroup]')
    .first()
    .getByRole('radio')
    .nth(was ? 1 : 0)
    .click();
  await page.waitForTimeout(800);
  check((await page.evaluate(() => document.documentElement.classList.contains('dark'))) === was, `${lang}: and sets it back`);
  await page.keyboard.press('Escape');
  // the language switched live, there and back: every word of the window is the one a fresh load in it says
  await page.goto(`${core}/`);
  await page.waitForSelector('nav[aria-label] a[href="/apps"]', { timeout: 15000 });
  await settle(page);
  const otherLang = lang === 'en' ? 'de' : 'en';
  for (const [to, name] of [
    [otherLang, otherLang === 'de' ? 'Deutsch' : 'English'],
    [lang, lang === 'de' ? 'Deutsch' : 'English'],
  ]) {
    await page.locator('aside, [data-slot=page-shell]').locator('[data-slot=popover-trigger]').filter({ hasText: 'admin' }).first().click();
    await settle(page);
    await page.getByRole('radio', { name }).click();
    await page.waitForTimeout(1200);
    await page.keyboard.press('Escape');
    await settle(page);
    check((await page.evaluate(() => document.documentElement.lang)) === to, `${lang}: the language switches live to ${name}`);
    // the Dashboard's figures are live (a load, the sign-ins this run makes, "now" turning "1 minute ago"): a fresh load
    // in that language now, and both with their figures masked, so a word left in the other language still counts
    let want = masked(await freshWords(to));
    let now = masked(await settled(page));
    // both windows are live (a time crosses a minute between the two, "59 seconds ago" then "1 minute ago"; a count
    // moves): a second fresh load and a second look, once, before a difference counts
    if (now.join('|') !== want.join('|')) {
      want = masked(await freshWords(to));
      now = masked(await settled(page));
    }
    // a count in the sidebar may still be on its way (it is read again on its own clock): wait a few seconds for the
    // window to say what a fresh load says before it counts as different
    for (let i = 0; i < 10 && now.join('|') !== want.join('|'); i++) {
      await page.waitForTimeout(500);
      now = masked(await words(page));
    }
    const c = await counts(page);
    check(countsWhole(c), `${lang}: after the switch to ${name} every count is a whole number, never below 0 (${c.join(', ')})`);
    const missing = want.filter((w) => !now.includes(w));
    const extra = now.filter((w) => !want.includes(w));
    const off = [...missing.map((w) => `-${w}`), ...extra.map((w) => `+${w}`)];
    check(now.join('|') === want.join('|'), `${lang}: after the switch to ${name} every word is ${name} (${off.slice(0, 6).join(', ')})`);
    await shot(page, `shell-${lang}-switched-to-${name}`);
  }
  check(errors.length === 0, `${lang}: no console errors (${errors.slice(0, 5).join(' | ')})`);
  await ctx.request.post(`${core}/api/v1/SetUserLanguage`, { data: { language: 'en' } });
  await ctx.close();
}
// the night sky: on by default and turning; off from the command bar it goes, and stays off; under Reduce motion it
// holds still at its hour
for (const reduced of [false, true]) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: reduced ? 'reduce' : 'no-preference' });
  await ctx.addInitScript(() => {
    if (sessionStorage.getItem('sky')) return;
    sessionStorage.setItem('sky', '1');
    localStorage.removeItem('vigil:sky');
  });
  await ctx.request.post(`${core}/auth/login`, { data: { username: 'admin', password: 'vigil-admin-pw' } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const how = reduced ? 'under Reduce motion' : 'with motion';
  await page.goto(`${core}/apps`);
  await page.waitForSelector('[data-sky][data-lit]', { timeout: 15000 });
  await page.waitForTimeout(800);
  const turn = await page.evaluate(() => {
    const cs = getComputedStyle(document.querySelector('.sky-turn'));
    return { name: cs.animationName, rotate: cs.rotate };
  });
  check(
    reduced ? turn.name === 'none' && turn.rotate !== 'none' : turn.name === 'sky-turn',
    `the night sky is on by default and ${reduced ? 'holds still at its hour' : 'turns'} ${how} (${JSON.stringify(turn)})`,
  );
  await shot(page, `shell-sky-on${reduced ? '-reduced' : ''}`);
  for (const want of ['off', 'on']) {
    await page.keyboard.press('Meta+k');
    await page.waitForSelector('[role=dialog] input', { timeout: 5000 });
    await page.waitForTimeout(200);
    await page.keyboard.type('night sky');
    await page.waitForTimeout(400);
    await page.keyboard.press('Enter');
    await page.waitForTimeout(1500);
    if (want === 'off') {
      await page.reload();
      await page.waitForSelector('nav[aria-label] a[href="/apps"]', { timeout: 15000 });
      await page.waitForTimeout(800);
      check(
        (await page.locator('[data-sky]').count()) === 0 && (await page.evaluate(() => localStorage.getItem('vigil:sky'))) === 'off',
        `the command bar turns the night sky off, and it stays off ${how}`,
      );
      await shot(page, `shell-sky-off${reduced ? '-reduced' : ''}`);
    } else check((await page.locator('[data-sky][data-lit]').count()) === 1, `and on again ${how}`);
  }
  check(errors.length === 0, `the night sky ${how}: no errors (${errors.join(' | ')})`);
  await ctx.close();
}
await browser.close();
console.log(failures.length ? `\n${failures.length} failed` : '\nall passed');
process.exit(failures.length ? 1 : 0);
