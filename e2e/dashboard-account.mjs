#!/usr/bin/env node
// Your account (/profile) against a running Core (e2e/README.md), signed in as admin / vigil-admin-pw, in Chromium
// on Core's own address (http://localhost:<port>: a passkey needs a host name, not an IP). It drives every function of
// the page: the name changed in place, a member's password changed, two-step sign-in set up with a code
// computed from its key, new recovery codes and turned off, a passkey added on a virtual authenticator, renamed and
// removed, an identity linked at a stand-in provider (packages/core/test/fake-idp.ts) and unlinked, API keys made (one
// limited to a server), turned off by Core and on again, and revoked, the theme, the sky, the colour and the language
// switched live, a Sign-in section's address, and sessions signed out one, all the others, and every one. Then each tab in English
// and German, light and dark, at 390, 1440 and 1920, with no console error, no failed request and no page wider than
// the window. Frames go to the folder given (default /tmp/vigil-shots/dash), named profile-<tab>-<lang>-<theme>-<w>.
//   VIGIL_DATA_DIR=/tmp/vigil-dash-profile node e2e/dashboard-account.mjs http://localhost:8491 [<out dir>]
// VIGIL_DATA_DIR is the Core's data folder: Core turns a key off only when it sits unused for the policy's days, so the
// script turns one off in its database, as Core would, to drive Turn on.
import { mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHmac } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from 'playwright-core';
import { startFakeIdp } from '../packages/core/test/fake-idp.ts';
import { germanLeaks } from './leak-words.mjs';

const core = process.argv[2] ?? 'http://localhost:8491';
const out = process.argv[3] ?? '/tmp/vigil-shots/dash';
const dataDir = process.env.VIGIL_DATA_DIR ?? '/tmp/vigil-dash-profile';
const USER = 'admin';
const PW = 'vigil-admin-pw';
mkdirSync(out, { recursive: true });
const failures = [];
const check = (ok, what) => {
  console.log(ok ? '  ok  ' : '  FAIL', what);
  if (!ok) failures.push(what);
};
const browser = await chromium.launch();

// ---------------------------------------------------------------- helpers
function base32(s) {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const ch of s.replace(/[\s=]+/g, '').toUpperCase()) {
    value = (value << 5) | A.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}
/** RFC 6238, HMAC-SHA1, six digits, computed here from the key the page shows */
function totp(secret, at = Date.now()) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const h = createHmac('sha1', base32(secret)).update(msg).digest();
  const o = h[19] & 0xf;
  const n = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 1_000_000).padStart(6, '0');
}

async function open({ lang = 'en', theme = 'light', width = 1440, height = 900, username = USER, password = PW } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, colorScheme: theme });
  await ctx.addInitScript(
    ([l, th]) => {
      try {
        localStorage.setItem('vigil:lang', l);
        localStorage.setItem('vigil:theme', th);
      } catch {}
    },
    [lang, theme],
  );
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));
  // a request the page left behind as it went to a provider is aborted, not failed
  page.on(
    'requestfailed',
    (r) =>
      !/\/ws$/.test(r.url()) && r.failure()?.errorText !== 'net::ERR_ABORTED' && errors.push(`failed ${r.url()} ${r.failure()?.errorText}`),
  );
  page.on('response', (r) => r.status() >= 400 && errors.push(`${r.status()} ${r.url()}`));
  const res = await ctx.request.post(`${core}/auth/login`, { data: { username, password } });
  if (!res.ok()) throw new Error(`sign-in refused: ${res.status()} ${await res.text()}`);
  await ctx.request.post(`${core}/api/v1/SetUserLanguage`, { data: { language: lang } });
  return { ctx, page, errors };
}
const api = (ctx, name, params = {}) => ctx.request.post(`${core}/api/v1/${name}`, { data: params }).then((r) => r.json());
const settle = (page, ms = 600) => page.waitForTimeout(ms);
const visit = async (page, path) => {
  await page.goto(`${core}${path}`);
  await page.waitForSelector('[data-tab-body]', { timeout: 15000 });
  await settle(page);
};
/** a toast with these words appears */
const toastSays = (page, words) =>
  page
    .locator('[data-slot=toast]', { hasText: words })
    .first()
    .waitFor({ timeout: 8000 })
    .then(() => true)
    .catch(() => false);
