#!/usr/bin/env node
// Settings › Backups, driven in a real browser against a Core of your own (a restore swaps the database at
// its next start: never run this against a Core someone else uses). Checks, in order:
//   1 a fresh Core: no backups and no key yet, said in the list and in the key's notice; S3 not set up, with its settings
//   2 Back up now: Backing up, then Backed up; the backup is listed without a reload; the notice asks for a copy of the key
//   3 Show the key (from the notice): shown once, Done unavailable with its reason until "I saved it", Download key
//     file and Copy; the notice goes and Encryption says who copied it
//   4 encryption off and on: the switch applies at once and says so; a backup made while it is off is not encrypted
//   5 a backup made elsewhere (the API) shows up without a reload
//   6 a backup encrypted with a key this Core does not have (planted in Core's backups folder, SETTINGS_BACKUPS_DATA): its row
//     says so; Add a key: unavailable with its reason until there is a key's text, a wrong text refused in Core's
//     words, a key read from its file, then the key added: the row opens, and adding it again says Core has it
//   7 a backup opened under its row (?item=, the arrow keys); Restore asks first, says what goes in counts, and
//     Keep the database does nothing; Restore at the next start stages it: the notice with Take it back, and every
//     other Restore unavailable with its reason; Take it back ends it
//   8 Create a new key: asks first (Keep the current key does nothing), then the new key shown once; the old one is
//     kept for the older backups
//   9 the language switched live; someone who is not an admin is told it is for admins
//  10 Core not answering: the list says so, with Try again, and comes back
//  11 the secrets password: once one is set, the key's actions ask for it first (SETTINGS_BACKUPS_SECRETS_PW; it is set on
//     this Core when it has none, and stays: Core has no way to remove one)
// With S3 set up on Core (VIGIL_BACKUP_S3_*; the stand-in: `node e2e/settings-backups.mjs --s3` prints the env to
// start Core with), steps 1 to 11 are replaced by the S3 checks: a backup uploaded (S3's facts, the row's S3 column),
// then, with the stand-in failing (SETTINGS_BACKUPS_S3_PID: its process; SIGUSR2 turns failing on and off), the failure said.
// Every state is shot in English and German, light and dark, at 390, 1440 and 1920 (the whole page); no console error
// and no failed request outside the steps that fail on purpose.
//
//   node e2e/settings-backups.mjs [<core>] [<out dir>]
//   SETTINGS_BACKUPS_DATA=/tmp/vigil-sets-bk   Core's data dir (VIGIL_DATA_DIR), for step 6's planted backup
//   SETTINGS_BACKUPS_SHOTS=0                   the checks without the frames
import { mkdirSync, readdirSync, readFileSync, writeFileSync, createReadStream, createWriteStream, existsSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { chromium } from 'playwright-core';

// ---------------------------------------------------------------- the stand-in S3, for Core's S3 state
if (process.argv[2] === '--s3') {
  const { startFakeS3 } = await import('../packages/core/test/fake-s3.ts');
  const s3 = await startFakeS3({ bucket: 'sets-bk-backups', key: 'AKIDSETSBK', secret: 'sets-bk-s3-secret', region: 'eu-central-1' });
  process.on('SIGUSR2', () => {
    s3.fail = !s3.fail;
    console.log(`failing: ${s3.fail}`);
  });
  console.log(
    [
      `VIGIL_BACKUP_S3_ENDPOINT=${s3.url}`,
      'VIGIL_BACKUP_S3_BUCKET=sets-bk-backups',
      'VIGIL_BACKUP_S3_ACCESS_KEY_ID=AKIDSETSBK',
      'VIGIL_BACKUP_S3_SECRET_ACCESS_KEY=sets-bk-s3-secret',
      'VIGIL_BACKUP_S3_REGION=eu-central-1',
      'VIGIL_BACKUP_S3_PREFIX=sets-bk/',
      'VIGIL_BACKUP_S3_ALLOW_HTTP=1',
      `# pid ${process.pid}: kill -USR2 it to fail every request (and again to stop)`,
    ].join('\n'),
  );
  await new Promise(() => {});
}

const { backupKeyText, EncryptStream, fingerprint, newBackupKey } = await import('../packages/shared/src/node/backup-crypt.ts');

const base = (process.argv[2] ?? 'http://127.0.0.1:8497').replace(/\/+$/, '');
const out = process.argv[3] ?? '/tmp/vigil-shots/sets/backups';
const DATA = process.env.SETTINGS_BACKUPS_DATA;
const SECRETS_PW = process.env.SETTINGS_BACKUPS_SECRETS_PW ?? 'sets-bk-secrets-pw-1';
const PREFIX = 'sets-bk';
mkdirSync(out, { recursive: true });

const failures = [];
const check = (ok, what) => {
  console.log(ok ? '  ok  ' : '  FAIL', what);
  if (!ok) failures.push(what);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 20000, every = 300) {
  const t0 = Date.now();
  for (;;) {
    const x = await fn().catch(() => null);
    if (x) return x;
    if (Date.now() - t0 > ms) return null;
    await sleep(every);
  }
}

// ---------------------------------------------------------------- the API as the admin
const login = await fetch(`${base}/auth/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ username: 'admin', password: 'vigil-admin-pw' }),
});
const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0];
const api = async (name, params = {}) => {
  const r = await fetch(`${base}/api/v1/${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify(params),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`${name} ${r.status} ${text}`);
  return text ? JSON.parse(text) : null;
};
const runToEnd = async (name, params = {}) => {
  const u = await api(name, params);
  return until(async () => {
    const x = await api('GetRun', { id: u.id });
    return x.status === 'Complete' ? x : null;
  }, 60000);
};
await api('SetUserLanguage', { language: 'en' });
const status0 = await api('GetCoreBackupStatus');
const S3 = status0.s3.enabled;
// a restore left staged by a run before is taken back first
if (status0.pending_restore) await api('CancelRestoreCoreDatabase');
// the secrets password, when this Core has one: the browser's session proves it where the page asks
let secretsSet = (await api('GetSecretsStatus')).password_set;
/** the calls a run did not get to make on this Core (a key shown before: ShowBackupKey) */
const notReached = new Set();

// ---------------------------------------------------------------- the browser
const browser = await chromium.launch();
const errors = [];
/** what fails on purpose right now: its errors are expected */
let expected = null;
/** the calls the browser made: every call this page is for must be among them */
const called = new Set();
const watch = (page, who) => {
  page.on('request', (r) => {
    const m = /\/api\/v1\/(\w+)/.exec(new URL(r.url()).pathname);
    if (m) called.add(m[1]);
  });
  const note = (e) => {
    if (expected && expected.test(e)) return;
    errors.push(`${who}: ${e}`);
  };
  page.on('console', (m) => m.type() === 'error' && note(m.text()));
  page.on('pageerror', (e) => note(String(e)));
  page.on('requestfailed', (r) => !/\/ws$/.test(r.url()) && note(`failed ${r.url()} ${r.failure()?.errorText}`));
  page.on('response', (r) => r.status() >= 400 && note(`${r.status()} ${r.url()}`));
};
async function open({ theme = 'light', width = 1440, user = 'admin', password = 'vigil-admin-pw', who = theme } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: theme, acceptDownloads: true });
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base });
  await ctx.addInitScript((th) => {
    try {
      localStorage.setItem('vigil:theme', th);
    } catch {}
  }, theme);
  const page = await ctx.newPage();
  watch(page, who);
  await page.goto(`${base}/auth/info`);
  const ok = await page.evaluate(
    async ([u, p]) =>
      (
        await fetch('/auth/login', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ username: u, password: p }),
        })
      ).ok,
    [user, password],
  );
  check(ok, `${who}: signed in as ${user}`);
  return { ctx, page };
}
const PAGE = '[data-page-slot]';
const go = async (page, query = '', wait = 1500) => {
  await page.goto(`${base}/settings/backups${query}`);
  await page.waitForSelector(`${PAGE} h1`, { timeout: 20000 });
  await page.waitForTimeout(wait);
};
const { page } = await open({ who: 'driver' });
const shooters = { light: await open({ theme: 'light' }), dark: await open({ theme: 'dark' }) };
const inPage = () => page.locator(PAGE);
const button = (name, scope = inPage()) => scope.getByRole('button', { name, exact: true });
const card = (title) =>
  inPage()
    .locator('[data-slot=card]')
    .filter({ has: page.getByText(title, { exact: true }) });
