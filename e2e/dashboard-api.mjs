#!/usr/bin/env node
// The API reference (/api) against a running Core, signed in as admin / vigil-admin-pw: the page in English
// and German, light and dark, at 390, 1440 and 1920 px (the list, and a read open with Try it's answer), then every
// function: the header's version and counts, Your API keys, the search and its count, the kinds as filters, a call
// opened by a press and closed by another, one opened by a link (and scrolled to), the arrow keys, curl and TypeScript
// with copy, Try it on a read with an answer and with Core's refusal, bad JSON said, a write's line instead of Try it,
// the admins-only mark, How to call at the foot, the language switched live, and a document that does not load. No
// console errors and no failed requests. Frames go to the folder given (default /tmp/vigil-shots/dash).
//   node e2e/dashboard-api.mjs <core> [<out dir>]
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { germanLeaks } from './leak-words.mjs';

const core = process.argv[2] ?? 'http://127.0.0.1:8492';
const out = process.argv[3] ?? '/tmp/vigil-shots/dash';
mkdirSync(out, { recursive: true });
const failures = [];
const check = (ok, what) => {
  console.log(ok ? '  ok  ' : '  FAIL', what);
  if (!ok) failures.push(what);
};
const browser = await chromium.launch();

async function open({ lang = 'en', theme = 'light', width = 1440, height = 900, clipboard = false } = {}) {
  const ctx = await browser.newContext({
    viewport: { width, height },
    colorScheme: theme,
    permissions: clipboard ? ['clipboard-read', 'clipboard-write'] : [],
  });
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
  // a refusal Try it asks for on purpose is the browser's "Failed to load resource" (4xx): `expect` lets it through
  const allowed = [];
  page.on('console', (m) => m.type() === 'error' && !allowed.some((re) => re.test(m.text())) && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('requestfailed', (r) => !/\/ws$/.test(r.url()) && errors.push(`failed ${r.url()} ${r.failure()?.errorText}`));
  page.on('response', (r) => r.status() >= 500 && errors.push(`${r.status()} ${r.url()}`));
  const res = await ctx.request.post(`${core}/auth/login`, { data: { username: 'admin', password: 'vigil-admin-pw' } });
  check(res.ok(), `signed in (${lang}, ${theme}, ${width})`);
  // the person's language is kept in Core: set it as the account menu does
  await ctx.request.post(`${core}/api/v1/SetUserLanguage`, { data: { language: lang } });
  return { ctx, page, errors, expect: (re) => allowed.push(re) };
}
const settle = (page, ms = 600) => page.waitForTimeout(ms);
const shot = (page, name) => page.screenshot({ path: join(out, `${name}.png`) });
const rows = (page) => page.locator('[data-call]');
async function load(page, path) {
  await page.goto(`${core}${path}`);
  await page.waitForSelector('[data-call]', { timeout: 15000 });
  await settle(page, 900);
}
const urlCall = (page) => new URL(page.url()).searchParams.get('call');

// what Core documents, to check the page against
const doc = await (await fetch(`${core}/openapi.json`)).json();
const calls = Object.entries(doc.paths).map(([p, v]) => ({
  name: p.slice('/api/v1/'.length),
  kind: v.post.tags[0],
  summary: v.post.summary && v.post.summary !== p.slice('/api/v1/'.length) ? v.post.summary : '',
  permission: v.post['x-permission'] ?? '',
  params: Object.keys(v.post.requestBody.content['application/json'].schema.properties ?? {}),
}));
const byKind = (k) => calls.filter((c) => c.kind === k).length;
const found = (q) =>
  calls.filter((c) => {
    const hay = `${c.name} ${c.summary} ${c.permission} ${c.params.join(' ')}`.toLowerCase();
    return q
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean)
      .every((w) => hay.includes(w));
  }).length;

