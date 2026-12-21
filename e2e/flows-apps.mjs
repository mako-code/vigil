#!/usr/bin/env node
// Deploy an app against a running Core (e2e/README.md), signed in as admin / vigil-admin-pw: every source
// of /apps/new and the image form (?from=image) drawn in English and German, light and dark, at 390, 1440 and 1920;
// any git host's repository read (its compose files, another branch); an app written here created and deployed and
// opened on its page; one from a template; one from a git repository on loopback (packages/core/test/git-http.ts) and
// one from an image, each in English and in German, each deploy followed to done before the app's page opens; the
// summary's rows open their steps; a name taken after its step was done reopens that step when the last button is
// pressed; a refusal from Core is said in Core's words; the language switched live; leaving asks first only once
// something was entered; no console error and no failed request. Everything it makes is named flows-apps-<run>-* and
// taken down and deleted as soon as its page has opened (DestroyApp, then DeleteApp).
//   node e2e/flows-apps.mjs <core> [<out dir>] [--docs] [--no-shots] [--webkit]
//   (--docs: retake docs/site/public/shots/app-new-*.jpg; --no-shots: leave out the 44 frames of every language, theme
//   and width)
import { fileURLToPath } from 'node:url';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, webkit } from 'playwright-core';
import { gitHost } from '../packages/core/test/git-http.ts';
import enApps from '../packages/web/src/i18n/en/apps.ts';
import deApps from '../packages/web/src/i18n/de/apps.ts';
import enParts from '../packages/web/src/i18n/en/parts.ts';
import deParts from '../packages/web/src/i18n/de/parts.ts';

/** a message in a language, as the page says it ({x} filled in; the keys used here have no plural or select) */
const WORDS = { en: { ...enApps, ...enParts }, de: { ...deApps, ...deParts } };
const w = (lang, key, values = {}) => WORDS[lang][key].replace(/\{(\w+)\}/g, (m, k) => (k in values ? String(values[k]) : m));
/** the same as a pattern, any text in place of each {x} */
const wRe = (lang, key, values = {}) =>
  new RegExp(
    w(lang, key, values)
      .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      .replace(/\\\{\w+\\\}/g, '.+'),
  );
const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const docs = process.argv.includes('--docs');
const shots = !process.argv.includes('--no-shots');
const core = args[0] ?? 'http://127.0.0.1:8582';
const out = args[1] ?? '/tmp/vigil-shots/flows';
mkdirSync(out, { recursive: true });
const run = Date.now().toString(36).slice(-5);
const NAME = {
  ui: `flows-apps-${run}-ui`,
  tpl: `flows-apps-${run}-tpl`,
  git: (lang) => `flows-apps-${run}-git-${lang}`,
  img: (lang) => `flows-apps-${run}-img-${lang}`,
};
const failures = [];
const check = (ok, what) => {
  console.log(ok ? '  ok  ' : '  FAIL', what);
  if (!ok) failures.push(what);
};

const browser = await (process.argv.includes('--webkit') ? webkit : chromium).launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
await ctx.addInitScript(() => {
  try {
    if (!localStorage.getItem('vigil:theme')) localStorage.setItem('vigil:theme', 'light');
  } catch {}
});
check((await ctx.request.post(`${core}/auth/login`, { data: { username: 'admin', password: 'vigil-admin-pw' } })).ok(), 'signed in');
const call = async (n, params = {}) => {
  const r = await ctx.request.post(`${core}/api/v1/${n}`, { data: params });
  return r.ok() ? r.json() : { error: r.status(), body: await r.text() };
};
await call('SetUserLanguage', { language: 'en' });
const made = new Set();

