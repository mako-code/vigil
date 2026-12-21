import assert from 'node:assert/strict';

export async function checkFormAccess(ctx, core, engine) {
  const page = await ctx.newPage();
  page.setDefaultTimeout(7500);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    await core.write('SetUserLanguage', { language: 'en' });
    await page.setViewportSize({ width: 320, height: 720 });
    await page.goto(core.url + '/profile?tab=keys');
    const sample = page.locator('pre').filter({ hasText: 'curl' });
    await sample.waitFor();
    // Wrapped examples need no extra tab stop. If a snippet scrolls, keyboard access is required.
    if (await sample.evaluate((el) => el.scrollWidth > el.clientWidth)) {
      await page.waitForFunction(() => document.querySelector('pre')?.tabIndex === 0);
      await sample.focus();
      await page.keyboard.press('ArrowRight', { delay: 90 });
      await page.waitForFunction(() => document.querySelector('pre')?.scrollLeft > 0);
    } else {
      assert.ok(
        await sample.evaluate((el) => {
          const rect = el.getBoundingClientRect();
          return (
            rect.left >= 0 &&
            rect.right <= innerWidth &&
            el.scrollHeight <= el.clientHeight + 1 &&
            getComputedStyle(el).whiteSpace === 'pre-wrap' &&
            el.tabIndex === -1
          );
        }),
      );
    }
    console.log('ok', engine, 'API examples fit the phone or scroll from the keyboard');

    await page.goto(core.url + '/settings/sign-in/directory');
    const bar = page.locator('[data-slot=save-bar]');
    await bar.waitFor();
    const toggle = page.getByRole('switch').first();
    await toggle.waitFor();
    assert.ok(await bar.evaluate((el) => el.getBoundingClientRect().top >= innerHeight), 'the idle bar belongs after the form');
    const message = 'Directory not reachable at ' + 'very-long-name.'.repeat(45);
    await page.route('**/UpdateLdapSettings', (route) => route.fulfill({ status: 500, json: { error: message } }));
    await toggle.click();
    const visibleField = () =>
      page.waitForFunction(() => {
        const area = document.querySelector('[data-slot=page-shell-scroll]')?.getBoundingClientRect();
        const field = document.activeElement?.getBoundingClientRect();
        return area && field && field.top >= area.top && field.bottom <= area.bottom;
      });
    const server = page.locator('input[placeholder*=ldap]').first();
    const url = 'ldaps://directory.example:636';
    await server.fill(url);
    await server.evaluate((el) => el.setSelectionRange(3, 8));
    await visibleField();
    for (const width of [1440, 320]) {
      await page.setViewportSize({ width, height: 720 });
      await page.locator(width === 320 ? '[data-slot=bottom-tabs]' : '[data-slot=page-shell-dock]').waitFor();
      await visibleField();
      assert.equal(await server.inputValue(), url);
      assert.deepEqual(await server.evaluate((el) => [document.activeElement === el, el.selectionStart, el.selectionEnd]), [true, 3, 8]);
      assert.ok(
        await bar.evaluate(
          (el) => el.getBoundingClientRect().top >= document.querySelector('[data-slot=page-shell-scroll]').getBoundingClientRect().bottom,
        ),
      );
    }
    console.log('ok', engine, 'editing survives the phone breakpoint with the selection, focus and field still in view');
    const save = bar.getByRole('button', { name: 'Save', exact: true });
    await save.click();
    const reason = bar.getByRole('alert');
    await reason.waitFor();
    assert.ok((await reason.textContent()).includes(message));
    assert.equal(await page.locator('[data-slot=toast]').count(), 0, 'a refusal already shown inline should not cover the form');
    assert.ok(await bar.evaluate((el) => el.offsetHeight < innerHeight / 3 && el.scrollWidth <= el.clientWidth + 1));
    await reason.focus();
    await page.keyboard.press('ArrowDown', { delay: 90 });
    await page.waitForFunction(() => document.querySelector('[data-slot=save-bar] [role=alert]')?.scrollTop > 0);
    const discard = bar.getByRole('button', { name: 'Discard', exact: true });
    for (const control of [save, discard]) assert.ok(await control.evaluate((el) => el.getBoundingClientRect().bottom <= innerHeight));
    await discard.click();
    await reason.waitFor({ state: 'detached' });
    assert.deepEqual(errors, []);
    console.log('ok', engine, 'settings stay visible and a long refusal leaves Save and Discard within reach');
  } finally {
    await page.close();
  }
}
