// A clean Core per browser, using only the project's sandboxed Docker. Never target a running installation.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { checkInBrowsers } from './browser-core.mjs';

await checkInBrowsers({}, async ({ browser, core, shots }) => {
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 }, reducedMotion: 'reduce', serviceWorkers: 'block' });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const name = 'recovery-' + Date.now().toString(36);
  const compose = (message) =>
    'services:\n  web:\n    image: busybox:1.37\n    command: ["sh", "-c", "echo ' + message + '; sleep 3600"]\n';
  const shot = async (label) => {
    if (shots) await page.screenshot({ path: join(shots, label + '.png'), animations: 'disabled' });
  };
  const slot = page.locator('[data-page-slot]').last();
  const button = (label) => slot.getByRole('button', { name: label, exact: true }).first();
  await page.goto(core.url);
  await page.locator('input[autocomplete^=username]').fill('admin');
  const password = page.locator('input[type=password]');
  await password.fill('test-admin-pw');
  await password.press('Enter');
  await page.locator('[data-dash=deploy]').getByText('Deploy an app', { exact: true }).first().waitFor();
  await page.goto(core.url + '/apps/new?from=ui');
  const step = page.locator('[data-slot=step-form-step][aria-current=step]');
  const next = () => page.locator('[data-slot=step-form-continue]').click();
  await step.locator('.cm-content').first().click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.insertText(compose('version-one'));
  await next();
  await step.getByLabel('Name', { exact: true }).first().fill(name);
  await next();
  await step.locator('[data-slot=step-form-head]').filter({ hasText: 'Environment' }).waitFor();
  await next();
  await step.getByRole('switch', { name: /Deploy now/ }).click();
  await next();
  await page.waitForURL(/\/apps\/(?!new)[^/]+/);
  const initial = await core.read('GetApp', { app: name });
  const app = initial.id;
  const url = core.url + '/apps/' + app;
  const run = async (label, op = 'DeployApp') => {
    const [response] = await Promise.all([page.waitForResponse('**/api/v1/' + op, { timeout: 15000 }), button(label).click()]);
    assert.ok(response.ok());
    return core.waitUpdate((await response.json()).id);
  };
  const deployed = async (message) => {
    const current = await core.read('GetApp', { app });
    assert.ok(current.info.deployed_files[0].contents.includes(message));
    const [service] = await core.read('ListAppServices', { app });
    assert.equal(service.container?.state, 'running');
    await page.goto(url + '?tab=logs');
    await slot.getByText(message, { exact: true }).first().waitFor();
    await shot(message);
  };
  try {
    assert.equal(initial.config.rollback_on_failure, true);
    const first = await run('Deploy');
    assert.ok(first.success, core.logsOf(first));
    await deployed('version-one');
    console.log('ok fresh sign-in, Compose draft, first deploy and live logs');
    // Inject a failed revision through Core, then exercise the operator's recovery path in the UI.
    await core.write('UpdateApp', {
      app,
      config: {
        verify_s: 8,
        compose: 'services:\n  web:\n    image: busybox:1.37\n    restart: always\n    command: ["sh", "-c", "exit 1"]\n',
      },
    });
    await page.goto(url);
    const failed = await run('Redeploy');
    assert.equal(failed.success, false);
    assert.equal(JSON.parse(failed.other_data).rolled_back.ok, true, core.logsOf(failed));
    await deployed('version-one');
    console.log('ok failed verification, automatic recovery and working original service');
    await core.write('UpdateApp', { app, config: { compose: compose('version-two') } });
    await page.goto(url);
    const fixed = await run('Redeploy');
    assert.ok(fixed.success, core.logsOf(fixed));
    await deployed('version-two');
    await page.goto(url + '?tab=deploys');
    await button('Roll back').waitFor();
    await shot('history');
    const back = await run('Roll back', 'RollbackApp');
    assert.ok(back.success, core.logsOf(back));
    await deployed('version-one');
    assert.deepEqual(errors, []);
    console.log('ok corrected deployment, history rollback and restored logs');
  } catch (e) {
    console.error((await slot.innerText()).slice(0, 800));
    throw e;
  } finally {
    await core.run('DestroyApp', { app });
    await core.write('DeleteApp', { app });
  }
});
