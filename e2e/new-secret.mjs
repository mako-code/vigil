// Run after npm run build. A fresh loopback Core per browser, with no agent.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { checkInBrowsers } from './browser-core.mjs';

const slot = (p) => p.locator('[data-page-slot]');
const dialog = (p) => p.locator('[data-new-secret-dialog]');

/** Escape with something typed asks first: Keep editing keeps it all, Leave without saving drops it. */
async function escapeTyped(page, form) {
  const question = page.getByRole('alertdialog');
  for (const leave of [false, true]) {
    await page.keyboard.press('Escape');
    await question.waitFor();
    await question
      .getByRole('button', { name: leave ? /^(Leave without saving|Ohne Speichern verlassen)$/ : /^(Keep editing|Weiter bearbeiten)$/ })
      .click();
    await question.waitFor({ state: 'hidden' });
    if (!leave) assert.ok(await form.isVisible(), 'the dialog stays open with what was typed');
  }
  await form.waitFor({ state: 'hidden' });
}

/** Each field gets its own line on a phone, even after Generate replaces the field with a longer message. */
async function newSecretOnPhone(page, lang, shots) {
  await slot(page).locator('[data-new-secret]').first().click();
  const form = dialog(page);
  const base = form.locator('[data-env-value="base"]');
  await form.getByPlaceholder('DB_PASSWORD', { exact: true }).fill('LONG_NAME_'.repeat(10));
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    const inputs = form.locator('[data-env-value] input');
    assert.equal(await inputs.count(), 4);
    for (const input of await inputs.all()) {
      await input.fill('');
      await input.pressSequentially('sample');
      await input.press('ArrowLeft');
      assert.ok(
        await input.evaluate(
          (el) => document.activeElement === el && el.type === 'password' && el.selectionStart === 5 && el.selectionEnd === 5,
        ),
      );
    }
    if (shots) await page.screenshot({ path: join(shots, `secret-${lang}-${width}.png`), animations: 'disabled' });
    for (const generating of [false, true]) {
      if (generating) await base.getByRole('button', { name: lang === 'de' ? 'Erzeugen' : 'Generate' }).click();
      const measure = () =>
        form.evaluate((popup) => {
          const box = popup.getBoundingClientRect();
          return (
            box.left >= 0 &&
            box.right <= innerWidth &&
            popup.scrollWidth <= popup.clientWidth + 1 &&
            [...popup.querySelectorAll('[data-env-value]')].every((row) => {
              const input = row.querySelector('input');
              const button = row.querySelector(':scope > button').getBoundingClientRect();
              return (
                row.scrollWidth <= row.clientWidth + 1 &&
                (!input ||
                  (input.getBoundingClientRect().width > row.clientWidth * 0.75 && input.getBoundingClientRect().top >= button.bottom))
              );
            })
          );
        });
      // the dialog takes a moment to follow the window's new width
      let fits = await measure();
      for (let i = 0; !fits && i < 20; i++) {
        await page.waitForTimeout(100);
        fits = await measure();
      }
      assert.ok(fits, `New secret ${lang} ${width}: ${generating ? 'generated' : 'typed'} values and actions fit`);
      if (generating) await base.getByRole('button', { name: lang === 'de' ? 'Eingeben' : 'Type' }).click();
    }
  }
  await escapeTyped(page, form);
  await page.setViewportSize({ width: 390, height: 900 });
}

