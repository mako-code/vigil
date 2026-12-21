import assert from 'node:assert/strict';

export async function checkSearch(page, engine) {
  let reads = 0;
  const path = '**/ListAllContainers';
  const list = (route) => {
    reads++;
    const names = reads === 1 ? ['example-web', 'example-db'] : ['example-new'];
    return route.fulfill({
      json: names.map((name) => ({ name, image: 'example', state: 'running', server_id: 's1', server_name: 'local' })),
    });
  };
  await page.route(path, list);
  const input = page.locator('[data-slot=command-bar-input]');
  const search = async (term) => {
    await input.fill(term);
    await page.getByText(term, { exact: true }).first().waitFor({ timeout: 3500 });
  };
  try {
    await page.keyboard.press('Meta+k');
    await input.waitFor();
    assert.equal(reads, 0);
    await search('example-web');
    await search('example-db');
    assert.equal(reads, 1, 'refining a search should reuse the fleet response');
    const checkExit = await page.locator('[data-slot=command-list]').evaluateHandle((list) => {
      let retained = true;
      const observer = new MutationObserver(() => {
        if (list.isConnected && !list.textContent.includes('example-db')) retained = false;
      });
      observer.observe(list, { childList: true, subtree: true });
      return () => {
        observer.disconnect();
        return retained;
      };
    });
    await page.keyboard.press('Escape');
    await input.waitFor({ state: 'hidden' });
    assert.ok(await checkExit.evaluate((check) => check()), 'search keeps its results until the popup closes');
    await checkExit.dispose();
    await page.keyboard.press('Meta+k');
    await search('example-new');
    assert.equal(reads, 2, 'reopening search should refresh the containers');
    await page.keyboard.press('Escape');
    await input.waitFor({ state: 'hidden' });
  } finally {
    await page.unroute(path, list);
  }
  console.log('ok', engine, 'container search reuses one response per opening and refreshes on reopen');
}

export async function checkPins(page, engine, core, visit) {
  const name = 'search-check';
  const renamed = 'search-after-rename';
  const app = await core.write('CreateApp', {
    name,
    config: { server_id: 'local', compose: 'services:\n  web:\n    image: nginx:alpine\n' },
  });
  const button = (label) => page.getByRole('button', { name: label, exact: true }).first();
  const action = (label) => page.getByRole('menuitem', { name: label, exact: true });
  const bar = page.locator('[data-slot=command-bar]');
  const open = async () => {
    await page.keyboard.press('Meta+k');
    await bar.waitFor();
  };
  const navigate = async (path) => {
    await page.locator(`nav a[href="${path}"]:visible`).first().click();
    await page.waitForURL('**' + path);
  };
  const saved = () =>
    page.evaluate(() => {
      const key = Object.keys(localStorage).find((key) => key.startsWith('vigil:pins:'));
      return key ? JSON.parse(localStorage.getItem(key)) : [];
    });
  await visit('/apps');
  await button('More for ' + name).click();
  await action('Pin to Search').click({ timeout: 3500 });
  assert.deepEqual(await saved(), [{ type: 'App', id: app.id }]);
  await core.write('RenameApp', { app: app.id, name: renamed });
  await visit('/servers');
  await open();
  await bar.getByText('Pinned', { exact: true }).waitFor();
  await bar.getByText(renamed, { exact: true }).waitFor();
  assert.equal(await bar.getByText(name, { exact: true }).count(), 0);
  const viewed = page.waitForResponse('**/NoteRecentlyViewed');
  await page.keyboard.press('Enter');
  await page.waitForURL('**/apps/' + app.id);
  await page.locator('[data-page-slot] [data-page-part="0"]').getByText(renamed, { exact: true }).first().waitFor();
  await navigate('/servers');
  assert.ok((await viewed).ok(), 'visiting a pin also records it in Recent');
  await open();
  assert.equal(await bar.getByText(renamed, { exact: true }).count(), 1, 'a pin should not be repeated in Recent');
  await bar.getByText(renamed, { exact: true }).click();
  await page.waitForURL('**/apps/' + app.id);
  await page.locator('[data-page-slot] [data-page-part="0"]').getByRole('button', { name: 'More', exact: true }).first().click();
  await action('Unpin from Search').click();
  assert.deepEqual(await saved(), []);
  await navigate('/apps');
  await button('More for ' + renamed).click();
  await action('Pin to Search').click();
  await core.write('DeleteApp', { app: app.id });
  await page.waitForFunction(() => !Object.keys(localStorage).some((key) => key.startsWith('vigil:pins:')), null, { timeout: 3500 });
  await visit('/apps');
  await page.locator('td[data-col=name] a').first().waitFor();
  await open();
  assert.equal(await bar.getByText(renamed, { exact: true }).count(), 0, 'removed apps leave both Pinned and Recent');
  await page.keyboard.press('Escape');
  await bar.waitFor({ state: 'hidden' });
  console.log('ok', engine, 'pins follow renames and deletion, work with the keyboard and store only type and id');
}
