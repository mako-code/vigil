// Upgrades in the UI: Settings › Core (its version, the newest, the release notes and the Upgrade guide, Check now, the
// way by hand when Core runs from a checkout, the agents with the one behind, the channel's switches, Upgrade agents
// asking first), the servers list (a newer agent said beside the server's version), a server's page (its Agent upgrade
// section and the dialog that asks first), at 390 and 1280 in both themes; then, at 1280, an agent upgraded through the
// dialog for real (UPGRADE=0 leaves that out).
//   node e2e/upgrades-check.mjs [base=http://127.0.0.1:9480] [out=e2e/.artifacts/upgrades] [server name=upg-edge-1]
// Needs a Core whose release channel has a newer agent than the server's. For the real upgrade, two signed releases in
// the local registry and an older agent in a container (e2e/README.md › Upgrades says how); for the pages alone, the
// stand-in channel of e2e/settings-core.mjs (packages/core/test/fake-registry.ts) and an agent started from the
// checkout do (UPGRADE=0). The versions are read from Core, never written here. Prints PASS/FAIL per check; exits 1 on
// any failure.
import { chromium } from 'playwright-core';
import { signInPage } from './sign-in-form.mjs';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const base = process.argv[2] ?? 'http://127.0.0.1:9480';
const out = process.argv[3] ?? 'e2e/.artifacts/upgrades';
const serverName = process.argv[4] ?? 'upg-edge-1';
const user = process.env.UX_USER ?? 'admin';
const pass = process.env.UX_PASS ?? 'vigil-admin-pw';
const RUN_UPGRADE = process.env.UPGRADE !== '0';
mkdirSync(out, { recursive: true });

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `: ${detail}` : ''}`);
};

const browser = await chromium.launch();
const signin = await browser.newContext();
const sp = await signin.newPage();
await sp.goto(base);
await signInPage(sp, user, pass, { timeout: 20000 });
const api = (name, params = {}) =>
  sp.evaluate(
    async ([n, p]) =>
      (await fetch(`/api/v1/${n}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(p) })).json(),
    [name, params],
  );
await api('SetUserLanguage', { language: 'en' });
const servers = await api('ListServers');
const server = servers.find((s) => s.name === serverName);
if (!server) throw new Error(`No server ${serverName}`);
const status = await api('GetUpgradeStatus');
const coreVersion = status.core?.version;
const newestCore = status.core?.newer ?? status.channel?.core?.latest;
const agentNow = server.info?.version;
const agentUp = await api('GetAgentUpgrade', { server: server.id });
const newestAgent = agentUp?.newer ?? status.channel?.agent?.latest;
// an agent outside a container on its Docker is upgraded by hand: its page says how, with no Upgrade agent button
const fromVigil = agentUp?.how?.kind !== 'other';
console.log(`Core ${coreVersion}, newest ${newestCore}; ${serverName}'s agent ${agentNow}, newest ${newestAgent}`);
const state = await signin.storageState();

const SLOT = '[data-page-slot]';
const settle = (page) => page.waitForTimeout(1600);
const shot = (page, name) => page.screenshot({ path: join(out, `${name}.png`), fullPage: true });
const slotText = (page) => page.locator(SLOT).first().innerText();

