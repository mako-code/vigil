// Directory sign-in, end to end in a browser: the admin sets it up on Settings › Directory sign-in (against the
// stand-in directory: node packages/core/test/fake-ldap.ts <port>), runs Test, then alice signs in on the usual form.
// Frames at 390, 1280 and 2560 in both themes (WIDTHS=390,1280 for fewer). Exits 1 when a check fails.
//   node e2e/ldap-shots.mjs <base> <ldap-url> [out=e2e/.artifacts/ldap]
// Env: UX_USER / UX_PASS (default admin / vigil-admin-pw). DOCS_SHOTS=<dir> also writes the docs' screenshot
// (docs/site/security/ldap.md: directory-light.jpg and directory-dark.jpg, 1280×860, the test of alice before she has
// signed in) into <dir>, before anything else: give it a Core where alice has not signed in yet. The sign-in form is
// found by its hooks (`form[data-sign-in]`, `[data-sign-in-go]`), the window by `[data-slot=page-shell]`.
//   DOCS_SHOTS=docs/site/public/shots node e2e/ldap-shots.mjs http://localhost:9731 ldap://127.0.0.1:9732
import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const base = process.argv[2] ?? 'http://localhost:9420';
const ldapUrl = process.argv[3] ?? 'ldap://127.0.0.1:9429';
const out = process.argv[4] ?? 'e2e/.artifacts/ldap';
const user = process.env.UX_USER ?? 'admin';
const pass = process.env.UX_PASS ?? 'vigil-admin-pw';
mkdirSync(out, { recursive: true });
const SIZES = [
  { id: '390', width: 390, height: 844 },
  { id: '1280', width: 1280, height: 860 },
  { id: '2560', width: 2560, height: 1440 },
].filter((x) => !process.env.WIDTHS || process.env.WIDTHS.split(',').includes(x.id));
const fails = [];
const check = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) fails.push(what);
};

const browser = await chromium.launch();
/** the sign-in form, filled in (not sent): the page it is on */
async function signIn(ctx, name, pw) {
  const page = await ctx.newPage();
  await page.goto(base);
  const form = page.locator('form[data-sign-in]');
  await form.waitFor({ timeout: 20000 });
  await form.locator('input[autocomplete^="username"]').fill(name);
  await form.locator('input[type=password]').fill(pw);
  return page;
}
/** the form sent, and the window drawn */
async function send(page) {
  await page.locator('[data-sign-in-go]').click();
  await page.waitForSelector('[data-slot=page-shell]', { timeout: 20000 });
}

// ------------------------------------------------------------------ the admin sets it up (through the API: the page is shot after)
const admin = await browser.newContext();
const ap = await signIn(admin, user, pass);
await send(ap);
const api = async (_kind, name, body = {}) => {
  const r = await admin.request.post(`${base}/api/v1/${name}`, { data: body });
  return { status: r.status(), body: await r.json().catch(() => null) };
};
const groups = (await api('read', 'ListUserGroups')).body;
const groupId = async (name) => groups.find((g) => g.name === name)?.id ?? (await api('write', 'CreateUserGroup', { name })).body.id;
const ops = await groupId('Operators');
const devs = await groupId('Developers');
const saved = await api('write', 'UpdateLdapSettings', {
  enabled: true,
  urls: [ldapUrl],
  insecure: true,
  bind_dn: 'cn=vigil,ou=services,dc=example,dc=org',
  bind_password: 'service-bind-pw-7731',
  user_base: 'ou=people,dc=example,dc=org',
  group_source: 'member_of',
  group_map: [
    { directory: 'ops', group: ops },
    { directory: 'cn=staff,ou=groups,dc=example,dc=org', group: devs },
  ],
  allowed_groups: [],
});
check(saved.status === 200, `settings saved (${saved.status})`);
const adminState = await admin.storageState();
await admin.close();

// the docs' screenshot: the test of alice in view, as the docs' other shots (the default colour pair, JPEG at 82)
if (process.env.DOCS_SHOTS) {
  mkdirSync(process.env.DOCS_SHOTS, { recursive: true });
  for (const theme of ['light', 'dark']) {
    const ctx = await browser.newContext({
      viewport: { width: 1280, height: 860 },
      deviceScaleFactor: 1,
      colorScheme: theme,
      storageState: adminState,
    });
    await ctx.addInitScript((t) => {
      try {
        localStorage.setItem('vigil:theme', t);
      } catch {}
    }, theme);
    const page = await ctx.newPage();
    await page.goto(`${base}/settings/sign-in/directory`);
    await page.getByText('Bind DN', { exact: true }).first().waitFor({ timeout: 20000 });
    await page.getByLabel('Username to find').fill('alice');
    await page.getByRole('button', { name: 'Test', exact: true }).click();
    await page.waitForSelector('text=What Vigil saw', { timeout: 20000 });
    // the Test card, what Vigil saw and alice's card in view, above the save bar at the window's foot
    await page
      .locator('text=What Vigil saw')
      .first()
      .evaluate((el) => {
        let s = el.parentElement;
        while (s && !(s.scrollHeight > s.clientHeight && /(auto|scroll)/.test(getComputedStyle(s).overflowY))) s = s.parentElement;
        s = s ?? document.scrollingElement;
        s.scrollTop += el.getBoundingClientRect().top - s.getBoundingClientRect().top - 220;
      });
    await page.waitForTimeout(1200);
    const file = join(process.env.DOCS_SHOTS, `directory-${theme}.jpg`);
    await page.screenshot({ path: file, type: 'jpeg', quality: 82 });
    check((await page.locator('text=created at the first sign-in').count()) > 0, `docs ${theme}: alice has not signed in yet (${file})`);
    await ctx.close();
  }
}

