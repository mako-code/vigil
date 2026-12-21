#!/usr/bin/env node
// Status, scope and reporting. A fresh, agent-free Core per engine. No running instance needed.
//   node e2e/operational-status.mjs --both
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { checkInBrowsers } from './browser-core.mjs';

await checkInBrowsers({ env: { VIGIL_LOCAL_AGENT: 'false' } }, async ({ browser, core, shots }) => {
  const ctx = await browser.newContext({ serviceWorkers: 'block', reducedMotion: 'reduce', timezoneId: 'Europe/Berlin' });
  const [name, value] = core.cookie.split('=');
  await ctx.addCookies([{ name, value, url: core.url }]);
  const page = await ctx.newPage();
  const slot = page.locator('[data-page-slot]').last();
  const errors = [];
  const widths = { width: 390, height: 844 };
  page.setDefaultTimeout(7500);
  page.on('pageerror', (e) => errors.push(page.url() + ' ' + e.message));
  const shot = async (label) => {
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, label);
    if (!shots) return;
    await mkdir(shots, { recursive: true });
    await page.screenshot({ path: join(shots, label + '.png'), fullPage: true, animations: 'disabled' });
  };

  const host = await core.write('CreateServer', { name: 'edge-berlin', config: { enabled: false, address: 'ws://127.0.0.1:1' } });
  const app = async (name) => core.write('CreateApp', { name, config: { server_id: host.id, compose: 'services: {}\n' } });
  const checkout = await app('checkout-api');
  const unrelated = await app('catalogue');
  const staging = await core.write('CreateSecretEnvironment', { slug: 'staging', name: 'Staging' });
  await core.write('CreateSecretEnvironment', { slug: 'production', name: 'Production', protected: true });
  const group = await core.write('CreateUserGroup', { name: 'release-team' });
  await core.write('SetApprovalPolicy', { target: { type: 'SecretEnvironment', id: staging.id }, approver_groups: [group.id] });
  await core.write('SetApprovalPolicy', { target: { type: 'App', id: checkout.id }, approver_groups: [group.id], covers: ['deploy'] });
  const protectedList = slot.locator('[data-protected]');
  const production = protectedList.locator('a[href="/secrets/e/production?tab=settings"]');
  const header = slot.locator('[data-slot=page-header]').first();
  const go = async (path) => {
    await page.goto(core.url + path);
    await header.locator('h1').waitFor();
  };
  await core.write('SetSecrets', { env: 'production', changes: [{ path: '/', name: 'TEST', value: 'sample' }] });
  const pending = (await core.read('ListApprovalRequests', { status: 'pending' }))[0];
  await go('/approvals');
  const request = slot.locator(`[data-requests] tr[data-row-id="${pending.id}"]`);
  await request.waitFor();
  await core.write('WithdrawApprovalRequest', { id: pending.id });
  await request.waitFor({ state: 'detached' });
  await header.getByText('No requests waiting', { exact: true }).waitFor();
  await production.getByText('Default approvers').waitFor();
  assert.match(await production.innerText(), /1 of the admins approves/);
  assert.match(await protectedList.locator(`a[href="/apps/${checkout.id}?tab=settings"]`).innerText(), /release-team/);
  assert.equal(await protectedList.locator('li').count(), 2);
  assert.doesNotMatch(await protectedList.innerText(), /Staging/);
  await shot('protected-empty-queue');
  await production.click();
  await slot.locator('[data-env-settings]').waitFor();
  console.log('ok effective protections survive an empty queue, link to settings and exclude an unprotected custom target');

  // Refuse only one source at a time, before the first answer and on reconnect.
  let fail;
  let socket;
  await page.routeWebSocket('**/ws', (ws) => (socket = ws));
  await page.route(/\/(ListAlerts|GetBreakGlass|ListApprovalPolicies|ListApprovalRequests|ListSecretEnvironments|CountAlerts)$/, (r) => {
    const call = r.request().url().split('/').at(-1);
    const p = r.request().postDataJSON();
    if (
      call === fail &&
      (call !== 'ListAlerts' || p.query?.resolved === false) &&
      (call !== 'ListApprovalRequests' || p.status === 'pending')
    )
      return r.fulfill({ status: 503, json: { error: call + ' unavailable' } });
    return r.continue();
  });
  const unavailable = slot.locator('[data-snapshot=unavailable]');
  const stale = slot.locator('[data-snapshot=stale]');
  const retry = async (notice) => {
    fail = null;
    await notice.getByRole('button', { name: 'Try again' }).click();
    await notice.waitFor({ state: 'detached' });
  };
  const brokenBell = page.getByRole('button', { name: /Open alerts · (Unavailable|May be out of date)/ });
  const checkNoFalseClear = async (call) => {
    if (call === 'ListAlerts') {
      assert.doesNotMatch(await header.innerText(), /no open alerts/i);
      await brokenBell.click();
      const panel = page.getByRole('dialog');
      await panel.getByRole('button', { name: 'Try again' }).waitFor();
      assert.doesNotMatch(await panel.innerText(), /no open alerts/i);
      await page.keyboard.press('Escape');
    }
    if (call === 'ListApprovalRequests') assert.doesNotMatch(await slot.innerText(), /No requests waiting|Requests for protected apps/);
    if (call === 'GetBreakGlass') {
      assert.doesNotMatch(await slot.innerText(), /none open/);
      assert.equal(await slot.locator('[data-open-break-glass]').count(), 0);
    }
    if (call === 'ListApprovalPolicies') assert.doesNotMatch(await slot.innerText(), /No protected targets/);
  };
  const ready = {
    ListAlerts: () => page.getByRole('button', { name: '0 open alerts' }).waitFor(),
    ListApprovalRequests: () => header.getByText('No requests waiting').waitFor(),
    ListApprovalPolicies: () => protectedList.getByText('Custom approvers').waitFor(),
    ListSecretEnvironments: () => production.getByText('Default approvers').waitFor(),
    GetBreakGlass: () => slot.getByText('none open').waitFor(),
  };
  for (const [call, confirmed] of Object.entries(ready)) {
    fail = call;
    await go(call === 'ListAlerts' ? '/' : '/approvals');
    await unavailable.getByText(call + ' unavailable', { exact: true }).waitFor();
    await checkNoFalseClear(call);
    if (call === 'ListApprovalPolicies') assert.doesNotMatch(await protectedList.innerText(), /Default approvers/);
    await retry(unavailable);
    await confirmed();
    fail = call;
    await socket.close();
    await stale.getByText(call + ' unavailable', { exact: true }).waitFor();
    assert.match(await stale.innerText(), /Last checked/);
    assert.equal(await stale.getByRole('alert').count(), 1);
    await checkNoFalseClear(call);
    if (call === 'ListApprovalPolicies' || call === 'ListSecretEnvironments') await confirmed();
    await shot('stale-' + call);
    await retry(stale);
    await confirmed();
    console.log('ok', call, 'unavailable, confirmed, stale on reconnect and recovered');
  }

  // Nonempty confirmed answers must also survive a failed reconnect.
  await core.write('SetSecrets', { env: 'production', changes: [{ path: '/', name: 'TEST', value: 'sample-2' }] });
  const second = (await core.read('ListApprovalRequests', { status: 'pending' }))[0];
  await go('/approvals');
  const pendingRow = slot.locator(`[data-requests] tr[data-row-id="${second.id}"]`);
  await pendingRow.waitFor();
  fail = 'ListApprovalRequests';
  await socket.close();
  await stale.waitFor();
  await pendingRow.waitFor();
  await retry(stale);
  await core.write('WithdrawApprovalRequest', { id: second.id });
  const reason = 'Testing emergency access status';
  await core.write('StartBreakGlass', { minutes: 5, reason, password: 'test-admin-pw' });
  try {
    await go('/approvals');
    const active = slot.locator('[data-glass-open]').getByText(reason);
    await active.waitFor();
    fail = 'GetBreakGlass';
    await socket.close();
    await stale.waitFor();
    await active.waitFor();
    await retry(stale);
    await go('/');
    await slot
      .locator('[data-dash=alerts]')
      .getByText(/Break[- ]glass/i)
      .first()
      .waitFor();
    fail = 'ListAlerts';
    await socket.close();
    await stale.waitFor();
    await brokenBell.click();
    const popup = page.getByRole('dialog');
    await popup.locator('[data-snapshot=stale]').waitFor();
    await popup
      .getByRole('link', { name: /Break[- ]glass/i })
      .first()
      .waitFor();
    await retry(popup.locator('[data-snapshot=stale]'));
    await stale.waitFor({ state: 'detached' });
    await page.keyboard.press('Escape');
  } finally {
    await core.write('EndBreakGlass', {});
  }
  console.log('ok last confirmed requests, windows and open alerts remain visible, including in the bell');

  const tags = await Promise.all(['checkout', 'production'].map((name) => core.write('CreateTag', { name })));
  const ids = tags.map((tag) => tag.id);
  await core.write('UpdateResourceDetails', { target: { type: 'App', id: checkout.id }, tags: ids });
  await core.write('UpdateResourceDetails', { target: { type: 'App', id: unrelated.id }, tags: [ids[1]] });
  // Deterministic service states without a Docker host. Keep both apps unhealthy to check the tag on exceptions.
  await page.route('**/ListAllResources', async (r) => {
    const response = await r.fetch();
    const all = await response.json();
    for (const app of all.App) app.state = app.id === checkout.id ? 'Unhealthy' : 'Failed';
    await r.fulfill({ response, json: all });
  });
  const scoped = '/?tags=' + ids.join(',');
  await go(scoped);
  const servers = slot.locator('[data-dash=servers]');
  await servers.getByText(/No servers match checkout and production/).waitFor();
  assert.doesNotMatch(await servers.innerText(), /Connect a server/);
  await servers.locator(`[data-hosts] a[href="/servers/${host.id}"]`).waitFor();
  await page.getByRole('button', { name: /Open alerts across all tags/ }).waitFor();
  for (const card of ['runs', 'containers'])
    await slot
      .locator(`[data-stat=${card}]`)
      .getByText(/all tags/)
      .waitFor();
  await shot('tagged-fleet');
  await servers.scrollIntoViewIfNeeded();
  await shot('host-dependency');
  await slot.locator('[data-stat=apps]').getByRole('link', { name: '1 unhealthy' }).click();
  await page.waitForURL(
    (u) => u.pathname === '/apps' && u.searchParams.get('state') === 'unhealthy' && u.searchParams.get('tags') === ids.join(','),
  );
  await slot.locator(`a[href="/apps/${checkout.id}"]`).first().waitFor();
  assert.equal(await slot.locator(`a[href="/apps/${unrelated.id}"]`).count(), 0);
  await page.goBack();
  await slot.locator('[data-stat=apps] a').first().click();
  await page.waitForURL((u) => u.pathname === '/apps' && u.searchParams.get('tags') === ids.join(','));
  await slot.locator(`a[href="/apps/${checkout.id}"]`).first().waitFor();
  assert.equal(await slot.locator(`a[href="/apps/${unrelated.id}"]`).count(), 0);
  await page.goBack();
  await slot.getByRole('link', { name: 'All apps', exact: true }).click();
  await page.waitForURL(core.url + '/apps');
  await slot.locator(`a[href="/apps/${unrelated.id}"]`).first().waitFor();
  await page.goBack();
  await servers.getByRole('button', { name: 'Clear filters' }).click();
  await page.waitForURL(core.url + '/');
  await servers.locator('tbody').waitFor();
  console.log('ok two tags persist into Apps, global links clear them and a host outside the scope stays distinct');

  // More than one page. An older open alert on the same host must not inflate either figure.
  const db = new DatabaseSync(join(core.dataDir, 'vigil.db'));
  try {
    db.exec('BEGIN');
    // A monitor pass resolves reachability alerts on disabled servers. CPU readings only
    // change on an actual sample, so the open incident stays open throughout this test.
    const insert = db.prepare(
      "INSERT INTO alerts(id, ts, resolved, level, target_type, target_id, type) VALUES(?, ?, ?, 'Warning', 'Server', ?, 'ServerCpu')",
    );
    for (let i = 0; i < 68; i++) insert.run('event-' + i, Date.now() - i - (i > 50 ? 86400000 : 0), 1, host.id);
    insert.run('outside', Date.now() - 15 * 86400000, 0, host.id);
    db.exec('COMMIT');
  } finally {
    db.close();
  }
  const bounds = await page.evaluate(() => {
    const d = new Date();
    return Array.from({ length: 15 }, (_, i) => new Date(d.getFullYear(), d.getMonth(), d.getDate() - 13 + i).getTime());
  });
  const expected = (await core.read('CountAlerts', { day_bounds: bounds })).period.days.reduce((a, b) => a + b, 0);
  assert.ok(expected >= 68);
  const checkReport = async () => {
    await slot
      .getByText(new RegExp('^' + expected + ' alerts'))
      .first()
      .waitFor();
    await slot.getByText('Server · 68 alerts', { exact: true }).first().waitFor();
    assert.equal(await slot.getByText(/regardless of filters/).count(), 2);
  };
  fail = 'CountAlerts';
  await go('/alerts?tab=history');
  await slot.getByText('CountAlerts unavailable', { exact: true }).waitFor();
  assert.doesNotMatch(await slot.innerText(), /Server · 50 alerts/);
  fail = null;
  await slot.getByRole('button', { name: 'Try again' }).click();
  await checkReport();
  await slot.getByRole('button', { name: 'Show 50 older' }).click();
  await slot.locator('[data-key=event-67]').waitFor();
  await checkReport();
  await slot.getByRole('combobox', { name: 'Resource' }).click();
  await page.getByRole('option', { name: 'Core (custom alerts)' }).click();
  await slot.locator('[data-key=event-67]').waitFor({ state: 'detached' });
  await checkReport();
  await shot('filtered-history');
  await go(scoped);
  await header.getByText(/no open alerts · 1 open alert across all tags/).waitFor();
  console.log('ok report totals and ranking exclude old open alerts and survive retry, paging and filters');

  await page.goto('about:blank');
  await page.setViewportSize(widths);
  await core.write('SetUserLanguage', { language: 'de' });
  await go(scoped);
  await servers.getByText(/Keine Server passen/).waitFor();
  await shot('tagged-fleet-de-phone');
  fail = 'GetBreakGlass';
  await go('/approvals');
  await production.getByText('Standardfreigabe').waitFor();
  await unavailable.getByRole('button', { name: 'Erneut versuchen' }).waitFor();
  await shot('protected-de-phone');
  fail = null;
  await go('/alerts?tab=history');
  await slot
    .getByText(/unabhängig von Filtern/)
    .first()
    .waitFor();
  await shot('report-de-phone');
  assert.deepEqual(errors, []);
  console.log('ok German on mobile, no horizontal overflow or page exceptions');
  await ctx.close();
});
