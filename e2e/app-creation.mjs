// Run after the web build, with Vigil's disposable test Docker (e2e/README.md).
// Both creation forms save real apps and secrets in their own temporary Core. Nothing is deployed.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { checkInBrowsers } from './browser-core.mjs';
import { secretValue, storedSecrets } from '../packages/core/test/helpers.ts';

await checkInBrowsers({ approveSignUps: true }, async ({ browser, core: v, shots }) => {
  assert.equal((await v.read('ListServers'))[0]?.state, 'Ok', 'The test Docker server needs to be connected');
  await v.write('CreateSecret', { name: 'SHARED', value: 'sample' });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  const [name, value] = v.cookie.split('=');
  await context.addCookies([{ name, value, url: v.url }]);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.setDefaultTimeout(7500);
  const step = page.locator('[data-slot=step-form-step][aria-current=step]');
  const wait = (title) => step.locator('[data-slot=step-form-head]').filter({ hasText: title }).waitFor();
  const next = () => step.locator('[data-slot=step-form-continue]').click();
  const radio = (name) => step.getByRole('radio', { name });
  const cancel = async () => {
    await page.locator('[role=alertdialog] [data-slot=alert-dialog-cancel]').click();
    await page.locator('[role=alertdialog]').waitFor({ state: 'hidden' });
  };
  const editor = step.locator('.cm-content').first();
  const add = () => step.getByRole('button', { name: 'Add variable' }).click();
  const keys = step.locator('[data-kv-field=key]');
  const values = step.locator('[data-kv-field=value]');
  const proceed = async (label) => {
    await next();
    await wait(label);
  };
  await page.goto(v.url + '/apps/new?from=ui');
  await editor.click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.insertText('services:\n  checkout-api:\n    image: traefik/whoami:v1.11\n');
  await page.locator('[data-slot=flow-summary] [data-key=source] button').click();
  await wait('Source');
  await radio(/Write a compose file/).press('ArrowRight');
  await step.getByRole('radio', { name: /From an image/, checked: true }).waitFor();
  assert.equal(new URL(page.url()).search, '?from=ui');
  await next();
  if (shots) {
    await page.getByRole('alertdialog').waitFor();
    await page.screenshot({ path: join(shots, 'source-switch.png'), animations: 'disabled' });
  }
  await cancel();
  await radio(/Write a compose file/).click();
  await proceed('Compose file');
  assert.match(await editor.innerText(), /checkout-api/);
  console.log('ok  Arrow keys only select and cancelling the switch preserves the Compose draft');

  for (const image of [false, true]) {
    const app = image ? 'image-check' : 'compose-check';
    if (image) {
      await page.goto(v.url + '/apps/new');
      await radio(/From an image/).click();
      await next();
      await page.waitForURL(/from=image/);
      const imageField = step.getByPlaceholder(/nginx/).first();
      await imageField.fill('nginx');
      await page.goBack();
      await cancel();
      await page.waitForURL(/from=image/);
      assert.equal(await imageField.inputValue(), 'nginx');
      await step.getByLabel('Name', { exact: true }).first().fill(app);
      await proceed('Where it runs');
      await proceed('Container');
    } else {
      await proceed('Server and name');
      await step.getByLabel('Name', { exact: true }).first().fill(app);
      await proceed('Environment');
    }
    await add();
    await values.last().fill('dummy-value');
    const invalid = async () => {
      await next();
      await step.locator('input[aria-invalid=true]:focus').waitFor();
      assert.equal(await page.locator('input[aria-invalid=true]:focus').getAttribute('data-kv-field'), 'key');
    };
    await invalid();
    if (shots) await page.screenshot({ path: join(shots, app + '-missing-key.png'), animations: 'disabled' });
    if (!image) {
      const source = page.locator('[data-slot=flow-summary] [data-key=source] button');
      await source.click();
      await radio(/A template/).click();
      await next();
      await source.click();
      await radio(/Write a compose file/).click();
      await proceed('Compose file');
      assert.match(await editor.innerText(), /checkout-api/);
      await proceed('Server and name');
      await proceed('Environment');
      assert.equal(await values.first().inputValue(), 'dummy-value');
      await invalid();
    }
    await keys.last().fill('bad-key');
    await invalid();
    await keys.last().fill('TOKEN');
    const save = step.getByRole('checkbox', { name: 'Store in Secrets · TOKEN' });
    await save.click();
    assert.equal(await values.first().getAttribute('type'), 'password');
    await step.getByRole('button', { name: 'Show the value of TOKEN' }).click();
    assert.equal(await values.first().getAttribute('type'), 'text');
    assert.equal(await save.getAttribute('aria-checked'), 'true');
    await add();
    await keys.last().evaluate((field) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData('text/plain', 'REGION=eu\nTOKEN=second\nmissing-key-value');
      field.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
    });
    await invalid();
    assert.equal(await keys.count(), 4);
    assert.equal(await save.last().getAttribute('aria-checked'), String(image), 'pasted sensitive keys keep the image preset');
    assert.equal(await values.last().inputValue(), 'missing-key-value');
    assert.equal(await values.last().getAttribute('type'), 'password');
    await step
      .locator('[data-kv-row]')
      .last()
      .getByRole('button', { name: /Remove/ })
      .click();
    await keys.last().fill('EXISTING');
    await values.last().fill('${{ secrets.SHARED }}');
    await step.getByRole('button', { name: 'Hide the value of REGION' }).click();
    if (!image) {
      await add();
      await keys.last().fill('SECOND');
      await values.last().fill('********');
      await step.getByRole('checkbox', { name: 'Store in Secrets · SECOND' }).click();
    }
    await add(); // A fully empty row is harmless.
    if (shots) await page.screenshot({ path: join(shots, app + '-env.png') });
    if (!image) await proceed('Review');
    const review = await (image ? page.locator('[data-slot=flow-summary]') : step).innerText();
    assert.match(review, /Literal in app settings/);
    assert.match(review, /Reference to Secrets/);
    assert.match(review, /Base · \/\w+_TOKEN/);
    assert.doesNotMatch(review, /dummy-value/);
    if (shots) await page.screenshot({ path: join(shots, app + '-review.png') });
    await step.getByRole('switch', { name: /Deploy now/ }).click();
    // A genuine refusal after the first secret has been made should keep its reference and allow a safe retry.
    if (!image) {
      await next();
      await step
        .getByText(/Type the value itself/)
        .first()
        .waitFor();
      assert.equal((await storedSecrets(v)).length, 2);
      assert.equal((await v.read('ListApps')).length, 0);
      await page.locator('[data-slot=flow-summary] [data-key=env] button').click();
      await wait('Environment');
      assert.equal(await values.first().inputValue(), '${{ secrets.COMPOSE_CHECK_TOKEN }}');
      await values.nth(3).fill('corrected');
      await proceed('Review');
    }
    await next();
    await page.waitForURL(/\/apps\/(?!new)[^/]+/);
    const saved = await v.read('GetApp', { app });
    const target = app.replace('-', '_').toUpperCase() + '_TOKEN';
    assert.equal(
      saved.config.environment,
      'TOKEN=${{ secrets.' +
        target +
        ' }}\nREGION=eu\nEXISTING=${{ secrets.SHARED }}' +
        (image ? '' : '\nSECOND=${{ secrets.COMPOSE_CHECK_SECOND }}'),
    );
    assert.equal(await secretValue(v, target), 'dummy-value');
    console.log('ok ', app, 'validation, explicit storage, reveal, reference, literal and blank rows');
  }
  assert.equal((await storedSecrets(v)).length, 4);
  const member = await v.as('developer', 'developer-pass-example');
  const user = (await v.read('ListUsers')).find((u) => u.username === 'developer');
  await v.write('UpdateUserCreateRights', { user: user.id, enabled: true, create_apps: true });
  await v.write('GrantOnResource', {
    user_target: { type: 'User', id: user.id },
    resource_target: { type: 'Server', id: (await v.read('ListServers'))[0].id },
    permission: { level: 'View', specific: ['Attach'] },
  });
  await context.clearCookies();
  await context.addCookies([{ name, value: member.cookie.split('=')[1], url: v.url }]);
  await page.goto(v.url + '/apps/new?from=ui');
  await wait('Compose file');
  // Keep the storage permission check independent of the sample's published port 8000.
  await editor.click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.insertText('services:\n  member-app:\n    image: traefik/whoami:v1.11\n');
  await proceed('Server and name');
  await proceed('Environment');
  await step.getByText(/Only admins can create secrets here/).waitFor();
  await add();
  await keys.last().fill('TOKEN');
  await values.last().fill('example');
  await step.getByRole('button', { name: 'Hide the value of TOKEN' }).click();
  assert.equal(await step.getByRole('checkbox', { name: /Store in Secrets/ }).count(), 0);
  await proceed('Review');
  assert.match(await step.innerText(), /Literal in app settings/);
  assert.doesNotMatch(await step.innerText(), /example/);
  console.log('ok  a member sees the storage restriction and masking leaves the storage choice unchanged');
  assert.deepEqual(errors, []);
});
