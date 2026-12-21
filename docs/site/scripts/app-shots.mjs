// The app's screenshots in the docs (public/shots/<name>-light.jpg and -dark.jpg, 1440 × 900 at ×1), every one the
// docs show, from a seeded Core. Read only: writes and executions are stubbed, so nothing changes on the Core it reads
// (the one exception is Directory sign-in's Test, which the directory frame shows: it changes nothing, and Activity
// records that it ran). The docs are English: the person's language is set to English for the frames
// (SetUserLanguage) and put back after.
//   node docs/site/scripts/app-shots.mjs [core=http://localhost:8460] [names,comma] [--out <dir>] [--width 390]
// --out writes the frames elsewhere (a dry run: /tmp/app-shots-dry); --width takes them in another window width
// (844 high at ×2: 390 is a phone), as <name>-<width>-<theme>.jpg, never over the docs' own.
// Seed one first (e2e/motion-seed.mjs <core> doc-; for the audit log, sessions and the security policy also
// e2e/secrets-seed.mjs and e2e/people-seed.mjs; CI trust and secret syncs: e2e/ci-sync-seed.mjs; Approvals: the apv-
// seed of e2e/approvals-shots.mjs, which seeds before its own frames; Directory sign-in: set up against the stand-in
// directory, node packages/core/test/fake-ldap.ts <port>, as e2e/ldap-shots.mjs does, on a Core where alice has not
// signed in yet; Your account › Sign-in: a passkey and a security key on the account, node e2e/account-keys-seed.mjs
// <core> --state <file>, then this script with UX_STATE=<file>, after the other frames are taken: an account with a key
// no longer signs in with its password alone, and is asked for the key in the break-glass dialog).
// A frame whose seed is missing is skipped, and the run says which seed it wants.
// Sign-in: UX_USER / UX_PASS (admin / vigil-admin-pw). The sign-in page itself (sign-in-light.jpg, sign-in-dark.jpg) is
// taken first, signed out, and then the page a share link opens (share-link-light.jpg, share-link-dark.jpg), as its
// recipient sees it before the secret is shown: Core's real page at an address no link has, so no link is made or
// spent. Asked for alone (`sign-in`, `share-link`), nobody signs in.
// Retake a shot when the page it shows changes (CLAUDE.md › Documentation changes with the code). Take them on a Core
// whose servers are containers, never with Core's own agent on your machine (VIGIL_LOCAL_AGENT=false and a server in a
// container: a frame would show your machine's name, your user and its processes). VIGIL_SHOTS_FORBID=a,b (any case)
// refuses a frame whose page says one of them anywhere (its text, titles, labels, field values): your host's name, your
// user's name. VIGIL_SHOTS_KERNEL=<version> shows that kernel for every server (the frames' reads that carry one,
// GetServerSystem and GetDiagnostics, are answered with it in the browser): a server in a container reports its host
// VM's kernel, whose name can name the machine or another product. VIGIL_SHOTS_SHOW=<real>=<shown>,… writes the second
// in place of the first wherever a frame's page says it, just before the frame is taken: a server in a container is
// reached at an address of your machine's container network (VIGIL_SHOTS_SHOW=192.168.215.2=10.0.0.5).
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const args = process.argv.slice(2);
const option = (name) => {
  const i = args.indexOf(name);
  return i < 0 ? undefined : args.splice(i, 2)[1];
};
const outArg = option('--out');
const width = Number(option('--width') ?? 1440);
const base = args[0] ?? 'http://localhost:8460';
const only = args[1]?.split(',').filter(Boolean);
const out = outArg ? resolve(outArg) : fileURLToPath(new URL('../public/shots/', import.meta.url));
mkdirSync(out, { recursive: true });
const user = process.env.UX_USER ?? 'admin';
const pass = process.env.UX_PASS ?? 'vigil-admin-pw';
/** the docs' language */
const LANG = 'en';
/** the frame: the docs' 1440 × 900 at ×1 (a shot may name its own), or a phone's at ×2 */
/** what no frame may say (VIGIL_SHOTS_FORBID), lower case */
const FORBID = (process.env.VIGIL_SHOTS_FORBID ?? '')
  .split(',')
  .map((x) => x.trim().toLowerCase())
  .filter(Boolean);
