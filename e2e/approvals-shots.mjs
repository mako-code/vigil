// Approvals and break-glass: a seed and its frames (docs/DESIGN_SYSTEM.md; docs/site/security/approvals.md).
//   node e2e/approvals-shots.mjs [base=http://localhost:8460] [out=e2e/.artifacts/shots/approvals] [widths=1440,700]
//   node e2e/approvals-shots.mjs <base> docs/site/public/shots 1440 --docs     the docs page's three frames
// Seeds, once, what the frames show (its names start with apv-): two people and an approver group, a protected app with
// a deploy and a config change that wait, a protected secret environment with a change that waits. Then frames, in both
// themes: the requests place, a request's page, the approve dialog, the protected app (Overview and Settings), the
// break-glass dialog, an open window's band, the environment's Changes tab, the dashboard. The window opened for the
// band's frame is ended again. `--down` removes the seed. Env: UX_USER / UX_PASS (admin / vigil-admin-pw), THEMES,
// LANG_UI (en or de: the app's language), LOCALE (the browser's). Widths: 390, 700, 1440, 1920, 2560. Exits 1 on a page
// error.
import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const base = args[0] ?? 'http://localhost:8460';
const out = args[1] ?? 'e2e/.artifacts/shots/approvals';
const widths = (args[2] ?? '1440,700').split(',');
const down = process.argv.includes('--down');
// --docs: only the three frames docs/site/security/approvals.md shows, as public/shots/<name>-<theme>.jpg (1440 × 900 at ×1)
const docs = process.argv.includes('--docs');
const themes = (process.env.THEMES ?? 'dark,light').split(',');
const user = process.env.UX_USER ?? 'admin';
const pass = process.env.UX_PASS ?? 'vigil-admin-pw';
const PW = 'apv-Seed-pw-7!kq';
mkdirSync(out, { recursive: true });

/** a signed-in client: `call(name, params)` answers the body, or throws with Core's words */
async function client(username, password) {
  const r = await fetch(`${base}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  const cookie = (r.headers.getSetCookie?.() ?? []).map((c) => c.split(';')[0]).join('; ');
  if (!r.ok || !cookie) throw new Error(`sign-in as ${username}: ${r.status} ${await r.text()}`);
  return async (name, params = {}) => {
    const res = await fetch(`${base}/api/v1/${name}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie, origin: base },
      body: JSON.stringify(params),
    });
    const text = await res.text();
    const data = text ? JSON.parse(text) : null;
    if (!res.ok) throw new Error(`${name} ${res.status}: ${data?.error ?? text}`);
    return data;
  };
}
const admin = await client(user, pass);
const quiet = (p) => p.catch(() => undefined);

if (down) {
  const envId = (await quiet(admin('ListSecretEnvironments', {})))?.environments?.find((e) => e.slug === 'apv-production')?.id;
  // removing a protection waits for approval itself: the seed takes its own down inside a break-glass window, ended after
  await quiet(admin('StartBreakGlass', { reason: 'removing the approvals screenshot seed', minutes: 5, password: pass }));
  for (const r of await admin('ListApprovalRequests', { status: 'pending' }))
    if (r.target_name.startsWith('apv-') || r.target.id === envId) await quiet(admin('WithdrawApprovalRequest', { id: r.id }));
  await quiet(admin('DeleteApprovalPolicy', { target: { type: 'App', id: 'apv-shop' } }));
  await quiet(admin('DeleteApp', { app: 'apv-shop' }));
  await quiet(admin('DeleteSecretEnvironment', { env: 'apv-production' }));
  for (const u of await admin('ListUsers', {})) if (u.username.startsWith('apv-')) await quiet(admin('DeleteUser', { user: u.id }));
  await quiet(admin('DeleteUserGroup', { user_group: 'apv-release-managers' }));
  await quiet(admin('EndBreakGlass', {}));
  console.log('the approvals seed is removed');
  process.exit(0);
}

