// Run against the built UI with node e2e/onboarding.mjs --both. Each browser gets its own fresh Core.
// The second case uses only the project's sandboxed dind. No onboarding command is executed.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { checkInBrowsers } from './browser-core.mjs';

async function open(browser, core, cookie = core.cookie) {
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    reducedMotion: 'reduce',
    serviceWorkers: 'block',
  });
  const [name, value] = cookie.split('=');
  await ctx.addCookies([{ name, value, url: core.url }]);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.setDefaultTimeout(10000);
  const step = page.locator('[data-slot=step-form-step][aria-current=step]');
  const next = async (label) => {
    await step.locator('[data-slot=step-form-continue]').click();
    if (label) await step.locator('[data-slot=step-form-head]').filter({ hasText: label }).waitFor();
  };
  return {
    page,
    step,
    next,
    errors,
    close: async () => {
      await ctx.close();
      assert.deepEqual(errors, []);
    },
  };
}

const nowhere = { name: 'edge-berlin', config: { address: 'ws://127.0.0.1:9' } };
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const title = (page, selector, text) => page.locator(selector).filter({ hasText: text }).waitFor();
const setup = '[data-dash=setup]';
const deploy = '[data-dash=deploy]';
const connect = '[data-dash=connect]';
const options = '[data-dash=setup-line]';
const progress = async (page, n) => {
  await page
    .locator(setup + ' li')
    .nth(1)
    .waitFor();
  assert.equal(await page.locator(setup + ' li').count(), 2);
  assert.equal(await page.locator(setup + ' [role=progressbar]').getAttribute('aria-valuenow'), String(n));
};
const shot = async (page, shots, name) => {
  if (shots) {
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(shots, name + '.png'), animations: 'disabled' });
  }
};
const compose = async ({ page, step, next }, core, name) => {
  await page.goto(core.url + '/apps/new?from=ui');
  await step.locator('.cm-content').first().click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.insertText('services:\n  audit-web:\n    image: traefik/whoami:v1.11\n');
  await next('Server and name');
  await step.getByLabel('Name', { exact: true }).first().fill(name);
  await next('Environment');
  await next('Review');
};

