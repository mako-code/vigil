// A private Core with a configured sidecar address. No tailnet, Serve change or external auth key needed.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { checkInBrowsers } from './browser-core.mjs';

await checkInBrowsers(
  { env: { VIGIL_TAILSCALE_SERVE: 'sidecar', VIGIL_PUBLIC_URL: 'https://vigil.example.ts.net' } },
  async ({ browser, core, shots: out }) => {
    const app = await core.write('CreateApp', {
      name: 'tailnet-demo',
      config: { server_id: 'local', compose: 'services:\n  web:\n    image: nginx:alpine\n    ports: ["8080:80"]\n' },
    });
    await core.write('CreateSecret', { path: '/', name: 'TAILNET_KEY', env: 'base', is_secret: true, value: 'test-only-not-an-auth-key' });
    for (const [language, width] of [
      ['en', 1440],
      ['de', 375],
    ]) {
      await core.write('SetUserLanguage', { language });
      const page = await browser.newPage({
        viewport: { width, height: 900 },
        locale: language,
        colorScheme: language === 'en' ? 'dark' : 'light',
      });
      page.setDefaultTimeout(12000);
      const errors = [];
      // (a browser's own note that a size changed twice in one frame is no error of the page)
      page.on('pageerror', (err) => err.message.startsWith('ResizeObserver loop') || errors.push(err.message));
      const login = await page.request.post(core.url + '/auth/login', { data: { username: 'admin', password: 'test-admin-pw' } });
      assert.ok(login.ok());
      await page.goto(core.url + '/servers/new');
      await page.getByLabel(/^(Server name|Server-Name)$/).fill('example-node');
      const next = page.locator('[data-slot=step-form-continue]').last();
      await next.click();
      await page.locator('[data-value=tailscale]').click();
      if (out) await page.waitForTimeout(400);
      if (out) await page.screenshot({ path: join(out, language + '-agent.png') });
      await next.click();
      const cmd = page.locator('[data-slot=command-snippet]').first();
      await cmd.waitFor();
      assert.ok((await cmd.textContent()).includes('VIGIL_CORE_ADDRESS=wss://vigil.example.ts.net'));
      assert.ok((await cmd.textContent()).includes('VIGIL_PORT=0'));
      assert.ok((await cmd.textContent()).includes('VIGIL_CORE_PUBLIC_KEYS=' + (await core.read('GetCoreInfo')).public_key));
      await page.goto(core.url + '/apps/' + app.id + '?tab=compose');
      await page.locator('[data-tailnet]').click();
      const dialog = page.getByRole('dialog');
      await dialog.getByRole('combobox').last().click();
      await page.getByRole('option', { name: '/TAILNET_KEY' }).click();
      assert.equal(await dialog.getByPlaceholder('8080').inputValue(), '80');
      await dialog.locator('[data-tailnet-apply]').scrollIntoViewIfNeeded();
      assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
      if (out) await page.waitForTimeout(400);
      if (out) await dialog.screenshot({ path: join(out, language + '-app.png') });
      await dialog.locator('[data-tailnet-apply]').click();
      await dialog.waitFor({ state: 'hidden' });
      await page
        .locator('.cm-content')
        .getByText(/TS_HOSTNAME/)
        .first()
        .waitFor();
      const editor = await page.locator('.cm-content').first().innerText();
      assert.ok(editor.includes('TAILNET_KEY') && !editor.includes('test-only-not-an-auth-key') && !editor.includes('8080:80'));
      assert.ok((await core.read('GetApp', { app: app.id })).config.compose.includes('8080:80'));
      await page.goto(core.url + '/apps/new?from=ui');
      await page.locator('[data-tailnet]').click();
      assert.equal(await dialog.getByPlaceholder('8080').inputValue(), '80');
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden' });
      assert.deepEqual(errors, []);
      await page.context().close();
      console.log(language, width, 'private agent address and pinned Core key, private Compose draft, original unchanged');
    }
  },
);