const page = await ctx.newPage();
const errors = [];
const pending = new Set();
page.on('request', (r) => pending.add(r));
let lastResponse = 0;
const finished = (r) => {
  pending.delete(r);
  lastResponse = performance.now();
};
page.on('requestfinished', finished);
page.on('requestfailed', finished);
// the browser says the refusal provoked on purpose below as a console error once: that one is expected
let refusals = 0;
page.on('console', (m) => {
  if (m.type() !== 'error') return;
  if (refusals > 0 && /status of 409/.test(m.text())) return void refusals--;
  errors.push(m.text());
});
page.on('pageerror', (e) => errors.push(String(e)));
page.on('requestfailed', (r) => !/\/ws$/.test(r.url()) && errors.push(`failed ${r.url()} ${r.failure()?.errorText}`));
page.on('response', (r) => (r.status() === 404 || r.status() >= 500) && errors.push(`${r.status()} ${r.url()}`));
// a refusal this script provokes on purpose is not an error of the page
const expected = new Set();
page.on('response', (r) => r.status() === 409 && !expected.has(r.url()) && errors.push(`409 ${r.url()}`));
// A full navigation ends any reads still in flight. Let this document finish loading its scripts,
// styles and data before replacing it. WebKit reports those cancellations as failed loads.
const visit = async (url) => {
  const start = performance.now();
  while (pending.size || performance.now() - Math.max(start, lastResponse) < 300) {
    if (performance.now() - start > 10000)
      throw new Error('Pending requests before navigation: ' + [...pending].map((r) => new URL(r.url()).pathname).join(', '));
    await page.waitForTimeout(50);
  }
  await page.goto(url);
};
// on Core's origin first: the theme is kept in its storage
await visit(`${core}/apps`);
// a frame once the motion has settled: a step unfolds, and the top bar rolls its crumbs back in
const shot = async (n) => {
  await page.waitForTimeout(1300);
  await page.screenshot({ path: join(out, `apps-new-${n}.png`) });
};
const settle = (ms = 700) => page.waitForTimeout(ms);
const slot = () => page.locator('[data-page-slot]').first();
const openStep = () => slot().locator('[data-slot=step-form-step][aria-current=step]');
const openTitle = async () =>
  (
    (await openStep()
      .locator('[data-slot=step-form-head]')
      .innerText()
      .catch(() => '')) || ''
  ).replace(/\s+/g, ' ');
const cont = () => openStep().locator('[data-slot=step-form-continue]').click();
const choose = (name) =>
  slot()
    .getByRole('radio', { name: new RegExp(name) })
    .first()
    .click();
const waitOpen = async (re, timeout = 10000) => {
  // A step's fields can already mention the next title.
  await openStep().locator('[data-slot=step-form-head]').filter({ hasText: re }).waitFor({ timeout });
};
/** the name field of the open step */
const nameField = (lang = 'en') => openStep().getByLabel(w(lang, 'parts.name'), { exact: true }).first();
/** a row of "The new app" that opens its step */
const row = (key) => slot().locator(`[data-slot=flow-summary] li[data-key="${key}"] button`).first();
/** a taken host port: take the free one offered */
const takeFreePorts = async (lang = 'en') => {
  for (const b of await openStep()
    .getByRole('button', { name: wRe(lang, 'apps.useSuggest') })
    .all())
    await b.click();
};
/** taken down and deleted: the compose project and its network leave the shared dind */
const cleanup = async (id) => {
  // Stop following this app's live services before deleting its data from under the page.
  if (!page.isClosed() && new URL(page.url()).pathname === '/apps/' + id) {
    await sidebarApps().click();
    await page.waitForURL(/\/apps$/);
    await page.locator(`td[data-col=name] a[href="/apps/${id}"]`).first().waitFor();
  }
  const r = await call('DestroyApp', { app: id });
  for (let i = 0; r?.id && i < 120; i++) {
    const u = await call('GetRun', { id: r.id });
    if (u && u.status && u.status !== 'InProgress' && u.status !== 'Queued') break;
    await new Promise((res) => setTimeout(res, 1000));
  }
  const d = await call('DeleteApp', { app: id });
  check(!d.error, `cleaned up ${id}`);
  if (!d.error) made.delete(id);
};
/** Wait for the actual deploy, then check that the new app opens. */
const finishTo = async (name, what) => {
  const [created] = await Promise.all([page.waitForResponse(`${core}/api/v1/CreateApp`), cont()]);
  if (!created.ok()) throw new Error(`${what} could not be created (HTTP ${created.status()})`);
  const { id } = await created.json();
  if (!/^[a-f0-9]{24}$/.test(id)) throw new Error(`${what} did not return an app ID`);
  made.add(id);
  const ended = await page
    .waitForSelector('[data-page-slot] [data-flow-state="done"], [data-page-slot] [data-flow-state="failed"]', { timeout: 180000 })
    .then((el) => el.getAttribute('data-flow-state'))
    .catch(() => 'never');
  check(ended === 'done', `${what}: the deploy reaches done on the page (${ended})`);
  if (ended !== 'done') {
    await shot('deploy-failure');
    throw new Error(`${what} did not finish. See apps-new-deploy-failure.png`);
  }
  await page.waitForURL(`${core}/apps/${id}`, { timeout: 30000 });
  await page.waitForSelector(`[data-page-slot] [data-morph-key="${id}"]`, { timeout: 30000 });
  await settle(1500);
  const header = await slot().locator('header').first().innerText();
  check(header.includes(name), `${what}: the new app's page opens with its name`);
  return id;
};

