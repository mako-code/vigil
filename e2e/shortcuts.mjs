import assert from 'node:assert/strict';

/** The account's shortcuts work immediately in another tab and survive a reload. */
export async function checkShortcuts(page, engine) {
  const size = page.viewportSize();
  const other = await page.context().newPage();
  const sheet = page.getByRole('dialog');
  const button = (name) => sheet.getByRole('button', { name, exact: true });
  const field = (name) => sheet.getByRole('textbox', { name, exact: true });
  const ready = (tab) => tab.locator('[data-page-slot] [data-page-part="0"]').first().waitFor();
  const go = async (tab, key, path) => {
    await tab.keyboard.press('g');
    await tab.keyboard.press(key);
    await tab.waitForURL('**' + path);
  };
  const edit = async () => {
    await page.keyboard.press('Shift+?');
    await button('Customize').click();
    await field('Apps').waitFor();
  };
  const close = async () => {
    await button('Customize').waitFor();
    await page.keyboard.press('Escape');
    await sheet.waitFor({ state: 'hidden' });
  };

  try {
    await other.goto(new URL('/apps', page.url()).href);
    await ready(other);
    await page.setViewportSize({ width: 320, height: 680 });
    await edit();
    await field('Apps').fill('x');
    await sheet.getByRole('alert').waitFor();
    assert.ok(await button('Save').isDisabled());
    const rect = await sheet.boundingBox();
    const save = await button('Save').boundingBox();
    assert.ok(save.y + save.height <= rect.y + rect.height + 1, 'Save is inside the dialog despite the extra conflict message');
    await field('Sandboxes').fill('a');
    await field('Secrets').fill('');
    await button('Save').click();
    await close();
    await go(other, 'a', '/sandboxes');

    await page.reload();
    await ready(page);
    await edit();
    assert.equal(await field('Apps').inputValue(), 'x');
    assert.equal(await field('Secrets').inputValue(), '');
    await button('Use defaults').click();
    await button('Save').click();
    await close();
    await go(other, 'a', '/apps');

    await edit();
    await field('Apps').fill('z');
    await page.evaluate(() => {
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (!key.startsWith('vigil:go-keys:')) return set.call(this, key, value);
        Storage.prototype.setItem = set;
        throw new DOMException('Storage full', 'QuotaExceededError');
      };
    });
    await button('Save').click();
    await sheet.getByRole('alert').waitFor();
    assert.equal(await field('Apps').inputValue(), 'z');
    await button('Cancel').click();
    await close();
    console.log('ok', engine, 'shortcut conflicts, disabling, cross-tab changes, reset and unavailable storage');
  } finally {
    await other.close();
    await page.setViewportSize(size);
  }
}
