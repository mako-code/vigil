#!/usr/bin/env node
// Connect a server (/servers/new) against a running Core (e2e/README.md), signed in as admin /
// vigil-admin-pw:
//   outbound   the name and the name it connects as, the way chosen (the agent connects to Vigil, the default), the
//              command with an onboarding key Vigil made for it (Core's address, the name, Core's key; listed in the
//              keys as "Connect <name>"), Without Docker's command, the link to Onboarding keys, the summary listening,
//              and the step waiting calmly while the agent has not connected (Open unavailable, nothing red)
//   inbound    ?mode=inbound, its command (port 8461), Connect refused with why while the address is empty, then a
//              server made at an address nothing listens on: "Nothing answered at …" with the link to the server kept,
//              Try again saving the corrected address on it, and the link landing on the server's page
//   who        someone who is not an admin starts on inbound, with outbound unavailable and why; someone who may not
//              create servers gets why in place of the steps (both from /auth/me as the browser sees it)
// in English on the light theme, then in German on the dark one with the language switched live and back, with no
// console error and no failed request. The language is the browser's alone (Core's /auth/me is answered with it), so
// the admin's own choice in a shared Core never changes. With --shots, each step and state is also taken in English
// and German, light and dark, 390, 1440 and 1920 wide, as new-<what>-<lang>-<theme>-<width>.png.
//
// What it makes on Core: servers named srv-new-<run>-… (inbound, at an address nothing listens on) and the onboarding
// keys "Connect srv-new-<run>-…"; it deletes them at the end, whatever happened, and nothing else.
//   node e2e/servers-new.mjs <core> [<out dir>] [--shots]
import { fileURLToPath } from 'node:url';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const core = args[0] ?? 'http://127.0.0.1:5493';
const out = args[1] ?? fileURLToPath(new URL('.artifacts/servers-new', import.meta.url));
const shots = process.argv.includes('--shots');
const RUN = `srv-new-${Date.now().toString(36)}`;
// nothing listens on the discard port of this machine: Core's dial is refused at once
const NOWHERE = 'ws://127.0.0.1:9';
const NOWHERE2 = 'ws://127.0.0.1:7';
mkdirSync(out, { recursive: true });

const failures = [];
const check = (ok, what) => {
  console.log(ok ? '  ok  ' : '  FAIL', what);
  if (!ok) failures.push(what);
};
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const browser = await chromium.launch();
const api = await (await import('playwright-core')).request.newContext({ baseURL: core });
check((await api.post('/auth/login', { data: { username: 'admin', password: 'vigil-admin-pw' } })).ok(), 'signed in');
const call = async (name, params = {}) => {
  const res = await api.post(`/api/v1/${name}`, { data: params });
  return res.ok() ? res.json() : null;
};

/** what this run made on Core: its servers and its onboarding keys, by their names */
async function cleanUp() {
  for (const s of (await call('ListServers')) ?? []) if (s.name.startsWith(RUN)) await call('DeleteServer', { server: s.id });
  for (const k of (await call('ListOnboardingKeys')) ?? [])
    if (String(k.name).includes(RUN)) await call('DeleteOnboardingKey', { id: k.id });
}

