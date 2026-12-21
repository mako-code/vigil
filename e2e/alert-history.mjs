import assert from 'node:assert/strict';

export async function checkAlertHistory(ctx, core) {
  const page = await ctx.newPage();
  page.setDefaultTimeout(6000);
  const channel = await core.write('CreateNotificationChannel', {
    name: 'Release notes',
    config: { enabled: true, endpoint: { type: 'Browser', params: {} }, alert_types: ['Custom'] },
  });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    const message = 'Release complete ' + channel.id;
    await core.run('SendAlert', { channels: [channel.id], message });
    const { id } = (await core.read('ListAlerts')).find((a) => a.data.message === message);
    let socket;
    await page.routeWebSocket('**/ws', (ws) => {
      socket = ws;
    });
    const requests = [];
    await page.route(/\/List(?:Notification|Alert)Deliveries$/, (route) => {
      requests.push(route.request().postDataJSON());
      if (requests.length === 1) return route.fulfill({ status: 503, json: { error: 'History unavailable' } });
      return route.continue();
    });
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto(core.url + '/alerts?tab=history');
    const control = page.locator(`[data-key="${id}"] button[aria-expanded]`);
    await control.waitFor();
    assert.equal(requests.length, 0);
    await control.click();
    const row = page.locator(`[data-key="${id}"] + tr`);
    await row.getByText('History unavailable').waitFor();
    await row.getByRole('button', { name: 'Try again' }).click();
    const link = (name) => row.getByRole('link', { name, exact: true });
    await link(channel.name).waitFor();
    assert.equal(await link(channel.name).getAttribute('href'), '/alerts/channels/' + channel.id);
    assert.deepEqual(requests, [{ id }, { id }]);
    const name = 'OperationsTeamForEuropeAndTheAsiaPacificRegionWithALongName';
    await core.write('RenameNotificationChannel', { channel: channel.id, name });
    const event = { type: 'resource', target: { type: 'NotificationChannel', id: channel.id }, meta: { name } };
    for (let i = 0; i < 4; i++) socket.send(JSON.stringify({ t: 'event', e: event }));
    await link(name).waitFor();
    assert.ok(await row.evaluate((n) => n.closest('table').getBoundingClientRect().right <= innerWidth + 1));
    assert.equal(requests.length, 3);
    await core.write('RenameNotificationChannel', { channel: channel.id, name: 'Support' });
    await socket.close();
    await link('Support').waitFor();
    assert.equal(requests.length, 4);
    await control.click();
    await link('Support').waitFor({ state: 'detached' });
    assert.deepEqual(errors, []);
    console.log('ok', ctx.browser().browserType().name(), 'one alert read per expansion, retry, burst of changes and reconnect');
  } finally {
    await page.close();
    await core.write('DeleteNotificationChannel', { channel: channel.id });
  }
}

