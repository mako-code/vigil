#!/usr/bin/env node
// The Automate pages against a running Core seeded by e2e/automate-seed.mjs (e2e/README.md), signed in as
// admin / vigil-admin-pw: the Workflows list and its row growing into the workflow's page; Workflows › Schedules
// with its search, its filter and a schedule's switch (turned on and back off, checked in Core); a
// workflow's Run opening its Runs tab and the run's steps; Run with inputs; the Steps editor (a call added, moved with
// Alt+Up, saved, then taken out again); Triggers read back as typed; Settings saved and put back; New workflow made
// from a starting point with a schedule and opened on its steps; New blueprint written here, made, its first look at
// what it would create shown and nothing applied (both deleted after); a blueprint's tabs, Check now, a change's diff
// and the export sheet (ExportAllResources asked only while the sheet is open); the language switched
// live on a workflow's page; every page in English and German, light and dark, at 390, 1440 and 1920, with no console
// error and no failed request. Frames go to the folder given (default /tmp/vigil-shots/auto); with --docs, the
// docs' screenshots of these pages (docs/site/public/shots) too.
//   node e2e/automate.mjs <core> [<out dir>] [--docs] [--no-matrix]
import { fileURLToPath } from 'node:url';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const core = args[0] ?? 'http://127.0.0.1:8485';
const out = args[1] ?? '/tmp/vigil-shots/auto';
const docs = process.argv.includes('--docs');
const matrix = !process.argv.includes('--no-matrix');
mkdirSync(out, { recursive: true });
const failures = [];
const check = (ok, what) => {
  console.log(ok ? '  ok  ' : '  FAIL', what);
  if (!ok) failures.push(what);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.launch();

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
  const asked = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('requestfailed', (r) => !/\/ws$/.test(r.url()) && errors.push(`failed ${r.url()} ${r.failure()?.errorText}`));
  page.on('response', (r) => r.status() >= 400 && errors.push(`${r.status()} ${r.url()}`));
  page.on('request', (r) => r.url().includes('/api/v1/') && asked.push(r.url().split('/api/v1/')[1]));
  const ok = (await ctx.request.post(`${core}/auth/login`, { data: { username: 'admin', password: 'vigil-admin-pw' } })).ok();
  if (!ok) check(false, 'signed in');
  await ctx.request.post(`${core}/api/v1/SetUserLanguage`, { data: { language: lang } });
  const call = async (n, params = {}) => (await ctx.request.post(`${core}/api/v1/${n}`, { data: params })).json();
  return { ctx, page, errors, asked, call };
}
const settle = (page, ms = 900) => page.waitForTimeout(ms);
const go = async (page, path) => {
  await page.goto(`${core}${path}`);
  await page.waitForSelector('[data-page-part="0"]', { timeout: 20000 });
  await settle(page);
};
const heading = (page) => page.evaluate(() => document.querySelector('[data-page-part="0"] h1')?.textContent?.trim() ?? '');