for (const width of [390, 1280]) {
  for (const theme of ['dark', 'light']) {
    const ctx = await browser.newContext({
      viewport: { width, height: width < 600 ? 844 : 900 },
      deviceScaleFactor: width < 600 ? 2 : 1,
      colorScheme: theme,
      storageState: state,
    });
    await ctx.addInitScript((th) => {
      try {
        localStorage.setItem('vigil:theme', th);
      } catch {}
    }, theme);
    const page = await ctx.newPage();
    const tag = `${width}-${theme}`;

    await page.goto(`${base}/settings/core`);
    await page.waitForSelector(`${SLOT} [data-page-part="0"]`, { timeout: 15000 });
    await settle(page);
    await shot(page, `settings-core-${tag}`);
    if (width === 1280 && theme === 'dark') {
      const text = await slotText(page);
      check(
        'Settings › Core shows its version and the newest',
        !!coreVersion && text.includes(coreVersion) && (!newestCore || text.includes(newestCore)),
        `${coreVersion} / ${newestCore}`,
      );
      check(
        'the release notes and the Upgrade guide are linked',
        (await page.locator(`${SLOT} a[href="/docs/prologue/release-notes"]`).count()) > 0 &&
          (await page.locator(`${SLOT} a[href="/docs/prologue/upgrade"]`).count()) > 0,
      );
      check('Check now is offered', (await page.locator(SLOT).getByRole('button', { name: 'Check now' }).count()) === 1);
      check(
        'from a checkout: the way by hand, and no Upgrade Core',
        /git pull/.test(text) && (await page.locator(SLOT).getByRole('button', { name: 'Upgrade Core' }).count()) === 0,
      );
      check(
        'the agents with their versions, the one behind said beside it',
        text.includes(serverName) && !!newestAgent && text.includes(newestAgent),
      );
      check(
        'the channel switches (admins)',
        (await page.getByRole('switch', { name: 'Allow unsigned images' }).count()) === 1 &&
          (await page.getByRole('switch', { name: 'Offer pre-releases' }).count()) === 1,
      );
      // the Upgrade agents dialog, asked first, step by step
      await page.locator(SLOT).getByRole('button', { name: 'Upgrade agents' }).first().click();
      const dialog = page.getByRole('dialog').last();
      await dialog.waitFor({ timeout: 5000 });
      await settle(page);
      await shot(page, `settings-core-upgrade-agents-dialog-${tag}`);
      check('Upgrade agents asks first, with its steps', /Upgrade \d+ agents? to/.test(await dialog.innerText()));
      await dialog.getByRole('button', { name: 'Cancel' }).click();
      await page.waitForTimeout(600);
    }

    await page.goto(`${base}/servers`);
    await page.waitForSelector(`${SLOT} [data-morph-key="${server.id}"]`, { timeout: 15000 });
    await settle(page);
    await shot(page, `servers-${tag}`);
    if (theme === 'dark' && width >= 1280)
      check(
        `servers list at ${width}: a newer agent beside the server's version`,
        !!newestAgent && (await page.locator(`${SLOT} [data-morph-key="${server.id}"]`).first().innerText()).includes(newestAgent),
      );

    await page.goto(`${base}/servers/${server.id}`);
    await page.locator(SLOT).getByText(`Agent ${newestAgent} is out`).first().waitFor({ timeout: 15000 });
    await settle(page);
    await shot(page, `server-${tag}`);
    const section = page.locator(SLOT).getByRole('button', { name: 'Upgrade agent' }).first();
    if (theme === 'dark')
      check(
        `the server's page at ${width}: Agent ${newestAgent} is out, ${fromVigil ? 'with Upgrade agent' : 'upgraded by hand (no Upgrade agent)'}`,
        fromVigil ? (await section.count()) === 1 : (await section.count()) === 0,
      );
    if (!fromVigil) {
      await ctx.close();
      continue;
    }
    await section.click();
    const dialog = page.getByRole('dialog').last();
    await dialog.waitFor({ timeout: 5000 });
    await settle(page);
    await shot(page, `server-upgrade-dialog-${tag}`);
    if (theme === 'dark')
      check(
        `the agent dialog at ${width}: its steps, the release notes`,
        (await dialog.locator('li').count()) >= 3 && (await dialog.locator('a[href^="/docs/prologue/"]').count()) >= 1,
      );
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await page.waitForTimeout(600);
    await ctx.close();
  }
}

if (RUN_UPGRADE && fromVigil) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: 'dark', storageState: state });
  const page = await ctx.newPage();
  await page.goto(`${base}/servers/${server.id}`);
  const to = newestAgent;
  await page.locator(SLOT).getByRole('button', { name: 'Upgrade agent' }).first().click();
  const dialog = page.getByRole('dialog').last();
  await dialog.waitFor({ timeout: 5000 });
  await dialog.getByRole('button', { name: new RegExp(`^Upgrade (to|now anyway)`) }).click();
  const t0 = Date.now();
  let now;
  for (;;) {
    now = (await api('ListServers').catch(() => [])).find((s) => s.id === server.id);
    if (now?.state === 'Ok' && now.info.version === to) break;
    if (Date.now() - t0 > 240_000) break;
    await page.waitForTimeout(2000);
  }
  check(
    'an agent upgraded through the dialog connects again at the new version',
    now?.info.version === to,
    `${now?.info.version} (wanted ${to})`,
  );
  await page.waitForTimeout(4000);
  await shot(page, 'server-after-upgrade-1280-dark');
  const runs = await api('ListActivity', { operations: ['UpgradeAgent'], limit: 1 });
  const run = runs[0] ? await api('GetRun', { id: runs[0].id }) : undefined;
  if (run) {
    await page.goto(`${base}/activity/${run.id}`);
    await page.waitForTimeout(2500);
    await shot(page, 'upgrade-run-1280-dark');
    check(
      'the run succeeded and says the new agent connected with the key',
      run.success && run.logs.some((l) => /connected with .*'s key/.test(l.stdout)),
    );
  }
  await ctx.close();
}

await signin.close();
await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`${results.length - failed.length} of ${results.length} passed`);
process.exit(failed.length ? 1 : 0);
