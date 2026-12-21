import assert from 'node:assert/strict';

export async function checkSignInSuggestion(ctx, core, engine) {
  const page = await ctx.newPage();
  page.setDefaultTimeout(7500);
  try {
    let account;
    await page.route('**/auth/me', async (route) => {
      const response = await route.fetch();
      const { user } = await response.json();
      await route.fulfill({ response, json: { user: { ...user, language: 'en', ...account } } });
    });
    for (account of [
      { totp_enabled: false, passkeys: [] },
      { totp_enabled: true, passkeys: [] },
      { totp_enabled: false, passkeys: [{ id: 'key', name: 'Device', created_at: 1 }] },
    ]) {
      await page.goto(core.url + '/settings/users');
      await page
        .getByRole('button', { name: /New service user/ })
        .first()
        .waitFor();
      const suggestion = page.locator('a[href="/profile?section=two-step"]');
      assert.equal(await suggestion.count(), account.totp_enabled || account.passkeys.length ? 0 : 1);
    }
    console.log('ok', engine, 'the two-step setup suggestion disappears for an authenticator or a passkey');
  } finally {
    await page.close();
  }
}

export async function checkMixedGrants(ctx, core, engine) {
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(10000);
  const cleanup = [];
  try {
    await core.write('SetUserLanguage', { language: 'en' });
    const user = await core.write('CreateLocalUser', { username: 'test-grants', password: 'Example-local-member9' });
    cleanup.push(['DeleteUser', { user: user.id }]);
    const group = await core.write('CreateUserGroup', { name: 'test-group' });
    cleanup.push(['DeleteUserGroup', { user_group: group.id }]);
    const sandbox = await core.write('CreateSandbox', { name: 'example-sandbox', config: { server_id: 'local', image: 'alpine' } });
    cleanup.push(['DeleteSandbox', { sandbox: sandbox.id }]);
    const resource = { type: 'Sandbox', id: sandbox.id };
    for (const [type, entity, path, pattern, width] of [
      ['User', user, 'users', 'base:/grant-check/**', 320],
      ['UserGroup', group, 'groups', '*:/grant-check/**', 1440],
    ]) {
      const target = { type, id: entity.id };
      await core.write('GrantOnResource', {
        user_target: target,
        resource_target: resource,
        permission: { level: 'None', specific: ['Logs'] },
      });
      await core.write('SetSecretGrant', { subject: target, pattern, level: 'View' });
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`${core.url}/settings/${path}/${target.id}?tab=resources`);
      const row = page.locator('[data-row]').filter({ has: page.getByRole('link', { name: sandbox.name, exact: true }) });
      const track = row.locator('[data-slot=segmented-control]');
      await track.waitFor();
      await page.evaluate(() => document.fonts.ready);
      assert.equal(await track.locator('[data-checked]').count(), 0);
      assert.equal(await row.locator('[data-slot=toggle]').count(), 3);
      assert.equal(await row.getByRole('button', { name: 'Logs', exact: true }).getAttribute('aria-pressed'), 'true');
      assert.ok(await track.evaluate((el) => el.clientWidth > 100 && el.scrollWidth <= el.clientWidth + 1));
      const loaded = page.waitForResponse((r) => r.url().endsWith('/ListGrantsOf') && r.ok());
      await track.getByRole('radio', { name: 'View', exact: true }).click();
      await loaded;
      const grants = await core.read('ListGrantsOf', { user_target: target });
      const saved = grants.find((g) => g.resource_target.id === sandbox.id);
      assert.equal(saved.level, 'View');
      assert.deepEqual(saved.specific, ['Logs']);
      await page.getByRole('link', { name: pattern, exact: true }).click();
      await page.waitForURL(`${core.url}/secrets/e/base?tab=access`);
      await page.getByText(pattern, { exact: true }).first().waitFor();
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
    assert.deepEqual(errors, []);
    console.log('ok', engine, 'user and group grants keep sandbox controls visible and link to secret access');
  } finally {
    await page.close();
    for (const [op, params] of cleanup.reverse()) await core.write(op, params);
  }
}

export async function checkPasswordHint(ctx, core, engine) {
  const page = await ctx.newPage();
  page.setDefaultTimeout(7500);
  let live;
  let reads = 0;
  let minimum = 19;
  try {
    await page.routeWebSocket('**/ws', (ws) => {
      live = ws;
    });
    await page.route('**/auth/info', async (route) => {
      reads++;
      const response = await route.fetch();
      const info = await response.json();
      await route.fulfill({ response, json: { ...info, password_min_length: minimum } });
    });
    await core.write('SetUserLanguage', { language: 'de' });
    await page.goto(core.url + '/profile?tab=sign-in');
    await page.getByText('Mindestens 19 Zeichen.', { exact: true }).waitFor();
    assert.equal(reads, 1, 'profile uses the sign-in facts already available at startup');
    const field = page.locator('input[autocomplete="new-password"]').first();
    await field.fill('draft');
    minimum = 22;
    const run = {
      id: 'policy-change',
      operation: 'UpdateSecurityPolicy',
      operator: 'System',
      start_ts: Date.now(),
      status: 'Complete',
      success: true,
      target: { type: 'System', id: '' },
      logs: [],
    };
    live.send(JSON.stringify({ t: 'event', e: { type: 'run', run } }));
    await page.getByText('Mindestens 22 Zeichen.', { exact: true }).waitFor();
    assert.equal(reads, 2);
    assert.equal(await field.inputValue(), 'draft');
    console.log('ok', engine, 'the current minimum is right on first paint and changes without replacing a draft');
  } finally {
    await page.close();
    await core.write('SetUserLanguage', { language: 'en' });
  }
}
