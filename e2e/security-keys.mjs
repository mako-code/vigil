#!/usr/bin/env node
// Security keys beside passkeys, in a real browser with Chromium's virtual authenticator (CDP: WebAuthn.enable,
// addVirtualAuthenticator), so no hardware is needed:
//
//   1. a U2F key (protocol u2f, USB, no stored credential, no user verification) is added with "Add a security key":
//      the dialog says it does not sign in on its own, the list says what it is and that it stays on one device; it
//      is then the second step after the password, and a proof ("Use a passkey or security key") in place of the
//      password where Vigil asks to confirm it is you;
//   2. a CTAP2 key (a stored credential, user verification) is added with "Add a passkey" and signs in on its own;
//   3. the security policy's three choices of what counts: who passes and who is sent to the screen that sets a second
//      step up (someone with an authenticator app only, someone with a key, someone with a synced passkey), what that
//      screen offers, and what the policy page says under the choice before anything is saved;
//   4. the same choice held at sign-in: someone with an authenticator app, a security key and a synced passkey signs
//      in under each choice. Under any second step the page asks for the code and takes it; under the two stronger
//      ones it asks for the key, offers no code field, Core refuses a right code and (for a key bound to one device)
//      leaves the synced passkey out of what the browser is offered; a recovery code signs in, once; the policy page
//      says how many people will need their key;
//   5. break-glass asks that person, made an admin, for everything the account has: the password and the key together
//      where the policy asks for the key (no code field, a right code and a recovery code refused by Core), and the
//      password with a code or a touch of the key under any second step.
//
//   node e2e/security-keys.mjs [base]
//
// Core on http://localhost:<port> (a passkey needs a host name, not an IP address) with VIGIL_PUBLIC_URL the same,
// signed in as admin / vigil-admin-pw (ADMIN, ADMIN_PASSWORD). It makes four people (sk-ada, sk-bo, sk-cy, sk-dee), a
// group and a policy of its own, and takes them all away again at the end. Frames go to e2e/.artifacts/security-keys.
import { createHmac } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { sendSignIn, SIGN_IN, WINDOW } from './sign-in-form.mjs';

const base = (process.argv[2] ?? 'http://localhost:8460').replace(/\/$/, '');
const out = join(fileURLToPath(new URL('.', import.meta.url)), '.artifacts', 'security-keys');
mkdirSync(out, { recursive: true });
// (a password never holds its account's name: the policy as shipped refuses one that does)
const PW = (name) => `Harbour-${name.length}${name.charCodeAt(3)}-lantern-41`;
const PEOPLE = ['sk-ada', 'sk-bo', 'sk-cy'];
// (and one more for the last part: an authenticator app and a key, under each choice)
const EVERYONE = [...PEOPLE, 'sk-dee'];
const GROUP = 'sk-crew';