// ------------------------------------------------------------------ every frame: en and de, light and dark, three widths
for (const lang of ['en', 'de'])
  for (const theme of ['light', 'dark'])
    for (const width of [390, 1440, 1920]) {
      const { ctx, page, errors } = await open({ lang, theme, width });
      await load(page, '/api');
      check((await page.evaluate(() => document.documentElement.lang)) === lang, `${lang} ${theme} ${width}: <html lang> is ${lang}`);
      check(
        (await page.evaluate(() => document.documentElement.classList.contains('dark'))) === (theme === 'dark'),
        `${lang} ${theme} ${width}: the ${theme} theme is worn`,
      );
      check((await rows(page).count()) === calls.length, `${lang} ${theme} ${width}: every call is a row (${calls.length})`);
      await shot(page, `api-${lang}-${theme}-${width}`);
      // the German page holds no English a person reads (e2e/leak-words.mjs; the API's own descriptions are lang="en")
      const leaks = async (what) => {
        if (lang !== 'de' || width !== 1440) return;
        const found = await germanLeaks(page, { names: ['admin'] });
        check(!found.length, `de ${theme}: ${what} has no English${found.length ? `: ${found.map((l) => l.line).join(' | ')}` : ''}`);
      };
      await leaks('the list');
      // a read open, with Try it's answer
      await load(page, '/api?call=read/ListServers');
      await page.locator('[data-try-run]').click();
      await page.waitForSelector('[data-try-answer]', { timeout: 10000 });
      await settle(page, 900);
      await shot(page, `api-${lang}-${theme}-${width}-open`);
      await leaks('an open read with its answer');
      check(errors.length === 0, `${lang} ${theme} ${width}: no console errors or failed requests (${errors.slice(0, 4).join(' | ')})`);
      await ctx.close();
    }