const toastSays = (text) =>
  until(async () => (await page.locator('[data-slot=toast]').allInnerTexts()).join('\n').includes(text), 15000, 150);
const listFacts = async () => (await card("On Core's disk").innerText()).split('\n').slice(0, 3).join(' ');
const rowCount = () => card("On Core's disk").locator('tbody tr[data-key]').count();
/** the reason a control unavailable now gives (its aria-describedby) */
const reasonOf = (loc) =>
  loc.evaluate((el) =>
    (el.getAttribute('aria-describedby') ?? '')
      .split(' ')
      .map((id) => document.getElementById(id)?.textContent ?? '')
      .join(' ')
      .trim(),
  );
/** after a press that may ask for the secrets password: give it when asked */
async function prove(p = page) {
  const asked = p.getByRole('dialog').filter({ hasText: 'Show secrets' });
  if (!(await until(async () => (await asked.count()) === 1, 1500, 150))) return false;
  await asked.getByLabel('Secrets password').fill(SECRETS_PW);
  await asked.getByRole('button', { name: 'Show secrets', exact: true }).click();
  await asked.waitFor({ state: 'detached', timeout: 10000 });
  return true;
}
/** an ask-first dialog's confirming button, once it takes a press */
async function confirmAsk(words) {
  const ask = page.getByRole('alertdialog');
  await page.waitForFunction(() => {
    const b = document.querySelector('[role=alertdialog] [data-slot=alert-dialog-action]');
    return !!b && !b.hasAttribute('data-arming') && getComputedStyle(b).opacity === '1';
  });
  check((await ask.locator('[data-slot=alert-dialog-action]').innerText()).trim() === words, `the question's button says ${words}`);
  await ask.locator('[data-slot=alert-dialog-action]').click();
  await ask.waitFor({ state: 'detached', timeout: 10000 });
}

