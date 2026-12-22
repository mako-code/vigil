#!/usr/bin/env node
// A server's Images and Networks tabs against a running Core (e2e/README.md), signed in as admin /
// vigil-admin-pw, on the server named `local`:
//   Images     the table and its facts, the filter kept in the address (?state=), the search, Delete waiting with its
//              reason on an image in use, Remove unused asked first (and kept: never confirmed on a shared Docker),
//              Pull image (the missing name said under the field, a pull from a registry of the script's own, its
//              output, the image in the list), its details (Summary, Layers, Everything), Scan, the scan opening its
//              Vulnerabilities, Delete; Add a tag (a second name for busybox:1.37, taken off again at the end)
//   Networks   the list (Docker's own without Delete), a network's details (Summary, Containers), New network (a
//              missing name and a wrong subnet said under their fields, then made with Internal and deleted again), the
//              Map (lit links, a container opens its page, a network its details), Ports (the registry's port), the
//              view kept in the address and cleared by another tab
// in English on the light theme, then in German on the dark one with the language switched live and back, with no
// console error and no failed request. The language is the browser's alone (Core's /auth/me is answered with it), so
// the admin's own choice in a shared Core never changes. With --shots, every tab and dialog is also taken in English
// and German, light and dark, 390, 1440 and 1920 wide, as docker-<what>-<lang>-<theme>-<width>.png.
//
// What it makes on the Docker it names (VIGIL_TEST_DOCKER_HOST or DOCKER_HOST, default the dev dind): a registry container and an image pulled
// from it, and a network, all named srv-dk-<run>-…, and removes them at the end, whatever happened.
//   node e2e/servers-docker.mjs <core> [<out dir>] [--shots]
import { fileURLToPath } from 'node:url';
import { docker } from './preview-docker.mjs';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const core = args[0] ?? 'http://127.0.0.1:5491';
const out = args[1] ?? fileURLToPath(new URL('.artifacts/servers-docker', import.meta.url));
const shots = process.argv.includes('--shots');
const RUN = `srv-dk-${Date.now().toString(36)}`;
mkdirSync(out, { recursive: true });

const failures = [];
const check = (ok, what) => {
  console.log(ok ? '  ok  ' : '  FAIL', what);
  if (!ok) failures.push(what);
};
const quietly = (f) => {
  try {
    f();
  } catch {
    /* already gone */
  }
};

// ------------------------------------------------------------------ what the run makes on the Docker
const registry = `${RUN}-registry`;
docker('run', '-d', '--name', registry, '-p', '127.0.0.1::5000', 'registry:2');
const port = docker('port', registry, '5000/tcp').split('\n')[0].split(':').pop();
const ref = `127.0.0.1:${port}/${RUN}:1`;
const net = `${RUN}-net`;
/** the second name Add a tag gives busybox:1.37 (untagged at the end: the image itself stays) */
const tagged = `${RUN}-tag:1`;
const cleanUp = () => {
  quietly(() => docker('rmi', '-f', ref));
  quietly(() => docker('rmi', tagged));
  quietly(() => docker('rm', '-f', registry));
  quietly(() => docker('network', 'rm', net));
};
process.on('exit', cleanUp);
for (let i = 0; i < 20; i++) {
  try {
    docker('tag', 'busybox:1.37', ref);
    docker('push', ref);
    break;
  } catch (e) {
    if (i === 19) throw e;
    await new Promise((r) => setTimeout(r, 500));
  }
}
docker('rmi', ref);

const browser = await chromium.launch();
const login = async (request) => {
  const res = await request.post(`${core}/auth/login`, { data: { username: 'admin', password: 'vigil-admin-pw' } });
  check(res.ok(), 'signed in');
};
let serverId;

