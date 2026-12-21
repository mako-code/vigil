import assert from 'node:assert/strict';

export async function checkAuditRefresh(ctx, core, engine) {
  const {
    events: [sample],
  } = await core.read('ListAuditEvents', { limit: 1 });
  assert.ok(sample);
  // The clock controls the whole context. Leave the other release checks on real time.
  const audit = await ctx
    .browser()
    .newContext({ storageState: await ctx.storageState(), serviceWorkers: 'block', reducedMotion: 'reduce' });
  try {
    const page = await audit.newPage();
    page.setDefaultTimeout(6000);
    await page.clock.install();
    const pages = [];
    let head = 5;
    let interrupt = true;
    await page.route('**/ListAuditEvents', async (route) => {
      const { before_seq, after_seq, limit } = route.request().postDataJSON();
      pages.push([after_seq, before_seq]);
      if (interrupt && after_seq === 205) {
        interrupt = false;
        return route.fulfill({ status: 503, json: { error: 'Temporary interruption' } });
      }
      const matches = Array.from({ length: head }, (_, i) => i + 1).filter(
        (seq) => seq < (before_seq ?? Infinity) && seq > (after_seq ?? 0),
      );
      const seqs = after_seq == null ? matches.slice(-limit) : matches.slice(0, limit);
      const events = seqs.reverse().map((seq) => ({ ...sample, seq, id: 'release-event-' + seq }));
      await route.fulfill({ json: { events, head_seq: head, has_more: matches.length > limit } });
    });
    await page.goto(core.url + '/audit');
    const count = page.locator('[data-filter-bar] [role=status]');
    await count.filter({ hasText: /^5 events$/ }).waitFor();
    await page.locator('[data-page-slot] tbody tr[data-row-id]').nth(1).hover();
    await page.locator('[data-page-slot] tbody tr[data-row-id] button').first().focus();
    head = 227;
    const failed = page.waitForResponse((response) => response.url().endsWith('/ListAuditEvents') && response.status() === 503);
    await page.clock.fastForward(10_300);
    await (await failed).finished();
    await page.getByRole('button', { name: '200 new events' }).waitFor();
    await page.clock.fastForward(10_300);
    const release = page.getByRole('button', { name: '222 new events' });
    await release.waitFor();
    assert.equal((await count.innerText()).trim(), '5 events');
    await release.click();
    await count.filter({ hasText: /^227 events$/ }).waitFor();
    assert.deepEqual(pages, [
      [undefined, undefined],
      [5, undefined],
      [205, 228],
      [205, undefined],
    ]);
    await page.mouse.move(4, 400);
    head++;
    await page.clock.fastForward(10_300);
    await count.filter({ hasText: /^228 events$/ }).waitFor();
    console.log('ok', engine, 'a burst of audit events waits for the reader and resumes after an interrupted page');
  } finally {
    await audit.close();
  }
}
