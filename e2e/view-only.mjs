// Somebody who may only view: no page gives them a switch that flips, and no button Core would refuse.
import assert from 'node:assert/strict';

const PASSWORD = 'view-only-fixture-pw';
/** what Etro draws as a span with a role: a press changes aria-checked where it is live */
const DRAWN = 'main :is([role=switch], [role=checkbox]):visible, main [data-readonly] [role=radio]:visible';

export async function checkViewOnly(ctx, core, engine) {
  const wait = { kind: 'call', call: 'Sleep', params: { duration_ms: 10 }, targets: '' };
  const workflow = await core.write('CreateWorkflow', {
    name: `view-only-${engine}`,
    config: {
      steps: [
        { ...wait, name: 'one' },
        { kind: 'parallel', name: 'both', steps: [{ ...wait, name: 'left' }] },
      ],
      schedules: [{ format: 'English', schedule: 'every day at 03:00', timezone: '', enabled: true }],
      events: [{ on: 'deploy_failed', type: '', names: '', alert_types: [], enabled: true }],
    },
  });
  const app = await core.write('CreateApp', {
    name: `view-only-app-${engine}`,
    config: { server_id: 'local', compose: 'services:\n  web:\n    image: nginx:alpine\n' },
  });
  const server = (await core.read('ListServers')).find((s) => s.name === 'local');
  const swarm = await core.write('CreateSwarm', { name: `view-only-${engine}`, config: { server_ids: [server.id] } });
  const username = `viewer-${engine}`;
  await core.as(username, PASSWORD);
  const user = (await core.read('ListUsers')).find((u) => u.username === username);
  const seen = [
    ['Workflow', workflow.id],
    ['App', app.id],
    ['Server', server.id],
    ['Swarm', swarm.id],
  ];
  for (const [type, id] of seen)
    await core.write('GrantOnResource', {
      user_target: { type: 'User', id: user.id },
      resource_target: { type, id },
      permission: { level: 'View', specific: [] },
    });
  const own = await ctx.browser().newContext({ serviceWorkers: 'block', reducedMotion: 'reduce', viewport: { width: 1440, height: 1100 } });
  try {
    assert.ok((await own.request.post(core.url + '/auth/login', { data: { username, password: PASSWORD } })).ok());
    const page = await own.newPage();
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const refused = [];
    page.on('response', (r) => r.status() === 403 && refused.push(r.url()));
    const visit = async (path) => {
      await page.goto(core.url + path);
      await page.locator('[data-page-slot] [data-page-part="0"]').first().waitFor();
      await page.waitForLoadState('networkidle');
    };
    let drawn = 0;
    for (const path of [
      '/workflows?tab=schedules',
      ...['steps', 'triggers', 'settings'].map((tab) => `/workflows/${workflow.id}?tab=${tab}`),
      ...['environment', 'settings'].map((tab) => `/apps/${app.id}?tab=${tab}`),
      `/servers/${server.id}?tab=settings`,
      `/swarms/${swarm.id}?tab=settings`,
    ]) {
      await visit(path);
      const controls = page.locator(DRAWN);
      for (let i = 0; i < (await controls.count()); i++) {
        const it = controls.nth(i);
        drawn++;
        const was = await it.getAttribute('aria-checked');
        const what = `${path}: ${(await it.getAttribute('aria-label')) ?? i}`;
        assert.equal(await it.getAttribute('aria-disabled'), 'true', what);
        await it.click({ force: true });
        await it.focus();
        await page.keyboard.press('Space');
        assert.equal(await it.getAttribute('aria-checked'), was, what);
      }
      // nothing was changed here, so nothing is asked on the way out
      await page.locator('nav a[href="/apps"]:visible').first().click();
      await page.waitForURL('**/apps');
    }
    assert.ok(drawn >= 8, `${drawn} switches looked at`);
    await visit('/workflows?tab=schedules');
    await page.locator('table tbody tr', { hasText: workflow.name }).getByText('On', { exact: true }).waitFor();
    await visit(`/swarms/${swarm.id}`);
    assert.equal(await page.getByRole('button', { name: /^Start a swarm/ }).count(), 0);
    // a swarm that is down offers to start one (this Docker may be in one): Operate on the server is not enough either
    const down = (x) => ({ ...x, state: 'Down', info: { ...x.info, err: 'This node is not a swarm manager.' } });
    for (const [name, change] of [
      ['ListSwarms', (all) => all.map(down)],
      ['GetSwarm', down],
      ['ListAllResources', (all) => ({ ...all, Swarm: all.Swarm.map(down) })],
    ])
      await page.route(`**/api/v1/${name}`, async (route) => {
        const answer = await route.fetch();
        await route.fulfill({ response: answer, json: change(await answer.json()) });
      });
    await core.write('GrantOnResource', {
      user_target: { type: 'User', id: user.id },
      resource_target: { type: 'Server', id: server.id },
      permission: { level: 'Operate', specific: [] },
    });
    await visit(`/swarms/${swarm.id}`);
    const start = page.getByRole('button', { name: /^Start a swarm/ });
    assert.equal(await start.count(), 0);
    await core.write('GrantOnResource', {
      user_target: { type: 'User', id: user.id },
      resource_target: { type: 'Server', id: server.id },
      permission: { level: 'Manage', specific: [] },
    });
    await visit(`/swarms/${swarm.id}`);
    await start.waitFor();
    assert.deepEqual([refused, errors], [[], []]);
    console.log('ok', engine, 'somebody who may only view finds no live switch and no button Core refuses');
  } finally {
    await own.close();
    await core.write('DeleteWorkflow', { workflow: workflow.id });
    await core.write('DeleteApp', { app: app.id });
    await core.write('DeleteSwarm', { swarm: swarm.id });
    // (the Users page offers its next steps only while there are at most two people: checkSignInSuggestion)
    await core.write('DeleteUser', { user: user.id });
  }
}