async function open({ lang = 'en', theme = 'light', width = 1440, height = 900 } = {}) {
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
    if (body?.user) body.user.language = said.lang;
    await route.fulfill({ response: res, json: body });
  });
  await ctx.route('**/api/v1/SetUserLanguage', async (route) => {
    said.lang = JSON.parse(route.request().postData() ?? '{}').language ?? said.lang;
    await route.fulfill({ json: {} });
  });
  const page = await ctx.newPage();
  const errors = [];
  const elsewhere = [];
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    // the window's own (src/shell, and lib/router's page loader) is not these tabs': said at the end, not counted
    (/\/src\/shell\/|\/src\/lib\/router\.tsx[^\n]*\n?[^\n]*Loaded|at Loaded \(/.test(m.text()) ? elsewhere : errors).push(
      m.text().split('\n')[0],
    );
  });
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('requestfailed', (r) => !/\/ws$/.test(r.url()) && errors.push(`failed ${r.url()} ${r.failure()?.errorText}`));
  page.on('response', (r) => r.status() >= 400 && errors.push(`${r.status()} ${r.url()}`));
  await login(ctx.request);
  if (!serverId) {
    const servers = await (await ctx.request.post(`${core}/api/v1/ListServers`, { data: {} })).json();
    serverId = servers.find((s) => s.name === 'local')?.id;
    check(!!serverId, 'the server named local is there');
  }
  return { ctx, page, errors, elsewhere };
}
const settle = (page, ms = 700) => page.waitForTimeout(ms);
const at = (page, q) => page.goto(`${core}/servers/${serverId}${q}`);
const query = (page) => new URL(page.url()).searchParams;
const tableOf = (page) => page.locator('[data-tab-body] table').first();
const imagesTable = tableOf;
const rowOf = (page, text) => page.getByRole('row').filter({ hasText: text });

