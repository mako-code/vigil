import assert from 'node:assert/strict';

export async function checkTemplates(ctx, core, engine) {
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.setDefaultTimeout(12000);
  const added = [];
  const compose = (name) => `services:\n  ${name}:\n    image: nginx:alpine\n`;
  const step = page.locator('[data-page-slot] [data-slot=step-form-step][aria-current=step]');
  const next = () => step.locator('[data-slot=step-form-continue]').click();
  const choose = (name) =>
    step
      .getByRole('radio', { name: new RegExp(name) })
      .first()
      .click();
  const edit = step.getByRole('button', { name: 'Edit Compose file', exact: true });
  const editor = step.locator('.cm-content:visible');
  const insert = async (value) => {
    await editor.focus();
    await editor.press('ControlOrMeta+a');
    await page.keyboard.insertText(value);
  };
  const make = async (name, service) => {
    const created = await core.write('CreateApp', { name, config: { source: 'vigil', server_id: 'local', compose: compose(service) } });
    added.push(created.id);
    await core.write('UpdateResourceDetails', { target: { type: 'App', id: created.id }, template: true });
    return created.id;
  };
  const hold = Promise.withResolvers();
  const discarded = Promise.withResolvers();
  try {
    await core.write('SetUserLanguage', { language: 'en' });
    const first = await make('template-one', 'red');
    const second = await make('template-two', 'blue');
    const requested = [];
    page.on('request', (r) => {
      if (r.url().endsWith('/ListAppTemplates')) requested.push(r.postDataJSON());
    });
    await page.setViewportSize({ width: engine === 'chromium' ? 320 : 1440, height: 940 });
    await page.goto(core.url + '/apps/new');
    await step.getByRole('radio', { name: /A template/ }).waitFor();
    assert.equal(requested.length, 0);
    await choose('A template');
    await next();
    await choose('Whoami');
    assert.equal(requested.length, 1);
    assert.deepEqual(requested[0].sources, ['library', 'remote']);
    await edit.click();
    await editor.getByText('whoami', { exact: false }).first().waitFor();
    await insert(compose('built-in-change'));
    await step.getByRole('button', { name: 'Restore original' }).click();
    assert.ok(!(await editor.innerText()).includes('built-in-change'));

    let loads = 0;
    await page.route('**/GetAppTemplate', async (route) => {
      if (route.request().postDataJSON().id === first) {
        if (++loads === 1) await hold.promise;
        else {
          await discarded.promise;
          return route.fulfill({ status: 500, json: { error: 'No longer selected' } });
        }
      }
      await route.continue();
    });
    const selectFirst = () =>
      Promise.all([
        page.waitForRequest((r) => r.url().endsWith('/GetAppTemplate') && r.postDataJSON().id === first),
        choose('template-one'),
      ]);
    const [slow] = await selectFirst();
    await choose('template-two');
    await edit.click();
    await editor.getByText('blue', { exact: false }).first().waitFor();
    await insert(compose('edited-service'));
    hold.resolve();
    assert.ok((await slow.response())?.ok());
    assert.ok((await editor.innerText()).includes('edited-service'));
    await choose('Whoami');
    const [abandoned] = await selectFirst();
    await choose('Whoami');
    discarded.resolve();
    const response = await abandoned.response();
    assert.equal(response?.status(), 500);
    await response.finished();
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await page.locator('[data-page-read-error]').count(), 0, 'a previous template left an error on the new selection');
    await edit.waitFor();
    await choose('template-two');
    await edit.click();
    assert.ok((await editor.innerText()).includes('edited-service'));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));

    await next();
    await step.getByLabel('Name', { exact: true }).first().fill('from-template');
    await next();
    await step.locator('[data-slot=step-form-head]').filter({ hasText: 'Environment' }).waitFor();
    await next();
    await step.locator('[data-slot=step-form-head]').filter({ hasText: 'Review' }).waitFor();
    const deploy = step.getByRole('switch', { name: /Deploy now/ });
    if ((await deploy.getAttribute('aria-checked')) === 'true') await deploy.click();
    await step.getByRole('button', { name: 'Create app', exact: true }).waitFor();
    const [saved] = await Promise.all([page.waitForResponse(core.url + '/api/v1/CreateApp'), next()]);
    assert.ok(saved.ok(), String(saved.status()));
    const made = await saved.json();
    added.push(made.id);
    assert.equal((await core.read('GetApp', { app: made.id })).config.compose.trim(), compose('edited-service').trim());
    assert.equal((await core.read('GetAppTemplate', { id: second })).compose, compose('blue'));
    assert.deepEqual(errors, []);
    console.log('ok', engine, 'templates load on demand, late reads preserve edits, only the new app gets the edited file');
  } finally {
    hold.resolve();
    discarded.resolve();
    await page.close();
    for (const app of added.reverse()) await core.write('DeleteApp', { app });
  }
}
