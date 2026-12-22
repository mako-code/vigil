#!/usr/bin/env node
// The Secrets list (Security › Secrets, /secrets, and its Syncs tab for admins) against a running Core
// (e2e/README.md), signed in as admin / vigil-admin-pw. It makes, through the API, a secret environment and a folder
// of names (all named sec-secrets-*), then: the matrix lists the folder's subfolder and names against the environments,
// a folder row goes in and the trail comes back out, the environment toggles narrow the columns, a value is revealed
// with its eye (RevealSecret, once) and masked again; New secret makes one and opens its page; Import previews a .env
// text and imports it; Export reads the chosen values as JSON; Move moves one to another folder; Delete asks first and
// deletes; New environment makes one. The Syncs tab is there for an admin and not for someone else (who reads no sync);
// someone who may only use secrets sees the names and never a value: no eye, no New secret, no Share or Rotate, and
// Core refuses them a reveal.
// Then the page in English and German, light and dark, at 390, 1440 and 1920 px, with the language switched live, and
// no console error and no failed request anywhere. Everything it made is removed.
//
// --throwaway, only against a Core whose data goes away after (e2e/ci-sync-seed.mjs's own, which also seeds a sync of
// Production's /shop with drift against a fake GitHub): Core has no call that removes a secrets password, so only there
// it sets one, and checks that the eye asks for it first (the unlock dialog), then shows the value, and that Lock now
// masks again; and it drives the Syncs tab: a sync opens under its row with every name's state, Ask GitHub, Push,
// Change, a new sync made and removed (which asks first). --docs (with --throwaway) also writes the user docs'
// screenshots (docs/site/public/shots/secrets-{light,dark}.jpg and secret-sync-{light,dark}.jpg, 1440 × 900):
//   npx vite build --outDir /tmp/secrets-dist --emptyOutDir      (from packages/web)
//   VIGIL_WEB_DIR=/tmp/secrets-dist node e2e/ci-sync-seed.mjs 18489 --then 'node e2e/security-secrets.mjs "$CORE" --throwaway --docs'
// The seed serves its fake GitHub while the suite runs and removes its Core's data afterwards.
//
//   node e2e/security-secrets.mjs <core> [<ui>] [<out dir>] [--throwaway] [--docs]
// <ui> is where the page is served: Core itself once the web is built into it (the default), or a Vite dev server that
// passes the API on to Core. Frames go to <out dir> (default e2e/.artifacts/security-secrets).
import { fileURLToPath } from 'node:url';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const throwaway = process.argv.includes('--throwaway');
const docs = throwaway && process.argv.includes('--docs');
const core = (args[0] ?? 'http://127.0.0.1:8460').replace(/\/$/, '');
const ui = (args[1] ?? core).replace(/\/$/, '');
const out = args[2] ?? fileURLToPath(new URL('.artifacts/security-secrets', import.meta.url));
mkdirSync(out, { recursive: true });
const tag = `sec-secrets-${Date.now().toString(36).slice(-5)}`;
const PASSWORD = 'Quiet-Harbor-7319!';
const SECRETS_PASSWORD = 'Lantern-Kestrel-4482!';

const failures = [];
const check = (ok, what) => {
  console.log(ok ? '  ok  ' : '  FAIL', what);
  if (!ok) failures.push(what);
};
/**
 * A message the window itself says on every page under the Vite dev server (not this page's: /apps says them too),
 * printed when seen and left out of the page's count: React's about use() in the router's page loader in German (lib/router.tsx Loaded).
 */
const SHELL = [/This library called use\(\) to suspend/];
const shellSaid = new Set();

// ------------------------------------------------------------------ the browser and the API
const browser = await chromium.launch();
/** a browser context signed in as `username`, the theme set before any page loads, with its own error list and calls */
async function open(username = 'admin', password = 'vigil-admin-pw', { theme = 'light', width = 1440, height = 900 } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, acceptDownloads: true });
  await ctx.addInitScript((th) => {
    try {
      if (!sessionStorage.getItem('e2e-theme-set')) {
        localStorage.setItem('vigil:theme', th);
        sessionStorage.setItem('e2e-theme-set', '1');
      }
    } catch {}
  }, theme);
  const res = await ctx.request.post(`${ui}/auth/login`, { data: { username, password } });
  check(res.ok(), `${username} signs in`);
  const page = await ctx.newPage();
  const errors = [];
  const calls = [];
  const said = (text) => {
    const shell = SHELL.find((re) => re.test(text));
    if (shell) shellSaid.add(text.split('\n')[0].slice(0, 120));
    else errors.push(text.split('\n')[0]);
  };
  page.on('console', (m) => m.type() === 'error' && said(m.text()));
  page.on('pageerror', (e) => said(String(e)));
  page.on('requestfailed', (r) => !/\/ws$/.test(r.url()) && errors.push(`failed ${r.url()} ${r.failure()?.errorText}`));
  page.on('response', (r) => r.status() >= 400 && errors.push(`${r.status()} ${r.url()}`));
  page.on('request', (r) => {
    const m = /\/api\/v1\/(\w+)/.exec(r.url());
    if (m) calls.push(m[1]);
  });
  const call = async (name, params = {}) => {
    const r = await ctx.request.post(`${ui}/api/v1/${name}`, { data: params });
    const body = await r.json().catch(() => null);
    if (!r.ok()) throw new Error(`${name}: ${r.status()} ${JSON.stringify(body)}`);
    return body;
  };
  return { ctx, page, errors, calls, call };
}
const admin = await open();
const { page, call } = admin;
await call('SetUserLanguage', { language: 'en' });
const shot = (p, n) => p.screenshot({ path: join(out, `${n}.png`) });
const settle = (p, ms = 700) => p.waitForTimeout(ms);
const slot = (p) => p.locator('[data-page-slot]');
/** the matrix's row of a name */
const row = (p, name) => slot(p).locator('[data-matrix] tbody tr[data-morph-key]', { has: p.getByText(name, { exact: true }) });
/** the names the matrix shows */
const names = (p) => slot(p).locator('[data-matrix] tbody tr[data-morph-key] td:nth-child(2) a').allInnerTexts();
const count = (list, name) => list.filter((x) => x === name).length;
/** the page's open dialog (an alert dialog for a question) */
const dialog = (p) => p.locator('[role=dialog], [role=alertdialog]').last();