// ---------------------------------------------------------------- the flows, in English on the light theme
{
  const { ctx, page, errors, asked, call } = await open();
  const wfs = await call('ListWorkflows');
  const nightly = wfs.find((w) => w.name === 'auto-nightly');
  const everything = wfs.find((w) => w.name === 'auto-everything');
  check(!!nightly && !!everything, 'the seed is there (node e2e/automate-seed.mjs <core>)');
  if (!nightly || !everything) process.exit(1);
  // a step an earlier run left behind goes, so the editor starts from the seed's two
  const seeded = (await call('GetWorkflow', { workflow: nightly.id })).config.steps;
  if (seeded.some((s) => s.name === 'auto-added'))
    await call('UpdateWorkflow', { workflow: nightly.id, config: { steps: seeded.filter((s) => s.name !== 'auto-added') } });

  // the list, and a row growing into the page
  await go(page, '/workflows');
  check((await page.locator('[data-list-type="Workflow"]').count()) === 1, 'the Workflows list draws');
  const row = page.locator(`[data-morph-key="${nightly.id}"]`).first();
  check((await row.count()) === 1, 'auto-nightly has its row, with its morph key');
  await row.click();
  await page.waitForURL(`**/workflows/${nightly.id}`);
  await settle(page);
  check((await page.locator(`[data-morph-target][data-morph-key="${nightly.id}"]`).count()) === 1, 'the row grows into the page header');
  check((await heading(page)).includes('auto-nightly'), 'the page is named after the workflow');

  // Workflows › Schedules with a search
  await go(page, '/workflows?tab=schedules&q=auto');
  check((await page.locator('table tbody tr').count()) >= 3, 'the schedules table lists the seed');
  await page.getByRole('radio', { name: /Paused/ }).click();
  await settle(page);
  const paused = await page.locator('table tbody tr').count();
  check(paused >= 1 && page.url().includes('kind=off'), `Paused shows the paused ones (${paused})`);
  // a paused schedule turned on from its switch, then off again, as Core says
  const sw = page.getByRole('switch', { name: /auto-paused/ });
  await sw.click();
  await sleep(1500);
  const on = (await call('ListSchedules')).find((s) => s.name === 'auto-paused');
  check(!!on?.enabled, 'the switch turns auto-paused on in Core');
  await page.getByRole('radio', { name: /All/ }).click();
  await settle(page);
  await page.getByRole('switch', { name: /auto-paused/ }).click();
  await sleep(1500);
  check(!(await call('ListSchedules')).find((s) => s.name === 'auto-paused')?.enabled, 'and off again');
  check(asked.includes('ListSchedules'), 'the tab reads ListSchedules');

  // Run, then its Runs tab with the run's steps
  await go(page, `/workflows/${nightly.id}`);
  const newest = async () =>
    Math.max(0, ...(await call('ListActivity', { target: { type: 'Workflow', id: nightly.id }, limit: 5 })).map((u) => u.start_ts));
  const before = await newest();
  await page.getByRole('button', { name: /^Run$/ }).click();
  await page.waitForURL(/tab=runs/, { timeout: 10000 }).catch(() => {});
  check(page.url().includes('tab=runs'), 'Run opens the Runs tab');
  await page.waitForSelector('[data-slot="workflow-run"]', { timeout: 15000 }).catch(() => {});
  await sleep(2500);
  check((await page.locator('[data-slot="workflow-run"] li').count()) >= 2, "the run's steps show under its row");
  check((await newest()) > before, 'the run is in Core');

  // Run with inputs: its default, then a run
  await go(page, `/workflows/${nightly.id}`);
  await page.getByRole('button', { name: /Run with inputs/ }).click();
  await settle(page, 600);
  const input = page.getByRole('dialog').getByRole('textbox', { name: 'WAIT_MS' });
  check((await input.inputValue()) === '300', 'Run with inputs starts from the default');
  await page.getByRole('dialog').getByRole('button', { name: /^Run$/ }).click();
  await settle(page, 1500);
  check((await page.getByRole('dialog').count()) === 0, 'Run with inputs closes and runs');

  // the Steps editor: a call added, moved up with Alt+Up, saved; then taken out again
  await go(page, `/workflows/${nightly.id}?tab=steps`);
  await page.getByRole('button', { name: 'Add a call' }).click();
  await settle(page, 500);
  const names = page.getByRole('textbox', { name: 'Step name' });
  check((await names.count()) === 3, 'Add a call adds a third step');
  await names.nth(2).fill('auto-added');
  await names.nth(2).press('Alt+ArrowUp');
  await settle(page, 400);
  check((await names.nth(1).inputValue()) === 'auto-added', 'Alt+Up moves the step up');
  await page
    .locator('[data-slot="save-bar"]')
    .getByRole('button', { name: /^Save$/ })
    .click();
  await sleep(1500);
  let got = await call('GetWorkflow', { workflow: nightly.id });
  check(got.config.steps.length === 3 && got.config.steps[1].name === 'auto-added', 'Save keeps the new step in its place');
  await page.getByRole('button', { name: /More for auto-added/ }).click();
  await page.getByRole('menuitem', { name: 'Remove step' }).click();
  // the saved record reads the same as the draft that was saved: no "saved differently elsewhere" after your own save
  check(!(await page.locator('[data-slot="save-bar"] [role=alert]').count()), 'a save of your own is no conflict');
  await page
    .locator('[data-slot="save-bar"]')
    .getByRole('button', { name: /^Save$/ })
    .click();
  await sleep(1500);
  got = await call('GetWorkflow', { workflow: nightly.id });
  check(got.config.steps.length === 2, 'removing it and saving puts the steps back');
  const items = await page.locator('[data-slot="reorder-item"]').count();
  check(items === 2, 'the steps are an ordered list you can drag');

  // Triggers: a schedule typed reads back, and the next runs say "as typed"; Discard leaves it as it was
  await go(page, `/workflows/${everything.id}?tab=triggers`);
  await page.getByRole('button', { name: 'Add a schedule' }).click();
  await page.getByRole('textbox', { name: 'Schedule' }).last().fill('every day at 05:00');
  await settle(page, 500);
  check(await page.getByText('Next runs, as typed').isVisible(), 'the next runs follow what is typed');
  check(await page.getByText('Every day at 05:00').first().isVisible(), 'a schedule reads back in words');
  await page.locator('[data-slot="save-bar"]').getByRole('button', { name: 'Discard' }).click();
  await settle(page, 400);

  // Settings: the alert when a run fails, saved and put back
  await go(page, `/workflows/${everything.id}?tab=settings`);
  const alertSwitch = page.getByRole('switch').first();
  const was = (await call('GetWorkflow', { workflow: everything.id })).config.alert_on_failure;
  await alertSwitch.click();
  await page
    .locator('[data-slot="save-bar"]')
    .getByRole('button', { name: /^Save$/ })
    .click();
  await sleep(1200);
  check((await call('GetWorkflow', { workflow: everything.id })).config.alert_on_failure === !was, 'Settings saves the alert switch');
  await alertSwitch.click();
  await page
    .locator('[data-slot="save-bar"]')
    .getByRole('button', { name: /^Save$/ })
    .click();
  await sleep(1200);

  // New workflow from a starting point, with a schedule, opened on its steps; then deleted
  const next = page.locator('[data-slot="step-form-continue"]');
  /** the workflow New workflow made, deleted after its page is left */
  let madeWorkflow;
  await page.goto(`${core}/workflows/new?trigger=schedule`);
  await page.waitForSelector('[data-slot="step-form"]', { timeout: 20000 });
  await settle(page, 1200);
  {
    const name = `auto-new-${Date.now() % 100000}`;
    await page.locator('[data-slot="flow-choice"][data-value="deploy-in-order"]').click();
    await next.click();
    await settle(page, 600);
    // New schedule starts with a schedule chosen: it wants its words before Continue goes on
    await page.locator('[data-slot="flow-schedule"]').getByRole('textbox').first().fill('every day at 04:00');
    await settle(page, 400);
    await next.click();
    await settle(page, 600);
    await page.getByRole('textbox', { name: 'Name' }).fill(name);
    await next.click();
    await page.waitForURL(/\/workflows\/[0-9a-f]+\?tab=steps/, { timeout: 20000 }).catch(() => {});
    check(/tab=steps/.test(page.url()), 'New workflow opens its steps');
    const made = (await call('ListWorkflows')).find((w) => w.name === name);
    const full = made ? await call('GetWorkflow', { workflow: made.id }) : undefined;
    check(full?.config.steps.length === 2, `${name} is made from Deploy in order, with its two steps`);
    check(full?.config.schedules?.[0]?.schedule === 'every day at 04:00', `${name} has the schedule typed in the flow`);
    // deleted once its page is left: deleted under the open page, the page reads it again and Core answers 404
    madeWorkflow = made;
  }

  // New blueprint written here: its first look at what it would change, nothing applied; then deleted
  await page.goto(`${core}/blueprints/new?source=ui`);
  if (madeWorkflow) await call('DeleteWorkflow', { workflow: madeWorkflow.id });
  await page.waitForSelector('[data-slot="step-form"]', { timeout: 20000 });
  await settle(page, 1200);
  {
    const name = `auto-new-bp-${Date.now() % 100000}`;
    await next.click(); // where its files live: written here (?source=ui)
    await settle(page, 600);
    await next.click(); // the sample YAML, which declares a workflow of calls
    await settle(page, 600);
    await next.click(); // what it manages: resources
    await settle(page, 600);
    await page.getByRole('textbox', { name: 'Name' }).fill(name);
    await next.click();
    await page.waitForSelector('[data-slot="flow-result"]', { timeout: 20000 }).catch(() => {});
    await page
      .getByText(/to make|zu machen|Create|Erstellen/)
      .first()
      .waitFor({ timeout: 20000 })
      .catch(() => {});
    await settle(page, 1500);
    const made = (await call('ListBlueprints')).find((b) => b.name === name);
    check(!!made, `${name} is made`);
    const full = made ? await call('GetBlueprint', { blueprint: made.id }) : undefined;
    check(
      (full?.info?.resource_changes ?? []).some((c) => c.kind === 'Create'),
      'its first look says what it would create',
    );
    check(
      await page.locator('[data-slot="flow-result"]').getByText('hello-blueprint').first().isVisible(),
      'the first look lists it on the page',
    );
    check(!full?.info?.last_synced_at, 'nothing was applied');
    await page.screenshot({ path: join(out, 'blueprint-new-made.png') });
    if (made) await call('DeleteBlueprint', { blueprint: made.id });
  }

  // a blueprint: its tabs, Check now, a change's diff, the export sheet
  const bp = (await call('ListBlueprints')).find((b) => b.name === 'auto-sync');
  check(!!bp, 'the seed blueprint is there');
  asked.length = 0;
  await go(page, `/blueprints/${bp.id}`);
  check(asked.includes('RefreshBlueprintPlan'), 'the plan is read again as the page opens');
  check(!asked.includes('ExportAllResources'), 'nothing is exported on page load');
  for (const tab of ['Files', 'Runs', 'Settings', 'Overview']) {
    await page.getByRole('tab', { name: new RegExp(`^${tab}`) }).click();
    await settle(page, 600);
  }
  await page.getByRole('button', { name: 'Check now' }).click();
  await settle(page, 1500);
  await page.getByRole('button', { name: /More/ }).last().click();
  await page.getByRole('menuitem', { name: /Export everything/ }).click();
  await settle(page, 1500);
  check(asked.includes('ExportAllResources'), 'the export sheet reads ExportAllResources');
  await page.keyboard.press('Escape');

  // the language switched live on a workflow's page: its tabs follow
  await go(page, `/workflows/${nightly.id}`);
  await page.locator('aside, [data-slot=page-shell]').locator('[data-slot=popover-trigger]').filter({ hasText: 'admin' }).first().click();
  await settle(page, 500);
  await page.getByRole('radio', { name: 'Deutsch' }).click();
  await page.waitForTimeout(1200);
  await page.keyboard.press('Escape');
  check(await page.getByRole('tab', { name: /^Schritte/ }).isVisible(), 'the page follows the language switched live');
  await page.locator('aside, [data-slot=page-shell]').locator('[data-slot=popover-trigger]').filter({ hasText: 'admin' }).first().click();
  await settle(page, 500);
  await page.getByRole('radio', { name: 'English' }).click();
  await page.waitForTimeout(800);
  await page.keyboard.press('Escape');

  check(errors.length === 0, `no console errors or failed requests (${errors.slice(0, 5).join(' | ')})`);
  await ctx.close();
}

