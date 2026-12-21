// pwa-check: Vigil as an installable app, in Playwright's Chromium, against a Core serving a copy of the build it may
// change (VIGIL_WEB_DIR=<web dir>). Lighthouse's installability checks and the worker's promises:
//   1. the manifest: linked, served as application/manifest+json, valid (name, short name, start URL and scope /,
//      standalone, theme and background colours, 192 and 512 icons and a maskable one, each a PNG of its size), the
//      apple-touch-icon and the two theme-color metas; the worker served as JavaScript, never cached
//   2. the worker registers, activates and controls the page; its cache is one per build and holds the shell only
//   3. offline: a page of the app opens from the cache and says Core can't be reached (no sign-in page, nothing from
//      before); the API, /api, /docs, /mcp, /ws, /health fail as the network does (the worker answers none of them);
//      online again, the app comes back by itself
//   4. a new build (a changed shell file, its worker written again as the build would) offers "A new version of
//      Vigil is ready" with Reload; Reload brings the new worker and deletes the old cache
//   5. a push (CDP's ServiceWorker.deliverPushMessage: no push service) shows the alert's notification
//   npm run test:pwa  (isolated copy)
//   node e2e/pwa-check.mjs <base> <disposable web dir> [user] [password]
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { signInPage, WINDOW } from './sign-in-form.mjs';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { shellOf } from '../packages/web/pwa/plugin.mjs';

const [base = 'http://localhost:9430', web = '/tmp/pwa-web', user = 'admin', pass = 'pwa-admin-pw'] = process.argv.slice(2);
const ROOT = fileURLToPath(new URL('..', import.meta.url));
let failed = 0;
const ok = (cond, what) => {
  console.log(`${cond ? 'ok  ' : 'FAIL'}  ${what}`);
  if (!cond) failed++;
};

// Chromium's new headless mode: the old headless shell denies notifications whatever is granted
const browser = await chromium.launch({ channel: 'chromium' });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
await ctx.grantPermissions(['notifications'], { origin: base });
const page = await ctx.newPage();

// ---------------------------------------------------------------- 1. the manifest
await page.goto(base);
const href = await page.locator('link[rel=manifest]').getAttribute('href');
ok(href === '/manifest.webmanifest', `the manifest is linked (${href})`);
const mr = await page.request.get(new URL(href, base).href);
ok(
  /^application\/manifest\+json/.test(mr.headers()['content-type'] ?? ''),
  `the manifest is application/manifest+json (${mr.headers()['content-type']})`,
);
const m = await mr.json();
ok(m.name === 'Vigil' && m.short_name === 'Vigil', 'name and short name');
ok(m.start_url === '/' && m.scope === '/' && m.display === 'standalone', 'start URL /, scope /, standalone');
ok(
  /^#[0-9a-f]{6}$/.test(m.theme_color) && /^#[0-9a-f]{6}$/.test(m.background_color),
  `theme ${m.theme_color}, background ${m.background_color}`,
);
for (const [size, purpose] of [
  ['192x192', 'any'],
  ['512x512', 'any'],
  ['512x512', 'maskable'],
]) {
  const i = m.icons.find((x) => x.sizes === size && x.purpose === purpose);
  if (!ok(!!i, `a ${size} ${purpose} icon`) && !i) continue;
  const r = await page.request.get(new URL(i.src, base).href);
  const b = await r.body();
  const w = b.readUInt32BE(16);
  const h = b.readUInt32BE(20);
  ok(r.ok() && r.headers()['content-type'] === 'image/png' && `${w}x${h}` === size, `${i.src} is a ${w}x${h} PNG`);
}
const touch = await page.locator('link[rel=apple-touch-icon]').getAttribute('href');
const tr = await page.request.get(new URL(touch, base).href);
ok(tr.ok() && (await tr.body()).readUInt32BE(16) === 180, `apple-touch-icon ${touch} is 180 wide`);
ok((await page.locator('meta[name=theme-color]').count()) === 2, 'theme-color for light and dark');
const sw = await page.request.get(`${base}/sw.js`);
ok(
  /javascript/.test(sw.headers()['content-type'] ?? '') && /no-store/.test(sw.headers()['cache-control'] ?? ''),
  `the worker: ${sw.headers()['content-type']}, ${sw.headers()['cache-control']}`,
);