const folder = `/${tag}`;
const env = `${tag}-stage`;
const made = { users: [], envs: [] };
const values = { base: `${tag}-base-pw`, stage: `${tag}-stage-pw` };
try {
  // ---------------------------------------------------------------- what to read
  if (!throwaway) {
    await call('CreateSecretEnvironment', { name: env, slug: env });
    made.envs.push(env);
    await call('SetSecrets', {
      env: 'base',
      changes: [
        { path: folder, name: 'DB_PASSWORD', value: values.base },
        { path: `${folder}/payments`, name: 'STRIPE_KEY', value: `${tag}-stripe` },
      ],
    });
    await call('SetSecrets', { env, changes: [{ path: folder, name: 'DB_PASSWORD', value: values.stage }] });
    await call('CreateSecret', { path: folder, name: 'LOG_LEVEL', env: 'base', value: 'info', is_secret: false });
    await call('CreateSecret', { path: folder, name: 'IMP_PLAIN', env: 'base', value: 'changeme', is_secret: false });

    // ---------------------------------------------------------------- the matrix
    await page.goto(`${ui}/secrets?path=${folder}`);
    await row(page, 'DB_PASSWORD').waitFor({ timeout: 20000 });
    await settle(page, 1000);
    const n = await names(page);
    check(count(n, 'DB_PASSWORD') === 1 && count(n, 'LOG_LEVEL') === 1, `the matrix lists the folder's names (${n.join(', ')})`);
    check(
      await slot(page).locator('[data-matrix] tr[data-folder] button', { hasText: 'payments' }).isVisible(),
      'its subfolder is a row first',
    );
    const heads = await slot(page).locator('[data-matrix] thead th').allInnerTexts();
    check(
      heads.includes('Base') && heads.includes(env) && heads.includes('Servers'),
      `a column per environment, then Servers (${heads.join(', ')})`,
    );
    const plain = await row(page, 'LOG_LEVEL').locator('td[data-env="base"]').innerText();
    check(plain.includes('info') && plain.includes('v1'), `a plain value shows as typed (${plain.replace(/\s+/g, ' ')})`);
    const inherited = await row(page, 'LOG_LEVEL').locator(`td[data-env="${env}"]`).innerText();
    check(/From base/.test(inherited), `a name with no value of its own takes the base (${inherited})`);
    check(
      (await page.locator('[data-matrix] tbody').innerText()).indexOf(values.base) === -1,
      'no secret value is on the page before its eye is pressed',
    );
    check(!admin.calls.includes('RevealSecret'), 'nothing is revealed by listing');
    await shot(page, 'matrix');

    // the folders: in, and out again by the trail
    await slot(page).locator('[data-matrix] tr[data-folder] button', { hasText: 'payments' }).click();
    await row(page, 'STRIPE_KEY').waitFor({ timeout: 10000 });
    check(new URL(page.url()).searchParams.get('path') === `${folder}/payments`, 'a folder row goes in (?path=)');
    await slot(page).locator('[data-folders] button', { hasText: tag }).click();
    await row(page, 'DB_PASSWORD').waitFor({ timeout: 10000 });
    check(new URL(page.url()).searchParams.get('path') === folder, 'the trail goes back up');

    // the environments shown
    await slot(page).locator(`[data-env-filter] [data-env="${env}"]`).click();
    await settle(page);
    const only = await slot(page).locator('[data-matrix] thead th').allInnerTexts();
    check(only.includes(env) && !only.includes('Base'), `a toggle narrows the columns to that environment (${only.join(', ')})`);
    check(new URL(page.url()).searchParams.get('env') === env, 'the choice is in the address (?env=)');
    await slot(page).locator(`[data-env-filter] [data-env="${env}"]`).click();
    await settle(page);

    // the search
    await slot(page).locator('[data-filter-bar] input[type=search]').fill('LOG');
    await settle(page);
    check((await names(page)).join() === 'LOG_LEVEL', 'Find a name narrows the rows');
    await slot(page).locator('[data-filter-bar] input[type=search]').fill('');
    await settle(page);

    // ---------------------------------------------------------------- the eye
    const cell = row(page, 'DB_PASSWORD').locator('td[data-env="base"]');
    await cell.locator('[data-reveal]').click();
    await cell.locator('[data-shown]').waitFor({ timeout: 10000 });
    await page.waitForFunction(
      ([sel, v]) => document.querySelector(sel)?.textContent?.includes(v),
      [`[data-matrix] tr[data-morph-key] td[data-env="base"] [data-shown]`, values.base],
      { timeout: 10000 },
    );
    check(admin.calls.filter((c) => c === 'RevealSecret').length === 1, 'the eye reads that one value (RevealSecret, once)');
    await shot(page, 'revealed');
    await cell.locator('[data-reveal]').click();
    await settle(page, 1500);
    check(!(await cell.locator('[data-shown]').count()), 'pressed again, it is masked again');

    // ---------------------------------------------------------------- New secret
    await slot(page).locator('[data-new-secret]').first().click();
    const ns = dialog(page);
    await ns.waitFor({ timeout: 5000 });
    await ns.getByLabel('Name', { exact: true }).fill('NEW_TOKEN');
    await ns.getByLabel('The value in Base').fill(`${tag}-new`);
    await ns.getByLabel('What it is for').fill('made by the e2e');
    await shot(page, 'new-secret');
    await ns.locator('[data-make-secret]').click();
    await page.waitForURL(/\/secrets\/s\//, { timeout: 15000 });
    // The address changes before the detail reads finish. Check the rendered secret and return through the app's history.
    await slot(page).getByRole('heading', { name: 'NEW_TOKEN', exact: true }).waitFor({ timeout: 10000 });
    const base = slot(page).locator('[data-values] [data-key="base"]');
    await base.locator('[data-reveal]').waitFor({ timeout: 10000 });
    check(
      !(await base.locator('[data-shown]').count()) && !(await base.innerText()).includes(`${tag}-new`),
      'New secret opens its page with a masked Base value',
    );
    await page.goBack();
    await row(page, 'NEW_TOKEN').waitFor({ timeout: 10000 });
    check(new URL(page.url()).searchParams.get('path') === folder, 'Back returns to the folder with the new name in the matrix');

    // ---------------------------------------------------------------- Import
    await slot(page).locator('[data-import]').first().click();
    const im = dialog(page);
    await im.waitFor({ timeout: 5000 });
    await im.getByLabel('A .env file').fill('IMP_ONE=one\nIMP_TWO=two\nIMP_PLAIN=live\n');
    await im.getByRole('button', { name: 'Preview' }).click();
    await im.locator('[data-preview]').waitFor({ timeout: 10000 });
    const preview = await im.locator('[data-preview]').innerText();
    check(/2 new, 1 changed, 0 the same/.test(preview), `Preview says what it would do (${preview.split('\n')[0]})`);
    check(
      /IMP_PLAIN\s+plain until now, becomes a secret/.test(preview) && /earlier versions too/.test(preview),
      'Preview says which plain name becomes a secret',
    );
    await shot(page, 'import-preview');
    await im.getByRole('button', { name: 'Import 3 values' }).click();
    await row(page, 'IMP_TWO').waitFor({ timeout: 15000 });
    check(true, 'Import 3 values imports them');
    check(!(await row(page, 'IMP_PLAIN').innerText()).includes('live'), 'the name that was plain shows no value any more');

    // ---------------------------------------------------------------- Export
    await row(page, 'DB_PASSWORD').getByRole('checkbox').click();
    await row(page, 'LOG_LEVEL').getByRole('checkbox').click();
    await page.getByRole('button', { name: 'Export…' }).click();
    const ex = dialog(page);
    await ex.waitFor({ timeout: 5000 });
    await ex.getByRole('radio', { name: 'JSON' }).click();
    const before = admin.calls.filter((c) => c === 'RevealSecret').length;
    await ex.getByRole('button', { name: 'Export', exact: true }).click();
    await ex.locator('[data-exported]').waitFor({ timeout: 10000 });
    const json = JSON.parse(await ex.locator('[data-exported]').innerText());
    check(json.DB_PASSWORD === values.base && json.LOG_LEVEL === 'info', 'Export reads the chosen values in Base as JSON');
    check(
      admin.calls.filter((c) => c === 'RevealSecret').length === before + 1,
      'a secret is read as the eye reads it, a plain value as listed',
    );
    const [dl] = await Promise.all([page.waitForEvent('download'), ex.locator('[data-export-download]').click()]);
    check(dl.suggestedFilename() === 'base.json', `Download saves base.json (${dl.suggestedFilename()})`);
    const file = readFileSync(await dl.path(), 'utf8');
    check(JSON.parse(file).DB_PASSWORD === values.base, 'the file holds what was shown');
    await shot(page, 'exported');
    await ex.getByRole('button', { name: 'Close' }).first().click();
    await ex.waitFor({ state: 'hidden', timeout: 5000 });
    await page.keyboard.press('Escape');
    await settle(page);

    // ---------------------------------------------------------------- Move
    await row(page, 'IMP_ONE').getByRole('checkbox').click();
    await page.getByRole('button', { name: 'Move…' }).click();
    const mv = dialog(page);
    await mv.waitFor({ timeout: 5000 });
    await mv.getByLabel('To the folder').fill(`${folder}/moved`);
    await mv.getByRole('button', { name: 'Move', exact: true }).click();
    await row(page, 'IMP_ONE').waitFor({ state: 'detached', timeout: 15000 });
    await slot(page).locator('[data-matrix] tr[data-folder] button', { hasText: 'moved' }).waitFor({ timeout: 10000 });
    check(true, 'Move moves it to another folder (a folder row for it)');

    // ---------------------------------------------------------------- Delete
    await row(page, 'IMP_TWO').getByRole('checkbox').click();
    await page.getByRole('button', { name: 'Delete' }).click();
    const q = page.getByRole('alertdialog');
    await q.waitFor({ timeout: 5000 });
    check(/Delete 1 secret\?/.test(await q.innerText()), 'Delete asks first, naming the count');
    await shot(page, 'delete-asks');
    await q.getByRole('button', { name: 'Delete' }).click();
    await row(page, 'IMP_TWO').waitFor({ state: 'detached', timeout: 15000 });
    check(true, 'and deletes it');

    // ---------------------------------------------------------------- New environment
    await slot(page).locator('[data-new-env]').click();
    const ne = dialog(page);
    await ne.waitFor({ timeout: 5000 });
    await ne.getByLabel('Name', { exact: true }).fill(`${tag}-qa`);
    check((await ne.innerText()).includes(`Its slug: ${tag}-qa`), 'New environment says its slug');
    await ne.locator('[data-make-env]').click();
    made.envs.push(`${tag}-qa`);
    await slot(page)
      .locator('[data-envs] a', { hasText: `${tag}-qa` })
      .waitFor({ timeout: 10000 });
    check(true, 'and makes it: it is in Environments');

    // ---------------------------------------------------------------- the Syncs tab
    await slot(page).getByRole('tab', { name: 'Syncs' }).click();
    await page.waitForURL(/tab=syncs/, { timeout: 5000 });
    await settle(page, 1200);
    check(admin.calls.includes('ListSecretSyncs'), 'an admin has the Syncs tab (?tab=syncs), which reads the syncs');
    await page.getByRole('button', { name: 'New sync' }).click();
    const sd = dialog(page);
    await sd.waitFor({ timeout: 5000 });
    check((await sd.innerText()).includes('Repository'), 'New sync opens its dialog');
    await page.keyboard.press('Escape');
    await sd.waitFor({ state: 'hidden', timeout: 5000 });
    await shot(page, 'syncs');
    check(admin.errors.length === 0, `admin: no console errors or failed requests (${admin.errors.slice(0, 5).join(' | ')})`);

    // ---------------------------------------------------------------- someone who is not an admin
    const bob = await call('CreateLocalUser', { username: `${tag}-bob`, password: PASSWORD });
    made.users.push(bob.id);
    const b = await open(`${tag}-bob`, PASSWORD);
    await b.page.goto(`${ui}/secrets?tab=syncs`);
    await slot(b.page).locator('h1, [data-slot=page-header-title]').first().waitFor({ timeout: 15000 });
    await settle(b.page, 1500);
    check(!(await slot(b.page).getByRole('tab', { name: 'Syncs' }).count()), 'someone else has no Syncs tab');
    check(!b.calls.includes('ListSecretSyncs'), '?tab=syncs lands on the secrets for them, with no read of the syncs');
    check(!(await b.page.locator('[data-new-env]').count()), 'nor New environment');
    await shot(b.page, 'not-admin');
    // someone who may only use secrets (everyone may, in an environment nothing protects): the names, never a value
    const useValue = `${tag}-use-only-pw`;
    const useOnly = await call('CreateSecret', { path: folder, name: 'USE_ONLY', env: 'base', value: useValue, is_secret: true });
    await b.page.goto(`${ui}/secrets?path=${folder}`);
    await row(b.page, 'USE_ONLY').waitFor({ timeout: 15000 });
    await settle(b.page, 800);
    check((await names(b.page)).includes('USE_ONLY'), 'someone who may use secrets sees the names');
    check(!(await b.page.locator('[data-reveal]').count()), '… with no eye');
    check(!(await b.page.locator('[data-new-secret]').count()), '… and no New secret');
    check(!(await b.page.locator('body').innerText()).includes(useValue), '… and no value anywhere on the page');
    const useId = useOnly?.id ?? (await call('ListStoredSecrets', { path: folder })).secrets.find((x) => x.name === 'USE_ONLY')?.id;
    await b.page.goto(`${ui}/secrets/s/${useId}`);
    await slot(b.page).locator('[data-page-part="0"]').first().waitFor({ timeout: 15000 });
    await settle(b.page, 1000);
    check(
      !(await b.page.locator('[data-reveal], [data-share-secret], [data-rotate], [data-change]').count()),
      "… a secret's page with no eye, Share, Rotate now or Set value",
    );
    await shot(b.page, 'use-only-secret');
    const refused = await b.ctx.request.post(`${ui}/api/v1/RevealSecret`, { data: { id: useId, env: 'base' } });
    check(refused.status() === 403, `… and Core refuses them a reveal (${refused.status()})`);
    check(b.errors.length === 0, `the other person: no console errors or failed requests (${b.errors.slice(0, 5).join(' | ')})`);
    await b.ctx.close();
  }

  // ---------------------------------------------------------------- the secrets password (a throwaway Core)
  if (throwaway) {
    const shop = '/shop';
    if (docs) {
      // the docs' frames: a folder with a few environments, before anything below changes it (made once: a second run
      // on the same Core finds them there)
      const seed = (name, params) => call(name, params).catch(() => {});
      await seed('CreateSecretEnvironment', { name: 'Staging', slug: 'staging' });
      await seed('SetSecrets', {
        env: 'base',
        changes: [
          { path: shop, name: 'DATABASE_URL', value: 'postgres://shop:seed-only@db/shop' },
          { path: shop, name: 'SESSION_SECRET', value: 'seed-only-session-base' },
        ],
      });
      await seed('CreateSecret', {
        path: shop,
        name: 'LOG_LEVEL',
        env: 'base',
        value: 'info',
        is_secret: false,
        description: 'How much the shop logs',
      });
      await seed('SetSecrets', { env: 'staging', changes: [{ path: shop, name: 'STRIPE_KEY', value: 'seed-only-stripe-test' }] });
      await seed('SetSecrets', { env: 'base', changes: [{ path: `${shop}/payments`, name: 'WEBHOOK_SECRET', value: 'seed-only-hook' }] });
      for (const theme of ['light', 'dark']) {
        const v = await open('admin', 'vigil-admin-pw', { theme });
        await v.page.goto(`${ui}/secrets?path=${shop}`);
        await row(v.page, 'DATABASE_URL').waitFor({ timeout: 20000 });
        await settle(v.page, 2600);
        await v.page.screenshot({
          path: fileURLToPath(new URL(`../docs/site/public/shots/secrets-${theme}.jpg`, import.meta.url)),
          type: 'jpeg',
          quality: 85,
        });
        await v.page.goto(`${ui}/secrets?tab=syncs`);
        await slot(v.page).locator('[data-syncs] [data-pick]').first().click();
        await slot(v.page).locator('[data-sync-items] [role=row]').first().waitFor({ timeout: 15000 });
        await settle(v.page, 2000);
        await v.page.screenshot({
          path: fileURLToPath(new URL(`../docs/site/public/shots/secret-sync-${theme}.jpg`, import.meta.url)),
          type: 'jpeg',
          quality: 85,
        });
        check(v.errors.length === 0, `docs ${theme}: no console errors or failed requests (${v.errors.slice(0, 5).join(' | ')})`);
        await v.ctx.close();
      }
      check(true, 'the docs’ four screenshots are written');
    }

    // the Syncs tab, against the seed's fake GitHub
    await page.goto(`${ui}/secrets?tab=syncs`);
    const first = slot(page).locator('[data-syncs] tr[data-key]').first();
    await first.waitFor({ timeout: 20000 });
    check(
      /shop-production/.test(await first.innerText()) && /drifted/.test(await first.innerText()),
      'a sync with drift says so in its row',
    );
    await first.locator('[data-pick]').click();
    const items = slot(page).locator('[data-sync-items] [role=row]');
    await items.first().waitFor({ timeout: 15000 });
    const states = await slot(page)
      .locator('[data-sync-items] [role=row]')
      .evaluateAll((rs) => rs.map((r) => r.getAttribute('data-state')));
    check(
      ['drifted', 'missing', 'changed', 'new', 'unusable', 'unmanaged'].every((s) => states.includes(s)),
      `it opens under its row, every name with where it stands (${[...new Set(states)].join(', ')})`,
    );
    check(new URL(page.url()).searchParams.get('item') !== null, 'the open sync is in the address (?item=)');
    await shot(page, 'sync-open');
    await slot(page).locator('[data-sync-check]').click();
    await page
      .waitForFunction(() => /Up to date|No answer/.test(document.querySelector('[data-sync-check]')?.textContent ?? ''), null, {
        timeout: 15000,
      })
      .catch(() => {});
    const asked = await slot(page).locator('[data-sync-check]').innerText();
    if (asked !== 'Up to date') console.log((await slot(page).locator('[data-sync-open]').innerHTML()).slice(0, 3000));
    check(
      asked === 'Up to date',
      `Ask GitHub asks it, and says Up to date (${asked}: ${(await slot(page).locator('[data-sync-open] [data-slot=alert]').allInnerTexts()).join(' ')})`,
    );
    await settle(page, 2600);
    await slot(page).locator('[data-sync-apply]').click();
    await slot(page).getByRole('button', { name: 'Pushed' }).waitFor({ timeout: 20000 });
    await settle(page, 2600);
    check(
      /Nothing to push/.test(await slot(page).locator('[data-sync-apply]').innerText()),
      'Push pushes what waits, and nothing waits after',
    );
    await shot(page, 'sync-pushed');
    await slot(page).locator('[data-sync-edit]').click();
    const ch = dialog(page);
    await ch.waitFor({ timeout: 5000 });
    check((await ch.getByLabel('Repository').inputValue()) === 'acme/shop', 'Change opens the sync as it is saved');
    await page.keyboard.press('Escape');
    await ch.waitFor({ state: 'hidden', timeout: 5000 });
    // a new one, made and removed
    await page.getByRole('button', { name: 'New sync' }).click();
    const nsy = dialog(page);
    await nsy.waitFor({ timeout: 5000 });
    await nsy.getByLabel('Name', { exact: true }).fill(`${tag}-sync`);
    await nsy.getByLabel('Repository').fill('acme/api');
    await nsy.locator('[data-sync-save]').click();
    await nsy.waitFor({ state: 'hidden', timeout: 15000 });
    const mine = slot(page).locator('[data-syncs] tr[data-key]', { hasText: `${tag}-sync` });
    await mine.waitFor({ timeout: 10000 });
    check(true, 'New sync makes one, opened under its row');
    await slot(page).locator('[data-sync-remove]').click();
    const rq = page.getByRole('alertdialog');
    await rq.waitFor({ timeout: 5000 });
    check(/Remove .*\?/.test(await rq.innerText()), 'Remove asks first');
    await rq.getByRole('button', { name: 'Remove sync' }).click();
    await mine.waitFor({ state: 'detached', timeout: 10000 });
    check(true, 'and removes it');

    // the secrets password: the eye asks for it first
    await call('SetSecretsPassword', { password: SECRETS_PASSWORD });
    const s = await open('admin', 'vigil-admin-pw');
    await s.page.goto(`${ui}/secrets?path=/shop`);
    const r = row(s.page, 'STRIPE_KEY');
    await r.waitFor({ timeout: 20000 });
    await settle(s.page, 1200);
    const prod = r.locator('td[data-env="production"]');
    await prod.locator('[data-reveal]').click();
    const unlock = s.page.getByRole('dialog', { name: 'Show secrets' });
    await unlock.waitFor({ timeout: 10000 });
    check(!s.calls.includes('RevealSecret'), 'with a secrets password set, the eye asks for it first, and reads nothing yet');
    await settle(s.page);
    await shot(s.page, 'unlock-asks');
    await unlock.locator('input').fill(SECRETS_PASSWORD);
    await unlock.getByRole('button', { name: 'Show secrets' }).click();
    await unlock.waitFor({ state: 'hidden', timeout: 10000 });
    await prod.locator('[data-shown]').waitFor({ timeout: 10000 });
    check(
      s.calls.includes('UnlockSecrets') && s.calls.filter((c) => c === 'RevealSecret').length === 1,
      'then the value is read and shown',
    );
    await shot(s.page, 'unlocked-revealed');
    await s.page.getByRole('button', { name: 'Lock now' }).click();
    await settle(s.page, 1500);
    // a value shown stays its 20 seconds: pressed, it is masked; pressed again, it is asked for again
    await prod.locator('[data-reveal]').click();
    await settle(s.page, 1200);
    check(!(await prod.locator('[data-shown]').count()), 'the eye masks the value again');
    await prod.locator('[data-reveal]').click();
    await unlock.waitFor({ timeout: 10000 });
    check(true, 'Lock now ends the grant: the eye asks again');
    await unlock.getByRole('button', { name: 'Cancel' }).click();
    check(
      s.errors.filter((e) => !/RevealSecret/.test(e)).length === 0,
      `the password's flow: no console errors (${s.errors.slice(0, 5).join(' | ')})`,
    );
    await s.ctx.close();
  }

  // ---------------------------------------------------------------- more environments than the card is wide
  // With five environments and more at 1440 the matrix is wider than its card. Every column is reachable: the table
  // scrolls sideways under the name column, which stays in place with its heading, and an arrow at the card's edge
  // says there is more (without it, the Servers column would look as if it were not there).
  if (!throwaway) {
    for (const n of ['a', 'b', 'c', 'd']) {
      await call('CreateSecretEnvironment', { name: `${tag}-wide-${n}`, slug: `${tag}-wide-${n}` });
      made.envs.push(`${tag}-wide-${n}`);
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${ui}/secrets?path=${folder}`);
    await slot(page).locator('[data-matrix] tbody tr').first().waitFor({ timeout: 15000 });
    await settle(page, 900);
    /** where the matrix stands: what is in view, which edges have more, where the held name column is */
    const stand = () =>
      page.evaluate(() => {
        const table = document.querySelector('[data-matrix]');
        const box = table.parentElement;
        const view = box.getBoundingClientRect();
        const heads = [...table.tHead.rows[0].cells];
        const name = heads[1].getBoundingClientRect();
        const last = heads.at(-1).getBoundingClientRect();
        const cue = table.closest('[data-scroll-cue]');
        const edge = (side) => cue.querySelector(`[data-scroll-cue-edge=${side}]`)?.getBoundingClientRect();
        // what is drawn on top where the Name heading stands: the heading itself, not one that scrolled under it
        const top = document.elementFromPoint(name.left + 12, name.top + name.height / 2);
        const cell = table.tBodies[0].rows[0].cells[1].getBoundingClientRect();
        const under = document.elementFromPoint(cell.left + 12, cell.top + cell.height / 2);
        return {
          columns: heads.length,
          more: cue.getAttribute('data-more-columns') ?? '',
          over: box.scrollWidth - box.clientWidth,
          scrolled: Math.round(box.scrollLeft),
          nameAt: Math.round(name.left - view.left),
          gap: name.left - heads[0].getBoundingClientRect().right,
          namesAligned: [...table.tBodies[0].rows].every((r) => Math.abs(r.cells[1].getBoundingClientRect().left - name.left) < 1),
          nameOnTop: heads[1].contains(top),
          nameCellOnTop: table.tBodies[0].rows[0].cells[1].contains(under),
          lastInView: last.left >= view.left - 1 && last.right <= view.right + 1,
          lastWord: heads.at(-1).textContent.trim(),
          rightEdge: edge('right') ? Math.round(view.right - edge('right').right) : null,
          leftEdge: edge('left') ? Math.round(edge('left').left - name.right) : null,
          focusable: box.tabIndex === 0 && box.getAttribute('role') === 'region',
        };
      });
    const before = await stand();
    check(before.columns >= 9 && before.over > 100, `the matrix is wider than its card (${before.columns} columns, ${before.over}px more)`);
    check(before.lastWord === 'Servers' && !before.lastInView, 'the Servers column is off-screen at first');
    check(
      before.more === 'right' && before.rightEdge !== null && Math.abs(before.rightEdge) <= 2,
      `an arrow at the card's right edge says so (${before.more})`,
    );
    check(before.focusable, 'the table is a named region the keyboard can scroll');
    await shot(page, 'matrix-wide-1440');
    // the arrow brings the next columns in; the name column and its heading stay where they are
    const arrow = page.locator('[data-scroll-cue-edge=right] button');
    check((await arrow.getAttribute('title')) === 'More columns to the right', 'the arrow says what it is for');
    await arrow.click();
    await settle(page, 400);
    const mid = await stand();
    check(mid.scrolled > 100, `a press on it scrolls the columns (${mid.scrolled}px)`);
    check(mid.nameAt === before.nameAt, `the name column stays in place (${before.nameAt} → ${mid.nameAt})`);
    check(Math.abs(before.gap) < 1 && Math.abs(mid.gap) < 1, 'the selection column ends where the Name column starts');
    check(before.namesAligned && mid.namesAligned, 'folder and secret names stay aligned with the Name heading');
    check(mid.nameOnTop && mid.nameCellOnTop, 'its heading and its cells stay on top of what scrolls under them');
    check(
      mid.more.includes('left') && mid.leftEdge !== null && Math.abs(mid.leftEdge) <= 2,
      `an arrow after the name column leads back (${mid.more}; ${mid.leftEdge}px from it)`,
    );
    await shot(page, 'matrix-wide-1440-scrolled');
    for (let i = 0; i < 8 && (await stand()).more.includes('right'); i++) {
      await arrow.click();
      await settle(page, 300);
    }
    const end = await stand();
    check(end.lastInView && !end.more.includes('right'), `every column is reachable: Servers is in view at the end (${end.more})`);
    check(end.nameAt === before.nameAt && end.nameOnTop && end.namesAligned, 'with the name column still in place');
    await shot(page, 'matrix-wide-1440-end');
    // and back with the keyboard alone: the region scrolls with the arrow keys (the browser glides there: wait for it)
    await page.locator('[data-matrix]').locator('xpath=..').focus();
    for (let i = 0; i < 40; i++) await page.keyboard.press('ArrowLeft');
    await page
      .waitForFunction(() => document.querySelector('[data-matrix]').parentElement.scrollLeft === 0, null, { timeout: 8000 })
      .catch(() => {});
    await settle(page, 300);
    const home = await stand();
    check(home.scrolled === 0 && home.more === 'right', `the arrow keys scroll it back (${home.scrolled}px, ${home.more})`);
    // German too: the arrow's words
    await call('SetUserLanguage', { language: 'de' });
    await page.reload();
    await slot(page).locator('[data-matrix] tbody tr').first().waitFor({ timeout: 15000 });
    await settle(page, 900);
    check((await arrow.getAttribute('title')) === 'Weitere Spalten rechts', 'in German the arrow says "Weitere Spalten rechts"');
    await call('SetUserLanguage', { language: 'en' });
    await page.reload();
    await slot(page).locator('[data-matrix] tbody tr').first().waitFor({ timeout: 15000 });
    // The shell moves the page when its sidebar becomes a drawer. Match the arrows to the actual scroll position.
    await page.setViewportSize({ width: 840, height: 900 });
    await arrow.click();
    await slot(page).locator('[data-scroll-cue-edge=left]').waitFor({ timeout: 5000 });
    await page.setViewportSize({ width: 640, height: 900 });
    await page.locator('[data-slot=page-shell][data-mode=tablet]').waitFor({ timeout: 5000 });
    await settle(page, 400);
    const tablet = await stand();
    check(
      tablet.more.includes('left') === tablet.scrolled > 1 && tablet.more.includes('right') === tablet.scrolled < tablet.over - 1,
      `after resizing, arrows point only to off-screen columns (${tablet.scrolled}px, ${tablet.more})`,
    );
    // on a phone every environment is a line under its name, and so is Servers: nothing to scroll sideways
    await page.setViewportSize({ width: 390, height: 844 });
    await settle(page, 900);
    const phone = await page.evaluate(() => {
      const table = document.querySelector('[data-matrix]');
      const box = table.parentElement;
      return { over: box.scrollWidth - box.clientWidth, more: table.closest('[data-scroll-cue]').getAttribute('data-more-columns') ?? '' };
    });
    check(phone.over <= 1 && !phone.more, `at 390 the matrix has no column off-screen (${phone.over}px, "${phone.more}")`);
    await shot(page, 'matrix-wide-390');
    await page.setViewportSize({ width: 1440, height: 900 });
    for (const n of ['a', 'b', 'c', 'd']) {
      await call('DeleteSecretEnvironment', { env: `${tag}-wide-${n}`, confirm: `${tag}-wide-${n}` });
      made.envs.splice(made.envs.indexOf(`${tag}-wide-${n}`), 1);
    }
  }

  // ---------------------------------------------------------------- the language switched live
  const at = throwaway ? '/secrets?path=/shop' : `/secrets?path=${folder}`;
  await page.goto(ui + at);
  await slot(page).locator('[data-matrix] tbody tr').first().waitFor({ timeout: 15000 });
  await settle(page);
  for (const [lang, name, tab, section] of [
    ['de', 'Deutsch', 'Syncs', 'Umgebungen'],
    ['en', 'English', 'Syncs', 'Environments'],
  ]) {
    await page.getByRole('button', { name: /(Your account|Dein Konto)$/ }).click();
    await page.getByRole('radio', { name }).click();
    await page.locator(`html[lang="${lang}"]`).waitFor({ timeout: 10000 });
    await page.keyboard.press('Escape');
    await slot(page).getByText(section, { exact: true }).waitFor({ timeout: 10000 });
    const tabs = await slot(page).getByRole('tab').allInnerTexts();
    const text = await slot(page).innerText();
    check(tabs.includes(tab) && text.includes(section), `the page follows the switch to ${name} live (${tabs.join(', ')}; ${section})`);
    await shot(page, `switched-to-${name}`);
  }

  // ---------------------------------------------------------------- every language, theme and width
  for (const lang of ['en', 'de'])
    for (const theme of ['light', 'dark']) {
      const v = await open('admin', 'vigil-admin-pw', { theme });
      await v.call('SetUserLanguage', { language: lang });
      for (const width of [390, 1440, 1920]) {
        await v.page.setViewportSize({ width, height: 900 });
        for (const tab of ['secrets', 'syncs']) {
          await v.page.goto(ui + (tab === 'secrets' ? at : '/secrets?tab=syncs'));
          await slot(v.page)
            .locator(tab === 'secrets' ? '[data-matrix] tbody tr' : '[data-syncs], [data-syncs-empty]')
            .first()
            .waitFor({ timeout: 15000 });
          await settle(v.page, 1200);
          check((await v.page.evaluate(() => document.documentElement.lang)) === lang, `${tab} ${lang} ${theme} ${width}: in ${lang}`);
          const wide = await v.page.evaluate(() => {
            const slot = document.querySelector('[data-page-slot]');
            return Math.max(document.documentElement.scrollWidth - window.innerWidth, slot ? slot.scrollWidth - slot.clientWidth : 0);
          });
          check(wide <= 0, `${tab} ${lang} ${theme} ${width}: no sideways scroll (${wide})`);
          await v.page.screenshot({ path: join(out, `${tab}-${lang}-${theme}-${width}.png`), fullPage: true });
        }
      }
      check(v.errors.length === 0, `${lang} ${theme}: no console errors or failed requests (${v.errors.slice(0, 5).join(' | ')})`);
      await v.call('SetUserLanguage', { language: 'en' });
      await v.ctx.close();
    }
} catch (e) {
  check(false, `the run stopped: ${e.message}`);
  await shot(page, 'stopped').catch(() => {});
} finally {
  // remove what was made
  if (!throwaway) {
    const all = await call('ListStoredSecrets', { path: folder, recursive: true }).catch(() => ({ secrets: [] }));
    for (const s of all.secrets) await call('DeleteSecret', { id: s.id }).catch((e) => check(false, `remove ${s.key}: ${e.message}`));
    for (const e of made.envs)
      await call('DeleteSecretEnvironment', { env: e, confirm: e }).catch((x) => check(false, `remove the environment ${e}: ${x.message}`));
    for (const id of made.users)
      await call('DeleteUser', { user: id, force: true }).catch((e) => check(false, `remove the user ${id}: ${e.message}`));
  }
  await call('SetUserLanguage', { language: 'en' }).catch(() => {});
  await browser.close();
}
if (shellSaid.size) console.log(`\nsaid by the window on every page, not this one's:\n  ${[...shellSaid].join('\n  ')}`);
console.log(failures.length ? `\n${failures.length} failed` : '\nall passed');
process.exit(failures.length ? 1 : 0);