// ------------------------------------------------------------------ the seed
const apps = await admin('ListApps', {});
let shop = apps.find((a) => a.name === 'apv-shop');
if (!shop) {
  const servers = await admin('ListServers', {});
  const server = servers.find((s) => s.config?.local || s.info?.local) ?? servers.find((s) => s.state === 'Ok') ?? servers[0];
  shop = await admin('CreateApp', {
    name: 'apv-shop',
    config: {
      server_id: server?.id ?? '',
      compose:
        'services:\n  web:\n    image: nginx:1.27\n    ports:\n      - "8080:80"\n  worker:\n    image: busybox:1.37\n    command: sleep 1d\n',
    },
  });
  for (const name of ['apv-ana', 'apv-ben']) await quiet(admin('CreateLocalUser', { username: name, password: PW }));
  const people = (await admin('ListUsers', {})).filter((u) => u.username.startsWith('apv-'));
  const group =
    (await quiet(admin('CreateUserGroup', { name: 'apv-release-managers' }))) ??
    (await admin('ListUserGroups', {})).find((g) => g.name === 'apv-release-managers');
  const me = (await admin('GetUser', {})).id;
  await quiet(admin('AddUserToUserGroup', { user_group: group.id, user: me }));
  for (const u of people) {
    await quiet(admin('AddUserToUserGroup', { user_group: group.id, user: u.id }));
    await admin('GrantOnResource', {
      user_target: { type: 'User', id: u.id },
      resource_target: { type: 'App', id: shop.id },
      permission: 'Manage',
    });
  }
  await admin('SetApprovalPolicy', {
    target: { type: 'App', id: shop.id },
    approver_groups: [group.id],
    required: 1,
    covers: ['deploy', 'destroy', 'config'],
  });
  const ana = await client('apv-ana', PW);
  await ana('DeployApp', { app: shop.id, approval_comment: 'The checkout fix from this morning. Tested on staging.' });
  await ana('UpdateApp', {
    app: shop.id,
    config: {
      compose:
        'services:\n  web:\n    image: nginx:1.28\n    ports:\n      - "8080:80"\n  worker:\n    image: busybox:1.37\n    command: sleep 1d\n',
    },
  });
  // named as a person names one; where a "Production" is there already (another seed's), by its slug
  if (!(await quiet(admin('CreateSecretEnvironment', { name: 'Production', slug: 'apv-production', protected: true }))))
    await quiet(admin('CreateSecretEnvironment', { name: 'apv-production', slug: 'apv-production', protected: true }));
  await admin('SetSecretGrant', {
    subject: { type: 'User', id: people.find((u) => u.username === 'apv-ana').id },
    pattern: 'apv-production:/**',
    level: 'Manage',
  });
  await ana('SetSecrets', {
    env: 'apv-production',
    changes: [
      { path: '/shop', name: 'STRIPE_KEY', value: 'apv-not-a-real-key-1' },
      { path: '/shop', name: 'DB_PASSWORD', value: 'apv-not-a-real-password-1' },
    ],
    comment: 'Rotated at the provider',
  });
  console.log('seeded apv-shop, apv-production and their requests');
}
// the environment is named as a person names one ("Production"); its slug carries the seed's prefix
const prodId = (await admin('ListSecretEnvironments', {})).environments.find((e) => e.slug === 'apv-production')?.id;
const waiting = (await admin('ListApprovalRequests', { status: 'pending' })).filter(
  (r) => r.target_name === 'apv-shop' || r.target.id === prodId,
);
const deploy = waiting.find((r) => r.operation === 'DeployApp');
const change = waiting.find((r) => r.operation === 'UpdateApp');
const secret = waiting.find((r) => r.kind === 'secret_change');

// ------------------------------------------------------------------ the frames
const SIZES = {
  1440: { width: 1440, height: 900, scale: docs ? 1 : 2 },
  700: { width: 700, height: 900, scale: 1 },
  1920: { width: 1920, height: 1080, scale: 1 },
  2560: { width: 2560, height: 1440, scale: 1 },
  390: { width: 390, height: 844, scale: 2 },
};
const lang = process.env.LANG_UI ?? 'en';
const browser = await chromium.launch();

