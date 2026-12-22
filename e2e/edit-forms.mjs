// Editing by hand: a step taken out of a group, two people on one list, a form's own defaults, and what a page says of
// a text or a deploy that is no longer the one it was about. Nothing is deployed.
import assert from 'node:assert/strict';

export async function checkEditForms(ctx, core, engine) {
  const page = await ctx.newPage();
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const compose = 'services:\n  web:\n    image: nginx:alpine\n';
  const wait = (name) => ({ kind: 'call', name, call: 'Sleep', params: { duration_ms: 10 }, targets: '' });
  const kids = ['kid-1', 'kid-2', 'kid-3'];
  const workflow = await core.write('CreateWorkflow', {
    name: `edit-forms-${engine}`,
    config: { steps: [wait('first'), { kind: 'parallel', name: 'group', steps: kids.map(wait) }, wait('last')] },
  });
  const app = await core.write('CreateApp', { name: `edit-forms-${engine}`, config: { server_id: 'local', compose } });
  const server = (await core.read('ListServers')).find((s) => s.name === 'local');
  try {
    await core.write('SetUserLanguage', { language: 'en' });
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(core.url + `/workflows/${workflow.id}?tab=steps`);
      const names = () => page.getByLabel('Step name').evaluateAll((xs) => xs.map((x) => x.value));
      const middle = page.getByRole('button', { name: 'Remove step', exact: true }).nth(1);
      await middle.scrollIntoViewIfNeeded();
      // with the mouse, where the button is drawn: what lies over it would take the press
      const at = await middle.boundingBox();
      await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
      await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
      await page.waitForFunction(() => ![...document.querySelectorAll('input')].some((x) => x.value === 'kid-2'));
      assert.deepEqual(await names(), ['first', 'group', 'kid-1', 'kid-3', 'last'], String(width));
      // More, on every step, is not under Move up and Move down
      for (const more of await page.getByRole('button', { name: /^More for/ }).all()) {
        if (!(await more.isVisible()) || !(await more.evaluate((el) => el.closest('[data-kind]')))) continue;
        await more.scrollIntoViewIfNeeded();
        await more.hover();
        assert.ok(
          await more.evaluate((el) => {
            const r = el.getBoundingClientRect();
            return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
          }),
          `More is covered at ${width}`,
        );
      }
      await page.getByRole('button', { name: 'Discard', exact: true }).click();
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    console.log('ok', engine, 'the × of a step in a group takes that step out');

    const other = await ctx.newPage();
    other.setDefaultTimeout(12000);
    const rules = async () =>
      (await core.read('GetVolumeBackupSettings', { server: server.id })).rules.map((r) => [r.volumes, r.schedule]).sort();
    const add = async (on, volumes) => {
      await on.getByRole('button', { name: 'Add rule' }).click();
      const dialog = on.getByRole('dialog');
      await dialog.locator('input').first().fill(volumes);
      await dialog.locator('button[type=submit]').click();
      await dialog.waitFor({ state: 'detached' });
    };
    // the second page never hears of the first one's change
    await other.routeWebSocket(/.*/, () => {});
    const settings = `${core.url}/servers/${server.id}?tab=settings`;
    await Promise.all([page.goto(settings), other.goto(settings)]);
    await other.getByText('No rules yet', { exact: false }).waitFor();
    await add(page, 'first-*');
    await add(other, 'second-*');
    const daily = 'every day at 03:00';
    assert.deepEqual(await rules(), [
      ['first-*', daily],
      ['second-*', daily],
    ]);
    await other.close();
    // the same rule, both pages live: the second person is asked, and what they save after that is kept
    const live = await ctx.newPage();
    live.setDefaultTimeout(12000);
    await live.goto(settings);
    const open = async (on) => {
      await on.locator('#volume-backups').getByRole('button', { name: 'Edit…', exact: true }).first().click();
      return on.getByRole('dialog');
    };
    const [mine, theirs] = [await open(page), await open(live)];
    await theirs.locator('input[value="every day at 03:00"]').fill('every day at 05:00');
    await theirs.locator('button[type=submit]').click();
    await theirs.waitFor({ state: 'detached' });
    await page.locator('#volume-backups').getByText('05:00', { exact: false }).first().waitFor();
    await mine.locator('input').first().fill('first-*, more-*');
    await mine.locator('button[type=submit]').click();
    await mine.getByRole('alert').waitFor();
    assert.deepEqual((await rules())[0], ['first-*', 'every day at 05:00']);
    await mine.locator('button[type=submit]').click();
    await mine.waitFor({ state: 'detached' });
    assert.deepEqual((await rules())[0], ['first-*, more-*', daily]);
    // and one that somebody removes while it is edited does not come back unasked
    const again = await open(page);
    await core.write('UpdateVolumeBackupSettings', { server: server.id, rules: [] });
    await page.getByText('No rules yet', { exact: false }).waitFor({ state: 'attached' });
    await again.locator('input').first().fill('more-*');
    await again.locator('button[type=submit]').click();
    await again.getByRole('alert').waitFor();
    assert.deepEqual(await rules(), []);
    await again.getByRole('button', { name: 'Cancel', exact: true }).click();
    await live.close();
    console.log('ok', engine, 'two people on one backup rule: the second is asked, also while the page is live');
    await core.write('SetUserLanguage', { language: 'de' });
    await page.reload();
    await page.locator('#volume-backups [data-slot=card-head] button, #volume-backups button').first().click();
    const dialog = page.getByRole('dialog');
    await dialog.locator('input').first().fill('german-*');
    await dialog.locator('button[type=submit]').click();
    await dialog.waitFor({ state: 'detached' });
    assert.deepEqual((await rules()).find((r) => r[0] === 'german-*')?.[1], daily);
    await core.write('SetUserLanguage', { language: 'en' });
    console.log('ok', engine, 'two people each add a backup rule and both stay; a new rule saves as offered in German');

    // a schedule in another zone than the reader's says its zone wherever its words stand
    const words = 'Weekdays at 03:00 (Asia/Tokyo)';
    const schedule = { format: 'Cron', schedule: '0 0 3 * * 1-5', timezone: 'Asia/Tokyo', enabled: true };
    await core.write('UpdateWorkflow', { workflow: workflow.id, config: { schedules: [schedule], schedules_enabled: true } });
    const away = await ctx.browser().newContext({
      storageState: await ctx.storageState(),
      serviceWorkers: 'block',
      timezoneId: 'America/New_York',
      viewport: { width: 1440, height: 1100 },
    });
    try {
      const reader = await away.newPage();
      reader.setDefaultTimeout(12000);
      for (const [path, places] of [
        [`/workflows/${workflow.id}`, 2],
        [`/workflows/${workflow.id}?tab=triggers`, 2],
        ['/workflows', 1],
        ['/workflows?tab=schedules', 1],
      ]) {
        await reader.goto(core.url + path);
        const said = reader.locator('[data-page-slot]').getByText(words, { exact: false }).filter({ visible: true });
        await said.first().waitFor();
        assert.ok((await said.count()) >= places, `${path}: ${await said.count()}`);
        // (the schedule's own row has its zone in the field beside it)
        const bare = reader.locator('[data-page-slot]').getByText('Weekdays at 03:00', { exact: true }).filter({ visible: true });
        assert.equal(await bare.count(), path.endsWith('triggers') ? 1 : 0, path);
      }
    } finally {
      await away.close();
    }
    console.log('ok', engine, 'a schedule in another time zone says its zone on every page');

    await page.goto(core.url + '/apps/new?from=template');
    const step = page.locator('[data-page-slot] [data-slot=step-form-step][aria-current=step]');
    const next = () => step.locator('[data-slot=step-form-continue]').click();
    await step
      .getByRole('radio', { name: /PostgreSQL/ })
      .first()
      .click();
    await next();
    await next();
    const port = step.locator('[data-kv-row]').first().locator('[data-kv-field=value]');
    await port.waitFor();
    assert.equal(await port.inputValue(), '5432');
    console.log('ok', engine, 'a template offers its own defaults, not those of the one before it');

    await page.route('**/ValidateAppCompose', (route) => route.fulfill({ json: { services: [{ service_name: 'web' }] } }));
    await page.goto(core.url + `/apps/${app.id}?tab=compose`);
    await page.getByRole('button', { name: 'Check', exact: true }).click();
    const valid = page.getByText('Valid.', { exact: false });
    await valid.waitFor();
    await page.locator('.cm-content').click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.insertText('  bad: [open\n');
    await valid.waitFor({ state: 'detached' });
    await page.getByRole('button', { name: 'Discard', exact: true }).click();

    const deploy = { id: 'one', ts: Date.now() - 60_000, operator: 'admin', services: [], images: {} };
    await page.route('**/ListAppDeployHistory', (route) => route.fulfill({ json: [deploy] }));
    await page.goto(core.url + `/apps/${app.id}?tab=deploys`);
    await page.getByText('last deployed', { exact: true }).waitFor();
    assert.equal(await page.getByText('running now', { exact: true }).count(), 0);
    console.log('ok', engine, 'a check goes with its text, and a stopped app’s last deploy is not said to run');

    const box = (name, owner) => ({
      name,
      image: 'example',
      state: 'running',
      server_id: server.id,
      server_name: server.name,
      owner: { type: 'App', id: app.id, name: owner },
    });
    const name = 'example-service-production-1';
    await page.route('**/ListAllContainers', (route) =>
      route.fulfill({ json: [box(name, 'a-very-long-name-'.repeat(6)), box('web', 'web')] }),
    );
    await page.route('**/ListAllContainerStats', (route) => route.fulfill({ json: [] }));
    await page.goto(core.url + '/containers');
    const shown = page.locator('main table').getByRole('link', { name, exact: true });
    await shown.waitFor();
    assert.ok(await shown.evaluate((el) => el.scrollWidth <= el.clientWidth), 'a long owner took the name’s room');
    console.log('ok', engine, 'a long owner leaves the container names their room');
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
    await core.write('SetUserLanguage', { language: 'en' });
    await core.write('UpdateVolumeBackupSettings', { server: server.id, rules: [] });
    await core.write('DeleteWorkflow', { workflow: workflow.id });
    await core.write('DeleteApp', { app: app.id });
  }
}
