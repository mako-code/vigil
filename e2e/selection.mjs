import assert from 'node:assert/strict';

export async function checkSelection(ctx, core, engine) {
  const page = await ctx.newPage();
  const apps = [];
  let channel;
  try {
    await core.write('SetUserLanguage', { language: 'en' });
    const local = (await core.read('ListServers')).find((s) => s.name === 'local');
    for (const name of ['local', 'frontend', 'jobs', 'cache', 'storage', 'reports', 'worker', 'api', 'mail']) {
      const app = await core.write('CreateApp', { name, config: { server_id: 'local', compose: 'services: {}\n' } });
      apps.push({ type: 'App', id: app.id });
    }
    const resources = [{ type: 'Server', id: local.id }, ...apps];
    channel = await core.write('CreateNotificationChannel', {
      name: 'on-call',
      config: { enabled: false, endpoint: { type: 'Browser', params: {} }, resources },
    });
    await page.setViewportSize({ width: 320, height: 700 });
    await page.goto(core.url + '/alerts/channels/' + channel.id + '?tab=filters');
    const field = page.locator('[data-slot=selection-field]').first();
    const input = field.getByRole('combobox');
    const chips = field.locator('[data-slot=multi-select-chip]:visible');
    const more = field.locator('[data-slot=selection-count]');
    await more.waitFor();
    assert.equal(await more.innerText(), '+8');
    assert.deepEqual(await chips.allTextContents(), ['Server · local', 'App · local']);
    assert.ok(await field.evaluate((n) => n.clientHeight < 90 && n.scrollWidth <= n.clientWidth));
    await input.focus();
    assert.equal(await chips.count(), resources.length);
    await input.press('ArrowLeft');
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'mail');
    await page.keyboard.press('Delete');
    await input.focus();
    await input.press('Tab');
    await more.waitFor();
    assert.equal(await more.innerText(), '+7');
    const saved = page.waitForResponse('**/UpdateNotificationChannel');
    await page.locator('[data-slot=save-bar]').getByRole('button', { name: 'Save', exact: true }).click();
    assert.ok((await saved).ok());
    assert.deepEqual((await core.read('GetNotificationChannel', { channel: channel.id })).config.resources, resources.slice(0, -1));
    console.log('ok', engine, 'a compact selection shows names, distinguishes like names and saves the intended resources');
  } finally {
    await page.close();
    if (channel) await core.write('DeleteNotificationChannel', { channel: channel.id });
    for (const { id } of apps) await core.write('DeleteApp', { app: id });
  }
}
