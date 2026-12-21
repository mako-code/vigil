/**
 * Volume backups in S3, attacked (a fake S3 on loopback, a small volume on the sandboxed dind named sf14-<run>-*).
 *
 *   VIGIL_TEST_PORT_BASE=23200 VIGIL_TEST_PORT_COUNT=50 VIGIL_TEST_DATA_PREFIX=/tmp/vigil-sf14- \
 *     node --test --test-concurrency=1 packages/core/test/s3-backup-attacks.test.ts
 */
import { DIND as DOCKER_HOST } from './dind.ts';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { RUN, startCore, type Vigil } from './helpers.ts';
import { startFakeS3, type FakeS3 } from './fake-s3.ts';

const docker = (...a: string[]) => {
  try {
    return execFileSync('docker', a, { env: { ...process.env, DOCKER_HOST }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch {
    return '';
  }
};
// its volumes carry the run's tag (helpers.ts RUN): another run's suite on the same dind never meets them
const SRC = `sf14-${RUN}-src`;
const NEW = `sf14-${RUN}-new`;

let v: Vigil;
let s3: FakeS3;
let sid = '';

before(async () => {
  for (const x of [SRC, NEW]) docker('volume', 'rm', '-f', x);
  s3 = await startFakeS3();
  v = await startCore({ port: 23202 });
  sid = (await v.read<any[]>('ListServers'))[0].id;
  docker('volume', 'create', SRC);
  docker('run', '--rm', '-v', `${SRC}:/v`, 'busybox:1.37', 'sh', '-c', 'printf "sf14\\n" > /v/a');
});
after(async () => {
  for (const x of [SRC, NEW]) docker('volume', 'rm', '-f', x);
  await v?.stop();
  await s3?.close();
});

const settings = (over: Record<string, unknown> = {}) => ({
  endpoint: s3.url,
  bucket: s3.bucket,
  region: s3.region,
  prefix: 'sf14/',
  access_key_id: s3.key,
  secret_access_key: s3.secret,
  allow_http: true,
  ...over,
});

test('a new S3 endpoint or bucket does not take the stored keys with it', async () => {
  await v.write('UpdateVolumeBackupSettings', { server: sid, s3: settings() });
  // the keys left out: kept for the same endpoint and bucket (another prefix, say)
  const same = await v.write<any>('UpdateVolumeBackupSettings', {
    server: sid,
    s3: settings({ access_key_id: '', secret_access_key: '', prefix: 'sf14b/' }),
  });
  assert.equal(same.s3.secret_set, true);
  // to another endpoint or bucket: refused, and the error says to enter them again
  for (const moved of [{ endpoint: 'https://s3.attacker.example' }, { bucket: 'sf14-other-bucket' }]) {
    await assert.rejects(
      v.write('UpdateVolumeBackupSettings', { server: sid, s3: settings({ ...moved, access_key_id: '', secret_access_key: '' }) }),
      /400.*endpoint or bucket changed: enter the access key id and the secret access key again/,
      JSON.stringify(moved),
    );
  }
  // the stored ones still point where they were entered for
  const now = await v.read<any>('GetVolumeBackupSettings', { server: sid });
  assert.equal(now.s3.endpoint, s3.url);
  assert.equal(now.s3.bucket, s3.bucket);
  // with the keys entered again, a move is taken
  const ok = await v.write<any>('UpdateVolumeBackupSettings', { server: sid, s3: settings({ prefix: 'sf14/' }) });
  assert.equal(ok.s3.prefix, 'sf14/');
});

test('an S3 restore stops downloading past the size recorded for the backup', { timeout: 180_000 }, async () => {
  await v.write('UpdateVolumeBackupSettings', { server: sid, s3: settings() });
  const u = await v.run('BackupVolume', { server: sid, volume: SRC, destination: 's3' });
  assert.ok(u.success, v.logsOf(u));
  const [b] = await v.read<any[]>('ListVolumeBackups', { server: sid, volume: SRC });
  assert.ok(b.archive_size > 0 && b.archive_size < 10_000, String(b.archive_size));
  // the stored archive, by its name (encrypted by default: .tar.gz.vgb)
  const key = `sf14/volumes/${sid}/${SRC}/${b.archive}`;
  assert.ok(s3.objects.has(key));
  // the object swapped for one 8 MiB long: the download is cut at the recorded size (and 64 KiB), never kept whole
  s3.objects.set(key, Buffer.alloc(8 * 1024 * 1024, 0x41));
  const r = await v.run('RestoreVolume', { server: sid, backup: b.id, target: NEW, new: true });
  assert.equal(r.success, false);
  assert.match(v.logsOf(r), new RegExp(`The download is larger than the ${b.archive_size} bytes recorded when the backup was made`));
  assert.equal(docker('volume', 'inspect', NEW), '', 'nothing was made');
});
