/**
 * Encrypted backups and single-file restores, attacked, against a real Core with its embedded agent on the sandboxed
 * dind (tcp://127.0.0.1:23750). Volumes made here are named sbr-<run>-* and removed.
 *   A volume backup is recorded with a header that wraps the file key Core chose (the agent uses it)
 *   Restoring a folder with Replace never deletes a file outside it through a name with a line break
 *   A plain copy left by a database backup cut short is removed by the next backup
 *   A key file this database did not make is never shown from here
 *   Turning encryption off takes the secrets unlock when a secrets password is set
 *
 *   node --test --test-concurrency=1 packages/core/test/encrypted-backups-attacks.test.ts
 */
import { DIND as DOCKER_HOST } from './dind.ts';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { backupKeyText, headerFromB64, headerWraps, newBackupKey, parseBackupKey, unwrapFileKey } from '@vigil/shared/node/backup-crypt';
import { RUN, startCore, type Vigil } from './helpers.ts';

const docker = (...a: string[]) =>
  execFileSync('docker', a, { env: { ...process.env, DOCKER_HOST }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const tryDocker = (...a: string[]) => {
  try {
    return docker(...a);
  } catch {
    return '';
  }
};
const P = `sbr-${RUN}-`;
const NL = `${P}nl`;
const sh = (vol: string, script: string) => docker('run', '--rm', '-v', `${vol}:/v`, 'busybox:1.37', 'sh', '-c', `cd /v && ${script}`);
const PW = 'sbr-secrets-pw-7Hq2x';

let v: Vigil;
let sid = '';
before(async () => {
  tryDocker('volume', 'rm', '-f', NL);
  v = await startCore({ port: 9460 });
  sid = (await v.read<any[]>('ListServers'))[0].id;
});
after(async () => {
  tryDocker('volume', 'rm', '-f', NL);
  await v?.stop();
});

test('a plain database copy left by a backup cut short is removed by the next one', { timeout: 120_000 }, async () => {
  const first = await v.run('BackupCoreDatabase', {});
  assert.ok(first.success, v.logsOf(first));
  const dir = join(v.dataDir, 'backups');
  const left = join(dir, '.vigil-2026-11-23T00-00-00-000Z.db.vgb.part');
  writeFileSync(left, 'SQLite format 3\0 (a plain copy Core was encrypting when it stopped)', { mode: 0o600 });
  const u = await v.run('BackupCoreDatabase', {});
  assert.ok(u.success, v.logsOf(u));
  assert.equal(existsSync(left), false, 'the plain copy is still there');
  assert.deepEqual(
    readdirSync(dir).filter((f) => f.endsWith('.part')),
    [],
  );
});

test('a key file this database did not make is never shown from here', { timeout: 60_000 }, async () => {
  // the key the backups above made, then one put in place by hand (or a database restored from before it)
  const placed = newBackupKey();
  writeFileSync(join(v.dataDir, 'keys', 'backup.key'), backupKeyText(placed), { mode: 0o600 });
  const st = await v.read<any>('GetBackupKey');
  assert.equal(st.key.id, placed.id);
  assert.equal(st.key.saved, true, 'the key is offered to be shown');
  await assert.rejects(v.write('ShowBackupKey', {}), /409.*not created by this database/);
  // a new key is made and shown once, as before
  const r = await v.write<any>('RotateBackupKey', {});
  assert.ok(r.text.includes('VIGIL-BACKUP-KEY-1:'));
  assert.equal(r.old_id, placed.id);
  await assert.rejects(v.write('ShowBackupKey', {}), /409.*shown once already/);
});

test(
  'M1, M2: the recorded header wraps Core’s file key; Replace never deletes a file outside what was chosen',
  { timeout: 240_000 },
  async () => {
    docker('volume', 'create', NL);
    // "sub/x<newline>f top.txt": read line by line, its second line is a path of its own, top.txt at the volume's top
    sh(
      NL,
      'mkdir sub && printf "keep\\n" > top.txt && printf "in sub\\n" > sub/a.txt && printf "evil\\n" > "$(printf "sub/x\\nf top.txt")"',
    );
    const u = await v.run('BackupVolume', { server: sid, volume: NL });
    assert.ok(u.success, v.logsOf(u));
    const [b] = await v.read<any[]>('ListVolumeBackups', { server: sid, volume: NL });
    assert.ok(b.encryption, 'the backup is not encrypted');
    // Core recorded it, so the header wraps the file key Core chose (checked before recording); and the key in
    // keys/ opens it
    const key = parseBackupKey(readFileSync(join(v.dataDir, 'keys', 'backup.key'), 'utf8'))!;
    assert.equal(b.encryption.key_id, key.id);
    assert.equal(headerWraps(b.encryption.header, key, unwrapFileKey(headerFromB64(b.encryption.header), key)), true);

    // sub/a.txt changed, restored with Replace: top.txt is not touched
    sh(NL, 'printf "changed\\n" > sub/a.txt');
    const r = await v.run('RestoreVolumeFiles', { server: sid, backup: b.id, paths: ['sub'], overwrite: true });
    assert.ok(r.success, v.logsOf(r));
    assert.equal(sh(NL, 'cat top.txt'), 'keep\n', 'top.txt was deleted by a restore of sub');
    assert.equal(sh(NL, 'cat sub/a.txt'), 'in sub\n');
    assert.match(v.logsOf(r), /Left out:.*line break/);
    // the plan never lists top.txt either
    const plan = await v.read<any>('PlanVolumeBackupFiles', { server: sid, backup: b.id, paths: ['sub'] });
    assert.ok(!plan.existing.includes('top.txt'), JSON.stringify(plan));
  },
);

test('turning encryption off takes the secrets unlock once a secrets password is set', { timeout: 60_000 }, async () => {
  await v.write('SetSecretsPassword', { password: PW });
  await assert.rejects(v.write('UpdateBackupEncryption', { encrypt: false }), /403.*Unlock secrets/);
  assert.equal((await v.read<any>('GetBackupKey')).encrypt, true);
  // on needs no proof
  await v.write('UpdateBackupEncryption', { encrypt: true });
  await v.write('UnlockSecrets', { password: PW });
  await v.write('UpdateBackupEncryption', { encrypt: false });
  assert.equal((await v.read<any>('GetBackupKey')).encrypt, false);
});
