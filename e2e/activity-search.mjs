// Run after npm run build. A fresh loopback Core per browser, with no agent.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkInBrowsers } from './browser-core.mjs';

await checkInBrowsers({ env: { VIGIL_LOCAL_AGENT: 'false' } }, async ({ browser, core, shots }) => {
  // Bury the matching changes below the shell's latest 60. The boundary of page two is inside a timestamp tie.
  const db = new DatabaseSync(join(core.dataDir, 'vigil.db'));
  try {
    const ts = Date.now() - 1000;
    const insert = db.prepare(`INSERT INTO runs (id, operation, start_ts, end_ts, success, status, operator, target_type, target_id, data)
      VALUES (?, ?, ?, ?, 1, 'Complete', 'admin', ?, ?, ?)`);
    db.exec('BEGIN');
    for (let i = 0; i < 102; i++)
      insert.run('old-' + i, 'CreateApp', ts, ts, 'App', 'checkout', '{"target_name":"checkout-api","operator_name":"Müller"}');
    for (let i = 0; i < 60; i++) insert.run('recent-' + i, 'CreateServer', ts + i, ts + i, 'Server', 'other', '{"target_name":"other"}');
    db.exec('COMMIT');
  } finally {
    db.close();
  }
  // Keep the older-page failure visible to the route handler even after the first page registers a worker.
  const context = await browser.newContext({ reducedMotion: 'reduce', serviceWorkers: 'block' });
  const [name, value] = core.cookie.split('=');
  await context.addCookies([{ name, value, url: core.url }]);
  for (const [language, width] of [
    ['en', 1440],
    ['de', 390],
  ]) {
    await core.write('SetUserLanguage', { language });
    const page = await context.newPage();
    page.setDefaultTimeout(7500);
    await page.setViewportSize({ width, height: 900 });
    const card = page.locator('[data-slot=activity]');
    const search = card.getByLabel(/Search activity|Aktivität durchsuchen/);
    const rows = card.locator('[data-key^="old-"]');
    const older = card.getByRole('button', { name: /Show older|Ältere zeigen/ });
    const empty = card.getByText(/Nothing matches|Keine Treffer/);
    let fail = true;
    await page.route('**/api/v1/ListActivity', (route) => {
      if (fail && route.request().postDataJSON().before_id) {
        fail = false;
        return route.fulfill({ status: 503, json: { error: 'Test failure' } });
      }
      return route.continue();
    });
    await page.goto(core.url + '/activity');
    await card.locator('[data-key^="recent-"]').first().waitFor();
    assert.equal(await rows.count(), 0);
    await search.fill('checkout-api');
    await older.waitFor();
    assert.equal(await rows.count(), 100);
    await older.click();
    await card.getByRole('button', { name: /Try again|Erneut versuchen/ }).click();
    await rows.nth(101).waitFor();
    assert.equal(new Set(await rows.evaluateAll((xs) => xs.map((el) => el.dataset.key))).size, 102);
    await card.getByRole('button', { name: /^Apps/ }).click();
    await page.waitForURL((u) => u.searchParams.get('type') === 'App' && u.searchParams.get('q') === 'checkout-api');
    await page.reload();
    await older.waitFor();
    assert.equal(await search.inputValue(), 'checkout-api');
    assert.equal(await rows.count(), 100);
    if (shots) await page.screenshot({ path: join(shots, 'activity-search-' + language + '.png'), animations: 'disabled' });
    await search.fill('absent-application');
    await empty.waitFor();
    for (const q of ['MÜLLER', language === 'de' ? 'App erstellen' : 'Create app']) {
      await search.fill(q);
      await older.waitFor();
      assert.equal(await rows.count(), 100);
    }
    await page.close();
    console.log('ok', language, width, 'older matches, retry, filters, URL, operator and translated operation');
  }
});
