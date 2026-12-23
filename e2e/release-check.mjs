// Run against a production build. Uses temporary data and does not deploy the example app.
import assert from 'node:assert/strict';
import { chromium, webkit } from 'playwright-core';
import { coreText } from '@vigil/shared/i18n/core';
import { checkSearch, checkPins } from './search.mjs';
import { checkServerLoad } from './server-load.mjs';
import { checkVolumeRefresh, checkBusiest, checkSlowSandboxReads, checkTableRefresh } from './table-refresh.mjs';
import { checkActivity, checkRunHistory, checkUnseen, checkWorkflowOutput } from './activity-status.mjs';
import { checkMixedGrants, checkPasswordHint, checkSignInSuggestion } from './settings-grants.mjs';
import { checkPastedAddresses, checkViewLoading } from './view-loading.mjs';
import { checkReadFailures } from './failed-reads.mjs';
import { checkEditForms } from './edit-forms.mjs';
import { checkFormAccess } from './form-access.mjs';
import { checkViewOnly } from './view-only.mjs';
import { checkAuditRefresh } from './audit-refresh.mjs';
import { checkEnvironmentDeletion } from './secret-environments.mjs';
import { checkTemplates } from './template-choice.mjs';
import { checkApiReference } from './api-reference.mjs';
import { checkSelection } from './selection.mjs';
import { checkAlertDestinations } from './alert-destinations.mjs';
import { checkAlertHistory, checkAlertLinks, checkAlertPages, checkAlertRecord } from './alert-history.mjs';
import { checkHeaderTabs } from './header-tabs.mjs';
import { checkSidebarWidth } from './sidebar-width.mjs';
import { checkShortcuts } from './shortcuts.mjs';
import { startCore } from '../packages/core/test/helpers.ts';

const logo = '/icons/icon.svg';
const core = await startCore({ approveSignUps: true, env: { VIGIL_MSB_BIN: '/nonexistent/msb', VIGIL_LOGO_URL: logo } });
const name = 'example-service-production';
const key = 'EXAMPLE_SERVICE_PASSWORD';
const header = '[data-page-slot] [data-page-part="0"]';

async function checkRefusal(browser) {
  const code = 'err.authRoutes.tooManyAttemptsTryAgainIn';
  const params = { Math: 17 };
  const query = new URLSearchParams({ login_error: coreText(code, params), login_code: code, login_params: JSON.stringify(params) });
  for (const language of ['en', 'de']) {
    const ctx = await browser.newContext({ locale: language, serviceWorkers: 'block', viewport: { width: 320, height: 760 } });
    try {
      await ctx.addInitScript((lang) => {
        localStorage.setItem('vigil:lang', lang);
        window.__vigilMissedWords = [];
      }, language);
      const page = await ctx.newPage();
      await page.goto(`${core.url}/?${query}`);
      await page
        .locator('form[data-sign-in]')
        .getByText(coreText(code, params, language), { exact: true })
        .waitFor({ timeout: 8000 });
      assert.deepEqual(await page.evaluate(() => window.__vigilMissedWords), []);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    } finally {
      await ctx.close();
    }
  }
  console.log('ok', browser.browserType().name(), 'sign-in errors are localized without a missing word or overflow');
}

