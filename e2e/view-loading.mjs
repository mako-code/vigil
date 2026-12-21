import assert from 'node:assert/strict';

export async function checkViewLoading(ctx, core, engine) {
  const cases = [
    ['index-*.js', '/apps', 'de'],
    ['Login-*.js', '/apps', 'en'],
    ['Shell-*.js', '/apps', 'de'],
    ['window-*.css', '/apps', 'en'],
    ['ApiReference-*.js', '/api?call=read/ListApps#example', 'en'],
    ['SettingsNav-*.js', '/settings/users', 'en'],
  ];
  const errors = [];
  for (const [asset, path, language] of cases) {
    await core.write('SetUserLanguage', { language });
    const page = await ctx.newPage();
    page.setDefaultTimeout(7500);
    page.on('pageerror', (error) => errors.push(error.message));
    try {
      await page.addInitScript((lang) => localStorage.setItem('vigil:lang', lang), language);
      const login = asset.startsWith('Login-');
      if (login) await page.route('**/auth/me', (r) => r.fulfill({ json: { user: null } }));
      let missing = true;
      await page.route('**/assets/' + asset, (r) =>
        missing ? r.fulfill({ status: 404, headers: { 'cache-control': 'no-store' } }) : r.continue(),
      );
      await page.goto(core.url + path);
      const reload = page.getByRole('button', { name: language === 'de' ? 'Neu laden' : 'Reload', exact: true });
      await reload.waitFor();
      assert.doesNotMatch(await page.locator('body').innerText(), /\/assets\/|imported module/i);
      if (path === '/settings/users') {
        await page.locator('[data-page-slot] table tbody tr').first().waitFor();
        await page
          .getByRole('link', { name: /^Back to / })
          .first()
          .waitFor();
      }
      missing = false;
      await Promise.all([page.waitForEvent('load'), reload.click()]);
      await page
        .locator(login ? 'form[data-sign-in]' : '[data-page-slot] [data-page-part="0"]')
        .first()
        .waitFor();
      if (path.startsWith('/api')) await page.getByRole('article', { name: 'ListApps' }).waitFor();
      if (path === '/settings/users') await page.locator('[data-settings-nav] a[href="/settings/users"]').first().waitFor();
      assert.equal(page.url(), core.url + path);
      assert.equal(await reload.count(), 0, asset);
      assert.equal(await page.locator('[data-not-found]').count(), 0, asset);
    } finally {
      await page.close();
    }
  }
  console.log('ok', engine, 'a missing script, stylesheet, page or Settings menu can reload at the same address');

  const page = await ctx.newPage();
  page.setDefaultTimeout(7500);
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    const art = ['StarChart', 'scenes'];
    const missed = new Set();
    for (const name of art) {
      await page.route(`**/assets/${name}-*.js`, (route) => {
        missed.add(name);
        return route.fulfill({ status: 404 });
      });
    }
    await page.goto(core.url + '/apps');
    await page.locator('[data-page-slot] [data-page-part="0"]').first().waitFor();
    await page.locator('nav a[href="/servers"]:visible').first().click();
    await page.locator('[data-page-slot]').getByRole('heading', { name: 'Servers', exact: true }).first().waitFor();
    await page.locator('[data-page-slot]').getByText('local', { exact: true }).first().waitFor();
    assert.deepEqual(missed, new Set(art));
    assert.equal(await page.locator('[data-not-found]').count(), 0);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
  console.log('ok', engine, 'unavailable decorative illustrations leave navigation and page content usable');
}

export async function checkPastedAddresses(ctx, core, engine) {
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.setDefaultTimeout(7500);
  try {
    for (const path of ['/volumes/serv%/offline', '/volumes/local/data%2/backups/store/1']) {
      await page.goto(core.url + path);
      await page.locator('[data-not-found=gone] [data-not-found-back]').waitFor();
      await page.locator('nav a[href="/servers"]:visible').first().waitFor();
    }
    for (const label of ['web%', 'web%20']) {
      await page.goto(core.url + '/containers/local/' + encodeURIComponent(label));
      await page.locator('[data-page-slot]').getByText(label, { exact: true }).first().waitFor();
      assert.equal(await page.locator('[data-not-found=failed]').count(), 0);
    }
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
  console.log('ok', engine, 'truncated links leave navigation available and encoded container names are decoded once');
}
