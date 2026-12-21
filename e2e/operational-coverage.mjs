// A real temporary Core with quiet inventory and deterministic log frames on the browser socket.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { checkInBrowsers } from './browser-core.mjs';

await checkInBrowsers({}, async ({ browser, core, shots }) => {
  const local = (await core.read('ListServers'))[0];
  assert.equal(local.state, 'Ok');
  const app = await core.write('CreateApp', { name: 'checkout', config: { server_id: local.id, compose: 'services: {}\n' } });
  const context = await browser.newContext({ reducedMotion: 'reduce', serviceWorkers: 'block' });
  const [name, value] = core.cookie.split('=');
  await context.addCookies([{ name, value, url: core.url }]);
  const page = await context.newPage();
  page.setDefaultTimeout(7500);
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  const online = await core.write('CreateApp', {
    name: 'online',
    config: { server_id: local.id, compose: 'services:\n  web:\n    image: nginx:1.27\n' },
  });
  await core.write('RefreshApp', { app: online.id });
  assert.deepEqual(
    (await core.read('ListAppServices', { app: online.id })).map((row) => row.service),
    ['web'],
  );
  const detail = core.url + '/apps/' + online.id + '/services/';
  // Simulate the empty cache immediately after connection. Retry must refresh the real Compose inventory.
  let refreshed = false;
  await page.route('**/api/v1/GetApp', async (route) => {
    if (refreshed) return route.continue();
    const response = await route.fetch();
    const data = await response.json();
    delete data.info.latest_services;
    await route.fulfill({ response, json: data });
  });
  await page.route('**/api/v1/ListAppServices', (route) => (refreshed ? route.continue() : route.fulfill({ json: [] })));
  page.on('request', (req) => {
    if (req.url().endsWith('/RefreshApp')) refreshed = true;
  });
  await page.goto(detail + 'web');
  await page.getByText('Service details unavailable', { exact: true }).waitFor();
  const response = page.waitForResponse('**/api/v1/RefreshApp');
  await page.getByRole('button', { name: 'Try again', exact: true }).click();
  assert.ok((await response).ok());

  assert.ok(refreshed);
  await page.unroute('**/api/v1/GetApp');
  await page.unroute('**/api/v1/ListAppServices');
  await page.getByRole('group', { name: 'Service actions', exact: true }).waitFor();
  await page.goto(detail + 'missing');
  await page.getByText('online has no service named missing', { exact: true }).waitFor();
  assert.equal(await page.getByRole('group', { name: 'Service actions', exact: true }).count(), 0);
  console.log('ok connected host distinguishes declared and missing services');

  const sources = ['api', 'jobs', 'web'];
  const subscriptions = [];
  const active = new Map();
  const retry = async (control) => {
    const expected = subscriptions.length + 1;
    await control.click();
    const deadline = Date.now() + 7500;
    while (subscriptions.length < expected && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 25));
    assert.equal(subscriptions.length, expected);
  };
  await page.route('**/api/v1/ListAppServices', (r) =>
    r.fulfill({ json: sources.map((service) => ({ service, container: { name: service, state: 'running', labels: {} } })) }),
  );
  for (const call of ['ListAllContainers', 'ListDockerEvents']) await page.route('**/api/v1/' + call, (r) => r.fulfill({ json: [] }));
  await page.routeWebSocket('**/ws', (ws) => {
    ws.onMessage((data) => {
      const { t, id, params, kind } = JSON.parse(data);
      if (t !== 'stream') return;
      const key = params.container ?? params.server;
      const emit = (frame) => ws.send(JSON.stringify({ id, ...frame }));
      active.set(key, emit);
      if (kind === 'container_logs') {
        subscriptions.push(key);
        if (params.tail) emit({ t: 'data', d: { ts: 10000, text: 'from-' + key, stream: 'stdout' } });
      }
    });
  });
  const slot = page.locator('[data-page-slot]');
  await page.goto(core.url + '/apps/' + app.id + '?tab=logs');
  const well = slot.locator('[data-stream]');
  await well.getByText('from-web', { exact: true }).waitFor();
  assert.equal(subscriptions.length, 3);
  const line = (source, text) => active.get(source)({ t: 'data', d: { ts: Date.now(), text, stream: 'stdout' } });
  active.get('jobs')({ t: 'end', error: 'Fixture interrupted' });
  line('api', 'api-still-running');
  await well.getByText('api-still-running', { exact: true }).waitFor();
  line('web', 'web-still-running');
  await well.getByText('web-still-running', { exact: true }).waitFor();
  const status = slot.locator('[data-log-source-state]');
  await status.filter({ hasText: 'jobs' }).waitFor();
  await slot.getByRole('button', { name: /2 of 3 live/ }).waitFor();
  assert.match(await status.innerText(), /Interrupted.*Last line/s);
  if (shots) await page.screenshot({ animations: 'disabled', path: join(shots, 'logs-interrupted.png') });
  await retry(status.getByRole('button', { name: /Try again/ }));
  await status.waitFor({ state: 'hidden' });

  assert.equal(subscriptions.filter((x) => x === 'api').length, 1);
  line('jobs', 'resumed');
  await well.getByText('resumed', { exact: true }).waitFor();
  assert.equal(await well.getByText('from-jobs', { exact: true }).count(), 1);
  assert.equal(subscriptions.length, 4);
  // A retry must leave the operator reading the same earlier lines while incoming messages wait.
  for (let i = 0; i < 80; i++) line('api', 'position-' + i);
  await well.getByText('position-79', { exact: true }).waitFor();
  const log = well.getByRole('log');
  await slot.locator('[role=toolbar]').first().getByRole('button', { name: /^Live/ }).click();
  await slot.locator('[data-paused]').first().waitFor();
  const position = await log.evaluate((el) => (el.scrollTop = 140));
  active.get('web')({ t: 'end' });
  await retry(status.getByRole('button', { name: /Try again for web/ }));
  line('web', 'received-while-paused');
  await status.waitFor({ state: 'hidden' });
  assert.equal(await log.evaluate((el) => el.scrollTop), position);
  assert.equal(await well.getByText('received-while-paused', { exact: true }).count(), 0);
  await slot
    .locator('[role=toolbar]')
    .first()
    .getByRole('button', { name: /^Paused/ })
    .click();
  await well.getByText('received-while-paused', { exact: true }).waitFor();
  assert.equal(subscriptions.filter((x) => x === 'api').length, 1);
  console.log('ok paused retry preserves scroll and incoming lines');
  active.get('api')({ t: 'end' });
  active.get('jobs')({ t: 'end' });
  active.get('web')({ t: 'end' });
  await status.nth(2).waitFor();
  assert.match(await status.first().innerText(), /Ended/);
  assert.doesNotMatch(await slot.locator('[role=toolbar]').first().innerText(), /\bLive\b/);
  console.log('ok partial and ended streams, selective retry, retained lines');

  await page.goto(core.url + '/containers');
  await slot.getByText('No containers', { exact: true }).waitFor();
  await page.goto(core.url + '/activity?tab=events');
  await slot.getByText('Waiting for events', { exact: true }).waitFor();
  assert.match(await slot.innerText(), /Busiest minute:\s*0 events/);
  const other = await core.write('CreateServer', { name: 'edge-offline', config: { enabled: false, address: 'ws://127.0.0.1:1' } });
  for (const path of ['/containers', '/activity?tab=events']) {
    await page.goto(core.url + path);
    await slot
      .getByText(/1 of 2 servers/)
      .first()
      .waitFor();
    await slot
      .locator('a[href*="' + other.id + '"]')
      .filter({ hasText: 'edge-offline' })
      .first()
      .waitFor();
  }
  if (shots) await page.screenshot({ animations: 'disabled', path: join(shots, 'partial-events.png') });
  active.get(local.id)({ t: 'end', error: 'Events unavailable' });
  await slot.getByText('Waiting for a connection', { exact: true }).first().waitFor();
  assert.doesNotMatch(await slot.innerText(), /Busiest minute|Start, stop or pull/);
  await slot.getByRole('button', { name: /Try again/ }).click();
  await slot
    .getByText(/1 of 2 servers/)
    .first()
    .waitFor();
  console.log('ok connected, quiet, partial, interrupted and retried');
  assert.deepEqual(errors, []);
});

