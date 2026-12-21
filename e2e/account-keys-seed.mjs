#!/usr/bin/env node
// A passkey and a security key on the admin's account, for the docs' screenshot of Your account › Sign-in
// (docs/site/scripts/app-shots.mjs: account-sign-in). Both are made by Chromium's virtual authenticator (CDP:
// WebAuthn.addVirtualAuthenticator), so no hardware is needed: "MacBook", a passkey its device syncs, added with
// "Add a passkey"; "Key on my keyring", a U2F key, added with "Add a security key". Idempotent.
//   node e2e/account-keys-seed.mjs [core=http://localhost:8460] --state /tmp/keys-session.json
//   UX_STATE=/tmp/keys-session.json node docs/site/scripts/app-shots.mjs [core] account-sign-in
//   node e2e/account-keys-seed.mjs [core] --state /tmp/keys-session.json --clean          removes the two again
// Core on http://localhost:<port> with VIGIL_PUBLIC_URL the same (a passkey needs a host name, not an IP address).
// Sign-in: UX_USER / UX_PASS (admin / vigil-admin-pw). --state keeps the browser's session in a file, and is how anyone
// gets in afterwards: once the account has a key, its password alone no longer signs in, and the virtual authenticator
// that holds the keys is gone with this script. So keep the file until --clean has run with it, take the frame with it
// (UX_STATE), and take the other frames first: an account with a key is asked for it in the break-glass dialog too, and
// its other sessions end when its keys change.
import { existsSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { signInPage } from './sign-in-form.mjs';

const base = process.argv[2]?.startsWith('http') ? process.argv[2] : 'http://localhost:8460';
const clean = process.argv.includes('--clean');
const stateFile = process.argv.includes('--state') ? process.argv[process.argv.indexOf('--state') + 1] : undefined;
if (!stateFile) throw new Error('usage: node e2e/account-keys-seed.mjs [core] --state <file> [--clean]');
const user = process.env.UX_USER ?? 'admin';
const pass = process.env.UX_PASS ?? 'vigil-admin-pw';
const PASSKEY = 'MacBook';
const SECURITY_KEY = 'Key on my keyring';

const browser = await chromium.launch();
try {
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    serviceWorkers: 'block',
    storageState: existsSync(stateFile) ? stateFile : undefined,
  });
  await ctx.addInitScript(() => {
    try {
      localStorage.setItem('vigil:lang', 'en');
    } catch {}
  });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  const plug = async (options) =>
    (await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { automaticPresenceSimulation: true, ...options } })).authenticatorId;
  const unplug = (authenticatorId) => cdp.send('WebAuthn.removeVirtualAuthenticator', { authenticatorId });
  await page.goto(base);
  await signInPage(page, user, pass);
  await page.goto(`${base}/profile?tab=sign-in`);
  const row = (name) => page.locator('[data-passkey-row]').filter({ hasText: name });
  await page.locator('[data-passkey=add]').waitFor({ timeout: 20000 });

  if (clean) {
    for (const name of [PASSKEY, SECURITY_KEY]) {
      if (!(await row(name).count())) continue;
      await row(name).getByRole('button', { name: 'Remove' }).click();
      const d = page.getByRole('dialog').last();
      await d.locator('input[type=password]').fill(pass);
      await d.getByRole('button').last().click();
      await row(name).waitFor({ state: 'detached', timeout: 15000 });
    }
    console.log('removed');
  } else {
    /** "Add a …": named, confirmed with the password, made by the (virtual) authenticator plugged in */
    const add = async (kind, name) => {
      if (await row(name).count()) return;
      await page.locator(kind === 'security_key' ? '[data-passkey=add-security-key]' : '[data-passkey=add]').click();
      const d = page.locator(`[data-add-passkey=${kind}]`);
      await d.waitFor({ timeout: 8000 });
      await d.getByRole('textbox', { name: 'Name' }).fill(name);
      await d.locator('input[type=password]').fill(pass);
      await d.getByRole('button', { name: 'Continue' }).click();
      await row(name).waitFor({ timeout: 15000 });
    };
    const laptop = await plug({
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      defaultBackupEligibility: true,
      defaultBackupState: true,
    });
    await add('passkey', PASSKEY);
    await unplug(laptop);
    await plug({ protocol: 'u2f', transport: 'usb', hasResidentKey: false, hasUserVerification: false, isUserVerified: false });
    await add('security_key', SECURITY_KEY);
    console.log(`seeded ${PASSKEY} (a passkey) and ${SECURITY_KEY} (a security key) on ${user}`);
  }
  // the session this browser carries on with (a change to the keys gives the browser that made it a new one)
  await ctx.storageState({ path: stateFile });
} finally {
  await browser.close();
}
