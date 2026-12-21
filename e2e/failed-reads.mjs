import assert from 'node:assert/strict';

export async function checkReadFailures(ctx, core, engine) {
  const page = await ctx.newPage();
  page.setDefaultTimeout(7500);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const status = page.locator('[data-page-slot]').last();
  const fallback = status.locator('[data-page-read-error]');
  const retry = status.getByRole('button', { name: 'Try again', exact: true });
  const failure = (route) => route.fulfill({ status: 500, json: { error: 'Temporarily unavailable' } });
  const notices = () => page.evaluate(() => window.pageNotices);
  try {
    await core.write('SetUserLanguage', { language: 'en' });
    await page.setViewportSize({ width: 320, height: 900 });
    await page.addInitScript(() => {
      window.pageNotices = 0;
      const notice = '[data-page-read-error]';
      new MutationObserver((records) => {
        for (const { addedNodes } of records)
          for (const node of addedNodes)
            if (node instanceof Element && (node.matches(notice) || node.querySelector(notice))) window.pageNotices++;
      }).observe(document, { subtree: true, childList: true });
    });
    let attempts = 0;
    await page.route('**/GetListActivity', (route) => {
      attempts++;
      return attempts === 1 ? failure(route) : route.continue();
    });
    await page.goto(core.url + '/apps');
    await retry.waitFor();
    assert.equal(await fallback.count(), 1);
    assert.equal(await notices(), 1);
    assert.equal(await retry.count(), 1);
    assert.ok(await fallback.evaluate((el) => el.getBoundingClientRect().right <= innerWidth && el.scrollWidth <= el.clientWidth + 1));
    await retry.click();
    await fallback.waitFor({ state: 'detached' });
    assert.equal(attempts, 2);

    const longName = 'server-'.repeat(30);
    const server = await core.read('GetServer', { server: 'local' });
    const container = { name: 'recovery-check', image: 'busybox:1.37', state: 'running', server_id: server.id, server_name: server.name };
    await page.route('**/ListAllContainers', (route) => route.fulfill({ json: [container] }));
    await page.route('**/GetContainerStats', (route) =>
      route.fulfill({ json: [{ name: container.name, cpu_perc: 40.7, mem_used_mb: 7 }] }),
    );
    await page.route('**/GetServer', (route) => route.fulfill({ status: 500, json: { error: longName } }), { times: 1 });
    await page.goto(core.url + '/servers/local');
    await retry.first().waitFor();
    assert.equal(await notices(), 0, 'the server page already shows the failure');
    assert.equal(await retry.count(), 1);
    assert.ok(
      await status
        .getByText(longName)
        .evaluate((el) => el.getBoundingClientRect().right <= innerWidth && el.scrollWidth <= el.clientWidth + 1),
    );
    await retry.click();
    await retry.waitFor({ state: 'detached' });
    await page.getByRole('tab', { name: 'Overview', exact: true, selected: true }).waitFor();
    // The tabs mount before recovery finishes. Confirm the dependent read reached the table before leaving.
    await status.getByText('40.7%', { exact: true }).first().waitFor();

    await page.route('**/ListStoredSecrets', failure, { times: 1 });
    await page.goto(core.url + '/secrets');
    await retry.waitFor();
    assert.equal(await notices(), 0, 'a read with its own notice was reported twice');
    assert.equal(await retry.count(), 1);
    await retry.click();
    await retry.waitFor({ state: 'detached' });

    let changes = 0;
    let uses = 0;
    await page.route('**/ListSecretChanges', (route) => (++changes === 1 ? failure(route) : route.continue()));
    await page.route('**/ListSecretUses', (route) => {
      uses++;
      return route.fulfill({ status: 403, json: { error: 'Access denied' } });
    });
    await page.reload();
    await fallback.getByText('Details', { exact: true }).click();
    await fallback.getByText('Temporarily unavailable').waitFor();
    await fallback.getByText('Access denied').waitFor();
    await retry.click();
    await retry.waitFor({ state: 'detached' });
    await fallback.getByText('Access denied').waitFor();
    assert.equal(changes, 2);
    assert.equal(uses, 1, 'a permissions refusal was retried');
    assert.deepEqual(errors, []);
    console.log('ok', engine, 'only transient failures are retried and an inline error appears only once');
  } finally {
    await page.close();
  }
}
