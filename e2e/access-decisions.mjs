// Run with the web app and docs built, against the disposable test Docker (e2e/README.md).
// All grants and approval requests belong to a fresh Core. No app is deployed.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { checkInBrowsers } from './browser-core.mjs';

await checkInBrowsers({ approveSignUps: true }, async ({ browser, core, shots }) => {
  const errors = [];
  const screen = async (session, language = 'en', phone = false) => {
    const context = await browser.newContext({
      viewport: phone ? { width: 375, height: 812 } : { width: 1440, height: 900 },
      serviceWorkers: 'block',
      reducedMotion: 'reduce',
      locale: language === 'de' ? 'de-DE' : 'en-US',
    });
    if (session) {
      const [name, value] = session.cookie.split('=');
      await context.addCookies([{ name, value, url: core.url }]);
    }
    const page = await context.newPage();
    page.on('pageerror', (e) => errors.push({ page: page.url(), message: e.message }));
    page.setDefaultTimeout(7500);
    return page;
  };
  const button = (parent, name) => parent.getByRole('button', { name, exact: true });
  const fit = async (page, name) => {
    // Measure after positioning and transitions finish, including runs without screenshots.
    const fits = await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      await Promise.allSettled(
        document
          .getAnimations()
          .filter((a) => a.effect?.getTiming().iterations !== Infinity)
          .map((a) => a.finished),
      );
      return document.documentElement.scrollWidth <= innerWidth + 1;
    });
    assert.ok(fits, name);
    if (shots) {
      await page.screenshot({ path: join(shots, name + '.png'), animations: 'disabled' });
    }
  };

  for (const de of [false, true]) {
    const page = await screen(null, de ? 'de' : 'en', de);
    const auth = [];
    await page.goto(core.url);
    const help = button(page, de ? 'Anmeldung nicht möglich?' : 'Can’t sign in?');
    await help.waitFor();
    page.on('request', (req) => {
      if (new URL(req.url()).pathname.startsWith('/auth/')) auth.push(req.url());
    });
    await page.locator('input[autocomplete^=username]').fill('account-not-known');
    await help.press('Enter');
    const link = page.locator('a[href="/docs/security/users#locked-out"]');
    await link.waitFor();
    const message = page.locator('[data-slot=collapsible-content]');
    const words = await message.innerText();
    assert.match(words, de ? /Einstellungen › Benutzer/ : /Settings › Users/);
    assert.doesNotMatch(words, /account-not-known|email|E-Mail|directory|Verzeichnis/i);
    assert.equal(
      /passkey/i.test(words),
      await page
        .getByRole('button', { name: /passkey/i })
        .first()
        .isVisible(),
    );
    await fit(page, de ? '24-login-phone-de' : '24-login');
    await help.click();
    await page.locator('input[autocomplete^=username]').fill('admin');
    await help.click();
    await link.waitFor();
    assert.equal(await message.innerText(), words);
    assert.deepEqual(auth, [], 'Showing recovery never looks up an account');
    if (!de) {
      const [guide] = await Promise.all([page.waitForEvent('popup'), link.click()]);
      await guide.locator('h3#locked-out').waitFor();
      await guide.close();
      // A provider-only installation has no local password or passkey to offer.
      const provider = await screen(null);
      const info = await (await fetch(core.url + '/auth/info')).json();
      await provider.route('**/auth/info', (route) =>
        route.fulfill({ json: { ...info, local: false, providers: [{ id: 'workspace', name: 'Workspace', icon: 'oidc' }] } }),
      );
      await provider.goto(core.url + '/?stay');
      await provider.locator('[data-provider=workspace]').waitFor();
      await button(provider, 'Can’t sign in?').click();
      const details = provider.locator('[data-slot=collapsible-content]');
      await details.getByText(/Password sign-in is off/).waitFor();
      assert.match(await details.innerText(), /sign-in provider/);
      assert.doesNotMatch(await details.innerText(), /passkey|reset/i);
      await provider.context().close();
      const directory = await screen(null);
      await directory.route('**/auth/info', (route) => route.fulfill({ json: { ...info, ldap: true } }));
      await directory.goto(core.url);
      await button(directory, 'Can’t sign in?').click();
      await directory.getByText(/directory password, contact your organization/).waitFor();
      await directory.context().close();
    }
    await page.context().close();
  }
  console.log('ok  Signed-out help matches enabled methods, gives the host guide and never queries an account');

  const member = await core.write('CreateLocalUser', { username: 'audit-editor', password: 'Example-local-member9' });
  const group = await core.write('CreateUserGroup', { name: 'audit-group' });
  const me = () => core.read('FindUser', { user: member.id });
  const admin = await screen(core);
  const changes = [];
  admin.on('request', (req) => {
    if (/\/(GrantOnType|UpdateUserAdmin)$/.test(req.url())) changes.push(req.postDataJSON());
  });
  await admin.goto(core.url + '/settings/users/' + member.id);
  const matrix = admin.locator('[data-permission-matrix]');
  const check = (name) => matrix.getByRole('checkbox', { name, exact: true });
  const all = check('Every type in Apps: View');
  const app = check('Apps: View');
  await matrix.locator('[data-group=apps]').getByText('All 3 types').waitFor();
  await all.click();
  const bar = admin.locator('[data-slot=save-bar]').filter({ hasText: 'changes not saved' });
  await bar.getByText('3 changes not saved').waitFor();
  await fit(admin, '16-group-grant');
  await button(bar, 'Review grants').click();
  const review = admin.getByRole('dialog', { name: 'Review grants' });
  const items = review.getByRole('listitem');
  await items.first().waitFor();
  assert.equal(await items.count(), 3);
  for (const type of ['Apps', 'Sandboxes', 'Builds']) await items.filter({ hasText: type }).getByText('From None to View').waitFor();
  await fit(admin, '16-review');
  await button(review, 'Back to access').click();
  await button(bar, 'Discard').click();
  assert.equal(await app.isChecked(), false);
  assert.deepEqual(changes, []);
  await check('Apps: Manage').click();
  await all.click();
  assert.equal(await check('Apps: Manage').isChecked(), true, 'Filling View keeps stronger rights');
  await check('Apps: Logs').click();
  await button(bar, 'Review grants').click();
  await items.filter({ hasText: 'Apps' }).getByText('From None to Manage and Logs').waitFor();
  await admin.keyboard.press('Escape');
  await button(bar, 'Discard').click();
  assert.deepEqual(changes, []);
  await app.click();
  await button(admin, 'Review grants').click();
  await items.first().waitFor();
  assert.equal(await items.count(), 1);
  await admin.keyboard.press('Escape');
  await button(admin, 'Save').click();
  await admin.locator('[data-slot=save-bar][data-clean]').first().waitFor();
  assert.equal(changes.length, 1);
  assert.equal(changes[0].resource_type, 'App');
  assert.equal((await me()).all.App.level, 'View');
  console.log('ok  Group changes preview specific grants, keep stronger access and discard cleanly. One type saves one write');

  const ask = admin.getByRole('alertdialog', { name: 'Give admin rights to audit-editor?' });
  const request = async () => {
    await button(admin, 'More').click();
    await admin.getByRole('menuitem', { name: 'Give admin rights' }).click();
    await ask.getByText(/manage all resources/).waitFor();
  };
  await request();
  await fit(admin, '17-admin-review');
  await button(ask, 'Cancel').click();
  assert.equal(changes.length, 1);
  assert.ok(!(await me()).admin);
  await request();
  await button(ask, 'Give admin rights').click();
  await admin.getByText('audit-editor is an admin', { exact: true }).first().waitFor();
  assert.equal(changes.length, 2);
  assert.equal(changes[1].user, member.id);
  assert.equal((await me()).admin, true);
  console.log('ok  Admin grant identifies the account, dismissal sends no write, confirmation sends one and shows the result');

  await core.write('SetUserLanguage', { language: 'de' });
  const mobile = await screen(core, 'de', true);
  await mobile.goto(core.url + '/settings/groups/' + group.id + '?tab=access');
  await mobile.locator('[data-group=apps]').getByText('Alle 3 Typen').waitFor();
  await mobile.getByRole('checkbox', { name: 'Jeder Typ in Apps: Ansehen' }).click();
  await button(mobile, 'Rechte prüfen').click();
  const summary = mobile.getByRole('dialog', { name: 'Rechte prüfen' });
  await summary.getByText('Von „Keine“ auf „Ansehen“').first().waitFor();
  assert.equal(await summary.getByRole('listitem').count(), 3);
  await fit(mobile, '16-review-phone-de');
  await mobile.keyboard.press('Escape');
  await button(mobile, 'Verwerfen').click();
  assert.ok(!(await core.read('GetUserGroup', { user_group: group.id })).all?.App);
  const longName = 'auditreview'.repeat(5);
  const target = await core.write('CreateLocalUser', { username: longName, password: 'Example-local-member9' });
  await mobile.goto(core.url + '/settings/users/' + target.id);
  await button(mobile.locator('[data-page-slot]'), 'Mehr').first().click();
  await mobile.getByRole('menuitem', { name: 'Admin-Rechte geben' }).click();
  const confirm = mobile.getByRole('alertdialog', { name: longName + ' Admin-Rechte geben?' });
  await confirm.waitFor();
  await fit(mobile, '17-admin-phone-de');
  assert.ok(await confirm.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), 'Even a long username must fit the confirmation');
  await mobile.keyboard.press('Escape');
  await confirm.waitFor({ state: 'hidden' });
  assert.ok(!(await core.read('FindUser', { user: target.id })).admin);
  await mobile.context().close();
  await core.write('SetUserLanguage', { language: 'en' });
  console.log('ok  German group access on a phone reviews and discards all three changes');

  const actor = await core.as('reader', 'reader-password-1');
  const user = await actor.read('GetUser');
  const server = (await core.read('ListServers'))[0];
  assert.equal(server?.state, 'Ok', 'The disposable test Docker server needs to be connected');
  const appConfig = { server_id: server.id, compose: 'services:\n  whoami:\n    image: nginx:alpine\n' };
  const checkout = await core.write('CreateApp', { name: 'audit-checkout', config: appConfig });
  const guarded = await core.write('CreateApp', { name: 'audit-protected', config: appConfig });
  const build = await core.write('CreateBuild', {
    name: 'audit-image',
    config: { server_id: server.id, repo: 'test/image', git_provider: '127.0.0.1:9', git_https: false },
  });
  const workflow = await core.write('CreateWorkflow', {
    name: 'audit-flow',
    config: { steps: [{ kind: 'call', name: 'Pause', call: 'Sleep', params: { duration_ms: 25 } }] },
  });
  const grant = (type, id, permission) =>
    core.write('GrantOnResource', { user_target: { type: 'User', id: user.id }, resource_target: { type, id }, permission });
  await grant('App', checkout.id, 'View');
  await grant('Build', build.id, 'View');
  await grant('Workflow', workflow.id, 'View');
  await grant('App', guarded.id, 'Operate');
  await core.write('SetApprovalPolicy', { target: { type: 'App', id: guarded.id }, required: 1, covers: ['deploy'] });
  const viewer = await screen(actor);
  const barOf = (page) => page.locator('[data-slot=command-bar]');
  const field = (page) => barOf(page).locator('[data-slot=command-bar-input]');
  const footer = (page, text) => barOf(page).locator('[data-slot=command-bar-foot]').filter({ hasText: text }).waitFor();
  const find = async (page, term) => {
    await page.keyboard.press('Meta+k');
    await field(page).fill(term);
  };
  const close = async (page) => {
    await page.keyboard.press('Escape');
    await barOf(page).waitFor({ state: 'hidden' });
  };
  await viewer.goto(core.url + '/apps');
  await viewer.getByText('audit-checkout', { exact: true }).first().waitFor();
  await find(viewer, 'audit-');
  const results = barOf(viewer);
  for (const resource of [checkout, build, workflow]) {
    await results.locator('[data-value="res:' + resource.id + '"]').waitFor();
    assert.equal(await results.locator('[data-value$=":' + resource.id + '"]:not([data-value^="res:"])').count(), 0);
  }
  await field(viewer).fill('Users and groups');
  assert.equal(await results.locator('[data-value="go:/settings/users"]').count(), 0, 'Admin-only Users is not a member destination');
  await field(viewer).fill('Onboarding keys');
  assert.equal(await results.locator('[data-value="go:/settings/onboarding"]').count(), 0, 'Only admins can open Onboarding keys');
  await field(viewer).fill(checkout.name);
  await footer(viewer, 'to open');
  await fit(viewer, '18-view-only');
  await viewer.keyboard.press('Enter');
  await viewer.waitForURL('**/apps/' + checkout.id);
  await viewer.getByRole('tab', { name: 'Overview' }).waitFor();
  await find(viewer, checkout.name);
  await results.locator('[data-value="res:' + checkout.id + '"]').waitFor();
  assert.doesNotMatch(await results.innerText(), /Deploy audit-checkout|Restart audit-checkout/);
  await close(viewer);
  console.log('ok  View can open an app, build or workflow without seeing an execution command');

  await admin.goto(core.url + '/apps');
  await admin.getByText('audit-checkout', { exact: true }).first().waitFor();
  await find(admin, 'Users and groups');
  await barOf(admin).locator('[data-value="go:/settings/users"]').waitFor();
  await field(admin).fill(checkout.name);
  await barOf(admin).getByText('Deploy audit-checkout', { exact: true }).waitFor();
  await barOf(admin).locator('[data-selected=true]').getByText(checkout.name, { exact: true }).waitFor();
  await footer(admin, 'to open');
  await admin.keyboard.press('ArrowDown');
  await footer(admin, 'to run');
  await barOf(admin).locator('[data-selected=true]').getByText('Deploy audit-checkout').waitFor();
  assert.doesNotMatch(await barOf(admin).innerText(), /Restart audit-checkout/);
  await fit(admin, '18-run');
  await close(admin);
  // A policy can be added elsewhere while the bar is open on the app's own page.
  await admin.goto(core.url + '/apps/' + checkout.id);
  await admin.getByText('Live', { exact: true }).first().waitFor();
  await admin.locator('[data-slot=split-button]').first().waitFor();
  await find(admin, '>' + checkout.name);
  await footer(admin, 'to run');
  await core.write('SetApprovalPolicy', { target: { type: 'App', id: checkout.id }, required: 1, covers: ['deploy'] });
  await footer(admin, 'to request approval');
  await barOf(admin).getByText('Request deploy for audit-checkout', { exact: true }).waitFor();
  assert.equal(await barOf(admin).getByText('Deploy audit-checkout', { exact: true }).count(), 0);
  await close(admin);
  await find(viewer, '>' + guarded.name);
  await footer(viewer, 'to request approval');
  await results.locator('[data-selected=true]').getByText('Request deploy for audit-protected').waitFor();
  await fit(viewer, '18-request');
  await close(viewer);
  await viewer.goto(core.url + '/apps/' + guarded.id);
  await viewer.locator('[data-slot=split-button]').filter({ hasText: 'Request deploy' }).waitFor();
  await find(viewer, '>' + guarded.name);
  await footer(viewer, 'to request approval');
  assert.equal(await results.getByText('Request deploy for audit-protected').count(), 1);
  const [response] = await Promise.all([viewer.waitForResponse('**/DeployApp'), viewer.keyboard.press('Enter')]);
  assert.equal(response.status(), 202);
  const pending = await core.read('ListApprovalRequests', { status: 'pending' });
  assert.equal(pending.length, 1);
  assert.equal(pending[0].target.id, guarded.id);
  console.log('ok  Enter distinguishes opening, running and requesting approval, including the current app and the > filter');

  await grant('Workflow', workflow.id, 'Operate');
  await viewer.goto(core.url + '/workflows');
  await viewer.getByText(workflow.name, { exact: true }).first().waitFor();
  await find(viewer, '>' + workflow.name);
  await footer(viewer, 'to run');
  const [started] = await Promise.all([viewer.waitForResponse('**/RunWorkflow'), viewer.keyboard.press('Enter')]);
  const run = await started.json();
  assert.ok(run.id);
  assert.ok((await core.waitUpdate(run.id)).success);
  console.log('ok  Operate starts the selected test workflow through Enter');

  await actor.write('SetUserLanguage', { language: 'de' });
  await viewer.context().close();
  const phone = await screen(actor, 'de', true);
  await phone.goto(core.url + '/apps');
  await phone.getByText(guarded.name, { exact: true }).first().waitFor();
  await find(phone, '>' + guarded.name);
  await footer(phone, 'zum Anfragen der Freigabe');
  await fit(phone, '18-request-phone-de');
  await close(phone);
  // If a policy read fails, never present an unchecked protected deploy as an immediate action.
  await phone.route('**/ListApprovalPolicies', (route) => route.fulfill({ status: 503, json: { error: 'No policies available' } }));
  await phone.goto(core.url + '/apps/' + guarded.id);
  await phone.locator('[data-slot=split-button]').first().waitFor();
  await find(phone, guarded.name);
  await barOf(phone)
    .locator('[data-value="res:' + guarded.id + '"]')
    .waitFor();
  assert.equal(await barOf(phone).locator('[data-value^="deploy:"], [data-value="page:deploy"]').count(), 0);
  await close(phone);
  console.log('ok  A failed policy read hides deploy commands without hiding navigation');
  assert.deepEqual(errors, []);
});