/** One frame of a flow (a dialog open), once what moved in has settled */
async function frame(name) {
  await page.waitForTimeout(900);
  await page.screenshot({ path: join(out, `${name}-en-light-1440.png`) });
}

/** The page as it is now, in every language, theme and width: <out>/<state>-<lang>-<theme>-<width>.png */
async function shootAll(state, { query = '', before } = {}) {
  if (process.env.SETTINGS_BACKUPS_SHOTS === '0') return;
  for (const lang of ['en', 'de']) {
    await api('SetUserLanguage', { language: lang });
    for (const [theme, { page: p }] of Object.entries(shooters)) {
      if (before) await before(p);
      for (const width of [390, 1440, 1920]) {
        await p.setViewportSize({ width, height: 900 });
        await go(p, query, 1800);
        // the page scrolls inside the window, not the document: the frame is as tall as the page's scroll box
        const tall = await p.evaluate(() =>
          Math.max(
            innerHeight,
            ...[...document.querySelectorAll('[data-page-slot]')].map((el) => {
              let box = el.parentElement;
              while (box && !/(auto|scroll)/.test(getComputedStyle(box).overflowY)) box = box.parentElement;
              return box ? box.scrollHeight + box.getBoundingClientRect().top + 24 : 0;
            }),
          ),
        );
        await p.setViewportSize({ width, height: Math.min(Math.ceil(tall), 7000) });
        await p.waitForTimeout(500);
        await p.screenshot({ path: join(out, `${state}-${lang}-${theme}-${width}.png`) });
      }
    }
  }
  await api('SetUserLanguage', { language: 'en' });
  console.log(`  shot ${state}`);
}

/** Back up now from the header, followed to its end (its words: Backing up, then Backed up). */
async function backUpNow() {
  const before = (await api('ListCoreBackups')).length;
  const b = inPage().getByRole('button', { name: /^(Back up now|Backing up|Backed up)$/ });
  await b.click();
  const words = await until(
    async () => {
      const w = (await b.innerText()).trim();
      return w === 'Backing up' || w === 'Backed up' ? w : null;
    },
    5000,
    50,
  );
  check(!!words, `Back up now: its words follow the run (${words})`);
  check(!!(await until(async () => (await b.innerText()).trim() === 'Backed up', 30000, 100)), '…and say Backed up when it ends');
  const keep = (await api('GetCoreBackupStatus')).keep;
  check(
    !!(await until(async () => (await rowCount()) === Math.min(before + 1, keep), 10000)),
    `the backup is listed without a reload (${await rowCount()} rows)`,
  );
}

