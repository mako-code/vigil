import assert from 'node:assert/strict';

export async function checkSidebarWidth(page, engine) {
  const panel = page.locator('#vigil-nav');
  const divider = page.locator('[data-slot=split-view-divider]').first();
  const settle = () => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  async function width() {
    await panel.waitFor();
    await settle();
    return Math.round((await panel.boundingBox()).width);
  }
  async function fits(expected) {
    const actual = await width();
    assert.ok(Math.abs(actual - expected) <= 1, `At ${page.viewportSize().width}px the sidebar is ${actual}px, expected ${expected}px`);
  }
  const resize = (width) => page.setViewportSize({ width, height: 900 });

  await fits(264);
  await resize(1920);
  await fits(264);
  const box = await divider.boundingBox();
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 40, y, { steps: 6 });
  await page.mouse.up();
  const chosen = await width();
  assert.ok(chosen > 290, `dragging the divider should widen the sidebar (${chosen}px)`);
  await resize(1100);
  await fits(chosen);
  await page.reload();
  await fits(chosen);
  await resize(375);
  await panel.waitFor({ state: 'hidden' });
  await resize(1440);
  await fits(chosen);
  // Cross the breakpoint again at several points in a frame, before the desktop panes settle.
  const phone = page.locator('[data-slot=page-shell][data-mode=phone]');
  for (const delay of [0, 4, 8, 12]) {
    await resize(320);
    await phone.waitFor();
    await resize(1440);
    if (delay) await page.waitForTimeout(delay);
    await resize(320);
    await phone.waitFor();
    await resize(1440);
    await fits(chosen);
  }
  await page.reload();
  await fits(chosen);
  await page.getByRole('button', { name: 'Hide the sidebar', exact: true }).click();
  await panel.waitFor({ state: 'hidden' });
  await page.reload();
  await page.getByRole('button', { name: 'Show the sidebar', exact: true }).click();
  await fits(chosen);
  await divider.dblclick();
  await fits(264);
  console.log('ok', engine, 'sidebar width survives resizing, reload, phone mode and hiding, and double-click resets it');
}