export async function checkAlertPages(ctx, core) {
  const page = await ctx.newPage();
  page.setDefaultTimeout(5800);
  const ts = Date.now() - 10000;
  const make = (i, resolved = false) => {
    const id = String(i).padStart(3, '0');
    const title = (resolved ? 'History ' : 'Open ') + id;
    return {
      id,
      ts,
      resolved,
      level: 'Warning',
      target: { type: 'System', id: '' },
      type: resolved ? 'Custom' : 'ServerCpu',
      data: {},
      title,
      words: { en: { title }, de: { title } },
    };
  };
  const open = Array.from({ length: 103 }, (_, i) => make(203 - i));
  const history = Array.from({ length: 100 }, (_, i) => make(100 - i, true));
  const first = Promise.withResolvers();
  let socket;
  let opens = 0;
  let noCursor = false;
  await page.routeWebSocket('**/ws', (ws) => {
    socket = ws;
  });
  await page.route('**/ListAlerts', async (route) => {
    const { query, limit = 100, before, before_id } = route.request().postDataJSON();
    let rows = query.resolved ? history : open;
    if (before) {
      if (!before_id) noCursor = true;
      rows = rows.filter((r) => r.ts < before || (r.ts === before && before_id && r.id < before_id));
    }
    if (!query.resolved && !before && ++opens === 1) await first.promise;
    await route.fulfill({ json: rows.slice(0, limit) });
  });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    await Promise.all([page.waitForRequest('**/ListAlerts'), page.goto(core.url + '/alerts')]);
    await page.getByRole('tab', { name: /Open/ }).first().waitFor();
    const emit = (alert) => socket.send(JSON.stringify({ t: 'event', e: { type: 'alert', alert } }));
    emit({ ...open[0], resolved: true });
    emit(make(204));
    const received = page.waitForResponse((r) => r.url().endsWith('/ListAlerts') && !r.request().postDataJSON().query.resolved);
    first.resolve();
    await (await received).finished();
    await page.getByText('103 open alerts', { exact: true }).first().waitFor();
    await page.getByText('Open 204', { exact: true }).waitFor();
    await page.getByText('Open 101', { exact: true }).waitFor();
    assert.equal(await page.getByText('Open 203', { exact: true }).count(), 0);
    assert.ok((await page.getByRole('button', { name: /Dismiss: Open 204/ }).count()) > 0);
    await page.getByRole('tab', { name: 'History' }).click();
    const more = page.getByRole('button', { name: /Show 50 older/ });
    await more.click();
    await page.getByText('History 001', { exact: true }).waitFor();
    assert.equal(await page.locator('tbody tr[data-key]').count(), 100);
    assert.equal(await more.count(), 0);
    assert.equal(noCursor, false);
    assert.equal(opens, 1);
    assert.deepEqual(errors, []);
    console.log(
      'ok',
      ctx.browser().browserType().name(),
      'open alerts keep live changes across a late first read, history pages keep all same-time rows',
    );
  } finally {
    first.resolve();
    await page.close();
  }
}

export async function checkAlertLinks(ctx, core) {
  const page = await ctx.newPage();
  page.setDefaultTimeout(5800);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const rows = [
    ['AccountWaitingForApproval', 'Review account', '/settings/users?show=waiting'],
    ['BreakGlass', 'Access window', '/approvals?show=break-glass'],
    ['ApprovalRequested', 'Review deployment', '/approvals/approval-1'],
    ['CoreDowngraded', 'Change of version', '/alerts?alert=notice-3'],
  ];
  const alerts = rows.map(([type, title], i) => ({
    id: 'notice-' + i,
    ts: Date.now() - i,
    resolved: false,
    level: ['Warning', 'Critical', 'Critical', 'Ok'][i],
    type,
    target: { type: 'System', id: '' },
    data: { request_id: 'approval-1' },
    title,
    words: { en: { title }, de: { title } },
  }));
  const route = async (route) => route.fulfill({ json: route.request().postDataJSON().query?.resolved ? [] : alerts });
  await page.route('**/ListAlerts', route);
  try {
    await page.goto(core.url + '/');
    await page.locator('[data-dash=alerts]').waitFor();
    await page.getByRole('button', { name: '4 open alerts' }).first().click();
    await page.getByRole('link', { name: 'All alerts' }).last().waitFor();
    const marks = page.locator('[data-slot=popover-content] a [data-slot=status-mark]');
    await marks.first().waitFor();
    assert.deepEqual(await marks.evaluateAll((nodes) => nodes.map((n) => [n.dataset.status, n.textContent.trim()])), [
      ['failed', 'Critical'],
      ['failed', 'Critical'],
      ['unhealthy', 'Warning'],
      ['idle', 'Notice'],
    ]);
    for (const [, title, path] of rows) {
      const links = page.locator('a').filter({ hasText: title });
      await links.nth(1).waitFor();
      assert.deepEqual(await links.evaluateAll((nodes) => nodes.map((n) => n.getAttribute('href'))), [path, path], title);
    }
    await page
      .getByRole('link', { name: /Review account/ })
      .last()
      .click();
    await page.waitForURL('**/settings/users?show=waiting');
    assert.deepEqual(errors, []);
    console.log('ok', ctx.browser().browserType().name(), 'the dashboard and bell lead to the relevant account, window, request or alert');
  } finally {
    await page.close();
  }
}