await checkInBrowsers({ approveSignUps: true, env: { VIGIL_LOCAL_AGENT: 'false' } }, async ({ browser, core, shots }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await ctx.addCookies([{ name: core.cookie.split('=')[0], value: core.cookie.slice(core.cookie.indexOf('=') + 1), url: core.url }]);
  await core.write('CreateSecretEnvironment', { name: 'Stage', slug: 'stage' });
  await core.write('CreateSecretEnvironment', { name: 'Production', slug: 'production', protected: true });
  await core.write('CreateSecretEnvironment', { name: 'Development', slug: 'development' });
  const page = await ctx.newPage();
  page.setDefaultTimeout(7500);
  for (const lang of ['de', 'en']) {
    await core.write('SetUserLanguage', { language: lang });
    await page.goto(core.url + '/secrets');
    await newSecretOnPhone(page, lang, shots);
    console.log('ok', lang, 'typed and generated values at 320px and 390px');
    // Import: an empty one closes at once, a pasted file is asked about
    const pasted = page.locator('[data-import-dialog]');
    await slot(page).locator('[data-import]').first().click();
    await pasted.waitFor();
    await page.keyboard.press('Escape');
    await pasted.waitFor({ state: 'hidden' });
    await slot(page).locator('[data-import]').first().click();
    await pasted.getByRole('textbox', { name: /\.env/ }).fill('A=1\nB=2\n');
    await escapeTyped(page, pasted);
    console.log('ok', lang, 'Escape asks before a pasted file is gone');
  }
  const writes = [];
  page.on('request', (req) => {
    const op = new URL(req.url()).pathname.split('/').at(-1);
    if (op === 'CreateSecret' || op === 'SetSecrets') writes.push([op, req.postDataJSON().env]);
  });
  const form = dialog(page);
  const row = (slug) => form.locator(`[data-env-value="${slug}"]`);
  const field = (slug) => row(slug).locator('input');
  const start = async (name) => {
    await slot(page).locator('[data-new-secret]').first().click();
    await form.getByLabel('Name', { exact: true }).fill(name);
    await field('base').fill('sample-base');
    // Core rejects the literal mask. The other environments still succeed or wait for approval.
    await field('stage').fill('********');
    await field('production').fill('sample-protected');
    await row('development').getByRole('button', { name: 'Generate' }).click();
    await form.getByRole('button', { name: 'Create secret' }).click();
    await form.getByRole('alert').waitFor();
    assert.match(await row('base').innerText(), /Saved/);
    assert.match(await row('stage').innerText(), /Not saved.*Type the value itself/);
    assert.match(await row('production').innerText(), /Waiting for approval/);
    assert.match(await row('development').innerText(), /Saved/);
    assert.equal(await form.locator('[data-env-value] input').count(), 1);
    assert.equal(await field('stage').getAttribute('type'), 'password');
    assert.equal(await field('stage').inputValue(), '********');
    assert.equal(await form.evaluate((el) => el.outerHTML.includes('sample-base') || el.outerHTML.includes('sample-protected')), false);
  };
  await start('PARTIAL_RETRY');
  if (shots) await page.screenshot({ path: join(shots, 'secret-retry.png'), animations: 'disabled' });
  assert.deepEqual(writes, [
    ['CreateSecret', 'base'],
    ['SetSecrets', 'stage'],
    ['SetSecrets', 'production'],
    ['SetSecrets', 'development'],
  ]);
  writes.length = 0;
  await field('stage').fill('corrected');
  await form.getByRole('button', { name: 'Retry failed values' }).click();
  await page.waitForURL(/\/secrets\/s\//);
  await slot(page).locator('[data-values]').waitFor();
  assert.deepEqual(writes, [['SetSecrets', 'stage']]);
  const id = new URL(page.url()).pathname.split('/').at(-1);
  for (const env of ['base', 'stage', 'development']) assert.equal((await core.read('ListSecretVersions', { id, env })).length, 1);
  assert.equal((await core.read('ListSecretChanges', { env: 'production', status: 'pending' })).length, 1);
  console.log('ok mixed results, retry only failed values, one version per save and one approval request');
  const [first] = await core.read('ListApprovalRequests', { status: 'pending' });
  await page.goto(core.url + '/secrets');
  await start('PARTIAL_CLOSE');
  await field('stage').fill('discard-this');
  await escapeTyped(page, form);
  await slot(page).getByText('PARTIAL_CLOSE', { exact: true }).first().waitFor();
  await slot(page).locator('[data-new-secret]').first().click();
  assert.equal(await field('stage').inputValue(), '');
  assert.equal(await field('base').inputValue(), '');
  assert.equal(await form.getByLabel('Name', { exact: true }).inputValue(), '');
  assert.equal(await form.getByRole('alert').count(), 0);
  console.log('ok close preserves saved rows and clears the draft');
  await ctx.close();

  // The pending request from the first save remains reviewable from either entry point.
  const reviewer = await core.as('reviewer', 'reviewer-test-password');
  const user = (await core.read('ListUsers')).find((u) => u.username === 'reviewer');
  await core.write('UpdateUserAdmin', { user: user.id, admin: true });
  const requests = await reviewer.read('ListApprovalRequests', { status: 'pending' });
  const request = requests.find((r) => r.id === first.id);
  assert.ok(request?.may_decide);
  const reviewCtx = await browser.newContext({ reducedMotion: 'reduce', serviceWorkers: 'block' });
  const [name, value] = reviewer.cookie.split('=');
  await reviewCtx.addCookies([{ name, value, url: core.url }]);
  const check = await reviewCtx.newPage();
  check.setDefaultTimeout(7500);
  let votes = 0;
  check.on('request', (req) => {
    if (req.url().endsWith('/ApproveRequest')) votes++;
  });
  for (const [path, action, label] of [
    ['/approvals/' + first.id, '[data-approve]', 'request'],
    ['/secrets/e/production', `[data-waiting] li:has(a[href="/approvals/${first.id}"]) [data-apply]`, 'inline'],
  ]) {
    await check.goto(core.url + path);
    await slot(check).locator(action).first().click();
    const confirm = check.getByRole('dialog', { name: 'Approve this request?' });
    await confirm.getByRole('button', { name: 'Approve and apply', exact: true }).waitFor();
    assert.match(await confirm.innerText(), /0 of 1 approval/);
    assert.match(await confirm.innerText(), /PARTIAL_RETRY/);
    assert.doesNotMatch(await confirm.innerText(), /sample-protected/);
    if (shots) await check.screenshot({ path: join(shots, 'approval-' + label + '.png'), animations: 'disabled' });
    await confirm.getByRole('button', { name: 'Cancel', exact: true }).click();
    await confirm.waitFor({ state: 'hidden' });
    assert.equal(votes, 0);
    assert.equal((await reviewer.read('GetApprovalRequest', { id: first.id })).status, 'pending');
  }
  console.log('ok final vote review and cancellation from Approvals and the environment');
  await reviewCtx.close();
});
