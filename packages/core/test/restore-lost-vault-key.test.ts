/**
 * A backup restored on another Core with only its backup key: the vault key that sealed its secrets is not there.
 * Real Cores without an agent (no Docker is touched), restarted on their data folders.
 *
 *   - the restore says what will not open while it can still be taken back, and again in the restored database's run;
 *   - every secret can be entered again: a new value of an old name, a new name, a new environment, a generated value;
 *   - what does not open is named (the log, Diagnostics) until it is entered again;
 *   - someone with an authenticator is told what to do, and `reset-two-step` lets them in;
 *   - the old key put into keys/old/ opens every old value again: nothing sealed was thrown away;
 *   - a vault key that cannot be read stops Core and changes nothing.
 */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { copyFileSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { base32Decode, hotp, totpStep } from '../src/auth-extra.ts';
import { RUN, runHostCommand, secretValue, startCore, type Vigil } from './helpers.ts';

const P = `rlk-${RUN}-`;
const PW = 'test-admin-pw';
// (Diagnostics asks github.com and docker.io whether they answer: here nothing on loopback stands for them)
const env = { VIGIL_LOCAL_AGENT: 'false', VIGIL_REACH_PROBE_URL: 'http://127.0.0.1:1' };
const post = async (url: string, path: string, body: object, cookie = '') => {
  const r = await fetch(`${url}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify(body),
  });
  return { status: r.status, data: (await r.json()) as any };
};
const code = (secret: string, ahead = 0) => hotp(base32Decode(secret), totpStep() + ahead);
const unopened = async (v: Vigil) => (await v.read<any>('GetDiagnostics')).core.unopened;

test(
  'restored without its vault key, Core takes every secret again, names what does not open, and opens it all once the key is back',
  {
    timeout: 180_000,
  },
  async () => {
    const dirs: string[] = [];
    const cores: Vigil[] = [];
    const start = async (dataDir?: string) => {
      const v = await startCore({ keep: true, env, approveSignUps: true, ...(dataDir ? { dataDir } : {}) });
      if (!dataDir) dirs.push(v.dataDir);
      cores.push(v);
      return v;
    };
    try {
      // ---- the old Core: two values of one secret, one in an environment, a plain one, and someone with an authenticator
      const a = await start();
      await a.write('CreateSecretEnvironment', { name: 'Production' });
      await a.write('SetSecrets', { changes: [{ path: '/', name: 'WEB_PW', value: 'first-value' }] });
      await a.write('SetSecrets', { changes: [{ path: '/', name: 'WEB_PW', value: 'old-value' }] });
      await a.write('SetSecrets', { env: 'production', changes: [{ path: '/shop', name: 'DB_PW', value: 'old-prod-value' }] });
      await a.write('SetSecrets', { changes: [{ path: '/', name: 'PLAIN', value: 'as typed', is_secret: false }] });
      const ada = await a.as(`${P}ada`, 'rlk-two-step-pass-1');
      const enrolled = await post(a.url, '/auth/totp/enroll', { password: 'rlk-two-step-pass-1' }, ada.cookie);
      const totp = enrolled.data.secret as string;
      const confirmed = await post(a.url, '/auth/totp/confirm', { code: code(totp) }, ada.cookie);
      assert.equal(confirmed.status, 200, JSON.stringify(confirmed.data));
      const backup = await a.run('BackupCoreDatabase', {});
      assert.ok(backup.success, a.logsOf(backup));
      const file = (await a.read<{ file: string }[]>('ListCoreBackups'))[0].file;
      const backupKey = readFileSync(join(a.dataDir, 'keys/backup.key'), 'utf8');
      await a.stop();

      // ---- the new Core: only the backup and its key file
      const b = await start();
      await b.write('AddBackupKey', { key: backupKey });
      mkdirSync(join(b.dataDir, 'backups'), { recursive: true });
      copyFileSync(join(a.dataDir, 'backups', file), join(b.dataDir, 'backups', file));
      const staged = await b.run('RestoreCoreDatabase', { file, password: PW });
      assert.ok(staged.success, b.logsOf(staged));
      assert.match(b.logsOf(staged), /2 secrets .*\/WEB_PW.*\/shop\/DB_PW/s, 'said while the restore can still be taken back');
      assert.match(b.logsOf(staged), /keys\/old\//);
      assert.ok(b.logsOf(staged).includes(`reset-two-step ${P}ada`));
      await b.stop();

      const c = await start(b.dataDir);
      assert.match(c.output(), /level=WARN msg="?.*2 secrets/);
      const restored = (await c.read<any[]>('ListActivity', { operation: 'RestoreCoreDatabase' }))[0];
      assert.match(c.logsOf(await c.read('GetRun', { id: restored.id })), /\/WEB_PW/);
      assert.deepEqual(await unopened(c), {
        secrets: [
          { key: '/WEB_PW', env: 'base' },
          { key: '/shop/DB_PW', env: 'production' },
        ],
        accounts: [`${P}ada`],
      });
      // an old value says which one it is and what to do
      await assert.rejects(secretValue(c, 'WEB_PW'), /WEB_PW.*enter/is);
      assert.equal((await c.read<any>('GetSecret', { path: '/', name: 'PLAIN' })).values.base.value, 'as typed');

      // ---- every way of storing a secret works
      await c.write('SetSecrets', { changes: [{ path: '/', name: 'WEB_PW', value: 'new-value' }] });
      assert.equal(await secretValue(c, 'WEB_PW'), 'new-value');
      await c.write('CreateSecret', { name: 'NEW_ONE', value: 'fresh' });
      assert.equal(await secretValue(c, 'NEW_ONE'), 'fresh');
      await c.write('CreateSecretEnvironment', { name: 'Rescue' });
      await c.write('SetSecrets', { env: 'rescue', changes: [{ path: '/', name: 'WEB_PW', value: 'rescued' }] });
      assert.equal(await secretValue(c, 'WEB_PW', { env: 'rescue' }), 'rescued');
      const preview = await c.write<any>('ImportSecrets', { env: 'production', path: '/shop', text: 'DB_PW=imported', dry_run: true });
      assert.deepEqual(
        preview.changes.map((x: any) => x.kind),
        ['changed'],
      );
      // a new data key beside versions that do not open, then a new vault key
      await c.write('RotateEnvironmentKey', { env: 'base' });
      assert.equal(await secretValue(c, 'WEB_PW'), 'new-value');
      await c.write('RotateVaultKey', {});
      assert.equal(await secretValue(c, 'WEB_PW'), 'new-value');
      assert.deepEqual((await unopened(c)).secrets, [{ key: '/shop/DB_PW', env: 'production' }]);

      // ---- someone with an authenticator is told what to do, and the command lets them in
      const login = await post(c.url, '/auth/login', { username: `${P}ada`, password: 'rlk-two-step-pass-1' });
      assert.ok(login.data.ticket, JSON.stringify(login.data));
      for (const typed of [code(totp, 1), confirmed.data.recovery_codes[0]]) {
        const second = await post(c.url, '/auth/mfa/totp', { ticket: login.data.ticket, code: typed });
        assert.equal(second.status, 401);
        assert.ok(second.data.error.includes(`vigil reset-two-step ${P}ada`), second.data.error);
      }
      const reset = await runHostCommand(
        process.execPath,
        ['packages/core/src/main.ts', 'reset-two-step', `${P}ada`, '--data-dir', c.dataDir],
        process.env,
      );
      assert.equal(reset.status, 0, reset.stderr);
      const alone = await post(c.url, '/auth/login', { username: `${P}ada`, password: 'rlk-two-step-pass-1' });
      assert.equal(alone.data.ticket, undefined, JSON.stringify(alone.data));
      assert.equal((await unopened(c)).accounts.length, 0);
      await c.stop();

      // ---- the same again after a restart: what was entered stays
      const d = await start(b.dataDir);
      assert.equal(await secretValue(d, 'WEB_PW'), 'new-value');
      await d.stop();

      // ---- the old key turns up: every old value opens, beside the new ones
      copyFileSync(join(a.dataDir, 'keys/vault.key'), join(b.dataDir, 'keys/old/found.key'));
      const e = await start(b.dataDir);
      assert.equal(await secretValue(e, 'DB_PW', { path: '/shop', env: 'production' }), 'old-prod-value');
      assert.equal(await secretValue(e, 'WEB_PW'), 'new-value');
      assert.equal((await e.write<any>('RevealSecret', { name: 'WEB_PW', version: 1 })).value, 'first-value');
      assert.equal(await unopened(e), undefined);
      await e.stop();

      // ---- a key that cannot be read is no lost key: Core stops, and the database is as it was
      const vaultKey = join(b.dataDir, 'keys/vault.key');
      renameSync(vaultKey, `${vaultKey}.aside`);
      writeFileSync(vaultKey, 'cut sh');
      await assert.rejects(start(b.dataDir), /is not a vault key/);
      renameSync(`${vaultKey}.aside`, vaultKey);
      const f = await start(b.dataDir);
      assert.equal(await secretValue(f, 'WEB_PW'), 'new-value');
      assert.equal(await unopened(f), undefined);
    } finally {
      for (const v of cores) await v.stop().catch(() => {});
      for (const x of dirs) rmSync(x, { recursive: true, force: true });
    }
  },
);

test('restored on the Core that made it, nothing is replaced and nothing is said', { timeout: 60_000 }, async () => {
  const a = await startCore({ keep: true, env });
  let b: Vigil | undefined;
  let c: Vigil | undefined;
  try {
    await a.write('CreateSecret', { name: 'KEPT', value: 'kept-value' });
    await a.run('BackupCoreDatabase', {});
    // the vault key is another one since: the one before is in keys/old/
    await a.write('RotateVaultKey', {});
    const file = (await a.read<{ file: string }[]>('ListCoreBackups'))[0].file;
    const r = await a.run('RestoreCoreDatabase', { file, password: PW });
    assert.ok(r.success, a.logsOf(r));
    assert.doesNotMatch(a.logsOf(r), /KEPT|reset-two-step/);
    await a.stop();
    b = await startCore({ keep: true, env, dataDir: a.dataDir });
    assert.equal(await secretValue(b, 'KEPT'), 'kept-value');
    assert.equal(await unopened(b), undefined);
    await b.stop();
    // a key given from outside from now on: keys/vault.key is still there, and opens what it sealed
    c = await startCore({
      keep: true,
      env: { ...env, VIGIL_VAULT_KEY: randomBytes(32).toString('base64') },
      dataDir: a.dataDir,
    });
    assert.equal(await secretValue(c, 'KEPT'), 'kept-value');
    assert.equal(await unopened(c), undefined);
  } finally {
    await a.stop();
    await b?.stop();
    await c?.stop();
    rmSync(a.dataDir, { recursive: true, force: true });
  }
});