const errors = [];
for (const w of widths) {
  const size = SIZES[w];
  if (!size) throw new Error(`no width ${w}`);
  for (const theme of themes) {
    const ctx = await browser.newContext({
      viewport: { width: size.width, height: size.height },
      deviceScaleFactor: size.scale,
      colorScheme: theme,
      ...(process.env.LOCALE ? { locale: process.env.LOCALE } : {}),
    });
    await ctx.addInitScript(
      ([th, l]) => {
        try {
          localStorage.setItem('vigil:theme', th);
          localStorage.setItem('vigil:lang', l);
        } catch {}
      },
      [theme, lang],
    );
    // signed in through Core's own form route, as the window's first load expects (the cookie)
    const signed = await ctx.request.post(`${base}/auth/login`, { data: { username: user, password: pass } });
    if (!signed.ok()) throw new Error(`sign-in as ${user}: ${signed.status()}`);
    await ctx.request.post(`${base}/api/v1/SetUserLanguage`, { data: { language: lang } });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(`${w}/${theme}: ${e.message}`));
    /** a page of the app, drawn: its header is there (or the window, for a page without one) and the fonts are in */
    const to = async (path, ms = 1200) => {
      await page.goto(`${base}${path}`);
      await page.waitForSelector('[data-slot=page-shell]', { timeout: 20000 });
      await page.waitForSelector('[data-page-part="0"]', { timeout: 20000 }).catch(() => {});
      await page.waitForTimeout(ms);
      await page.evaluate(() => document.fonts.ready);
    };
    const DOCS = { requests: 'approvals', 'request-config': 'approval-request', 'break-glass-filled': 'approvals-break-glass' };
    const shot = (name) =>
      docs
        ? DOCS[name]
          ? page.screenshot({ path: join(out, `${DOCS[name]}-${theme}.jpg`), type: 'jpeg', quality: 82 })
          : undefined
        : page.screenshot({ path: join(out, `${name}-${w}-${theme}.png`) });
    /** the section a protected thing's protection is in, scrolled into view (its title, in either language) */
    const toProtection = async () => {
      await page
        .getByText(/^(Protection|Schutz)$/)
        .first()
        .scrollIntoViewIfNeeded()
        .catch(() => {});
      await page.waitForTimeout(400);
    };

    await to('/approvals');
    await shot('requests');
    if (deploy) {
      await to(`/approvals/${deploy.id}`, 1600);
      await shot('request-deploy');
      await page.locator('[data-approve]').first().click();
      await page.waitForTimeout(900);
      await shot('approve-dialog');
      await page.keyboard.press('Escape');
      await page.waitForTimeout(500);
    }
    if (change) {
      await to(`/approvals/${change.id}`, 1600);
      await shot('request-config');
    }
    if (secret) {
      await to(`/approvals/${secret.id}`);
      await shot('request-secrets');
    }
    await to(`/apps/${shop.id}`, 1600);
    await shot('app-protected');
    await to(`/apps/${shop.id}?tab=settings`, 1600);
    await toProtection();
    await shot('app-protection');
    await to('/secrets/e/apv-production?tab=changes', 1400);
    await shot('secrets-changes');
    await to('/secrets/e/apv-production?tab=settings', 1400);
    await toProtection();
    await shot('secrets-protection');
    await to('/');
    await shot('dashboard');

    // break-glass: the dialog, then an open window's band (opened by this very dialog, and ended again)
    await to('/approvals');
    await page.locator('[data-open-break-glass]').first().click();
    const dialog = page.locator('[role=dialog]').last();
    await dialog.waitFor({ timeout: 10000 });
    await page.waitForTimeout(600);
    await shot('break-glass-dialog');
    await dialog.locator('input').first().fill('Checkout is down and the release managers are not reachable');
    await dialog.locator('input[type=password]').first().fill(pass);
    await page.waitForTimeout(300);
    await shot('break-glass-filled');
    await dialog.locator('[data-break-glass]').click();
    // the band under the top bar, over every page
    await page.waitForSelector('[data-slot=break-glass-band]', { timeout: 10000 });
    await page.waitForTimeout(800);
    await shot('break-glass-open');
    await to(`/apps/${shop.id}`, 1400);
    await page.waitForSelector('[data-slot=break-glass-band]', { timeout: 10000 });
    await shot('break-glass-app');
    await quiet(admin('EndBreakGlass', {}));
    await page.waitForSelector('[data-slot=break-glass-band]', { state: 'detached', timeout: 10000 }).catch(() => {});
    await ctx.close();
  }
  console.log('shot', w);
}
await browser.close();
await quiet(admin('EndBreakGlass', {}));
if (errors.length) console.log('page errors:\n' + [...new Set(errors)].join('\n'));
console.log('frames →', out);
process.exit(errors.length ? 1 : 0);