/** a browser as admin; `me` changes what /auth/me says of the person (not an admin, may not create servers) */
async function open({ lang = 'en', theme = 'light', width = 1440, height = 900, me } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, colorScheme: theme });
  await ctx.addInitScript(
    ([l, th]) => {
      try {
        localStorage.setItem('vigil:lang', l);
        localStorage.setItem('vigil:theme', th);
      } catch {}
    },
    [lang, theme],
  );
  // the language is this browser's: Core's answer about the admin says it, and a switch is not kept in Core
  const said = { lang };
  await ctx.route('**/auth/me', async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    if (body?.user) {
      body.user.language = said.lang;
      if (me) me(body.user);
    }
    await route.fulfill({ response: res, json: body });
  });
  await ctx.route('**/api/v1/SetUserLanguage', async (route) => {
    said.lang = JSON.parse(route.request().postData() ?? '{}').language ?? said.lang;
    await route.fulfill({ json: {} });
  });
  const page = await ctx.newPage();
  const errors = [];
  const elsewhere = [];
  const calls = [];
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    // the window's own (src/shell, and lib/router's page loader) is not this page's: said at the end, not counted
    (/\/src\/shell\/|\/src\/lib\/router\.tsx[^\n]*\n?[^\n]*Loaded|at Loaded \(/.test(m.text()) ? elsewhere : errors).push(
      m.text().split('\n')[0],
    );
  });
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('requestfailed', (r) => !/\/ws$/.test(r.url()) && errors.push(`failed ${r.url()} ${r.failure()?.errorText}`));
  page.on('response', (r) => r.status() >= 400 && errors.push(`${r.status()} ${r.url()}`));
  page.on('request', (r) => {
    const m = /\/api\/v1\/(\w+)/.exec(r.url());
    if (m) calls.push(m[1]);
  });
  const login = await ctx.request.post(`${core}/auth/login`, { data: { username: 'admin', password: 'vigil-admin-pw' } });
  if (!login.ok()) errors.push('sign-in refused');
  return { ctx, page, errors, elsewhere, calls };
}
const settle = (page, ms = 600) => page.waitForTimeout(ms);
const go = async (page, q = '') => {
  const heading = page.getByRole('heading', { name: /^(Connect a server|Server verbinden)$/ }).first();
  await page.goto(`${core}/servers/new${q}`);
  // a dev server reloads the page when a file it serves changes under it: once more before it counts
  await heading.waitFor({ timeout: 20000 }).catch(async () => {
    await page.goto(`${core}/servers/new${q}`);
    await heading.waitFor({ timeout: 20000 });
  });
  await settle(page);
};
const button = (page, name) => page.getByRole('button', { name, exact: true }).last();
const next = (page) =>
  page
    .getByRole('button', { name: /^(Continue|Weiter)$/ })
    .last()
    .click();
/** the command shown: the snippet's group, by the label it is given */
const command = (page) => page.locator('[data-slot=command-snippet]').first();

/** name it and go to the run step, the way chosen */
async function toRun(page, name, mode) {
  await page.getByLabel(/^(Server name|Server-Name)$/).fill(name);
  await next(page);
  await settle(page);
  if (mode) await page.getByRole('radio', { name: mode }).click();
  await next(page);
  await settle(page);
}