// ---------------------------------------------------------------- 2. the worker
await signInPage(page, user, pass, { timeout: 20000 });
const controlled = await page.evaluate(async () => {
  const reg = await navigator.serviceWorker.ready;
  for (let i = 0; i < 50 && !navigator.serviceWorker.controller; i++) await new Promise((r) => setTimeout(r, 100));
  return { scope: reg.scope, active: reg.active?.state, controller: !!navigator.serviceWorker.controller };
});
ok(
  controlled.active === 'activated' && controlled.controller,
  `the worker is ${controlled.active} and controls the page (scope ${controlled.scope})`,
);
const cache1 = await page.evaluate(async () => {
  const names = (await caches.keys()).filter((k) => k.startsWith('vigil-shell-'));
  const keys = names.length ? (await (await caches.open(names[0])).keys()).map((r) => new URL(r.url).pathname) : [];
  return { names, keys };
});
const { files, version } = shellOf(web);
ok(cache1.names.length === 1 && cache1.names[0] === `vigil-shell-${version}`, `one cache, this build's (${cache1.names.join(', ')})`);
ok(files.every((f) => cache1.keys.includes(f)) && cache1.keys.length === files.length, `it holds the shell, ${cache1.keys.length} files`);
ok(
  files.length < 40 && !files.some((p) => /\/(?:codemirror|ContainerShell|Dashboard|ResourceList)-/.test(p)),
  'installation is independent of page code',
);
ok(!cache1.keys.some((k) => /^\/(auth|api|docs|mcp|ws|health)/.test(k)), 'and nothing with data');
// online, the API is the network's: the worker answers none of it
const fromWorker = [];
page.on('response', (r) => {
  const p = new URL(r.url()).pathname;
  if (/^\/(auth|api|docs|mcp|ws|health)/.test(p) && r.fromServiceWorker()) fromWorker.push(p);
});
await page.reload();
await page.waitForSelector(WINDOW, { timeout: 20000 });
await page.waitForTimeout(1500);
ok(fromWorker.length === 0, `online, no API answer came from the worker (${fromWorker.join(', ') || 'none'})`);

// ---------------------------------------------------------------- 3. offline
await ctx.setOffline(true);
const nets = await page.evaluate(async () => {
  const out = {};
  for (const p of ['/api/v1/ListApps', '/api/anything', '/docs/', '/mcp', '/ws', '/health', '/auth/me', '/openapi.json']) {
    try {
      const r = await fetch(p, {
        method: p.startsWith('/api/v1/') ? 'POST' : 'GET',
        headers: { 'content-type': 'application/json' },
        body: p.startsWith('/api/v1/') ? '{}' : undefined,
      });
      out[p] = `answered ${r.status}`;
    } catch {
      out[p] = 'failed';
    }
  }
  return out;
});
for (const [p, r] of Object.entries(nets)) ok(r === 'failed', `offline, ${p} fails as the network does (${r})`);
for (const path of ['/docs/', '/audit-export/example', '/scim/v2/Users', '/share/example']) {
  const result = await page.goto(base + path).then(
    () => 'loaded',
    () => 'failed',
  );
  ok(result === 'failed', `offline, a page load of ${path} is not answered from the cache (${result})`);
}
await page.goto(`${base}/apps`).catch(() => {});
await page.waitForSelector('[data-unreachable]', { timeout: 15000 }).catch(() => {});
const off = await page.evaluate(() => ({
  unreachable: !!document.querySelector('[data-unreachable]'),
  text: document.querySelector('[data-unreachable]')?.textContent ?? '',
  login: !!document.querySelector('form[data-sign-in]'),
  win: !!document.querySelector('[data-slot=page-shell]'),
}));
ok(off.unreachable && /Core can’t be reached/.test(off.text), 'offline, the app opens from the cache and says Core can’t be reached');
ok(!off.login && !off.win, 'no sign-in page and no window of data from before');
await page.screenshot({ path: join(ROOT, 'e2e/.artifacts/pwa/offline-1280-light.png') });
await page.evaluate(() => localStorage.setItem('vigil:lang', 'de'));
await page.reload();
await page.waitForSelector('[data-unreachable]', { timeout: 15000 });
ok(
  /Core ist nicht erreichbar/.test(await page.locator('[data-unreachable]').innerText()),
  'the offline message follows the saved language',
);
await page.evaluate(() => localStorage.removeItem('vigil:lang'));
await page.reload();
await page.waitForSelector('[data-unreachable]', { timeout: 15000 });
await ctx.setOffline(false);
await page.evaluate(() => dispatchEvent(new Event('online')));
await page.waitForSelector(WINDOW, { timeout: 20000 }).catch(() => {});
ok(await page.locator(WINDOW).count(), 'online again, the app comes back by itself');

