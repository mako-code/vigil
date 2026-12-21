#!/usr/bin/env node
// Every state of the sign-in page (pages/Login.tsx), photographed: the plain sign-in, with providers and a passkey, a
// fresh install's first account and its first password, sign-up, the second step (code, recovery code, passkey), a new
// password, an invitation (and one that is over or only through a provider), an account that waits, the one provider it
// goes to by itself, providers alone, no way in, a provider's refusal, a refusal, the lock after too many tries, the
// button at work and its welcome, a custom brand, the two-step setup a policy asks for (EnrolGate, the same frame), two
// other colour pairs, and Reduce motion. What this Core cannot show by itself (providers, an invitation, a second step's
// refusal) is stubbed in the browser: /auth/info, and the one call
// the state makes, are answered by the script, never by Core; no wrong password is ever sent to Core (its lockout is
// shared by everyone signing in from this address). Signs in for real at the end, through the page, with no console
// error. Frames go to the folder given (default e2e/.artifacts/sign-in), named <state>-<lang>-<theme>-<width>.png.
//   node e2e/sign-in-shots.mjs <base> [<out dir>] [--states a,b] [--widths 390,1440,2560] [--themes dark,light]
//     [--langs en,de] [--settle <ms>] [--user admin --pass vigil-admin-pw]
import { fileURLToPath } from 'node:url';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const args = process.argv.slice(2);
const flag = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : dflt;
};
const positional = args.filter((a, i) => !a.startsWith('--') && !args[i - 1]?.startsWith('--'));
const base = positional[0] ?? 'http://localhost:5491';
const out = positional[1] ?? fileURLToPath(new URL('.artifacts/sign-in', import.meta.url));
const widths = flag('widths', '390,1440,2560').split(',').map(Number);
const themes = flag('themes', 'dark,light').split(',');
const langs = flag('langs', 'en,de').split(',');
const only = flag('states', '')?.split(',').filter(Boolean);
const settle = Number(flag('settle', '700'));
const user = flag('user', 'admin');
const pass = flag('pass', 'vigil-admin-pw');
mkdirSync(out, { recursive: true });

