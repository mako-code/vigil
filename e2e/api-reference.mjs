import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { clientFile, standaloneClient } from '../scripts/standalone-client.mts';

export async function checkApiReference(ctx, core, engine) {
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(10000);
  try {
    await core.write('SetUserLanguage', { language: 'en' });
    await page.setViewportSize({ width: 320, height: 900 });
    let requests = 0;
    page.on('request', (r) => {
      if (r.url().endsWith('/' + clientFile)) requests++;
    });
    await page.goto(core.url + '/api?call=read/ListApps');
    const call = page.getByRole('article', { name: 'ListApps' });
    await call.getByRole('tab', { name: 'TypeScript' }).click();
    const clipped = await page
      .locator('[data-call] > span:first-child')
      .evaluateAll((labels) => labels.filter((name) => name.scrollWidth > name.clientWidth + 1).map((name) => name.textContent));
    assert.deepEqual(clipped, [], 'narrow screens need the entire operation name');
    const link = call.getByRole('link', { name: 'Download TypeScript client' });
    assert.ok(await link.evaluate((el) => el.getBoundingClientRect().right <= innerWidth && el.scrollWidth <= el.clientWidth + 1));
    assert.equal(requests, 0);
    const [download] = await Promise.all([page.waitForEvent('download'), link.click()]);
    assert.equal(download.suggestedFilename(), clientFile);
    assert.equal(await readFile(await download.path(), 'utf8'), standaloneClient());

    let deployments = 0;
    await page.route('**/api/v1/DeployApp', (route) => {
      deployments++;
      return route.abort();
    });
    await page.goto(core.url + '/api?call=execute/DeployApp');
    const deploy = page.getByRole('article', { name: 'DeployApp' });
    await deploy.getByRole('button', { name: /Response fields/ }).press('Enter');
    const fields = deploy.getByRole('table', { name: 'Response fields' });
    await fields.getByText('operation', { exact: true }).waitFor();
    const status = deploy.getByRole('combobox', { name: 'Response status' });
    await status.click();
    await page.getByRole('option', { name: 'HTTP 202' }).click();
    await fields.getByRole('button', { name: 'approval_request' }).press('Space');
    await fields.getByText('"pending"', { exact: true }).waitFor();
    await status.click();
    await page.getByRole('option', { name: 'HTTP 400' }).click();
    await fields.getByText('error', { exact: true }).waitFor();
    assert.equal(await fields.getByText('"pending"').count(), 0);
    assert.equal(deployments, 0);
    assert.deepEqual(errors, []);
    console.log(
      'ok',
      engine,
      'the API reference shows complete names, offers the standalone client and explains replies without execution',
    );
  } finally {
    await page.close();
  }
}
