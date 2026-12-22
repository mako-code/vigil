#!/usr/bin/env node
// A server's volumes against a running Core (e2e/README.md), signed in as admin / vigil-admin-pw, on the
// server named `local`:
//   Volumes tab   the table and its facts, the filter kept in the address (?state=), the search, Delete waiting with
//                 its reason on a volume a container mounts, Remove unused asked first (and kept: never confirmed on a
//                 shared Docker), Delete asked first and done on a volume of the run's own; a row opens its page
//   Volume page   the crumbs (Servers / local / Volumes / <volume>), the header's facts, the Overview (who mounts it,
//                 what it holds), Files (columns, a file shown, edited and saved, a folder made, moved and deleted, a
//                 file uploaded), Backups (Back up now, the download, Restore into a new volume and over this one with
//                 its containers stopped, Delete), Delete volume from More (waiting while mounted, done once not)
//   Backup page   its files as columns, a folder and a file chosen, a file downloaded, restored into a folder, then
//                 into its own place with the replace asked first
//   Settings      the volume backup rules: a rule added, turned off and removed (asked first); S3 set up and removed
// in English on the light theme, then in German on the dark one with the language switched live and back, with no
// console error and no failed request. The language is the browser's alone (Core's /auth/me is answered with it), so
// the admin's own choice in a shared Core never changes. With --shots, every tab and dialog is also taken in English
// and German, light and dark, 390, 1440 and 1920 wide, as volume-<what>-<lang>-<theme>-<width>.png.
//
// What it makes on the Docker it names (VIGIL_TEST_DOCKER_HOST or DOCKER_HOST, default the dev dind): volumes and a container named
// srv-vol-<run>-…, backups of them, a rule for srv-vol-<run>-*; all of it goes at the end, whatever happened.
//   node e2e/servers-volumes.mjs <core> [<out dir>] [--shots]
import { fileURLToPath } from 'node:url';
import { docker } from './preview-docker.mjs';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, request } from 'playwright-core';

const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const core = args[0] ?? 'http://127.0.0.1:5492';
const out = args[1] ?? fileURLToPath(new URL('.artifacts/servers-volumes', import.meta.url));
const shots = process.argv.includes('--shots');
const RUN = `srv-vol-${Date.now().toString(36)}`;
mkdirSync(out, { recursive: true });

const failures = [];
const check = (ok, what) => {
  console.log(ok ? '  ok  ' : '  FAIL', what);
  if (!ok) failures.push(what);
};
const quietly = async (f) => {
  try {
    await f();
  } catch {
    /* already gone */
  }
};

// ------------------------------------------------------------------ what the run makes on the Docker
const vol = `${RUN}-data`;
const empty = `${RUN}-empty`;
const restored = `${RUN}-restored`;
const app = `${RUN}-app`;
docker('volume', 'create', vol);
docker('volume', 'create', empty);
docker(
  'run',
  '--rm',
  '-v',
  `${vol}:/data`,
  'busybox:1.37',
  'sh',
  '-c',
  'mkdir -p /data/config/nested /data/logs && echo "# notes" > /data/README.md && echo "hello: world" > /data/config/app.yaml && echo "{}" > /data/config/nested/x.json && echo line > /data/logs/a.log',
);
docker('run', '-d', '--name', app, '-v', `${vol}:/data`, 'busybox:1.37', 'sleep', '86400');

const login = async (r) => {
  const res = await r.post(`${core}/auth/login`, { data: { username: 'admin', password: 'vigil-admin-pw' } });
  check(res.ok(), 'signed in');
};
const browser = await chromium.launch();
// the script's own session for what it checks and removes through the API (it outlives each browser's)
const api = await request.newContext();
await login(api);
const serverId = (await (await api.post(`${core}/api/v1/ListServers`, { data: {} })).json()).find((s) => s.name === 'local')?.id;
check(!!serverId, 'the server named local is there');
const call = async (name, params) => {
  const res = await api.post(`${core}/api/v1/${name}`, { data: params });
  return res.ok() ? res.json() : null;
};
const cleanUp = async () => {
  if (serverId) {
    for (const v of [vol, restored]) {
      const list = (await call('ListVolumeBackups', { server: serverId, volume: v })) ?? [];
      for (const b of list) await call('DeleteVolumeBackup', { server: serverId, backup: b.id });
    }
    const s = await call('GetVolumeBackupSettings', { server: serverId });
    if (s?.rules?.some((r) => r.volumes.startsWith(RUN)))
      await call('UpdateVolumeBackupSettings', {
        server: serverId,
        rules: s.rules.filter((r) => !r.volumes.startsWith(RUN)).map(({ next_run: _n, schedule_error: _e, ...x }) => x),
      });
  }
  await quietly(() => docker('rm', '-f', app));
  for (const v of [vol, empty, restored]) await quietly(() => docker('volume', 'rm', '-f', v));
  await api.dispose();
};