if (S3) {
  // ---------------------------------------------------------------- S3 set up
  console.log('S3 set up');
  await go(page);
  const s3card = card('S3');
  check(
    /Bucket sets-bk-backups/.test(await s3card.innerText()),
    `S3: its bucket under its title (${(await s3card.innerText()).split('\n')[1]})`,
  );
  for (const fact of ['Endpoint', 'Bucket', 'Prefix', 'Region', 'Last upload', 'Credentials'])
    check((await s3card.getByText(fact, { exact: true }).count()) === 1, `S3: ${fact}`);
  check((await s3card.getByText("In Core's environment, never shown").count()) === 1, 'S3: the credentials are never shown');
  await backUpNow();
  check(!!(await until(async () => /Uploaded/.test(await s3card.innerText()), 10000)), 'S3: the last upload, said when');
  const head = await card("On Core's disk").locator('thead').innerText();
  check(/In S3/.test(head), 'the list has its S3 column');
  const first = card("On Core's disk").locator('tbody tr[data-key]').first();
  check(/Yes/.test(await first.innerText()), 'the newest backup: in S3');
  await first.click();
  const region = inPage().getByRole('region', { name: /^The backup of/ });
  await region.waitFor({ timeout: 5000 });
  check(/sets-bk\/vigil-/.test(await region.innerText()), 'opened: its key in the bucket');
  await shootAll('s3-on', { query: `?item=${encodeURIComponent(await first.getAttribute('data-key'))}` });
  const pid = Number(process.env.SETTINGS_BACKUPS_S3_PID);
  if (pid) {
    process.kill(pid, 'SIGUSR2');
    expected = /BackupCoreDatabase|Back up the database failed/;
    await go(page);
    const b = inPage().getByRole('button', { name: /^(Back up now|Backing up|Backed up)$/ });
    await b.click();
    check(!!(await toastSays('Back up the database failed')), 'S3 failing: the run fails, said in a toast');
    await until(async () => (await api('GetCoreBackupStatus')).s3.last_upload?.ok === false, 20000);
    await go(page);
    check(/Failed/.test(await card('S3').innerText()), 'S3 failing: the last upload says it failed, and why');
    check(
      /S3 upload failed/.test(await card("On Core's disk").locator('tbody tr[data-key]').first().innerText()),
      "…and the row's S3 column",
    );
    await shootAll('s3-failed');
    process.kill(pid, 'SIGUSR2');
    expected = null;
  } else console.log('  (SETTINGS_BACKUPS_S3_PID not given: the failing upload is not checked)');
} else {
  // ---------------------------------------------------------------- 1 a fresh Core
  console.log('1 a fresh Core');
  const fresh = !(await api('ListCoreBackups')).length && !(await api('GetBackupKey')).key;
  await go(page);
  check(/S3/.test(await card('S3').innerText()) && /Not set up/.test(await card('S3').innerText()), 'S3: not set up');
  check(/VIGIL_BACKUP_S3_BUCKET=/.test(await card('S3').locator('pre').innerText()), '…with the settings to give Core');
  if (fresh) {
    check(/None yet: back up now to create the first/.test(await listFacts()), `no backups: said under the list's title`);
    check((await inPage().getByText('Backups are encrypted with a key you keep').count()) === 1, 'no key yet: the notice says one is made');
    check(
      (await card('Encryption').getByText('Created with the first backup').count()) === 1,
      'Encryption: the key comes with the first backup',
    );
    await shootAll('none');
  } else console.log('  (Core is not fresh: the first state is not shot)');

  // ---------------------------------------------------------------- 2 Back up now
  console.log('2 Back up now');
  await go(page);
  await backUpNow();
  const key0 = await api('GetBackupKey');
  if (!key0.key.saved) {
    check(
      !!(await until(async () => (await inPage().getByText('Copy the backup key', { exact: true }).count()) === 1, 8000)),
      `the notice asks for a copy of the key ${key0.key.fingerprint}`,
    );
    await shootAll('key-notice');
  }

  // ---------------------------------------------------------------- 3 Show the key
  console.log('3 Show the key');
  await go(page);
  if (!(await api('GetBackupKey')).key.saved) {
    await button('Show the key').first().click();
    await prove();
    const shown = page.getByRole('dialog').filter({ hasText: 'Your backup key' });
    await shown.waitFor({ timeout: 8000 });
    const text = await shown.locator('[data-key-text]').innerText();
    check(/^VIGIL-BACKUP-KEY-1:[A-Za-z0-9_-]{43}$/.test(text.trim()), 'the key is shown once');
    const done = button('Done', shown);
    check((await done.getAttribute('aria-disabled')) === 'true', 'Done is unavailable until "I saved it"');
    check(/saved the key/.test(await reasonOf(done)), `…and says why (${await reasonOf(done)})`);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
    check((await shown.count()) === 1, 'Escape does not close it before "I saved it"');
    const [dl] = await Promise.all([page.waitForEvent('download'), button('Download key file', shown).click()]);
    const file = await dl.path();
    check(
      /^vigil-backup-key-[0-9a-f]+\.txt$/.test(dl.suggestedFilename()) && readFileSync(file, 'utf8').includes(text.trim()),
      `Download key file: ${dl.suggestedFilename()}`,
    );
    await button('Copy', shown).click();
    check(!!(await toastSays('Backup key copied')), 'Copy: said in a toast');
    check((await page.evaluate(() => navigator.clipboard.readText())).includes(text.trim()), '…and the key file is on the clipboard');
    await frame('flow-key-shown');
    await shown.getByRole('checkbox').click();
    await done.click();
    await shown.waitFor({ state: 'detached', timeout: 5000 });
    check((await inPage().getByText('Copy the backup key', { exact: true }).count()) === 0, 'the notice has gone');
    check(/copied .* by admin/.test(await card('Encryption').innerText()), 'Encryption: copied, and by whom');
  } else {
    notReached.add('ShowBackupKey');
    console.log('  (the key was copied before: Show the key is checked with a new key, step 8)');
  }

  // ---------------------------------------------------------------- 4 encryption off and on
  console.log('4 encryption off and on');
  await go(page);
  const sw = inPage().getByRole('switch', { name: 'Encrypt new backups' });
  check((await sw.getAttribute('aria-checked')) === 'true', 'encryption is on by default');
  await sw.click();
  await prove();
  check(!!(await toastSays('New backups are not encrypted')), 'off: said at once');
  check(!!(await until(async () => (await api('GetBackupKey')).encrypt === false, 5000)), '…and Core has it');
  check(/New backups are not encrypted/.test(await card('Encryption').innerText()), '…and the section says so');
  await backUpNow();
  check(
    /Not encrypted/.test(await card("On Core's disk").locator('tbody tr[data-key]').first().innerText()),
    'a backup made while it is off: Not encrypted',
  );
  await sw.click();
  check(!!(await toastSays('New backups are encrypted')), 'on again: said at once');
  check(!!(await until(async () => (await api('GetBackupKey')).encrypt === true, 5000)), '…and Core has it');

  // ---------------------------------------------------------------- 5 a backup made elsewhere
  console.log('5 a backup made elsewhere');
  const n5 = await rowCount();
  await runToEnd('BackupCoreDatabase');
  const keep = (await api('GetCoreBackupStatus')).keep;
  check(
    !!(await until(async () => (await rowCount()) === Math.min(n5 + 1, keep), 10000)),
    'a backup made by the API shows up without a reload',
  );

  // ---------------------------------------------------------------- 6 a key this Core does not have; Add a key
  console.log('6 a key from another Core');
  const other = newBackupKey();
  const otherFp = fingerprint(other.id);
  let planted;
  if (DATA && existsSync(join(DATA, 'backups'))) {
    const dir = join(DATA, 'backups');
    const plain = readdirSync(dir)
      .filter((f) => /^vigil-.*\.db$/.test(f))
      .sort()
      .at(-1);
    planted = `vigil-${PREFIX}-${new Date().toISOString().replace(/[:.]/g, '-')}.db.vgb`;
    await pipeline(
      createReadStream(join(dir, plain)),
      new EncryptStream(other, randomBytes(32), 'core-database'),
      createWriteStream(join(dir, planted), { mode: 0o600 }),
    );
    await runToEnd('BackupCoreDatabase');
    const row = card("On Core's disk").locator(`tbody tr[data-key="${planted}"]`);
    check(!!(await until(async () => (await row.count()) === 1, 10000)), `a backup from another Core is listed (${planted})`);
    check(
      (await row.innerText()).includes(`Encrypted with ${otherFp}, a key this Core does not have`),
      'its row says it is encrypted with a key this Core does not have',
    );
    await shootAll('several', { query: `?item=${encodeURIComponent(planted)}` });
  } else console.log('  (SETTINGS_BACKUPS_DATA not given: no backup from another Core is planted)');
  await go(page);
  await button('Add a key').click();
  await prove();
  const add = page.getByRole('dialog').filter({ hasText: 'Add a backup key' });
  await add.waitFor({ timeout: 5000 });
  const addKey = button('Add key', add);
  check((await addKey.getAttribute('aria-disabled')) === 'true', 'Add key is unavailable without a key');
  check(/Paste the key file/.test(await reasonOf(addKey)), `…and says why (${await reasonOf(addKey)})`);
  await add.getByRole('textbox').fill(`VIGIL-BACKUP-KEY-1:${'x'.repeat(10)}`);
  expected = /AddBackupKey|400/;
  await addKey.click();
  check(
    !!(await until(async () => (await add.getByRole('alert').count()) >= 1 || /not a/i.test(await add.innerText()), 5000)),
    'a wrong key: Core refuses it, in the dialog',
  );
  expected = null;
  await add
    .locator('input[type=file]')
    .setInputFiles({ name: 'other.txt', mimeType: 'text/plain', buffer: Buffer.from(backupKeyText(other)) });
  check(
    !!(await until(async () => (await add.getByRole('textbox').inputValue()).includes('VIGIL-BACKUP-KEY-1:'), 5000)),
    'Read it from its file: the text is in',
  );
  await frame('flow-add-key');
  await addKey.click();
  check(!!(await toastSays(`Added the key ${otherFp}`)), `added: said in a toast (${otherFp})`);
  check(
    /Kept for older backups/.test(await card('Encryption').innerText()) && (await card('Encryption').innerText()).includes(otherFp),
    'Encryption: the key is kept for older backups',
  );
  if (planted)
    check(
      !!(await until(
        async () => (await card("On Core's disk").locator(`tbody tr[data-key="${planted}"]`).innerText()).includes('Encrypted'),
        5000,
      )) && !(await card("On Core's disk").locator(`tbody tr[data-key="${planted}"]`).innerText()).includes('does not have'),
      'the backup from another Core opens now: its row says so without a reload',
    );
  await button('Add a key').click();
  await prove();
  await add.waitFor({ timeout: 5000 });
  await add.getByRole('textbox').fill(backupKeyText(other));
  await button('Add key', add).click();
  check(!!(await toastSays(`Core already has the key ${otherFp}`)), 'the same key again: Core has it already');

  // ---------------------------------------------------------------- 7 open a backup; Restore, asked first; Take it back
  console.log('7 a backup, and Restore');
  await go(page);
  const rows = card("On Core's disk").locator('tbody tr[data-key]');
  const firstKey = await rows.first().getAttribute('data-key');
  await rows.first().click();
  const region = inPage().getByRole('region', { name: /^The backup of/ });
  await region.waitFor({ timeout: 5000 });
  check(new URL(page.url()).searchParams.get('item') === firstKey, 'a press opens it under its row (?item=)');
  for (const fact of ['File', 'Created', 'Size', 'Encrypted', 'In S3', 'A restore'])
    check((await region.getByText(fact, { exact: true }).count()) === 1, `opened: ${fact}`);
  await rows.first().locator('[data-pick]').focus();
  await page.keyboard.press('ArrowDown');
  await page.waitForTimeout(300);
  const secondKey = await rows.nth(1).getAttribute('data-key');
  check(new URL(page.url()).searchParams.get('item') === secondKey, 'the down arrow opens the next one');
  await page.keyboard.press('ArrowUp');
  await page.waitForTimeout(300);
  const restoreBtn = region.getByRole('button', { name: 'Restore', exact: true });
  await restoreBtn.click();
  // the question is the dialog that asks the admin to confirm it is them: what goes, and the proof
  // (`ask` is the ask-first dialog the steps after this one use: a question with no proof)
  const ask = page.getByRole('alertdialog');
  const proving = page.locator('[data-reauth]');
  await proving.waitFor({ timeout: 5000 });
  const asked = await proving.innerText();
  check(asked.includes(`Restore ${firstKey}?`), 'Restore asks first, naming the backup');
  check(asked.includes('Type your password to confirm it is you.'), '…and asks the admin to confirm it is them');
  check(
    /Since then, Activity recorded (\d+|no) runs? and (\d+|no) changes?\. They are lost too\.|Activity recorded nothing since then\./.test(
      asked,
    ),
    `…and says what goes, in counts (${/Since then[^.]*\./.exec(asked)?.[0] ?? asked.slice(-80)})`,
  );
  await frame('flow-restore-ask');
  await proving.getByRole('button', { name: 'Keep the database', exact: true }).click();
  await proving.waitFor({ state: 'detached', timeout: 5000 });
  check(!(await api('GetCoreBackupStatus')).pending_restore, 'Keep the database: nothing is staged');
  await restoreBtn.click();
  await proving.waitFor({ timeout: 5000 });
  const stage = proving.getByRole('button', { name: 'Restore at the next start', exact: true });
  // pressed with nothing typed: the dialog says what it wants, and nothing is staged
  await stage.click();
  check(
    !!(await until(
      async () =>
        (
          await proving
            .getByRole('alert')
            .innerText()
            .catch(() => '')
        ).includes('Type your password first.'),
      4000,
    )),
    'with no password typed, the dialog says what it wants',
  );
  // a wrong password: said in Core's words, the dialog stays, and nothing is staged
  expected = /RestoreCoreDatabase|403/;
  await proving.locator('input[type=password]').fill('not-the-admins-password');
  await stage.click();
  check(!!(await toastSays('The restore did not start')), 'a wrong password: said in a toast');
  check((await proving.count()) === 1, '…and the dialog stays for another try');
  check(!(await api('GetCoreBackupStatus')).pending_restore, '…with nothing staged');
  expected = null;
  await frame('flow-restore-wrong-password');
  await proving.locator('input[type=password]').fill('vigil-admin-pw');
  await stage.click();
  await proving.waitFor({ state: 'detached', timeout: 10000 });
  check(!!(await toastSays('Restart Core to finish the restore')), 'staged with the password: said in a toast');
  check(
    !!(await until(async () => (await inPage().getByText('Restart Core to finish the restore', { exact: true }).count()) === 1, 10000)),
    'the notice says Core must restart, with Take it back',
  );
  check((await api('GetCoreBackupStatus')).pending_restore?.file === firstKey, 'Core has it staged');
  const own = region.getByRole('button', { name: /^(Restore|Staged)$/ });
  check(
    !!(await until(async () => (await reasonOf(own)) === "This backup replaces the database at Core's next start", 5000)),
    `the staged backup's own Restore says why it is unavailable (${await reasonOf(own)})`,
  );
  await rows.nth(1).click();
  const other7 = inPage()
    .getByRole('region', { name: /^The backup of/ })
    .getByRole('button', { name: 'Restore', exact: true });
  await other7.waitFor({ timeout: 5000 });
  check((await other7.getAttribute('aria-disabled')) === 'true', 'another Restore is unavailable while one waits');
  check(/take it back first/.test(await reasonOf(other7)), `…and says why (${await reasonOf(other7)})`);
  await shootAll('pending', { query: `?item=${encodeURIComponent(secondKey)}` });
  await go(page);
  await button('Take it back').click();
  check(!!(await toastSays('The restore is taken back')), 'Take it back: said in a toast');
  check(
    !!(await until(async () => (await inPage().getByText('Restart Core to finish the restore', { exact: true }).count()) === 0, 8000)),
    '…and the notice goes',
  );
  check(!(await api('GetCoreBackupStatus')).pending_restore, '…and Core has nothing staged');

  // ---------------------------------------------------------------- 8 Create a new key
  console.log('8 Create a new key');
  await go(page);
  const before8 = (await api('GetBackupKey')).key.fingerprint;
  await button('Create a new key').click();
  await prove();
  await ask.waitFor({ timeout: 5000 });
  check(
    (await ask.innerText()).includes(`The key ${before8} stays on Core's host`),
    'Create a new key asks first, and says the old key stays',
  );
  await ask.getByRole('button', { name: 'Keep the current key', exact: true }).click();
  await ask.waitFor({ state: 'detached', timeout: 5000 });
  check((await api('GetBackupKey')).key.fingerprint === before8, 'Keep the current key: nothing changes');
  await button('Create a new key').click();
  await prove();
  await ask.waitFor({ timeout: 5000 });
  await confirmAsk('Create a new key');
  const shown8 = page.getByRole('dialog').filter({ hasText: 'Your backup key' });
  await shown8.waitFor({ timeout: 8000 });
  const after8 = (await api('GetBackupKey')).key.fingerprint;
  check(after8 !== before8 && (await shown8.innerText()).includes(after8), `the new key is shown once (${after8})`);
  await shown8.getByRole('checkbox').click();
  await button('Done', shown8).click();
  await shown8.waitFor({ state: 'detached', timeout: 5000 });
  check((await card('Encryption').innerText()).includes(before8), 'the key before is kept for the older backups');
  await shootAll('key-taken');

  // ---------------------------------------------------------------- 9 the language live, and someone not an admin
  console.log('9 the language live; not an admin');
  await go(page);
  for (const [radio, title, heading] of [
    ['Deutsch', 'Backups', 'Auf der Disk von Core'],
    ['English', 'Backups', "On Core's disk"],
  ]) {
    await page.locator('aside, [data-slot=page-shell]').locator('[data-slot=popover-trigger]').filter({ hasText: 'admin' }).first().click();
    await page.waitForTimeout(600);
    await page.getByRole('radio', { name: radio }).click();
    await page.waitForTimeout(1200);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(600);
    const h1 = (await inPage().locator('h1').first().innerText()).trim();
    check(
      h1.startsWith(title) && (await inPage().getByText(heading, { exact: true }).count()) >= 1,
      `switched live to ${radio}: ${heading}`,
    );
  }
  await api('SetUserLanguage', { language: 'en' });
  const viewer = `${PREFIX}-viewer`;
  await api('CreateLocalUser', { username: viewer, password: 'Night-watch-42-long' }).catch(() => {});
  const { ctx: vctx, page: vpage } = await open({ user: viewer, password: 'Night-watch-42-long', who: 'viewer' });
  await go(vpage);
  check((await vpage.locator(PAGE).getByText('Only admins can see this').count()) === 1, 'not an admin: told it is for admins');
  check((await vpage.locator(PAGE).getByRole('button', { name: 'Back up now' }).count()) === 0, 'not an admin: nothing to press');
  await vpage.screenshot({ path: join(out, 'flow-not-admin-en-light-1440.png'), fullPage: true });
  await vctx.close();
  const users = await api('ListUsers');
  const v = (users.users ?? users).find((u) => u.username === viewer);
  if (v) await api('DeleteUser', { user: v.id, force: true }).catch((e) => console.log(`  (left ${viewer}: ${e.message})`));

  // ---------------------------------------------------------------- 10 Core not answering
  console.log('10 Core not answering');
  const down = (p) => p.route('**/api/v1/ListCoreBackups', (r) => r.abort('connectionrefused'));
  expected = /ListCoreBackups|ERR_CONNECTION_REFUSED/;
  await down(page);
  await go(page);
  const list10 = card("On Core's disk");
  check((await list10.getByRole('button', { name: 'Try again' }).count()) === 1, 'the list says it could not be read, with Try again');
  check(!/None yet/.test(await list10.innerText()), '…never "none yet"');
  await shootAll('core-down', { before: down });
  for (const { page: p } of Object.values(shooters)) await p.unroute('**/api/v1/ListCoreBackups');
  await page.unroute('**/api/v1/ListCoreBackups');
  await list10.getByRole('button', { name: 'Try again' }).click();
  check(!!(await until(async () => (await rowCount()) > 0, 10000)), 'Try again: the backups are back');
  expected = null;

  // ---------------------------------------------------------------- 11 the secrets password
  console.log('11 the secrets password');
  if (!secretsSet) {
    await api('SetSecretsPassword', { password: SECRETS_PW });
    secretsSet = true;
  }
  await page.evaluate(() => fetch('/api/v1/LockSecrets', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }));
  await go(page);
  await button('Add a key').click();
  const unlock = page.getByRole('dialog').filter({ hasText: 'Show secrets' });
  check(!!(await until(async () => (await unlock.count()) === 1, 5000)), 'Add a key asks for the secrets password first');
  await frame('flow-secrets-password');
  check(await prove(), '…and goes on once it is given');
  const add11 = page.getByRole('dialog').filter({ hasText: 'Add a backup key' });
  check(!!(await until(async () => (await add11.count()) === 1, 5000)), 'the Add a backup key dialog opens after it');
  await button('Cancel', add11).click();
  await page.evaluate(() => fetch('/api/v1/LockSecrets', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }));
  await go(page);
  await sw.click();
  check(!!(await until(async () => (await unlock.count()) === 1, 5000)), 'turning encryption off asks for it too');
  await unlock.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.waitForTimeout(600);
  check((await api('GetBackupKey')).encrypt === true, 'cancelled: encryption stays on');
  await sw.click();
  await prove();
  check(!!(await toastSays('New backups are not encrypted')), 'given: it goes off');
  await sw.click();
  check(!!(await toastSays('New backups are encrypted')), 'and on again');
}

// ---------------------------------------------------------------- the end
await browser.close();
const CALLS = S3
  ? ['ListCoreBackups', 'GetCoreBackupStatus', 'GetBackupKey', 'BackupCoreDatabase', 'ListActivity']
  : [
      'ListCoreBackups',
      'GetCoreBackupStatus',
      'GetBackupKey',
      'BackupCoreDatabase',
      'RestoreCoreDatabase',
      'CancelRestoreCoreDatabase',
      'ShowBackupKey',
      'RotateBackupKey',
      'AddBackupKey',
      'UpdateBackupEncryption',
      'ListActivity',
      'GetActivityCounts',
      'UnlockSecrets',
    ];
const missing = CALLS.filter((x) => !called.has(x) && !notReached.has(x));
check(!missing.length, `the page made every call it is for (${missing.length ? `missing ${missing.join(', ')}` : CALLS.length})`);
check(errors.length === 0, `no console errors or failed requests (${[...new Set(errors)].slice(0, 6).join(' | ')})`);
writeFileSync(join(out, 'calls.txt'), [...called].sort().join('\n') + '\n');
console.log(`frames in ${out}`);
console.log(failures.length ? `\n${failures.length} failed` : '\nall passed');
process.exit(failures.length ? 1 : 0);