/** the dialog that asks for the password: fill it, press its button */
async function proveIt(page, password = PW) {
  const d = page.locator('[data-reauth]');
  await d.waitFor({ timeout: 5000 });
  await d.locator('input[type=password]').first().fill(password);
  await d.locator('button[type=submit]').click();
  await d.waitFor({ state: 'detached', timeout: 10000 }).catch(() => {});
}
/** the ask-first dialog: press its confirming button */
async function confirmAsk(page, words) {
  const d = page.getByRole('alertdialog');
  await d.waitFor({ timeout: 5000 });
  await d.getByRole('button', { name: words }).click();
  await d.waitFor({ state: 'detached', timeout: 5000 }).catch(() => {});
}
/** a frame of a step on the way (a dialog open, a state reached) */
const shot = (page, name) => page.screenshot({ path: join(out, `profile-flow-${name}.png`) });
const tabSelected = (page, name) =>
  page
    .getByRole('tab', { name, selected: true })
    .count()
    .then((n) => n === 1);

// ================================================================ the functions, in English on the light theme
{
  const { ctx, page, errors } = await open();
  const cdp = await ctx.newCDPSession(page);

  // ---------------------------------------------------------------- Profile: the name, changed in place
  await visit(page, '/profile');
  check(await tabSelected(page, 'Profile'), 'Profile is the first tab, without ?tab=');
  check((await page.locator('[data-role-chip]').textContent())?.includes('Super admin'), 'the header says the role');
  check((await page.locator('[data-two-step]').getAttribute('data-two-step')) === 'off', 'the header says two-step is off');
  await page.locator('[data-inline-edit]').first().click();
  await page.getByRole('textbox', { name: 'Username' }).fill('not a name!');
  check(await page.getByText('a–z, A–Z, digits').isVisible(), 'a name Core would refuse is said under the field');
  await shot(page, 'rename');
  await page.getByRole('textbox', { name: 'Username' }).fill('dp-admin');
  await page.keyboard.press('Enter');
  check(await toastSays(page, 'You are dp-admin now'), 'rename: says you are dp-admin now');
  await settle(page);
  check((await api(ctx, 'GetUser')).username === 'dp-admin', 'rename: Core has the new name');
  check(
    await page.locator('[data-page-slot], nav, aside').getByText('dp-admin').first().isVisible(),
    'rename: the account in the sidebar follows',
  );
  await page.locator('[data-inline-edit]').first().click();
  await page.getByRole('textbox', { name: 'Username' }).fill(USER);
  await page.getByRole('button', { name: 'Save' }).click();
  check(await toastSays(page, `You are ${USER} now`), 'rename: back to admin');
  await settle(page, 1200);
  await page.reload();
  await page.waitForSelector('[data-your-runs]', { timeout: 10000 }).catch(() => {});
  check((await page.locator('[data-your-runs] a').count()) > 0, 'what you ran and changed lists the renames');
  check(
    (await page.getByRole('link', { name: 'All activity' }).getAttribute('href')) === `/activity?q=${USER}`,
    'All activity goes to Activity, filtered to you',
  );

  // ---------------------------------------------------------------- Sign-in: the password, as a member who has one
  // (admin's own password holds its name, which the policy refuses for a new one: a member of the run's own changes hers)
  const MEMBER = { username: 'dp-member', password: 'Lantern-orbit-2026' };
  await api(ctx, 'CreateLocalUser', MEMBER);
  {
    const m = await open({ username: MEMBER.username, password: MEMBER.password });
    await visit(m.page, '/profile');
    check((await m.page.locator('[data-role-chip]').textContent())?.includes('Member'), 'a member: the header says Member');
    check(await m.page.getByText('nothing', { exact: true }).isVisible(), 'a member: may add nothing');
    await shot(m.page, 'member');
    await visit(m.page, '/profile?section=password');
    const form = m.page.locator('[data-password-form]');
    const pw = form.locator('input[type=password]');
    // Change password always acts: pressed with nothing typed, the form says what it wants
    check(!(await form.getByRole('button', { name: 'Change password' }).isDisabled()), 'password: the button is never disabled');
    await form.getByRole('button', { name: 'Change password' }).click();
    check(await form.getByText('Type your current password.').isVisible(), 'password: an empty press says what is missing');
    check(await form.getByText('Type the new password again.').isVisible(), 'password: and that the new one is wanted twice');
    await m.page.waitForTimeout(250);
    check(await pw.nth(0).evaluate((el) => el === document.activeElement), 'password: the first field that wants something has the focus');
    await pw.nth(0).fill(MEMBER.password);
    await pw.nth(1).fill('Harbor-quill-2027');
    await pw.nth(2).fill('Harbor-quill-2028');
    check(await form.getByText('The two do not match').isVisible(), 'password: a mismatch is said');
    await form.getByRole('button', { name: 'Change password' }).click();
    await m.page.waitForTimeout(250);
    check(
      await pw.nth(2).evaluate((el) => el === document.activeElement),
      'password: a press while they differ goes to the second field, nothing sent',
    );
    await pw.nth(2).fill('Harbor-quill-2027');
    await form.getByRole('button', { name: 'Change password' }).click();
    check(await toastSays(m.page, 'Password changed'), 'password: changed');
    const tryPw = async (p) => {
      const c = await browser.newContext();
      const ok = (await c.request.post(`${core}/auth/login`, { data: { username: MEMBER.username, password: p } })).ok();
      await c.close();
      return ok;
    };
    check(await tryPw('Harbor-quill-2027'), 'password: the new one signs in');
    check(!(await tryPw(MEMBER.password)), 'password: the old one does not');
    check(
      m.errors.length === 0,
      `a member's account with no console error or failed request${m.errors.length ? `: ${m.errors.join(' | ')}` : ''}`,
    );
    await m.ctx.close();
  }
  const member = (await api(ctx, 'ListUsers')).find((u) => u.username === MEMBER.username);
  if (member) await api(ctx, 'DeleteUser', { user: member.id });
  await visit(page, '/profile?tab=sign-in');

  // ---------------------------------------------------------------- two-step sign-in: set up, codes, turned off
  await page.locator('[data-totp=set-up]').click();
  await page.locator('[data-reauth]').waitFor({ timeout: 5000 });
  await settle(page, 400);
  await shot(page, 'reauth');
  await proveIt(page);
  await page.locator('[data-totp-setup]').waitFor({ timeout: 8000 });
  check(
    await page.locator('[data-totp-setup] [data-slot=qr-code], [data-totp-setup] svg').first().isVisible(),
    'two-step: the code to scan is drawn',
  );
  // the key, for typing by hand, unfolds under the code (Etro's totp-setup)
  await page
    .locator('[data-totp-setup]')
    .getByRole('button', { name: /Enter the key/ })
    .click();
  const secret = ((await page.locator('[data-slot=totp-setup-key] code').textContent()) ?? '').replace(/\s+/g, '');
  check(/^[A-Z2-7]{16,}$/.test(secret), 'two-step: its key is shown to type');
  await page.locator('[data-totp-setup]').scrollIntoViewIfNeeded();
  await shot(page, 'totp-setup');
  // a code computed from that key, typed into the six cells (a fresh step, so it is not one Core saw)
  if (Date.now() % 30_000 > 26_000) await page.waitForTimeout(30_000 - (Date.now() % 30_000) + 300);
  await page.locator('[data-totp-setup] [data-slot=input-otp-slot]').first().click();
  await page.keyboard.type(totp(secret), { delay: 40 });
  await page.locator('[data-recovery-codes]').waitFor({ timeout: 10000 });
  await settle(page, 1200);
  /** the codes as a screen reader hears them (each decodes into place) */
  const codesShown = () => page.locator('[data-slot=recovery-codes-list] li .sr-only').allTextContents();
  const codes = await codesShown();
  check(codes.length >= 8, `two-step: on as the code lands, with ${codes.length} recovery codes`);
  check(await page.getByText('Authenticator added').isVisible(), 'two-step: the setup says the authenticator is added');
  await page.locator('[data-recovery-codes]').scrollIntoViewIfNeeded();
  await shot(page, 'recovery-codes');
  const download = page.waitForEvent('download', { timeout: 5000 }).catch(() => null);
  await page.locator('[data-recovery-codes]').getByRole('button', { name: 'Download' }).click();
  const file = await download;
  check(file?.suggestedFilename() === 'vigil-recovery-codes.txt', 'two-step: the codes download as vigil-recovery-codes.txt');
  const text = file ? await readFile(await file.path(), 'utf8') : '';
  check(
    text.startsWith(`Vigil recovery codes for ${USER}`) && text.includes(codes[0]),
    'two-step: the file names whose codes they are and holds them',
  );
  // the codes' own Make new codes asks for the password first
  await page.locator('[data-recovery-codes]').getByRole('button', { name: 'Make new codes' }).click();
  await proveIt(page);
  await settle(page, 1500);
  const again = await codesShown();
  check(again.length >= 8 && again[0] !== codes[0], 'two-step: new codes from the codes themselves, after the password');
  const cont = page.locator('[data-recovery-codes]').getByRole('button', { name: 'Continue' });
  check(await cont.isDisabled(), 'two-step: going on waits for the tick that they are saved');
  await page.locator('[data-recovery-codes]').getByText('I saved these codes').click();
  await cont.click();
  await settle(page, 1000);
  check((await page.locator('[data-two-step]').getAttribute('data-two-step')) === 'on', 'two-step: the header says it is on');
  check((await api(ctx, 'GetUser')).totp_enabled === true, 'two-step: Core has it on');
  await page.locator('[data-totp=codes]').click();
  await page.locator('[data-reauth]').getByText('Or a code from your authenticator').waitFor({ timeout: 5000 });
  check(true, 'new recovery codes ask for the password or a code');
  await proveIt(page);
  await page.locator('[data-recovery-codes]').waitFor({ timeout: 8000 });
  await settle(page, 1200);
  const fresh = await codesShown();
  check(fresh.length >= 8 && fresh[0] !== again[0], 'two-step: new recovery codes, not the old ones');
  await page.locator('[data-recovery-codes]').getByText('I saved these codes').click();
  await page.locator('[data-recovery-codes]').getByRole('button', { name: 'Continue' }).click();
  await page.locator('[data-totp=off]').click();
  await proveIt(page);
  check(await toastSays(page, 'Two-step sign-in is off'), 'two-step: turned off');
  await settle(page, 800);
  check((await api(ctx, 'GetUser')).totp_enabled === false, 'two-step: Core has it off');

  // ---------------------------------------------------------------- passkeys: added, renamed, removed
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true },
  });
  await page.locator('[data-passkey=add]').click();
  const add = page.locator('[data-add-passkey]');
  await add.waitFor({ timeout: 5000 });
  check(true, 'passkey: Add a passkey opens its dialog');
  await add.getByRole('button', { name: 'Continue' }).click();
  check(await add.getByText('Type your password first.').isVisible(), 'passkey: Continue with no password says it is wanted first');
  await add.getByRole('textbox', { name: 'Name' }).fill('dp-laptop');
  await add.locator('input[type=password]').fill(PW);
  await shot(page, 'add-passkey');
  await add.getByRole('button', { name: 'Continue' }).click();
  check(await toastSays(page, 'Passkey added'), 'passkey: added through the browser');
  await settle(page, 800);
  const row = page.locator('[data-passkey-row]').first();
  check((await row.textContent())?.includes('dp-laptop'), 'passkey: listed by its name');
  await row.scrollIntoViewIfNeeded();
  await shot(page, 'passkey-listed');
  await row.locator('[data-inline-edit]').click();
  await row.getByRole('textbox', { name: 'Passkey name' }).fill('dp-desk');
  await page.keyboard.press('Enter');
  await settle(page, 800);
  check((await row.textContent())?.includes('dp-desk'), 'passkey: renamed in place');
  check((await page.locator('[data-ways-in]').textContent())?.includes('1 passkey'), 'how you sign in counts the passkey');
  await row.getByRole('button', { name: 'Remove' }).click();
  await proveIt(page);
  check(await toastSays(page, 'Passkey removed'), 'passkey: removed after the password');
  await settle(page, 800);
  check((await page.locator('[data-passkey-row]').count()) === 0, 'passkey: gone from the list');

  // ---------------------------------------------------------------- a sign-in provider: linked and unlinked
  const CLIENT = { client_id: 'dp-client', client_secret: 'dp-secret-0123456789' };
  const idp = await startFakeIdp({ ...CLIENT, redirect_uris: () => [`${core}/auth/sso/dp-idp/callback`] });
  idp.user = { sub: 'dp-sub-1', email: 'dp@example.com', preferred_username: 'dp-person', name: 'DP Person' };
  try {
    await api(ctx, 'CreateSignInProvider', {
      id: 'dp-idp',
      name: 'DP IdP',
      kind: 'oidc',
      issuer: idp.base,
      ...CLIENT,
      scopes: 'openid email profile',
      enabled: true,
    });
    await visit(page, '/profile?section=sign-in');
    check(await tabSelected(page, 'Sign-in'), '?section=sign-in opens the Sign-in tab');
    const offer = page.locator('[data-provider=dp-idp]');
    await offer.waitFor({ timeout: 8000 });
    await offer.getByRole('button', { name: 'Link' }).click();
    await proveIt(page);
    await page.waitForURL(/\/profile\?section=sign-in$/, { timeout: 15000 });
    check(await toastSays(page, 'Linked DP IdP'), 'link: back from the provider, the page says it is linked');
    const linked = page.locator('[data-identity=dp-idp]');
    await linked.waitFor({ timeout: 8000 });
    check((await linked.textContent())?.includes('dp-person'), 'link: the identity says who the provider says you are');
    await linked.scrollIntoViewIfNeeded();
    await shot(page, 'identity-linked');
    await linked.getByRole('button', { name: 'Unlink' }).click();
    await proveIt(page);
    check(await toastSays(page, 'Unlinked DP IdP'), 'unlink: after the password');
    await settle(page, 600);
    check((await page.locator('[data-identity=dp-idp]').count()) === 0, 'unlink: the identity is gone');
  } finally {
    await api(ctx, 'DeleteSignInProvider', { provider: 'dp-idp' });
    await idp.stop();
  }

  // ---------------------------------------------------------------- API keys: made, turned off and on, revoked
  await visit(page, '/profile?tab=keys');
  check(await tabSelected(page, 'API keys'), '?tab=keys opens API keys');
  await page.locator('[data-new-key]').click();
  const dlg = page.getByTestId('key-scope');
  await dlg.waitFor({ timeout: 5000 });
  await dlg.getByRole('textbox', { name: 'Name' }).fill('dp-key');
  await dlg.getByRole('radio', { name: 'View only' }).click();
  await dlg.locator('[data-dialog-main]').click();
  await page.locator('[data-made-key]').waitFor({ timeout: 8000 });
  const shownSecret = (await page.locator('[data-made-key] [data-secret]').textContent())?.trim() ?? '';
  check(shownSecret.length > 16, 'key: its secret is shown once');
  await shot(page, 'made-key');
  check((await page.getByText('dp-key is created').count()) > 0, 'key: the card says it is created');
  await page.getByRole('button', { name: 'Done' }).click();
  // a second one, limited to one server
  await page.locator('[data-new-key]').click();
  await dlg.waitFor({ timeout: 5000 });
  await dlg.getByRole('textbox', { name: 'Name' }).fill('dp-scoped');
  await dlg.getByRole('radio', { name: 'Only chosen ones' }).click();
  // the button never waits disabled (components/KeyScope.tsx): pressed with nothing chosen, it says so at the scope
  await dlg.locator('[data-dialog-main]').click();
  await settle(page, 300);
  check(
    (await dlg.locator('[data-scope-missing]').count()) === 1 && (await page.locator('[data-made-key]').count()) === 0,
    'key: nothing chosen yet, not made, and the scope says what is missing',
  );
  await dlg.getByRole('combobox', { name: 'Resources the key reaches' }).click();
  await page.getByRole('option').first().click();
  await page.keyboard.press('Escape');
  await settle(page, 300);
  await shot(page, 'key-dialog');
  await dlg.locator('[data-dialog-main]').click();
  await page.locator('[data-made-key]').waitFor({ timeout: 8000 });
  check((await page.getByText('View and operate on 1 resource').count()) === 1, 'key: the card says it reaches one resource');
  await page.getByRole('button', { name: 'Done' }).click();
  const keys = await api(ctx, 'ListApiKeys');
  const k1 = keys.find((k) => k.name === 'dp-key');
  check(k1?.access === 'View', 'key: Core has it, view only');
  check(keys.find((k) => k.name === 'dp-scoped')?.where?.resources?.length === 1, 'key: Core has the scoped one on one resource');
  // Core turns a key off when it sits unused; here, as Core would
  const db = new DatabaseSync(join(dataDir, 'vigil.db'));
  db.exec('PRAGMA busy_timeout = 5000');
  db.prepare("UPDATE api_keys SET disabled_at = ?, disabled_reason = 'idle' WHERE key = ?").run(Date.now(), k1.key);
  db.close();
  await visit(page, '/profile?tab=keys');
  const r1 = page.locator(`[data-key-row="${k1.key}"]`);
  check((await r1.textContent())?.includes('Turned off: unused too long'), 'key: turned off by Core, and why');
  await shot(page, 'key-off');
  await r1.locator('[data-key-on]').click();
  check(await toastSays(page, 'dp-key works again'), 'key: turned on again');
  await settle(page, 600);
  check((await r1.locator('[data-key-on]').count()) === 0, 'key: Turn on is gone');
  for (const name of ['dp-key', 'dp-scoped']) {
    const k = (await api(ctx, 'ListApiKeys')).find((x) => x.name === name);
    await page.locator(`[data-key-row="${k.key}"] [data-key-revoke]`).click();
    if (name === 'dp-key') {
      await page.getByRole('alertdialog').waitFor({ timeout: 5000 });
      await settle(page, 400);
      await shot(page, 'ask-revoke');
    }
    await confirmAsk(page, 'Revoke');
    check(await toastSays(page, `Revoked ${name}`), `key: ${name} revoked after asking`);
  }
  await settle(page, 600);
  check(!(await api(ctx, 'ListApiKeys')).some((k) => k.name.startsWith('dp-')), 'key: Core has none of them');
  check((await page.getByText('How to call with a key').count()) === 1, 'keys: how to call with one beside them');

  // ---------------------------------------------------------------- Appearance: theme, sky, colour, language live
  await visit(page, '/profile?tab=appearance');
  check(await tabSelected(page, 'Appearance'), '?tab=appearance opens the Appearance tab');
  await page.getByRole('radio', { name: 'Dark' }).click();
  await settle(page, 900);
  check(await page.evaluate(() => document.documentElement.classList.contains('dark')), 'theme: dark worn at once');
  // the account menu shares the choice (theme.ts themeChoice): it says Dark too, without a reload
  await page.getByRole('button', { name: 'Your account' }).click();
  const menuTheme = page.getByRole('dialog').getByRole('radio', { name: 'Dark' });
  check((await menuTheme.getAttribute('aria-checked')) === 'true', 'theme: the account menu says Dark at once');
  await page.keyboard.press('Escape');
  await settle(page, 400);
  await page.getByRole('radio', { name: 'Light' }).click();
  await settle(page, 900);
  check(!(await page.evaluate(() => document.documentElement.classList.contains('dark'))), 'theme: light again');
  const skyDrawn = () =>
    page
      .locator('.sky[data-sky]')
      .count()
      .then((n) => n > 0);
  check(await skyDrawn(), 'night sky: drawn behind the pages');
  await page.locator('[data-sky-switch]').click();
  await settle(page, 1800);
  check((await page.evaluate(() => localStorage.getItem('vigil:sky'))) === 'off', 'night sky: off, kept in this browser');
  check(!(await skyDrawn()), 'night sky: gone from behind the pages');
  await page.locator('[data-sky-switch]').click();
  await settle(page, 1200);
  check((await page.evaluate(() => localStorage.getItem('vigil:sky'))) === 'on', 'night sky: on again');
  check(await skyDrawn(), 'night sky: back behind the pages');
  await page.locator('[data-palette-choice=crimson]').click();
  await page.locator('[data-palette-choice=crimson]').press('ArrowRight');
  check((await page.locator('[data-palette-choice=jade]:focus').count()) === 1, 'colour: arrow moves focus to Jade');
  check((await page.locator('[data-palette-choice][tabindex="0"]').count()) === 1, 'colour: a single tab stop');
  check((await page.locator('[data-palette-choice=jade]').getAttribute('aria-checked')) === 'true', 'colour: Jade chosen');
  check((await page.getByText('Using Jade').count()) === 1, 'colour: the card says which is worn');
  await settle(page, 1500);
  check((await page.evaluate(() => document.documentElement.getAttribute('data-palette'))) === 'jade', 'colour: the whole app wears Jade');
  check((await (await ctx.request.get(`${core}/auth/me`)).json()).user?.appearance?.scheme === 'jade', 'colour: kept on the account');
  await page.locator('[data-palette-choice=current]').click();
  await settle(page, 1200);
  await page.getByRole('radio', { name: 'Deutsch' }).click();
  await page.getByRole('tab', { name: 'Darstellung' }).waitFor({ timeout: 5000 });
  check(await page.getByRole('tab', { name: 'Anmeldung' }).isVisible(), 'language: the page speaks German at once');
  await page.getByRole('radio', { name: 'English' }).click();
  await page.getByRole('tab', { name: 'Appearance' }).waitFor({ timeout: 5000 });
  check(true, 'language: English again');

  // ---------------------------------------------------------------- a section's address, and the way back from a provider
  for (const [path, tab, section] of [
    ['/profile?section=two-step', 'Sign-in', 'profile-two-step'],
    ['/profile?section=passkeys', 'Sign-in', 'profile-passkeys'],
    ['/profile?section=password', 'Sign-in', 'profile-password'],
    ['/profile?tab=keys', 'API keys'],
  ]) {
    await visit(page, path);
    await settle(page, 600);
    let inView = true;
    if (section)
      inView = await page.evaluate((id) => {
        const r = document.getElementById(id)?.getBoundingClientRect();
        // its head in view (the last section may sit low: the page cannot scroll past its end)
        return !!r && r.top >= 0 && r.top < window.innerHeight - 120;
      }, section);
    check((await tabSelected(page, tab)) && inView, `${path} opens ${tab}${section ? ` at #${section}` : ''}`);
  }
  await visit(page, '/profile?link_error=No%20account&link_code=err.sso.notLinked&link_params=%7B%22provider%22%3A%22X%22%7D');
  check(await toastSays(page, 'That account was not linked'), 'a refused link is said, in Core’s words');
  check(page.url().endsWith('/profile?section=sign-in'), 'the address is cleaned to the providers');
  // the ways in lead to their sections
  await page.locator('[data-ways-in] button').nth(1).click();
  await settle(page, 900);
  check(page.url().includes('section=two-step'), 'how you sign in: a way leads to its section');

  // ---------------------------------------------------------------- Sessions: one, all the others, every one
  const other = await browser.newContext();
  const login = async (c) => (await c.request.post(`${core}/auth/login`, { data: { username: USER, password: PW } })).ok();
  const signedIn = async (c) => !!(await (await c.request.get(`${core}/auth/me`)).json().catch(() => ({}))).user;
  await login(other);
  await visit(page, '/profile?tab=sessions');
  const rows = page.locator('[data-session]');
  check((await rows.count()) >= 2, 'sessions: this one and the other are listed');
  check((await rows.first().textContent())?.includes('This one'), 'sessions: this one first, marked');
  await rows.nth(1).getByRole('button', { name: 'Sign out', exact: true }).click();
  check(await toastSays(page, 'Signed out'), 'sessions: one signed out');
  check(!(await signedIn(other)), 'sessions: the other browser is signed out');
  await login(other);
  await page.reload();
  await page.getByRole('button', { name: 'Sign out everywhere else' }).click();
  await confirmAsk(page, 'Sign out');
  await settle(page, 800);
  check(!(await signedIn(other)), 'sessions: every other one signed out after asking');
  check(await signedIn(ctx), 'sessions: this one stays');
  await other.close();
  check(
    errors.length === 0,
    `the functions ran with no console error or failed request${errors.length ? `: ${errors.slice(0, 6).join(' | ')}` : ''}`,
  );
  await page.getByRole('button', { name: 'Sign out everywhere', exact: true }).click();
  await confirmAsk(page, 'Sign out');
  await page.waitForURL(`${core}/`, { timeout: 10000 }).catch(() => {});
  await settle(page, 800);
  check(!(await signedIn(ctx)), 'sessions: signed out everywhere, this one too');
  await ctx.close();
}

