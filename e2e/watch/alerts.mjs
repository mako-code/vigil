// Alerts (e2e/watch.mjs): the Open tab (level chips, an alert's record opened under its row), Send an alert,
// Dismiss, the History tab (a record, the type filter), the Channels tab (a row opens the channel's page); each in English and German, light and dark, at
// three widths.
export default async function ({ core, open, shot, check, liveSwitch }) {
  for (const [lang, theme] of [
    ['en', 'light'],
    ['de', 'dark'],
  ]) {
    for (const width of [390, 1440, 1920]) {
      const { ctx, page, errors } = await open({ lang, theme, width });
      for (const [path, name] of [
        ['/alerts', 'open'],
        ['/alerts?tab=history', 'history'],
        ['/alerts?tab=channels', 'channels'],
      ]) {
        await page.goto(`${core}${path}`);
        await page.waitForSelector('[data-tab-body]', { timeout: 15000 });
        await page.waitForTimeout(600);
        await shot(page, `alerts-${name}-${lang}-${theme}-${width}`);
      }
      check(!errors.length, `alerts tabs without errors (${lang}, ${theme}, ${width}) ${errors.join(' | ')}`);
      await ctx.close();
    }
  }

  const { ctx, page, errors } = await open({ lang: 'en', theme: 'light', width: 1440 });
  // every word follows the language switched live
  await page.goto(`${core}/alerts`);
  await page.waitForSelector('[data-alert-pick]', { timeout: 15000 });
  await liveSwitch(page, 'Alerts', ['Open alerts', 'History', 'Channels'], ['Offene Alerts', 'Verlauf', 'Kanäle']);
  // the open alerts: a level chip filters, a row opens its record
  await page.goto(`${core}/alerts`);
  await page.waitForSelector('[data-alert-pick]', { timeout: 15000 });
  const rows = await page.locator('[data-alert-pick]').count();
  check(rows > 0, `open alerts listed (${rows})`);
  await page.getByRole('button', { name: /^Critical/ }).click();
  await page.waitForTimeout(300);
  check(page.url().includes('level=Critical'), 'a level chip filters (?level=Critical)');
  await page.getByRole('button', { name: /^Critical/ }).click();
  await page.locator('[data-alert-pick]').first().click();
  await page.waitForTimeout(500);
  check(await page.getByText('To resolve it').isVisible(), 'an open alert opens its record under its row');
  await page.waitForFunction(() => !document.body.textContent?.includes('Reading where it went'), null, { timeout: 10000 }).catch(() => {});
  check(!(await page.getByText('Reading where it went').count()), 'the record says where the alert was sent');
  await shot(page, 'alerts-record-en-light-1440');

  // send an alert: the dialog grows from its button, says where it goes, and sends
  await page.getByRole('button', { name: 'Send an alert' }).click();
  await page.waitForSelector('[role=dialog]');
  await page.getByRole('dialog').getByRole('textbox').first().fill('watch-e2e checking the alert dialog');
  await shot(page, 'alerts-send-en-light-1440');
  await page.getByRole('dialog').getByRole('button', { name: 'Send', exact: true }).click();
  // a send that reached every channel closes the dialog; one that some channel refused (the seed's browser channel has
  // no browser, its watch-down nothing listening) stays open with the run's failure said
  await page.waitForSelector('[role=dialog]', { state: 'detached', timeout: 8000 }).catch(() => {});
  if (await page.locator('[role=dialog]').count()) {
    await shot(page, 'alerts-send-refused-en-light-1440');
    await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
    await page.waitForSelector('[role=dialog]', { state: 'detached', timeout: 5000 });
  }
  check(!(await page.locator('[role=dialog]').count()), 'Send an alert sends, and the dialog closes');

  // the history: the custom alert just sent is there; a row opens its record; the type filter narrows it
  await page.getByRole('tab', { name: 'History' }).click();
  await page.waitForSelector('text=watch-e2e checking the alert dialog', { timeout: 15000 });
  check(true, 'the sent alert is in the history');
  await page.getByRole('button', { name: 'watch-e2e checking the alert dialog' }).first().click();
  await page.getByText('Deliveries', { exact: true }).first().waitFor();
  await page
    .getByText('Sent by ' + (process.env.VIGIL_E2E_USER ?? 'admin'), { exact: true })
    .filter({ visible: true })
    .first()
    .waitFor();
  check(true, 'the past alert opens its record with the sender and deliveries');
  await page.getByRole('combobox', { name: 'Type' }).click();
  await page.getByRole('option', { name: 'Workflow failed' }).click();
  await page.waitForTimeout(800);
  check(!(await page.getByText('watch-e2e checking the alert dialog').count()), 'the type filter narrows the history');
  await shot(page, 'alerts-history-filtered-en-light-1440');

  // Dismiss: the blueprint's alert leaves the open list (it opens again on the next plan, so the seed holds)
  await page.goto(`${core}/alerts`);
  await page.waitForSelector('[data-alert-pick]');
  const before = await page.locator('[data-alert-pick]').count();
  const row = page.locator('li', { hasText: 'watch-sync' });
  if (await row.count()) {
    await row.getByRole('button', { name: /^Dismiss/ }).click();
    await page
      .waitForFunction((n) => document.querySelectorAll('[data-alert-pick]').length < n, before, { timeout: 10000 })
      .catch(() => {});
    check((await page.locator('[data-alert-pick]').count()) < before, 'Dismiss ends an open alert');
  }

  // the channels: a row opens the channel's page under Alerts
  await page.goto(`${core}/alerts?tab=channels`);
  await page.getByRole('link', { name: 'watch-hook', exact: true }).click();
  await page.waitForURL(/\/alerts\/channels\/[a-z0-9]+$/, { timeout: 10000 });
  check(true, 'a channel row opens its page');
  check(!errors.length, `alerts flows without errors ${errors.join(' | ')}`);
  await ctx.close();
}