// ------------------------------------------------------------------ every source and the image form, drawn
const SOURCES = [
  ['github', 'GitHub'],
  ['git-address', 'Any git host'],
  ['folder', 'A folder on the server'],
  ['template', 'A template'],
  ['written', 'Write a compose file'],
];
for (const lang of shots ? ['en', 'de'] : []) {
  await call('SetUserLanguage', { language: lang });
  for (const theme of ['light', 'dark']) {
    for (const width of [390, 1440, 1920]) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate((t) => localStorage.setItem('vigil:theme', t), theme);
      await visit(`${core}/apps/new`);
      await openStep().waitFor({ timeout: 15000 });
      await settle(1200);
      await shot(`compose-${lang}-${theme}-${width}`);
      await visit(`${core}/apps/new?from=image`);
      await openStep().waitFor({ timeout: 15000 });
      await settle(1200);
      await shot(`image-${lang}-${theme}-${width}`);
    }
    // each source's own step
    await page.setViewportSize({ width: 1440, height: 900 });
    for (const [file, from] of [
      ['github', 'git'],
      ['git-address', 'url'],
      ['folder', 'host'],
      ['template', 'template'],
      ['written', 'ui'],
    ]) {
      await visit(`${core}/apps/new?from=${from}`);
      await openStep().waitFor({ timeout: 15000 });
      await settle(1200);
      await shot(`source-${file}-${lang}-${theme}`);
    }
  }
}
await call('SetUserLanguage', { language: 'en' });
await page.evaluate(() => localStorage.setItem('vigil:theme', 'light'));
await page.setViewportSize({ width: 1440, height: 900 });

// ------------------------------------------------------------------ the docs' shots, before anything is made
if (docs)
  for (const theme of ['light', 'dark']) {
    await page.evaluate((t) => localStorage.setItem('vigil:theme', t), theme);
    await visit(`${core}/apps/new`);
    await openStep().waitFor({ timeout: 15000 });
    await settle(1500);
    await page.screenshot({
      path: fileURLToPath(new URL(`../docs/site/public/shots/app-new-${theme}.jpg`, import.meta.url)),
      type: 'jpeg',
      quality: 82,
    });
  }
await page.evaluate(() => localStorage.setItem('vigil:theme', 'light'));

// ------------------------------------------------------------------ the source cards
await visit(`${core}/apps/new`);
await openStep().waitFor({ timeout: 15000 });
await settle();
for (const [, title] of SOURCES)
  check(
    (await slot()
      .getByRole('radio', { name: new RegExp(title) })
      .count()) > 0,
    `the source "${title}" is offered`,
  );
