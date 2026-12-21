import assert from 'node:assert/strict';

export async function checkActivity(ctx, url, app) {
  const page = await ctx.newPage();
  page.setDefaultTimeout(5000);
  const started = {
    id: 'release-deploy',
    operation: 'DeployApp',
    start_ts: Date.now(),
    success: false,
    status: 'InProgress',
    operator: 'System',
    target: { type: 'App', id: app.id },
    target_name: app.name,
    logs: [],
  };
  const failed = { ...started, status: 'Complete', end_ts: started.start_ts + 6000 };
  const button = page.getByRole('button', { name: /^Activity:/ });
  const first = Promise.withResolvers();
  let snapshot = [];
  let socket;
  await page.routeWebSocket('**/ws', (ws) => {
    socket = ws;
  });
  await page.route('**/ListActivity', async (route) => {
    const json = snapshot;
    await first.promise;
    await route.fulfill({ json });
  });
  await page.route('**/GetRun', (route) => route.fulfill({ json: failed }));
  const send = (run) => socket.send(JSON.stringify({ t: 'event', e: { type: 'run', run } }));
  try {
    await Promise.all([page.waitForRequest('**/ListActivity'), page.goto(url + '/apps')]);
    await button.waitFor();
    send(started);
    await button.locator('[data-status="running"]').waitFor();
    const late = page.waitForResponse('**/ListActivity');
    first.resolve();
    await (await late).finished();
    await button.click();
    const row = page.locator('[data-slot=popover-content] a[href="/activity/release-deploy"]');
    await row.locator('[data-status="running"]').waitFor();
    snapshot = [failed];
    const fresh = page.waitForResponse('**/ListActivity');
    await socket.close();
    await (await fresh).finished();
    await row.locator('[data-status="failed"]').waitFor();
    await button.locator('[data-status="failed"]').waitFor();
    assert.match(await button.getAttribute('aria-label'), /Deploy.*Failed/);
    await page.keyboard.press('Escape');
    await row.waitFor({ state: 'hidden' });
    snapshot = [started];
    await page.reload();
    await button.locator('[data-status="running"]').waitFor();
    assert.match(await button.getAttribute('aria-label'), /1 running/);
    send({ ...failed, success: true });
    await button.locator('[data-status="success"]').waitFor();
    console.log('ok', ctx.browser().browserType().name(), 'Activity honors late replies, reconnects and runs already in progress');
  } finally {
    first.resolve();
    await page.close();
  }
}

export async function checkWorkflowOutput(ctx, core) {
  const engine = ctx.browser().browserType().name();
  const workflow = await core.write('CreateWorkflow', {
    name: 'release-steps-' + engine,
    config: { steps: [{ kind: 'call', name: 'Check deployment', call: 'Sleep', params: { duration_ms: 25 } }] },
  });
  const { id } = await core.execute('RunWorkflow', { workflow: workflow.id });
  const result = await core.waitUpdate(id);
  assert.ok(result.success);
  const output = result.logs.find((log) => log.step === '1')?.stdout.trim();
  assert.ok(output);
  const page = await ctx.newPage();
  let requests = 0;
  page.on('request', (req) => {
    if (req.url().endsWith('/GetRun') && req.postDataJSON().id === id) requests++;
  });
  try {
    await page.goto(core.url + '/activity/' + id);
    const steps = page.locator('[data-slot=workflow-run]');
    await steps.getByRole('button', { name: /Check deployment/ }).click();
    await steps.getByRole('log').getByText(output, { exact: false }).first().waitFor({ timeout: 5000 });
    await page.locator('[data-slot=update-log]').first().waitFor();
    assert.equal(requests, 1, 'the run, its steps and output use the same record');
    console.log('ok', engine, 'workflow output in one detail read');

    await core.write('UpdateWorkflow', {
      workflow: workflow.id,
      config: { steps: [{ kind: 'call', name: 'Waiting', call: 'Sleep', params: { duration_ms: 30_000 } }] },
    });
    const waiting = await core.execute('RunWorkflow', { workflow: workflow.id });
    const cancel = await core.run('CancelWorkflowRun', { workflow: workflow.id, run: waiting.id });
    assert.ok(cancel.success);
    assert.ok((await core.waitUpdate(waiting.id)).cancelled);
    await page.goto(core.url + '/workflows');
    const row = page.locator(`[data-key="${waiting.id}"][data-out]`);
    for (let i = 0; i < 2; i++) {
      await row.waitFor({ timeout: 5000 });
      assert.equal(await row.getAttribute('data-out'), 'cancelled');
      assert.match(await row.innerText(), /cancelled|abgebrochen/i);
      if (!i) await page.reload();
    }
    console.log('ok', engine, 'cancelled workflow stays cancelled after a reload');
  } finally {
    await page.close();
  }
}

