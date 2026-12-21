import assert from 'node:assert/strict';

export async function checkServerLoad(ctx, core, engine) {
  const page = await ctx.newPage();
  page.setDefaultTimeout(7500);
  const fail = Promise.withResolvers();
  let attempts = 0;
  const sample = (seconds, cpu) => ({
    ts: Date.now() - seconds * 1000,
    cpu_perc: cpu,
    mem_used_gb: cpu,
    mem_total_gb: 100,
    network_ingress_bps: cpu * 1024,
    network_egress_bps: cpu * 1024,
  });
  try {
    await page.route('**/GetServerStatsHistory', async (route) => {
      const { hours } = route.request().postDataJSON();
      if (hours === 1) return route.fulfill({ json: [sample(121, 20), sample(10, 98), sample(8, 2)] });
      if (hours === 6) {
        if (++attempts > 1) return route.fulfill({ json: [sample(60, 12)] });
        await fail.promise;
        return route.fulfill({ status: 503, json: { error: 'No connection' } });
      }
      return route.fulfill({ json: [] });
    });
    const pick = (name) => page.getByRole('radio', { name, exact: true }).click();
    await page.goto(core.url + '/servers/local');
    const group = page.getByRole('group', { name: 'Load on local', exact: true });
    await pick('1 h');
    const hour = group.locator('[aria-label="local CPU over the last hour: on average 40%, at most 98%."]');
    await hour.waitFor();
    await group
      .getByText(/^peak 98%$/i)
      .first()
      .waitFor();
    await pick('6 h');
    await page
      .getByText(/Reading the last 6 hours/)
      .first()
      .waitFor();
    assert.equal(await group.getAttribute('aria-busy'), 'true');
    await hour.waitFor();
    fail.resolve();
    const retry = group.getByRole('button', { name: 'Try again' });
    await retry.waitFor();
    await hour.waitFor();
    await retry.click();
    await group.locator('[aria-label="local CPU over the last 6 hours: on average 12%, at most 12%."]').waitFor();
    assert.equal(await hour.count(), 0);
    await pick('24 h');
    await group.getByText('No readings in this time range.').waitFor();
    assert.equal(await group.getByText(/CPU 0.0%|Network in/).count(), 0);
    await pick('Live');
    console.log('ok', engine, 'load summaries use actual samples and keep the correct range while switching, retrying and empty');
  } finally {
    fail.resolve();
    await page.close();
  }
}