async function open({ lang = 'en', theme = 'light', width = 1440, height = 900 } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, colorScheme: theme, acceptDownloads: true });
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
  lastPage = page;
  const errors = [];
  const elsewhere = [];
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    // the window's own (src/shell, and lib/router's page loader) is not these pages': said at the end, not counted
    (/\/src\/shell\/|\/src\/lib\/router\.tsx|at Loaded \(/.test(m.text()) ? elsewhere : errors).push(m.text().split('\n')[0]);
  });
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('requestfailed', (r) => !/\/ws$/.test(r.url()) && errors.push(`failed ${r.url()} ${r.failure()?.errorText}`));
  page.on('response', (r) => r.status() >= 400 && errors.push(`${r.status()} ${r.url()}`));
  await login(ctx.request);
  return { ctx, page, errors, elsewhere };
}
const settle = (page, ms = 700) => page.waitForTimeout(ms);
const volumeAt = (page, name, q = '') => page.goto(`${core}/volumes/${serverId}/${encodeURIComponent(name)}${q}`);
const tabsAt = (page, q) => page.goto(`${core}/servers/${serverId}${q}`);
const query = (page) => new URL(page.url()).searchParams;
const body = (page) => page.locator('[data-tab-body]');
const rowOf = (page, text) => page.getByRole('row').filter({ hasText: text });
/** wait for a call to Core by name, with what it answered */
const called = (page, name) => page.waitForResponse((r) => r.url().endsWith(`/api/v1/${name}`), { timeout: 30000 });
/** wait until a run of this execution started since `since` has finished (Core's Activity) */
async function runEnds(name, since) {
  for (let i = 0; i < 180; i++) {
    const runs = ((await call('ListActivity', { operation: name, limit: 5 })) ?? []).filter((u) => u.start_ts >= since);
    const done = runs.find((u) => u.status === 'Complete');
    if (done) return done;
    await new Promise((r) => setTimeout(r, 500));
  }
  return null;
}
/** the dialog open now (a toast is a dialog too, to a screen reader; one closing may still be in the page) */
const dialog = (page) => page.locator('[data-slot=dialog-content]').filter({ visible: true }).last();
const asked = (page) => page.getByRole('alertdialog').filter({ visible: true }).last();