export async function checkRunHistory(ctx, core) {
  const engine = ctx.browser().browserType().name();
  const server = await core.write('CreateServer', {
    name: 'stack-host-' + engine,
    config: { enabled: false, address: 'ws://127.0.0.1:1' },
  });
  const swarm = await core.write('CreateSwarm', { name: 'fleet-' + engine, config: { server_ids: [server.id] } });
  const apps = [];
  const page = await ctx.newPage();
  page.setDefaultTimeout(7500);
  try {
    for (let i = 1; i <= 3; i++)
      apps.push(
        await core.write('CreateApp', {
          name: `release-stack-${i}-${engine}`,
          config: { server_id: server.id, swarm_id: swarm.id, compose: 'services:\n  web:\n    image: nginx:alpine\n' },
        }),
      );
    const calls = [];
    let records = [];
    await page.route('**/api/v1/ListActivity', async (route) => {
      const body = route.request().postDataJSON();
      if (body.target || body.targets) calls.push(body);
      if (!body.targets) return route.continue();
      const response = await route.fetch();
      records = await response.json();
      // Give one result a distinct cancelled run so that it cannot be replaced by the live copy.
      const cancelled = {
        ...records[0],
        id: 'release-cancelled',
        start_ts: Date.now(),
        end_ts: Date.now(),
        operation: 'DeployApp',
        status: 'Complete',
        success: false,
        cancelled: true,
      };
      await route.fulfill({ response, json: [cancelled, ...records] });
    });
    await page.goto(`${core.url}/swarms/${swarm.id}?tab=runs`);
    const bar = page.locator('[role=listitem][href="/activity/release-cancelled"]');
    await bar.waitFor();
    assert.match(await bar.getAttribute('aria-label'), /cancelled/i);
    assert.match(await bar.getAttribute('title'), /cancelled/i);
    assert.deepEqual(new Set(records.map((r) => r.target.id)), new Set(apps.map((a) => a.id)));
    assert.equal(calls.length, 2, 'one read for the swarm, one for its stacks');
    for (const image of ['nginx:stable', 'nginx:alpine'])
      await core.write('UpdateApp', { app: apps[0].id, config: { compose: `services:\n  web:\n    image: ${image}\n` } });
    calls.length = 0;
    await page.goto(`${core.url}/apps/${apps[0].id}?tab=deploys`);
    await page.locator('[data-slot=update-log]').first().waitFor();
    assert.equal(calls.length, 1, 'the app header, chart and run browser share a read');
    assert.equal(calls[0].target.id, apps[0].id);
    console.log('ok', engine, 'shared app and swarm history and cancelled chart labels');
    const history = page.locator('[data-slot=run-browser]');
    const rows = history.locator('button[data-key]');
    assert.ok((await rows.count()) >= 3);
    const detail = history.locator('a[href^="/activity/"]').last();
    const first = await detail.getAttribute('href');
    await detail.press('ArrowDown');
    assert.equal(await detail.getAttribute('href'), first, 'arrow keys in a log must stay in the current run');
    assert.equal(await rows.first().getAttribute('aria-expanded'), 'true');
    await rows.first().press('ArrowDown');
    const selected = history.getByRole('button', { expanded: true }).and(rows);
    const focused = () => selected.evaluate((el) => el === document.activeElement);
    assert.equal(await selected.getAttribute('data-key'), await rows.nth(1).getAttribute('data-key'));
    assert.ok(await focused());
    await selected.press('End');
    assert.equal(await selected.getAttribute('data-key'), await rows.last().getAttribute('data-key'));
    await selected.press('Home');
    assert.equal(await selected.getAttribute('data-key'), await rows.first().getAttribute('data-key'));
    await selected.press('Space');
    await detail.waitFor({ state: 'detached' });
    await rows.first().press('Enter');
    await detail.waitFor();
    assert.equal(await detail.getAttribute('href'), first);
    console.log('ok', engine, 'run headers expand and move from the keyboard without taking over keys inside a log');
  } finally {
    await page.close();
    for (const app of apps) await core.write('DeleteApp', { app: app.id });
    await core.write('DeleteSwarm', { swarm: swarm.id });
    await core.write('DeleteServer', { server: server.id });
  }
}

export async function checkUnseen(ctx, core, engine) {
  const page = await ctx.newPage();
  const reading = Promise.withResolvers();
  const release = Promise.withResolvers();
  page.setDefaultTimeout(5500);
  let live;
  await page.routeWebSocket('**/ws', (ws) => {
    live = ws;
  });
  await page.route('**/auth/me', async (route) => {
    const response = await route.fetch();
    const { user } = await response.json();
    await route.fulfill({ response, json: { user: { ...user, language: 'en', unseen_activity: 2 } } });
  });
  await page.route(
    '**/SetLastSeenActivity',
    async (route) => {
      const response = await route.fetch();
      reading.resolve((await response.json()).last_activity_view);
      await release.promise;
      await route.fulfill({ response });
    },
    { times: 1 },
  );
  try {
    await page.goto(core.url + '/apps');
    const activity = (count) => page.getByRole('button', { name: new RegExp(`^Activity: .*\\b${count} new`) });
    await activity(2).click();
    const when = await reading.promise;
    const run = {
      id: 'later-run',
      operation: 'RunWorkflow',
      operator: 'System',
      start_ts: when + 1,
      status: 'InProgress',
      success: false,
      target: { type: 'System', id: '' },
      logs: [],
    };
    const send = () => live.send(JSON.stringify({ t: 'event', e: { type: 'run', run } }));
    send();
    await activity(3).waitFor();
    release.resolve();
    await activity(1).waitFor();
    send();
    await page.keyboard.press('Escape');
    await activity(1).click();
    await page.getByRole('button', { name: /^Activity: (?!.*\d+ new)/ }).waitFor();
    assert.equal(await activity(1).count(), 0);
    console.log('ok', engine, 'a late seen response preserves newer activity until the next opening');
  } finally {
    release.resolve();
    await page.close();
  }
}
