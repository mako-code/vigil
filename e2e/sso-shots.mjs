// Sign-in providers, framed: Settings › Sign-in (empty, with providers, a test's result, the provider dialog), Users ›
// Waiting for approval, Account › Sign-in providers, and the sign-in page (providers beside the form, an account that
// waits, a refusal, password sign-in off with several providers and with one). Both themes, English and German, at
// 1440 and 700. It seeds what it frames against a FRESH Core (no providers yet) and a stand-in identity provider it
// starts itself (packages/core/test/fake-idp.ts): nothing leaves this machine. It leaves password sign-in on.
//   VIGIL_PUBLIC_URL=http://127.0.0.1:9821 VIGIL_INIT_ADMIN_USERNAME=admin VIGIL_INIT_ADMIN_PASSWORD=vigil-admin-pw \
//     VIGIL_LOCAL_AGENT=false VIGIL_PORT=9821 VIGIL_DATA_DIR=/tmp/vigil-sso node packages/core/src/main.ts
//   node e2e/sso-shots.mjs [base=http://127.0.0.1:9821] [out=e2e/.artifacts/shots/sso] [views,comma] [widths=1440,700]
// Env: THEMES=dark,light LOCALES=en,de UX_USER / UX_PASS (admin / vigil-admin-pw).
import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Browser, startFakeIdp } from '../packages/core/test/fake-idp.ts';

const base = (process.argv[2] ?? 'http://127.0.0.1:9821').replace(/\/+$/, '');
const out = process.argv[3] ?? 'e2e/.artifacts/shots/sso';
const only = process.argv[4]?.split(',').filter(Boolean).length ? process.argv[4].split(',').filter(Boolean) : undefined;
const widths = (process.argv[5] ?? '1440,700').split(',');
const themes = (process.env.THEMES ?? 'dark,light').split(',');
const locales = (process.env.LOCALES ?? 'en,de').split(',');
const [user, pass] = [process.env.UX_USER ?? 'admin', process.env.UX_PASS ?? 'vigil-admin-pw'];
const SIZES = [
  { id: '1440', width: 1440, height: 900, scale: 2 },
  { id: '700', width: 700, height: 900, scale: 1 },
].filter((s) => widths.includes(s.id));
mkdirSync(out, { recursive: true });

const CLIENT = { client_id: 'vigil', client_secret: 'sso-shots-secret' };
const ids = ['authentik', 'github', 'keycloak'];
const idp = await startFakeIdp({ ...CLIENT, redirect_uris: () => ids.map((id) => `${base}/auth/sso/${id}/callback`) });
const admin = new Browser(base);
if ((await admin.signIn(user, pass)).status !== 200)
  throw new Error(`${user} did not sign in at ${base}: start a fresh Core as the head of this file says`);
const had = await admin.call('read', 'ListSignInProviders');
if (had.length) throw new Error(`${base} already has sign-in providers: this script seeds a fresh Core`);

const browser = await chromium.launch();
const errors = [];
const want = (name) => !only || only.includes(name);
/** One view in every size, theme and language. `signedIn`: with the admin's session. `prep` acts on the page first. */
async function frame(name, path, o = {}) {
  if (!want(name)) return;
  for (const size of SIZES)
    for (const theme of themes)
      for (const locale of locales) {
        const ctx = await browser.newContext({
          viewport: { width: size.width, height: size.height },
          deviceScaleFactor: size.scale,
          colorScheme: theme,
          locale: locale === 'de' ? 'de-DE' : 'en-US',
        });
        if (o.signedIn !== false) await ctx.addCookies([...admin.jar].map(([k, v]) => ({ name: k, value: v, url: base })));
        // the stand-in provider is never opened: a frame is of Vigil's own page
        await ctx.route(`${idp.base}/**`, (r) => r.abort());
        const page = await ctx.newPage();
        page.on('pageerror', (e) => errors.push(`${name} ${size.id}/${theme}/${locale}: ${e.message}`));
        await page.goto(`${base}${path}`);
        await page.waitForTimeout(o.wait ?? 1800);
        if (o.prep) await o.prep(page);
        await page.screenshot({ path: join(out, `${name}-${size.id}-${theme}-${locale}.png`) });
        await ctx.close();
      }
  console.log(`framed ${name}`);
}
const signIn = async (b, id) => (await b.sso(id)).where;

