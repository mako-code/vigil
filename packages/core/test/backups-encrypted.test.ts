/**
 * Encrypted backups and single-file restores against a real Core (its embedded agent on the sandboxed dind
 * at tcp://127.0.0.1:23750): Core's database backups and volume backups encrypted to the backup key; the key shown
 * once, rotated (old backups still open), lost and added back; plain backups from before still restore; a backup's
 * files listed from its encrypted manifest; files and folders restored to their place or into a folder; a file that is
 * there replaced only when asked; paths out of the volume and links in the way refused; one file downloaded.
 * Volumes made here are named bkp-<run>-* and removed.
 *
 *   node --test --test-concurrency=1 packages/core/test/backups-encrypted.test.ts
 */
import { DIND as DOCKER_HOST } from './dind.ts';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { RUN, startCore, type Vigil } from './helpers.ts';

const docker = (...a: string[]) =>
  execFileSync('docker', a, {
    env: { ...process.env, DOCKER_HOST },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 64 * 1024 * 1024,
  });
const tryDocker = (...a: string[]) => {
  try {
    return docker(...a);
  } catch {
    return '';
  }
};
const P = `bkp-${RUN}-`;
const SRC = `${P}src`;
const DEST = `${P}dest`;
const LINKY = `${P}linky`;
const OLD = `${P}old`;
const VOLUMES = [SRC, DEST, LINKY, OLD, `${P}whole`];
const FILL = [
  'mkdir -p app/conf uploads/2026 empty',
  'printf "port=8080\\n" > app/conf/app.env',
  'chmod 640 app/conf/app.env',
  'chown 999:998 app/conf/app.env',
  'printf "readme\\n" > "app/read me ü.txt"',
  'ln -s conf/app.env app/current.env',
  'dd if=/dev/urandom of=uploads/2026/photo.bin bs=1024 count=300 2>/dev/null',
  'printf "top\\n" > top.txt',
].join(' && ');
const cat = (vol: string, path: string) => docker('run', '--rm', '-v', `${vol}:/v:ro`, 'busybox:1.37', 'cat', `/v/${path}`);
const sh = (vol: string, script: string) => docker('run', '--rm', '-v', `${vol}:/v`, 'busybox:1.37', 'sh', '-c', `cd /v && ${script}`);
const LIST =
  'cd /v && find . | sort | while IFS= read -r f; do if [ -L "$f" ]; then stat -c "%n|%a|%u|%g|%N" "$f"; elif [ -d "$f" ]; then stat -c "%n|%a|%u|%g" "$f"; else echo "$(stat -c "%n|%a|%u|%g|%s" "$f")|$(md5sum < "$f" | cut -c1-32)"; fi; done';
const listing = (v: string) => docker('run', '--rm', '-v', `${v}:/v:ro`, 'busybox:1.37', 'sh', '-c', LIST);

let v: Vigil;
let sid = '';
before(async () => {
  for (const x of VOLUMES) tryDocker('volume', 'rm', '-f', x);
  v = await startCore({});
  sid = (await v.read<any[]>('ListServers'))[0].id;
  docker('volume', 'create', SRC);
  sh(SRC, FILL);
  docker('volume', 'create', DEST);
});
after(async () => {
  for (const x of VOLUMES) tryDocker('volume', 'rm', '-f', x);
  await v?.stop();
});

const keysDir = () => join(v.dataDir, 'keys');
const backupsOf = (volume: string) => v.read<any[]>('ListVolumeBackups', { server: sid, volume });
const backupDir = (volume: string) => join(v.dataDir, 'agent', 'volume-backups', volume);