/** the forbidden words a page says, anywhere a person can read or a field holds */
const saysForbidden = (page) =>
  FORBID.length
    ? page.evaluate((words) => {
        const parts = [document.title, document.body.innerText];
        for (const el of document.querySelectorAll('[title], [aria-label], [placeholder], [alt], input, textarea'))
          parts.push(
            el.getAttribute('title') ?? '',
            el.getAttribute('aria-label') ?? '',
            el.getAttribute('placeholder') ?? '',
            el.getAttribute('alt') ?? '',
            'value' in el ? String(el.value ?? '') : '',
          );
        const text = parts.join('\n').toLowerCase();
        return words.filter((w) => text.includes(w));
      }, FORBID)
    : Promise.resolve([]);
/** what a frame shows in place of what the page says (VIGIL_SHOTS_SHOW): [real, shown] pairs */
const SHOW = (process.env.VIGIL_SHOTS_SHOW ?? '')
  .split(',')
  .map((x) => x.split('=').map((y) => y.trim()))
  .filter((x) => x.length === 2 && x[0]);
/** the page with every SHOW pair applied to its text and titles (the page is not touched again before its frame) */
const showInstead = (page) =>
  SHOW.length
    ? page.evaluate((pairs) => {
        const put = (text) => pairs.reduce((t, [real, shown]) => t.split(real).join(shown), text);
        const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        for (let n = walk.nextNode(); n; n = walk.nextNode()) if (n.nodeValue !== put(n.nodeValue)) n.nodeValue = put(n.nodeValue);
        // a value the UI splits into several text nodes (a Mono breaks an address after its '/' and ':'): replace it
        // across them in the innermost element that holds it whole, the shown words in the first node it starts in
        for (const [real, shown] of pairs) {
          if (shown.includes(real)) continue; // nothing to gain, and the loop below would never end
          const holders = [...document.body.querySelectorAll('*')].filter(
            (el) => el.textContent.includes(real) && ![...el.children].some((c) => c.textContent.includes(real)),
          );
          for (const el of holders) {
            for (;;) {
              const nodes = [];
              const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
              for (let n = w.nextNode(); n; n = w.nextNode()) nodes.push(n);
              const all = nodes.map((n) => n.nodeValue).join('');
              const at = all.indexOf(real);
              if (at < 0) break;
              let pos = 0;
              let left = real.length;
              let first = true;
              for (const n of nodes) {
                const end = pos + n.nodeValue.length;
                if (end > at && left > 0) {
                  const from = Math.max(at - pos, 0);
                  const take = Math.min(n.nodeValue.length - from, left);
                  n.nodeValue = n.nodeValue.slice(0, from) + (first ? shown : '') + n.nodeValue.slice(from + take);
                  left -= take;
                  first = false;
                }
                pos = end;
              }
            }
          }
        }
        for (const el of document.querySelectorAll('[title]')) el.setAttribute('title', put(el.getAttribute('title')));
      }, SHOW)
    : Promise.resolve();
/** the kernel the frames show (VIGIL_SHOTS_KERNEL), in place of the one the servers report */
const KERNEL = process.env.VIGIL_SHOTS_KERNEL?.trim();
/** a read's answer with KERNEL for every server's kernel (GetServerSystem: the server's; GetDiagnostics: each agent's) */
const withKernel = (name, body) => {
  if (name === 'GetServerSystem' && body?.kernel) body.kernel = KERNEL;
  if (name === 'GetDiagnostics') for (const s of body?.servers ?? []) if (s.agent?.kernel) s.agent.kernel = KERNEL;
  return body;
};
const frame = (size) =>
  width === 1440
    ? { viewport: size ?? { width: 1440, height: 900 }, deviceScaleFactor: 1 }
    : { viewport: { width, height: 844 }, deviceScaleFactor: 2 };
const fileOf = (name, theme) => join(out, width === 1440 ? `${name}-${theme}.jpg` : `${name}-${width}-${theme}.jpg`);

/** the page's slot (the page on the stage, under the window's top bar) */
const SLOT = '[data-page-slot]';
/** a page has drawn: its header (or its first part), or the page that says it failed */
const DRAWN = `${SLOT} :is([data-page-part="0"], [data-not-found])`;

