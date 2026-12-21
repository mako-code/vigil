// The identity flows in a real browser (Chromium with a virtual WebAuthn authenticator), signing in for real on the
// sign-in page (pages/Login.tsx): a passkey added and two-step codes turned on from Your account › Sign-in, then a
// sign-in with the passkey alone, and one with the password plus the passkey as the second step. (Setting each up and
// taking it off again is e2e/dashboard-account.mjs's; the sign-in page's every state, stubbed, is
// e2e/sign-in-shots.mjs's.)
//   node e2e/identity-flow.mjs [base] [user] [password]
// Core on http://localhost:<port> (a passkey needs a host name, not an IP; Core's own origin is allowed). The person
// (default ada / ada-password-1) is made by the admin (ADMIN / ADMIN_PASSWORD, default admin / vigil-admin-pw) when
// Core has none, and starts with no passkey and no codes (the admin resets them). Frames go to e2e/.artifacts/identity.
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createHmac } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { sendSignIn, SIGN_IN, WINDOW } from './sign-in-form.mjs';

const base = (process.argv[2] ?? 'http://localhost:8460').replace(/\/$/, '');
const user = process.argv[3] ?? 'ada';
const pass = process.argv[4] ?? 'ada-password-1';
const out = join(fileURLToPath(new URL('.', import.meta.url)), '.artifacts', 'identity');
mkdirSync(out, { recursive: true });

const b32 = (s) => {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0,
    v = 0;
  const o = [];
  for (const c of s.replace(/\s/g, '')) {
    v = (v << 5) | A.indexOf(c);
    bits += 5;
    if (bits >= 8) (o.push((v >>> (bits - 8)) & 255), (bits -= 8));
  }
  return Buffer.from(o);
};
const totp = (secret, step) => {
  const m = Buffer.alloc(8);
  m.writeBigUInt64BE(BigInt(step));
  const h = createHmac('sha1', secret).update(m).digest();
  const o = h[19] & 15;
  return String((((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1e6).padStart(6, '0');
};

// the person, made when missing, with no passkey and no codes (an admin resets them)
{
  const r = await fetch(`${base}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: process.env.ADMIN ?? 'admin', password: process.env.ADMIN_PASSWORD ?? 'vigil-admin-pw' }),
  });
  const cookie = (r.headers.getSetCookie()[0] ?? '').split(';')[0];
  const call = (name, params) =>
    fetch(`${base}/api/v1/${name}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie, origin: base },
      body: JSON.stringify(params),
    }).then((x) => x.json().catch(() => null));
  const users = (await call('ListUsers', {})) ?? [];
  const list = Array.isArray(users) ? users : (users.users ?? users.items ?? []);
  if (!list.some((u) => u.username === user)) await call('CreateLocalUser', { username: user, password: pass });
  await call('ResetUserTwoFactor', { user });
}

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: 'dark' });
await ctx.addInitScript(() => {
  try {
    localStorage.setItem('vigil:lang', 'en');
  } catch {}
});
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
const cdp = await ctx.newCDPSession(page);
await cdp.send('WebAuthn.enable');
const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
  options: {
    protocol: 'ctap2',
    transport: 'internal',
    hasResidentKey: true,
    hasUserVerification: true,
    isUserVerified: true,
    automaticPresenceSimulation: true,
  },
});
const presence = (on) => cdp.send('WebAuthn.setAutomaticPresenceSimulation', { authenticatorId, enabled: on });
let failed = 0;
const step = async (what, fn) => {
  try {
    await fn();
    console.log(`ok   ${what}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${what}: ${e.message.split('\n')[0]}`);
    await page.screenshot({ path: join(out, `fail-${what.replace(/\W+/g, '-')}.png`) });
    throw e;
  }
};
const signOut = async () => {
  await page.evaluate(() => fetch('/auth/logout', { method: 'POST' }));
  await page.goto(base);
  await page.waitForSelector(SIGN_IN);
};
/** "it is you" (changing how the account signs in asks first): the password */
const proveIt = async () => {
  const d = page.locator('[data-reauth]');
  await d.waitFor({ timeout: 5000 });
  await d.locator('input[type=password]').first().fill(pass);
  await d.locator('button[type=submit]').click();
  await d.waitFor({ state: 'detached', timeout: 10000 }).catch(() => {});
};

try {
  await step('sign in with the password', async () => {
    await page.goto(base);
    await sendSignIn(page, user, pass);
    await page.waitForSelector(WINDOW, { timeout: 15000 });
  });
  await step('add a passkey from Your account', async () => {
    await page.goto(`${base}/profile?tab=sign-in`);
    await page.locator('[data-passkey=add]').click();
    const add = page.locator('[data-add-passkey]');
    await add.waitFor({ timeout: 5000 });
    await add.getByRole('textbox', { name: 'Name' }).fill('Test laptop');
    // changing how the account signs in asks who you are first: the password
    await add.locator('input[type=password]').fill(pass);
    await add.getByRole('button', { name: 'Continue' }).click();
    await page.locator('[data-passkey-row]').filter({ hasText: 'Test laptop' }).waitFor({ timeout: 10000 });
  });
  await step('turn on two-step codes', async () => {
    await page.locator('[data-totp=set-up]').click();
    await proveIt();
    await page.locator('[data-totp-setup]').waitFor({ timeout: 8000 });
    await page
      .locator('[data-totp-setup]')
      .getByRole('button', { name: /Enter the key/ })
      .click();
    const secret = ((await page.locator('[data-slot=totp-setup-key] code').textContent()) ?? '').replace(/\s+/g, '');
    await page.screenshot({ path: join(out, 'totp-setup-dark.png') });
    // a fresh step, so the code is not one Core has seen
    if (Date.now() % 30_000 > 26_000) await page.waitForTimeout(30_000 - (Date.now() % 30_000) + 300);
    await page.locator('[data-totp-setup] [data-slot=input-otp-slot]').first().click();
    await page.keyboard.type(totp(b32(secret), Math.floor(Date.now() / 30000)), { delay: 40 });
    await page.locator('[data-recovery-codes]').waitFor({ timeout: 10000 });
    await page.screenshot({ path: join(out, 'recovery-codes-dark.png') });
    await page.locator('[data-recovery-codes]').getByText('I saved these codes').click();
    await page.locator('[data-recovery-codes]').getByRole('button', { name: 'Continue' }).click();
  });
  await step('sign in with the passkey alone', async () => {
    await signOut();
    // the username field offers passkeys (conditional UI); this authenticator may answer it at once
    await page.waitForTimeout(1500);
    if (await page.locator(WINDOW).count()) return console.log('     (signed in through the passkey autofill)');
    await page.locator('[data-sign-in-passkey]').click();
    await page.waitForSelector(WINDOW, { timeout: 15000 });
  });
  await step('the password, then the passkey as the second step', async () => {
    await presence(false); // keep the autofill request waiting, as a person would
    await signOut();
    await sendSignIn(page, user, pass);
    await page.getByText('Enter the six digits').waitFor({ timeout: 10000 });
    await page.screenshot({ path: join(out, 'second-step-dark.png') });
    await page.getByRole('button', { name: 'Use a passkey instead' }).click();
    await presence(true);
    await page.getByRole('button', { name: 'Use your key', exact: true }).click();
    await page.waitForSelector(WINDOW, { timeout: 15000 });
  });
} catch {
  // the step said what failed
} finally {
  await browser.close();
  console.log(errors.length ? `page errors:\n${errors.join('\n')}` : 'no page errors');
}
process.exit(failed || errors.length ? 1 : 0);
