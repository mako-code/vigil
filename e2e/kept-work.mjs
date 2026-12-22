// What a person typed, pasted or was reading is never lost or changed under them. A temporary Core with no agent: what
// an agent would answer (an app's files, a terminal, a log) is answered in the browser.
//   node e2e/kept-work.mjs [--webkit|--both]        after the web build (or VIGIL_WEB_DIR=<a build>); SHOTS=<folder> for frames
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { parse } from 'yaml';
import { checkInBrowsers } from './browser-core.mjs';
import { signInPage } from './sign-in-form.mjs';

const PW = 'lantern-harbor-7731';
const PEM = '-----BEGIN PRIVATE KEY-----\nMIIabc+/def\nghijkl==\n-----END PRIVATE KEY-----\n';
const HIDDEN = 'input[type=password]';

/** a paste as the browser hands it over (the clipboard itself needs a permission WebKit does not give) */
const paste = (field, text) =>
  field.evaluate((el, text) => {
    el.focus();
    const data = new DataTransfer();
    data.setData('text/plain', text);
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, text);
const until = async (what, ok, ms = 8000) => {
  for (const end = Date.now() + ms; ; await new Promise((r) => setTimeout(r, 100))) {
    const got = await ok();
    if (got) return got;
    assert.ok(Date.now() < end, what);
  }
};

await checkInBrowsers({ env: { VIGIL_LOCAL_AGENT: 'false' }, admin: ['admin', PW] }, async ({ browser, core, shots }) => {
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
  const server = await core.write('CreateServer', { name: 'box', config: { address: 'ws://127.0.0.1:1' } });
  const compose = 'services:\n  web:\n    image: busybox:1.37\n';
  const open = async (user = 'admin', o = {}) => {
    const ctx = await browser.newContext({
      serviceWorkers: 'block',
      reducedMotion: 'reduce',
      viewport: { width: 1440, height: 900 },
      ...o,
    });
    const page = await ctx.newPage();
    page.setDefaultTimeout(10_000);
    page.on('dialog', (d) => void d.accept());
    await page.goto(core.url);
    await signInPage(page, user, PW);
    return page;
  };
  const visit = async (page, path) => {
    await page.goto(core.url + path);
    await page.locator('h1').first().waitFor();
  };
  const shot = (page, name) => (shots ? page.screenshot({ path: join(shots, `${name}.png`) }) : undefined);
  const bar = (page) => page.locator('[data-slot=save-bar]');
  const slow = (page, call, ms = 500) =>
    page.route(`**/api/v1/${call}`, async (r) => {
      await new Promise((z) => setTimeout(z, ms));
      await r.continue();
    });
  const check = async (name, run) => {
    try {
      await run();
    } catch (e) {
      throw new Error(name, { cause: e });
    }
    console.log('ok', name);
  };
  const page = await open();

  // ---------------------------------------------------------------- an app's environment
  const environment = `# ask ops before changing\nDB_HOST=db.internal\n\nTLS_KEY="${PEM.trim()}"\nMODE=blue # or green\n`;
  const app = await core.write('CreateApp', { name: 'kept-app', config: { server_id: server.id, compose, environment } });
  const config = async (id = app.id) => (await core.read('GetApp', { app: id })).config;
  const kv = (field, at = -1) => page.locator(`[data-kv-field=${field}]`).nth(at);

  await check('one variable changed leaves every other line as it was written', async () => {
    await visit(page, `/apps/${app.id}?tab=environment`);
    await kv('value').fill('green');
    await page.keyboard.press(`${mod}+s`);
    await until('saved', async () => (await config()).environment.includes('green'));
    assert.equal((await config()).environment, environment.replace('MODE=blue', 'MODE=green'));
  });

  await check('a key pasted as a variable is one value, hidden, and saved whole', async () => {
    await page.getByRole('button', { name: 'Add variable' }).click();
    await kv('key').fill('SSH_KEY');
    await paste(kv('value'), PEM);
    const row = page.locator('[data-kv-row]').last();
    await row.locator('[data-value-lines="4"]').waitFor();
    assert.equal(await row.locator(HIDDEN).count(), 1);
    await shot(page, 'env-key');
    await page.keyboard.press(`${mod}+s`);
    await until('saved', async () => (await config()).environment.includes('SSH_KEY'));
    assert.ok((await config()).environment.endsWith(`SSH_KEY="${PEM}"\n`));
    // several KEY=value lines are still a row each
    await page.getByRole('button', { name: 'Add variable' }).click();
    const n = await page.locator('[data-kv-row]').count();
    await paste(kv('key'), 'A=1\n# two\nB="x y"');
    assert.equal(await page.locator('[data-kv-row]').count(), n + 1);
    await bar(page).getByRole('button', { name: 'Discard' }).click();
  });

  await check('words typed while a save is under way stay, with Save offered and no conflict', async () => {
    await slow(page, 'UpdateApp');
    await kv('value', 0).fill('one');
    await page.keyboard.press(`${mod}+s`);
    await kv('value', 0).pressSequentially('two', { delay: 40 });
    await until('saved', async () => (await config()).environment.includes('DB_HOST=one\n'));
    await bar(page).getByText('1 change not saved').waitFor();
    assert.equal(await kv('value', 0).inputValue(), 'onetwo');
    // someone else's change is still asked about, by what it is
    await core.write('UpdateApp', { app: app.id, config: { environment: 'DB_HOST=theirs' } });
    await bar(page).getByRole('button', { name: 'Take the saved version' }).click();
    assert.equal(await kv('value', 0).inputValue(), 'theirs');
    await page.unroute('**/api/v1/UpdateApp');
  });

  await check('a variable or a file with no name is said and holds the save', async () => {
    await kv('key', 0).fill('1 bad');
    await bar(page).getByText('1 row needs a fix first').first().waitFor();
    await page.keyboard.press(`${mod}+s`);
    await kv('key', 0).fill('DB_HOST');
    await page.getByRole('button', { name: 'Add an env file' }).click();
    await bar(page).getByText('Name the file, or remove the row').first().waitFor();
    await shot(page, 'env-file-hold');
    await page.keyboard.press(`${mod}+s`);
    await page.waitForTimeout(400);
    assert.deepEqual([(await config()).environment, (await config()).env_files], ['DB_HOST=theirs', []]);
    await bar(page).getByRole('button', { name: 'Discard' }).click();
  });

  // ---------------------------------------------------------------- compose files on the server
  await check('a file on the server: typed words survive its save, and it is compared with itself', async () => {
    const files = { 'compose.yaml': compose, 'extra.yaml': 'services: {}\n' };
    const host = await core.write('CreateApp', {
      name: 'kept-host',
      config: { server_id: server.id, source: 'host', directory: '/srv/kept', files: Object.keys(files) },
    });
    await page.route('**/api/v1/GetApp', async (r) => {
      const res = await r.fetch();
      const json = await res.json();
      json.info = {
        ...json.info,
        repo_files: Object.entries(files).map(([path, contents]) => ({ path, contents })),
        deployed_files: [{ path: 'compose.yaml', contents: compose }],
        last_deployed_at: Date.now(),
      };
      await r.fulfill({ response: res, json });
    });
    await page.route('**/api/v1/WriteAppFile', async (r) => {
      const p = r.request().postDataJSON();
      await new Promise((z) => setTimeout(z, 500));
      files[p.file_path] = p.contents;
      await r.fulfill({ json: {} });
    });
    await visit(page, `/apps/${host.id}?tab=compose`);
    await page.getByRole('radio', { name: 'extra.yaml' }).or(page.locator('[data-slot^=segmented] >> text=extra.yaml')).first().click();
    const text = page.locator('.cm-content');
    await text.click();
    await page.keyboard.press(`${mod}+End`);
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End');
    await page.keyboard.type('# saved');
    await page.keyboard.press(`${mod}+s`);
    await page.keyboard.type(' and more', { delay: 25 });
    await until('written', () => files['extra.yaml'].endsWith('# saved'));
    await bar(page).getByText('1 change not saved').waitFor();
    assert.match(await text.innerText(), /# saved and more/);
    await page.getByRole('button', { name: 'Compare with the deployed version' }).click();
    const before = page.locator('.cm-merge-a .cm-content');
    await before.waitFor();
    assert.equal((await before.innerText()).trim(), '');
    await page.unroute('**/api/v1/GetApp');
    await page.unroute('**/api/v1/WriteAppFile');
  });

  await check('another of a blueprint’s files asks before what was typed in this one goes', async () => {
    const bp = await core.write('CreateBlueprint', { name: 'kept-blueprint', config: { repo: 'a/b', git_provider: '127.0.0.1:1' } });
    const files = ['one.yaml', 'two.yaml'].map((path) => ({ path, contents: `# ${path}\n` }));
    await page.route('**/api/v1/GetBlueprintFiles', (r) => r.fulfill({ json: { files, errors: [] } }));
    await visit(page, `/blueprints/${bp.id}?tab=files`);
    await page.getByRole('button', { name: 'Edit and commit' }).click();
    await page.locator('.cm-content').click();
    await page.keyboard.type('typed ');
    await page.getByRole('tab', { name: /two\.yaml/ }).click();
    await page.getByRole('button', { name: 'Keep editing' }).click();
    assert.match(await page.locator('.cm-content').innerText(), /typed/);
    await page.unroute('**/api/v1/GetBlueprintFiles');
  });

  // ---------------------------------------------------------------- secrets
  const stored = async (name) => (await core.read('ListStoredSecrets', {})).secrets.find((s) => s.name === name);
  const value = async (name) => {
    const r = await core.write('RevealSecret', { id: (await stored(name)).id, env: 'base' });
    return typeof r === 'string' ? r : r.value;
  };
  await check('a key pasted into New secret and Set value is stored with its lines', async () => {
    await visit(page, '/secrets');
    await page.getByRole('button', { name: 'New secret' }).first().click();
    const form = page.locator('[data-new-secret-dialog]');
    await form.getByLabel('Name', { exact: true }).fill('KEPT_KEY');
    const base = form.locator('[data-env-value=base]');
    await paste(base.locator('input'), PEM);
    await base.locator('[data-value-lines="4"]').waitFor();
    assert.equal(await base.locator(HIDDEN).count(), 1);
    await shot(page, 'new-secret-key');
    // shown, it is the text itself; and one line's own end is no part of it
    await base.getByRole('button', { name: 'Show the value' }).click();
    assert.equal(await base.locator('textarea').first().inputValue(), PEM);
    await form.locator('[data-make-secret]').click();
    await until('stored', () => stored('KEPT_KEY'));
    assert.equal(await value('KEPT_KEY'), PEM);
    await visit(page, `/secrets/s/${(await stored('KEPT_KEY')).id}`);
    await page.locator('[data-change=base]').click();
    const field = page.locator('[data-new-value]');
    assert.equal(await field.getAttribute('type'), 'password');
    await paste(field, 'token-1\n');
    await page.locator('[data-save-value]').click();
    await until('set', async () => (await value('KEPT_KEY')) === 'token-1');
  });

  await check('an export in YAML reads back to the values', async () => {
    const values = { KEPT_AT: '@dmin', KEPT_COLON: 'a:', KEPT_DATE: '2026-12-22', KEPT_ON: 'on', KEPT_PLAIN: 'info' };
    for (const [name, v] of Object.entries(values)) await core.write('CreateSecret', { path: '/', name, value: v, is_secret: false });
    await visit(page, '/secrets');
    await page.getByPlaceholder('Find a name').fill('KEPT_');
    await page.locator('main thead [role=checkbox]').first().click();
    await page
      .getByRole('button', { name: /^Export/ })
      .first()
      .click();
    const d = page.locator('[data-export-dialog]');
    await d.getByText('YAML', { exact: true }).click();
    await d.locator('[data-export-make]').click();
    assert.deepEqual(parse(await d.locator('[data-exported]').textContent()), { ...values, KEPT_KEY: 'token-1' });
    await page.keyboard.press('Escape');
  });

  // ---------------------------------------------------------------- lists and what someone may do
  await check('a list’s search follows its address', async () => {
    await visit(page, '/apps?q=kept-host');
    assert.equal(await page.locator('main tbody tr').count(), 1);
    await page.locator('a[href="/apps"]').first().click();
    await until('all shown', async () => (await page.locator('main tbody tr').count()) === 2);
    assert.equal(await page.getByRole('searchbox').first().inputValue(), '');
  });
  await check('the compose check is offered only to who may run it', async () => {
    await visit(page, `/apps/${app.id}?tab=compose`);
    await page.getByRole('button', { name: 'Check', exact: true }).waitFor();
    const u = await core.write('CreateLocalUser', { username: 'kept-manager', password: PW });
    const to = { user_target: { type: 'User', id: u.id }, resource_target: { type: 'App', id: app.id } };
    await core.write('GrantOnResource', { ...to, permission: { level: 'Manage', specific: [] } });
    const theirs = await open('kept-manager');
    await visit(theirs, `/apps/${app.id}?tab=compose`);
    await theirs.locator('.cm-content').waitFor();
    assert.equal(await theirs.getByRole('button', { name: 'Check', exact: true }).count(), 0);
    await theirs.context().close();
  });

  // ---------------------------------------------------------------- gone, or signed out, under an open page
  const steps = async (name, on = page) => {
    const w = await core.write('CreateWorkflow', { name, config: { steps: [] } });
    await visit(on, `/workflows/${w.id}?tab=steps`);
    await on.getByRole('button', { name: 'Add a call' }).click();
    await on.getByLabel('Step name').fill('typed for an hour');
    return w;
  };
  await check('deleted by someone else: the page says so, and what was typed can be copied', async () => {
    const w = await steps('kept-gone');
    await core.write('DeleteWorkflow', { workflow: w.id });
    const notice = page.locator('[data-deleted-notice]');
    await notice.getByText('admin deleted kept-gone').waitFor();
    assert.equal(await page.getByLabel('Step name').inputValue(), 'typed for an hour');
    assert.equal(await page.getByRole('button', { name: /^(Run|Save)$/ }).count(), 0);
    await notice.getByRole('button', { name: 'Copy what you typed' }).waitFor();
    await shot(page, 'deleted');
    await notice.locator('a').click();
    await page.getByRole('button', { name: 'Leave without saving' }).click();
    await page.waitForURL('**/workflows');
    assert.equal(await notice.count(), 0);
  });
  await check('your own delete says nothing of it, and a channel’s goes to the channels', async () => {
    const c = await core.write('CreateNotificationChannel', { name: 'kept-channel', config: {} });
    await visit(page, `/alerts/channels/${c.id}`);
    await page.getByRole('button', { name: 'More' }).click();
    await page.getByRole('menuitem', { name: /^Delete/ }).click();
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: /^Delete/ })
      .click();
    await page.waitForURL('**/alerts?tab=channels');
    assert.equal(await page.locator('[data-deleted-notice]').count(), 0);
  });
  await check('a session that ends asks for the sign-in over the page; the same person goes on, another starts anew', async () => {
    const person = await core.write('CreateLocalUser', { username: 'kept-root', password: PW });
    await core.write('UpdateUserAdmin', { user: person.id, admin: true });
    const mine = await open('kept-root');
    const w = await steps('kept-session', mine);
    const over = mine.locator('[data-sign-in-over]');
    const end = async () => {
      await core.write('RevokeUserSessions', { user: person.id });
      await mine.keyboard.press(`${mod}+s`);
      await over.locator('form[data-sign-in]').waitFor();
    };
    const signIn = async (user) => {
      await over.locator('input[autocomplete^="username"]').fill(user);
      await over.locator('input[type=password]').fill(PW);
      await over.locator('[data-sign-in-go]').click();
      await over.waitFor({ state: 'detached' });
    };
    const saved = async () => (await core.read('GetWorkflow', { workflow: w.id })).config.steps.length;
    await end();
    await shot(mine, 'signed-out-over');
    // on a phone the line stands above the page's name, never over it
    await mine.setViewportSize({ width: 390, height: 844 });
    const [line, brand] = await Promise.all([
      over.locator('[role=status]').first().boundingBox(),
      over.locator('[data-sign-in-brand]').boundingBox(),
    ]);
    assert.ok(line.y + line.height <= brand.y, `${line.y + line.height} over ${brand.y}`);
    await mine.setViewportSize({ width: 1440, height: 900 });
    await signIn('kept-root');
    assert.equal(await mine.getByLabel('Step name').inputValue(), 'typed for an hour');
    await mine.keyboard.press(`${mod}+s`);
    await until('saved', async () => (await saved()) === 1);
    await mine.getByRole('button', { name: 'Add a call' }).click();
    // a session that is over again before the page goes on: it stays covered, and the sign-in starts afresh
    await end();
    await mine.evaluate(() => {
      window.uncovered = false;
      new MutationObserver(() => (window.uncovered ||= !document.querySelector('[data-sign-in-over]'))).observe(document.body, {
        childList: true,
      });
    });
    const nobody = (r) => r.fulfill({ json: { user: null } });
    await mine.route('**/auth/me', nobody);
    await over.locator('input[autocomplete^="username"]').fill('kept-root');
    await over.locator('input[type=password]').fill(PW);
    const answered = mine.waitForResponse('**/auth/me');
    await over.locator('[data-sign-in-go]').click();
    await answered;
    await until('afresh', async () => (await over.locator('input[type=password]').inputValue()) === '');
    assert.equal(await mine.evaluate(() => window.uncovered), false);
    await mine.unroute('**/auth/me', nobody);
    await signIn('kept-root');
    await end();
    await signIn('admin');
    await mine.getByLabel('Step name').first().waitFor();
    assert.equal(await mine.getByLabel('Step name').count(), 1);
    await mine.context().close();
    // a secret looked at goes from the page the moment the session is over, not only from sight
    const looking = await open('kept-root');
    await core.write('SetSecrets', { changes: [{ name: 'KEPT_SHOWN', value: 'kept-secret-value' }] });
    const { id } = await core.read('GetSecret', { name: 'KEPT_SHOWN' });
    await visit(looking, `/secrets/s/${id}`);
    await looking.locator('[data-reveal]').first().click();
    await looking.locator('[data-shown]').first().waitFor();
    await until('shown', async () => (await looking.locator('body').innerText()).includes('kept-secret-value'));
    await core.write('RevokeUserSessions', { user: person.id });
    // (nobody touches the page: the socket that Core closed is what tells it)
    await looking.locator('[data-sign-in-over]').waitFor();
    await until('gone', async () => !(await looking.content()).includes('kept-secret-value'));
    await looking.context().close();
    // one's own sign-out goes to the sign-in page, and never says that the session ended
    const leaving = await open('kept-root');
    await leaving.evaluate(() => {
      new MutationObserver(() => document.querySelector('[data-sign-in-over]') && localStorage.setItem('kept-over', '1')).observe(
        document.body,
        {
          childList: true,
          subtree: true,
        },
      );
    });
    await leaving.route('**/auth/logout', async (r) => {
      const answer = await r.fetch();
      await new Promise((f) => setTimeout(f, 1500)); // Core has closed the socket; its answer is still on the way
      await r.fulfill({ response: answer });
    });
    await leaving.getByRole('button', { name: /Your account/ }).click();
    await leaving.getByRole('button', { name: 'Sign out', exact: true }).click();
    await leaving.locator('form[data-sign-in]').waitFor();
    assert.equal(await leaving.evaluate(() => localStorage.getItem('kept-over')), null);
    await leaving.context().close();
  });

  // ---------------------------------------------------------------- streams
  const streams = await open('kept-root');
  let sock;
  let onStream = () => {};
  await streams.routeWebSocket('**/ws', (ws) => {
    const up = ws.connectToServer();
    sock = ws;
    ws.onMessage((m) => {
      const it = JSON.parse(String(m));
      if (it.t === 'stream') return onStream(it, (x) => ws.send(JSON.stringify({ id: it.id, ...x })));
      up.send(m);
    });
  });
  await check('a log that lost lines while the connection was away says where', async () => {
    const line = (n) => ({ t: 'data', d: { ts: 1_700_000_000_000 + n * 1000, text: `line ${n}`, stream: 'stdout' } });
    await streams.route('**/api/v1/ListAppServices', (r) =>
      r.fulfill({ json: [{ service: 'web', image: 'busybox:1.37', container: { name: 'kept-web-1', state: 'running', labels: {} } }] }),
    );
    let first = 1;
    onStream = (it, send) => it.kind === 'container_logs' && [0, 1, 2].forEach((i) => send(line(first + i)));
    await visit(streams, `/apps/${app.id}?tab=logs`);
    const log = streams.locator('[role=log][tabindex="0"]');
    await log.getByText('line 3').waitFor();
    // the tail read again overlaps: nothing is missing
    first = 2;
    await sock.close({ code: 1001 });
    await log.getByText('line 4').waitFor();
    assert.equal(await log.locator('[data-log-gap]').count(), 0);
    first = 90;
    await sock.close({ code: 1001 });
    await log.getByText('line 92').waitFor();
    assert.equal(await log.locator('[data-log-gap]').count(), 1);
    await shot(streams, 'log-gap');
    const order = await log.innerText();
    assert.ok(order.indexOf('line 4') < order.indexOf('missing here') && order.indexOf('missing here') < order.indexOf('line 90'), order);
  });
  await check('a terminal whose shell ended is opened again under its name', async () => {
    const session = (at) => ({
      name: 'kept',
      target: { type: 'Server', params: { server: server.id } },
      target_name: 'box',
      command: '',
      server_id: server.id,
      agent_name: 'kept',
      created_at: at,
      alive: true,
    });
    let made = [session(1)];
    const asked = [];
    await streams.route('**/api/v1/ListTerminals', (r) => r.fulfill({ json: made }));
    await streams.route('**/api/v1/CreateTerminal', (r) => {
      asked.push(r.request().postDataJSON());
      made = [session(2)];
      return r.fulfill({ json: made[0] });
    });
    const typed = [];
    onStream = (it, send) => {
      if (it.kind !== 'terminal') return;
      typed.push(it.params.v);
      send({ t: 'data', d: { data: `shell ${it.params.v}\r\n`, replay: true } });
      if (it.params.v === 1) send({ t: 'end' });
    };
    await openTerminal(streams, `/terminals/session?server=${server.id}&terminal=kept`);
    await streams.getByRole('button', { name: 'Open it again' }).click();
    await streams.getByText('Connected').first().waitFor();
    assert.deepEqual([asked[0].name, asked[0].recreate, typed.at(-1)], ['kept', 'Always', 2]);
    assert.equal(await streams.getByRole('button', { name: 'Open it again' }).count(), 0);
    // gone from its server: the same way on
    made = [];
    onStream = (it, send) => it.kind === 'terminal' && send({ t: 'end', error: 'No terminal named kept' });
    await sock.close({ code: 1001 });
    await streams.getByRole('button', { name: 'Open it again' }).waitFor();
  });
  async function openTerminal(p, path) {
    await p.goto(core.url + path);
    await p.locator('.xterm').waitFor();
  }

  // ---------------------------------------------------------------- days
  await check('Activity left open over midnight, and the day after the clocks change', async () => {
    const at = Date.parse('2026-10-26T10:00:00+01:00');
    const days = await open('kept-root', { timezoneId: 'Europe/Berlin' });
    const times = ['2026-10-26T09:00:00+01:00', '2026-10-25T12:00:00+01:00'].map((x) => Date.parse(x));
    await days.route('**/api/v1/ListActivity', async (r) => {
      const res = await r.fetch();
      const rows = (await res.json()).filter((x) => x.status === 'Complete').slice(0, 2);
      await r.fulfill({ response: res, json: rows.map((x, i) => ({ ...x, start_ts: times[i], end_ts: times[i] })) });
    });
    await days.clock.install({ time: at });
    await visit(days, '/activity');
    await days.clock.runFor(1000);
    const bands = async () => (await days.locator('main tbody td[colspan]').allInnerTexts()).map((x) => x.split(' ')[0]);
    await until('today and yesterday', async () => (await bands()).join() === 'Today,Yesterday');
    await days.clock.fastForward(15 * 3_600_000);
    await days.clock.runFor(16_000);
    await until('a day on', async () => (await bands())[0] === 'Yesterday');
    await days.context().close();
  });
});