let backupHref;
let lastPage;
try {
  // ------------------------------------------------------------------ English, light: every flow
  {
    const { ctx, page, errors, elsewhere } = await open();

    // the server's Volumes tab
    await tabsAt(page, '?tab=volumes');
    await body(page).locator('table').waitFor({ timeout: 20000 });
    await settle(page);
    check(await rowOf(page, vol).isVisible(), `Volumes: ${vol} is in the table`);
    check(
      /\d+ volumes? · /.test(
        await page
          .getByText(/\d+ volumes? · /)
          .first()
          .innerText(),
      ),
      'Volumes: the card says how many and how much space',
    );
    await page.getByRole('radio', { name: /^Unused/ }).click();
    await settle(page);
    check(query(page).get('state') === 'unused', 'Volumes: Unused is kept in the address (?state=unused)');
    check(!(await rowOf(page, vol).isVisible()) && (await rowOf(page, empty).isVisible()), 'Volumes: Unused leaves out the mounted one');
    await page.getByRole('radio', { name: /^All/ }).click();
    await page.getByRole('searchbox', { name: 'Find a volume' }).fill(RUN);
    await settle(page);
    check((await body(page).locator('tbody tr').count()) === 2, 'Volumes: the search finds the run’s two volumes');
    await rowOf(page, vol).hover();
    const busy = rowOf(page, vol).getByRole('button', { name: `Delete ${vol}` });
    check((await busy.getAttribute('aria-disabled')) === 'true', 'Volumes: Delete waits while a container mounts it');
    await busy.hover();
    await settle(page, 600);
    check(
      await page.getByText(`${vol} is mounted`).filter({ visible: true }).first().isVisible(),
      'Volumes: and says why under the pointer',
    );
    await page.getByRole('button', { name: 'Remove unused' }).click();
    await asked(page).waitFor();
    check(/Remove \d+ unused volumes?/.test(await asked(page).innerText()), 'Volumes: Remove unused asks first, with how many');
    await asked(page).getByRole('button', { name: 'Cancel' }).click();
    await settle(page);
    await rowOf(page, empty).hover();
    await rowOf(page, empty)
      .getByRole('button', { name: `Delete ${empty}` })
      .click();
    await asked(page).waitFor();
    check((await asked(page).innerText()).includes(empty), 'Volumes: Delete asks first, naming the volume');
    await asked(page).getByRole('button', { name: 'Delete volume' }).click();
    await page.waitForFunction((n) => ![...document.querySelectorAll('tbody tr')].some((r) => r.textContent.includes(n)), empty, {
      timeout: 30000,
    });
    check(true, 'Volumes: the deleted volume leaves the table');
    await rowOf(page, vol).getByRole('link', { name: vol }).click();
    await page.waitForURL(/\/volumes\//);
    check(page.url().includes(`/volumes/${serverId}/${vol}`), 'Volumes: a row opens its volume’s page');

    // the volume's page: header, crumbs, Overview
    await page.getByRole('heading', { name: vol }).waitFor({ timeout: 20000 });
    await settle(page, 1200);
    const crumbs = await page.getByRole('navigation', { name: 'Where you are' }).innerText();
    check(
      /Servers[\s\S]*local[\s\S]*Volumes[\s\S]*/.test(crumbs) && crumbs.includes(vol),
      `crumbs read Servers / local / Volumes / ${vol}`,
    );
    // who mounts it and its size come from GetVolumeUsage, which asks Docker for every volume's size: it can take a while
    await page.getByText('mounted by 1 container').waitFor({ timeout: 30000 });
    check(true, 'header: who mounts it');
    check(await page.getByText('local driver').isVisible(), 'header: its driver');
    check(await page.getByRole('link', { name: app }).isVisible(), 'Overview: the container that mounts it');
    check(await page.getByText('Read and write').isVisible(), 'Overview: how it mounts it');
    await page.getByRole('button', { name: /^config/ }).waitFor({ timeout: 15000 });
    check(true, 'Overview: what it holds at the top');
    await page.getByRole('button', { name: 'Browse the files' }).click();
    await settle(page);
    check(query(page).get('tab') === 'files', 'Browse the files opens the Files tab');

    // Files: browse, show, edit, save
    const cols = page.getByRole('group', { name: `Files in ${vol}` });
    await cols.waitFor({ timeout: 20000 });
    await page.getByText('# notes').first().waitFor({ timeout: 15000 });
    check(true, 'Files: the README shows while nothing is chosen');
    await cols.getByRole('button', { name: /^config/ }).click();
    await cols.getByRole('button', { name: /^app\.yaml/ }).waitFor();
    await cols.getByRole('button', { name: /^app\.yaml/ }).click();
    await page.getByText('hello: world').first().waitFor();
    check(true, 'Files: a file shows in the last column');
    await cols.getByRole('button', { name: /^app\.yaml/ }).press('ArrowUp');
    await settle(page, 400);
    check((await cols.getByRole('button', { name: /^nested/ }).getAttribute('aria-current')) === 'true', 'Files: Up moves within a column');
    await cols.getByRole('button', { name: /^nested/ }).press('ArrowLeft');
    await settle(page, 400);
    check((await cols.getByRole('button', { name: /^config/ }).getAttribute('aria-current')) === 'true', 'Files: Left goes back up');
    await cols.getByRole('button', { name: /^config/ }).press('ArrowRight');
    await settle(page, 400);
    await cols.getByRole('button', { name: /^app\.yaml/ }).click();
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    const editor = page.getByRole('region', { name: 'Editing /config/app.yaml' });
    await editor.locator('.cm-content').waitFor();
    await editor.locator('.cm-content').click();
    await page.keyboard.press('End');
    await page.keyboard.type(' # edited');
    const wrote = called(page, 'WriteVolumeFile');
    await page.getByRole('button', { name: 'Save file' }).click();
    check((await wrote).ok(), 'Files: an edited file is saved (WriteVolumeFile)');
    await settle(page, 1200);
    check(
      docker('run', '--rm', '-v', `${vol}:/d`, 'busybox:1.37', 'cat', '/d/config/app.yaml').includes('# edited'),
      'Files: the file on the volume changed',
    );
    await editor.getByRole('button', { name: 'Close' }).click();
    await settle(page);

    // a folder made, moved and deleted; a file uploaded
    await cols.getByRole('button', { name: /^logs/ }).click();
    await page.getByRole('button', { name: 'New folder' }).click();
    await dialog(page).getByRole('textbox').fill(`${RUN}-made`);
    const made = called(page, 'CreateVolumeFolder');
    await dialog(page).getByRole('button', { name: 'Create folder' }).click();
    check((await made).ok(), 'Files: New folder makes one in the folder open (CreateVolumeFolder)');
    await cols.getByRole('button', { name: new RegExp(`^${RUN}-made`) }).waitFor();
    await page.getByRole('button', { name: `More for /logs/${RUN}-made` }).click();
    await page.getByRole('menuitem', { name: 'Rename or move…' }).click();
    await dialog(page).getByRole('textbox').fill(`/${RUN}-moved`);
    const moved = called(page, 'MoveVolumeFile');
    await dialog(page).getByRole('button', { name: 'Move' }).click();
    check((await moved).ok(), 'Files: Rename or move moves it (MoveVolumeFile)');
    await cols.getByRole('button', { name: new RegExp(`^${RUN}-moved`) }).waitFor();
    check(
      (await cols.getByRole('button', { name: new RegExp(`^${RUN}-moved`) }).getAttribute('aria-current')) === 'true',
      'Files: the browser goes where it went',
    );
    await page.getByRole('button', { name: `More for /${RUN}-moved` }).click();
    await page.getByRole('menuitem', { name: 'Delete folder…' }).click();
    await asked(page).waitFor();
    check((await asked(page).innerText()).includes('deleted for good'), 'Files: Delete asks first');
    const gone = called(page, 'DeleteVolumeFile');
    await asked(page).getByRole('button', { name: 'Delete folder' }).click();
    check((await gone).ok(), 'Files: Delete deletes it (DeleteVolumeFile)');
    await settle(page, 1200);
    check(
      !(await cols.getByRole('button', { name: new RegExp(`^${RUN}-moved`) }).isVisible()),
      'Files: what was deleted leaves the column',
    );
    const up = page.waitForResponse((r) => r.url().includes('/volume-data/files/upload'));
    await page.locator('input[type=file]').setInputFiles({ name: `${RUN}.txt`, mimeType: 'text/plain', buffer: Buffer.from('uploaded\n') });
    check((await up).ok(), 'Files: Upload sends the file into the volume');
    await cols.getByRole('button', { name: new RegExp(`^${RUN}\\.txt`) }).waitFor({ timeout: 15000 });
    check(await page.getByText('uploaded').first().isVisible(), 'Files: the uploaded file is chosen and shown');

    // Backups: Back up now, the list, the download
    await page.getByRole('tab', { name: 'Backups' }).click();
    await page.getByText(/A backup is a compressed copy/).waitFor({ timeout: 20000 });
    await page.getByRole('button', { name: 'Back up now' }).click();
    await dialog(page).waitFor();
    check((await dialog(page).innerText()).includes(`${app} is running`), 'Back up: says the copy is taken live while a container runs');
    const since = Date.now() - 2000;
    await dialog(page).getByRole('button', { name: 'Back up', exact: true }).click();
    const ran = await runEnds('BackupVolume', since);
    check(!!ran?.success, 'Back up: the backup ran (BackupVolume)');
    await page.getByRole('list', { name: `Backups of ${vol}` }).waitFor({ timeout: 20000 });
    await page.locator('[data-slot=dialog-content]').waitFor({ state: 'detached', timeout: 10000 });
    check(true, 'Back up: the dialog closes once the backup is in the list');
    const download = page.getByRole('link', { name: /^Download the backup of/ }).first();
    const href = await download.getAttribute('href');
    check((await ctx.request.get(`${core}${href}`)).ok(), 'Backups: Download hands over the archive (/volume-data/backup/download)');
    backupHref = await page
      .getByRole('list', { name: `Backups of ${vol}` })
      .getByRole('link')
      .first()
      .getAttribute('href');
    check(/\/backups\/local\//.test(backupHref ?? ''), 'Backups: a row opens its backup’s page');
    await page.getByRole('tab', { name: 'Overview' }).click();
    check(await page.getByRole('list', { name: 'The last backups' }).isVisible(), 'Overview: the last backups beside it');

    // the backup's page
    await page.goto(`${core}${backupHref}`);
    const bcols = page.getByRole('group', { name: `Files in the backup of ${vol}` });
    await bcols.waitFor({ timeout: 20000 });
    check(
      (await page.getByText('Encrypted').first().isVisible()) || (await page.getByText('Not encrypted').first().isVisible()),
      'Backup: says whether it is encrypted',
    );
    const cbtn = page.getByRole('button', { name: 'Choose a folder' });
    check((await cbtn.getAttribute('aria-disabled')) === 'true', 'Backup: Choose a folder waits until one is open');
    await bcols.getByRole('button', { name: /^config/ }).click();
    await page.getByRole('button', { name: 'Choose config' }).click();
    check(await page.getByRole('list', { name: 'Chosen to restore' }).getByText('config').isVisible(), 'Backup: the folder open is chosen');
    await bcols.getByRole('button', { name: /^README\.md/ }).click();
    await page.getByRole('button', { name: 'Choose', exact: true }).click();
    const fileLink = page.getByRole('link', { name: 'Download README.md from the backup' });
    check(
      (await ctx.request.get(`${core}${await fileLink.getAttribute('href')}`)).ok(),
      'Backup: a file downloads (/volume-data/backup/file)',
    );
    await page.getByRole('radio', { name: 'A folder in the volume' }).click();
    const plan1 = called(page, 'PlanVolumeBackupFiles');
    await page.getByRole('button', { name: 'Restore', exact: true }).click();
    check((await plan1).ok(), 'Backup: the plan is read first (PlanVolumeBackupFiles)');
    await page.getByText(/^Restored 2 paths into/).waitFor({ timeout: 60000 });
    check(true, 'Backup: restored into a folder of the volume (RestoreVolumeFiles)');
    await bcols.getByRole('button', { name: /^README\.md/ }).click();
    await page.getByRole('button', { name: 'Choose', exact: true }).click();
    await page.getByRole('radio', { name: 'Where they were' }).click();
    await page.getByRole('button', { name: 'Restore', exact: true }).click();
    await asked(page).waitFor({ timeout: 20000 });
    check((await asked(page).innerText()).includes('README.md'), 'Backup: replacing files asks first, naming them');
    await asked(page).getByRole('button', { name: 'Replace it' }).click();
    await page.getByText(/^Restored 1 path into/).waitFor({ timeout: 60000 });
    check(true, 'Backup: restored into its own place');

    // Restore a whole backup: into a new volume, and over this one
    await volumeAt(page, vol, '?tab=backups');
    const bl = page.getByRole('list', { name: `Backups of ${vol}` });
    await page.getByText('mounted by 1 container').waitFor({ timeout: 20000 });
    await bl.waitFor({ timeout: 20000 });
    await bl.getByRole('button', { name: 'Restore…' }).first().click();
    await dialog(page).waitFor();
    const over = dialog(page).getByRole('button', { name: `Replace ${vol}` });
    check((await over.getAttribute('aria-disabled')) === 'true', 'Restore: over this volume waits while its containers run');
    check((await dialog(page).innerText()).includes('is replaced by the backup'), 'Restore: says what goes');
    await dialog(page).getByRole('radio', { name: 'A new volume' }).click();
    await dialog(page).getByRole('textbox').fill(restored);
    let since2 = Date.now() - 1000;
    // the toast is watched for from the press: it may come and go while the run is looked up
    let told = page.getByText(`Restored into ${restored}`).waitFor({ timeout: 120000 });
    await dialog(page)
      .getByRole('button', { name: `Restore into ${restored}` })
      .click();
    check(!!(await runEnds('RestoreVolume', since2))?.success, 'Restore: into a new volume (RestoreVolume)');
    await told;
    await page.locator('[data-slot=dialog-content]').waitFor({ state: 'detached', timeout: 10000 });
    check(true, 'Restore: says so, and the dialog closes');
    check(docker('volume', 'ls', '-q', '--filter', `name=${restored}`).includes(restored), 'Restore: the new volume is there');
    await bl.getByRole('button', { name: 'Restore…' }).first().click();
    await dialog(page).waitFor();
    check(await dialog(page).getByRole('radio', { name: 'This volume' }).isChecked(), 'Restore: each opening starts over this volume');
    await dialog(page)
      .getByRole('switch', { name: /during the restore/ })
      .click();
    since2 = Date.now() - 1000;
    told = page.getByText(`${vol} is restored`).waitFor({ timeout: 120000 });
    await dialog(page)
      .getByRole('button', { name: `Replace ${vol}` })
      .click();
    check(!!(await runEnds('RestoreVolume', since2))?.success, 'Restore: over this volume, its container stopped and started again');
    await told;
    await page.locator('[data-slot=dialog-content]').waitFor({ state: 'detached', timeout: 10000 });
    check(docker('ps', '--filter', `name=${app}`, '--format', '{{.State}}') === 'running', 'Restore: its container runs again');

    // Delete volume waits while mounted
    await page.locator('[data-page-part="0"]').getByRole('button', { name: 'More' }).click();
    const del = page.getByRole('menuitem', { name: /Delete volume/ });
    check(
      (await del.getAttribute('aria-disabled')) === 'true' && (await del.innerText()).includes('Containers still use'),
      'Delete volume: waits, saying why, while mounted',
    );
    await page.keyboard.press('Escape');

    // the server's volume backup rules and S3
    await tabsAt(page, '?tab=settings');
    const rules = page.locator('#volume-backups');
    await rules.waitFor({ timeout: 20000 });
    await rules.scrollIntoViewIfNeeded();
    await rules.getByRole('button', { name: 'Add rule' }).click();
    await dialog(page).getByRole('textbox').first().fill(`${RUN}-*`);
    check((await dialog(page).innerText()).includes(`Covers ${vol}`), 'Rules: a rule says which volumes it covers as it is typed');
    // its schedule: in words read back with its next runs, cron refused with why until it reads, then kept
    const schedule = dialog(page).getByRole('textbox', { name: 'Schedule', exact: true });
    await schedule.fill('every day at 04:30');
    await settle(page, 300);
    check(/Next .+\(/.test(await dialog(page).innerText()), 'Rules: a schedule in words is read back with its next runs');
    await dialog(page).getByRole('radio', { name: 'Cron' }).click();
    await schedule.fill('nonsense');
    await settle(page, 300);
    check((await dialog(page).innerText()).includes('Vigil cannot read this'), 'Rules: a cron Vigil cannot read says why under the field');
    await schedule.fill('0 30 4 * * *');
    await settle(page, 300);
    check(/Next .+\(/.test(await dialog(page).innerText()), 'Rules: a cron schedule is read back with its next runs');
    let saved = called(page, 'UpdateVolumeBackupSettings');
    await dialog(page).getByRole('button', { name: 'Save rule' }).click();
    check((await saved).ok(), 'Rules: a rule is saved (UpdateVolumeBackupSettings)');
    const kept = ((await call('GetVolumeBackupSettings', { server: serverId }))?.rules ?? []).find((r) => r.volumes === `${RUN}-*`);
    check(kept?.schedule === '0 30 4 * * *' && kept?.schedule_format === 'Cron', 'Rules: the schedule and its format are saved as typed');
    const row = rules
      .locator('div')
      .filter({ hasText: `${RUN}-*` })
      .last();
    await row.waitFor();
    check((await rules.innerText()).includes(`covers ${vol}`), 'Rules: its row says what it covers');
    await rules.getByRole('button', { name: 'Edit…' }).last().click();
    await dialog(page).getByRole('switch', { name: 'On', exact: true }).click();
    saved = called(page, 'UpdateVolumeBackupSettings');
    await dialog(page).getByRole('button', { name: 'Save rule' }).click();
    check((await saved).ok(), 'Rules: a rule is changed');
    await settle(page);
    check((await rules.innerText()).includes('· off'), 'Rules: an off rule says so');
    await rules.getByRole('button', { name: `Remove the rule for ${RUN}-*` }).click();
    await asked(page).waitFor();
    saved = called(page, 'UpdateVolumeBackupSettings');
    await asked(page).getByRole('button', { name: 'Remove rule' }).click();
    check((await saved).ok(), 'Rules: Remove asks first, then removes it');
    const s3Before = await call('GetVolumeBackupSettings', { server: serverId });
    if (!s3Before?.s3) {
      await rules.getByRole('button', { name: 'Set up S3…' }).click();
      const f = dialog(page);
      await f.getByRole('textbox', { name: 'Endpoint' }).fill('https://s3.example.invalid');
      await f.getByRole('textbox', { name: 'Bucket' }).fill('srv-vol-check');
      await f.getByRole('textbox', { name: 'Access key id' }).fill('AKIAEXAMPLE');
      await f.getByLabel('Secret access key').fill('not-a-real-secret');
      saved = called(page, 'UpdateVolumeBackupSettings');
      await f.getByRole('button', { name: 'Save S3' }).click();
      check((await saved).ok(), 'S3: set up');
      await settle(page);
      check((await rules.innerText()).includes('srv-vol-check'), 'S3: the section says where');
      await rules.getByRole('button', { name: 'Change S3…' }).click();
      saved = called(page, 'UpdateVolumeBackupSettings');
      await dialog(page).getByRole('button', { name: 'Remove S3' }).click();
      check((await saved).ok(), 'S3: removed again');
    } else console.log('  note S3 is set up on this server: left as it is');

    check(errors.length === 0, `en: no console errors or failed requests (${errors.slice(0, 4).join(' | ')})`);
    if (elsewhere.length) console.log(`  note the window's own console errors: ${[...new Set(elsewhere)].join(' | ')}`);
    await ctx.close();
  }

  // ------------------------------------------------------------------ German, dark: the words, and the language live
  {
    const { ctx, page, errors, elsewhere } = await open({ lang: 'de', theme: 'dark' });
    await volumeAt(page, vol);
    await page.getByRole('heading', { name: vol }).waitFor({ timeout: 20000 });
    await settle(page, 1200);
    check(await page.getByRole('tab', { name: 'Dateien' }).isVisible(), 'de: the tab says „Dateien“');
    check(await page.getByRole('button', { name: 'Jetzt sichern' }).isVisible(), 'de: „Jetzt sichern“');
    check(
      await page.getByText('Gemountet von', { exact: true }).and(page.locator('[data-slot=card-title]')).isVisible(),
      'de: „Gemountet von“',
    );
    check(await page.getByRole('table', { name: 'Gemountet von', exact: true }).isVisible(), 'de: the mount table is named');
    for (const [name, word] of [
      ['English', 'Back up now'],
      ['Deutsch', 'Jetzt sichern'],
    ]) {
      await page
        .locator('aside, [data-slot=page-shell]')
        .locator('[data-slot=popover-trigger]')
        .filter({ hasText: 'admin' })
        .first()
        .click();
      await settle(page);
      await page.getByRole('radio', { name }).click();
      await page.waitForTimeout(1200);
      await page.keyboard.press('Escape');
      await settle(page);
      check(await page.getByRole('button', { name: word }).isVisible(), `the language switched live to ${name}: „${word}“`);
    }
    await page.goto(`${core}${backupHref}`);
    await page.getByRole('group', { name: `Dateien im Backup von ${vol}` }).waitFor({ timeout: 20000 });
    check(await page.getByRole('button', { name: 'Wiederherstellen', exact: true }).isVisible(), 'de: the backup says „Wiederherstellen“');
    check(errors.length === 0, `de: no console errors or failed requests (${errors.slice(0, 4).join(' | ')})`);
    if (elsewhere.length) console.log(`  note the window's own console errors: ${[...new Set(elsewhere)].join(' | ')}`);
    await ctx.close();
  }

  // ------------------------------------------------------------------ every tab and dialog, every way it is seen
  if (shots) {
    const shotsOut = process.env.SHOTS_DIR ?? out;
    mkdirSync(shotsOut, { recursive: true });
    const ready = (sel) => async (page) => page.locator(sel).first().waitFor({ timeout: 20000 });
    const views = [
      ['tab', () => `/servers/${serverId}?tab=volumes`, ready('[data-tab-body] table')],
      ['overview', () => `/volumes/${serverId}/${vol}`, ready('[data-tab-body] table')],
      ['files', () => `/volumes/${serverId}/${vol}?tab=files`, ready('[data-tab-body] [role=group]')],
      [
        'file',
        () => `/volumes/${serverId}/${vol}?tab=files`,
        async (page) => {
          await page.locator('[data-tab-body] [role=group]').first().waitFor({ timeout: 20000 });
          await page.locator('[data-col="0"]').filter({ hasText: 'config' }).click();
          await page.locator('[data-col="1"]').filter({ hasText: 'app.yaml' }).click();
          await page.waitForTimeout(800);
          await page.getByRole('button', { name: /^(Edit|Bearbeiten)$/ }).click();
        },
      ],
      ['backups', () => `/volumes/${serverId}/${vol}?tab=backups`, ready('[data-tab-body] [role=list]')],
      [
        'back-up',
        () => `/volumes/${serverId}/${vol}?tab=backups`,
        async (page) => {
          await page.locator('[data-tab-body] [role=list]').first().waitFor({ timeout: 20000 });
          await page.getByRole('button', { name: /^(Back up now|Jetzt sichern)$/ }).click();
          await page.getByRole('dialog').waitFor();
        },
      ],
      [
        'restore',
        () => `/volumes/${serverId}/${vol}?tab=backups`,
        async (page) => {
          await page.locator('[data-tab-body] [role=list]').first().waitFor({ timeout: 20000 });
          await page
            .getByRole('button', { name: /^(Restore…|Wiederherstellen…)$/ })
            .first()
            .click();
          await page.getByRole('dialog').waitFor();
        },
      ],
      [
        'delete',
        () => `/volumes/${serverId}/${restored}`,
        async (page) => {
          await page
            .locator('[data-page-part="0"]')
            .getByRole('button', { name: /^(More|Mehr)$/ })
            .waitFor({ timeout: 20000 });
          await page.waitForTimeout(800);
          await page
            .locator('[data-page-part="0"]')
            .getByRole('button', { name: /^(More|Mehr)$/ })
            .click();
          await page.getByRole('menuitem').first().click();
          await page.getByRole('alertdialog').waitFor();
        },
      ],
      [
        'backup',
        () => backupHref,
        async (page) => {
          await page.locator('[data-tab-body] [role=group]').first().waitFor({ timeout: 20000 });
          await page.locator('[data-col="0"]').filter({ hasText: 'config' }).click();
          await page.waitForTimeout(600);
          await page.getByRole('button', { name: /^(Choose config|config wählen)$/ }).click();
        },
      ],
      [
        'rules',
        () => `/servers/${serverId}?tab=settings`,
        async (page) => {
          await page.locator('#volume-backups').waitFor({ timeout: 20000 });
          await page.locator('#volume-backups').scrollIntoViewIfNeeded();
        },
      ],
      [
        'rule',
        () => `/servers/${serverId}?tab=settings`,
        async (page) => {
          await page.locator('#volume-backups').waitFor({ timeout: 20000 });
          await page.locator('#volume-backups').getByRole('button').first().click();
          await page.getByRole('dialog').waitFor();
        },
      ],
      [
        's3',
        () => `/servers/${serverId}?tab=settings`,
        async (page) => {
          await page.locator('#volume-backups').waitFor({ timeout: 20000 });
          await page.locator('#volume-backups').getByRole('button').last().click();
          await page.getByRole('dialog').waitFor();
        },
      ],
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
          for (const [what, at, act] of views) {
            await page.goto(`${core}${at()}`);
            try {
              await act(page);
            } catch (e) {
              check(false, `shots ${what} ${lang} ${theme} ${width}: ${String(e).split('\n')[0]}`);
            }
            await settle(page, 900);
            await page.screenshot({ path: join(shotsOut, `volume-${what}-${lang}-${theme}-${width}.png`) });
            await page.keyboard.press('Escape');
          }
          check(errors.length === 0, `shots ${lang} ${theme} ${width}: no console errors (${errors.slice(0, 3).join(' | ')})`);
          if (elsewhere.length)
            console.log(`  note ${lang} ${theme} ${width}: the window's own console errors: ${[...new Set(elsewhere)].length}`);
          await ctx.close();
        }
  }

  // ------------------------------------------------------------------ last: a backup deleted, a volume deleted from its page
  {
    const { ctx, page, errors } = await open();
    await volumeAt(page, vol, '?tab=backups');
    const bl = page.getByRole('list', { name: `Backups of ${vol}` });
    await bl.waitFor({ timeout: 20000 });
    await bl
      .getByRole('button', { name: /^Delete the backup of/ })
      .first()
      .click();
    await asked(page).waitFor();
    check((await asked(page).innerText()).includes('deleted for good'), 'Delete backup: asks first, saying what goes');
    const gone = called(page, 'DeleteVolumeBackup');
    await asked(page).getByRole('button', { name: 'Delete backup' }).click();
    check((await gone).ok(), 'Delete backup: deleted (DeleteVolumeBackup)');
    await volumeAt(page, restored);
    await page.getByRole('heading', { name: restored }).waitFor({ timeout: 20000 });
    await page.getByText('not mounted').waitFor({ timeout: 20000 });
    await page.locator('[data-page-part="0"]').getByRole('button', { name: 'More' }).click();
    await page.getByRole('menuitem', { name: 'Delete volume' }).click();
    await asked(page).waitFor();
    await asked(page).getByRole('button', { name: 'Delete volume' }).click();
    await page.waitForURL(/\/servers\/.*tab=volumes/, { timeout: 30000 });
    check(true, 'Delete volume: done once nothing mounts it, back on the server’s Volumes tab');
    check(errors.length === 0, `last: no console errors or failed requests (${errors.slice(0, 4).join(' | ')})`);
    await ctx.close();
  }
} catch (e) {
  check(false, `stopped: ${String(e).split('\n')[0]}`);
  await lastPage?.screenshot({ path: join(out, 'stopped.png') }).catch(() => {});
} finally {
  await browser.close();
  await cleanUp();
}
console.log(failures.length ? `\n${failures.length} failed` : '\nall passed');
process.exit(failures.length ? 1 : 0);