// ------------------------------------------------------------------ the functions, in English on the light theme
{
  const { ctx, page, errors, expect } = await open({ clipboard: true });
  await load(page, '/api');
  // the header: the version and the counts by kind, and the way to your API keys
  const head = await page.locator('[data-page-part="0"]').innerText();
  check(
    head.includes(`Version ${doc.info.version}`) &&
      head.includes(`${calls.length} calls`) &&
      head.includes(`${byKind('read')} reads, ${byKind('write')} writes, ${byKind('execute')} executions`),
    `the header says the version and the counts (${head.split('\n').slice(0, 2).join(' / ')})`,
  );
  check((await page.locator('a[href="/profile?tab=keys"]').count()) === 1, 'Your API keys opens the API keys tab of your account');
  // the kinds' cards, each with its count and what the kind does
  for (const [k, words] of [
    ['read', 'they answer at once and change nothing'],
    ['write', 'they change config and are recorded in Activity'],
    ['execute', 'they start work and answer with the run that tracks it'],
  ]) {
    const card = await page.locator(`#api-${k}`).innerText();
    check(card.includes(`${byKind(k)} · ${words}`), `the ${k} card says its count and what it does`);
  }
  // the admins-only mark on every call only admins may make
  const admins = calls.filter((c) => c.permission === 'Admin').length;
  check(
    (await page.locator('[data-call] [aria-label="Admins only"]').count()) === admins,
    `the admins-only mark on the ${admins} admins' calls`,
  );
  // How to call at the foot, without a link to the page it is on
  check(await page.getByText('How to call with a key').isVisible(), 'How to call with a key at the foot');
  check((await page.locator('[data-page-slot] a[href="/api"]').count()) === 0, 'How to call has no link to the page it is on');

  // the search: by name, by a param, by what it does; its count; nothing found is said
  const search = page.locator('[data-filter-bar] input');
  for (const q of ['GetTag', 'user_group', 'blueprint yaml']) {
    await search.fill(q);
    await settle(page, 300);
    const n = found(q);
    check(
      (await rows(page).count()) === n && (await page.locator('[data-call-count]').innerText()) === `${n} ${n === 1 ? 'call' : 'calls'}`,
      `searching "${q}" shows ${n} and says so (${await page.locator('[data-call-count]').innerText()})`,
    );
  }
  await search.fill('user_group');
  await settle(page, 300);
  await shot(page, 'api-en-light-1440-search');
  await search.fill('zzz-no-such-call');
  await settle(page, 300);
  check(
    (await rows(page).count()) === 0 && (await page.getByText('none has “zzz-no-such-call” in its name, params or permission').isVisible()),
    'a search that finds nothing says so',
  );
  await shot(page, 'api-en-light-1440-none');
  await search.fill('');
  await settle(page, 300);
  check(
    (await rows(page).count()) === calls.length && (await page.locator('[data-call-count]').count()) === 0,
    'an empty search shows every call',
  );

  // the kinds as filters: one at a time, pressed again to show every one
  await page.locator('[data-kind=write]').click();
  await settle(page, 400);
  check(
    (await rows(page).count()) === byKind('write') &&
      (await page.locator('#api-read').count()) === 0 &&
      (await page.locator('#api-write').innerText()).includes(`${byKind('write')} of ${byKind('write')}`),
    'Writes shows the writes alone',
  );
  await shot(page, 'api-en-light-1440-writes');
  await page.locator('[data-kind=execute]').click();
  await settle(page, 400);
  check((await rows(page).count()) === byKind('execute'), 'Executions shows the executions alone');
  await search.fill('app');
  await settle(page, 300);
  const appExec = calls
    .filter((c) => c.kind === 'execute')
    .filter((c) => `${c.name} ${c.summary} ${c.permission} ${c.params.join(' ')}`.toLowerCase().includes('app')).length;
  check((await rows(page).count()) === appExec, `a search and a kind together (${appExec})`);
  await search.fill('');
  await page.locator('[data-kind=execute]').click();
  await settle(page, 400);
  check((await rows(page).count()) === calls.length, 'the kind pressed again shows every call');

  // a call opened by a press, in the address; a press again closes it
  await page.locator('[data-call="write/CreateTag"]').click();
  await settle(page);
  check(urlCall(page) === 'write/CreateTag', `a press opens the call in the address (${urlCall(page)})`);
  const detail = page.locator('[data-call-detail]');
  check((await detail.count()) === 1, 'one call open');
  const text = await detail.innerText();
  check(
    text.includes('POST /api/v1/CreateTag') && text.includes('Needs') && text.includes('At once, and the change is recorded in Activity'),
    'its facts: the call, what it needs, how it answers',
  );
  check(
    (await page.locator('[data-no-try]').innerText()).startsWith('Writes and executions make changes') &&
      (await page.locator('[data-try-run]').count()) === 0,
    'a write says why it has no Try it',
  );
  check(
    (await detail.locator('[role=table] [role=row]').count()) > 0 && text.includes('required'),
    'its params as a table, the required marked',
  );
  await shot(page, 'api-en-light-1440-write');
  // the other kind of answer: an execution's
  await page.locator('[data-call="write/CreateTag"]').click();
  await settle(page);
  check(urlCall(page) === null && (await detail.count()) === 0, 'a press again closes it');

  // curl and TypeScript, each copied
  await load(page, '/api?call=execute/DeployApp');
  const code = () => page.locator('[data-slot=code-tabs] [role=tabpanel]:visible').innerText();
  check((await code()).includes(`curl -X POST ${core}/api/v1/DeployApp`), 'Call it starts as curl, against this Core');
  await page.locator('[data-slot=code-tabs] button[aria-label^="Copy"]').click();
  await settle(page, 400);
  check((await page.evaluate(() => navigator.clipboard.readText())).startsWith(`curl -X POST ${core}/api/v1/DeployApp`), 'curl is copied');
  await page.getByRole('tab', { name: 'TypeScript' }).click();
  await settle(page);
  check((await code()).includes("vigil.executeAndWait('DeployApp'"), 'TypeScript follows an execution to its end');
  await page.locator('[data-slot=code-tabs] button[aria-label^="Copy"]').click();
  await settle(page, 400);
  check((await page.evaluate(() => navigator.clipboard.readText())).includes('new VigilClient('), 'TypeScript is copied');
  check((await detail.innerText()).includes('The run that tracks the work'), 'an execution answers with its run');

  // a link to a call opens it and scrolls to it; the arrow keys move through the calls
  await load(page, '/api?call=read/GetTag');
  const box = await page.locator('[data-call="read/GetTag"]').boundingBox();
  check(!!box && box.y >= 0 && box.y < 300, `a link opens its call and scrolls to it (row at ${Math.round(box?.y ?? -1)} px)`);
  check(
    (await detail.count()) === 1 && (await page.locator('[data-call="read/GetTag"]').getAttribute('aria-expanded')) === 'true',
    'the linked call is open',
  );
  const order = await rows(page).evaluateAll((els) => els.map((e) => e.getAttribute('data-call')));
  const at = order.indexOf('read/GetTag');
  await page.locator('[data-call="read/GetTag"]').focus();
  await page.keyboard.press('ArrowDown');
  await settle(page);
  check(
    urlCall(page) === order[at + 1] && (await page.evaluate(() => document.activeElement?.getAttribute('data-call'))) === order[at + 1],
    `ArrowDown opens the next call and moves to it (${urlCall(page)})`,
  );
  await page.keyboard.press('ArrowUp');
  await settle(page);
  check(urlCall(page) === 'read/GetTag', 'ArrowUp goes back');
  await page.keyboard.press('Enter');
  await settle(page);
  check(urlCall(page) === null, 'Enter on the open call closes it');
  await page.keyboard.press('Enter');
  await settle(page);

  // Try it: bad JSON said and nothing run; Core's refusal said; a good answer as a tree
  const params = page.locator('[data-try-params]');
  const run = page.locator('[data-try-run]');
  await params.fill('{ "tag": ');
  await settle(page, 300);
  check(
    (await page.locator('[data-slot=field-error]').innerText()).startsWith('Not JSON:') &&
      (await run.getAttribute('aria-disabled')) === 'true',
    'params that are not JSON are said, and Run waits',
  );
  await params.fill('[1]');
  await settle(page, 300);
  check(
    (await page.locator('[data-slot=field-error]').innerText()).includes('The params are a JSON object'),
    'params that are not an object are said',
  );
  await shot(page, 'api-en-light-1440-bad-json');
  // a param left out: Core refuses before the call runs (err.api.paramMissing)
  await params.fill('{}');
  await settle(page, 300);
  check(
    (await page.locator('[data-slot=field-error]').count()) === 0 && (await run.getAttribute('aria-disabled')) !== 'true',
    'good params: no error, Run is ready',
  );
  expect(/status of 40\d/);
  await run.click();
  await page.waitForSelector('[data-try-refusal]', { timeout: 10000 });
  await settle(page, 400);
  const refusal = await page.locator('[data-try-refusal]').innerText();
  check(
    refusal === 'tag is required' && (await page.getByText('Core said no').isVisible()),
    `Core's refusal is said in its words (${refusal})`,
  );
  await shot(page, 'api-en-light-1440-refusal');
  await load(page, '/api?call=read/ListTags');
  await page.locator('[data-try-run]').click();
  await page.waitForSelector('[data-try-answer]', { timeout: 10000 });
  await settle(page, 900);
  check(
    (await page.locator('[data-try-answer]').count()) === 1 && (await page.locator('[data-try-refusal]').count()) === 0,
    'a good answer as a JSON tree',
  );
  await shot(page, 'api-en-light-1440-answer');

  // the language switched live: every word on the page is the one a fresh load in German says
  await load(page, '/api?call=read/GetTag');
  const pageWords = () => page.locator('[data-page-slot]').innerText();
  for (const [to, name] of [
    ['de', 'Deutsch'],
    ['en', 'English'],
  ]) {
    await page.locator('aside, [data-slot=page-shell]').locator('[data-slot=popover-trigger]').filter({ hasText: 'admin' }).first().click();
    await settle(page);
    await page.getByRole('radio', { name }).click();
    await page.waitForTimeout(1200);
    await page.keyboard.press('Escape');
    await settle(page);
    const live = await pageWords();
    const fresh = await open({ lang: to });
    await load(fresh.page, '/api?call=read/GetTag');
    const want = await fresh.page.locator('[data-page-slot]').innerText();
    await fresh.ctx.close();
    const off = live.split('\n').filter((l, i) => l !== want.split('\n')[i]);
    check(live === want, `after the switch to ${name} every word is ${name} (${off.slice(0, 4).join(' | ')})`);
  }
  check(errors.length === 0, `functions: no console errors or failed requests (${errors.slice(0, 4).join(' | ')})`);
  await ctx.close();
}

// ------------------------------------------------------------------ a document that does not load says so, with Try again
{
  const { ctx, page } = await open();
  await page.route('**/openapi.json', (r) => r.fulfill({ status: 500, body: 'no' }));
  await page.goto(`${core}/api`);
  await page.waitForSelector('text=The API document did not load', { timeout: 15000 });
  await settle(page);
  check((await rows(page).count()) === 0 && (await page.getByText('none has').count()) === 0, 'a failed read is said, never "no calls"');
  await shot(page, 'api-en-light-1440-failed');
  await page.unroute('**/openapi.json');
  await page.getByRole('button', { name: 'Try again' }).click();
  await page.waitForSelector('[data-call]', { timeout: 15000 });
  check((await rows(page).count()) === calls.length, 'Try again reads it again');
  await ctx.close();
}

await browser.close();
if (failures.length) {
  console.log(`\n${failures.length} failed`);
  process.exit(1);
}
console.log('\nevery check passed');