for (const size of SIZES) {
  for (const theme of ['dark', 'light']) {
    const tag = `${size.id}-${theme}`;
    // the settings page, with a test run
    const ctx = await browser.newContext({
      viewport: { width: size.width, height: size.height },
      colorScheme: theme,
      storageState: adminState,
    });
    await ctx.addInitScript((t) => {
      try {
        localStorage.setItem('vigil:theme', t);
      } catch {}
    }, theme);
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`${base}/settings/sign-in/directory`);
    await page.waitForSelector('text=Directory sign-in', { timeout: 20000 });
    await page.getByText('Bind DN', { exact: true }).first().waitFor({ timeout: 20000 });
    await page.waitForTimeout(800);
    await page.screenshot({ path: join(out, `settings-top-${tag}.png`) });
    check((await page.locator('text=Passwords cross the network as typed').count()) > 0, `${tag}: the insecure warning is shown`);
    check(!(await page.content()).includes('service-bind-pw-7731'), `${tag}: the bind password is not in the page`);
    await page.getByLabel('Username to find').fill('alice');
    await page.getByRole('button', { name: 'Test', exact: true }).click();
    await page.waitForSelector('text=What Vigil saw', { timeout: 20000 });
    await page.waitForTimeout(500);
    check((await page.getByText(/^uid=alice,/).count()) > 0, `${tag}: Test found alice (her DN)`);
    await page.locator('text=What Vigil saw').scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(out, `settings-test-${tag}.png`) });
    await page.getByText('May sign in', { exact: true }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(out, `settings-result-${tag}.png`) });
    await page.getByText('Directory groups to Vigil groups').first().scrollIntoViewIfNeeded();
    await page
      .getByText('Directory groups to Vigil groups')
      .first()
      .evaluate((el) => el.scrollIntoView({ block: 'start' }));
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(out, `settings-groups-${tag}.png`) });
    check(!errors.length, `${tag}: no page errors on settings ${errors.join('; ')}`);
    await ctx.close();

    // alice signs in on the usual form
    const actx = await browser.newContext({ viewport: { width: size.width, height: size.height }, colorScheme: theme });
    const lp = await signIn(actx, 'alice', 'alice-pw');
    await lp.waitForTimeout(1500);
    await lp.screenshot({ path: join(out, `signin-${tag}.png`) });
    await send(lp);
    await lp.waitForTimeout(1200);
    await lp.screenshot({ path: join(out, `signed-in-${tag}.png`) });
    const me = await lp.evaluate(async () => (await (await fetch('/auth/me')).json()).user);
    check(me?.username === 'alice' && !!me?.linked_logins?.Ldap, `${tag}: alice is signed in as a directory user`);
    await lp.goto(`${base}/profile?section=password`);
    await lp.waitForSelector('text=You sign in with your directory account', { timeout: 20000 });
    await lp.waitForTimeout(800);
    // no Unlink button (the page's explainer says what unlinking is, in a sentence)
    check((await lp.getByRole('button', { name: /^Unlink/ }).count()) === 0, `${tag}: the directory is not offered to unlink`);
    await lp.screenshot({ path: join(out, `profile-password-${tag}.png`) });
    await actx.close();

    // the admin's view of alice
    const uctx = await browser.newContext({
      viewport: { width: size.width, height: size.height },
      colorScheme: theme,
      storageState: adminState,
    });
    const up = await uctx.newPage();
    const users = await up.request.post(`${base}/api/v1/ListUsers`, { data: {} }).then((r) => r.json());
    const alice = users.find((u) => u.username === 'alice');
    check(
      alice?.groups
        ?.map((g) => g.name)
        .sort()
        .join(',') === 'Developers,Operators',
      `${tag}: alice is in the mapped groups`,
    );
    await up.goto(`${base}/settings/users/${alice.id}`);
    await up.waitForSelector('text=Directory', { timeout: 20000 });
    await up.waitForTimeout(800);
    await up.screenshot({ path: join(out, `user-alice-${tag}.png`) });
    await uctx.close();
  }
}

// a wrong password on the form
const wctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, colorScheme: 'dark' });
const wp = await signIn(wctx, 'alice', 'not-her-password');
await wp.locator('[data-sign-in-go]').click();
await wp.waitForSelector('text=do not match', { timeout: 20000 });
await wp.screenshot({ path: join(out, 'signin-wrong-1280-dark.png') });
check(true, 'a wrong password says the username and password do not match');
await wctx.close();

await browser.close();
console.log(fails.length ? `\n${fails.length} failed` : '\nall passed');
process.exit(fails.length ? 1 : 0);