check(
  (await slot()
    .getByRole('radio', { name: /From an image/ })
    .count()) > 0,
  'From an image is offered',
);
check(
  (await slot()
    .getByRole('radio', { name: /Import from another tool/ })
    .count()) > 0,
  'Import from another tool is offered to an admin',
);
await choose('From an image');
check(!page.url().includes('from=image'), 'choosing Image waits for Continue');
await cont();
await page.waitForURL(/from=image/, { timeout: 10000 });
check(true, 'From an image opens the image form');
await visit(`${core}/apps/new?from=template`);
await openStep().waitFor({ timeout: 15000 });
await settle();
check(/Template/.test(await openTitle()), `a source handed over in the address opens its next step (${await openTitle()})`);
check((await slot().locator('a[href="/settings/templates"]').count()) > 0, 'the templates link to Settings › Template sources');

// ------------------------------------------------------------------ leaving asks first, only once something was entered
const sidebarApps = () => page.locator('nav[aria-label] a[href="/apps"]').first();
await visit(`${core}/apps/new`);
await openStep().waitFor({ timeout: 15000 });
await sidebarApps().click();
await page.waitForURL(/\/apps$/, { timeout: 10000 });
check((await page.locator('[role=alertdialog]').count()) === 0, 'nothing entered: leaving asks nothing');
await visit(`${core}/apps/new`);
await openStep().waitFor({ timeout: 15000 });
await choose('Write a compose file');
await cont();
await waitOpen(/Compose file/);
await sidebarApps().click();
await page.locator('[role=alertdialog]').waitFor({ timeout: 5000 });
check(/\/apps\/new/.test(page.url()), 'something entered: leaving asks first');
await shot('leave-asks-en-light');
await page.waitForTimeout(400);
await page.locator('[role=alertdialog] [data-slot=alert-dialog-cancel]').click();
await settle();
check(/Compose file/.test(await openTitle()), 'Keep editing stays, the step still open');

