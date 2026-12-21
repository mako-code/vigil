import assert from 'node:assert/strict';

export async function checkEnvironmentDeletion(ctx, core, engine) {
  const page = await ctx.newPage();
  page.setDefaultTimeout(10000);
  const errors = [];
  const slug = 'temporary-' + engine;
  const firstCount = Promise.withResolvers();
  const respond = Promise.withResolvers();
  let sample;
  let counts = 0;
  let lists = 0;
  let removed = false;
  const reads = [];
  try {
    await core.write('SetUserLanguage', { language: 'en' });
    await core.write('CreateSecretEnvironment', { slug, name: 'Temporary' });
    sample = await core.write('CreateSecret', { path: '/', name: 'SAMPLE_LABEL', env: 'base', is_secret: false, value: 'sample' });
    const { total } = await core.read('CountStoredSecrets');
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('response', (r) => {
      if (r.status() >= 400) errors.push(`${r.status()} ${new URL(r.url()).pathname}`);
    });
    page.on('request', (request) => {
      const op = new URL(request.url()).pathname.split('/').pop();
      if (op === 'ListStoredSecrets') lists++;
      if (['ListSecretChanges', 'ListSecretSnapshots'].includes(op) && request.postDataJSON().env === slug) reads.push(op);
    });
    await page.route('**/CountStoredSecrets', async (route) => {
      if (++counts === 1) await firstCount.promise;
      await route.continue();
    });
    // Let the live update arrive before the browser sees the write complete.
    await page.route('**/DeleteSecretEnvironment', async (route) => {
      const response = await route.fetch();
      removed = response.ok();
      await respond.promise;
      await route.fulfill({ response });
    });
    await page.goto(core.url + '/secrets/e/' + slug);
    const header = page.locator('[data-page-slot]').last().locator('[data-page-part="0"]').first();
    const badge = page.locator('nav a[href="/secrets"] [data-slot=sidebar-menu-badge]').first();
    await header.getByRole('button', { name: 'More actions' }).waitFor();
    assert.equal(await badge.count(), 0);
    firstCount.resolve();
    await badge.waitFor();
    assert.equal(await badge.textContent(), String(total));
    assert.equal(counts, 1);
    assert.equal(lists, 0);
    await header.getByRole('button', { name: 'More actions' }).click();
    await page.getByRole('menuitem', { name: 'Delete the environment…' }).click();
    const dialog = page.getByRole('dialog').last();
    await dialog.locator('input').fill(slug);
    assert.deepEqual(reads.sort(), ['ListSecretChanges', 'ListSecretSnapshots']);
    reads.length = 0;
    const refresh = page.waitForResponse('**/CountStoredSecrets');
    const done = page.waitForResponse('**/DeleteSecretEnvironment');
    await dialog.locator('[data-delete-env]').click();
    assert.ok((await refresh).ok());
    respond.resolve();
    assert.equal((await done).status(), 200);
    await page.waitForURL(core.url + '/secrets');
    assert.deepEqual(reads, []);
    assert.deepEqual(errors, []);
    console.log('ok', engine, 'the badge follows the count, deleting an environment skips obsolete reads');
  } finally {
    firstCount.resolve();
    respond.resolve();
    await page.close();
    if (sample?.id) await core.write('DeleteSecret', { id: sample.id });
    if (!removed) await core.write('DeleteSecretEnvironment', { env: slug, confirm: slug });
  }
}