// ---------------------------------------------------------------- 4. a new build
function stageUpdate() {
  appendFileSync(join(web, 'boot.js'), `\n// pwa-check: a new build ${Date.now()}\n`);
  const next = shellOf(web);
  const swSrc = readFileSync(join(ROOT, 'packages/web/pwa/sw.js'), 'utf8')
    .replace("'__VIGIL_VERSION__'", JSON.stringify(next.version))
    .replace('__VIGIL_SHELL__', JSON.stringify(next.files));
  writeFileSync(join(web, 'sw.js'), swSrc);
  return next;
}
const before = version;
const next = stageUpdate();
ok(next.version !== before, `the new build has a new version (${before} → ${next.version})`);
// the person comes back to the window: the app looks for a new build
await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
const snack = page.getByText('A new version of Vigil is ready');
await snack.waitFor({ timeout: 20000 }).catch(() => {});
ok(await snack.count(), 'the snackbar says A new version of Vigil is ready');
await page.waitForTimeout(1200);
await page.screenshot({ path: join(ROOT, 'e2e/.artifacts/pwa/update-snackbar-1280-light.png') });
const reload = page.getByRole('button', { name: 'Reload' });
ok(await reload.count(), 'with Reload');
await Promise.all([page.waitForEvent('load', { timeout: 20000 }), reload.first().click()]);
await page.waitForSelector(WINDOW, { timeout: 20000 });
const activeBuild = () =>
  page.evaluate(async () => {
    const c = navigator.serviceWorker.controller;
    const v = await new Promise((r) => {
      const ch = new MessageChannel();
      ch.port1.onmessage = (e) => r(e.data.version);
      c?.postMessage({ t: 'version' }, [ch.port2]);
      setTimeout(() => r(null), 3000);
    });
    return { version: v, caches: (await caches.keys()).filter((k) => k.startsWith('vigil-shell-')) };
  });
const after = await activeBuild();
ok(after.version === next.version, `after Reload the new worker controls the page (${after.version})`);
ok(after.caches.length === 1 && after.caches[0] === `vigil-shell-${next.version}`, `the old cache is gone (${after.caches.join(', ')})`);

// The user can reach a missing page before a worker update has been detected.
let missing = true;
await page.route('**/assets/SettingsNav-*.js', (route) =>
  missing ? route.fulfill({ status: 404, headers: { 'cache-control': 'no-store' } }) : route.continue(),
);
await page.evaluate(() => {
  history.pushState({}, '', '/settings/users');
  dispatchEvent(new PopStateEvent('popstate'));
});
const retry = page.getByRole('alert').getByRole('button', { name: 'Reload', exact: true });
await retry.waitFor();
const replacement = stageUpdate();
missing = false;
await Promise.all([page.waitForEvent('load', { timeout: 20000 }), retry.click()]);
await page.locator('[data-settings-nav] a[href="/settings/users"]').first().waitFor();
const recovered = await activeBuild();
ok(page.url() === base + '/settings/users', 'a missing Settings menu can reload at the same address');
ok(recovered.version === replacement.version, 'the recovery button discovers and activates the replacement build');
ok(recovered.caches.length === 1 && recovered.caches[0] === `vigil-shell-${replacement.version}`, 'only the replacement shell remains');

// ---------------------------------------------------------------- 5. a push shows a notification
const cdp = await ctx.newCDPSession(page);
const registration = new Promise((resolve) => {
  const timeout = setTimeout(() => resolve(null), 5000);
  cdp.on('ServiceWorker.workerRegistrationUpdated', (e) => {
    const r = e.registrations.find((x) => x.scopeURL === `${base}/` && !x.isDeleted);
    if (!r) return;
    clearTimeout(timeout);
    resolve(r.registrationId);
  });
});
await cdp.send('ServiceWorker.enable');
const reg = await registration;
ok(!!reg, `the worker's registration (${reg})`);
async function pollRegistration(probe) {
  const end = performance.now() + 10000;
  do {
    const value = await page.evaluate(probe);
    if (value) return value;
    await page.waitForTimeout(100);
  } while (performance.now() < end);
  return null;
}
const active = await pollRegistration(async () => {
  const { active, installing, waiting } = await navigator.serviceWorker.ready;
  return !installing && !waiting && active?.state === 'activated' && active === navigator.serviceWorker.controller;
});
if (!active) throw new Error('The replacement service worker did not finish activating');
await cdp.send('ServiceWorker.deliverPushMessage', {
  origin: base,
  registrationId: String(reg),
  data: JSON.stringify({
    title: 'Critical: web-1 is unreachable',
    body: 'Nothing answers at 10.0.0.5:8461.',
    url: '/servers/x',
    tag: 'pwa-check',
    level: 'Critical',
    resolved: false,
  }),
});
const shown = await pollRegistration(async () => {
  const r = await navigator.serviceWorker.ready;
  const [n] = await r.getNotifications({ tag: 'pwa-check' });
  return n && { title: n.title, body: n.body, url: n.data?.url, sticky: n.requireInteraction };
});
ok(
  shown?.title === 'Critical: web-1 is unreachable' && shown?.url === '/servers/x',
  `the push shows its notification (${JSON.stringify(shown)})`,
);
ok(shown?.sticky === true, 'an open Critical alert stays until it is read');

await browser.close();
console.log(failed ? `\n${failed} failed` : '\nevery check passed');
process.exit(failed ? 1 : 0);