// ---------------------------------------------------------------- every page, both languages, both themes, three widths
const paths = async (call) => {
  const wfs = await call('ListWorkflows');
  const id = (n) => wfs.find((w) => w.name === n)?.id;
  const bp = (await call('ListBlueprints')).find((b) => b.name === 'auto-sync')?.id;
  const nightly = id('auto-nightly');
  return [
    ['workflows', '/workflows'],
    ['schedules', '/workflows?tab=schedules'],
    ['workflow', `/workflows/${nightly}`],
    ['workflow-steps', `/workflows/${id('auto-everything')}?tab=steps`],
    ['workflow-triggers', `/workflows/${id('auto-everything')}?tab=triggers`],
    ['workflow-runs', `/workflows/${nightly}?tab=runs`],
    ['workflow-settings', `/workflows/${nightly}?tab=settings`],
    ['workflow-new', '/workflows/new'],
    ['blueprints', '/blueprints'],
    ['blueprint', `/blueprints/${bp}`],
    ['blueprint-files', `/blueprints/${bp}?tab=files`],
    ['blueprint-runs', `/blueprints/${bp}?tab=runs`],
    ['blueprint-settings', `/blueprints/${bp}?tab=settings`],
    ['blueprint-new', '/blueprints/new'],
  ];
};
if (matrix)
  for (const lang of ['en', 'de'])
    for (const theme of ['light', 'dark'])
      for (const width of [390, 1440, 1920]) {
        const { ctx, page, errors, call } = await open({ lang, theme, width });
        for (const [name, path] of await paths(call)) {
          await go(page, path);
          await page.screenshot({ path: join(out, `${name}-${lang}-${theme}-${width}.png`) });
        }
        check(errors.length === 0, `${lang} ${theme} ${width}: no console errors or failed requests (${errors.slice(0, 3).join(' | ')})`);
        await ctx.close();
      }

// ---------------------------------------------------------------- the docs' screenshots
if (docs)
  for (const theme of ['light', 'dark']) {
    const { ctx, page, call } = await open({ theme });
    const nightly = (await call('ListWorkflows')).find((w) => w.name === 'auto-nightly')?.id;
    for (const [name, path] of [
      ['workflow', `/workflows/${nightly}`],
      ['schedules', '/workflows?tab=schedules'],
    ]) {
      await go(page, path);
      await settle(page, 1500);
      await page.screenshot({
        path: fileURLToPath(new URL(`../docs/site/public/shots/${name}-${theme}.jpg`, import.meta.url)),
        type: 'jpeg',
        quality: 82,
      });
    }
    await ctx.close();
  }

await browser.close();
console.log(failures.length ? `\n${failures.length} failed` : '\nevery check passed');
process.exit(failures.length ? 1 : 0);