// ------------------------------------------------------------------ English, light: every flow
{
  const { ctx, page, errors, elsewhere } = await open();
  await at(page, '?tab=images');
  await imagesTable(page).waitFor({ timeout: 20000 });
  await settle(page);
  const rows = await imagesTable(page).locator('tbody tr').count();
  check(rows > 0, `Images: ${rows} images in the table`);
  check(
    /\d+ images? · /.test(
      await page
        .getByText(/\d+ images? · /)
        .first()
        .innerText(),
    ),
    'Images: the card says how many and how much space',
  );

  await page.getByRole('radio', { name: /^Unused/ }).click();
  await settle(page);
  check(query(page).get('state') === 'unused', 'Images: Unused is kept in the address (?state=unused)');
  const used = await imagesTable(page)
    .locator('tbody tr')
    .filter({ hasText: /Used by \d/ })
    .count();
  check(used === 0, 'Images: Unused shows no image in use');
  await page.getByRole('radio', { name: /^All/ }).click();
  await settle(page);
  check(!query(page).has('state'), 'Images: All takes the filter out of the address');

  await page
    .getByRole('searchbox', { name: 'Find an image' })
    .or(page.getByRole('textbox', { name: 'Find an image' }))
    .first()
    .fill('busybox');
  await settle(page, 400);
  const found = await imagesTable(page).locator('tbody tr').allInnerTexts();
  check(found.length > 0 && found.every((t) => /busybox/.test(t)), `Images: the search finds ${found.length} busybox images`);
  check(
    await page
      .getByRole('status')
      .filter({ hasText: /\d+ images?/ })
      .isVisible(),
    'Images: the search says how many it found',
  );
  await page
    .getByRole('searchbox', { name: 'Find an image' })
    .or(page.getByRole('textbox', { name: 'Find an image' }))
    .first()
    .fill('');
  await settle(page, 400);

  // an image a container uses: Delete stays, unavailable, with its reason
  const inUse = imagesTable(page)
    .locator('tbody tr')
    .filter({ hasText: /Used by \d/ })
    .first();
  await inUse.hover();
  const del = inUse.getByRole('button', { name: /^Delete / });
  check((await del.getAttribute('aria-disabled')) === 'true', 'Images: Delete waits on an image in use (aria-disabled)');

  // Remove unused asks first; the run keeps every image (a shared Docker's images are other people's too)
  const removeUnused = page.getByRole('button', { name: 'Remove unused' });
  if (await removeUnused.isVisible()) {
    await removeUnused.click();
    const ask = page.getByRole('alertdialog');
    await ask.waitFor();
    check(/unused images? on local/.test(await ask.innerText()), 'Images: Remove unused asks first, with how many');
    if (shots) await page.screenshot({ path: join(out, 'flow-remove-unused-ask.png') });
    await ask.getByRole('button', { name: 'Cancel' }).click();
    await ask.waitFor({ state: 'detached' });
  }

  // Pull: nothing typed is said under the field; then a pull from the run's own registry
  await page.getByRole('button', { name: 'Pull image' }).click();
  const pull = page.getByRole('dialog', { name: 'Pull an image' });
  await pull.waitFor();
  await pull.getByRole('button', { name: 'Pull', exact: true }).click();
  check(await pull.getByText('Name the image to pull').first().isVisible(), 'Pull: a missing image is said under the field');
  await pull.getByRole('textbox').fill(ref);
  await page.keyboard.press('Enter');
  await pull.getByRole('button', { name: 'Pull another' }).waitFor({ timeout: 90000 });
  check(/Pulling from|Downloaded|Image is up to date/.test(await pull.innerText()), 'Pull: the pull’s own output shows in the dialog');
  await pull.locator('form').getByRole('button', { name: 'Close' }).click();
  await pull.waitFor({ state: 'detached' });
  const pulled = rowOf(page, ref);
  await pulled.waitFor({ timeout: 20000 });
  check(await pulled.isVisible(), `Pull: ${ref} is in the list`);

  // its details: what Docker says about it, its layers, the whole answer
  await pulled.getByRole('button', { name: `Inspect ${ref}` }).click();
  const details = page.getByRole('dialog', { name: ref, exact: true });
  await details.getByRole('tab', { name: 'Summary' }).waitFor({ timeout: 20000 });
  check(
    /Platform[\s\S]*Command[\s\S]*Digests/.test(await details.innerText()),
    'Details: the Summary says the platform, command and digest',
  );
  await details.getByRole('tab', { name: 'Layers' }).click();
  check((await details.locator('tbody tr').count()) > 0, 'Details: Layers lists the commands that made it');
  await details.getByRole('tab', { name: 'Everything' }).click();
  check(/"RepoTags"/.test(await details.innerText()), 'Details: Everything is the inspect’s JSON');
  if (shots) await page.screenshot({ path: join(out, 'flow-image-everything.png') });
  await page.keyboard.press('Escape');
  await details.waitFor({ state: 'detached' });

  // Scan, its Vulnerabilities from the row, then Delete, on the pulled image
  await pulled.hover();
  await pulled.getByRole('button', { name: `Scan ${ref}` }).click();
  await page.waitForFunction(
    (r) =>
      [...document.querySelectorAll('tbody tr')].some(
        (tr) => tr.textContent.includes(r) && /No known vulnerabilities|finding/.test(tr.textContent),
      ),
    ref,
    { timeout: 180000 },
  );
  check(true, 'Scan: the row shows the scan when it ends');
  await pulled.getByRole('button', { name: `Vulnerabilities in ${ref}` }).click();
  const vulns = page.getByRole('dialog', { name: ref, exact: true });
  await vulns.getByRole('tab', { name: /Vulnerabilities/ }).waitFor({ timeout: 20000 });
  check(
    (await vulns.getByRole('tab', { name: /Vulnerabilities/ }).getAttribute('aria-selected')) === 'true',
    'Scan: the row’s scan opens the details on Vulnerabilities',
  );
  await vulns
    .getByText(/No known vulnerabilities|Critical/)
    .first()
    .waitFor({ timeout: 20000 });
  check(true, 'Scan: the Vulnerabilities view shows the scan');
  await page.keyboard.press('Escape');
  await vulns.waitFor({ state: 'detached' });
  await pulled.hover();
  await pulled.getByRole('button', { name: `Delete ${ref}` }).click();
  await pulled.waitFor({ state: 'detached', timeout: 30000 });
  check(true, 'Delete: the pulled image leaves the list');

  // Add a tag: a second name for busybox:1.37 (Manage; the same image, nothing copied)
  const busybox = imagesTable(page).locator('tbody tr').filter({ hasText: 'busybox:1.37' }).first();
  await busybox.hover();
  // Docker groups aliases by image ID. Its first tag can be another fixture's alias.
  const addTag = busybox.getByRole('button', { name: /^Add a tag to / });
  const primary = (await addTag.getAttribute('aria-label')).slice('Add a tag to '.length);
  check((await busybox.innerText()).includes(primary), 'Add a tag: the action names a tag in this row');
  await addTag.click();
  const tag = page.getByRole('dialog', { name: 'Add a tag', exact: true });
  await tag.waitFor();
  check((await tag.getByRole('textbox').inputValue()) === primary, 'Add a tag: starts from the image’s tag');
  await tag.getByRole('textbox').fill(tagged);
  await tag.getByRole('button', { name: 'Add tag' }).click();
  await tag.waitFor({ state: 'detached', timeout: 30000 });
  await rowOf(page, tagged).waitFor({ timeout: 20000 });
  check(/busybox:1\.37/.test(await rowOf(page, tagged).innerText()), `Add a tag: busybox:1.37 is also ${tagged}`);

  // ---------------------------------------------------------------- Networks
  await page.getByRole('tab', { name: 'Networks' }).click();
  const nets = tableOf(page);
  await nets.waitFor({ timeout: 20000 });
  await settle(page);
  check(query(page).get('tab') === 'networks' && !query(page).has('view'), 'Networks: the list is the first view');
  const bridge = rowOf(page, /^bridge/).first();
  await bridge.hover();
  check((await bridge.getByRole('button', { name: /^Delete / }).count()) === 0, 'Networks: Docker’s own bridge has no Delete');
  await bridge.getByRole('button', { name: 'Inspect bridge' }).click();
  const netDetails = page.getByRole('dialog', { name: 'bridge', exact: true });
  await netDetails.getByRole('tab', { name: 'Summary' }).waitFor({ timeout: 20000 });
  check(
    /Gateway[\s\S]*Internal[\s\S]*Attachable/.test(await netDetails.innerText()),
    'Network details: the Summary says the gateway and flags',
  );
  await netDetails.getByRole('tab', { name: 'Containers' }).click();
  check(
    await netDetails.getByRole('link', { name: registry }).isVisible(),
    `Network details: ${registry} is on bridge, a link to its page`,
  );
  await page.keyboard.press('Escape');
  await netDetails.waitFor({ state: 'detached' });

  await page.getByRole('button', { name: 'New network' }).click();
  const made = page.getByRole('dialog', { name: 'New network' });
  await made.waitFor();
  await made.getByRole('button', { name: 'Create network' }).click();
  check(await made.getByText('A network needs a name').first().isVisible(), 'New network: a missing name is said under its field');
  await made.getByRole('textbox').nth(0).fill(net);
  await made.getByRole('textbox').nth(1).fill('10.231.7');
  await made.getByRole('button', { name: 'Create network' }).click();
  check(
    await made.getByText('Write a subnet like 10.20.0.0/24').first().isVisible(),
    'New network: a wrong subnet is said under its field',
  );
  await made.getByRole('textbox').nth(1).fill('10.231.7.0/24');
  await made.getByRole('switch', { name: 'Internal' }).click();
  if (shots) await page.screenshot({ path: join(out, 'flow-new-network-filled.png') });
  await made.getByRole('button', { name: 'Create network' }).click();
  await made.waitFor({ state: 'detached', timeout: 20000 });
  const mine = rowOf(page, net);
  await mine.waitFor({ timeout: 20000 });
  check(/internal/.test(await mine.innerText()), `New network: ${net} is in the list, internal`);
  await mine.hover();
  await mine.getByRole('button', { name: `Delete ${net}` }).click();
  await mine.waitFor({ state: 'detached', timeout: 30000 });
  check(true, `Networks: ${net} deleted from its row`);

  await page.getByRole('radio', { name: 'Map' }).click();
  await settle(page, 1200);
  check(query(page).get('view') === 'map', 'Map: kept in the address (?view=map)');
  const map = page.getByRole('group', { name: /^Network map of local/ });
  await map.waitFor({ timeout: 20000 });
  const ctr = map.getByRole('link').filter({ hasText: registry });
  await ctr.hover();
  await settle(page, 500);
  check(await map.getByText(/^→ 5000$/).isVisible(), 'Map: pointing at a container lights its port link (→ 5000)');
  check((await map.getByText(/^\d+\.\d+\.\d+\.\d+$/).count()) > 0, 'Map: and its address on its network');
  await ctr.click();
  await page.waitForURL(/\/containers\//, { timeout: 15000 });
  check(true, 'Map: a container opens its page');
  await page.goBack();
  await map.waitFor({ timeout: 20000 });
  await map
    .getByRole('button')
    .filter({ hasText: /^bridge/ })
    .first()
    .click();
  await page.getByRole('dialog', { name: 'bridge', exact: true }).getByRole('tab', { name: 'Summary' }).waitFor({ timeout: 20000 });
  check(true, 'Map: a network opens its details');
  // the dialog takes the focus as it settles: an Escape before that reaches the page, so it is pressed until it closes
  for (let i = 0; i < 5 && (await page.getByRole('dialog').count()); i++) {
    await settle(page, 400);
    await page.keyboard.press('Escape');
  }
  await page.getByRole('dialog').waitFor({ state: 'detached' });

  await page.getByRole('radio', { name: 'Ports' }).click();
  await settle(page);
  check(query(page).get('view') === 'ports', 'Ports: kept in the address (?view=ports)');
  const ports = tableOf(page);
  await ports.waitFor({ timeout: 20000 });
  check(await rowOf(page, `${registry}:5000`).isVisible(), `Ports: ${registry}:5000 on ${port}`);
  await page.getByRole('tab', { name: 'Images' }).click();
  await settle(page);
  check(!query(page).has('view'), 'Another tab takes the view out of the address');

  check(errors.length === 0, `en: no console errors or failed requests (${errors.slice(0, 4).join(' | ')})`);
  if (elsewhere.length) console.log(`  note the window's own console errors: ${[...new Set(elsewhere)].join(' | ')}`);
  await ctx.close();
}

// ------------------------------------------------------------------ German, dark: the words, and the language live
{
  const { ctx, page, errors, elsewhere } = await open({ lang: 'de', theme: 'dark' });
  await at(page, '?tab=images');
  await tableOf(page).waitFor({ timeout: 20000 });
  await settle(page);
  check(await page.getByRole('button', { name: 'Image pullen' }).isVisible(), 'de: Images says „Image pullen“');
  check(await page.getByRole('radio', { name: /^Ungenutzt/ }).isVisible(), 'de: its filter says „Ungenutzt“');
  await at(page, '?tab=networks&view=map');
  await page.getByRole('group', { name: /^Netzwerkkarte von local/ }).waitFor({ timeout: 20000 });
  check(await page.getByRole('radio', { name: 'Karte' }).isChecked(), 'de: the map is „Karte“');
  check(await page.getByRole('button', { name: 'Neues Netzwerk' }).isVisible(), 'de: „Neues Netzwerk“');
  // the language switched live from the account popover, there and back
  for (const [name, word] of [
    ['English', 'New network'],
    ['Deutsch', 'Neues Netzwerk'],
  ]) {
    await page.locator('aside, [data-slot=page-shell]').locator('[data-slot=popover-trigger]').filter({ hasText: 'admin' }).first().click();
    await settle(page);
    await page.getByRole('radio', { name }).click();
    await page.waitForTimeout(1200);
    await page.keyboard.press('Escape');
    await settle(page);
    check(await page.getByRole('button', { name: word }).isVisible(), `the language switched live to ${name}: „${word}“`);
  }
  check(errors.length === 0, `de: no console errors or failed requests (${errors.slice(0, 4).join(' | ')})`);
  if (elsewhere.length) console.log(`  note the window's own console errors: ${[...new Set(elsewhere)].join(' | ')}`);
  await ctx.close();
}

// ------------------------------------------------------------------ every tab and dialog, every way it is seen
if (shots) {
  const views = [
    ['images', '?tab=images', null],
    [
      'pull',
      '?tab=images',
      async (page) => {
        await page.getByRole('button', { name: /Pull image|Image pullen/ }).click();
        await page.getByRole('dialog').waitFor();
      },
    ],
    [
      'remove-unused',
      '?tab=images',
      async (page) => {
        await page.getByRole('button', { name: /Remove unused|Ungenutzte entfernen/ }).click();
        await page.getByRole('alertdialog').waitFor();
      },
    ],
    ['networks', '?tab=networks', null],
    [
      'new-network',
      '?tab=networks',
      async (page) => {
        await page.getByRole('button', { name: /New network|Neues Netzwerk/ }).click();
        await page.getByRole('dialog').waitFor();
      },
    ],
    ['map', '?tab=networks&view=map', null],
    ['ports', '?tab=networks&view=ports', null],
    // the details dialogs, opened from the first row's name, on each of their views
    ...[0, 1, 2, 3].map((n) => [
      `image-details-${['summary', 'layers', 'vulnerabilities', 'everything'][n]}`,
      '?tab=images',
      async (page) => {
        await page.locator('[data-tab-body] tbody tr').filter({ hasText: 'nginx:alpine' }).first().locator('button').first().click();
        const d = page.getByRole('dialog');
        await d.getByRole('tab').first().waitFor({ timeout: 20000 });
        if (n) await d.getByRole('tab').nth(n).click();
      },
    ]),
    [
      'add-tag',
      '?tab=images',
      async (page) => {
        const row = page.locator('[data-tab-body] tbody tr').filter({ hasText: 'busybox:1.37' }).first();
        await row.hover();
        await row.getByRole('button', { name: /tag/i }).click();
        await page.getByRole('dialog').waitFor();
      },
    ],
    ...[0, 1].map((n) => [
      `network-details-${['summary', 'containers'][n]}`,
      '?tab=networks',
      async (page) => {
        await page
          .locator('[data-tab-body] tbody tr')
          .filter({ hasText: /^\s*bridge/ })
          .first()
          .locator('button')
          .first()
          .click();
        const d = page.getByRole('dialog');
        await d.getByRole('tab').first().waitFor({ timeout: 20000 });
        if (n) await d.getByRole('tab').nth(n).click();
      },
    ]),
  ];
  for (const lang of ['en', 'de'])
    for (const theme of ['light', 'dark'])
      for (const width of [390, 1440, 1920]) {
        const { ctx, page, errors, elsewhere } = await open({
          lang,
          theme,
          width,
          height: width === 390 ? 844 : width === 1920 ? 1080 : 900,
        });
        for (const [what, q, act] of views) {
          await at(page, q);
          await page.locator('[data-tab-body] table, [data-tab-body] [role=group]').first().waitFor({ timeout: 20000 });
          await settle(page, 900);
          if (act) {
            await act(page);
            await settle(page, 600);
          }
          await page.screenshot({ path: join(out, `docker-${what}-${lang}-${theme}-${width}.png`) });
          await page.keyboard.press('Escape');
        }
        check(errors.length === 0, `shots ${lang} ${theme} ${width}: no console errors (${errors.slice(0, 3).join(' | ')})`);
        if (elsewhere.length)
          console.log(`  note ${lang} ${theme} ${width}: the window's own console errors: ${[...new Set(elsewhere)].length}`);
        await ctx.close();
      }
}

await browser.close();
cleanUp();
console.log(failures.length ? `\n${failures.length} failed` : '\nall passed');
process.exit(failures.length ? 1 : 0);