await checkInBrowsers({ env: { VIGIL_LOCAL_AGENT: 'false' } }, async ({ browser, core, shots }) => {
  const server = await core.write('CreateServer', { name: 'edge-inventory', config: { enabled: false, address: 'ws://127.0.0.1:1' } });
  const context = await browser.newContext({ reducedMotion: 'reduce', serviceWorkers: 'block' });
  const [name, value] = core.cookie.split('=');
  await context.addCookies([{ name, value, url: core.url }]);
  const page = await context.newPage();
  page.setDefaultTimeout(7500);
  const draft = await core.write('CreateApp', {
    name: 'draft',
    config: { server_id: server.id, compose: 'services:\n  web:\n    image: nginx:1.27\n' },
  });
  assert.deepEqual(await core.read('ListAppServices', { app: draft.id }), []);
  for (const [language, width] of [
    ['en', 1280],
    ['de', 320],
  ]) {
    await core.write('SetUserLanguage', { language });
    await page.setViewportSize({ width, height: 810 });
    for (const [key, path] of [
      ['containers', '/containers'],
      ['events', '/activity?tab=events'],
    ]) {
      await page.goto(core.url + path);
      const slot = page.locator('[data-page-slot]');
      await slot
        .getByText(language === 'de' ? 'Warten auf eine Verbindung' : 'Waiting for a connection', { exact: true })
        .first()
        .waitFor();
      await slot
        .locator('a[href="/servers/' + server.id + '?tab=settings"]')
        .filter({ hasText: server.name })
        .waitFor();
      assert.doesNotMatch(await slot.innerText(), /Busiest minute|Start, stop or pull|No containers|Keine Container|Ereignisse pro Minute/);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      if (key === 'containers') assert.doesNotMatch(await slot.locator('[data-key="all"]').innerText(), /0/);
      if (shots) await page.screenshot({ animations: 'disabled', path: join(shots, key + '-offline-' + language + '.png') });
    }
    await page.goto(core.url + '/apps/' + draft.id + '/services/web?tab=logs');
    const slot = page.locator('[data-page-slot]').last();
    const de = language === 'de';
    await slot.getByText(de ? 'Servicedetails nicht verfügbar' : 'Service details unavailable', { exact: true }).waitFor();
    assert.doesNotMatch(await slot.innerText(), /has no service named|hat keinen Service namens/);
    const link = slot.getByRole('link', { name: de ? 'Verbindung prüfen' : 'Check connection' });
    assert.equal(await link.getAttribute('href'), '/servers/' + server.id + '?tab=settings');
    assert.equal(await slot.getByRole('group', { name: /Service actions|Service-Aktionen/ }).count(), 0);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    if (shots) await page.screenshot({ path: join(shots, 'service-offline-' + language + '.png'), animations: 'disabled' });
    // Supply the agent's inventory on retry without deploying the draft or changing the URL.
    const path = '**/api/v1/ListAppServices';
    await page.route(path, (route) => route.fulfill({ json: [{ service: 'web', image: 'nginx:1.27', container: null }] }));
    await slot.getByRole('button', { name: de ? 'Erneut versuchen' : 'Try again' }).click();
    await slot.getByText('nginx:1.27', { exact: true }).first().waitFor();
    assert.ok(page.url().endsWith('/services/web?tab=logs'));
    await page.unroute(path);
    console.log('ok missing server, unverified service and retry', language, width);
  }
});