async function check(browser, engine, app) {
  await core.write('SetUserLanguage', { language: 'en' });
  const ctx = await browser.newContext({ serviceWorkers: 'block', reducedMotion: 'reduce', viewport: { width: 1440, height: 900 } });
  const errors = [];
  const page = await ctx.newPage();
  const scripts = new Set();
  page.setDefaultTimeout(15000);
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('request', (r) => {
    if (r.resourceType() === 'script') scripts.add(new URL(r.url()).pathname);
  });
  const visit = async (path) => {
    await page.goto(core.url + path);
    await page.locator(header).first().waitFor();
    await page.evaluate(() => document.fonts.ready);
  };
  await page.goto(core.url + '/apps');
  await page.locator('form[data-sign-in]').waitFor();
  assert.equal(await page.locator('[data-sign-in-brand] img').getAttribute('src'), logo);
  assert.ok(![...scripts].some((s) => /\/(Shell|workspace|Dashboard|ResourceList)-/.test(s)), 'signed-out visitors skip private pages');
  // Some gateways send a sign-in page with HTTP 200 instead of forwarding the request.
  const intercept = (route) => route.fulfill({ contentType: 'text/html', body: '<html>gateway notice</html>' });
  await page.route('**/auth/login', intercept);
  try {
    const form = page.locator('form[data-sign-in]');
    await form.locator('input[autocomplete^=username]').fill('fixture');
    const password = form.locator('input[type=password]');
    await password.fill('example-fixture');
    await password.press('Enter');
    await form.getByText('HTTP 200', { exact: false }).first().waitFor();
    assert.doesNotMatch(await form.innerText(), /gateway notice/);
    console.log('ok', engine, 'a proxy page is reported on the sign-in form');
  } finally {
    await page.unroute('**/auth/login', intercept);
  }
  assert.ok(
    [...scripts].some((s) => /\/Login-/.test(s)),
    'sign-in loads separately',
  );
  scripts.clear();
  const login = await ctx.request.post(core.url + '/auth/login', { data: { username: 'admin', password: 'test-admin-pw' } });
  assert.ok(login.ok());
  // Sign-in already knows the brand. Refresh it with a long title and a broken image, without moving the menu.
  const slowReads = /\/api\/v1\/(ListAllResources|ListApprovalPolicies|GetCoreInfo)$/;
  const replies = Promise.withResolvers();
  let hostChecks = 0;
  const approvals = [];
  page.on('request', (r) => {
    if (r.url().endsWith('/ListMicrosandboxServers')) hostChecks++;
    if (/\/(ListApprovalPolicies|ListApprovalRequests|GetBreakGlass)$/.test(r.url())) approvals.push(r.url().split('/').pop());
  });
  const delayReads = async (route) => {
    await replies.promise;
    if (route.request().url().endsWith('/GetCoreInfo')) {
      const response = await route.fetch();
      await route.fulfill({
        response,
        json: {
          ...(await response.json()),
          title: 'Production infrastructure management and operations',
          logo_url: '/unreadable-logo.svg',
        },
      });
      return;
    }
    await route.continue();
  };
  await page.route('**/unreadable-logo.svg', (route) => route.fulfill({ contentType: 'image/svg+xml', body: 'invalid' }));
  await page.route(slowReads, delayReads);
  const links = page.locator('nav:has(a[href="/apps"]) a:visible');
  const menu = () => links.evaluateAll((items) => items.map((el) => [el.getAttribute('href'), el.getBoundingClientRect().top]));
  const sandboxes = page.locator('nav a[href="/sandboxes"]:visible');
  const badge = sandboxes.locator('[data-slot=sidebar-menu-badge]');
  await Promise.all([page.waitForRequest('**/ListAllResources'), page.waitForRequest('**/ListApprovalPolicies'), visit('/')]);
  const first = await menu();
  const brand = page.locator('[data-slot=sidebar-header] a[href="/"]').first();
  assert.equal(await brand.locator('img').count(), 1, 'show the configured logo before GetCoreInfo arrives');
  assert.equal(await brand.locator('img').getAttribute('src'), logo);
  await brand.locator('img').evaluate((img) => img.decode());
  for (const href of ['/sandboxes', '/swarms', '/approvals'])
    assert.ok(
      first.some(([path]) => path === href),
      href + ' missing on first draw',
    );
  const deliveredReads = Promise.all([
    page.waitForResponse('**/ListAllResources'),
    page.waitForResponse('**/ListApprovalPolicies'),
    page.waitForResponse('**/GetCoreInfo'),
  ]);
  replies.resolve();
  await deliveredReads;
  await page.unroute(slowReads, delayReads);
  await page.locator('[data-slot=sidebar-header] [title^="Production infrastructure"]').first().waitFor();
  await brand.locator('svg').waitFor();
  assert.equal(await brand.locator('img').count(), 0, 'replace unreadable images with the Vigil mark');
  await page.locator('nav a[href="/apps"] [data-slot=sidebar-menu-badge]').first().waitFor();
  assert.deepEqual(await menu(), first, 'loading counts moved the sidebar');
  const sandbox = await core.write('CreateSandbox', { name: 'menu-example', config: { server_id: 'local', image: 'alpine' } });
  try {
    await badge.waitFor();
    assert.equal(await badge.innerText(), '1');
    assert.deepEqual(await menu(), first);
  } finally {
    await core.write('DeleteSandbox', { sandbox: sandbox.id });
  }
  await badge.waitFor({ state: 'detached' });
  assert.deepEqual(await menu(), first);
  assert.equal(hostChecks, 0, 'the menu must not contact sandbox hosts');
  console.log('ok', engine, 'first menu positions stay fixed across delayed startup reads, creation and removal');
  assert.deepEqual(
    approvals.sort(),
    ['GetBreakGlass', 'ListApprovalPolicies', 'ListApprovalRequests'],
    'the first window reuses each approval read',
  );
  await visit('/apps');
  const link = page.locator('td[data-col=name] a', { hasText: name });
  await link.waitFor();
  await checkSearch(page, engine);
  const unrelated = /\/(Login|input-otp|codemirror|ContainerShell|WorkflowsPage|SecretsPage)-/;
  assert.deepEqual(
    [...scripts].filter((s) => unrelated.test(s)),
    [],
    'no unrelated code on Apps',
  );
  // Simulate a slow first navigation. The old content must stay on screen until the next destination is ready.
  const slow = /\/assets\/WorkflowsPage-[\w-]+\.js$/;
  let resume;
  const held = new Promise((resolve) => (resume = resolve));
  await page.route(slow, async (route) => {
    await held;
    await route.continue();
  });
  const requested = page.waitForRequest(slow);
  await page.locator('a[href="/workflows"]:visible').first().click();
  await requested;
  assert.ok(await link.isVisible());
  await page.locator('a[href="/secrets"]:visible').first().click();
  await page.locator('[data-matrix] tbody [data-reveal]').waitFor();
  const delivered = page.waitForResponse(slow);
  resume();
  await (await delivered).finished();
  await page.waitForTimeout(300);
  assert.equal(new URL(page.url()).pathname, '/secrets');
  await page.goBack();
  await link.waitFor();
  console.log('ok', engine, 'on-demand scripts, last navigation wins and Back restores Apps');
  await page.locator('td[data-col=more] button:visible').first().click();
  await page.getByRole('menuitem', { name: 'Export as YAML' }).click();
  const editor = page.locator('[data-slot=code-editor] .cm-content');
  await editor.waitFor();
  assert.ok((await editor.innerText()).includes(name));
  assert.ok(
    [...scripts].some((s) => /\/codemirror-/.test(s)),
    'the export loads the editor',
  );
  await page.keyboard.press('Escape');
  await editor.waitFor({ state: 'hidden' });
  console.log('ok', engine, 'on-demand YAML export displays the selected resource');
  // Settings has a separate navigation chunk. Both parts of the destination must arrive before replacing Apps.
  const navChunk = /\/assets\/SettingsNav-[\w-]+\.js$/;
  const releaseNav = Promise.withResolvers();
  await page.route(navChunk, async (route) => {
    await releaseNav.promise;
    await route.continue();
  });
  const navRequested = page.waitForRequest(navChunk);
  const settingsReady = page.waitForResponse(/\/assets\/SettingsHome-[\w-]+\.js$/);
  await page.locator('a[href="/settings"]:visible').first().click();
  await navRequested;
  await (await settingsReady).finished();
  assert.ok(await link.isVisible(), 'Apps must stay visible while the settings navigation loads');
  assert.ok(await sandboxes.isVisible());
  releaseNav.resolve();
  await page.locator('[data-settings-nav] a[href="/settings/users"]:visible').first().waitFor();
  assert.equal(new URL(page.url()).pathname, '/settings');
  console.log('ok', engine, 'Settings opens together with its navigation');
  await visit('/servers/local?tab=sandboxes');
  await page.getByRole('tab', { name: 'Sandboxes', selected: true }).waitFor();
  console.log('ok', engine, 'the server Sandboxes tab opens before the first sandbox exists');
  await checkHeaderTabs(page, visit, app);
  await checkTableRefresh(page, engine, visit, app);
  await checkBusiest(ctx, core, engine);
  await checkServerLoad(ctx, core, engine);
  await checkSlowSandboxReads(ctx, core, engine);
  await checkVolumeRefresh(ctx, core, engine);
  await checkAuditRefresh(ctx, core, engine);
  await checkPins(page, engine, core, visit);
  await checkActivity(ctx, core.url, app);
  await checkUnseen(ctx, core, engine);
  await checkWorkflowOutput(ctx, core);
  await checkRunHistory(ctx, core);
  await checkAlertHistory(ctx, core);
  await checkAlertPages(ctx, core);
  await checkAlertLinks(ctx, core);
  await checkAlertRecord(ctx, core);
  await checkSidebarWidth(page, engine);
  await checkShortcuts(page, engine);
  const fits = async (el) => {
    await el.waitFor();
    const clipped = await el.evaluate((n) => n.scrollWidth > n.clientWidth + 1 || n.getBoundingClientRect().right > innerWidth + 1);
    assert.ok(!clipped, String(el));
  };
  const stepName = 'Verify-production-database-replication';
  const narrowWorkflow = await core.write('CreateWorkflow', {
    name: 'layout-' + engine,
    config: { steps: [{ kind: 'call', name: stepName, call: 'Sleep', params: { duration_ms: 25 } }] },
  });
  const run = await core.run('RunWorkflow', { workflow: narrowWorkflow.id });
  assert.ok(run.success, core.logsOf(run));
  for (const [width, language] of [
    [320, 'en'],
    [375, 'de'],
  ]) {
    await core.write('SetUserLanguage', { language });
    await page.setViewportSize({ width, height: 844 });
    await visit('/apps');
    assert.equal(await page.locator('html').getAttribute('lang'), language);
    await page.locator('[data-slot=bottom-tabs-tab][data-tab=more]').click();
    const drawer = page.locator('[role=dialog] [data-slot=sidebar-content]');
    await drawer.waitFor();
    for (const path of ['sandboxes', 'swarms', 'approvals', 'alerts']) {
      assert.ok(await drawer.locator('a[href="/' + path + '"]').isVisible());
    }
    if (engine === 'webkit') {
      // WebKit exposes Base UI's focus guards to VoiceOver as buttons.
      const backwards = language === 'de' ? 'Vorheriges Bedienelement' : 'Previous control';
      const forwards = language === 'de' ? 'Nächstes Bedienelement' : 'Next control';
      await page.getByRole('button', { name: backwards, exact: true }).focus();
      await page.locator('[role=dialog] [data-slot=popover-trigger]:focus').waitFor();
      await page.getByRole('button', { name: forwards, exact: true }).focus();
      await page.locator('[role=dialog] a[href="/"]:focus').waitFor();
    }
    assert.ok(await drawer.evaluate((el) => el.scrollHeight <= el.clientHeight + 1), 'the full menu fits at 844px high');
    await page.keyboard.press('Escape');
    await drawer.waitFor({ state: 'hidden' });
    await fits(link);
    const all = page.locator('[data-filter-bar] [role=checkbox]:visible');
    await all.click();
    await page.locator('[data-slot=bulk-bar][data-open]').waitFor();
    await all.click();
    await page.locator('[data-slot=bulk-bar][data-open]').waitFor({ state: 'hidden' });
    await visit('/workflows/' + narrowWorkflow.id);
    const stepHeader = page.locator('[role=listitem] header').filter({ hasText: stepName }).first();
    await stepHeader.locator('.tabular-nums').last().waitFor();
    await fits(stepHeader.locator('b'));
    await fits(stepHeader);
    await visit('/apps/' + app.id);
    const serviceLink = page.locator('table a[href$="/services/web"]').first();
    await serviceLink.waitFor();
    await fits(serviceLink.locator('xpath=ancestor::div[@data-slot="table-container"][1]'));
    await serviceLink.click();
    await page.waitForURL('**/services/web');
    await page.locator('[data-slot=page-header-title]').first().waitFor();
    console.log('ok', engine, language, width, 'workflow name and timing fit, services fit and open');
    await visit('/secrets');
    await fits(page.locator('[data-matrix] tbody a', { hasText: key }));
    const cell = page.locator('[data-matrix] td[data-env=base]');
    const eye = cell.locator('[data-reveal]');
    await fits(eye);
    await eye.click();
    await cell.locator('[data-shown]').waitFor();
    await eye.click();
    await cell.locator('[data-shown]').waitFor({ state: 'detached' });
    assert.ok(await page.locator('[data-matrix]').evaluate((t) => t.parentElement.scrollWidth <= t.parentElement.clientWidth + 1));
    await visit('/');
    for (const el of await page.locator('[data-stat] [data-slot=stat-label] a').all()) await fits(el);
    console.log('ok', engine, language, width, 'names, selection, masked value controls and dashboard labels');
  }
  await core.write('DeleteWorkflow', { workflow: narrowWorkflow.id });
  await checkSelection(ctx, core, engine);
  await checkPasswordHint(ctx, core, engine);
  await checkSignInSuggestion(ctx, core, engine);
  await checkMixedGrants(ctx, core, engine);
  await checkReadFailures(ctx, core, engine);
  await checkViewLoading(ctx, core, engine);
  await checkPastedAddresses(ctx, core, engine);
  await checkFormAccess(ctx, core, engine);
  await checkEditForms(ctx, core, engine);
  await checkViewOnly(ctx, core, engine);
  await checkEnvironmentDeletion(ctx, core, engine);
  await checkTemplates(ctx, core, engine);
  await checkApiReference(ctx, core, engine);
  assert.deepEqual(errors, []);
  await ctx.close();
}

