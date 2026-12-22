// Run after npm run build. A fresh loopback Core per browser, with no agent.
import assert from 'node:assert/strict';
import { base32Decode, hotp, totpStep } from '../packages/core/src/auth-extra.ts';
import { checkInBrowsers } from './browser-core.mjs';

/** The second step submitted with no code, or a short one, says what is missing and is no try; the whole code signs in. */
await checkInBrowsers({ approveSignUps: true, env: { VIGIL_LOCAL_AGENT: 'false' } }, async ({ browser, core }) => {
  const { cookie } = await core.as('ada', 'ada-password-1');
  const post = (path, body) =>
    fetch(core.url + path, { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(body) });
  const { secret } = await (await post('/auth/totp/enroll', { password: 'ada-password-1' })).json();
  assert.equal((await post('/auth/totp/confirm', { code: hotp(base32Decode(secret), totpStep()) })).status, 200);
  const page = await (await browser.newContext({ locale: 'en-GB', viewport: { width: 390, height: 844 } })).newPage();
  page.setDefaultTimeout(7500);
  const tries = [];
  page.on('request', (r) => r.url().endsWith('/auth/mfa/totp') && tries.push(r.postDataJSON().code));
  await page.goto(core.url);
  await page.getByLabel('Username').fill('ada');
  await page.getByLabel('Password', { exact: true }).fill('ada-password-1');
  await page.keyboard.press('Enter');
  const step = page.locator('[data-asked="code"]');
  const slots = step.locator('[data-slot=input-otp-slot]');
  await slots.first().waitFor();
  const submit = () => page.locator('[data-sign-in] button[type=submit]').click();
  await submit();
  await step.getByRole('alert').waitFor();
  assert.match(await step.getByRole('alert').innerText(), /six digits/);
  await slots.first().click();
  await page.keyboard.type('123');
  await step.getByRole('alert').waitFor({ state: 'detached' });
  await submit();
  await step.getByRole('alert').waitFor();
  assert.deepEqual(tries, [], 'nothing was sent to Core');
  for (let i = 0; i < 3; i++) await page.keyboard.press('Backspace');
  await slots.first().click();
  const code = hotp(base32Decode(secret), totpStep() + 1);
  await page.keyboard.type(code);
  await page.locator('[data-page-slot]').waitFor();
  assert.deepEqual(tries, [code]);
  console.log('ok a missing or short code is said and is no try, the whole one signs in');
});