try {
  // ---------------------------------------------------------------- English, light: outbound
  {
    const { ctx, page, errors, elsewhere, calls } = await open();
    await go(page);
    if (shots) await page.screenshot({ path: join(out, 'flow-name.png') });
    const name = `${RUN}-out`;
    await page.getByLabel('Server name').fill(`${name.toUpperCase()}!`);
    check(await page.getByText(`Connects as ${name}.`).isVisible(), 'outbound: the name says what it connects as');
    await page.getByLabel('Server name').fill(name);
    check(await page.getByText('Letters, digits and dashes.').isVisible(), 'outbound: a name as it connects says what it may hold');
    await next(page);
    await settle(page);
    check(
      await page.getByRole('radio', { name: /The agent connects to Vigil/ }).isChecked(),
      'outbound: the agent connecting to Vigil is the default',
    );
    check(await page.getByText('Recommended').isVisible(), 'outbound: it is the recommended way');
    await next(page);
    const cmd = command(page);
    await cmd.waitFor({ timeout: 10000 });
    await page.waitForFunction(
      () => /VIGIL_ONBOARDING_KEY=ob/.test(document.querySelector('[data-slot=command-snippet]')?.textContent ?? ''),
      null,
      {
        timeout: 10000,
      },
    );
    const text = await cmd.innerText();
    check(/docker run -d --name vigil-agent/.test(text), 'outbound: the command runs the agent in Docker');
    check(text.includes(`VIGIL_CONNECT_AS=${name}`), 'outbound: the command carries the name');
    check(/VIGIL_CORE_ADDRESS=wss?:\/\//.test(text), "outbound: the command carries Core's address");
    check(/VIGIL_CORE_PUBLIC_KEYS=\S{20,}/.test(text), "outbound: the command pins Core's key");
    check(/vigil-agent:\d/.test(text), "outbound: the image is the one of Core's version");
    const keys = (await call('ListOnboardingKeys')) ?? [];
    const key = keys.find((k) => k.name === `Connect ${name}`);
    check(!!key && key.expires > Date.now() + 23 * 3600_000, 'outbound: Vigil made an onboarding key "Connect <name>" for 24 hours');
    check(!!key && text.includes(`VIGIL_ONBOARDING_KEY=${key.id}.`), 'outbound: the command carries that key');
    check(calls.filter((c) => c === 'CreateOnboardingKey').length === 1, 'outbound: one key for the page');
    check(
      (await page.getByRole('link', { name: 'Settings › Onboarding keys' }).getAttribute('href')) === '/settings/onboarding',
      'outbound: the command links to Onboarding keys',
    );
    check(await page.getByText(`Listening for ${name}`).isVisible(), 'outbound: The new server listens for the agent');
    check(await page.getByText('The agent connects to Vigil: no open port').isVisible(), 'outbound: the summary says how it connects');
    if (shots) await page.screenshot({ path: join(out, 'flow-run-docker.png') });

    await page.getByRole('radio', { name: 'Without Docker' }).click();
    await settle(page);
    const native = await command(page).innerText();
    check(/VIGIL_PORT=0 vigil-agent/.test(native) && !/docker run/.test(native), 'outbound: Without Docker runs the agent file');
    check(!!key && native.includes(`VIGIL_ONBOARDING_KEY=${key.id}.`), 'outbound: with the same key');
    check(await page.getByText("The agent's file on the host").isVisible(), 'outbound: the summary says it runs as the file');
    await page.getByRole('radio', { name: 'In Docker' }).click();

    // the step waits for the agent: said calmly beside a running mark, Open kept but unavailable, nothing red
    const waiting = page.locator('[data-slot=flow-step-waiting]');
    check(
      (await waiting.isVisible()) && new RegExp(`Waiting for ${esc(name)}: this changes by itself`).test(await waiting.innerText()),
      'outbound: the step says it waits for the agent',
    );
    check((await waiting.getAttribute('role')) === 'status', 'outbound: the wait is a status');
    const openIt = button(page, `Open ${name}`);
    check((await openIt.getAttribute('aria-disabled')) === 'true', 'outbound: Open waits, unavailable, while the agent has not connected');
    await openIt.focus();
    await page.keyboard.press('Enter');
    await settle(page);
    check(
      !(await page.locator('[data-slot=step-form-error]').allInnerTexts()).some((x) => x.trim()) &&
        !(await page.getByRole('button', { name: 'Try again' }).isVisible()),
      'outbound: pressing it turns nothing red and offers no Try again',
    );
    check(calls.includes('GetCoreInfo'), "outbound: the page reads Core's address and key");
    check(errors.length === 0, `outbound: no console errors or failed requests (${errors.slice(0, 4).join(' | ')})`);
    if (elsewhere.length) console.log(`  note the window's own console errors: ${[...new Set(elsewhere)].join(' | ')}`);
    await ctx.close();
  }

  // ---------------------------------------------------------------- English, light: inbound
  {
    const { ctx, page, errors, elsewhere, calls } = await open();
    await go(page, '?mode=inbound');
    const name = `${RUN}-in`;
    await toRun(page, name);
    check(
      await page
        .getByText(/Vigil connects to the agent/)
        .first()
        .isVisible(),
      '?mode=inbound starts on inbound',
    );
    const text = await command(page).innerText();
    check(/-p 8461:8461/.test(text) && /VIGIL_CORE_PUBLIC_KEYS=\S{20,}/.test(text), 'inbound: the command listens on 8461 for this Core');
    await next(page);
    await settle(page);
    const connect = button(page, `Connect ${name}`);
    await connect.click();
    await settle(page);
    check(
      await page.getByText("Give the agent's address.").first().isVisible(),
      'inbound: Connect refuses with why while the address is empty',
    );
    check(!calls.includes('CreateServer'), 'inbound: nothing is made then');
    await page.getByLabel('Agent address').fill(NOWHERE);
    // after a refusal the kit's last button says Try again (it is never disabled), else it keeps the page's words
    await page
      .getByRole('button', { name: new RegExp(`^(Connect ${name}|Try again)$`) })
      .last()
      .click();
    await page.getByText(`Nothing answered at ${NOWHERE}`).first().waitFor({ timeout: 30000 });
    check(true, 'inbound: a refused dial says "Nothing answered at …"');
    const made = ((await call('ListServers')) ?? []).find((s) => s.name === name);
    check(made?.info?.address === NOWHERE, 'inbound: the server is made and kept, at its address');
    const link = page.getByRole('link', { name, exact: true });
    check((await link.getAttribute('href')) === `/servers/${made?.id}`, 'inbound: the notice links to the server kept');
    if (shots) await page.screenshot({ path: join(out, 'flow-inbound-failed.png') });

    await page.getByLabel('Agent address').fill(NOWHERE2);
    await button(page, 'Try again').click();
    await page.getByText(`Nothing answered at ${NOWHERE2}`).first().waitFor({ timeout: 30000 });
    const again = ((await call('ListServers')) ?? []).find((s) => s.name === name);
    check(again?.id === made?.id && again?.info?.address === NOWHERE2, 'inbound: Try again saves the corrected address on the same server');
    check(
      calls.filter((c) => c === 'CreateServer').length === 1 && calls.includes('UpdateServer'),
      'inbound: one CreateServer, then UpdateServer',
    );
    check(!calls.includes('CreateOnboardingKey'), 'inbound: no onboarding key is made');

    await link.click();
    await page.waitForURL(`**/servers/${made?.id}`, { timeout: 10000 });
    await page.getByRole('heading', { name }).first().waitFor({ timeout: 10000 });
    check(true, "inbound: the link lands on the server's page");
    check(errors.length === 0, `inbound: no console errors or failed requests (${errors.slice(0, 4).join(' | ')})`);
    if (elsewhere.length) console.log(`  note the window's own console errors: ${[...new Set(elsewhere)].join(' | ')}`);
    await ctx.close();
  }

  // ---------------------------------------------------------------- who may connect
  {
    const { ctx, page, errors } = await open({ me: (u) => ((u.admin = false), (u.super_admin = false)) });
    await go(page);
    await page.getByLabel('Server name').fill(`${RUN}-na`);
    await next(page);
    await settle(page);
    check(await page.getByRole('radio', { name: /Vigil connects to the agent/ }).isChecked(), 'not an admin: the page starts on inbound');
    check(
      await page.getByText('Only admins may create the onboarding key this needs.').first().isVisible(),
      'not an admin: outbound is unavailable, with why',
    );
    check(errors.length === 0, `not an admin: no console errors (${errors.slice(0, 4).join(' | ')})`);
    await ctx.close();
  }
  {
    const { ctx, page, errors } = await open({ me: (u) => (u.may_create = (u.may_create ?? []).filter((t) => t !== 'Server')) });
    await go(page);
    check(await page.getByText('You may not connect servers').isVisible(), 'may not create servers: why, in place of the steps');
    check((await page.getByLabel('Server name').count()) === 0, 'may not create servers: no form');
    check(errors.length === 0, `may not create servers: no console errors (${errors.slice(0, 4).join(' | ')})`);
    await ctx.close();
  }

  // ---------------------------------------------------------------- German, dark: the words, and the language live
  {
    const { ctx, page, errors, elsewhere } = await open({ lang: 'de', theme: 'dark' });
    await go(page);
    check(await page.getByLabel('Server-Name').isVisible(), 'de: the name is „Server-Name“');
    await page.getByLabel('Server-Name').fill(`${RUN}-de`);
    await next(page);
    await settle(page);
    check(
      await page.getByRole('radio', { name: /Der Agent verbindet sich mit Vigil/ }).isVisible(),
      'de: „Der Agent verbindet sich mit Vigil“',
    );
    for (const [name, word] of [
      ['English', 'The agent connects to Vigil'],
      ['Deutsch', 'Der Agent verbindet sich mit Vigil'],
    ]) {
      await page.getByRole('button', { name: /(Your account|Dein Konto)$/ }).click();
      await settle(page);
      await page.getByRole('radio', { name }).click();
      await page.waitForTimeout(1200);
      await page.keyboard.press('Escape');
      await settle(page);
      check(await page.getByRole('radio', { name: new RegExp(word) }).isVisible(), `the language switched live to ${name}: „${word}“`);
    }
    check(errors.length === 0, `de: no console errors or failed requests (${errors.slice(0, 4).join(' | ')})`);
    if (elsewhere.length) console.log(`  note the window's own console errors: ${[...new Set(elsewhere)].join(' | ')}`);
    await ctx.close();
  }

  // ---------------------------------------------------------------- each step and state, every way it is seen
  if (shots) {
    const views = [
      ['name', async () => {}],
      ['name-typed', async (page, n) => page.getByLabel(/^(Server name|Server-Name)$/).fill(`${n} Web`)],
      [
        'how',
        async (page, n) => {
          await page.getByLabel(/^(Server name|Server-Name)$/).fill(n);
          await next(page);
        },
      ],
      [
        'run-docker',
        async (page, n) => {
          await toRun(page, n);
          await page.waitForFunction(() =>
            /VIGIL_ONBOARDING_KEY=ob/.test(document.querySelector('[data-slot=command-snippet]')?.textContent ?? ''),
          );
        },
      ],
      [
        'run-native',
        async (page, n) => {
          await toRun(page, n);
          await page.getByRole('radio', { name: /^(Without Docker|Ohne Docker)$/ }).click();
        },
      ],
      [
        'run-waiting',
        async (page, n) => {
          await toRun(page, n);
          await page.waitForFunction(() =>
            /VIGIL_ONBOARDING_KEY=ob/.test(document.querySelector('[data-slot=command-snippet]')?.textContent ?? ''),
          );
          await button(page, new RegExp(`^(Open ${esc(n)}|${esc(n)} öffnen)$`)).focus();
          await page.keyboard.press('Enter');
        },
      ],
      ['inbound-run', async (page, n) => toRun(page, n, /^(Vigil connects to the agent|Vigil verbindet sich mit dem Agent)/)],
      [
        'inbound-address',
        async (page, n) => {
          await toRun(page, n, /^(Vigil connects to the agent|Vigil verbindet sich mit dem Agent)/);
          await next(page);
        },
      ],
      [
        'inbound-failed',
        async (page, n) => {
          await toRun(page, n, /^(Vigil connects to the agent|Vigil verbindet sich mit dem Agent)/);
          await next(page);
          await page.getByLabel(/^(Agent address|Agent-Adresse)$/).fill(NOWHERE);
          await button(page, new RegExp(`^(Connect ${esc(n)}|${esc(n)} verbinden)$`)).click();
          await page
            .getByText(new RegExp(esc(NOWHERE)))
            .first()
            .waitFor({ timeout: 30000 });
        },
      ],
    ];
    let i = 0;
    for (const lang of ['en', 'de'])
      for (const theme of ['light', 'dark'])
        for (const width of [390, 1440, 1920]) {
          const { ctx, page, errors, elsewhere } = await open({
            lang,
            theme,
            width,
            height: width === 390 ? 844 : width === 1920 ? 1080 : 900,
          });
          for (const [what, act] of views) {
            await go(page);
            await act(page, `${RUN}-s${i++}`);
            await settle(page, 900);
            await page.screenshot({ path: join(out, `new-${what}-${lang}-${theme}-${width}.png`), fullPage: width === 390 });
          }
          check(errors.length === 0, `shots ${lang} ${theme} ${width}: no console errors (${errors.slice(0, 3).join(' | ')})`);
          if (elsewhere.length)
            console.log(`  note ${lang} ${theme} ${width}: the window's own console errors: ${[...new Set(elsewhere)].length}`);
          await ctx.close();
        }
  }
} catch (e) {
  check(false, `the run stopped: ${String(e).split('\n')[0]}`);
} finally {
  await browser.close();
  await cleanUp();
  const left = ((await call('ListServers')) ?? []).filter((s) => s.name.startsWith(RUN));
  check(left.length === 0, 'every server this run made is deleted');
  await api.dispose();
}
console.log(failures.length ? `\n${failures.length} failed` : '\nall passed');
process.exit(failures.length ? 1 : 0);
