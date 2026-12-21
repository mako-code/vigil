// Leak scanning in the UI (components/LeakFindings.tsx), against a Core with the web built:
//   - an app whose compose text and environment hold credentials written out says so on its Compose and Environment
//     tabs (and an image app on its Environment tab): where, what it looks like, at most four characters; never the value;
//   - an admin gets "Turn it into a secret" on each: a name (suggested, changed here), and the text gets ${{ secrets.NAME }};
//   - someone who may write the app and not create variables sees the findings and no such action.
// Frames in both themes at 1440 and 700.
//   node e2e/leaks-check.mjs <base> [out=e2e/.artifacts/leaks]
import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';
import { signInPage } from './sign-in-form.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** a person signed in through the sign-in page, as a storage state for new contexts */
async function signin(browser, base, user, pass) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto(base);
  await signInPage(page, user, pass);
  const state = await ctx.storageState();
  await ctx.close();
  return state;
}

const base = process.argv[2] ?? 'http://127.0.0.1:9681';
const out = process.argv[3] ?? 'e2e/.artifacts/leaks';
mkdirSync(out, { recursive: true });
let failed = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed++;
};
const session = async (username, password) => {
  const login = await fetch(`${base}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: base },
    body: JSON.stringify({ username, password }),
  });
  const cookie = login.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
  return async (kind, name, params = {}) => {
    const r = await fetch(`${base}/api/v1/${name}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie, origin: base },
      body: JSON.stringify(params),
    });
    const j = await r.json().catch(() => null);
    if (!r.ok) throw Object.assign(new Error(`${name} ${r.status}: ${JSON.stringify(j)}`), { status: r.status });
    return j;
  };
};
const admin = await session('admin', 'vigil-admin-pw');

// made up, and put together from pieces so no scanner of this repository reads one
const j = (...p) => p.join('');
const GH = j('gh', 'p_', 'Zx9Qw3Er7Ty1Ui5Op2As6Df0Gh4Jk8Lz3Xc7');
const PW = 'kV8nQ2xLm4Rt7w';
const RANDOM = 'h7Gk2Lp9Qz4Xv1Bn6Mw3Rt8Yc5Jd0Fs2Ua7Ei4';
const STRIPE = j('sk', '_live_', 'Qw3Er7Ty1Ui5Op2As6Df0Gh4');
const COMPOSE = [
  'services:',
  '  web:',
  '    image: busybox:1.37',
  '    command: sleep 3600',
  '    environment:',
  `      - GITHUB_TOKEN=${GH}`,
  '      - API_KEY=${{ secrets.API_KEY }}',
].join('\n');
const ENV = `TZ=Europe/Berlin\nDATABASE_URL=postgres://app:${PW}@db:5432/app\nSESSION_SECRET=${RANDOM}\nSTRIPE_KEY=\${{ secrets.STRIPE_KEY }}\n`;
const P = 'leak-ui-';

// seed: an app and an image app of this run's own, and a person who may write the app
for (const s of (await admin('read', 'ListApps')).filter((s) => s.name.startsWith(P))) await admin('write', 'DeleteApp', { app: s.id });
for (const d of (await admin('read', 'ListApps')).filter((d) => d.name.startsWith(P) && d.info?.source === 'image'))
  await admin('write', 'DeleteApp', { app: d.id });
for (const v of (await admin('read', 'ListStoredSecrets')).secrets.filter((v) => v.name.startsWith('LEAK_UI_')))
  await admin('write', 'DeleteSecret', { name: v.name });
