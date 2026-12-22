// A session that ends under an open page, and the way back in: through a provider in a window of its own, a passkey, a
// directory, another tab; the ways in as they are now; a refused code; a sign-out Core never heard; recovery codes.
//   node e2e/session-ends.mjs [--webkit|--both]     after the web build (or VIGIL_WEB_DIR=<a build>); SHOTS=<folder> for frames
// A fresh Core per browser with no agent, a stand-in identity provider and directory on loopback. The passkey is
// Chromium's virtual authenticator, so WebKit leaves that part out.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { base32Decode, hotp, totpStep } from '../packages/core/src/auth-extra.ts';
import { Browser, startFakeIdp } from '../packages/core/test/fake-idp.ts';
import { BASE as DN, fakeLdap, sampleDirectory } from '../packages/core/test/fake-ldap.ts';
import { freePort } from '../packages/core/test/helpers.ts';
import { checkInBrowsers } from './browser-core.mjs';
import { signInPage } from './sign-in-form.mjs';

const PW = 'lantern-harbor-7731';
// a passkey needs a host name: Core is opened as localhost, so its port is known before it starts
const port = freePort();
Object.assign(process.env, { VIGIL_TEST_PORT_BASE: String(port), VIGIL_TEST_PORT_COUNT: '1' });
const base = `http://localhost:${port}`;
const env = { VIGIL_LOCAL_AGENT: 'false', VIGIL_PUBLIC_URL: base };

const idp = await startFakeIdp({ client_id: 'c1', client_secret: 's1', redirect_uris: () => [`${base}/auth/sso/work/callback`] });
const directory = await fakeLdap(sampleDirectory());
const failures = [];

