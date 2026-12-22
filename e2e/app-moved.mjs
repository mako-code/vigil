#!/usr/bin/env node
// An app moved to another server: the card on its Overview that says where its old copy still runs, in English and
// German, light and dark, at 390, 1440 and 1920, with no console error; Keep it running there leaves it, Take it down
// there takes its containers down and the card goes.
//   node e2e/app-moved.mjs <core> [out dir]
// Signs in as VIGIL_E2E_USER / VIGIL_E2E_PASS (default admin / vigil-admin-pw). It starts a second agent and makes an app
// (amv-…) on the server `local`, and removes both.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const [core, out = 'e2e/.artifacts/app-moved'] = process.argv.slice(2);
if (!core) throw new Error('usage: node e2e/app-moved.mjs <core> [out dir]');
mkdirSync(out, { recursive: true });
const WORDS = {
  en: {
    title: 'amv-shop still runs on local',
    runs: /1 container from before it was moved/,
    down: 'Take it down there',
    keep: 'Keep it running there',
  },
  de: {
    title: 'amv-shop läuft noch auf local',
    runs: /1 Container von vor dem Umzug/,
    down: 'Dort abbauen',
    keep: 'Dort weiterlaufen lassen',
  },
};
const browser = await chromium.launch();
const user = { username: process.env.VIGIL_E2E_USER ?? 'admin', password: process.env.VIGIL_E2E_PASS ?? 'vigil-admin-pw' };
const first = await browser.newContext();
assert.ok((await first.request.post(`${core}/auth/login`, { data: user })).ok(), 'sign in');
const call = async (name, data = {}) => {
  const r = await first.request.post(`${core}/api/v1/${name}`, { data });
  assert.ok(r.ok(), `${name}: ${await r.text()}`);
  return r.json();
};
const ended = async (run) => {
  for (;;) {
    const u = await call('GetRun', { id: run.id });
    if (u.status === 'Complete') return u;
    await new Promise((r) => setTimeout(r, 300));
  }
};
const compose = 'services:\n  web:\n    image: busybox:1.37\n    command: sleep 3600\n    network_mode: none\n    stop_grace_period: 0s\n';
// another server: an agent of its own on the same Docker (DOCKER_HOST), whose engine says it is another one. (One that never
// connected may be the same machine, and nothing is said of an old copy then.)
const root = mkdtempSync(join(tmpdir(), 'vigil-amv-'));
writeFileSync(
  join(root, 'docker'),
  `#!/bin/sh\n[ "$1" = info ] && exec echo 'ANOTHER:ENGINE '\nPATH='${process.env.PATH}' exec docker "$@"\n`,
  {
    mode: 0o755,
  },
);
const key = await call('CreateOnboardingKey', { name: 'amv', tags: [] });
const agent = spawn(process.env.VIGIL_AGENT_BIN ?? 'agent/bin/vigil-agent', [], {
  env: {
    ...process.env,
    PATH: `${root}:${process.env.PATH}`,
    VIGIL_ROOT_DIR: root,
    VIGIL_PORT: '0',
    VIGIL_CORE_ADDRESS: core.replace(/^http/, 'ws'),
    VIGIL_ONBOARDING_KEY: key.key,
    VIGIL_CONNECT_AS: 'amv-edge',
    VIGIL_CORE_PUBLIC_KEYS: (await call('GetCoreInfo')).public_key,
  },
  stdio: 'ignore',
});
let edge;
for (let i = 0; i < 60 && edge?.state !== 'Ok'; i++) {
  await new Promise((r) => setTimeout(r, 500));
  edge = (await call('ListServers')).find((x) => x.name === 'amv-edge');
}
assert.equal(edge?.state, 'Ok', 'the second agent connects');
const app = await call('CreateApp', { name: 'amv-shop', config: { server_id: 'local', pull: false, verify_s: 2, compose } });
try {
  assert.ok((await ended(await call('DeployApp', { app: app.id }))).success);
  await call('UpdateApp', { app: app.id, config: { server_id: edge.id } });
  const state = await first.storageState();
  for (const [lang, theme, width] of [
    ['en', 'light', 1440],
    ['de', 'dark', 1440],
    ['de', 'light', 390],
    ['en', 'dark', 390],
    ['en', 'dark', 1920],
    ['de', 'light', 1920],
  ]) {
    const w = WORDS[lang];
    await call('SetUserLanguage', { language: lang });
    const ctx = await browser.newContext({ storageState: state, viewport: { width, height: 900 }, colorScheme: theme });
    await ctx.addInitScript(
      ([l, t]) => {
        localStorage.setItem('vigil:lang', l);
        localStorage.setItem('vigil:theme', t);
      },
      [lang, theme],
    );
    const page = await ctx.newPage();
    const errors = [];
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(`${core}/apps/${app.id}`);
    const card = page.locator('[data-old-copy]');
    await card.getByText(w.title).waitFor();
    assert.match(await card.innerText(), w.runs);
    await page.waitForTimeout(700);
    await page.screenshot({ path: join(out, `${lang}-${theme}-${width}.png`) });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'the page scrolls sideways');
    await card.getByRole('button', { name: w.down }).click();
    const dialog = page.getByRole('alertdialog');
    await dialog.waitFor();
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(out, `${lang}-${theme}-${width}-ask.png`) });
    await dialog.getByRole('button', { name: w.keep }).click();
    await dialog.waitFor({ state: 'hidden' });
    if (lang === 'de' && width === 1920) {
      await card.getByRole('button', { name: w.down }).click();
      await dialog.getByRole('button', { name: w.down }).click();
      await card.waitFor({ state: 'detached', timeout: 30_000 });
    }
    assert.deepEqual(errors, [], `${lang} ${theme} ${width}`);
    console.log(`ok  ${lang} ${theme} ${width}`);
    await ctx.close();
  }
} finally {
  await call('SetUserLanguage', { language: 'en' });
  await call('DeleteApp', { app: app.id });
  await call('DeleteServer', { server: edge.id });
  agent.kill('SIGTERM');
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
