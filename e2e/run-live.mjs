/**
 * A run's page while it runs: its lines from the start, for someone who opens it midway, and after the connection broke,
 * each line once; and a run that Core's stop cut off shows no step still running. Its own Core; no Docker.
 *
 *   SHOTS=/tmp/run-live node e2e/run-live.mjs --both
 */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { startCore } from '../packages/core/test/helpers.ts';
import { checkInBrowsers } from './browser-core.mjs';

const LINES = 160;
const script = (name, n) => ({
  kind: 'script',
  name,
  source: `for (let i = 0; i < ${n}; i++) { console.log('line ' + i + '.'); await new Promise((r) => setTimeout(r, 50)); }`,
});
const env = { VIGIL_LOCAL_AGENT: 'false' };

await checkInBrowsers({ env, keep: true }, async ({ browser, core, shots }) => {
  const errors = [];
  const open = async (v, id) => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
    const [name, value] = v.cookie.split(/=(.*)/s);
    await context.addCookies([{ name, value: decodeURIComponent(value), url: v.url }]);
    const page = await context.newPage();
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(`${v.url}/activity/${id}`);
    return { context, page };
  };
  const step = (page, name) => page.locator('li[data-state]').filter({ hasText: name });
  const show = async (page, name) => {
    await step(page, name).getByRole('button').first().click();
    return page.getByRole('log').first();
  };
  const upTo = async (page, log, n) =>
    page.waitForFunction(([el, line]) => el.textContent.includes(line), [await log.elementHandle(), `line ${n}.`], { timeout: 30_000 });
  const once = async (log, n) => {
    const lines = (await log.textContent()).match(/line \d+\./g) ?? [];
    assert.deepEqual(
      lines.slice(0, n),
      Array.from({ length: n }, (_, i) => `line ${i}.`),
    );
    assert.equal(new Set(lines).size, lines.length, 'a line twice');
  };
  const until = async (what, f, ms = 30_000) => {
    for (const end = Date.now() + ms; !(await f()); await new Promise((r) => setTimeout(r, 100)))
      if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
  };

  const { id: workflow } = await core.write('CreateWorkflow', { name: 'live', config: { steps: [script('talks', LINES)] } });
  const { id } = await core.execute('RunWorkflow', { workflow });
  const early = await open(core, id);
  const earlyLog = await show(early.page, 'talks');
  await upTo(early.page, earlyLog, 30);
  const late = await open(core, id);
  const lateLog = await show(late.page, 'talks');
  await upTo(late.page, lateLog, 45);
  await once(lateLog, 45);
  await early.context.setOffline(true);
  await new Promise((r) => setTimeout(r, 1500));
  await early.context.setOffline(false);
  await upTo(early.page, earlyLog, 100);
  await once(earlyLog, 100);
  if (shots) await late.page.screenshot({ path: join(shots, 'live.png') });
  for (const { page } of [early, late]) await step(page, 'talks').and(page.locator('[data-state="ok"]')).waitFor({ timeout: 30_000 });
  await once(earlyLog, LINES);
  await once(lateLog, LINES);
  await Promise.all([early, late].map((x) => x.context.close()));

  const { id: cut } = await core.write('CreateWorkflow', { name: 'cut', config: { steps: [script('stopped', 9999), script('never', 1)] } });
  const run = await core.execute('RunWorkflow', { workflow: cut });
  await until(
    'its step',
    async () => JSON.parse((await core.read('GetRun', { id: run.id })).other_data ?? '{}').workflow?.steps[0].status === 'running',
  );
  // a run's record is written every 750 ms
  await new Promise((r) => setTimeout(r, 1500));
  await core.stop();
  const again = await startCore({ env, dataDir: core.dataDir });
  try {
    const { page, context } = await open(again, run.id);
    await step(page, 'stopped').waitFor();
    const states = await page.locator('li[data-state]').evaluateAll((all) => all.map((x) => x.dataset.state));
    assert.deepEqual(states, ['failed', 'notrun']);
    if (shots) await page.screenshot({ path: join(shots, 'cut-off.png') });
    await context.close();
  } finally {
    await again.stop();
  }
  assert.deepEqual(errors, []);
});
console.log('ok');