// ---------------------------------------------------------------- the admin's hand (the API, as the page calls it)
const signedIn = async (username, password) => {
  const r = await fetch(`${base}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  return (r.headers.getSetCookie()[0] ?? '').split(';')[0];
};
const adminCookie = await signedIn(process.env.ADMIN ?? 'admin', process.env.ADMIN_PASSWORD ?? 'vigil-admin-pw');
const admin = async (name, params = {}) => {
  const r = await fetch(`${base}/api/v1/${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: adminCookie, origin: base },
    body: JSON.stringify(params),
  });
  const data = await r.json().catch(() => null);
  if (!r.ok) throw new Error(`${name} ${r.status}: ${data?.error}`);
  return data;
};
const b32 = (s) => {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0;
  let v = 0;
  const o = [];
  for (const c of s.replace(/\s/g, '')) {
    v = (v << 5) | A.indexOf(c);
    bits += 5;
    if (bits >= 8) o.push((v >>> (bits -= 8)) & 255);
  }
  return Buffer.from(o);
};
const totp = (secret, step = Math.floor(Date.now() / 30000)) => {
  const m = Buffer.alloc(8);
  m.writeBigUInt64BE(BigInt(step));
  const h = createHmac('sha1', secret).update(m).digest();
  const o = h[19] & 15;
  return String((((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1e6).padStart(6, '0');
};
async function clean() {
  await admin('UpdateSecurityPolicy', { policy: { two_step: { required: 'off', counts: 'any' } } }).catch(() => {});
  const users = await admin('ListUsers');
  for (const u of users.filter((x) => EVERYONE.includes(x.username))) await admin('DeleteUser', { user: u.id }).catch(() => {});
  const groups = await admin('ListUserGroups').catch(() => []);
  for (const g of groups.filter((x) => x.name === GROUP)) await admin('DeleteUserGroup', { user_group: g.id }).catch(() => {});
}
await clean();
for (const name of EVERYONE) await admin('CreateLocalUser', { username: name, password: PW(name) });

// ---------------------------------------------------------------- a browser for each person
const browser = await chromium.launch();
let failed = 0;
const errors = [];
const check = (ok, what) => {
  console.log(ok ? 'ok  ' : 'FAIL', what);
  if (!ok) failed++;
};
async function open(name) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
  await ctx.addInitScript(() => {
    try {
      localStorage.setItem('vigil:lang', 'en');
    } catch {}
  });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`${name}: ${e.message}`));
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  const key = async (options) => (await cdp.send('WebAuthn.addVirtualAuthenticator', { options })).authenticatorId;
  const unplug = (authenticatorId) => cdp.send('WebAuthn.removeVirtualAuthenticator', { authenticatorId });
  const signIn = async () => {
    await page.goto(base);
    await sendSignIn(page, name, PW(name));
  };
  const signOut = async () => {
    await page.evaluate(() => fetch('/auth/logout', { method: 'POST' }));
    await page.goto(base);
    await page.waitForSelector(SIGN_IN);
  };
  /** the person's own call, with their session (as their page makes it) */
  const call = async (path, body = {}) => {
    const r = await ctx.request.post(`${base}${path}`, { data: body, headers: { origin: base } });
    return { status: r.status(), data: await r.json().catch(() => null) };
  };
  const me = async () => (await (await ctx.request.get(`${base}/auth/me`)).json()).user;
  const keys = async () => (await ctx.request.get(`${base}/auth/passkeys`)).json();
  /** "Add a …" on Your account › Sign-in: named, proven with the password, made by the (virtual) authenticator */
  const add = async (kind, label) => {
    await page.goto(`${base}/profile?tab=sign-in`);
    await page.locator(kind === 'security_key' ? '[data-passkey=add-security-key]' : '[data-passkey=add]').click();
    const d = page.locator(`[data-add-passkey=${kind}]`);
    await d.waitFor({ timeout: 8000 });
    const said = await d.innerText();
    await d.getByRole('textbox', { name: 'Name' }).fill(label);
    await d.locator('input[type=password]').fill(PW(name));
    await d.getByRole('button', { name: 'Continue' }).click();
    await page.locator('[data-passkey-row]').filter({ hasText: label }).waitFor({ timeout: 15000 });
    return said;
  };
  return { ctx, page, key, unplug, signIn, signOut, call, me, keys, add };
}
const shot = (page, name) => page.screenshot({ path: join(out, `${name}.png`) });

