import assert from 'node:assert/strict';

export async function checkHeaderTabs(page, visit, app) {
  const size = page.viewportSize();
  const resize = (width) => page.setViewportSize({ width, height: 760 });
  const row = page.locator('[data-slot=page-header-bar] [role=tablist]');
  const selected = row.getByRole('tab', { selected: true });
  const settle = () => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const visible = async (label) => {
    await row.getByRole('tab', { name: label, selected: true }).waitFor();
    await settle();
    const [left, right] = await selected.evaluate((el) => {
      const tabs = el.closest('[role=tablist]');
      const a = el.getBoundingClientRect();
      const b = tabs.getBoundingClientRect();
      const padding = parseFloat(getComputedStyle(tabs).scrollPaddingInlineStart);
      return [
        a.left - b.left - (tabs.hasAttribute('data-more-start') ? padding : 0),
        b.right - a.right - (tabs.hasAttribute('data-more-end') ? padding : 0),
      ];
    });
    assert.ok(left >= -1 && right >= -1, `${label} is outside the visible tabs by ${-Math.min(left, right)}px`);
  };
  await resize(320);
  await visit('/servers/local?tab=sandboxes');
  await visible('Sandboxes');
  await visit(`/apps/${app.id}?tab=logs`);
  await visible('Logs');
  await resize(1440);
  await visible('Logs');
  await resize(320);
  await visible('Logs');
  await selected.focus();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await visible('Settings');
  await row.evaluate((el) => {
    el.scrollLeft = 0;
  });
  await settle();
  assert.equal(await row.evaluate((el) => el.scrollLeft), 0, 'browsing to the first tab must not snap back');
  await row.getByRole('tab', { name: 'Overview' }).click();
  await visible('Overview');
  await page.setViewportSize(size);
  console.log(
    'ok',
    page.context().browser().browserType().name(),
    'selected tabs clear both fades on direct links, resize and keyboard navigation',
  );
}
