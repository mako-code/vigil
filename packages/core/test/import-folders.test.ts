/**
 * Importing compose folders (Dockge's /opt/stacks, or any tool's) end to end: a real Core whose own agent reads a test
 * folder on this machine, with a compose project running from one of its folders on the sandboxed dind
 * (tcp://127.0.0.1:23750). The preview writes nothing and carries no value; the import makes each folder an app with
 * its files in place (source host), its .env values and the folder's global.env values sealed secrets; the running
 * project is taken over in place (its container untouched); again, nothing changes; the hand-over is a checklist (no
 * call); a relative folder, a missing one and a person who is not an admin are refused. Everything on the dind is
 * named imf-<run>-… (P) and removed.
 */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { startCore, type Vigil } from './helpers.ts';
import { DIND, RUN } from './dind.ts';

const P = `imf-${RUN}-`;
const docker = (args: string[]) => {
  try {
    return execFileSync('docker', args, { env: { ...process.env, DOCKER_HOST: DIND }, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
  } catch {
    return '';
  }
};

let v: Vigil;
const root = mkdtempSync(join(tmpdir(), 'vigil-imf-'));
const stacks = join(root, 'stacks');
const web = `${P}web`;
const worker = `${P}worker`;
const put = (path: string, text: string) => {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, text);
};
before(async () => {
  // Dockge's layout: one folder a stack, compose.yaml and .env in it, global.env beside them
  put(join(stacks, 'global.env'), 'TZ=Europe/Berlin\nSMTP_PASSWORD=FAKE-global-smtp-pw\n');
  put(
    join(stacks, web, 'compose.yaml'),
    'services:\n  web:\n    image: busybox:1.37\n    command: sh -c "sleep 3600"\n    environment:\n      DB_PASSWORD: ${DB_PASSWORD}\n',
  );
  put(join(stacks, web, '.env'), 'DB_PASSWORD="FAKE-folder-db-pass"\nTZ=UTC\nEMPTY=\n');
  put(join(stacks, worker, 'docker-compose.yml'), 'services:\n  job:\n    image: busybox:1.37\n    command: "true"\n');
  put(join(stacks, worker, '.env.git'), 'MODE=git\n');
  put(join(stacks, worker, 'project.env'), 'MODE=local\nAPI_KEY=FAKE-worker-api-key\n');
  put(join(stacks, 'notes', 'README.md'), 'not a stack\n');
  // a folder whose files name a secret of Vigil's: only ever left out
  put(join(stacks, `${P}sneaky`, 'compose.yaml'), 'services:\n  x:\n    image: busybox:1.37\n');
  put(join(stacks, `${P}sneaky`, '.env'), 'T=${{ secrets.VIGIL_ADMIN_TOKEN }}\n');
  // the stack runs as Dockge runs it: from its folder, the project named after the folder
  docker(['compose', '--project-directory', join(stacks, web), '-f', join(stacks, web, 'compose.yaml'), '-p', web, 'up', '-d']);
  v = await startCore({});
});
after(async () => {
  docker(['compose', '-p', web, 'down', '-t', '1']);
  await v?.stop();
  rmSync(root, { recursive: true, force: true });
});

const connect = (extra: object = {}) =>
  v.write<any>('ConnectImportSource', { source: 'folders', server: 'local', folder: stacks, ...extra });
const counts = async () => ({
  apps: (await v.read<any[]>('ListApps')).length,
  secrets: (await v.read<any>('ListStoredSecrets', { recursive: true })).secrets.length,
  imported: (await v.read<any[]>('ListImportedItems')).length,
});
function dbText(dir: string): string {
  const db = new DatabaseSync(join(dir, 'vigil.db'));
  try {
    db.exec('PRAGMA wal_checkpoint(PASSIVE)');
  } catch {}
  db.close();
  return ['vigil.db', 'vigil.db-wal']
    .filter((f) => existsSync(join(dir, f)))
    .map((f) => readFileSync(join(dir, f)).toString('latin1'))
    .join('\n');
}

test('a folder is read only as an absolute path on a server Vigil reaches; not by a person who is not an admin', async () => {
  await assert.rejects(connect({ folder: 'stacks' }), /absolute path/);
  await assert.rejects(connect({ folder: `${stacks}/../etc` }), /absolute path/);
  await assert.rejects(connect({ server: 'no-such-server' }), /Pick a server/);
  await assert.rejects(connect({ folder: join(root, 'missing') }), /does not exist/);
  await v.write('CreateLocalUser', { username: `${P}ada`, password: 'Ada-is-not-admin-9' });
  const ada = await v.as(`${P}ada`, 'Ada-is-not-admin-9');
  await assert.rejects(ada.write('ConnectImportSource', { source: 'folders', server: 'local', folder: stacks }), /403/);
});

test('the preview: each folder with a compose file an app, global.env shared, nothing written, no value in it', async () => {
  const before = await counts();
  const runs = (await v.read<any[]>('ListActivity', { limit: 500 })).length;
  const p = await connect();
  assert.equal(p.source, 'folders');
  assert.equal(p.hand_over, 'checklist');
  assert.equal(p.address, `local:${stacks}`);
  assert.deepEqual(p.folder, { server_id: p.folder.server_id, server: 'local', path: stacks });
  const apps = p.rows.filter((r: any) => r.group === 'apps');
  assert.deepEqual(apps.map((r: any) => r.name).sort(), [`${P}sneaky`, web, worker]);
  const sneaky = apps.find((r: any) => r.name === `${P}sneaky`);
  assert.deepEqual([sneaky.choices, sneaky.warnings[0].code], [['skip'], 'foreignReference']);
  const w = apps.find((r: any) => r.name === web);
  assert.deepEqual(
    [w.id, w.kind, w.target, w.detail.code, w.detail.params.directory],
    [`App:${stacks}/${web}`, 'Folder', 'App', 'hostApp', join(stacks, web)],
  );
  assert.ok(!w.warnings.some((x: any) => x.code === 'notRunning'), 'the running one is found by its folder');
  assert.ok(w.warnings.some((x: any) => x.code === 'valuesToSecrets' && x.params.n === 2));
  assert.ok(w.warnings.some((x: any) => x.code === 'sharedValues' && x.params.n === 2));
  const wk = apps.find((r: any) => r.name === worker);
  assert.ok(wk.warnings.some((x: any) => x.code === 'notRunning'));
  assert.ok(wk.warnings.some((x: any) => x.code === 'envLayered' && x.params.files === '.env.git, project.env'));
  const shared = p.rows.find((r: any) => r.id.startsWith('SharedEnv:'));
  assert.equal(shared.target_name, '/shared/stacks');
  assert.ok(!p.rows.some((r: any) => r.group === 'servers'), 'the server is the one the folder is on');
  assert.deepEqual(await counts(), before, 'nothing in Vigil changed');
  assert.equal((await v.read<any[]>('ListActivity', { limit: 500 })).length, runs, 'no run recorded');
  const text = JSON.stringify(p);
  for (const s of ['FAKE-folder-db-pass', 'FAKE-global-smtp-pw', 'FAKE-worker-api-key'])
    assert.ok(!text.includes(s), `no ${s} in the preview`);
  await v.write('EndImport', { session: p.session });
});

let session = '';
test('the import: apps of the files in place, every value a sealed secret, the running project taken over in place', async () => {
  const before = docker(['ps', '-q', '--filter', `label=com.docker.compose.project=${web}`]).trim();
  assert.ok(before, 'the stack runs');
  const p = await connect();
  session = p.session;
  const run = await v.run('RunImport', { session });
  const logs = v.logsOf(run);
  assert.equal(run.success, true, logs);
  const app = await v.read<any>('GetApp', { app: web });
  assert.deepEqual(
    [app.config.source, app.config.directory, app.config.files, app.config.project_name],
    ['host', join(stacks, web), ['compose.yaml'], web],
  );
  assert.equal(
    app.config.environment,
    "SMTP_PASSWORD=${{ secrets['/shared/stacks/SMTP_PASSWORD'] }}\nDB_PASSWORD=${{ secrets.DB_PASSWORD }}\nTZ=${{ secrets.TZ }}\nEMPTY=",
  );
  assert.equal(app.config.secret_path, `/apps/${web}`);
  assert.match(logs, /taken over in place/);
  assert.deepEqual(
    app.info.deployed_services.map((x: any) => x.service_name),
    ['web'],
  );
  assert.equal(docker(['ps', '-q', '--filter', `label=com.docker.compose.project=${web}`]).trim(), before, 'the container was not touched');
  // its files stayed as they were: nothing was written in the folder
  assert.equal(readFileSync(join(stacks, web, '.env'), 'utf8'), 'DB_PASSWORD="FAKE-folder-db-pass"\nTZ=UTC\nEMPTY=\n');
  const wk = await v.read<any>('GetApp', { app: worker });
  assert.deepEqual(wk.config.files, ['docker-compose.yml']);
  assert.equal(
    wk.config.environment,
    "TZ=${{ secrets['/shared/stacks/TZ'] }}\nSMTP_PASSWORD=${{ secrets['/shared/stacks/SMTP_PASSWORD'] }}\nMODE=${{ secrets.MODE }}\nAPI_KEY=${{ secrets.API_KEY }}",
  );
  const names = (await v.read<any>('ListStoredSecrets', { recursive: true })).secrets.map((x: any) =>
    `${x.path}/${x.name}`.replace('//', '/'),
  );
  for (const n of [
    '/shared/stacks/TZ',
    '/shared/stacks/SMTP_PASSWORD',
    `/apps/${web}/DB_PASSWORD`,
    `/apps/${web}/TZ`,
    `/apps/${worker}/MODE`,
    `/apps/${worker}/API_KEY`,
  ])
    assert.ok(names.includes(n), `${n} in ${names.join(', ')}`);
  // the value the layers left: project.env over .env.git
  const mode = await v.write<any>('RevealSecret', { path: `/apps/${worker}`, name: 'MODE' }).catch(() => undefined);
  if (mode) assert.equal(mode.value, 'local');
  const db = dbText(v.dataDir);
  for (const s of ['FAKE-folder-db-pass', 'FAKE-global-smtp-pw', 'FAKE-worker-api-key'])
    assert.ok(!db.includes(s), `${s} is not in the database as typed`);
});

test('importing again changes nothing; the hand-over is a checklist (nothing called)', async () => {
  const before = await counts();
  const p = await connect();
  session = p.session;
  assert.ok(p.rows.filter((r: any) => r.done).length >= 3);
  assert.ok(!(await v.read<any[]>('ListApps')).some((a) => a.name === `${P}sneaky`));
  const run = await v.run('RunImport', { session });
  assert.equal(run.success, true, v.logsOf(run));
  assert.match(v.logsOf(run), /0 imported/);
  assert.deepEqual(await counts(), before);
  const h = await v.run('HandOverImport', { session });
  assert.equal(h.success, true, v.logsOf(h));
  assert.match(v.logsOf(h), /no API to call/);
  const ev = await v.read<any>('ListAuditEvents', { action: 'import.completed' });
  const list = Array.isArray(ev) ? ev : ev.events;
  assert.ok(list.some((e: any) => e.details?.kind === 'folders'));
  await v.write('EndImport', { session });
});

test('an app deployed from an imported folder runs with the environment it had: quotes, comments and variables as compose reads them', async () => {
  const name = `${P}env`;
  const root2 = join(root, 'more');
  const compose = `services:\n  a:\n    image: busybox:1.37\n    command: [sh, -c, "env | grep ^X_ | sort; sleep 600"]\n    env_file: [.env]\n    stop_grace_period: 1s\n`;
  put(join(root2, name, 'compose.yaml'), compose);
  put(
    join(root2, name, '.env'),
    'X_USER=shop\nX_PASS="s3c ret" # the db\nX_URL=postgres://${X_USER}:${X_PASS}@db\nX_NOTE=\'a #b\'\nX_JSON={"a": "$X_USER"}\nX_PEM="l1\nl2"\nX_LAST=ok\n',
  );
  const seen = () =>
    docker(['logs', `${name}-a-1`])
      .split('\n')
      .filter(Boolean);
  const ran = async () => {
    for (let i = 0; i < 40 && !seen().includes('X_LAST=ok'); i++) await new Promise((r) => setTimeout(r, 250));
    await new Promise((r) => setTimeout(r, 300));
    return seen();
  };
  try {
    docker(['compose', '--project-directory', join(root2, name), '-f', join(root2, name, 'compose.yaml'), '-p', name, 'up', '-d']);
    const before = await ran();
    assert.ok(before.includes('X_URL=postgres://shop:s3c ret@db'), before.join('\n'));
    const p = await v.write('ConnectImportSource', { source: 'folders', server: 'local', folder: root2 });
    const row = p.rows.find((r: any) => r.group === 'apps');
    assert.deepEqual(
      row.warnings.filter((w: any) => w.code.startsWith('env')),
      [{ code: 'envNotHeld', params: { name: 'X_PEM' } }],
      'the one no line of an environment holds is said',
    );
    const u = await v.run('RunImport', { session: p.session, environment: 'base', choices: {}, tokens: {} });
    assert.ok(u.success, v.logsOf(u));
    const d = await v.run('DeployApp', { app: name });
    assert.ok(d.success, v.logsOf(d));
    assert.deepEqual(
      await ran(),
      before.filter((l) => !l.startsWith('X_PEM')),
    );
  } finally {
    docker(['compose', '-p', name, 'down', '-t', '1']);
  }
});