const app = await admin('write', 'CreateApp', { name: `${P}shop`, config: { server_id: 'local', compose: COMPOSE, environment: ENV } });
const dep = await admin('write', 'CreateApp', {
  name: `${P}worker`,
  config: {
    server_id: 'local',
    source: 'image',
    service: { name: 'worker', image: 'busybox:1.37' },
    environment: `A=1\nSTRIPE_SECRET_KEY=${STRIPE}\n`,
  },
});
const WRITER = ['leak_ui_writer', 'leak-ui-writer-pw-Kq81'];
// made by the admin: sign-ups are off unless the security policy opens them
await admin('write', 'CreateLocalUser', { username: WRITER[0], password: WRITER[1] }).catch(() => {});
const wu = (await admin('read', 'ListUsers')).find((u) => u.username === WRITER[0]);
await admin('write', 'GrantOnResource', {
  user_target: { type: 'User', id: wu.id },
  resource_target: { type: 'App', id: app.id },
  permission: { level: 'Manage' },
});

/** the findings' block on a tab (components/LeakFindings), its rows, and the action on each */
const LEAKS = '[data-leak-findings]';
const LEAK_ROWS = '[data-leak-findings] [data-leak-row]';
const MAKE = 'Turn it into a secret';
const browser = await chromium.launch();
const sizes = [
  { id: '1440', width: 1440, height: 1000 },
  { id: '700', width: 700, height: 1000 },
];
const open = async (state, size, theme, path) => {
  const ctx = await browser.newContext({ viewport: { width: size.width, height: size.height }, colorScheme: theme, storageState: state });
  const page = await ctx.newPage();
  await page.goto(base + path);
  await page.waitForSelector('[data-page-slot] [data-page-part="0"]', { timeout: 20000 });
  await sleep(1800);
  return { ctx, page };
};
const noValue = async (page, what) => {
  const text = await page.locator('body').innerText();
  check(
    `${what}: no value on the page outside the editor's own text`,
    ![GH.slice(0, 8), PW.slice(0, 8), RANDOM.slice(0, 8), STRIPE.slice(0, 12)].some(
      (v) => (text.match(new RegExp(v, 'g')) ?? []).length > 1,
    ),
  );
};

// ---- the admin: findings, the action, the dialog
const adminState = await signin(browser, base, 'admin', 'vigil-admin-pw');
for (const size of sizes) {
  for (const theme of ['dark', 'light']) {
    const tag = `${size.id}-${theme}`;
    {
      const { ctx, page } = await open(adminState, size, theme, `/apps/${app.id}?tab=environment`);
      const rows = page.locator(LEAK_ROWS);
      check(`admin env ${tag}: two findings`, (await rows.count()) === 2, String(await rows.count()));
      const text = await page
        .locator(LEAKS)
        .innerText()
        .catch(() => '');
      check(
        `admin env ${tag}: where and what`,
        /Environment, line 2/.test(text) &&
          /A password inside an address/.test(text) &&
          /kV8…/.test(text) &&
          /\(14 characters\)/.test(text),
        text.replace(/\n/g, ' | ').slice(0, 300),
      );
      check(`admin env ${tag}: the block holds no value`, !text.includes(PW) && !text.includes(RANDOM));
      check(`admin env ${tag}: Make it a secret on each`, (await page.locator(LEAKS).getByRole('button', { name: MAKE }).count()) === 2);
      await page.screenshot({ path: `${out}/admin-environment-${tag}.png` });
      // the dialog, from its button
      await page.locator(LEAKS).getByRole('button', { name: MAKE }).first().click();
      await sleep(700);
      const dialog = page.locator('[role=dialog]').last();
      check(`admin env ${tag}: the dialog suggests a name`, (await dialog.locator('input').first().inputValue()) === 'DATABASE_PASSWORD');
      check(`admin env ${tag}: the dialog holds no value`, !(await dialog.innerText()).includes(PW.slice(0, 5)));
      await page.screenshot({ path: `${out}/admin-dialog-${tag}.png` });
      await page.keyboard.press('Escape');
      await ctx.close();
    }
    {
      const { ctx, page } = await open(adminState, size, theme, `/apps/${app.id}?tab=compose`);
      const text = await page
        .locator(LEAKS)
        .innerText()
        .catch(() => '');
      check(
        `admin compose ${tag}: the token is named`,
        /(Compose file|Environment), line 6/.test(text) && /credential for GitHub|GitHub credential/.test(text) && /ghp_…/.test(text),
        text.replace(/\n/g, ' | ').slice(0, 300),
      );
      await page.screenshot({ path: `${out}/admin-compose-${tag}.png` });
      await ctx.close();
    }
    {
      const { ctx, page } = await open(adminState, size, theme, `/apps/${dep.id}?tab=environment`);
      const block = page.locator(LEAKS);
      await block.scrollIntoViewIfNeeded().catch(() => {});
      await sleep(400);
      const text = await block.innerText().catch(() => '');
      check(
        `admin image app ${tag}: the key is named`,
        /Environment, line 2/.test(text) && /credential for Stripe|Stripe credential/.test(text) && /sk_l…/.test(text),
        text.replace(/\n/g, ' | ').slice(0, 300),
      );
      await page.screenshot({ path: `${out}/admin-image-app-${tag}.png` });
      await ctx.close();
    }
  }
}