test('Core: a database backup is encrypted by default; the key is shown once; it restores', { timeout: 120_000 }, async () => {
  const k0 = await v.read<any>('GetBackupKey');
  assert.equal(k0.encrypt, true);
  assert.equal(k0.key, null, 'no key before the first backup');
  const u = await v.run('BackupCoreDatabase', {});
  assert.ok(u.success, v.logsOf(u));
  assert.match(v.logsOf(u), /Encrypted with the backup key/);
  const [b] = await v.read<any[]>('ListCoreBackups');
  assert.match(b.file, /^vigil-.*\.db\.vgb$/);
  assert.equal(b.encrypted, true);
  const bytes = readFileSync(join(v.dataDir, 'backups', b.file));
  assert.equal(bytes.subarray(0, 8).toString(), 'VIGILBK1');
  assert.ok(!bytes.includes(Buffer.from('SQLite format 3')), 'the database is in the clear');
  assert.ok(!readdirSync(join(v.dataDir, 'backups')).some((f) => f.endsWith('.part')), 'the plain copy was left behind');

  const k = await v.read<any>('GetBackupKey');
  assert.equal(k.key.id, b.key_id);
  assert.equal(b.key_here, true);
  assert.equal(k.key.saved, false);
  assert.ok(!JSON.stringify(k).includes('VIGIL-BACKUP-KEY-1'), 'the key is in a read');
  const shown = await v.write<any>('ShowBackupKey', {});
  assert.match(shown.text, /^VIGIL-BACKUP-KEY-1:[A-Za-z0-9_-]{43}$/m);
  assert.equal(shown.id, k.key.id);
  await assert.rejects(v.write('ShowBackupKey', {}), /409.*shown once already/);
  assert.equal((await v.read<any>('GetBackupKey')).key.saved, true);
  // the run says it was taken, never the key
  const ups = await v.read<any[]>('ListActivity', { limit: 30 });
  for (const x of ups)
    assert.ok(
      !JSON.stringify(await v.read('GetRun', { id: x.id })).includes(shown.text.split('\n')[1].split(':')[1]),
      `${x.operation} carries the key`,
    );

  const r = await v.run('RestoreCoreDatabase', { password: 'test-admin-pw', file: b.file });
  assert.ok(r.success, v.logsOf(r));
  assert.match(v.logsOf(r), /Opened with the backup key/);
  const staged = new DatabaseSync(join(v.dataDir, 'restore-pending.db'), { readOnly: true });
  assert.ok((staged.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n >= 1);
  staged.close();
  await v.write('CancelRestoreCoreDatabase', {});
  // a non-admin sees no key
  await v.as(`${P}user`, 'bkp-user-pw-9a8b7c');
  const uid = (await v.read<any[]>('ListUsers')).find((x) => x.username === `${P}user`).id;
  await v.write('UpdateUserCreateRights', { user: uid, enabled: true });
  const mal = await v.as(`${P}user`, 'bkp-user-pw-9a8b7c');
  await assert.rejects(mal.read('GetBackupKey'), /403/);
  await assert.rejects(mal.write('ShowBackupKey', {}), /403/);
});

test('Core: rotation keeps old backups readable; a key gone is said, and adding it back opens them', { timeout: 120_000 }, async () => {
  const before = (await v.read<any[]>('ListCoreBackups')).find((x) => x.encrypted);
  const oldId = before.key_id;
  const rot = await v.write<any>('RotateBackupKey', {});
  assert.notEqual(rot.id, oldId);
  assert.equal(rot.old_id, oldId);
  assert.ok(existsSync(join(keysDir(), 'old', `backup-${oldId}.key`)));
  const k = await v.read<any>('GetBackupKey');
  assert.equal(k.key.id, rot.id);
  assert.equal(k.key.saved, true, 'a rotated key is shown as it is made');
  assert.deepEqual(
    k.old.map((o: any) => o.id),
    [oldId],
  );
  const after = await v.run('BackupCoreDatabase', {});
  assert.ok(after.success);
  const newest = (await v.read<any[]>('ListCoreBackups'))[0];
  assert.equal(newest.key_id, rot.id);
  // the old backup still opens
  const r = await v.run('RestoreCoreDatabase', { password: 'test-admin-pw', file: before.file });
  assert.ok(r.success, v.logsOf(r));
  await v.write('CancelRestoreCoreDatabase', {});

  // the old key gone (another Core): refused in words, nothing staged
  const kept = join(keysDir(), 'old', `backup-${oldId}.key`);
  const text = readFileSync(kept, 'utf8');
  rmSync(kept);
  assert.equal((await v.read<any[]>('ListCoreBackups')).find((x) => x.file === before.file).key_here, false);
  const gone = await v.run('RestoreCoreDatabase', { password: 'test-admin-pw', file: before.file });
  assert.equal(gone.success, false);
  assert.match(v.logsOf(gone), /which is not here/);
  assert.ok(!existsSync(join(v.dataDir, 'restore-pending.db')));
  // the current key's file under the old one's id: the wrong key is refused
  await assert.rejects(v.write('AddBackupKey', { key: 'nothing' }), /not a Vigil backup key/);
  const added = await v.write<any>('AddBackupKey', { key: text });
  assert.equal(added.id, oldId);
  assert.equal((await v.write<any>('AddBackupKey', { key: text })).already, true);
  const again = await v.run('RestoreCoreDatabase', { password: 'test-admin-pw', file: before.file });
  assert.ok(again.success, v.logsOf(again));
  await v.write('CancelRestoreCoreDatabase', {});

  // a tampered backup is refused before anything is staged
  const f = join(v.dataDir, 'backups', newest.file);
  const buf = readFileSync(f);
  buf[buf.length - 40]! ^= 1;
  const tampered = newest.file.replace('.db.vgb', '-t.db.vgb');
  execFileSync('cp', [f, join(v.dataDir, 'backups', tampered)]);
  require_write(join(v.dataDir, 'backups', tampered), buf);
  const t = await v.run('RestoreCoreDatabase', { password: 'test-admin-pw', file: tampered });
  assert.equal(t.success, false);
  assert.match(v.logsOf(t), /damaged or was changed/);
  rmSync(join(v.dataDir, 'backups', tampered));
});

function require_write(f: string, b: Buffer) {
  execFileSync('sh', ['-c', 'cat > "$0"', f], { input: b });
}

test('Core: with encryption off a backup is plain, and still restores', { timeout: 60_000 }, async () => {
  await v.write('UpdateBackupEncryption', { encrypt: false });
  try {
    const u = await v.run('BackupCoreDatabase', {});
    assert.ok(u.success);
    const [b] = await v.read<any[]>('ListCoreBackups');
    assert.match(b.file, /\.db$/);
    assert.equal(b.encrypted, false);
    const r = await v.run('RestoreCoreDatabase', { password: 'test-admin-pw', file: b.file });
    assert.ok(r.success, v.logsOf(r));
    await v.write('CancelRestoreCoreDatabase', {});
  } finally {
    await v.write('UpdateBackupEncryption', { encrypt: true });
  }
});

let enc: any;
test(
  'volumes: a backup is encrypted, its manifest too; the index holds the key id; a whole restore is identical',
  { timeout: 180_000 },
  async () => {
    const u = await v.run('BackupVolume', { server: sid, volume: SRC });
    assert.ok(u.success, v.logsOf(u));
    [enc] = await backupsOf(SRC);
    const key = await v.read<any>('GetBackupKey');
    assert.equal(enc.encryption.key_id, key.key.id);
    assert.match(enc.archive, /\.tar\.gz\.vgb$/);
    const stamp = enc.id.split('/').pop();
    const archive = readFileSync(join(backupDir(SRC), `${stamp}.tar.gz.vgb`));
    const manifest = readFileSync(join(backupDir(SRC), `${stamp}.json.vgb`));
    for (const b of [archive, manifest]) {
      assert.equal(b.subarray(0, 8).toString(), 'VIGILBK1');
      // the header names the key; nothing of what the volume holds is readable
      assert.ok(b.includes(Buffer.from(key.key.id)));
      assert.ok(!b.includes(Buffer.from('photo.bin')) && !b.includes(Buffer.from('port=8080')), 'a name or a file is in the clear');
    }
    assert.ok(!existsSync(join(backupDir(SRC), `${stamp}.json`)), 'a plain manifest beside it');
    assert.ok(!JSON.stringify(await backupsOf(SRC)).includes('photo.bin'), 'the file list went into Core’s index');

    const r = await v.run('RestoreVolume', { server: sid, backup: enc.id, target: `${P}whole`, new: true });
    assert.ok(r.success, v.logsOf(r));
    assert.equal(listing(`${P}whole`), listing(SRC));
  },
);

test('volumes: a backup’s folders are listed from its encrypted manifest', { timeout: 60_000 }, async () => {
  const top = await v.read<any>('ListVolumeBackupFiles', { server: sid, backup: enc.id, path: '' });
  assert.equal(top.from, 'manifest');
  assert.equal(top.encrypted, true);
  assert.deepEqual(
    top.entries.map((e: any) => [e.name, e.kind]),
    [
      ['app', 'dir'],
      ['empty', 'dir'],
      ['uploads', 'dir'],
      ['top.txt', 'file'],
    ],
  );
  const app = await v.read<any>('ListVolumeBackupFiles', { server: sid, backup: enc.id, path: 'app' });
  assert.deepEqual(
    app.entries.map((e: any) => [e.name, e.kind]),
    [
      ['conf', 'dir'],
      ['current.env', 'link'],
      ['read me ü.txt', 'file'],
    ],
  );
  assert.equal(app.entries.find((e: any) => e.name === 'conf').count, 1);
  await assert.rejects(v.read('ListVolumeBackupFiles', { server: sid, backup: enc.id, path: '../etc' }), /400.*leave the volume/);
});

test(
  'volumes: a file restored to its place, a folder into a chosen folder; one there replaced only when asked',
  { timeout: 180_000 },
  async () => {
    // the file changed since: refused without the word, the plan says so
    sh(SRC, 'printf "port=9999\\n" > app/conf/app.env');
    const plan = await v.read<any>('PlanVolumeBackupFiles', { server: sid, backup: enc.id, paths: ['app/conf/app.env'] });
    assert.deepEqual([plan.files, plan.existing_count, plan.existing], [1, 1, ['app/conf/app.env']]);
    const no = await v.run('RestoreVolumeFiles', { server: sid, backup: enc.id, paths: ['app/conf/app.env'] });
    assert.equal(no.success, false);
    assert.match(v.logsOf(no), /1 file is already there.*choose to replace/);
    assert.equal(cat(SRC, 'app/conf/app.env'), 'port=9999\n');
    const yes = await v.run('RestoreVolumeFiles', { server: sid, backup: enc.id, paths: ['app/conf/app.env'], overwrite: true });
    assert.ok(yes.success, v.logsOf(yes));
    assert.equal(cat(SRC, 'app/conf/app.env'), 'port=8080\n');
    assert.match(
      docker('run', '--rm', '-v', `${SRC}:/v:ro`, 'busybox:1.37', 'stat', '-c', '%a %u:%g', '/v/app/conf/app.env'),
      /^640 999:998/,
    );

    // a deleted folder back at its place (nothing in the way: no word needed)
    sh(SRC, 'rm -rf uploads');
    const back = await v.run('RestoreVolumeFiles', { server: sid, backup: enc.id, paths: ['uploads'] });
    assert.ok(back.success, v.logsOf(back));
    assert.equal(listing(SRC), listing(`${P}whole`));

    // into another volume, under a folder of its own: two paths, nothing there replaced
    const into = await v.run('RestoreVolumeFiles', {
      server: sid,
      backup: enc.id,
      paths: ['app', 'top.txt'],
      target: DEST,
      into: 'restored/today',
    });
    assert.ok(into.success, v.logsOf(into));
    assert.equal(cat(DEST, 'restored/today/app/conf/app.env'), 'port=8080\n');
    assert.equal(cat(DEST, 'restored/today/top.txt'), 'top\n');
    assert.match(
      docker('run', '--rm', '-v', `${DEST}:/v:ro`, 'busybox:1.37', 'readlink', '/v/restored/today/app/current.env'),
      /^conf\/app\.env/,
    );
    assert.ok(
      !tryDocker('run', '--rm', '-v', `${DEST}:/v:ro`, 'busybox:1.37', 'ls', '/v/restored/today/uploads'),
      'what was not chosen came too',
    );
    // the run names paths, never contents
    assert.ok(!JSON.stringify(into).includes('port=8080'));
  },
);

test('volumes: paths out of the volume and links in the way are refused; nothing is written', { timeout: 180_000 }, async () => {
  for (const paths of [['../etc/passwd'], ['app/../../x'], ['a/./b'], []]) {
    const r = await v.run('RestoreVolumeFiles', { server: sid, backup: enc.id, paths });
    assert.equal(r.success, false, JSON.stringify(paths));
    assert.match(v.logsOf(r), /leave the volume|Choose the files/, JSON.stringify(paths));
    await assert.rejects(v.read('PlanVolumeBackupFiles', { server: sid, backup: enc.id, paths }), /400/, JSON.stringify(paths));
  }
  for (const into of ['..', '../x', 'a/../../b']) {
    const r = await v.run('RestoreVolumeFiles', { server: sid, backup: enc.id, paths: ['top.txt'], target: DEST, into });
    assert.equal(r.success, false, into);
    assert.match(v.logsOf(r), /leave the volume/, into);
  }
  // a volume where `app` is a link to the helper's root: a restore would write through it
  docker('volume', 'create', LINKY);
  sh(LINKY, 'ln -s / app && mkdir real && ln -s ../real into');
  for (const p of [{ paths: ['app/conf/app.env'] }, { paths: ['top.txt'], into: 'into' }, { paths: ['top.txt'], into: 'into/deeper' }]) {
    const r = await v.run('RestoreVolumeFiles', { server: sid, backup: enc.id, target: LINKY, ...p });
    assert.equal(r.success, false, JSON.stringify(p));
    assert.match(v.logsOf(r), /is a link: files are never restored through a link/, JSON.stringify(p));
  }
  assert.equal(sh(LINKY, 'ls -A /v/real'), '', 'something was written through the link');
  const plan = await v.read<any>('PlanVolumeBackupFiles', { server: sid, backup: enc.id, target: LINKY, paths: ['app'] });
  assert.deepEqual(plan.links_in_the_way, ['app']);
  // a path the backup does not have
  await assert.rejects(v.read('PlanVolumeBackupFiles', { server: sid, backup: enc.id, paths: ['nope'] }), /None of the chosen paths/);
});

test('volumes: one file downloaded out of an encrypted backup, opened on the way', { timeout: 60_000 }, async () => {
  const res = await v.fetch(
    `/volume-data/backup/file?server=${sid}&id=${encodeURIComponent(enc.id)}&path=${encodeURIComponent('app/read me ü.txt')}`,
  );
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-disposition') ?? '', /filename\*=UTF-8''read%20me%20%C3%BC\.txt/);
  assert.equal(await res.text(), 'readme\n');
  const big = await v.fetch(`/volume-data/backup/file?server=${sid}&id=${encodeURIComponent(enc.id)}&path=uploads/2026/photo.bin`);
  assert.equal(Buffer.from(await big.arrayBuffer()).length, 300 * 1024);
  const dir = await v.fetch(`/volume-data/backup/file?server=${sid}&id=${encodeURIComponent(enc.id)}&path=app`);
  await assert.rejects(dir.text(), /terminated|folder/i);
  assert.equal((await v.fetch(`/volume-data/backup/file?server=${sid}&id=${encodeURIComponent(enc.id)}&path=../x`)).status, 400);
  // the whole backup downloads as stored: still encrypted
  const whole = await v.fetch(`/volume-data/backup/download?server=${sid}&id=${encodeURIComponent(enc.id)}`);
  assert.match(whole.headers.get('content-disposition') ?? '', /\.tar\.gz\.vgb"/);
  assert.equal(
    Buffer.from(await whole.arrayBuffer())
      .subarray(0, 8)
      .toString(),
    'VIGILBK1',
  );
});

test('volumes: a plain backup from before lists its files from its archive and restores single files', { timeout: 180_000 }, async () => {
  await v.write('UpdateBackupEncryption', { encrypt: false });
  try {
    docker('volume', 'create', OLD);
    sh(OLD, 'mkdir -p a/b && printf "one\\n" > a/b/one.txt && printf "two\\n" > two.txt');
    const u = await v.run('BackupVolume', { server: sid, volume: OLD });
    assert.ok(u.success, v.logsOf(u));
    const [b] = await backupsOf(OLD);
    assert.equal(b.encryption, undefined);
    // a backup whose manifest has no file list
    const stamp = b.id.split('/').pop();
    const mf = join(backupDir(OLD), `${stamp}.json`);
    const m = JSON.parse(readFileSync(mf, 'utf8'));
    delete m.files;
    m.version = 1;
    require_write(mf, Buffer.from(JSON.stringify(m)));
    const top = await v.read<any>('ListVolumeBackupFiles', { server: sid, backup: b.id, path: 'a/b' });
    assert.equal(top.from, 'archive');
    assert.deepEqual(
      top.entries.map((e: any) => e.name),
      ['one.txt'],
    );
    sh(OLD, 'rm a/b/one.txt');
    const r = await v.run('RestoreVolumeFiles', { server: sid, backup: b.id, paths: ['a/b/one.txt'] });
    assert.ok(r.success, v.logsOf(r));
    assert.equal(cat(OLD, 'a/b/one.txt'), 'one\n');
  } finally {
    await v.write('UpdateBackupEncryption', { encrypt: true });
  }
});

test('volumes: without its key an encrypted backup is refused in words; added back, it opens', { timeout: 60_000 }, async () => {
  const id = enc.encryption.key_id;
  const cur = join(keysDir(), 'backup.key');
  const old = join(keysDir(), 'old', `backup-${id}.key`);
  const file = existsSync(old) ? old : cur;
  const aside = `${file}.aside`;
  renameSync(file, aside);
  try {
    if (file === cur) await v.write('RotateBackupKey', {});
    await assert.rejects(v.read('ListVolumeBackupFiles', { server: sid, backup: enc.id, path: '' }), /which is not here/);
    const r = await v
      .run('RestoreVolumeFiles', { server: sid, backup: enc.id, paths: ['top.txt'], target: DEST, into: 'x' })
      .catch((e) => e);
    assert.match(String(r?.message ?? v.logsOf(r)), /which is not here/);
  } finally {
    await v.write('AddBackupKey', { key: readFileSync(aside, 'utf8') });
    rmSync(aside);
  }
  const top = await v.read<any>('ListVolumeBackupFiles', { server: sid, backup: enc.id, path: '' });
  assert.equal(top.entries.length, 4);
});