try {
  // ------------------------------------------------------------ nothing set up yet
  await frame('signin-empty', '/settings/sign-in');
  await frame('signin-dialog-new', '/settings/sign-in', {
    prep: async (page) => {
      // with no provider yet, the page offers the kinds as presets; the first opens its dialog
      await page.locator('[data-presets] button').first().click();
      await page.waitForTimeout(900);
    },
  });

  // ------------------------------------------------------------ providers, a test, people who wait
  const ops = await admin.call('write', 'CreateUserGroup', { name: 'ops' }).catch(() => null);
  await admin.call('write', 'CreateSignInProvider', {
    name: 'Authentik',
    icon: 'shield',
    kind: 'oidc',
    issuer: idp.base,
    ...CLIENT,
    scopes: 'openid email profile',
    first_sign_in: 'pending',
    enabled: true,
  });
  await admin.call('write', 'CreateSignInProvider', {
    name: 'GitHub',
    icon: 'v-github',
    kind: 'oauth2',
    authorize_url: `${idp.base}/oauth/authorize`,
    token_url: `${idp.base}/oauth/token`,
    userinfo_url: `${idp.base}/oauth/user`,
    field_id: 'id',
    field_username: 'login',
    field_email: 'email',
    field_name: 'name',
    ...CLIENT,
    scopes: 'read:user user:email',
    first_sign_in: ops ? 'groups' : 'no_access',
    groups: ops ? ['ops'] : [],
    enabled: true,
  });
  await admin.call('write', 'CreateSignInProvider', {
    name: 'Keycloak',
    icon: 'key',
    kind: 'oidc',
    issuer: `${idp.base}`,
    ...CLIENT,
    scopes: 'openid email profile',
    first_sign_in: 'refuse',
  });
  idp.user = { sub: 'sub-admin', email: 'admin@example.com', preferred_username: 'emma', name: 'Emma Admin' };
  const t = await (await admin.post('/auth/sso/test', { provider: 'authentik' })).json();
  await admin.roundTrip(t.url);
  for (const [sub, name, full] of [
    ['sub-ada', 'ada', 'Ada Lovelace'],
    ['sub-grace', 'grace', 'Grace Hopper'],
  ]) {
    idp.user = { sub, email: `${name}@example.com`, preferred_username: name, name: full };
    await signIn(new Browser(base), 'authentik');
  }
  idp.user = { sub: 'x', id: 4711, login: 'octo', email: 'octo@example.com', name: 'Octo Cat' };
  await signIn(new Browser(base), 'github');

  await frame('signin', '/settings/sign-in?tested=authentik');
  await frame('signin-dialog-edit', '/settings/sign-in', {
    prep: async (page) => {
      // the second provider's row, its Edit
      await page
        .getByRole('button', { name: /^(Edit GitHub|GitHub bearbeiten)$/ })
        .first()
        .click();
      await page.waitForTimeout(900);
    },
  });
  await frame('users-waiting', '/settings/users');
  await frame('profile-signin', '/profile?tab=sign-in');
  await frame('login', '/', { signedIn: false });
  await frame('login-waiting', '/?waiting=authentik', { signedIn: false });
  await frame(
    'login-refused',
    `/?login_error=${encodeURIComponent('No account is linked to this Keycloak sign-in. Ask an admin for an account.')}&login_code=err.sso.noAccountIsLinked&login_params=${encodeURIComponent(JSON.stringify({ provider: 'Keycloak' }))}`,
    { signedIn: false },
  );

  // ------------------------------------------------------------ the admin links, and passwords go off
  idp.user = { sub: 'sub-admin', email: 'admin@example.com', preferred_username: 'emma', name: 'Emma Admin' };
  const l = await (await admin.post('/auth/sso/link', { provider: 'authentik', password: pass })).json();
  await admin.roundTrip(l.url);
  await frame('signin-ready', '/settings/sign-in');
  await admin.call('write', 'SetPasswordSignIn', { enabled: false });
  await frame('signin-password-off', '/settings/sign-in');
  await frame('profile-signin-linked', '/profile?tab=sign-in');
  await frame('login-providers-only', '/?stay', { signedIn: false });
  await admin.call('write', 'UpdateSignInProvider', { provider: 'github', enabled: false });
  await frame('login-leaving', '/', { signedIn: false, wait: 700 });
} finally {
  // left as it was found to sign in to: a password works again
  await admin.call('write', 'SetPasswordSignIn', { enabled: true }).catch(() => {});
  await admin.call('write', 'UpdateSignInProvider', { provider: 'github', enabled: true }).catch(() => {});
  await browser.close();
  await idp.stop();
}
if (errors.length) {
  console.error(errors.join('\n'));
  process.exit(1);
}
console.log(`frames in ${out}`);