// A member can have permission to create apps and nowhere to deploy one. Test both outcomes on the first frame.
async function checkMember(browser, user, server) {
  for (const attach of [true, false]) {
    await core.write('GrantOnResource', {
      user_target: { type: 'User', id: user.id },
      resource_target: { type: 'Server', id: server.id },
      permission: { level: attach ? 'View' : 'Operate', specific: attach ? ['Attach', 'Terminal'] : [] },
    });
    const ctx = await browser.newContext({ serviceWorkers: 'block' });
    const page = await ctx.newPage();
    const gate = Promise.withResolvers();
    try {
      const login = await ctx.request.post(core.url + '/auth/login', { data: { username: user.username, password: 'test-member-pw' } });
      assert.ok(login.ok());
      let permissionRequests = 0;
      page.on('request', (req) => {
        if (req.url().endsWith('/GetPermission')) permissionRequests++;
      });
      const target = { type: 'Server', id: server.id };
      const warning = {
        id: 'notice',
        ts: Date.now(),
        type: 'ServerCpu',
        resolved: false,
        target,
        target_name: server.name,
        level: 'Warning',
        data: { cpu: 90 },
      };
      await page.route('**/ListAlerts', (route) =>
        route.fulfill({ json: route.request().postDataJSON().query?.resolved ? [] : [warning] }),
      );
      await page.route('**/ListAllResources', async (route) => {
        await gate.promise;
        await route.continue();
      });
      await Promise.all([page.waitForRequest('**/ListAllResources'), page.goto(core.url + '/')]);
      await page.locator('nav a[href="/sandboxes"]:visible').waitFor();
      const shortcut = page.locator('[data-slot=sidebar-header] [data-morph-key] button');
      assert.equal(await shortcut.isVisible(), attach);
      assert.equal(await page.locator('nav a[href="/audit"]').count(), 0);
      const response = page.waitForResponse('**/ListAllResources');
      gate.resolve();
      const { Server } = await (await response).json();
      await page.locator('nav a[href="/servers"] [data-slot=sidebar-menu-badge]').first().waitFor();
      assert.equal(await shortcut.isVisible(), attach);
      const destination = Server.find((s) => s.id === server.id);
      assert.equal(destination.can_attach, attach);
      assert.equal(destination.can_terminal, attach);
      assert.equal(destination.permission_level, attach ? 'View' : 'Operate');
      await page.locator('[data-dash=alerts]').waitFor();
      await page.getByRole('button', { name: '1 open alert' }).first().click();
      const allAlerts = page.getByRole('link', { name: 'All alerts' }).last();
      await allAlerts.waitFor();
      const dismiss = page.getByRole('button', { name: /^Dismiss:/ });
      assert.equal(await dismiss.count(), 0, 'dashboard and bell');
      await allAlerts.click();
      await page.getByRole('group', { name: 'Level' }).waitFor();
      assert.equal(await dismiss.count(), 0, 'Alerts page');
      const container = { name: 'worker', image: 'example', state: 'running', server_id: server.id, server_name: server.name };
      await page.route('**/ListAllContainers', (route) => route.fulfill({ json: [container] }));
      await page.route('**/ListAllContainerStats', (route) => route.fulfill({ json: [] }));
      await page.goto(core.url + '/containers');
      await page.getByRole('button', { name: 'More for worker' }).first().click();
      await page.getByRole('menuitem', { name: 'Logs', exact: true }).waitFor();
      assert.equal(await page.getByRole('menuitem', { name: 'Shell', exact: true }).isVisible(), attach);
      assert.equal(await page.getByRole('menuitem', { name: 'Restart', exact: true }).isVisible(), !attach);
      if (!attach) await checkAlertDestinations(page, core, user);
      assert.equal(permissionRequests, 0, 'alerts and containers share fleet access information');
    } finally {
      gate.resolve();
      await ctx.close();
    }
  }
  console.log('ok', browser.browserType().name(), 'deploy, alerts and container menus follow grants without per-target reads');
}

try {
  await core.as('menu-member', 'test-member-pw');
  const member = (await core.read('ListUsers')).find((u) => u.username === 'menu-member');
  const local = (await core.read('ListServers')).find((s) => s.name === 'local');
  const app = await core.write('CreateApp', {
    name,
    config: { server_id: 'local', compose: 'services:\n  web:\n    image: nginx:alpine\n' },
  });
  await core.write('CreateSecret', { path: '/', name: key, env: 'base', is_secret: true, value: 'test-only-placeholder' });
  for (const engine of [chromium, webkit]) {
    const browser = await engine.launch();
    try {
      await checkRefusal(browser);
      await check(browser, engine.name(), app);
      await checkMember(browser, member, local);
    } finally {
      await browser.close();
    }
  }
} finally {
  await core.stop();
}