await checkInBrowsers({ env: { VIGIL_LOCAL_AGENT: 'false' }, approveSignUps: true }, async ({ browser, core, shots }) => {
  const session = await open(browser, core);
  const { page, step, next } = session;
  await page.goto(core.url);
  await title(page, connect, 'Connect your first server');
  await title(page, deploy, 'Draft an app');
  await progress(page, 0);
  await title(page, options, 'Import from another tool');
  assert.equal(await page.locator(options).getByText('Connect another server').count(), 0);
  await shot(page, shots, 'first-server');
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await shot(page, shots, 'first-server-' + width);
    assert.ok(await page.locator(setup).evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole('button', { name: 'Hide', exact: true }).click();
  await page.locator(options).waitFor({ state: 'hidden' });
  await progress(page, 0);
  const member = await core.as('viewer', 'viewer-password-1');
  const viewer = await open(browser, core, member.cookie);
  await viewer.page.goto(core.url);
  await viewer.page.getByRole('heading', { name: 'Dashboard', exact: true }).first().waitFor();
  assert.equal(await viewer.page.locator([options, setup, connect, deploy].join(',')).count(), 0);
  await viewer.close();
  console.log('ok  zero servers, independent suggestions and a member without create access');

  await page.goto(core.url + '/apps/new?from=ui');
  await next('Server and name');
  const connectTab = step.locator('a[href="/servers/new"]');
  assert.equal(await connectTab.getAttribute('target'), '_blank');
  const opened = page.waitForEvent('popup');
  await connectTab.click();
  const tab = await opened;
  await tab.getByLabel('Server name').waitFor();
  await tab.close();
  assert.ok(page.url().includes('/apps/new'));
  const edge = await core.write('CreateServer', nowhere);
  await step.getByText('edge-berlin').first().waitFor();
  await page.goto(core.url);
  await title(page, connect, 'Check connection');
  await progress(page, 0);
  const actions = [];
  page.on('request', (req) => {
    const action = req.url().split('/').pop();
    if (['DeployApp', 'StartApp', 'RestartApp'].includes(action)) actions.push(action);
  });
  for (const image of [false, true]) {
    const app = image ? 'offline-image' : 'offline-compose';
    if (image) {
      await page.goto(core.url + '/apps/new?from=image');
      await step.getByPlaceholder(/nginx/).first().fill('traefik/whoami:v1.11');
      await step.getByLabel('Name', { exact: true }).first().fill(app);
      await next('Where it runs');
      await step.getByText('Not connected. You can save the app and deploy later.').waitFor();
      await next('Container');
    } else await compose(session, core, app);
    const toggle = step.getByRole('switch', { name: /Deploy now/ });
    await step.getByText(/edge-berlin is offline/).waitFor();
    assert.equal(await toggle.getAttribute('aria-checked'), 'false');
    assert.equal(await toggle.getAttribute('aria-disabled'), 'true');
    const help = step.getByRole('link', { name: 'Check connection' });
    assert.equal(await help.getAttribute('href'), `/servers/${edge.id}?tab=settings`);
    assert.equal(await help.getAttribute('target'), '_blank');
    await step.getByRole('button', { name: 'Create app', exact: true }).waitFor();
    await shot(page, shots, app + '-review');
    await next();
    await page.waitForURL(/\/apps\/(?!new)[^/]+/);
    const saved = await core.read('GetApp', { app });
    assert.equal(saved.config.server_id, edge.id);
    assert.ok(!saved.info.last_deployed_at);
    const first = page.getByRole('button', { name: 'Deploy', exact: true }).first();
    await first.waitFor();
    assert.equal(await first.getAttribute('aria-disabled'), 'true');
    assert.equal(await page.getByRole('button', { name: 'Start', exact: true }).first().getAttribute('aria-disabled'), 'true');
    assert.equal(await page.getByRole('button', { name: 'Redeploy', exact: true }).count(), 0);
    await page.getByRole('link', { name: 'Check connection' }).first().waitFor();
    await shot(page, shots, app + '-header');
    await page.goto(core.url);
    await progress(page, 0);
    if (!image) await title(page, setup, 'Open app');
  }
  // Replay only the server's connection state. The saved app remains real and has no deployment history.
  const reconnected = await core.read('GetApp', { app: 'offline-compose' });
  const all = '**/api/v1/ListAllResources';
  await page.route(all, async (route) => {
    const response = await route.fetch();
    const resources = await response.json();
    resources.Server.find((s) => s.id === edge.id).state = 'Ok';
    await route.fulfill({ response, json: resources });
  });
  await page.goto(core.url + '/apps/' + reconnected.id);
  await page.getByRole('group', { name: 'App actions', exact: true }).waitFor();
  assert.ok(await page.getByRole('button', { name: 'Deploy', exact: true }).first().isEnabled());
  assert.equal(await page.getByRole('button', { name: 'Start', exact: true }).first().getAttribute('aria-disabled'), 'true');
  await page.unroute(all);
  assert.deepEqual(actions, []);
  console.log('ok  both wizards saved real apps, no deploy or start, no setup credit');

  for (const language of ['en', 'de']) {
    await core.write('SetUserLanguage', { language });
    await page.goto(core.url + '/servers/' + edge.id);
    const notice = page.getByRole('list', { name: /edge-berlin/ });
    const action = notice.locator('a').filter({ hasText: language === 'de' ? 'Verbindung' : 'Connection' });
    await action.waitFor();
    assert.match(await notice.innerText(), language === 'de' ? /Starte den Agent/ : /Start its agent/);
    for (const width of [320, 390, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      const layout = await notice.evaluate((el) => {
        const lines = Array.from(el.querySelectorAll('p'));
        const control = el.querySelector('a').getBoundingClientRect();
        return {
          count: lines.length,
          clipped: lines.some(
            (p) =>
              p.scrollWidth > p.clientWidth + 1 ||
              p.scrollHeight > p.clientHeight + 1 ||
              p.getBoundingClientRect().right > window.innerWidth,
          ),
          below: control.top >= lines.at(-1).getBoundingClientRect().bottom - 1,
        };
      });
      assert.deepEqual(layout, { count: 2, clipped: false, below: width < 640 });
      if (width < 640) await shot(page, shots, `recovery-${language}-${width}`);
    }
    await action.click();
    await page.waitForURL(/tab=settings/);
  }
  console.log('ok  diagnosis and recovery wrap at 320 and 390, inline at 1440, English and German');
  await core.write('SetUserLanguage', { language: 'en' });
  await page.setViewportSize({ width: 1440, height: 900 });

  const reserved = await core.write('CreateServer', { name: 'edge-hamburg', config: {} });
  const serverName = step.getByLabel('Server name');
  await page.goto(core.url + '/servers/new');
  await serverName.fill('Edge Berlin!');
  await step
    .locator('[data-error-text]')
    .filter({ hasText: /already identifies a server/ })
    .waitFor();
  assert.equal(await step.getByRole('link', { name: 'Open edge-berlin' }).getAttribute('href'), '/servers/' + edge.id);
  await next();
  await serverName.waitFor();
  assert.equal((await core.read('ListOnboardingKeys')).length, 0);
  await shot(page, shots, 'duplicate');
  await page.goto(core.url + '/servers/new?mode=inbound');
  await serverName.fill('Edge Hamburg!');
  await step.getByText(/This server already exists/).waitFor();
  await next('How it connects');
  await next();
  await step.getByRole('radio', { name: /The agent connects to Vigil/ }).waitFor();
  assert.equal((await core.read('ListOnboardingKeys')).length, 0);
  console.log('ok  normalized duplicates blocked and pre-created names require outbound');

  // Use real key creation. Substitute only the readbacks of a live connection and its key receipt, never run a command.
  await page.clock.install();
  for (const precreated of [true, false]) {
    const name = precreated ? reserved.name : 'edge-fresh';
    await page.goto(core.url + '/servers/new');
    await serverName.fill(name);
    if (precreated) await step.getByText(/waiting for its agent/).waitFor();
    await next('How it connects');
    await next('Run the agent');
    await step.locator('[data-slot=command-snippet]').first().waitFor();
    const before = await core.read('ListOnboardingKeys');
    const keyId = before.find((k) => k.name.includes(name)).id;
    const target = precreated ? reserved : await core.write('CreateServer', { name, config: {} });
    const rows = await core.read('ListServers');
    const arrived = rows.map((r) => (r.id === target.id ? { ...r, state: 'Ok', info: { ...r.info, connection: 'outbound' } } : r));
    const list = '**/api/v1/ListServers';
    const keys = '**/api/v1/ListOnboardingKeys';
    await page.clock.fastForward(46000);
    const again = step.getByRole('button', { name: 'Check again', exact: true });
    await again.waitFor();
    await page.route(list, (route) => route.fulfill({ json: arrived }));
    let confirmed = !precreated;
    await page.route(keys, (route) =>
      route.fulfill({ json: before.map((k) => (k.id === keyId && confirmed ? { ...k, onboarded: [target.id] } : k)) }),
    );
    await again.click();
    if (!confirmed) {
      await step.getByText(/A different agent connected/).waitFor();
      assert.equal(new URL(page.url()).pathname, '/servers/new');
      confirmed = true;
      await again.click();
    }
    await page.waitForURL(new RegExp('/servers/' + target.id + '$'));
    assert.equal((await core.read('ListOnboardingKeys')).length, before.length);
    await page.unroute(list);
    await page.unroute(keys);
  }
  console.log('ok  waiting guidance, same-key retry and matching receipts for original and fresh server IDs');
  await session.close();
});

await checkInBrowsers({}, async ({ browser, core, shots }) => {
  const session = await open(browser, core);
  const { page, step } = session;
  const [local] = await core.read('ListServers');
  assert.equal(local?.state, 'Ok', 'The sandboxed dind needs to be connected');
  await page.goto(core.url);
  await title(page, deploy, 'Deploy an app');
  await progress(page, 1);
  await title(page, options, 'Connect another server');
  await core.write('CreateServer', nowhere);
  await page.reload();
  await title(page, deploy, 'Deploy an app');
  await progress(page, 1);
  await title(page, options, 'Send alerts somewhere');
  assert.equal(await page.locator(options).getByText('Connect another server').count(), 0);
  const name = 'onboarding-' + Date.now().toString(36);
  await compose(session, core, name);
  const toggle = step.getByRole('switch', { name: /Deploy now/ });
  assert.equal(await toggle.getAttribute('aria-checked'), 'true');
  await toggle.click();
  await session.next();
  await page.waitForURL(/\/apps\/(?!new)[^/]+/);
  const app = await core.read('GetApp', { app: name });
  assert.equal(app.config.server_id, local.id);
  await page.goto(core.url);
  await progress(page, 1);
  await page.locator(setup).getByRole('button', { name: 'Open app' }).click();
  await page.waitForURL(new RegExp('/apps/' + app.id));
  const first = page.getByRole('button', { name: 'Deploy', exact: true }).first();
  await first.waitFor();
  assert.equal(await first.isEnabled(), true);
  assert.equal(await page.getByRole('button', { name: 'Start', exact: true }).first().getAttribute('aria-disabled'), 'true');
  try {
    await first.click();
    for (let i = 0; i < 100; i++) {
      if ((await core.read('GetApp', { app: app.id })).info.last_deployed_at) break;
      await delay(400);
    }
    assert.ok((await core.read('GetApp', { app: app.id })).info.last_deployed_at);
    await page.getByRole('button', { name: 'Redeploy', exact: true }).first().waitFor();
    await page.goto(core.url);
    await title(page, deploy, 'Deploy an app');
    await page.getByText(name, { exact: true }).first().waitFor();
    assert.equal(await page.locator(setup).count(), 0);
    await shot(page, shots, 'deployed');
    console.log('ok  one and several servers, healthy default, actual first deploy in dind and Redeploy');
  } finally {
    await core.run('DestroyApp', { app: app.id });
    await core.write('DeleteApp', { app: app.id });
  }
  await session.close();
});