await checkInBrowsers({ env, admin: ['admin', PW] }, async ({ browser, core, shots }) => {
  const open = async (o = {}, prepare) => {
    const ctx = await browser.newContext({
      serviceWorkers: 'block',
      reducedMotion: 'reduce',
      viewport: { width: 1440, height: 900 },
      ...o,
    });
    await prepare?.(ctx);
    const page = await ctx.newPage();
    page.setDefaultTimeout(8000);
    return page;
  };
  const shot = (page, name) => (shots ? page.screenshot({ path: join(shots, `${name}.png`) }) : undefined);
  const check = async (name, run) => {
    try {
      await run();
      console.log('ok', name);
    } catch (e) {
      failures.push(name);
      console.log(
        'FAILED',
        name,
        '\n  ',
        String(e?.message ?? e)
          .split('\n')
          .slice(0, 6)
          .join('\n   '),
      );
    }
  };
  const over = (page) => page.locator('[data-sign-in-over]');
  const account = async (username) => {
    const u = await core.write('CreateLocalUser', { username, password: PW });
    await core.write('UpdateUserAdmin', { user: u.id, admin: true });
    return u;
  };
  const end = (id) => core.write('RevokeUserSessions', { user: id });
  /** New secret open with a name typed in it: a dialog no draft guard knows of */
  const typing = async (page) => {
    await page.goto(`${base}/secrets`);
    await page.locator('[data-new-secret]').first().click();
    await page.getByPlaceholder('DB_PASSWORD').fill('KEPT_NAME');
  };
  const kept = async (page) => {
    await over(page).waitFor({ state: 'detached' });
    assert.equal(await page.getByPlaceholder('DB_PASSWORD').inputValue(), 'KEPT_NAME');
  };
  const byPassword = async (page, user, pw = PW) => {
    await over(page).locator('input[autocomplete^="username"]').fill(user);
    await over(page).locator('input[type=password]').fill(pw);
    await over(page).locator('[data-sign-in-go]').click();
  };

  // ---------------------------------------------------------------- the same person in two tabs
  const root = await account('ends-root');
  await check('signing in again in one tab frees the other; someone else signing in does not', async () => {
    const a = await open();
    await a.goto(base);
    await signInPage(a, 'ends-root', PW);
    const b = await a.context().newPage();
    await typing(b);
    await a.bringToFront();
    await end(root.id);
    await over(a).waitFor();
    await over(b).waitFor();
    // the socket is refused for a while: it is not what tells the other tab, whose next try may be seconds away
    await byPassword(a, 'ends-root');
    await over(a).waitFor({ state: 'detached' });
    await kept(b);
    await end(root.id);
    await over(a).waitFor();
    await over(b).waitFor();
    await byPassword(a, 'admin');
    await over(a).waitFor({ state: 'detached' });
    await b.waitForTimeout(12_000); // the longest wait between two tries of the socket
    assert.equal(await over(b).count(), 1);
    await byPassword(b, 'ends-root');
    await kept(b);
    await a.context().close();
  });

  // ---------------------------------------------------------------- a provider
  await check('a provider added while the page is open is offered', async () => {
    const page = await open();
    await page.goto(base);
    await signInPage(page, 'ends-root', PW);
    await core.write('CreateSignInProvider', {
      id: 'work',
      name: 'Work',
      kind: 'oidc',
      issuer: idp.base,
      client_id: 'c1',
      client_secret: 's1',
      scopes: 'openid email profile',
      enabled: true,
      first_sign_in: 'no_access',
    });
    await end(root.id);
    await over(page).locator('[data-provider=work]').waitFor();
    await page.context().close();
  });
  await check('the first password is not asked for once it was changed', async () => {
    const page = await open();
    // a fresh install's first answer; every later one is Core's own
    let first = true;
    await page.route('**/auth/info', async (r) => {
      const a = await r.fetch();
      const json = await a.json();
      if (first) json.initial_admin = { username: 'admin', file: '/srv/vigil/initial-admin-password' };
      first = false;
      await r.fulfill({ response: a, json });
    });
    await page.goto(base);
    await signInPage(page, 'ends-root', PW);
    await end(root.id);
    await over(page).locator('form').waitFor();
    await page.waitForTimeout(500);
    await shot(page, 'over-after-setup');
    assert.equal(await over(page).locator('[data-first-password]').count(), 0);
    await page.context().close();
  });
  idp.user = { sub: 'ada-1', email: 'ada@example.org', preferred_username: 'ends-ada', name: 'Ada' };
  await new Browser(base).sso('work');
  const ada = (await core.read('ListUsers', {})).find((u) => u.username === 'ends-ada');
  await core.write('UpdateUserAdmin', { user: ada.id, admin: true });
  /** signed in through the provider, with something typed, and the session over */
  const adaTyping = async (o, prepare, language = 'en') => {
    const page = await open(o, prepare);
    await page.goto(`${base}/auth/sso/work/start`);
    await page.waitForURL((u) => u.origin === base && u.pathname === '/');
    await page.request.post(`${base}/api/v1/SetUserLanguage`, { data: { language }, headers: { origin: base } });
    await typing(page);
    await end(ada.id);
    await over(page).waitFor();
    return page;
  };
  const provider = (page) => over(page).locator('[data-provider=work]');
  await check('a provider opens beside the page: the same person goes on with what was typed', async () => {
    const page = await adaTyping();
    await shot(page, 'over-provider');
    const [popup] = await Promise.all([page.context().waitForEvent('page'), provider(page).click()]);
    if (!popup.isClosed()) await popup.waitForEvent('close');
    await kept(page);
    assert.equal(page.context().pages().length, 1);
    await page.context().close();
  });
  await check('a refusal at the provider is said in its window, and the page waits', async () => {
    const page = await adaTyping();
    idp.mode = 'authorize-error';
    const [popup] = await Promise.all([page.context().waitForEvent('page'), provider(page).click()]);
    await popup.getByText('The person said no').waitFor();
    assert.equal(await over(page).count(), 1);
    await over(page).getByText('in the window that opened').waitFor();
    await shot(page, 'over-provider-open');
    await shot(popup, 'provider-window-refused');
    idp.mode = 'ok';
    await Promise.all([popup.waitForEvent('close'), popup.locator('[data-provider=work]').click()]);
    await kept(page);
    await page.context().close();
  });
  await check('someone else at the provider gets a page of their own', async () => {
    const page = await adaTyping();
    const was = idp.user;
    idp.user = { sub: 'bea-1', email: 'bea@example.org', preferred_username: 'ends-bea', name: 'Bea' };
    await provider(page).click();
    await over(page).waitFor({ state: 'detached' });
    assert.equal(await page.getByPlaceholder('DB_PASSWORD').count(), 0);
    idp.user = was;
    await page.context().close();
  });
  for (const lang of ['en', 'de'])
    await check(`a blocked window is said, and the page is left only when asked to (${lang})`, async () => {
      const page = await adaTyping(
        { viewport: { width: lang === 'de' ? 390 : 1440, height: 844 }, colorScheme: lang === 'de' ? 'dark' : 'light' },
        (ctx) =>
          ctx.addInitScript(() => {
            window.open = () => null;
          }),
        lang,
      );
      await provider(page).click();
      await over(page).locator('[data-leave-to-provider]').waitFor();
      await page.waitForTimeout(500);
      await shot(page, `over-provider-blocked-${lang}`);
      assert.equal(await page.getByPlaceholder('DB_PASSWORD').inputValue(), 'KEPT_NAME');
      await over(page).locator('[data-leave-to-provider]').click();
      await over(page).waitFor({ state: 'detached' });
      await page.waitForURL(`${base}/secrets`);
      await page.context().close();
    });
  await check('with one provider and no password the page never goes there by itself', async () => {
    const page = await adaTyping();
    await page.context().route('**/auth/info', async (r) => {
      // (the window that asked may have closed)
      const a = await r.fetch().catch(() => null);
      const json = await a?.json().catch(() => null);
      if (json) await r.fulfill({ response: a, json: { ...json, local: false } }).catch(() => {});
    });
    await page.reload();
    await page.waitForURL(`${base}/secrets`);
    await typing(page);
    await end(ada.id);
    await provider(page).waitFor();
    await page.waitForTimeout(2500);
    await shot(page, 'over-provider-only');
    assert.equal(await page.getByPlaceholder('DB_PASSWORD').inputValue(), 'KEPT_NAME');
    await provider(page).click();
    await kept(page);
    await page.context().close();
  });

  // ---------------------------------------------------------------- a directory, a passkey
  await check('a directory password over the page keeps what was typed', async () => {
    const service = `cn=vigil,ou=services,${DN}`;
    await core.write('UpdateLdapSettings', {
      enabled: true,
      urls: [directory.url],
      insecure: true,
      bind_dn: service,
      bind_password: sampleDirectory().passwords[service],
      user_base: `ou=people,${DN}`,
      group_source: 'member_of',
      allowed_groups: [],
      group_map: [],
    });
    const page = await open();
    await page.goto(base);
    const login = await page.request.post(`${base}/auth/login`, { data: { username: 'alice', password: 'alice-pw' } });
    assert.equal(login.status(), 200, await login.text());
    const { user } = await (await page.request.get(`${base}/auth/me`)).json();
    await core.write('UpdateUserAdmin', { user: user.id, admin: true });
    await typing(page);
    await end(user.id);
    await over(page).waitFor();
    await byPassword(page, 'alice', 'alice-pw');
    await kept(page);
    await page.context().close();
  });
  if (browser.browserType().name() === 'chromium')
    await check('a passkey over the page keeps what was typed', async () => {
      const u = await account('ends-key');
      const page = await open();
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('WebAuthn.enable');
      await cdp.send('WebAuthn.addVirtualAuthenticator', {
        options: {
          protocol: 'ctap2',
          transport: 'internal',
          hasResidentKey: true,
          hasUserVerification: true,
          isUserVerified: true,
          automaticPresenceSimulation: true,
        },
      });
      await page.goto(base);
      await signInPage(page, 'ends-key', PW);
      await page.goto(`${base}/profile?tab=sign-in`);
      await page.locator('[data-passkey=add]').click();
      const d = page.locator('[data-add-passkey=passkey]');
      await d.getByRole('textbox', { name: 'Name' }).fill('ends');
      await d.locator('input[type=password]').fill(PW);
      await d.getByRole('button', { name: 'Continue' }).click();
      await page.locator('[data-passkey-row]').waitFor();
      await typing(page);
      await end(u.id);
      // the authenticator answers the field's own offer at once (the sign-in may never be seen), or the button
      await over(page)
        .locator('[data-sign-in-passkey]')
        .click({ timeout: 1500 })
        .catch(() => {});
      await kept(page);
      await page.context().close();
    });

  // ---------------------------------------------------------------- two-step sign-in
  await check('recovery codes on screen ask before they go; a refused code clears for the next', async () => {
    await account('ends-code');
    const page = await open();
    await page.goto(base);
    await signInPage(page, 'ends-code', PW);
    await page.goto(`${base}/profile?tab=sign-in`);
    await page.locator('[data-totp=set-up]').click();
    await page.locator('[role=dialog] input[type=password]').fill(PW);
    const [enrolled] = await Promise.all([
      page.waitForResponse('**/auth/totp/enroll'),
      page.locator('[role=dialog]').getByRole('button', { name: 'Continue' }).click(),
    ]);
    const secret = base32Decode((await enrolled.json()).secret);
    await page.locator('[data-totp-setup] [data-slot=input-otp-slot]').first().click();
    await page.keyboard.type(hotp(secret, totpStep()), { delay: 30 });
    const codes = page.locator('[data-recovery-codes]');
    await codes.waitFor();
    const question = page.getByRole('alertdialog');
    for (const leave of [
      () => page.getByRole('link', { name: 'Alerts' }).first().click(),
      () => page.getByRole('tab', { name: 'Sessions' }).click(),
    ]) {
      await leave();
      await question.getByText('recovery codes').first().waitFor();
      await shot(page, 'recovery-codes-leave');
      await question.getByRole('button', { name: 'Keep' }).click();
      await question.waitFor({ state: 'hidden' });
      assert.ok(await codes.isVisible());
    }
    await page.getByRole('tab', { name: 'Sessions' }).click();
    await question.getByRole('button', { name: 'Leave' }).click();
    await codes.waitFor({ state: 'detached' });

    const again = await open();
    const tries = [];
    again.on('request', (r) => r.url().endsWith('/auth/mfa/totp') && tries.push(r.postDataJSON().code));
    await again.goto(base);
    await again.locator('input[autocomplete^="username"]').fill('ends-code');
    await again.locator('input[type=password]').fill(PW);
    await again.locator('[data-sign-in-go]').click();
    await again.locator('[data-sign-in=otp]').waitFor();
    await again.waitForTimeout(300);
    const next = hotp(secret, totpStep() + 1);
    const wrong = next === '111111' ? '222222' : '111111';
    await again.keyboard.type(wrong, { delay: 30 });
    await again.locator('[data-note=refusal]').waitFor();
    await again.waitForTimeout(300);
    await shot(again, 'code-refused');
    await again.keyboard.type(next, { delay: 60 });
    await again.locator('[data-slot=page-shell]').waitFor();
    assert.deepEqual(tries, [wrong, next]);
    await page.context().close();
    await again.context().close();
  });

  // ---------------------------------------------------------------- signing out
  await check('a sign-out Core did not hear is said, and can be tried again', async () => {
    const page = await open();
    await page.goto(base);
    await signInPage(page, 'ends-root', PW);
    await page.route('**/auth/logout', (r) => r.fulfill({ status: 503, body: 'x' }));
    await page.getByRole('button', { name: /Your account/ }).click();
    await page.getByRole('button', { name: 'Sign out', exact: true }).click();
    await page.getByText('You are still signed in').first().waitFor();
    await shot(page, 'sign-out-failed');
    // a Core that takes the request and never answers it is waited for ten seconds
    await page.unroute('**/auth/logout');
    await page.route('**/auth/logout', () => {});
    await page.locator('button', { hasText: 'Try again' }).click();
    await page.getByText('You are still signed in').first().waitFor({ state: 'detached' });
    await page.getByText('You are still signed in').first().waitFor({ timeout: 20_000 });
    await page.unroute('**/auth/logout');
    await page.locator('button', { hasText: 'Try again' }).click();
    await page.locator('form[data-sign-in]').waitFor();
    assert.equal((await (await page.request.get(`${base}/auth/me`)).json()).user, null);
    await page.context().close();
  });
});

await Promise.all([idp.stop(), directory.close()]);
if (failures.length) {
  console.error(`${failures.length} failed`);
  process.exitCode = 1;
}