export async function checkAlertRecord(ctx, core) {
  const page = await ctx.newPage();
  page.setDefaultTimeout(6000);
  const channel = await core.write('CreateNotificationChannel', {
    name: 'Team updates',
    config: { enabled: true, endpoint: { type: 'Browser', params: {} }, alert_types: ['Custom'] },
  });
  try {
    const message = 'Maintenance complete ' + channel.id;
    const details = 'A service moved to another host.';
    const saved = await core.run('SendAlert', { channels: [channel.id], message, details, record_only: true });
    assert.ok(saved.success);
    const long = 'Announcement'.repeat(20) + channel.id;
    await core.run('SendAlert', { channels: [channel.id], message: long, record_only: true });
    const history = await core.read('ListAlerts', { query: { type: 'Custom' } });
    const { id } = history.find((a) => a.data.message === message);
    const newer = history.find((a) => a.data.message === long);
    const link = core.url + '/alerts?tab=history&alert=' + id;
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.addInitScript(() =>
      Object.defineProperty(navigator, 'clipboard', {
        value: {
          writeText: async (text) => {
            window.savedLink = text;
          },
        },
      }),
    );
    await page.setViewportSize({ width: 320, height: 780 });
    await page.goto(core.url + '/alerts?tab=history');
    await page.locator(`[data-key="${id}"] button[aria-expanded]`).click();
    const table = page.locator('[data-slot=table-container]').first();
    assert.ok(await table.evaluate((n) => n.scrollWidth <= n.clientWidth + 1));
    const title = page.locator(`[data-key="${newer.id}"] button[aria-expanded]`);
    const lines = () => title.evaluate((n) => Math.round(n.clientHeight / parseFloat(getComputedStyle(n).lineHeight)));
    assert.ok((await lines()) <= 3, 'a long title leaves room to see other alerts');
    const earlier = page.locator(`[data-key="${id}"] + tr`);
    assert.equal(await earlier.getByText(long).count(), 0, 'later alerts never occur in the earlier list');
    await page.getByRole('button', { name: 'Copy alert link' }).first().click();
    await page.waitForFunction((url) => window.savedLink === url, link);
    await title.click();
    assert.ok((await lines()) > 3, 'the full title is available on expansion');
    await page
      .locator(`[data-key="${newer.id}"] + tr`)
      .getByRole('link', { name: new RegExp(message) })
      .click();
    await page.getByRole('dialog', { name: message }).waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('dialog').waitFor({ state: 'hidden' });
    // Opening the saved link must still work when the alert is outside the visible history.
    await page.route('**/ListAlerts', (route) => route.fulfill({ json: [] }));
    await page.goto(link);
    const sheet = page.getByRole('dialog', { name: message });
    await sheet.getByText(details).waitFor();
    await sheet.getByText('No deliveries recorded for channels you can view.').waitFor();
    assert.ok(await sheet.evaluate((n) => n.scrollWidth <= n.clientWidth + 1 && n.getBoundingClientRect().right <= innerWidth + 1));
    await page.keyboard.press('Escape');
    await sheet.waitFor({ state: 'hidden' });
    assert.equal(new URL(page.url()).search, '?tab=history');
    await page.getByRole('tab', { name: 'History', selected: true }).waitFor();
    assert.deepEqual(errors, []);
    console.log(
      'ok',
      ctx.browser().browserType().name(),
      'an alert link opens one saved record outside the current page and closes back to History',
    );
  } finally {
    await page.close();
    await core.write('DeleteNotificationChannel', { channel: channel.id });
  }
}
