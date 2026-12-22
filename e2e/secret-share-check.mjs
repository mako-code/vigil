// node e2e/secret-share-check.mjs [port] starts a private test Core because this check changes its sharing policy.
// Build the web app first. No agent or Docker required. Add --webkit or --both for the other engine.
//
// The sender's side (Secrets › Share once, a saved secret's Share, the unopened links and Take back) and the
// recipient's page (packages/web/src/own/share), with the properties the page is held to, each checked here:
//   (a) the key is in the link's fragment and nowhere else: in no request, no storage, no console line, no history
//       state and no title, and it leaves the address once the link is spent;
//   (b) nothing is asked of another host;
//   (c) nothing is asked of Core as the page opens: the one view is one request, on the button, and a second gets nothing;
//   (d) the page runs under its own policy with no violation (its headers: packages/core/test/own-pages.test.ts);
//   (e) an installed app's service worker neither answers the page nor keeps anything of it;
//   (f) the page is not indexed;
//   (g) a value is drawn as text, never as markup;
// and every state: ready, opening, shown (copy, clear, a value of several lines), used, taken back (its secret
// changed), a key missing or wrong, no Web Crypto, sign in first, no answer (then again), too many tries.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkInBrowsers } from './browser-core.mjs';

const port = process.argv.slice(2).find((arg) => !arg.startsWith('--'));
if (port && port !== '0') {
  if (!Number.isInteger(Number(port)) || Number(port) < 1 || Number(port) > 65535) throw new Error('Expected a local port number.');
  process.env.VIGIL_TEST_PORT_BASE = port;
  process.env.VIGIL_TEST_PORT_COUNT = '1';
}
const password = randomUUID();
await checkInBrowsers({ admin: ['admin', password], env: { VIGIL_LOCAL_AGENT: 'false' } }, async ({ browser, core, shots }) => {
  const base = core.url;
  const chromium = browser.browserType().name() === 'chromium';
  const admin = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await admin.newPage();

  // ---- what every recipient tab is watched for
  /** every key a link carried: none may ever appear in a request, a console line, storage, history or a title */
  const keys = [];
  const faults = [];
  /** the requests for a view (the ones that ask Core for JSON at a share link's address) */
  const views = [];
  const watch = (tab, name) => {
    tab.on('console', (m) => {
      const text = m.text();
      for (const key of keys) if (text.includes(key)) faults.push(`${name}: the console has a key`);
      // (the browser's own line for an answer that is no 200 is the state being checked, not a fault)
      if (m.type() === 'error' && !text.startsWith('Failed to load resource')) faults.push(`${name}: console: ${text}`);
    });
    tab.on('pageerror', (e) => faults.push(`${name}: ${e.message}`));
    tab.on('request', (r) => {
      const url = new URL(r.url());
      // (b) Core alone
      if (url.origin !== base) faults.push(`${name}: a request to ${r.url()}`);
      // (a) the key in no part of any request
      const sent = `${r.url()}\n${JSON.stringify(r.headers())}\n${r.postData() ?? ''}`;
      for (const key of keys) if (sent.includes(key)) faults.push(`${name}: a request carries a key (${r.method()} ${url.pathname})`);
      if (url.pathname.startsWith('/share/') && (r.headers().accept ?? '').startsWith('application/json')) views.push(url.pathname);
    });
  };
  const violations = (tab) => tab.evaluate(() => window.__violations ?? []);
  const recipient = async (options = {}) => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, ...options });
    if (chromium) await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base });
    await context.addInitScript(() => {
      window.__violations = [];
      document.addEventListener('securitypolicyviolation', (e) => window.__violations.push(`${e.violatedDirective} ${e.blockedURI}`));
    });
    const tab = await context.newPage();
    watch(tab, options.locale ?? 'en');
    return tab;
  };
  const reader = await recipient({ locale: 'de-DE', colorScheme: 'dark' });

  const focused = async (tab, selector) => {
    assert.equal(await tab.locator(selector).evaluate((node) => document.activeElement === node), true, 'expected focus on ' + selector);
  };
  const state = (tab, name) => tab.locator(`[data-share-page="${name}"]`).waitFor();
  /** (a) where a key could be left behind: this tab holds it in none of them */
  const leftNowhere = async (tab, key) => {
    const found = await tab.evaluate(async (key) => {
      const out = [];
      const has = (text) => String(text ?? '').includes(key);
      for (const [name, store] of [
        ['localStorage', localStorage],
        ['sessionStorage', sessionStorage],
      ])
        for (let i = 0; i < store.length; i++) if (has(store.key(i)) || has(store.getItem(store.key(i)))) out.push(name);
      if (has(document.cookie)) out.push('a cookie');
      if (has(document.title)) out.push('the title');
      if (has(JSON.stringify(history.state))) out.push('history state');
      if (has(document.documentElement.outerHTML)) out.push('the document');
      if ((await indexedDB.databases?.())?.length) out.push('IndexedDB');
      if ((await caches.keys()).length) out.push('a cache');
      return out;
    }, key);
    assert.deepEqual(found, [], 'the key was left in ' + found.join(', '));
  };
  const call = async (name, data) => {
    const res = await admin.request.post(`${base}/api/v1/${name}`, { data });
    assert.ok(res.ok(), `${name} returned ${res.status()}`);
    return res.json();
  };
  const make = async () => {
    const submitting = page.waitForResponse('**/api/v1/CreateSecretShare');
    await page.locator('[data-make-link]').click();
    const response = await submitting;
    assert.ok(response.ok(), `CreateSecretShare returned ${response.status()}`);
    const request = response.request().postDataJSON();
    const reply = await response.json();
    assert.match(request.ciphertext, /^[a-zA-Z0-9_-]+$/);
    assert.equal(reply.key, undefined);
    assert.equal(reply.url, undefined);
    const link = new URL(await page.locator('[data-share-url]').innerText());
    assert.equal(link.origin, base);
    assert.equal(link.pathname, reply.path);
    assert.match(link.hash, /^#[a-zA-Z0-9_-]{43}$/);
    assert.ok(!JSON.stringify(request).includes(link.hash.slice(1)));
    keys.push(link.hash.slice(1));
    await page.keyboard.press('Escape');
    await page.locator('[data-share-url]').waitFor({ state: 'detached' });
    return { link, request };
  };
  const typed = async (value) => {
    await page.locator('[data-share-once]').click();
    await page.locator('[data-share-value]').fill(value);
    return make();
  };
  /** Open a link and read it: one request, on the button; the value as it was sent; the key gone from the address. */
  const show = async (tab, link, expected) => {
    if (tab.url() !== link.href) await tab.goto(link.href);
    await tab.locator('[data-open]').waitFor();
    assert.equal(await tab.locator('[data-share-page]').evaluate((card) => getComputedStyle(card).opacity), '1');
    if (tab === reader && shots) await tab.screenshot({ path: join(shots, 'recipient.png') });
    // (c) the page as it opened asked Core for nothing but itself and its files
    const before = views.length;
    await tab.locator('[data-open]').click();
    await state(tab, 'shown');
    assert.equal(views.length, before + 1, 'the one view is one request');
    await focused(tab, '[data-copy]');
    // (g) the value is text: exactly what was sent, in one text node, with no element made of it
    const box = tab.locator('[data-value]');
    assert.equal(await box.textContent(), expected);
    assert.equal(await box.evaluate((node) => node.children.length), 0);
    // (a) the key left the address, and is in no storage, state or title
    assert.equal(new URL(tab.url()).hash, '');
    await leftNowhere(tab, link.hash.slice(1));
    assert.deepEqual(await violations(tab), []);
  };
  const login = await admin.request.post(base + '/auth/login', { data: { username: 'admin', password } });
  assert.ok(login.ok());
  await page.goto(base + '/secrets');

  // ---- a typed message: the page as it opens, a key missing or wrong, no Web Crypto, no answer, the one view
  await page.locator('[data-share-once]').click();
  const field = page.locator('[data-share-value]');
  await field.fill('ü'.repeat(32769));
  assert.equal(await page.locator('[data-make-link]').getAttribute('aria-disabled'), 'true');
  // several lines, spaces at both ends, and markup that must stay text
  const value = '  message-⌛\n<img src=x onerror="window.__drawn=1"><b>second</b> line  ';
  // (hidden, the field is one line to type in: several are typed where they show)
  await page.getByRole('button', { name: 'Show the value' }).click();
  await field.fill(value);
  const { link, request } = await make();
  assert.deepEqual(Object.keys(request).sort(), ['ciphertext', 'hours', 'require_sign_in']);
  assert.equal(request.hours, 1);

  // (d) (f) the document a browser is given: not kept, not indexed, its own policy
  const first = await reader.goto(link.origin + link.pathname + '#short');
  const headers = first.headers();
  assert.equal(headers['cache-control'], 'no-store');
  assert.equal(headers['x-robots-tag'], 'noindex, nofollow');
  assert.equal(headers['referrer-policy'], 'no-referrer');
  assert.equal(headers['x-frame-options'], 'DENY');
  assert.match(
    headers['content-security-policy'],
    /^default-src 'none'; script-src 'self'; style-src 'self'( 'sha256-[A-Za-z0-9+/]{43}=')*; /,
  );
  assert.ok(!/unsafe/.test(headers['content-security-policy']));
  await state(reader, 'nokey');
  assert.equal(await reader.locator('meta[name=robots]').getAttribute('content'), 'noindex, nofollow');
  // German from the browser's languages, the system's dark theme, the tab named for what the page says
  assert.equal(await reader.evaluate(() => document.documentElement.lang), 'de');
  assert.equal(await reader.evaluate(() => document.documentElement.classList.contains('dark')), true);
  assert.equal(await reader.title(), 'Diesem Link fehlt etwas · Vigil');
  assert.equal(await reader.locator('[data-open]').count(), 0);
  const wordmark = reader.getByRole('img', { name: 'Vigil', exact: true });
  assert.equal(await wordmark.count(), 1);
  const letters = await wordmark.locator('path').getAttribute('d');
  const source = readFileSync(new URL('../docs/site/public/brand/wordmark-light.svg', import.meta.url), 'utf8');
  assert.ok(letters && source.includes(`d="${letters}"`), 'the share page uses the Vigil wordmark');
  // the page is Etro's: its card, and the credit at the foot beside the version
  assert.equal(await reader.locator('[data-slot=card][data-share-page]').count(), 1);
  assert.equal(await reader.locator('[data-slot=empty-state] [data-title]').count(), 1);
  assert.equal(await reader.locator('footer [data-slot=built-with-etro]').count(), 1);
  assert.match(await reader.locator('[data-version]').innerText(), /^v\d+\.\d+\.\d+/);
  // no key at all, and an address whose id is cut short: the same, and still nothing asked
  await reader.goto(link.origin + link.pathname);
  await state(reader, 'nokey');
  await reader.goto(link.origin + link.pathname.slice(0, -3) + link.hash);
  await state(reader, 'nokey');
  assert.equal(views.length, 0, 'a link that is not whole asks Core nothing');

  const unsupported = await recipient();
  await unsupported.addInitScript(() => Object.defineProperty(crypto, 'subtle', { value: undefined }));
  await unsupported.goto(link.href);
  await state(unsupported, 'unavailable');
  assert.equal(await unsupported.locator('[data-open]').count(), 0);
  await unsupported.context().close();

  await reader.goto(link.href);
  // Replacing an incomplete fragment reloads the document at the same path as the read.
  await reader.locator('[data-open]').filter({ hasText: /\S/ }).waitFor();
  assert.equal(await reader.locator('[data-slot=button][data-open][data-variant=default]').count(), 1);
  // (c) the page is open, and nothing was asked for the value; the link is whole
  assert.equal(views.length, 0, 'the page asked for the value as it opened');
  assert.equal((await call('ListSecretShares', {})).length, 1);
  // no answer: the note, the keys back on the button, the link not spent, the key still in the address
  await reader.route(link.origin + link.pathname, (route) => route.fulfill({ status: 503 }), { times: 1 });
  const unavailable = reader.waitForResponse((response) => response.request().resourceType() === 'fetch');
  await reader.locator('[data-open]').click();
  assert.equal((await unavailable).status(), 503);
  await reader.locator('[data-note=failed]').waitFor();
  assert.equal(await reader.locator('[data-slot=alert][data-note]').getAttribute('role'), 'alert');
  await focused(reader, '[data-open]');
  assert.equal(new URL(reader.url()).hash, link.hash);
  await reader.route(link.origin + link.pathname, (route) => route.abort('connectionfailed'), { times: 1 });
  await reader.locator('[data-open]').click();
  await reader.locator('[data-open]:not([data-loading])').waitFor();
  await reader.locator('[data-note=failed]').waitFor();
  assert.equal((await call('ListSecretShares', {})).length, 1, 'a view that got no answer spent the link');
  views.length = 0;
  await show(reader, link, value);
  assert.equal(await reader.evaluate(() => window.__drawn), undefined, 'markup in a value was drawn');
  assert.equal(await reader.title(), 'Dein Secret · Vigil');
  assert.equal((await call('ListSecretShares', {})).length, 0);
  // Copy puts the value on the clipboard; where a browser has none for the page, the value is chosen to copy by hand
  await reader.locator('[data-copy]').click();
  await reader.locator('[data-copy][data-state=copied], [data-copy][data-state=error]').waitFor();
  if ((await reader.locator('[data-copy]').getAttribute('data-state')) === 'copied') {
    if (chromium) assert.equal(await reader.evaluate(() => navigator.clipboard.readText()), value);
  } else assert.equal(await reader.evaluate(() => getSelection().toString()), value);
  // leaving the page takes the value with it: coming back shows none
  await reader.goto(base + '/health');
  await reader.goBack();
  await reader.locator('[data-share-page]').waitFor();
  assert.equal(await reader.locator('[data-value]').count(), 0, 'the value is back after leaving the page');
  assert.ok(!(await reader.content()).includes('message-⌛'));
  // Clear value: the value leaves the page, the keys go to what it says now
  const cleared = await typed('clear me');
  await show(reader, cleared.link, 'clear me');
  await reader.locator('[data-clear]').click();
  await state(reader, 'used');
  await focused(reader, '[data-title]');
  assert.equal(await reader.locator('[data-value]').count(), 0);
  assert.ok(!(await reader.content()).includes('clear me'));
  await reader.reload();
  await state(reader, 'nokey');
  // the same link again: used up, said once the button asks, and the key leaves the address then too
  await reader.goto(link.href);
  await reader.locator('[data-open]').click();
  await state(reader, 'used');
  await focused(reader, '[data-title]');
  assert.equal(new URL(reader.url()).hash, '');
  await leftNowhere(reader, link.hash.slice(1));
  console.log(
    'ok  typed text, UTF-8 limit, incomplete link, missing Web Crypto, no answer, one view on the button, text not markup, copy, clear, leaving',
  );

  const unused = await typed('take this back');
  const unusedRow = page.locator('[data-shares] li').filter({ hasText: unused.link.pathname.split('/').pop().slice(0, 8) });
  await unusedRow.locator('[data-take-back]').click();
  await page.locator('[data-take-back]').waitFor({ state: 'detached' });
  await reader.goto(unused.link.href);
  await reader.locator('[data-open]').click();
  await state(reader, 'used');
  await focused(reader, '[data-title]');
  console.log('ok  new dialog starts empty and a revoked link cannot be used');

  await call('SetSecretsPolicy', { sharing: { require_sign_in: true, max_hours: 2 } });
  const stored = await call('CreateSecret', { path: '/', name: 'SHARED_TEST', env: 'base', is_secret: true, value: 'a saved value' });
  await page.goto(base + '/secrets/s/' + stored.id);
  // at 390 px the secret page's Share is an item of its More actions menu (a button of its own from 40rem up)
  const shareSaved = async () => {
    await page.getByRole('group', { name: 'Secret actions' }).getByRole('button', { name: 'More actions' }).click();
    await page.getByRole('menuitem', { name: 'Share', exact: true }).click();
  };
  await shareSaved();
  const saved = await make();
  assert.deepEqual(saved.request.from, { id: stored.id, env: 'base', version: 1 });
  assert.equal(saved.request.require_sign_in, true);
  assert.equal(saved.request.hours, 2);
  await reader.goto(saved.link.href);
  await reader.locator('[data-open]').click();
  await reader.locator('[data-note=signin] a').waitFor();
  await focused(reader, '[data-note] a');
  assert.equal(await reader.locator('[data-note] a').getAttribute('href'), '/');
  assert.equal(await reader.locator('[data-note] a').getAttribute('rel'), 'noopener');
  // (nothing was spent, and the key is still in the address for the try after signing in)
  assert.equal(new URL(reader.url()).hash, saved.link.hash);
  // (e) Opening a link in a browser with Vigil installed must bypass the cached app shell, and leave nothing in it.
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  const signedIn = await admin.newPage();
  watch(signedIn, 'installed');
  const served = await signedIn.goto(saved.link.href);
  assert.equal(served.fromServiceWorker(), false, 'the service worker answered the share page');
  assert.equal(served.headers()['cache-control'], 'no-store');
  await signedIn.locator('[data-open]').click();
  await state(signedIn, 'shown');
  assert.equal(await signedIn.locator('[data-value]').textContent(), 'a saved value');
  assert.equal(new URL(signedIn.url()).hash, '');
  const kept = await signedIn.evaluate(async () => {
    const urls = [];
    for (const name of await caches.keys()) for (const r of await (await caches.open(name)).keys()) urls.push(new URL(r.url).pathname);
    return urls.filter((path) => path.startsWith('/share'));
  });
  assert.deepEqual(kept, [], 'the service worker kept something of the share page');
  await signedIn.close();
  console.log('ok  saved value, version and source, policy cap, signed-out refusal, signed-in view past the installed app');

  // ---- taken back: the saved secret a link was made from changes, and the page says so (410)
  await shareSaved();
  const ended = await make();
  await call('SetSecrets', { env: 'base', changes: [{ path: '/', name: 'SHARED_TEST', value: 'a new value' }] });
  const insider = await admin.newPage();
  watch(insider, 'taken back');
  await insider.goto(ended.link.href);
  await insider.locator('[data-open]').click();
  await state(insider, 'back');
  await focused(insider, '[data-title]');
  assert.equal(new URL(insider.url()).hash, '');
  assert.equal(await insider.locator('[data-open]').count(), 0);
  await insider.close();
  console.log('ok  a link whose secret changed says it was taken back');

  // ---- too many tries: Core answers 30 views a minute from one address, whatever they name; the 31st is refused,
  // the page says so, and the link is as it was (last: this address is now held for a minute)
  await call('SetSecretsPolicy', { sharing: { require_sign_in: false, max_hours: 2 } });
  await page.goto(base + '/secrets');
  const last = await typed('after the limit');
  for (let i = 0; i < 30; i++) await admin.request.get(`${base}/share/${'A'.repeat(22)}`, { headers: { accept: 'application/json' } });
  const patient = await recipient();
  await patient.goto(last.link.href);
  await patient.locator('[data-open]').click();
  await patient.locator('[data-note=slow]').waitFor();
  await focused(patient, '[data-open]');
  assert.equal(new URL(patient.url()).hash, last.link.hash);
  assert.ok(
    (await call('ListSecretShares', {})).some((s) => last.link.pathname.endsWith(s.id)),
    'a refused view spent the link',
  );
  assert.deepEqual(await violations(patient), []);
  console.log('ok  too many tries are refused and spend nothing');

  assert.deepEqual(await violations(reader), []);
  assert.deepEqual(faults, []);
  console.log('ok  no key in any request, console line, storage, state or title; no request to another host; no policy violation');
});
