import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

export async function checkSlowSandboxReads(ctx, core, engine) {
  const { id } = await core.read('GetServer', { server: 'local' });
  const page = await ctx.newPage();
  page.setDefaultTimeout(9000);
  const second = Promise.withResolvers();
  const socket = Promise.withResolvers();
  let connected = true;
  let count = 0;
  let inFlight = 0;
  let peak = 0;
  await page.routeWebSocket('**/ws', (ws) => socket.resolve(ws));
  await page.route('**/GetServerMicrosandbox', (route) =>
    route.fulfill({ json: { connected, capability: { installed: true, available: true, version: '1.0', doctor: { rows: [] } } } }),
  );
  await page.route('**/ListServerSandboxes', async (route) => {
    const n = ++count;
    peak = Math.max(peak, ++inFlight);
    if (n === 1) await delay(4300); // Longer than the four-second polling interval
    if (n === 2) await second.promise;
    inFlight--;
    const box = { name: 'remote-sandbox-' + n, state: 'Running', image: 'busybox:1.37', cpus: 1, memory_mib: 128 };
    await route.fulfill({ json: { sandboxes: [box] } });
  });
  try {
    await page.goto(core.url + '/servers/local?tab=sandboxes');
    const row = (n) => page.getByText('remote-sandbox-' + n, { exact: true }).first();
    await row(1).waitFor();
    second.resolve();
    await row(2).waitFor();
    assert.equal(peak, 1, 'a pending sample must finish before the next request');
    const ws = await socket.promise;
    const change = (state) => ws.send(JSON.stringify({ t: 'event', e: { type: 'resource', target: { type: 'Server', id }, state } }));
    connected = false;
    change('NotOk');
    await page.getByText('Vigil asks this server about microsandbox once its agent is connected.').waitFor();
    connected = true;
    change('Ok');
    await row(3).waitFor();
    console.log('ok', engine, 'slow sandbox samples appear in order and resume on reconnect');
  } finally {
    second.resolve();
    await page.close();
  }
}

async function refreshWhileOpen(page, visit, { path, name, request, reading, updated }) {
  const reply = Promise.withResolvers();
  const hold = async (route) => {
    await reply.promise;
    await route.fulfill({ json: reading });
  };
  await page.route(request, hold);
  try {
    await visit(path);
    const trigger = page.getByRole('button', { name: 'More for ' + name, exact: true }).first();
    await trigger.click();
    await page.getByRole('menuitem').first().waitFor();
    await page.keyboard.press('ArrowDown');
    const focused = await page.locator('[role="menuitem"]:focus').elementHandle();
    reply.resolve();
    await updated.waitFor();
    assert.ok(await focused.evaluate((node) => node.isConnected && node === document.activeElement), path + ' lost menu focus on refresh');
    await page.keyboard.press('Escape');
    await page.getByRole('menu').waitFor({ state: 'hidden' });
    await trigger.and(page.locator(':focus')).waitFor();
  } finally {
    reply.resolve();
    await page.unroute(request, hold);
  }
}

export async function checkTableRefresh(page, engine, visit, app) {
  const services = [{ name: 'refreshed-service', state: 'running', containers: 1, running: 1 }];
  await refreshWhileOpen(page, visit, {
    path: '/apps',
    name: app.name,
    request: '**/GetListLoad',
    reading: { ts: Date.now(), items: { [app.id]: { cpu: 1, mem_mb: 5, points: [], containers: 1, services } }, total: {} },
    updated: page.locator('td [title^="refreshed-service:"]').first(),
  });
  const container = {
    name: 'refresh-web',
    image: 'example',
    state: 'running',
    status: 'Up 18 seconds',
    server_id: 'local',
    server_name: 'local',
  };
  const list = (route) => route.fulfill({ json: [container] });
  await page.route('**/ListAllContainers', list);
  try {
    await refreshWhileOpen(page, visit, {
      path: '/containers',
      name: container.name,
      request: '**/ListAllContainerStats',
      reading: [{ ...container, cpu_perc: 42.7, mem_used_mb: 20, mem_perc: 5 }],
      updated: page.locator('td[data-col=cpu]', { hasText: '42.7' }).first(),
    });
    const uptime = page.locator('td[data-col=uptime] span[title]').first();
    const displayed = await uptime.innerText();
    assert.match(displayed, /^\d+\s+s$/);
    await page.waitForFunction((before) => {
      const cell = document.querySelector('td[data-col=uptime] span[title]');
      return cell && cell.innerText !== before && cell.title === 'up ' + cell.innerText;
    }, displayed);
    container.state = 'exited';
    container.status = 'Exited (7) 2 minutes ago';
    const inspection = (r) =>
      r.fulfill({
        json: {
          Id: 'refresh-web',
          Name: '/refresh-web',
          Config: { Image: 'example' },
          Created: new Date(Date.now() - 600000).toISOString(),
          State: { Running: false, StartedAt: new Date(Date.now() - 300000).toISOString(), ExitCode: 7, Status: 'exited' },
        },
      });
    await page.route('**/InspectContainer', inspection);
    try {
      await visit('/containers/local/refresh-web');
      const header = page.locator('[data-page-part="0"]').first();
      await header
        .getByText(/created|made/i)
        .first()
        .waitFor();
      await header.getByText(/exited with code 7, 2 minutes ago/i).waitFor();
      assert.equal(await header.getByText(/^up \d+/i).count(), 0);
    } finally {
      await page.unroute('**/InspectContainer', inspection);
    }
  } finally {
    await page.unroute('**/ListAllContainers', list);
  }
  console.log('ok', engine, 'live app and container readings preserve open menus and keyboard focus');
}