try {
  // ================================================================ 1. a U2F key, added as a security key
  const ada = await open('sk-ada');
  const u2f = await ada.key({
    protocol: 'u2f',
    transport: 'usb',
    hasResidentKey: false,
    hasUserVerification: false,
    isUserVerified: false,
    automaticPresenceSimulation: true,
  });
  await ada.signIn();
  await ada.page.waitForSelector(WINDOW, { timeout: 20000 });
  const said = await ada.add('security_key', 'Blue key');
  check(
    /second step after your password and does not sign in on its own/.test(said),
    'the dialog says a security key does not sign in on its own',
  );
  check(/added as a passkey instead/.test(said), 'and that a key with a PIN can be added as a passkey instead');
  const row = ada.page.locator('[data-passkey-row]').filter({ hasText: 'Blue key' });
  check((await row.getAttribute('data-key-kind')) === 'security_key', 'the list marks it a security key');
  const facts = await row.innerText();
  check(
    /security key, second step only/.test(facts) && /stays on one device/.test(facts),
    `its line says what it is and where it lives (${facts.replace(/\n/g, ' | ')})`,
  );
  await shot(ada.page, 'security-key-listed');
  let list = await ada.keys();
  check(
    list.length === 1 && list[0].kind === 'security_key' && list[0].device_type === 'singleDevice',
    'Core kept its kind and that it is bound to one device',
  );
  check(JSON.stringify(list[0].transports) === '["usb"]', `and how it talks (${JSON.stringify(list[0].transports)})`);
  // the "Two-step sign-in" card says what is true: a security key and no authenticator app is two-step sign-in (never
  // "Off" and "Your password alone signs you in", while the sign-in asks for the key)
  const card = ada.page.locator('#profile-two-step');
  const chip = card.locator('[data-two-step-card]');
  await ada.page.locator('#profile-two-step [data-two-step-card=on]').waitFor({ timeout: 10000 });
  check(
    (await chip.getAttribute('data-two-step-asks')) === 'security_key' && (await chip.innerText()).trim() === 'On',
    `the Two-step sign-in card says On with a security key alone (${await chip.innerText()})`,
  );
  check(
    (await card.locator('[data-two-step-is]').innerText()).trim() === 'Your security key is your second step',
    `and that the security key is the second step (${await card.locator('[data-two-step-is]').innerText()})`,
  );
  check(!/Your password alone signs you in/.test(await card.innerText()), 'it no longer says the password alone signs in');
  check((await ada.page.locator('[data-two-step]').getAttribute('data-two-step')) === 'on', 'the header’s chip says two-step is on');
  check(
    (await card.locator('[data-totp=set-up]').innerText()).trim() === 'Add an authenticator app',
    'the card’s button adds an authenticator app beside the key',
  );
  check((await card.locator('[data-two-step-policy]').count()) === 0, 'no policy names ada yet: the card says nothing of one');
  await shot(ada.page, 'card-security-key-only');

  // the second step after the password
  await ada.signOut();
  await sendSignIn(ada.page, 'sk-ada', PW('sk-ada'));
  await ada.page.getByRole('button', { name: 'Use your key', exact: true }).click({ timeout: 10000 });
  await ada.page.waitForSelector(WINDOW, { timeout: 20000 });
  check(true, 'the password, then a touch of the security key, signs in');
  const sessions = await ada.call('/api/v1/ListMySessions');
  check(
    sessions.data?.some((s) => s.method === 'password' && s.second_factor === 'passkey'),
    'the session says password, then the key',
  );
  // it does not sign in on its own: the sign-in page's passkey button finds nothing on a key that stored nothing
  // (Core refuses it too, whatever the key can do: packages/core/test/security-keys.test.ts)

  // a proof: where Vigil asks to confirm it is you, a touch in place of the password
  await ada.page.goto(`${base}/profile?tab=sign-in`);
  await ada.page.locator('[data-totp=set-up]').click();
  const proof = ada.page.locator('[data-reauth]');
  await proof.waitFor({ timeout: 8000 });
  check((await proof.locator('input[type=password]').count()) === 1, 'the proof dialog still asks for the password');
  await shot(ada.page, 'proof-with-a-key');
  await proof.locator('[data-proof=key]').click();
  await ada.page.locator('[data-totp-setup]').waitFor({ timeout: 15000 });
  check(true, 'and takes a touch of the security key in its place: the authenticator setup opens with no password typed');
  await ada.page.locator('[data-totp-setup]').getByRole('button', { name: 'Cancel' }).click();

  // ================================================================ 2. a CTAP2 key, added as a passkey
  await ada.unplug(u2f);
  await ada.key({
    protocol: 'ctap2',
    transport: 'usb',
    hasResidentKey: true,
    hasUserVerification: true,
    isUserVerified: true,
    automaticPresenceSimulation: true,
  });
  await ada.add('passkey', 'PIN key');
  const pk = ada.page.locator('[data-passkey-row]').filter({ hasText: 'PIN key' });
  check((await pk.getAttribute('data-key-kind')) === 'passkey', 'the key with a PIN, added as a passkey, is listed as a passkey');
  list = await ada.keys();
  check(list.find((k) => k.name === 'PIN key')?.device_type === 'singleDevice', 'bound to one device, as the key said');
  await shot(ada.page, 'both-listed');
  await ada.signOut();
  // the username field offers passkeys (conditional UI): the authenticator may answer it at once
  await ada.page.waitForTimeout(1500);
  if (!(await ada.page.locator(WINDOW).count())) await ada.page.locator('[data-sign-in-passkey]').click();
  await ada.page.waitForSelector(WINDOW, { timeout: 20000 });
  const alone = (await ada.call('/api/v1/ListMySessions')).data ?? [];
  check(
    alone.some((s) => s.method === 'passkey'),
    'the passkey signs in on its own: no username, no password',
  );

  // ================================================================ 3. what counts, by the policy's three choices
  // bo has an authenticator app and nothing else; cy a passkey that syncs (backup eligible, backed up)
  const bo = await open('sk-bo');
  await bo.signIn();
  await bo.page.waitForSelector(WINDOW, { timeout: 20000 });
  const enrol = await bo.call('/auth/totp/enroll', { password: PW('sk-bo') });
  if (Date.now() % 30_000 > 26_000) await bo.page.waitForTimeout(30_000 - (Date.now() % 30_000) + 300);
  const on = await bo.call('/auth/totp/confirm', { code: totp(b32(enrol.data.secret)) });
  check(on.status === 200, 'bo turned on an authenticator app');
  const cy = await open('sk-cy');
  await cy.key({
    protocol: 'ctap2',
    transport: 'internal',
    hasResidentKey: true,
    hasUserVerification: true,
    isUserVerified: true,
    automaticPresenceSimulation: true,
    defaultBackupEligibility: true,
    defaultBackupState: true,
  });
  await cy.signIn();
  await cy.page.waitForSelector(WINDOW, { timeout: 20000 });
  await cy.add('passkey', 'Synced phone');
  const synced = (await cy.keys())[0];
  check(synced.device_type === 'multiDevice', `cy's passkey is a synced one, and its line says so (${synced.device_type})`);
  check(
    /synced between your devices/.test(await cy.page.locator('[data-passkey-row]').first().innerText()),
    'the list says it is synced between devices',
  );

  const users = await admin('ListUsers');
  const group = await admin('CreateUserGroup', { name: GROUP });
  await admin('SetUsersInUserGroup', { user_group: group.id, users: PEOPLE });
  const setPolicy = (counts) =>
    admin('UpdateSecurityPolicy', { policy: { two_step: { required: 'groups', groups: [group.id], grace_days: 0, counts } } });
  const who = async () => {
    const out = {};
    for (const [name, p] of [
      ['ada', ada],
      ['bo', bo],
      ['cy', cy],
    ])
      out[name] = (await p.me()).restricted ? 'enrol' : 'in';
    return JSON.stringify(out);
  };
  const ok2fa = async () =>
    JSON.stringify(
      Object.fromEntries(
        (await admin('ListUsers')).filter((u) => PEOPLE.includes(u.username)).map((u) => [u.username.slice(3), u.two_step_ok]),
      ),
    );
  check(users.filter((u) => PEOPLE.includes(u.username)).length === 3, 'three people, in one group the policy names');

  await setPolicy('any');
  check((await who()) === '{"ada":"in","bo":"in","cy":"in"}', `any second step: everyone passes (${await who()})`);
  await setPolicy('phishing_resistant');
  check(
    (await who()) === '{"ada":"in","bo":"enrol","cy":"in"}',
    `a passkey or a security key: the authenticator app alone does not count (${await who()})`,
  );
  check((await ok2fa()) === '{"ada":true,"bo":false,"cy":true}', `Core says whose second step counts for the policy (${await ok2fa()})`);
  // bo's own answer, before the enrol screen takes the window: on with the app, and a key still missing
  const boOwn = (await bo.me()).two_step;
  check(
    JSON.stringify([boOwn.has, boOwn.asks, boOwn.missing, boOwn.counts]) === '[["totp"],["totp"],true,"phishing_resistant"]',
    `bo's account says: an app is the second step, and a passkey or security key is missing (${JSON.stringify(boOwn)})`,
  );
  // bo's window is now the one screen that sets a second step up: it says what is asked and offers only what counts
  await bo.page.goto(base);
  const gate = bo.page.locator('[data-enrol-gate]');
  await gate.waitFor({ timeout: 15000 });
  check(
    (await gate.locator('[data-enrol-counts]').getAttribute('data-enrol-counts')) === 'phishing_resistant',
    'bo is asked to set a second step up',
  );
  check(/asks for a passkey or a security key/.test(await gate.innerText()), 'the screen says a passkey or a security key is asked');
  check((await gate.locator('[data-enrol=totp]').count()) === 0, 'it does not offer an authenticator app, which would not count');
  check(
    (await gate.locator('[data-enrol=security-key]').count()) === 1 && (await gate.locator('[data-enrol=passkey]').count()) === 1,
    'it offers a security key and a passkey',
  );
  await shot(bo.page, 'enrol-a-key');
  // bo adds a security key there, and the window opens
  await bo.key({
    protocol: 'u2f',
    transport: 'usb',
    hasResidentKey: false,
    hasUserVerification: false,
    isUserVerified: false,
    automaticPresenceSimulation: true,
  });
  await gate.locator('[data-enrol=security-key]').click();
  const d = bo.page.getByRole('dialog');
  await d.getByRole('textbox', { name: 'Name' }).fill('Desk key');
  await d.locator('input[type=password]').fill(PW('sk-bo'));
  await d.getByRole('button', { name: 'Continue' }).click();
  await bo.page.waitForSelector(WINDOW, { timeout: 20000 });
  check(true, 'with a security key added on that screen, Vigil opens for bo');

  await setPolicy('device_bound');
  check(
    (await who()) === '{"ada":"in","bo":"in","cy":"enrol"}',
    `a key bound to one device: the synced passkey does not count (${await who()})`,
  );
  await cy.page.goto(base);
  await cy.page.locator('[data-enrol-gate] [data-enrol-counts=device_bound]').waitFor({ timeout: 15000 });
  check(
    /stays on one device/.test(await cy.page.locator('[data-enrol-gate]').innerText()),
    'cy is asked for a key that stays on one device',
  );
  await shot(cy.page, 'enrol-a-device-bound-key');

  // the policy page says, under the choice and before a save, what it means and how many of the people named have it
  const boss = await browser.newContext({ viewport: { width: 1440, height: 1100 } });
  await boss.addInitScript(() => {
    try {
      localStorage.setItem('vigil:lang', 'en');
    } catch {}
  });
  await boss.addCookies([{ name: adminCookie.split('=')[0], value: adminCookie.slice(adminCookie.indexOf('=') + 1), url: base }]);
  const pp = await boss.newPage();
  pp.on('pageerror', (e) => errors.push(`admin: ${e.message}`));
  await pp.goto(`${base}/settings/security`);
  const counts = pp.locator('[data-two-step-counts]');
  await counts.waitFor({ timeout: 20000 });
  check((await counts.getAttribute('data-two-step-counts')) === 'device_bound', 'the policy page shows the choice in force');
  await pp.locator('[data-two-step-meets]').waitFor({ timeout: 10000 });
  const line = await counts.innerText();
  const meets = await pp.locator('[data-two-step-meets]').innerText();
  check(/2 people it names already have one \(3 named\)/.test(meets), `and how many of the people named meet it (${meets})`);
  check(/A passkey synced between devices does not count/.test(line), 'and what the choice means');
  await shot(pp, 'policy-what-counts');
  // the users list says the same answer: on for everyone with a second step (pointing at it says which), and
  // "Two-step due" beside the one whose second step does not count for the policy
  await pp.goto(`${base}/settings/users`);
  await pp.locator('[data-user-two-step]').first().waitFor({ timeout: 20000 });
  const listed = {};
  for (const name of PEOPLE) {
    const tr = pp.locator('tr[data-row-id]').filter({ has: pp.getByRole('link', { name, exact: true }) });
    const cell = tr.locator('[data-user-two-step]');
    listed[name.slice(3)] = [
      await cell.getAttribute('data-user-two-step'),
      (await cell.innerText()).trim(),
      /Two-step due/.test(await tr.innerText()),
    ];
  }
  check(
    JSON.stringify(listed) ===
      JSON.stringify({
        ada: ['passkey_security_key', 'On', false],
        bo: ['totp_security_key', 'On', false],
        cy: ['passkey', 'On', true],
      }),
    `the users list: on for all three, each with what they have, and only cy due (${JSON.stringify(listed)})`,
  );
  check(
    /a passkey/.test(
      (await pp.locator('tr[data-row-id]').filter({ hasText: 'sk-cy' }).locator('[data-user-two-step]').getAttribute('title')) ?? '',
    ),
    'pointing at the column says what the second step is',
  );
  await shot(pp, 'users-two-step');
  // cy's own page says the same: two-step on (a passkey), and due
  await pp.locator('tr[data-row-id]').filter({ hasText: 'sk-cy' }).getByRole('link', { name: 'sk-cy', exact: true }).click();
  await pp.locator('[data-user-two-step=passkey]').waitFor({ timeout: 15000 });
  check(/Two-step due/.test(await pp.locator('main').innerText()), 'cy’s page says two-step on, and due');
  await pp.goto(`${base}/settings/security`);

  // ================================================================ 4. what counts, held at sign-in
  // dee has an authenticator app, a security key, and a passkey that syncs (on a phone that is not here): the second
  // step takes what the policy's choice says, for this person, and the page offers nothing Core would refuse
  const dee = await open('sk-dee');
  const phone = await dee.key({
    protocol: 'ctap2',
    transport: 'internal',
    hasResidentKey: true,
    hasUserVerification: true,
    isUserVerified: true,
    automaticPresenceSimulation: true,
    defaultBackupEligibility: true,
    defaultBackupState: true,
  });
  await dee.signIn();
  await dee.page.waitForSelector(WINDOW, { timeout: 20000 });
  await dee.add('passkey', 'Phone');
  await dee.unplug(phone);
  await dee.key({
    protocol: 'u2f',
    transport: 'usb',
    hasResidentKey: false,
    hasUserVerification: false,
    isUserVerified: false,
    automaticPresenceSimulation: true,
  });
  await dee.add('security_key', 'Desk key');
  const app = await dee.call('/auth/totp/enroll', { password: PW('sk-dee') });
  // a code is good once and only for a step newer than the last one taken: this hands out one step after another
  const secret = b32(app.data.secret);
  let step = 0;
  const code = async () => {
    const now = Math.floor(Date.now() / 30000);
    step = Math.max(step + 1, now);
    if (step > now + 1) await dee.page.waitForTimeout(step * 30000 - Date.now() - 29000);
    return totp(secret, step);
  };
  /** a code that is right now, not counted as spent: for the tries Core refuses before it looks at the code */
  const rightCode = () => totp(secret, Math.max(step + 1, Math.floor(Date.now() / 30000)));
  const turnedOn = await dee.call('/auth/totp/confirm', { code: await code() });
  const spare = turnedOn.data?.recovery_codes ?? [];
  check(turnedOn.status === 200 && spare.length > 0, 'dee has an authenticator app, a security key and a synced passkey');
  await admin('SetUsersInUserGroup', { user_group: group.id, users: EVERYONE });

  /** the password sent on the sign-in page: the second step it then shows */
  const secondStep = async () => {
    await dee.signOut();
    await sendSignIn(dee.page, 'sk-dee', PW('sk-dee'));
    const form = dee.page.locator('form[data-sign-in=otp], form[data-sign-in=passkey]');
    await form.waitFor({ timeout: 15000 });
    return form;
  };
  /** the same password sent to Core by hand: what it says it takes, and its answers to a code and to "which keys" */
  const asked = async () => {
    const first = await dee.call('/auth/login', { username: 'sk-dee', password: PW('sk-dee') });
    const ticket = first.data?.ticket;
    const coded = await dee.call('/auth/mfa/totp', { ticket, code: rightCode() });
    const offered = await dee.call('/auth/mfa/passkey/options', { ticket });
    return { takes: (first.data?.second_factor ?? []).join(','), coded, keys: offered.data?.allowCredentials?.length };
  };
  const lastSecond = async () => ((await dee.call('/api/v1/ListMySessions')).data ?? []).find((s) => s.current)?.second_factor;
  const KEY_BUTTON = { name: 'Use your key', exact: true };

  // any second step: the code is asked first and signs in, the key is the other way
  await setPolicy('any');
  let form = await secondStep();
  check((await form.getAttribute('data-sign-in')) === 'otp', 'any second step: dee is asked for the code from the app');
  check((await form.getByRole('button', { name: 'Use a passkey instead' }).count()) === 1, 'with the key as the other way');
  await form.locator('[data-slot=input-otp-slot]').first().click();
  await dee.page.keyboard.type(await code());
  await dee.page.waitForSelector(WINDOW, { timeout: 20000 });
  check((await lastSecond()) === 'totp', `and the code signs in (${await lastSecond()})`);

  for (const [counts, refusal, keys] of [
    ['phishing_resistant', 'err.authExtra.policyAsksForYourKey', 2],
    ['device_bound', 'err.authExtra.policyAsksForYourDeviceKey', 1],
  ]) {
    await setPolicy(counts);
    form = await secondStep();
    check((await form.getAttribute('data-sign-in')) === 'passkey', `${counts}: dee is asked for the key, not the code`);
    const says = await form.innerText();
    check(/Your security policy asks for your passkey or security key/.test(says), 'the page says the policy asks for it');
    check(
      (await form.getByRole('button', { name: /authenticator/i }).count()) === 0 &&
        (await form.locator('[data-slot=input-otp-slot]').count()) === 0,
      'it offers no code field and no way to one',
    );
    check((await form.locator('[data-second-way=recovery]').count()) === 1, 'a recovery code is the way for a lost key');
    // (the step's drawing is a chunk of its own: wait for it)
    const named = await form
      .getByRole('button', KEY_BUTTON)
      .waitFor({ timeout: 10000 })
      .then(
        () => true,
        () => false,
      );
    check(named && /Passkey or security key\./.test(await form.innerText()), 'the button says "Use your key": a passkey or a security key');
    await shot(dee.page, `second-step-${counts}`);
    const core = await asked();
    check(core.takes === 'passkey,recovery_code', `Core says it takes the key or a recovery code (${core.takes})`);
    check(
      core.coded.status === 403 && core.coded.data?.code === refusal,
      `and refuses a right code from the app (${core.coded.status} ${core.coded.data?.code})`,
    );
    check(
      core.keys === keys,
      keys === 1
        ? `the browser is offered the key that stays on one device only, not the synced passkey (${core.keys})`
        : `the browser is offered both the security key and the passkey (${core.keys})`,
    );
    await form.getByRole('button', KEY_BUTTON).click({ timeout: 10000 });
    await dee.page.waitForSelector(WINDOW, { timeout: 20000 });
    check((await lastSecond()) === 'passkey', `a touch of the key signs in (${await lastSecond()})`);
  }

  // still a key bound to one device: Your account says the app's code is not taken at sign-in, and a recovery code is
  await dee.page.goto(`${base}/profile?tab=sign-in`);
  await dee.page.locator('[data-app-code-not-taken]').waitFor({ timeout: 15000 });
  check(true, "dee's account page says a code from the app is not accepted at sign-in while there is a key");
  form = await secondStep();
  await form.locator('[data-second-way=recovery]').click();
  const lost = dee.page.locator('form[data-sign-in=recovery]');
  await lost.waitFor({ timeout: 8000 });
  await lost.locator('input[autocomplete=one-time-code]').fill(spare[0]);
  await dee.page.locator('[data-sign-in-go]').click();
  await dee.page.waitForSelector(WINDOW, { timeout: 20000 });
  check((await lastSecond()) === 'recovery_code', `a recovery code signs in where the key is asked (${await lastSecond()})`);
  form = await secondStep();
  await form.locator('[data-second-way=recovery]').click();
  await lost.waitFor({ timeout: 8000 });
  await lost.locator('input[autocomplete=one-time-code]').fill(spare[0]);
  const again = dee.page.waitForResponse((r) => r.url().endsWith('/auth/mfa/totp'), { timeout: 10000 });
  await dee.page.locator('[data-sign-in-go]').click();
  const refused = (await again).status();
  check(
    refused === 401 && (await dee.page.locator(WINDOW).count()) === 0,
    `once: the same recovery code is refused the second time (${refused})`,
  );

  // the policy page says, before a save, how many of the people named will need their key at sign-in
  await pp.reload();
  const atSignIn = pp.locator('[data-two-step-key-at-sign-in]');
  await atSignIn.waitFor({ timeout: 20000 });
  const sentence = await atSignIn.innerText();
  check(
    (await atSignIn.getAttribute('data-two-step-key-at-sign-in')) === '3' &&
      /3 people already have such a key and will need it to sign in/.test(sentence) &&
      /2 of them use one/.test(sentence),
    `the policy page says who will need their key at sign-in (${sentence.slice(0, 150)})`,
  );
  await shot(pp, 'policy-key-at-sign-in');
  await boss.close();

  // ================================================================ 5. break-glass asks for everything the account has
  // dee is made an admin. Break-glass (and the super admin handover, by the same rule) asks for the password and the
  // second step together. Under a key bound to one device, the second step is that key: no code field, and Start asks
  // for the touch. Under any second step, a code or a touch in place of it.
  await admin('UpdateUserAdmin', { user: 'sk-dee', admin: true });
  form = await secondStep();
  await form.getByRole('button', KEY_BUTTON).click({ timeout: 10000 });
  await dee.page.waitForSelector(WINDOW, { timeout: 20000 });
  const glassAsks = async () => JSON.stringify((await dee.call('/api/v1/GetBreakGlass')).data?.asks);
  /** the break-glass dialog, opened on a page read again (it shows what Core says the account is asked for) */
  const glassDialog = async () => {
    await dee.page.goto(`${base}/approvals`);
    await dee.page.getByRole('button', { name: 'Break glass' }).click({ timeout: 20000 });
    const g = dee.page.getByRole('dialog', { name: 'Break glass' });
    await g.waitFor({ timeout: 8000 });
    await g.getByLabel('Reason').fill('The queue is stuck and nobody who approves is awake');
    return g;
  };
  const waitsFor = (button) =>
    button.evaluate((el) =>
      (el.getAttribute('aria-describedby') ?? '')
        .split(' ')
        .map((id) => document.getElementById(id)?.textContent ?? '')
        .join(' ')
        .trim(),
    );
  const openNow = async () => !!(await dee.call('/api/v1/GetBreakGlass')).data?.mine;

  check(
    (await glassAsks()) === '{"password":true,"code":false,"key":true,"recent":false}',
    `a key bound to one device: Core says break-glass asks dee for the password and the key (${await glassAsks()})`,
  );
  let glass = await glassDialog();
  check(
    (await glass.locator('[data-strong-proof=password]').count()) === 1 &&
      (await glass.locator('[data-strong-proof=code]').count()) === 0 &&
      (await glass.locator('[data-strong-proof=key-next]').count()) === 1,
    'the dialog shows the password and says the key is asked for next: no code field',
  );
  let startGlass = glass.locator('[data-break-glass]');
  check((await waitsFor(startGlass)) === 'Enter your password', `Start waits for the password (${await waitsFor(startGlass)})`);
  // (the page has just arrived: its frame is taken once it stands still)
  await dee.page.waitForTimeout(900);
  await shot(dee.page, 'break-glass-password-and-key');
  const coded = await dee.call('/api/v1/StartBreakGlass', {
    reason: 'The queue is stuck and nobody who approves is awake',
    minutes: 5,
    password: PW('sk-dee'),
    code: rightCode(),
  });
  check(
    coded.status === 403 && coded.data?.code === 'err.authExtra.strongPolicyAsksForYourKey',
    `Core refuses the password with a right code from the app (${coded.status} ${coded.data?.code})`,
  );
  const withRecovery = await dee.call('/api/v1/StartBreakGlass', {
    reason: 'The queue is stuck and nobody who approves is awake',
    minutes: 5,
    password: PW('sk-dee'),
    code: spare[1],
  });
  check(
    withRecovery.status === 403 && withRecovery.data?.code === 'err.authExtra.strongTakesNoRecoveryCode',
    `and the password with a recovery code (${withRecovery.status} ${withRecovery.data?.code})`,
  );
  await glass.locator('[data-strong-proof=password]').fill(PW('sk-dee'));
  await startGlass.click();
  await glass.waitFor({ state: 'hidden', timeout: 15000 });
  check(await openNow(), 'the password, then a touch of the key as Start goes on, start it');
  await dee.call('/api/v1/EndBreakGlass');

  await setPolicy('any');
  check(
    (await glassAsks()) === '{"password":true,"code":true,"key":true,"recent":false}',
    `any second step: a code or the key is the second step (${await glassAsks()})`,
  );
  glass = await glassDialog();
  startGlass = glass.locator('[data-break-glass]');
  const touchInstead = glass.locator('[data-strong-proof=key]');
  check(
    (await glass.locator('[data-strong-proof=password]').count()) === 1 &&
      (await glass.locator('[data-strong-proof=code]').count()) === 1 &&
      (await touchInstead.count()) === 1,
    'the dialog shows the password, the code field and the key in place of a code',
  );
  check(
    (await waitsFor(touchInstead)) === 'Enter your password',
    `the key's button waits for the password too: a touch alone starts nothing (${await waitsFor(touchInstead)})`,
  );
  await glass.locator('[data-strong-proof=password]').fill(PW('sk-dee'));
  await dee.page.waitForTimeout(300);
  check(
    (await waitsFor(startGlass)) === 'Enter a code from your authenticator app, or use your passkey or security key',
    `with the password typed, Start still waits for the second step (${await waitsFor(startGlass)})`,
  );
  await dee.page.waitForTimeout(600);
  await shot(dee.page, 'break-glass-password-code-or-key');
  await touchInstead.click();
  await glass.waitFor({ state: 'hidden', timeout: 15000 });
  check(await openNow(), 'the password and a touch of the key start it');
  await dee.call('/api/v1/EndBreakGlass');

  await setPolicy('any');
  check(
    (await who()) === '{"ada":"in","bo":"in","cy":"in"}',
    `back to any second step: everyone passes again, nobody added anything (${await who()})`,
  );
} catch (e) {
  failed++;
  console.log(`FAIL ${String(e.message ?? e).split('\n')[0]}`);
} finally {
  await browser.close();
  await clean().catch((e) => console.log(`not cleaned up: ${e.message}`));
}
console.log(errors.length ? `page errors:\n${errors.join('\n')}` : 'no page errors');
console.log(failed || errors.length ? `\nsecurity-keys: ${failed} FAILED` : '\nsecurity-keys: all checks passed');
process.exit(failed || errors.length ? 1 : 0);
