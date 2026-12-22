/**
 * A fresh install's defaults, and a new vault key:
 *   1 a fresh install makes its own admin with a password in <data>/initial-admin-password (0600), which works once:
 *     the first sign-in chooses a new one and the file goes; VIGIL_INIT_ADMIN_* still win; an install with people is
 *     unchanged;
 *   2 a new server's prune_images_daily is off unless it says on;
 *   3 workflows an admin set up run on their own as the visible, non-admin service user Workflows (Operate on every
 *     type, editable); a refusal says so;
 *   4 RotateVaultKey: a new key, every sealed value sealed again, the old key kept by id, nothing of the old seals left
 *     in the database or its WAL; a backup made before still opens once restored.
 * Cores here run without their local agent (no Docker is touched), each on a free port with its own data dir.
 */
import { fileURLToPath } from 'node:url';
import { DIND } from './dind.ts';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, readdirSync, readFileSync, rmSync, statSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { RUN, startCore, testDataDir, testPort } from './helpers.ts';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const P = `sd-${RUN}-`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const dirs: string[] = [];
const procs: ChildProcess[] = [];
after(() => {
  for (const p of procs) if (p.exitCode === null) p.kill('SIGKILL');
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

interface Core {
  url: string;
  out: () => string;
  stop: () => Promise<void>;
}
async function boot(dataDir: string, port: number, env: Record<string, string> = {}): Promise<Core> {
  let out = '';
  const proc = spawn(process.execPath, [join(ROOT, 'packages/core/src/main.ts')], {
    cwd: ROOT,
    env: {
      ...process.env,
      DOCKER_HOST: DIND,
      VIGIL_DATA_DIR: dataDir,
      VIGIL_PORT: String(port),
      VIGIL_BIND: '127.0.0.1',
      VIGIL_PUBLIC_URL: `http://127.0.0.1:${port}`,
      VIGIL_LOCAL_AGENT: 'false',
      VIGIL_INIT_ADMIN_USERNAME: '',
      VIGIL_INIT_ADMIN_PASSWORD: '',
      MSB_HOME: join(dataDir, 'msb'),
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  procs.push(proc);
  proc.stdout!.on('data', (d) => (out += d));
  proc.stderr!.on('data', (d) => (out += d));
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i++) {
    if (proc.exitCode !== null) throw new Error(`Core exited:\n${out}`);
    try {
      if ((await fetch(`${url}/health`)).ok) break;
    } catch {}
    if (i > 150) throw new Error(`Core did not start:\n${out}`);
    await sleep(100);
  }
  return {
    url,
    out: () => out,
    stop: async () => {
      if (proc.exitCode !== null) return;
      proc.kill('SIGTERM');
      await new Promise((r) => proc.once('exit', r));
    },
  };
}
const json = (url: string, path: string, body: unknown, cookie = '') =>
  fetch(`${url}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
  });
const cookieOf = (r: Response) => (r.headers.get('set-cookie') ?? '').split(';')[0];
async function signIn(url: string, username: string, password: string): Promise<string> {
  const r = await json(url, '/auth/login', { username, password });
  const c = cookieOf(r);
  if (!c) throw new Error(`sign-in ${r.status}: ${await r.text()}`);
  return c;
}
function client(url: string, cookie: string) {
  return async <T = any>(name: string, params: object = {}): Promise<T> => {
    const r = await json(url, `/api/v1/${name}`, params, cookie);
    const t = await r.text();
    if (!r.ok) throw Object.assign(new Error(`${name} ${r.status}: ${t}`), { status: r.status, body: t });
    return (t ? JSON.parse(t) : null) as T;
  };
}
async function until<T>(what: string, fn: () => Promise<T | undefined | false>, ms = 30_000): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error(`timed out: ${what}`);
    await sleep(300);
  }
}
const logsOf = (u: any) => (u.logs ?? []).map((l: any) => `${l.stage}: ${l.stdout}${l.stderr}`).join('\n');

// ------------------------------------------------------------------ 1 first run
test('first run: Core makes admin with a password in a 0600 file, never logged; it works once, a new one is chosen and the file goes', async () => {
  const port = testPort(0);
  const dir = testDataDir(port);
  dirs.push(dir);
  const c = await boot(dir, port);
  const file = join(dir, 'initial-admin-password');
  assert.ok(existsSync(file), c.out());
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const password = readFileSync(file, 'utf8').trim();
  assert.ok(password.length >= 32);
  assert.match(c.out(), new RegExp(`Created the admin account admin\\. Its password is in ${file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  assert.ok(!c.out().includes(password), 'the password is never in the log');

  // the sign-in page says where it is; nobody can make the first account
  const info = (await fetch(`${c.url}/auth/info`).then((r) => r.json())) as any;
  assert.equal(info.first_run, false);
  assert.deepEqual(info.initial_admin, { username: 'admin', file });
  const up = await json(c.url, '/auth/signup', { username: `${P}claimer`, password: 'claimer-password-1' });
  const upBody = (await up.json()) as any;
  assert.ok(up.status === 403 || upBody.user?.admin === false, 'a sign-up on a fresh install is never the admin');

  // the password works once: no session, a ticket to choose a new one
  const first = await json(c.url, '/auth/login', { username: 'admin', password });
  assert.equal(first.status, 200);
  assert.equal(cookieOf(first), '', 'no session with the password Core made');
  const { change_password, ticket } = (await first.json()) as any;
  assert.equal(change_password, true);
  assert.equal((await json(c.url, '/auth/initial-password', { ticket, password: 'short' })).status, 400);
  assert.equal((await json(c.url, '/auth/initial-password', { ticket, password })).status, 400, 'not the same one again');
  assert.equal((await json(c.url, '/auth/initial-password', { ticket: 'forged', password: 'sd-Kq81-own-password' })).status, 401);
  const chosen = await json(c.url, '/auth/initial-password', { ticket, password: 'sd-Kq81-own-password' });
  assert.equal(chosen.status, 200, await chosen.clone().text());
  const cookie = cookieOf(chosen);
  assert.ok(cookie);
  assert.ok(!existsSync(file), 'the file is deleted once a password is chosen');
  const me = ((await fetch(`${c.url}/auth/me`, { headers: { cookie } }).then((r) => r.json())) as any).user;
  assert.equal(me.admin, true);
  assert.ok(!me.must_change_password);
  // the ticket is spent, the old password gone, the page says nothing more
  assert.equal((await json(c.url, '/auth/initial-password', { ticket, password: 'sd-another-password' })).status, 400);
  assert.equal((await json(c.url, '/auth/login', { username: 'admin', password })).status, 401);
  assert.equal(((await fetch(`${c.url}/auth/info`).then((r) => r.json())) as any).initial_admin, undefined);
  await signIn(c.url, 'admin', 'sd-Kq81-own-password');

  // an install with people is unchanged by a restart: no new admin, no new file
  await c.stop();
  const again = await boot(dir, port);
  assert.ok(!existsSync(file));
  assert.ok(!again.out().includes('Created the admin account'));
  await again.stop();
});

test('first run: VIGIL_INIT_ADMIN_* take precedence (no file, no forced change); a restart before the change says where the file is', async () => {
  const port = testPort(0);
  const dir = testDataDir(port);
  dirs.push(dir);
  const c = await boot(dir, port, { VIGIL_INIT_ADMIN_USERNAME: `${P}boss`, VIGIL_INIT_ADMIN_PASSWORD: 'sd-boss-password-1' });
  assert.ok(!existsSync(join(dir, 'initial-admin-password')));
  const r = await json(c.url, '/auth/login', { username: `${P}boss`, password: 'sd-boss-password-1' });
  assert.ok(cookieOf(r), 'signed in at once');
  assert.equal(((await fetch(`${c.url}/auth/info`).then((x) => x.json())) as any).initial_admin, undefined);
  await c.stop();

  const port2 = testPort(0);
  const dir2 = testDataDir(port2);
  dirs.push(dir2);
  const d = await boot(dir2, port2);
  await d.stop();
  const e = await boot(dir2, port2);
  assert.match(e.out(), /still has the password Core made: it is in .*initial-admin-password/);
  assert.ok(existsSync(join(dir2, 'initial-admin-password')));
  await e.stop();
});

// ------------------------------------------------------------------ 2 prune_images_daily
test('prune_images_daily: off for a new server; one that says on stays on', async () => {
  const port = testPort(0);
  const dir = testDataDir(port);
  dirs.push(dir);
  const env = { VIGIL_INIT_ADMIN_USERNAME: 'admin', VIGIL_INIT_ADMIN_PASSWORD: 'sd-admin-password' };
  const c = await boot(dir, port, env);
  const call = client(c.url, await signIn(c.url, 'admin', 'sd-admin-password'));
  const fresh = await call('CreateServer', { name: `${P}new`, config: {} });
  assert.equal(fresh.config.prune_images_daily, false);
  const said = await call('CreateServer', { name: `${P}said-on`, config: { prune_images_daily: true } });
  assert.equal(said.config.prune_images_daily, true);
  await c.stop();
});

// ------------------------------------------------------------------ 3 the Workflows user
test('workflows: a fresh Core makes the Workflows user on first need, never an admin; a run on Core starting calls as it, a refusal says so; its permissions are editable', async () => {
  const port = testPort(0);
  const dir = testDataDir(port);
  dirs.push(dir);
  const env = { VIGIL_INIT_ADMIN_USERNAME: 'admin', VIGIL_INIT_ADMIN_PASSWORD: 'sd-admin-password' };
  const c = await boot(dir, port, env);
  const call = client(c.url, await signIn(c.url, 'admin', 'sd-admin-password'));
  assert.ok(!(await call<any[]>('ListUsers')).some((u) => u.username.startsWith('Workflows')), 'none before it is needed');
  const source = [
    "const servers = await vigil.read('ListServers');",
    "log('sd-read ' + servers.length + ' ' + trigger.kind + ':' + trigger.on);",
    "try { await vigil.write('CreateSecret', { name: 'SD_FROM_WORKFLOW', value: 'x', is_secret: false }); log('sd-wrote'); }",
    "catch (e) { log('sd-refused ' + e.status + ' ' + e.message); }",
  ].join('\n');
  await call('CreateWorkflow', {
    name: `${P}startup`,
    config: { events: [{ on: 'core_started' }], steps: [{ kind: 'script', source }] },
  });
  await c.stop();

  // (the first Core may still have been starting when the workflow was made, and have run it too)
  const again = Date.now();
  const d = await boot(dir, port, env);
  const call2 = client(d.url, await signIn(d.url, 'admin', 'sd-admin-password'));
  const run = await until(
    'the run on Core starting',
    async () =>
      (await call2<any[]>('ListActivity', { limit: 50 })).find(
        (u) => u.operation === 'RunWorkflow' && u.status === 'Complete' && u.start_ts >= again,
      ),
    60_000,
  );
  const log = logsOf(await call2('GetRun', { id: run.id }));
  assert.match(log, /Calls Core as the service user Workflows/);
  assert.match(log, /sd-read \d+ event:core_started/);
  assert.match(log, /sd-refused .*403.*This workflow ran as the service user Workflows, which is not an admin.*Settings › Users/);
  assert.ok(!log.includes('sd-wrote'));
  const users = await call2<any[]>('ListUsers');
  const w = users.find((x) => x.username === 'Workflows');
  assert.ok(w);
  assert.equal(w.admin, false);
  assert.equal(w.super_admin, false);
  assert.equal(w.service_user, true, 'listed with the service users in Settings › Users');
  assert.equal(
    Object.values(w.all).every((p: any) => p.level === 'Operate'),
    true,
  );
  assert.equal(users.filter((u) => u.username.startsWith('Workflows')).length, 1, 'no second user made');

  // its permissions are edited like anyone's, and Core leaves them so
  await call2('GrantOnType', {
    user_target: { type: 'User', id: w.id },
    resource_type: 'Server',
    permission: { level: 'Manage', specific: [] },
  });
  assert.equal((await call2<any[]>('ListUsers')).find((u) => u.id === w.id).all.Server.level, 'Manage');
  await d.stop();
});

// ------------------------------------------------------------------ 4 a new vault key
test('RotateVaultKey: needs an admin and the secrets grant; a new key, every seal again, old key kept by id, no old seal left in the files; an older backup still opens', async () => {
  const port = testPort(0);
  const dir = testDataDir(port);
  dirs.push(dir);
  const env = { VIGIL_INIT_ADMIN_USERNAME: 'admin', VIGIL_INIT_ADMIN_PASSWORD: 'sd-admin-password' };
  const c = await boot(dir, port, env);
  const cookie = await signIn(c.url, 'admin', 'sd-admin-password');
  const call = client(c.url, cookie);
  const SECRET = 'sd-rotate-secret-Vq39hX';
  const TOKEN = 'sd-rotate-token-Lw81sB';
  const HOOK = 'sd-rotate-hook-Kc22pZ';
  await call('CreateSecret', { name: 'SD_ROT', value: SECRET, is_secret: true });
  await call('CreateGitAccount', { account: { domain: 'git.sd.invalid', username: 'sd', token: TOKEN } });
  await call('CreateNotificationChannel', {
    name: `${P}alerter`,
    config: { enabled: false, endpoint: { type: 'Custom', params: { url: 'http://127.0.0.1:9/sd', secret: HOOK } } },
  });
  const sealedNow = () => {
    const db = new DatabaseSync(join(dir, 'vigil.db'), { readOnly: true });
    const rows = [
      // the secret manager's values are sealed under their environment's data key; the data keys under the vault key
      ...(db.prepare('SELECT data_key AS v FROM secret_environments').all() as { v: string }[]),
      ...(db.prepare('SELECT token AS v FROM git_accounts').all() as { v: string }[]),
      ...(db
        .prepare("SELECT json_extract(config, '$.endpoint.params.secret') AS v FROM resources WHERE type = 'NotificationChannel'")
        .all() as { v: string }[]),
      ...(db
        .prepare("SELECT json_extract(config, '$.endpoint.params.url') AS v FROM resources WHERE type = 'NotificationChannel'")
        .all() as { v: string }[]),
    ].map((r) => r.v);
    db.close();
    return rows;
  };
  const before = sealedNow();
  assert.equal(before.length, 4);
  for (const b of before) assert.match(b, /^vault:v1\./);
  const keyBefore = readFileSync(join(dir, 'keys', 'vault.key'), 'utf8');
  const status = await call('GetVaultKeyStatus');
  assert.match(status.key_id, /^[0-9a-f]{16}$/);
  // a backup from before the rotation (as BackupCoreDatabase makes one: a consistent copy)
  const backup = join(dir, 'sd-backup-before.db');
  {
    const db = new DatabaseSync(join(dir, 'vigil.db'));
    db.exec(`VACUUM INTO '${backup}'`);
    db.close();
  }

  // the secrets password set: an admin without a grant is refused, and so is a non-admin
  await call('SetSecretsPassword', { password: 'sd-secrets-password-1' });
  await assert.rejects(call('RotateVaultKey'), (e: any) => e.status === 403 && /Unlock secrets/.test(e.body));
  await call('CreateLocalUser', { username: `${P}someone`, password: 'sd-someone-password' });
  await call('UpdateUserCreateRights', { user: `${P}someone`, enabled: true });
  const someone = client(c.url, await signIn(c.url, `${P}someone`, 'sd-someone-password'));
  await assert.rejects(someone('RotateVaultKey'), (e: any) => e.status === 403);
  await call('UnlockSecrets', { password: 'sd-secrets-password-1' });
  const r = await call('RotateVaultKey');
  assert.equal(r.old_key_id, status.key_id);
  assert.notEqual(r.key_id, r.old_key_id);
  assert.ok(r.resealed >= 4, JSON.stringify(r));
  assert.equal(r.unopened, 0);

  // the key files: a new vault.key, the old one by id and as vault.key.old
  const keyAfter = readFileSync(join(dir, 'keys', 'vault.key'), 'utf8');
  assert.notEqual(keyAfter, keyBefore);
  assert.equal(readFileSync(join(dir, 'keys', 'old', `${r.old_key_id}.key`), 'utf8'), keyBefore);
  assert.equal(statSync(join(dir, 'keys', 'old', `${r.old_key_id}.key`)).mode & 0o777, 0o600);
  assert.equal(readFileSync(join(dir, 'keys', 'vault.key.old'), 'utf8'), keyBefore);

  // every seal is new; the values are the same
  const after1 = sealedNow();
  for (let i = 0; i < before.length; i++) assert.notEqual(after1[i], before[i]);
  assert.equal((await call('RevealSecret', { name: 'SD_ROT' })).value, SECRET);
  // no old seal, and no value, is left in the database file or its WAL
  for (const f of readdirSync(dir).filter((x) => x.startsWith('vigil.db'))) {
    const bytes = readFileSync(join(dir, f)).toString('latin1');
    for (const b of before) assert.ok(!bytes.includes(b.slice('vault:'.length, 'vault:'.length + 40)), `an old seal is still in ${f}`);
    for (const s of [SECRET, TOKEN, HOOK]) assert.ok(!bytes.includes(s), `${s} in ${f}`);
  }
  // the run: who, the key ids, the counts; no secret
  const u = (await call<any[]>('ListActivity', { limit: 20 })).find((x) => x.operation === 'RotateVaultKey');
  const full = await call('GetRun', { id: u.id });
  assert.equal(full.success, true);
  const log = logsOf(full);
  assert.match(log, new RegExp(`Made the vault key ${r.key_id}`));
  assert.match(log, /Backups made before now hold values sealed with the old key/);
  for (const s of [SECRET, TOKEN, HOOK, keyBefore.trim(), keyAfter.trim()]) assert.ok(!JSON.stringify(full).includes(s));

  // the next start succeeds: vault.key.old goes, keys/old stays
  await c.stop();
  const d = await boot(dir, port, env);
  assert.ok(!existsSync(join(dir, 'keys', 'vault.key.old')));
  assert.ok(existsSync(join(dir, 'keys', 'old', `${r.old_key_id}.key`)));
  const call2 = client(d.url, await signIn(d.url, 'admin', 'sd-admin-password'));
  await call2('UnlockSecrets', { password: 'sd-secrets-password-1' });
  assert.equal((await call2('RevealSecret', { name: 'SD_ROT' })).value, SECRET);
  assert.deepEqual((await call2('GetVaultKeyStatus')).old_key_ids, [r.old_key_id]);
  await d.stop();

  // the backup from before, restored: its seals open with the old key kept by id
  for (const f of ['vigil.db', 'vigil.db-wal', 'vigil.db-shm']) rmSync(join(dir, f), { force: true });
  copyFileSync(backup, join(dir, 'vigil.db'));
  const e = await boot(dir, port, env);
  const call3 = client(e.url, await signIn(e.url, 'admin', 'sd-admin-password'));
  assert.equal((await call3('RevealSecret', { name: 'SD_ROT' })).value, SECRET, 'a backup made before the rotation still opens');
  await e.stop();
});

test('RotateVaultKey: refused when the key comes from VIGIL_VAULT_KEY (Core cannot change it); nothing changes', async () => {
  const port = testPort(0);
  const dir = testDataDir(port);
  dirs.push(dir);
  const key = Buffer.from(Array.from({ length: 32 }, (_, i) => (i * 37 + 11) & 255)).toString('base64');
  const c = await boot(dir, port, {
    VIGIL_INIT_ADMIN_USERNAME: 'admin',
    VIGIL_INIT_ADMIN_PASSWORD: 'sd-admin-password',
    VIGIL_VAULT_KEY: key,
  });
  const call = client(c.url, await signIn(c.url, 'admin', 'sd-admin-password'));
  await call('CreateSecret', { name: 'SD_ENV', value: 'sd-env-secret', is_secret: true });
  assert.equal((await call('GetVaultKeyStatus')).from_env, true);
  await assert.rejects(call('RotateVaultKey'), (e: any) => e.status === 400 && /VIGIL_VAULT_KEY/.test(e.body));
  assert.ok(!existsSync(join(dir, 'keys', 'vault.key')));
  assert.equal((await call('RevealSecret', { name: 'SD_ENV' })).value, 'sd-env-secret');
  await c.stop();
});

test('with VIGIL_VAULT_KEY, a keys/vault.key left from before that Core cannot read is left out, and Core starts', async () => {
  const dir = testDataDir(0);
  const own = { VIGIL_LOCAL_AGENT: 'false', VIGIL_VAULT_KEY: randomBytes(32).toString('base64') };
  let v = await startCore({ dataDir: dir, keep: true, env: { VIGIL_LOCAL_AGENT: 'false' } });
  try {
    await v.write('SetSecrets', { changes: [{ name: 'OLD', value: 'sealed-before' }] });
    await v.stop();
    chmodSync(join(dir, 'keys', 'vault.key'), 0);
    v = await startCore({ dataDir: dir, keep: true, env: own });
    assert.match(v.output(), /vault\.key cannot be read: left out \(EACCES/);
    // it may still open what does not open now, so nothing is replaced
    assert.match(v.output(), /holds no vault key Core can read, so Core replaces no key/);
    await v.stop();
    chmodSync(join(dir, 'keys', 'vault.key'), 0o600);
    v = await startCore({ dataDir: dir, keep: true, env: own });
    assert.equal((await v.write<any>('RevealSecret', { name: 'OLD' })).value, 'sealed-before');
  } finally {
    await v.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});
