import assert from 'node:assert/strict';

export async function checkAlertDestinations(page, core, user) {
  const ids = [];
  const start = new Date(Date.now() - 5 * 60_000);
  const window = {
    name: 'now',
    schedule_type: 'Daily',
    hour: start.getUTCHours(),
    minute: start.getUTCMinutes(),
    duration_minutes: 60,
    timezone: 'UTC',
    enabled: true,
  };
  const longName = 'EscalationsForTheOvernightOperationsTeamAndTechnicalSupport';
  try {
    for (const [name, level, grant] of [
      ['Operator notices', 'Warning', 'Operate'],
      [longName, 'Critical', 'Manage'],
      ['Observers', 'Warning', 'View'],
      ['Paused', 'Ok', 'Operate'],
    ]) {
      const row = await core.write('CreateNotificationChannel', {
        name,
        config: {
          endpoint: { type: 'Browser', params: {} },
          alert_types: ['Custom'],
          alert_levels: [level],
          maintenance_windows: level === 'Ok' ? [window] : [],
        },
      });
      ids.push(row.id);
      await core.write('GrantOnResource', {
        user_target: { type: 'User', id: user.id },
        resource_target: { type: 'NotificationChannel', id: row.id },
        permission: { level: grant, specific: [] },
      });
    }
    const socket = Promise.withResolvers();
    await page.routeWebSocket('**/ws', (ws) => socket.resolve(ws));
    await page.setViewportSize({ width: 320, height: 710 });
    await page.goto(core.url + '/alerts');
    await page.getByRole('button', { name: 'Send an alert' }).click();
    const sheet = page.getByRole('dialog', { name: 'Send an alert' });
    await sheet.getByRole('textbox', { name: 'Message' }).fill('Example');
    const send = sheet.getByRole('button', { name: 'Send', exact: true });
    assert.match(await sheet.innerText(), /Operator notices/);
    assert.ok(await send.isEnabled());
    await sheet.getByText('Critical', { exact: true }).click();
    assert.match(await sheet.innerText(), /Escalations/);
    assert.ok(
      await sheet.evaluate((el) => el.getBoundingClientRect().right <= innerWidth && el.scrollWidth <= el.clientWidth + 1),
      'a long channel name fits on a phone',
    );
    await sheet.getByText('Warning', { exact: true }).click();
    await sheet.getByRole('button', { name: 'Choose channels' }).click();
    assert.ok(await send.isDisabled(), 'no explicit selection must never send to all');
    const pick = async () => {
      await sheet.getByRole('combobox').click();
      const available = page.getByRole('option');
      await available.first().waitFor();
      assert.equal(await available.count(), 1);
      await page.getByRole('option', { name: 'Operator notices' }).click();
      await page.keyboard.press('Escape');
      await sheet.getByRole('textbox', { name: 'Message' }).waitFor();
    };
    await pick();
    assert.ok(await send.isEnabled());
    await sheet.getByText('Critical', { exact: true }).click();
    assert.ok(await send.isDisabled(), 'changing severity must not add recipients');
    await sheet.getByText('Warning', { exact: true }).click();
    await pick();

    const run = {
      id: 'test-manual-alert',
      operation: 'SendAlert',
      target: { type: 'System', id: '' },
      operator: 'System',
      status: 'InProgress',
      start_ts: Date.now(),
      logs: [],
    };
    const recorded = { ...run, id: 'test-record-only' };
    await page.route('**/api/v1/SendAlert', (route) =>
      route.fulfill({ json: route.request().postDataJSON().record_only ? recorded : run }),
    );
    const [request] = await Promise.all([page.waitForRequest('**/api/v1/SendAlert'), send.click()]);
    assert.deepEqual(request.postDataJSON().channels, [ids[0]]);
    assert.equal(request.postDataJSON().record_only, false);
    const message = sheet.getByRole('textbox', { name: 'Message' });
    await message.fill('Next draft');
    const ws = await socket.promise;
    ws.send(JSON.stringify({ t: 'event', e: { type: 'run', run: { ...run, status: 'Complete', end_ts: Date.now(), success: true } } }));
    await page.getByText('Alert saved in history', { exact: true }).first().waitFor();
    assert.equal(await message.inputValue(), 'Next draft');
    await sheet.getByRole('button', { name: 'Use all matching' }).click();
    await sheet.getByText('Notice', { exact: true }).click();
    const [record] = await Promise.all([
      page.waitForRequest('**/api/v1/SendAlert'),
      sheet.getByRole('button', { name: 'Record alert' }).click(),
    ]);
    assert.deepEqual(record.postDataJSON().channels, [ids[3]]);
    assert.equal(record.postDataJSON().record_only, true);
    ws.send(
      JSON.stringify({ t: 'event', e: { type: 'run', run: { ...recorded, status: 'Complete', end_ts: Date.now(), success: true } } }),
    );
    await sheet.waitFor({ state: 'hidden' });
    await ws.close();
    console.log(
      'ok',
      page.context().browser().browserType().name(),
      'custom alerts follow severity, channel grants and explicit picks, preserving the next draft',
    );
  } finally {
    for (const id of ids) await core.write('DeleteNotificationChannel', { channel: id });
  }
}