// ------------------------------------------------------------------ a repository on any git host, read
const host = await gitHost();
try {
  const compose = (port) => `services:\n  web:\n    image: traefik/whoami:v1.11\n    ports:\n      - "\${PORT:-${port}}:80"\n`;
  host.repo('flows/app', {
    main: { 'compose.yaml': compose(8000), 'deploy/compose.yaml': compose(8100) },
    'release/preview': { 'compose.yaml': compose(8200) },
  });
  const folder = 'deploy preview';
  const chosenFile = folder + '/compose.yaml';
  const revision = host.commit('flows/app', 'release/preview', {
    [chosenFile]: compose(8300).replace('web:', 'preview:'),
  });
  await visit(`${core}/apps/new?from=url`);
  await openStep().waitFor({ timeout: 15000 });
  await openStep().getByLabel('Repository address').fill(`http://127.0.0.1:${host.port}/flows/app.git`);
  await openStep().getByRole('button', { name: /^Load/ }).click();
  await openStep().locator('[data-slot=radio-group-item]').nth(1).waitFor({ timeout: 20000 });
  check((await openStep().locator('[data-slot=radio-group-item]').count()) === 2, 'the repository is read: its two compose files');
  await openStep().getByText('deploy/compose.yaml').click();
  await settle();
  check(/deploy\/compose\.yaml/.test(await row('file').innerText()), 'the compose file chosen is in the summary');
  await openStep().getByRole('combobox', { name: 'Branch' }).click();
  await page.getByRole('option', { name: 'release/preview' }).click();
  await page.waitForFunction(
    () => /on release\/preview/.test(document.querySelector('[data-slot=step-form-step][aria-current=step]')?.textContent ?? ''),
    null,
    {
      timeout: 20000,
    },
  );
  check((await row('branch').innerText()).includes('release/preview'), 'another branch is read again');
  await shot('repo-read-en-light');

  // ------------------------------------------------------------------ written here: create and deploy, open its page
  await visit(`${core}/apps/new`);
  await openStep().waitFor({ timeout: 15000 });
  await choose('Write a compose file');
  await cont();
  await waitOpen(/Compose file/);
  await shot('written-what-en-light');
  // the language switched live from the account popover mid-flow: the steps and the summary follow, and what was
  // chosen stays
  const switchTo = async (name) => {
    await page.getByRole('button', { name: /(Your account|Dein Konto)$/ }).click();
    await settle();
    await page.getByRole('radio', { name }).click();
    await page.waitForTimeout(1200);
    await page.keyboard.press('Escape');
    await settle();
  };
  await switchTo('Deutsch');
  const german = (await slot().innerText()).replace(/\s+/g, ' ');
  check(
    (await page.evaluate(() => document.documentElement.lang)) === 'de' &&
      /Compose-Datei/.test(await openTitle()) &&
      /Die neue App/.test(german) &&
      /Weiter/.test(german) &&
      !/\b(Continue|The new app|Still needed|Once created)\b/.test(german),
    'the language switched live: the steps and the summary in German, the step still open',
  );
  await shot('written-what-de-live');
  await switchTo('English');
  check(/Compose file/.test(await openTitle()), 'and back to English');
  await cont();
  await waitOpen(/Server and name|Swarm and name/);
  // the summary's rows open their steps: From opens the source step
  await row('source').click();
  await waitOpen(/Source/);
  check(true, 'the summary’s From row opens the source step');
  const extraScroll = await openStep().evaluate(async (step) => {
    const pane = step.closest('[data-slot=page-shell-scroll]');
    const form = step.closest('[data-slot=step-form]');
    let tallest = pane.scrollHeight;
    const moving = () =>
      form
        .getAnimations({ subtree: true })
        .some((a) => a.playState === 'running' && Number.isFinite(a.effect?.getComputedTiming().endTime));
    const until = performance.now() + 2000;
    do {
      await new Promise(requestAnimationFrame);
      tallest = Math.max(tallest, pane.scrollHeight);
    } while (moving() && performance.now() < until);
    return tallest - pane.scrollHeight;
  });
  check(extraScroll < 5, `folding the other steps keeps the page height stable (${extraScroll}px extra)`);
  await cont();
  await waitOpen(/Compose file/);
  await cont();
  await waitOpen(/Server and name/);
  await nameField().fill(NAME.ui);
  await cont();
  await waitOpen(/Environment/);
  await takeFreePorts();
  await cont();
  await waitOpen(/Review/);
  await shot('written-review-en-light');
  // a name taken once its step was done: the last button opens the step that wants it and says why
  const local = ((await call('ListAllResources')).Server ?? [])[0];
  const squatter = await call('CreateApp', { name: NAME.ui, config: { source: 'vigil', compose: 'services: {}\n', server_id: local?.id } });
  check(!!squatter.id, `an app takes the name meanwhile (${squatter.error ?? 'made'})`);
  if (squatter.id) made.add(squatter.id);
  // the list follows over the socket: the summary says the name is still needed
  await slot().locator('[data-slot=flow-needs]').waitFor({ timeout: 15000 });
  await settle();
  await cont();
  await waitOpen(/Server and name/);
  const why = await openStep().innerText();
  check(/exists|named/.test(why), 'a name taken meanwhile opens its step with the reason');
  await shot('name-taken-en-light');
  // a refusal from Core, in its words: a name that is another app's id passes the page's checks, Core refuses it
  await nameField().fill(squatter.id ?? 'x');
  await cont();
  await waitOpen(/Environment/);
  await cont();
  await waitOpen(/Review/);
  expected.add(`${core}/api/v1/CreateApp`);
  refusals = 1;
  await cont();
  await page.waitForFunction(() => /already exists/.test(document.querySelector('[data-page-slot]')?.textContent ?? ''), null, {
    timeout: 15000,
  });
  check(/already exists/.test(await openStep().innerText()), 'a refusal from Core is said in its words, under the last step');
  await shot('core-refusal-en-light');
  expected.delete(`${core}/api/v1/CreateApp`);
  // the right name, and it goes
  await row('server').click();
  await waitOpen(/Server and name/);
  await nameField().fill(NAME.ui);
  if (squatter.id) {
    const deleted = await call('DeleteApp', { app: squatter.id });
    if (deleted.error) throw new Error('Could not release the reserved app name');
    made.delete(squatter.id);
  }
  await slot().locator('[data-slot=flow-needs]').waitFor({ state: 'detached', timeout: 15000 });
  await cont();
  await waitOpen(/Environment/);
  await cont();
  await waitOpen(/Review/);
  const written = await finishTo(NAME.ui, 'written here');
  await shot('written-made-en-light');
  await cleanup(written);

  // ------------------------------------------------------------------ a template
  await visit(`${core}/apps/new?from=template`);
  await openStep().waitFor({ timeout: 15000 });
  await choose('Whoami');
  await settle();
  await cont();
  await waitOpen(/Server and name/);
  await nameField().fill(NAME.tpl);
  await cont();
  await waitOpen(/Environment/);
  await takeFreePorts();
  await cont();
  await waitOpen(/Review/);
  await cleanup(await finishTo(NAME.tpl, 'a template'));

  // ------------------------------------------------------------------ a git repository and an image, deployed, in each language
  for (const lang of ['en', 'de']) {
    await call('SetUserLanguage', { language: lang });
    // the repository on the loopback host, through to a deploy that finishes
    await visit(`${core}/apps/new?from=url`);
    await openStep().waitFor({ timeout: 15000 });
    await openStep().getByLabel(w(lang, 'apps.repositoryAddress')).fill(`http://127.0.0.1:${host.port}/flows/app.git`);
    await openStep()
      .getByRole('button', { name: new RegExp(`^${w(lang, 'apps.readIt')}`) })
      .click();
    await openStep().locator('[data-slot=radio-group-item]').first().waitFor({ timeout: 20000 });
    await openStep()
      .getByRole('combobox', { name: w(lang, 'apps.branch') })
      .click();
    await page.getByRole('option', { name: 'release/preview', exact: true }).click();
    await openStep().getByText(chosenFile, { exact: true }).click({ timeout: 20000 });
    await cont();
    await waitOpen(new RegExp(w(lang, 'apps.serverAndName')));
    await nameField(lang).fill(NAME.git(lang));
    await cont();
    await waitOpen(new RegExp(w(lang, 'apps.environment')));
    await takeFreePorts(lang);
    await cont();
    await waitOpen(new RegExp(w(lang, 'apps.review')));
    await shot(`git-review-${lang}-light`);
    const id = await finishTo(NAME.git(lang), `a git repository (${lang})`);
    const app = await call('GetApp', { app: id });
    check(
      app.config?.branch === 'release/preview' &&
        app.config?.directory === folder &&
        app.config?.files?.length === 1 &&
        app.config.files[0] === 'compose.yaml',
      `the branch and nested compose path were saved (${lang})`,
    );
    check(app.info?.deployed_commit === revision, `the deployed commit matches the chosen branch head (${lang})`);
    const services = await call('ListAppServices', { app: id });
    check(
      services.length === 1 && services[0].service === 'preview' && services[0].container?.state === 'running',
      `only the selected file's service is running (${lang})`,
    );
    await cleanup(id);
    // an image, through to a deploy that finishes
    await visit(`${core}/apps/new?from=image`);
    await openStep().waitFor({ timeout: 15000 });
    await choose('Whoami');
    await settle();
    await nameField(lang).fill(NAME.img(lang));
    if (lang === 'en') await shot('image-picked-en-light');
    await cont();
    await waitOpen(new RegExp(w(lang, 'apps.imgWhereItRuns')));
    await cont();
    await waitOpen(new RegExp(w(lang, 'apps.container')));
    await takeFreePorts(lang);
    await shot(`image-container-${lang}-light`);
    await cleanup(await finishTo(NAME.img(lang), `an image (${lang})`));
  }
  check(errors.length === 0, `no console errors or failed requests (${[...new Set(errors)].join(' | ')})`);
} finally {
  await page.close();
  try {
    for (const id of [...made]) await cleanup(id);
    await call('SetUserLanguage', { language: 'en' });
  } finally {
    await host.close();
    await browser.close();
  }
}
console.log(failures.length ? `\n${failures.length} failed` : '\nall passed');
process.exit(failures.length ? 1 : 0);