const browser = await chromium.launch();

/** the sign-in page, signed out, once its column has faded in */
const signedOut = [];
if (!only || only.includes('sign-in'))
  for (const theme of ['light', 'dark']) {
    const ctx = await browser.newContext({ ...frame(), colorScheme: theme });
    await ctx.addInitScript(
      ([t, l]) => {
        try {
          localStorage.setItem('vigil:theme', t);
          localStorage.setItem('vigil:lang', l);
        } catch {}
      },
      [theme, LANG],
    );
    const page = await ctx.newPage();
    await page.goto(base);
    await page.waitForSelector('form[data-sign-in]', { timeout: 20000 });
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(800);
    const leaked = await saysForbidden(page);
    if (leaked.length) {
      console.log(`FAILED sign-in-${theme}: the page says ${leaked.join(', ')}`);
      process.exitCode = 1;
      await ctx.close();
      continue;
    }
    const file = fileOf('sign-in', theme);
    await page.screenshot({ path: file, type: 'jpeg', quality: 82 });
    signedOut.push(file);
    console.log(file);
    await ctx.close();
  }
// the page a share link opens, signed out, before "Show the secret" (the page asks Core for nothing until then, so the
// address needs no link behind it; the key after # is one made here, as a sender's browser makes it)
if (!only || only.includes('share-link')) {
  const { encryptShare } = await import('../../../packages/shared/src/share-link.ts');
  const { fragment } = await encryptShare('shown to nobody');
  for (const theme of ['light', 'dark']) {
    const ctx = await browser.newContext({ ...frame(), colorScheme: theme, locale: 'en-US' });
    const page = await ctx.newPage();
    await page.goto(`${base}/share/AAAAAAAAAAAAAAAAAAAAAA#${fragment}`);
    await page.waitForSelector('[data-share-page] [data-open]', { timeout: 20000 });
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(800);
    const leaked = await saysForbidden(page);
    if (leaked.length) {
      console.log(`FAILED share-link-${theme}: the page says ${leaked.join(', ')}`);
      process.exitCode = 1;
      await ctx.close();
      continue;
    }
    const file = fileOf('share-link', theme);
    await page.screenshot({ path: file, type: 'jpeg', quality: 82 });
    signedOut.push(file);
    console.log(file);
    await ctx.close();
  }
}
/** the frames taken signed out */
const SIGNED_OUT = ['sign-in', 'share-link'];
// those alone: nobody signs in
if (only?.every((n) => SIGNED_OUT.includes(n))) {
  await browser.close();
  console.log(`\n${signedOut.length} frames in ${out}`);
  process.exit(0);
}