export async function checkBusiest(ctx, core, engine) {
  const page = await ctx.newPage();
  page.setDefaultTimeout(7500);
  const local = await core.read('GetServer', { server: 'local' });
  const samples = [
    ['stopped', 99, 50],
    ['gamma', 2, 4],
    ['delta', 2, 5],
    ['beta', 2, 4],
    ['alpha', 3, 1],
    ['quiet', 0, 3],
    ['sixth', 0.2, 1],
    ['fifth', 1, 1],
  ];
  try {
    const containers = samples.map(([name]) => ({
      id: name,
      name,
      image: 'example',
      server_id: local.id,
      server_name: local.name,
      state: name === 'stopped' ? 'exited' : 'running',
      project: 'demo',
    }));
    const readings = samples.map(([name, cpu_perc, mem_used_mb]) => ({ name, cpu_perc, mem_used_mb }));
    await page.route('**/ListAllContainers', (r) => r.fulfill({ json: containers }));
    await page.route('**/GetContainerStats', (r) => r.fulfill({ json: readings.toReversed() }));
    const request = page.waitForRequest('**/GetContainerStats');
    await page.goto(core.url + '/servers/' + local.id);
    assert.deepEqual(
      (await request).postDataJSON().containers,
      containers.slice(1).map((c) => c.name),
    );
    const busiest = page.getByRole('table', { name: 'Busiest containers', exact: true });
    await busiest.waitFor();
    const hrefs = await busiest.getByRole('link').evaluateAll((nodes) => nodes.map((node) => node.href.split('/').at(-1)));
    assert.deepEqual(hrefs, ['alpha', 'delta', 'beta', 'gamma', 'fifth']);
    console.log('ok', engine, 'a named server table ranks only running containers by CPU, memory and name');
  } finally {
    await page.close();
  }
}

export async function checkVolumeRefresh(ctx, core, engine) {
  const page = await ctx.newPage();
  const socket = Promise.withResolvers();
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  let requests = 0;
  let active = 0;
  let peak = 0;
  await page.routeWebSocket('**/ws', (ws) => socket.resolve(ws));
  await page.route('**/ListVolumes', async (route) => {
    const n = ++requests;
    peak = Math.max(peak, ++active);
    started.resolve();
    if (n === 1) await release.promise;
    active--;
    await route.fulfill({ json: [{ name: 'refresh-volume-' + n, driver: 'local', size: 15, in_use: false }] });
  });
  try {
    await page.goto(core.url + '/servers/local?tab=volumes');
    const [ws] = await Promise.race([
      Promise.all([socket.promise, started.promise]),
      delay(15000, undefined, { ref: false }).then(() => {
        throw new Error('Volume subscription or first read never started');
      }),
    ]);
    for (let i = 0; i < 3; i++) {
      ws.send(JSON.stringify({ t: 'event', e: { type: 'containers' } }));
      await delay(500);
    }
    release.resolve();
    await page.getByText('refresh-volume-2', { exact: true }).first().waitFor({ timeout: 8000 });
    assert.equal(peak, 1, 'container changes must not interrupt a slow volume read');
    assert.equal(requests, 2, 'one catch-up read covers a burst');
    console.log('ok', engine, 'slow volume reads survive a burst of container changes');
  } finally {
    release.resolve();
    await page.close();
  }
}