const HEIGHT = { 390: 844, 1440: 900, 2560: 1300 };
const PROVIDERS = [
  { id: 'authentik', name: 'Authentik', icon: 'shield', kind: 'oidc' },
  { id: 'staff', name: 'Staff directory', icon: 'badge', kind: 'oidc' },
];
const LOGO = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" rx="5" fill="#e07a2f"/><path d="M8 16l4-8 4 8" stroke="#fff" stroke-width="2" fill="none"/></svg>',
)}`;
const json = (status, body) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** each state: what /auth/info says on top of Core's, the address, the calls stubbed, and what to do before the frame */
const STATES = [
  { name: 'sign-in' },
  { name: 'providers', info: { providers: PROVIDERS } },
  { name: 'registration', info: { registration: true } },
  {
    name: 'sign-up',
    info: { registration: true },
    act: async (p) => {
      await p.getByRole('button', { name: /create an account|konto anlegen/i }).click();
    },
  },
  { name: 'first-run', info: { first_run: true } },
  { name: 'first-password', info: { initial_admin: { username: 'admin', file: '/var/lib/vigil/initial-admin-password' } } },
  {
    name: 'refused',
    routes: {
      'auth/login': () =>
        json(401, { error: 'That username and password do not match', code: 'err.authRoutes.thatUsernameAndPasswordDoNot' }),
    },
    act: async (p) => {
      await signInWith(p, 'mira', 'not-her-password');
      await p.waitForSelector('[data-note=refusal]');
    },
  },
  {
    name: 'locked',
    routes: {
      'auth/login': () =>
        json(429, {
          error: 'Too many attempts. Try again in 42 s',
          code: 'err.authRoutes.tooManyAttemptsTryAgainIn',
          params: { Math: 42 },
        }),
    },
    act: async (p) => {
      await signInWith(p, 'mira', 'not-her-password');
      await p.waitForSelector('[data-note=refusal]');
    },
  },
  {
    name: 'working',
    routes: { 'auth/login': () => new Promise(() => {}) },
    act: async (p) => {
      await signInWith(p, 'mira', 'her-password');
      await wait(700);
    },
    settle: 0,
  },
  {
    name: 'welcome',
    routes: { 'auth/login': () => json(200, { user: { id: 'u1', username: 'mira' } }) },
    act: async (p) => {
      await signInWith(p, 'mira', 'her-password');
      await p
        .waitForSelector(
          '[data-sign-in-go][data-seal], [data-sign-in-go][data-status=done], [data-sign-in-go]:has-text("Welcome"), [data-sign-in-go]:has-text("Willkommen")',
          { timeout: 3000 },
        )
        .catch(() => {});
      await wait(150);
    },
    settle: 0,
    // who am I after the welcome: never answered, so the frame holds the welcome
    meAfter: true,
  },
  { name: 'otp', path: '/?second_factor=totp,passkey' },
  {
    name: 'otp-refused',
    path: '/?second_factor=totp,passkey',
    routes: { 'auth/mfa/totp': () => json(400, { error: 'That code is not right', code: 'err.authExtra.thatCodeIsNotRight' }) },
    act: async (p) => {
      await p.keyboard.type('123456');
      await p.waitForSelector('[data-note=refusal]');
      await wait(900);
    },
  },
  {
    name: 'recovery',
    path: '/?second_factor=totp',
    act: async (p) => {
      await p.getByRole('button', { name: /recovery|wiederherstellungscode/i }).click();
    },
  },
  { name: 'passkey-step', path: '/?second_factor=passkey' },
  {
    name: 'new-password',
    info: { initial_admin: { username: 'admin', file: '/var/lib/vigil/initial-admin-password' } },
    routes: { 'auth/login': () => json(200, { change_password: true, ticket: 't' }) },
    act: async (p) => {
      await p.fill('form[data-sign-in] input[type=password]', 'the-password-core-made');
      await p.click('form[data-sign-in] button[type=submit]');
      await p.waitForSelector('form[data-sign-in=new]');
    },
  },
  {
    name: 'invite',
    path: '/invite/abc123',
    routes: {
      'auth/invite/abc123': () =>
        json(200, {
          username: 'mira',
          invited_by: 'admin',
          expires_at: Date.now() + 86400e3,
          local: true,
          password_min_length: 8,
          providers: [PROVIDERS[0]],
        }),
    },
  },
  {
    name: 'invite-sso',
    path: '/invite/abc123',
    routes: {
      'auth/invite/abc123': () =>
        json(200, {
          username: 'mira',
          invited_by: 'admin',
          expires_at: Date.now() + 86400e3,
          local: false,
          password_min_length: 8,
          providers: PROVIDERS,
        }),
    },
  },
  {
    name: 'invite-over',
    path: '/invite/abc123',
    // Core's own refusal (auth-routes.ts), said in the page's language from its code
    routes: {
      'auth/invite/abc123': () =>
        json(410, {
          error: 'This invitation can no longer be used: it was used already, was revoked, or ran out. Ask for a new one.',
          code: 'err.lifecycle.thisInvitationIsOver',
        }),
    },
  },
  { name: 'waiting', info: { providers: PROVIDERS }, path: '/?waiting=authentik' },
  { name: 'leaving', info: { local: false, providers: [PROVIDERS[0]] }, settle: 600 },
  { name: 'providers-only', info: { local: false, providers: PROVIDERS } },
  { name: 'no-way-in', info: { local: false, providers: [] } },
  {
    name: 'provider-refused',
    info: { providers: PROVIDERS },
    // Core's own refusal (sso-routes.ts), said in the page's language from its code
    path: '/?login_error=That%20sign-in%20took%20too%20long%20or%20was%20already%20used.%20Start%20again.&login_code=err.sso.thatSignInTookTooLong',
  },
  { name: 'brand', info: { title: 'Northwind Ops', logo_url: LOGO } },
  // the two-step setup a policy asks for (EnrolGate, the same frame, wide): a session that may only set it up
  {
    name: 'enrol',
    me: { id: 'u1', username: 'mira', restricted: true, totp_enabled: false, passkeys: 0 },
    // its passkeys, and the language this browser wears saved to the account: answered here, as a session's would be
    routes: { 'auth/passkeys': () => json(200, []), 'api/**': () => json(200, {}) },
    ready: '[data-enrol-gate]',
  },
  // the one filled button wears the colour pair the person chose
  { name: 'pair-jade', storage: { 'vigil:palette': 'jade' } },
  { name: 'pair-crimson', storage: { 'vigil:palette': 'crimson' } },
  { name: 'reduced', reduced: true },
];

async function signInWith(p, u, pw) {
  await p.fill('form[data-sign-in] input[autocomplete^=username]', u);
  await p.fill('form[data-sign-in] input[type=password]', pw);
  await p.click('form[data-sign-in] button[type=submit]');
}

const browser = await chromium.launch();
const realInfo = await (await fetch(`${base}/auth/info`)).json();
const problems = [];
let shots = 0;

for (const st of STATES.filter((s) => !only?.length || only.includes(s.name))) {
  for (const lang of langs)
    for (const theme of themes)
      for (const width of widths) {
        const ctx = await browser.newContext({
          viewport: { width, height: HEIGHT[width] ?? 900 },
          colorScheme: theme,
          reducedMotion: st.reduced ? 'reduce' : 'no-preference',
          deviceScaleFactor: width <= 400 ? 2 : 1,
          serviceWorkers: 'block',
        });
        await ctx.addInitScript(
          ([l, th, more]) => {
            try {
              localStorage.setItem('vigil:lang', l);
              localStorage.setItem('vigil:theme', th);
              for (const [k, v] of Object.entries(more)) localStorage.setItem(k, v);
            } catch {}
          },
          [lang, theme, st.storage ?? {}],
        );
        const page = await ctx.newPage();
        const errors = [];
        page.on('pageerror', (e) => errors.push(String(e)));
        page.on('console', (m) => {
          // a stubbed refusal is logged by the browser as a failed resource: that is the state, not a fault
          if (m.type() === 'error' && !/status of (4\d\d)/.test(m.text())) errors.push(m.text());
        });
        await page.route('**/auth/info', (r) => r.fulfill(json(200, { ...realInfo, ...(st.info ?? {}) })));
        // nobody is signed in in a fresh context: who am I says so at once (and, after a welcome, is never answered)
        let asked = 0;
        await page.route('**/auth/me', (r) =>
          st.me
            ? r.fulfill(json(200, { user: st.me }))
            : st.meAfter && asked++ > 0
              ? undefined
              : r.fulfill(json(401, { error: 'Sign in first' })),
        );
        for (const [path, answer] of Object.entries(st.routes ?? {}))
          await page.route(`**/${path}`, async (r) => {
            const a = await answer();
            await r.fulfill(a);
          });
        try {
          await page.goto(`${base}${st.path ?? '/'}`, { waitUntil: 'domcontentloaded' });
          await page.waitForSelector(st.ready ?? 'form[data-sign-in]', { timeout: 15000 });
          // the column has faded in before anything is pressed
          if (st.act) {
            await wait(st.reduced ? 100 : 500);
            await st.act(page);
            // the pointer leaves what it pressed: no hover on the frame
            await page.mouse.move(0, 0);
          }
          await wait(st.settle ?? settle);
          const file = join(out, `${st.name}-${lang}-${theme}-${width}.png`);
          await page.screenshot({ path: file });
          shots++;
        } catch (e) {
          problems.push(`${st.name} ${lang} ${theme} ${width}: ${String(e).split('\n')[0]}`);
          await page.screenshot({ path: join(out, `${st.name}-${lang}-${theme}-${width}-FAILED.png`) }).catch(() => {});
        }
        if (errors.length) problems.push(`${st.name} ${lang} ${theme} ${width}: ${errors.join(' | ')}`);
        await ctx.close();
      }
}

// and a real sign-in through the page, against Core: the window opens
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('form[data-sign-in]', { timeout: 15000 });
  await signInWith(page, user, pass);
  const opened = await page
    .waitForSelector('[data-slot=page-shell]', { timeout: 15000 })
    .then(() => true)
    .catch(() => false);
  console.log(opened ? '  ok   signed in through the page: the window opened' : '  FAIL signing in through the page');
  if (!opened) problems.push('a real sign-in did not open the window');
  if (errors.length) problems.push(`real sign-in: ${errors.join(' | ')}`);
  await page.screenshot({ path: join(out, 'signed-in-1440.png') });
  await ctx.close();
}

await browser.close();
console.log(`${shots} frames in ${out}`);
if (problems.length) {
  console.log(problems.map((p) => `  FAIL ${p}`).join('\n'));
  process.exit(1);
}