// ---- someone who may write the app and not create variables: the findings, no action
const writerState = await signin(browser, base, WRITER[0], WRITER[1]);
{
  const { ctx, page } = await open(writerState, sizes[0], 'dark', `/apps/${app.id}?tab=environment`);
  check('writer: sees the findings', (await page.locator(LEAK_ROWS).count()) === 2);
  check('writer: no Make it a secret', (await page.getByRole('button', { name: MAKE }).count()) === 0);
  check('writer: no "by hand" hint either (nothing they can do there)', (await page.locator('[data-leak-by-hand]').count()) === 0);
  await page.screenshot({ path: `${out}/writer-environment-1440-dark.png` });
  await ctx.close();
  const writer = await session(WRITER[0], WRITER[1]);
  const refused = await writer('write', 'MakeSecretFromFinding', {
    target: { type: 'App', id: app.id },
    field: 'environment',
    line: 2,
    col: 29,
    rule: 'dsn-password',
    name: 'LEAK_UI_X',
  }).then(
    () => 'done',
    (e) => e.status,
  );
  check('writer: the API refuses too', refused === 403, String(refused));
}

// ---- the admin makes one a secret, under a name of their own
{
  const { ctx, page } = await open(adminState, sizes[0], 'dark', `/apps/${app.id}?tab=environment`);
  await page.locator(LEAKS).getByRole('button', { name: MAKE }).first().click();
  await sleep(600);
  const dialog = page.locator('[role=dialog]').last();
  await dialog.locator('input').first().fill('9 lives');
  await sleep(300);
  check(
    'a name that is not one: the button is disabled and the field says why',
    (await dialog.getByRole('button', { name: MAKE }).isDisabled()) && /not starting with a digit/.test(await dialog.innerText()),
  );
  await dialog.locator('input').first().fill('LEAK_UI_DB_PASSWORD');
  await dialog.getByRole('button', { name: MAKE }).click();
  await page.waitForFunction(() => document.querySelectorAll(LEAK_ROWS).length === 1, null, { timeout: 15000 }).catch(() => {});
  await sleep(1200);
  check('after: one finding left', (await page.locator(LEAK_ROWS).count()) === 1);
  const now = await admin('read', 'GetApp', { app: app.id });
  check(
    'after: the text holds the reference',
    now.config.environment.split('\n')[1] === 'DATABASE_URL=postgres://app:${{ secrets.LEAK_UI_DB_PASSWORD }}@db:5432/app',
    now.config.environment.split('\n')[1].replace(PW, '<the value>'),
  );
  const v = (await admin('read', 'ListStoredSecrets')).secrets.find((x) => x.name === 'LEAK_UI_DB_PASSWORD');
  check('after: the secret exists, as a secret', !!v?.is_secret);
  await page.screenshot({ path: `${out}/admin-after-1440-dark.png` });
  await noValue(page, 'after');
  await ctx.close();
}

await browser.close();
console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exit(failed ? 1 : 0);