// UX_STATE=<file>: a signed-in browser's session (Playwright's storage state) in place of signing in, for an account
// whose password alone does not sign in (e2e/account-keys-seed.mjs writes one)
const signin = await browser.newContext(process.env.UX_STATE ? { storageState: process.env.UX_STATE } : {});
const sp = await signin.newPage();
await sp.goto(base);
await sp.waitForSelector('form[data-sign-in], [data-slot=page-shell]', { timeout: 20000 });
if (await sp.locator('form[data-sign-in]').count()) {
  await sp.fill('form[data-sign-in] input[autocomplete^=username]', user);
  await sp.fill('form[data-sign-in] input[autocomplete=current-password]', pass);
  await sp.click('form[data-sign-in] button[type=submit]');
  await sp.waitForSelector('[data-slot=page-shell]', { timeout: 20000 });
}
/** a call to Core as the signed-in person (null when it fails: a feature that is off, a read the person may not make) */
const call = (name, params = {}) =>
  sp.evaluate(
    async ([n, p]) => {
      const r = await fetch(`/api/v1/${n}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(p) });
      return r.ok ? r.json() : null;
    },
    [name, params],
  );
const all = (await call('ListAllResources')) ?? {};
// the reads Core has (one route for every call: the kind is in /openapi.json, not in the address)
const READS = new Set(
  await sp.evaluate(async () =>
    Object.entries((await (await fetch('/openapi.json')).json()).paths)
      .filter(([, o]) => o.post.tags.includes('read'))
      .map(([p]) => p.slice('/api/v1/'.length)),
  ),
);
/** writes let through: the directory frame's test changes nothing (Activity records that it ran) */
const PASS = new Set(['TestLdapSettings']);
const state = await signin.storageState();
// the account's passkeys and security keys (e2e/account-keys-seed.mjs makes one of each)
const KEYS = (await sp.evaluate(async () => (await fetch('/auth/passkeys')).json().catch(() => null))) ?? [];

const named = (t, n) => (all[t] ?? []).find((r) => r.name === n) ?? (all[t] ?? []).find((r) => !r.template);
const app = named('App', 'doc-web');
const server = (all.Server ?? []).find((s) => s.state === 'Ok') ?? (all.Server ?? [])[0];
const workflow = (all.Workflow ?? []).find((r) => r.name.startsWith('doc-')) ?? (all.Workflow ?? [])[0];
// the approvals seed's requests (e2e/approvals-shots.mjs: apv-shop and Production, apv-production)
const waiting = ((await call('ListApprovalRequests', { status: 'pending' })) ?? []).filter((r) => r.target_name?.startsWith('apv-'));
const change = waiting.find((r) => r.operation === 'UpdateApp');
const APV = waiting.length ? undefined : 'the apv- seed (node e2e/approvals-shots.mjs <core>)';
const ldap = await call('GetLdapSettings');
const LDAP =
  ldap?.enabled && ldap.urls?.length ? undefined : 'Directory sign-in set up against the stand-in directory (e2e/ldap-shots.mjs)';

/** a list's first row, opened (it opens beside the list, or as its page) */
const firstRow = async (page) => {
  await page.locator(`${SLOT} [data-slot=table-body] > tr[data-slot=table-row]`).first().click({ timeout: 15000 });
  await page.waitForTimeout(1200);
};

/**
 * { name: the file's (the docs name it), path: the page, act: what is done on it before the frame (a row opened, a
 * dialog filled), size: a frame of its own, needs: the seed it wants when that is missing on this Core }
 */
const SHOTS = [
  { name: 'dashboard', path: '/' },
  { name: 'app', path: app && `/apps/${app.id}`, needs: !app && 'an app (e2e/motion-seed.mjs <core> doc-)' },
  { name: 'app-new', path: '/apps/new' },
  {
    name: 'server',
    path: server && `/servers/${server.id}`,
    needs: !server && 'a server',
    // the system's facts come on their own clock: the frame waits for the uptime they carry (Details › Up for)
    act: async (page) => {
      await page.locator(SLOT).getByText('Up for', { exact: true }).waitFor({ timeout: 20000 });
      await page.waitForTimeout(800);
    },
  },
  { name: 'containers', path: '/containers' },
  {
    name: 'sandboxes',
    path: '/sandboxes',
    needs:
      !(all.Sandbox ?? []).some((r) => !r.template) &&
      'a sandbox (a Core with the stand-in msb: VIGIL_MSB_BIN, VIGIL_MSB_HYPERVISOR=assume)',
  },
  { name: 'workflow', path: workflow && `/workflows/${workflow.id}`, needs: !workflow && 'a workflow (e2e/motion-seed.mjs <core> doc-)' },
  { name: 'schedules', path: '/workflows?tab=schedules' },
  { name: 'alerts', path: '/alerts' },
  // channels whose sends went well: VIGIL_SEED_HOOK=<a receiver of your own> on motion-seed.mjs
  { name: 'channels', path: '/alerts?tab=channels' },
  { name: 'activity', path: '/activity' },
  { name: 'docker-events', path: '/activity?tab=events' },
  { name: 'secrets', path: '/secrets?path=/shop' },
  // admin pages (seed people, sessions and the policy first: e2e/people-seed.mjs)
  { name: 'audit-log', path: '/audit' },
  { name: 'sessions', path: '/profile?tab=sessions' },
  // Your account › Sign-in with a passkey and a security key in its list (docs/site/security/two-step.md)
  {
    name: 'account-sign-in',
    path: '/profile?tab=sign-in',
    needs:
      !(Array.isArray(KEYS) && KEYS.some((k) => k.kind === 'security_key') && KEYS.some((k) => k.kind !== 'security_key')) &&
      'a passkey and a security key on the account (node e2e/account-keys-seed.mjs <core> --state <file>, then UX_STATE=<file>)',
    act: async (page) => {
      await page.locator(`${SLOT} [data-passkey-row]`).first().waitFor({ timeout: 15000 });
      // the Passkeys and security keys card at the head of the frame, its list under it
      await page
        .locator(SLOT)
        .getByText('Passkeys and security keys', { exact: true })
        .first()
        .evaluate((el) => {
          let s = el.parentElement;
          while (s && !(s.scrollHeight > s.clientHeight && /(auto|scroll)/.test(getComputedStyle(s).overflowY))) s = s.parentElement;
          s = s ?? document.scrollingElement;
          s.scrollTop += el.getBoundingClientRect().top - s.getBoundingClientRect().top - 110;
        });
      await page.waitForTimeout(600);
    },
  },
  { name: 'security-policy', path: '/settings/security' },
  // CI trust and a secret sync with drift, their first row opened (seed and shoot both: e2e/ci-sync-seed.mjs <port> --docs)
  { name: 'ci-trust', path: '/settings/ci-trust', act: firstRow },
  { name: 'secret-sync', path: '/secrets?tab=syncs', act: firstRow },
  // Approvals (docs/site/security/approvals.md): the requests, the config change's request, break-glass being started
  { name: 'approvals', path: '/approvals', needs: APV },
  {
    name: 'approval-request',
    path: change && `/approvals/${change.id}`,
    needs: APV ?? (!change && 'a config change waiting (the apv- seed)'),
  },
  {
    name: 'approvals-break-glass',
    path: '/approvals',
    needs: APV,
    act: async (page) => {
      await page
        .locator(`${SLOT} [data-open-break-glass]`)
        .or(page.locator(SLOT).getByRole('button', { name: 'Break glass', exact: true }))
        .first()
        .click({ timeout: 15000 });
      const dialog = page.locator('[role=dialog]').last();
      await dialog.locator('input').first().fill('Checkout is down and the release managers are not reachable', { timeout: 15000 });
      const password = dialog.locator('input[autocomplete=current-password]');
      if (await password.count()) await password.first().fill(pass);
      await page.waitForTimeout(900);
    },
  },
  // Directory sign-in with a test of alice, before she has signed in (docs/site/security/ldap.md), 1280 × 860
  {
    name: 'directory',
    path: '/settings/sign-in/directory',
    size: { width: 1280, height: 860 },
    needs: LDAP,
    act: async (page) => {
      await page.locator(SLOT).getByLabel('Username to find').fill('alice', { timeout: 15000 });
      await page.locator(SLOT).getByRole('button', { name: 'Test', exact: true }).click({ timeout: 15000 });
      const saw = page.locator(SLOT).getByText('What Vigil saw').first();
      await saw.waitFor({ timeout: 20000 });
      // the Test card, what Vigil saw and alice's card in view, above the save bar at the window's foot
      await saw.evaluate((el) => {
        let s = el.parentElement;
        while (s && !(s.scrollHeight > s.clientHeight && /(auto|scroll)/.test(getComputedStyle(s).overflowY))) s = s.parentElement;
        s = s ?? document.scrollingElement;
        s.scrollTop += el.getBoundingClientRect().top - s.getBoundingClientRect().top - 220;
      });
      await page.waitForTimeout(1200);
    },
  },
].filter((s) => !only || only.includes(s.name));
for (const n of only ?? []) if (!SIGNED_OUT.includes(n) && !SHOTS.some((s) => s.name === n)) console.log(`no shot named ${n}`);

const taken = [...signedOut];
/** name → why it was not taken */
const missed = new Map();
const failed = new Map();
const errors = new Set();
// the person's language, English for the frames and put back after
const spoke = (await sp.evaluate(async () => (await (await fetch('/auth/me')).json()).user?.language)) ?? null;
try {
  if (spoke !== LANG) await call('SetUserLanguage', { language: LANG });
  for (const theme of ['light', 'dark']) {
    for (const size of [...new Set(SHOTS.map((s) => s.size))]) {
      const ctx = await browser.newContext({ ...frame(size), colorScheme: theme, storageState: state });
      await ctx.addInitScript(
        ([t, l]) => {
          try {
            localStorage.setItem('vigil:theme', t);
            localStorage.setItem('vigil:lang', l);
            // Vigil's default colour pair, newer than the account's (so the account's own choice is not worn)
            localStorage.setItem('vigil:palette', 'current');
            localStorage.setItem('vigil:appearance-at', String(9e15));
            localStorage.setItem('vigil:sky', 'on');
          } catch {}
        },
        [theme, LANG],
      );
      await ctx.route(/\/api\/v1\//, async (route) => {
        const name = new URL(route.request().url()).pathname.slice('/api/v1/'.length);
        if (KERNEL && (name === 'GetServerSystem' || name === 'GetDiagnostics')) {
          const answer = await route.fetch();
          return route.fulfill({ response: answer, json: withKernel(name, await answer.json().catch(() => null)) });
        }
        return READS.has(name) || PASS.has(name)
          ? route.continue()
          : route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
      });
      const page = await ctx.newPage();
      page.on('pageerror', (e) => errors.add(`${page.url().slice(base.length)}: ${e.message}`));
      /** the calls Core refused while a shot's page drew (a page that says "Not found" is no frame for the docs) */
      let refused = [];
      page.on('response', (r) => {
        if (r.status() >= 400 && r.url().includes('/api/v1/')) refused.push(`${r.url().split('/api/v1/')[1]} ${r.status()}`);
      });
      const fail = (name, why) => {
        failed.set(`${name}-${theme}`, why);
        console.log(`FAILED ${name}-${theme}: ${why}`);
      };
      for (const { name, path, act, needs } of SHOTS.filter((s) => s.size === size)) {
        if (!path) {
          missed.set(name, `needs ${needs}`);
          continue;
        }
        refused = [];
        await page.goto(base + path);
        if (!(await page.waitForSelector(DRAWN, { timeout: 20000 }).then(Boolean, () => false))) {
          fail(name, 'no page drew in 20 s');
          continue;
        }
        if (needs) {
          missed.set(name, `needs ${needs}`);
          continue;
        }
        await page.evaluate(() => document.fonts.ready);
        await page.waitForFunction(() => !document.querySelector('.page-arriving'), null, { timeout: 5000 }).catch(() => {});
        await page.waitForTimeout(2600);
        const worn = await page.evaluate(() => ({
          dark: document.documentElement.classList.contains('dark'),
          lang: document.documentElement.lang,
          gone: document.querySelector('[data-page-slot] [data-not-found]')?.getAttribute('data-not-found'),
        }));
        let err = worn.gone
          ? `the page did not draw (${worn.gone})`
          : worn.dark !== (theme === 'dark')
            ? `the ${theme} theme is not worn`
            : worn.lang !== LANG
              ? `the page is in ${worn.lang}`
              : null;
        if (!err && act)
          err = await act(page).then(
            () => null,
            (e) => String(e.message ?? e).split('\n')[0],
          );
        if (!err && refused.length) err = `Core refused ${[...new Set(refused)].join(', ')}`;
        if (!err) {
          await showInstead(page);
          const leaked = await saysForbidden(page);
          if (leaked.length) err = `the page says ${leaked.join(', ')}`;
        }
        if (err) {
          fail(name, err);
          continue;
        }
        const file = fileOf(name, theme);
        await page.screenshot({ path: file, type: 'jpeg', quality: 82 });
        taken.push(file);
        console.log(file);
      }
      await ctx.close();
    }
  }
} finally {
  if (spoke !== LANG) await call('SetUserLanguage', { language: spoke });
  await signin.close();
  await browser.close();
}

console.log(`\n${taken.length} frames in ${out}`);
if (missed.size) {
  console.log(`\nNot taken, a seed is missing: ${missed.size}`);
  for (const [n, why] of missed) console.log(`  ${n}: ${why}`);
}
if (errors.size) console.log(`\nPage errors:\n  ${[...errors].join('\n  ')}`);
if (failed.size) {
  console.log(`\nFailed: ${failed.size}`);
  for (const [n, why] of failed) console.log(`  ${n}: ${why}`);
  process.exitCode = 1;
}