// ================================================================ every tab, in both languages, both themes, three widths
const TABS = [
  ['profile', ''],
  ['sign-in', '?tab=sign-in'],
  ['sessions', '?tab=sessions'],
  ['keys', '?tab=keys'],
  ['appearance', '?tab=appearance'],
];
const WORDS = {
  en: ['Profile', 'Sign-in', 'Sessions', 'API keys', 'Appearance'],
  de: ['Profil', 'Anmeldung', 'Sitzungen', 'API-Keys', 'Darstellung'],
};
// every language, theme and width (12 frames a tab)
const MATRIX = ['en', 'de'].flatMap((lang) => ['light', 'dark'].flatMap((theme) => [390, 1440, 1920].map((width) => [lang, theme, width])));
for (const [lang, theme, width] of MATRIX) {
  const { ctx, page, errors } = await open({ lang, theme, width, height: width === 390 ? 844 : width === 1920 ? 1080 : 900 });
  for (const [i, [tab, q]] of TABS.entries()) {
    await visit(page, `/profile${q}`);
    await settle(page, 700);
    if (i === 0)
      check(await page.getByRole('tab', { name: WORDS[lang][0], selected: true }).isVisible(), `${lang}: the tabs speak ${lang}`);
    check(await tabSelected(page, WORDS[lang][i]), `${lang} ${theme} ${width}: ${tab} drawn`);
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    check(wide <= 0, `${lang} ${theme} ${width}: ${tab} is no wider than the window`);
    await page.screenshot({ path: join(out, `profile-${tab}-${lang}-${theme}-${width}.png`) });
    // the German page holds no English a person reads (e2e/leak-words.mjs, the logic of e2e/i18n-leaks.mjs)
    if (lang === 'de' && width === 1440) {
      const leaks = await germanLeaks(page, { names: [USER, 'dp-laptop', 'dp-key', 'dp-scoped'] });
      check(!leaks.length, `de ${theme}: ${tab} has no English${leaks.length ? `: ${leaks.map((l) => l.line).join(' | ')}` : ''}`);
    }
  }
  check(
    errors.length === 0,
    `${lang} ${theme} ${width}: no console error or failed request${errors.length ? `: ${errors.slice(0, 6).join(' | ')}` : ''}`,
  );
  await ctx.close();
}

// the account speaks English again, as it did before
{
  const { ctx } = await open();
  await ctx.close();
}
await browser.close();
console.log(failures.length ? `\n${failures.length} failed` : '\nevery check passed');
process.exit(failures.length ? 1 : 0);
