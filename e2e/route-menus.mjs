/** Exercise page-local popup buttons without choosing a command or changing a form value. */
export async function checkMenus(page) {
  const triggers = page
    .locator('[data-page-slot]')
    .last()
    .locator('button:is([aria-haspopup=menu],[aria-haspopup=listbox]):visible:enabled:not([aria-disabled=true])');
  const results = [];
  // Keep the original elements. A live list can lose or reorder rows between key presses,
  // so looking up the next button by its position can activate the wrong row.
  const buttons = await triggers.elementHandles();
  for (const [index, trigger] of buttons.entries()) {
    const result = { index };
    try {
      const info = await trigger.evaluate((el) => ({
        label: el.getAttribute('aria-label') || el.innerText,
        kind: el.getAttribute('aria-haspopup'),
        expanded: el.getAttribute('aria-expanded') === 'true',
        present: el.isConnected,
      }));
      if (info.expanded) continue;
      result.label = info.label;
      result.kind = info.kind;
      if (!info.present) {
        results.push({ ...result, removedBeforeActivation: true });
        continue;
      }
      await trigger.press('Enter', { timeout: 3000 });
      const popup = page.locator('[role=' + info.kind + ']:visible').last();
      await popup.waitFor({ timeout: 3000 });
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      result.items = await popup.locator('[role^=menuitem]:visible,[role=option]:visible').count();
      const rect = await popup.boundingBox();
      if (!rect || rect.x < -1 || rect.x + rect.width > page.viewportSize().width + 1) result.error = 'popup outside viewport';
      await page.keyboard.press('Escape');
      await popup.waitFor({ state: 'hidden', timeout: 3000 });
    } catch (e) {
      result.error = e.message.split('\n')[0];
      await page.keyboard.press('Escape').catch(() => {});
    } finally {
      await trigger.dispose();
    }
    results.push(result);
  }
  return results;
}
