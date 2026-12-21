/**
 * Volume backups and edits against a real Core (its embedded agent on the sandboxed dind at tcp://127.0.0.1:23750) and
 * a fake S3 on 127.0.0.1 (fake-s3.ts; never the real one): a backup to the server's folder and to S3 (in parts),
 * restored into a new volume identically; a running container refused unless stopped; a rule's retention; tampered
 * archives refused; the alert; a schedule; who may do what; and the file edits. Volumes and containers made here are
 * named g3-<run>-* (P) and removed.
 *
 *   VIGIL_TEST_PORT_BASE=22400 VIGIL_TEST_PORT_COUNT=50 VIGIL_TEST_DATA_PREFIX=/tmp/vigil-g3- \
 *     node --test --test-concurrency=1 packages/core/test/volumes.test.ts
 */
import { DIND as DOCKER_HOST } from './dind.ts';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { RUN, runHostCommand, startCore, type Vigil } from './helpers.ts';
import { startFakeS3, type FakeS3 } from './fake-s3.ts';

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
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(
  what: string,
  f: () => Promise<T | undefined | null | false> | T | undefined | null | false,
  ms = 60_000,
  every = 500,
): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const r = await f();
    if (r) return r as T;
    if (Date.now() - t0 > ms) throw new Error(`Timed out waiting for ${what}`);
    await sleep(every);
  }
}

// its Docker names carry the run's tag (helpers.ts RUN): another run's suite on the same dind never meets them
const P = `g3-${RUN}-`;
const SRC = `${P}src`;
const BIG = `${P}big`;
const EDIT = `${P}edit`;
const VOLUMES = [SRC, BIG, EDIT, `${P}new1`, `${P}new2`, `${P}new3`, `${P}new4`, `${P}sched-a`];
const CONTAINER = `${P}user`;

// a volume with what a tar can get wrong: a link, an empty folder, spaces and unicode, modes, owners, an old time
const FILL = [
  'cd /v',
  'mkdir -p sub/empty',
  'printf "hello\\n" > "sub/a file ü.txt"',
  'chmod 640 "sub/a file ü.txt"',
  'chown 999:998 "sub/a file ü.txt"',
  'ln -s "a file ü.txt" sub/link',
  'chown 33:33 sub',
  'chmod 1777 sub/empty',
  'printf "top secret\\n" > secret',
  'chmod 600 secret',
  'chown 1234:1234 secret',
  'touch -d "2020-01-02 03:04:05" secret',
].join(' && ');
// every entry: path, mode, owner, type, and for files size, time and contents (folders' times move as files are made)
const LIST =
  'cd /v && find . | sort | while IFS= read -r f; do if [ -L "$f" ]; then stat -c "%n|%a|%u|%g|%F|%N" "$f"; elif [ -d "$f" ]; then stat -c "%n|%a|%u|%g|%F" "$f"; else echo "$(stat -c "%n|%a|%u|%g|%s|%F|%Y" "$f")|$(md5sum < "$f" | cut -c1-32)"; fi; done';
// The S3 fixture and HTTP client share this event loop. Let them process socket closures while Docker hashes files.
async function listing(v: string) {
  const result = await runHostCommand('docker', ['run', '--rm', '-v', `${v}:/v:ro`, 'busybox:1.37', 'sh', '-c', LIST], {
    ...process.env,
    DOCKER_HOST,
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

let v: Vigil;
let s3: FakeS3;
let sid = '';

before(async () => {
  for (const x of VOLUMES) tryDocker('volume', 'rm', '-f', x);
  tryDocker('rm', '-f', CONTAINER);
  s3 = await startFakeS3();
  v = await startCore({});
  sid = (await v.read<any[]>('ListServers'))[0].id;
  // these are plain backups (encryption turned off); encrypted ones are
  // backups-encrypted.test.ts's
  await v.write('UpdateBackupEncryption', { encrypt: false });
  docker('volume', 'create', '--label', 'g3.purpose=test', SRC);
  docker('run', '--rm', '-v', `${SRC}:/v`, 'busybox:1.37', 'sh', '-c', FILL);
  docker('volume', 'create', BIG);
  docker(
    'run',
    '--rm',
    '-v',
    `${BIG}:/v`,
    'busybox:1.37',
    'sh',
    '-c',
    `${FILL} && dd if=/dev/urandom of=big.bin bs=1048576 count=20 2>/dev/null`,
  );
});

after(async () => {
  tryDocker('rm', '-f', CONTAINER);
  for (const x of VOLUMES) tryDocker('volume', 'rm', '-f', x);
  await v?.stop();
  await s3?.close();
});

const backupsOf = (volume: string) => v.read<any[]>('ListVolumeBackups', { server: sid, volume });
const backupDir = (volume: string) => join(v.dataDir, 'agent', 'volume-backups', volume);

test(
  'a backup to the server folder restores into a new volume identically, and its run names paths, not contents',
  { timeout: 180_000 },
  async () => {
    const u = await v.run('BackupVolume', { server: sid, volume: SRC });
    assert.ok(u.success, v.logsOf(u));
    const [b] = await backupsOf(SRC);
    assert.equal(b.destination, 'local');
    assert.equal(b.volume, SRC);
    assert.equal(b.server.id, sid);
    assert.match(b.sha256, /^[0-9a-f]{64}$/);
    assert.ok(b.archive_size > 0 && b.tar_size > 0);
    assert.equal(b.labels['g3.purpose'], 'test');
    assert.deepEqual(b.containers, []);
    // on disk: the archive and its manifest, the folder 0700, each file 0600, the checksum the one Core keeps
    const stamp = b.id.split('/').pop();
    const archive = join(backupDir(SRC), `${stamp}.tar.gz`);
    assert.equal(createHash('sha256').update(readFileSync(archive)).digest('hex'), b.sha256);
    assert.equal(statSync(archive).mode & 0o777, 0o600);
    assert.equal(statSync(backupDir(SRC)).mode & 0o777, 0o700);
    const manifest = JSON.parse(readFileSync(join(backupDir(SRC), `${stamp}.json`), 'utf8'));
    assert.equal(manifest.sha256, b.sha256);
    assert.equal(manifest.volume, SRC);
    assert.equal(manifest.server.name, 'local');

    const r = await v.run('RestoreVolume', { server: sid, backup: b.id, target: `${P}new1`, new: true });
    assert.ok(r.success, v.logsOf(r));
    const want = await listing(SRC);
    assert.match(want, /sub\/a file ü.txt\|640\|999\|998\|6\|regular file/);
    assert.match(want, /\.\/secret\|600\|1234\|1234\|11\|regular file\|1577934245/);
    assert.match(want, /sub\/empty\|1777\|0\|0\|directory/);
    assert.match(want, /sub\/link\|777\|0\|0\|symbolic link\|'\.\/sub\/link' -> 'a file ü.txt'/);
    assert.equal(await listing(`${P}new1`), want);
    assert.match(docker('volume', 'inspect', '-f', '{{json .Labels}}', `${P}new1`), /g3.purpose/);
    // the Activity say what was done, never what is in the volume
    assert.doesNotMatch(JSON.stringify(u) + JSON.stringify(r), /top secret|hello\\n/);
  },
);

test('a running container: a restore is refused unless it is stopped; stopped, it starts again after', { timeout: 180_000 }, async () => {
  docker('run', '-d', '--name', CONTAINER, '-v', `${SRC}:/data`, 'busybox:1.37', 'sleep', '3600');
  const running = () => docker('inspect', '-f', '{{.State.Running}}', CONTAINER).trim() === 'true';
  const [b] = await backupsOf(SRC);
  const refused = await v.run('RestoreVolume', { server: sid, backup: b.id });
  assert.equal(refused.success, false);
  assert.match(v.logsOf(refused), new RegExp(`${CONTAINER} uses ${SRC} and is running`));
  assert.ok(running());
  const r = await v.run('RestoreVolume', { server: sid, backup: b.id, stop: true });
  assert.ok(r.success, v.logsOf(r));
  assert.match(v.logsOf(r), new RegExp(`Stopped ${CONTAINER}[\\s\\S]*Started ${CONTAINER}`));
  assert.ok(running());
  assert.equal(await listing(SRC), await listing(`${P}new1`));
  // a live backup says so; with stop, the container is stopped for it and started again
  const live = await v.run('BackupVolume', { server: sid, volume: SRC });
  assert.match(v.logsOf(live), new RegExp(`Copied while ${CONTAINER} runs`));
  const quiet = await v.run('BackupVolume', { server: sid, volume: SRC, stop: true });
  assert.ok(quiet.success, v.logsOf(quiet));
  const [newest] = await backupsOf(SRC);
  assert.deepEqual(newest.stopped, [CONTAINER]);
  assert.deepEqual(newest.containers, [CONTAINER]);
  assert.ok(running());
  docker('rm', '-f', CONTAINER);
});

test(
  'S3: a backup goes up in parts, restores identically, downloads through Core, and the keys are never returned',
  { timeout: 300_000 },
  async () => {
    const set = await v.write<any>('UpdateVolumeBackupSettings', {
      server: sid,
      s3: {
        endpoint: s3.url,
        bucket: s3.bucket,
        region: s3.region,
        prefix: 'g3/',
        access_key_id: s3.key,
        secret_access_key: s3.secret,
        allow_http: true,
      },
    });
    for (const got of [set, await v.read('GetVolumeBackupSettings', { server: sid })]) {
      assert.equal(got.s3.bucket, s3.bucket);
      assert.equal(got.s3.secret_set, true);
      assert.ok(!JSON.stringify(got).includes(s3.secret) && !JSON.stringify(got).includes(s3.key), 'keys returned');
    }
    const u = await v.run('BackupVolume', { server: sid, volume: BIG, destination: 's3' }, 300_000);
    assert.ok(u.success, v.logsOf(u));
    assert.ok(s3.parts() >= 3, `a 20 MB archive goes up in parts (${s3.parts()})`);
    assert.ok(
      s3.requests.every((r) => r.ok),
      JSON.stringify(s3.requests.filter((r) => !r.ok)),
    );
    const [b] = await backupsOf(BIG);
    assert.equal(b.destination, 's3');
    const key = `g3/volumes/${sid}/${BIG}/${b.id.split('/').pop()}`;
    assert.equal(
      createHash('sha256')
        .update(s3.objects.get(`${key}.tar.gz`)!)
        .digest('hex'),
      b.sha256,
    );
    assert.equal(JSON.parse(s3.objects.get(`${key}.json`)!.toString()).sha256, b.sha256);
    assert.match(b.where, new RegExp(`^s3://${s3.bucket}/${key}\\.tar\\.gz$`));

    const r = await v.run('RestoreVolume', { server: sid, backup: b.id, target: `${P}new2`, new: true }, 300_000);
    assert.ok(r.success, v.logsOf(r));
    assert.equal(await listing(`${P}new2`), await listing(BIG));

    // the download: streamed through Core, named safely, the same bytes
    const res = await v.fetch(`/volume-data/backup/download?server=${sid}&id=${encodeURIComponent(b.id)}`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'application/gzip');
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const disp = res.headers.get('content-disposition') ?? '';
    assert.match(disp, new RegExp(`^attachment; filename="${BIG}-\\d{8}T\\d{6}Z-[0-9a-f]{4}\\.tar\\.gz"; filename\\*=UTF-8''${BIG}-`));
    const body = Buffer.from(await res.arrayBuffer());
    assert.equal(createHash('sha256').update(body).digest('hex'), b.sha256);
    // a local one too
    const [l] = await backupsOf(SRC);
    const lr = await v.fetch(`/volume-data/backup/download?server=${sid}&id=${encodeURIComponent(l.id)}`);
    assert.equal(
      createHash('sha256')
        .update(Buffer.from(await lr.arrayBuffer()))
        .digest('hex'),
      l.sha256,
    );
    // a cross-site page cannot fetch it with the person's cookie
    const xs = await v.fetch(`/volume-data/backup/download?server=${sid}&id=${encodeURIComponent(l.id)}`, {
      headers: { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' },
    });
    assert.equal(xs.status, 403);
    // an id Core did not make is not served
    assert.equal(
      (await v.fetch(`/volume-data/backup/download?server=${sid}&id=${encodeURIComponent('local:../../x/20261119T030405Z-ab12')}`)).status,
      404,
    );

    // no key in any Update of this server
    const ups = await v.read<any[]>('ListActivity', { target: { type: 'Server', id: sid }, limit: 100 });
    for (const x of ups) {
      const full = JSON.stringify(await v.read('GetRun', { id: x.id }));
      assert.ok(!full.includes(s3.secret) && !full.includes(s3.key), `${x.operation} carries a key`);
    }
  },
);

test('a tampered archive is refused before the volume is touched: in the folder and in S3', { timeout: 180_000 }, async () => {
  const u = await v.run('BackupVolume', { server: sid, volume: SRC });
  assert.ok(u.success);
  const [b] = await backupsOf(SRC);
  const file = join(backupDir(SRC), `${b.id.split('/').pop()}.tar.gz`);
  const bytes = readFileSync(file);
  bytes[bytes.length - 20] ^= 0xff;
  writeFileSync(file, bytes);
  const r = await v.run('RestoreVolume', { server: sid, backup: b.id, target: `${P}new3`, new: true });
  assert.equal(r.success, false);
  assert.match(v.logsOf(r), /checksum .* is not the one recorded when it was made/);
  assert.equal(tryDocker('volume', 'inspect', `${P}new3`), '', 'nothing was made');

  // in S3: the archive and its manifest replaced together (the checksum Core recorded still tells)
  const [sb] = await backupsOf(BIG);
  const key = `g3/volumes/${sid}/${BIG}/${sb.id.split('/').pop()}`;
  const evil = Buffer.from('not the backup');
  s3.objects.set(`${key}.tar.gz`, evil);
  s3.objects.set(`${key}.json`, Buffer.from(JSON.stringify({ sha256: createHash('sha256').update(evil).digest('hex') })));
  const rs = await v.run('RestoreVolume', { server: sid, backup: sb.id, target: `${P}new3`, new: true });
  assert.equal(rs.success, false);
  assert.match(v.logsOf(rs), /checksum/);
  assert.equal(tryDocker('volume', 'inspect', `${P}new3`), '');
});

test('a rule keeps its last 2 backups of a volume and lets the older ones go; other backups stay', { timeout: 180_000 }, async () => {
  const before = (await backupsOf(SRC)).map((b) => b.id);
  const set = await v.write<any>('UpdateVolumeBackupSettings', {
    server: sid,
    rules: [{ volumes: SRC, schedule: 'every day at 03:00', keep_last: 2, keep_days: 0, destination: 'local' }],
  });
  const rule = set.rules[0];
  assert.ok(rule.id && rule.next_run > Date.now(), JSON.stringify(set.rules));
  for (let i = 0; i < 3; i++) {
    const u = await v.run('BackupVolume', { server: sid, volume: SRC, rule: rule.id });
    assert.ok(u.success, v.logsOf(u));
    if (i === 2) assert.match(v.logsOf(u), new RegExp(`Retention[\\s\\S]*Deleted local:${SRC}/`));
    await sleep(1100);
  }
  const all = await backupsOf(SRC);
  const mine = all.filter((b) => b.rule === rule.id);
  assert.equal(mine.length, 2);
  for (const id of before)
    assert.ok(
      all.some((b) => b.id === id),
      `${id} (not the rule's) is kept`,
    );
  const onDisk = readdirSync(backupDir(SRC)).filter((f) => f.endsWith('.tar.gz'));
  assert.equal(onDisk.length, before.length + 2);
  // a rule that names S3 needs S3; a schedule Vigil cannot read is refused
  await assert.rejects(
    v.write('UpdateVolumeBackupSettings', { server: sid, rules: [{ volumes: SRC, schedule: 'now and then', destination: 'local' }] }),
    /cannot read the schedule/,
  );
  // so is cron that reads but would never run, and a step with no start
  for (const [schedule, why] of [
    ['0 70/5 * * * *', /starts outside the minutes/],
    ['0 0 31 2 *', /would never run/],
    ['0 /10 * * * *', /A step needs a start/],
  ] as const)
    await assert.rejects(
      v.write('UpdateVolumeBackupSettings', {
        server: sid,
        rules: [{ volumes: SRC, schedule, schedule_format: 'Cron', destination: 'local' }],
      }),
      (e: Error) => /cannot read the schedule/.test(e.message) && why.test(e.message),
      schedule,
    );
  await assert.rejects(
    v.write('UpdateVolumeBackupSettings', {
      server: sid,
      rules: [{ volumes: '\\(a)\\1\\', schedule: 'every day at 03:00', destination: 'local' }],
    }),
    /does not run/,
  );
});

test('a failed backup opens "Volume backup failed"; the next good one resolves it', { timeout: 180_000 }, async () => {
  assert.ok((await v.read<string[]>('ListAlertTypes')).includes('VolumeBackupFailed'));
  s3.fail = true;
  const f = await v.run('BackupVolume', { server: sid, volume: SRC, destination: 's3' });
  s3.fail = false;
  assert.equal(f.success, false);
  assert.match(v.logsOf(f), /S3 said 500 InternalError/);
  const open = await until('the alert', async () =>
    (await v.read<any[]>('ListAlerts', { query: { type: 'VolumeBackupFailed', resolved: false } })).find((a) => a.data.volume === SRC),
  );
  assert.equal(open.target.id, sid);
  assert.equal(open.level, 'Critical');
  const ok = await v.run('BackupVolume', { server: sid, volume: SRC, destination: 's3' });
  assert.ok(ok.success, v.logsOf(ok));
  await until('the alert resolved', async () => (await v.read<any>('GetAlert', { id: open.id })).resolved);
});

test('a schedule backs up the volumes its pattern takes, as whoever saved the rule', { timeout: 120_000 }, async () => {
  docker('volume', 'create', `${P}sched-a`);
  const set = await v.write<any>('UpdateVolumeBackupSettings', {
    server: sid,
    rules: [{ volumes: `${P}sched-*`, schedule_format: 'Cron', schedule: '*/2 * * * * *', keep_last: 1, destination: 'local' }],
  });
  const rule = set.rules[0];
  const b = await until('a scheduled backup', async () => (await backupsOf(`${P}sched-a`)).find((x) => x.rule === rule.id), 60_000);
  assert.equal(b.by, 'System');
  const ups = await v.read<any[]>('ListActivity', { target: { type: 'Server', id: sid }, operation: 'BackupVolume', limit: 20 });
  assert.ok(ups.some((u) => u.operator === 'System' || /System/.test(JSON.stringify(u))));
  await v.write('UpdateVolumeBackupSettings', { server: sid, rules: [] });
  await sleep(2500);
  const n = (await backupsOf(`${P}sched-a`)).length;
  await sleep(3000);
  assert.equal((await backupsOf(`${P}sched-a`)).length, n, 'no run once the rule is gone');
});

test(
  'deleting a volume needs Manage on the server: Operate is refused before a run starts, and the volume stays',
  { timeout: 120_000 },
  async () => {
    // only this file's own volume is ever at stake: the prunes that take the same level (registry-and-names-unit) are not
    // called here, because the dind is shared with other suites
    const vol = `${P}gone`;
    docker('volume', 'create', vol);
    try {
      await v.as('g3-operator', 'g3-operator-password-1');
      const user = (await v.read<any[]>('ListUsers')).find((x) => x.username === 'g3-operator');
      await v.write('UpdateUserCreateRights', { user: user.id, enabled: true });
      const grant = (level: string) =>
        v.write('GrantOnResource', {
          user_target: { type: 'User', id: user.id },
          resource_target: { type: 'Server', id: sid },
          permission: { level },
        });
      const o = await v.as('g3-operator', 'g3-operator-password-1');
      for (const level of ['View', 'Operate']) {
        await grant(level);
        await assert.rejects(o.execute('DeleteVolume', { server: sid, volume: vol, force: true }), /403/, `${level}: DeleteVolume`);
      }
      assert.ok(docker('volume', 'inspect', '--format', '{{.Name}}', vol).includes(vol), 'the volume is still there');
      await grant('Manage');
      const started = await o.execute<any>('DeleteVolume', { server: sid, volume: vol });
      const done = await v.waitUpdate(started.id);
      assert.ok(done.success, v.logsOf(done));
      assert.equal(tryDocker('volume', 'inspect', vol), '');
    } finally {
      tryDocker('volume', 'rm', '-f', vol);
    }
  },
);

test(
  'a person with View on the server lists backups, and cannot back up, restore, download, delete, change the rules or edit files',
  { timeout: 120_000 },
  async () => {
    await v.as('g3-reader', 'g3-reader-password-1');
    const user = (await v.read<any[]>('ListUsers')).find((x) => x.username === 'g3-reader');
    await v.write('UpdateUserCreateRights', { user: user.id, enabled: true });
    const r = await v.as('g3-reader', 'g3-reader-password-1');
    const [b] = await backupsOf(SRC);
    for (const level of ['View', 'Operate']) {
      await v.write('GrantOnResource', {
        user_target: { type: 'User', id: user.id },
        resource_target: { type: 'Server', id: sid },
        permission: { level },
      });
      const listed = await r.read<any[]>('ListVolumeBackups', { server: sid, volume: SRC });
      assert.ok(listed.length > 0);
      const st = await r.read<any>('GetVolumeBackupSettings', { server: sid });
      assert.ok(!JSON.stringify(st).includes(s3.secret) && !JSON.stringify(st).includes(s3.key));
      await assert.rejects(r.execute('BackupVolume', { server: sid, volume: SRC }), /403/, `${level}: BackupVolume`);
      await assert.rejects(
        r.execute('RestoreVolume', { server: sid, backup: b.id, target: `${P}new4`, new: true }),
        /403/,
        `${level}: RestoreVolume`,
      );
      await assert.rejects(r.write('DeleteVolumeBackup', { server: sid, backup: b.id }), /403/);
      await assert.rejects(r.write('UpdateVolumeBackupSettings', { server: sid, rules: [] }), /403/);
      await assert.rejects(r.write('WriteVolumeFile', { server: sid, volume: SRC, path: 'x.txt', contents: 'x' }), /403/);
      await assert.rejects(r.write('CreateVolumeFolder', { server: sid, volume: SRC, path: 'x' }), /403/);
      await assert.rejects(r.write('MoveVolumeFile', { server: sid, volume: SRC, from: 'secret', to: 'x' }), /403/);
      await assert.rejects(r.write('DeleteVolumeFile', { server: sid, volume: SRC, path: 'secret' }), /403/);
      const dl = await fetch(`${v.url}/volume-data/backup/download?server=${sid}&id=${encodeURIComponent(b.id)}`, {
        headers: { cookie: r.cookie },
      });
      assert.equal(dl.status, 403, `${level}: download`);
      const up = await fetch(`${v.url}/volume-data/files/upload?server=${sid}&volume=${SRC}&path=x.bin`, {
        method: 'POST',
        headers: { cookie: r.cookie, 'x-vigil-upload': '1', 'content-type': 'application/octet-stream' },
        body: 'x',
      });
      assert.equal(up.status, 403, `${level}: upload`);
    }
    assert.equal(tryDocker('volume', 'inspect', `${P}new4`), '');
    assert.ok(
      (await backupsOf(SRC)).some((x) => x.id === b.id),
      'the backup is still there',
    );
  },
);

test(
  'file edits: write text, a new folder, move, delete and upload; owners kept; Activity name paths only',
  { timeout: 180_000 },
  async () => {
    docker('volume', 'create', EDIT);
    docker(
      'run',
      '--rm',
      '-v',
      `${EDIT}:/v`,
      'busybox:1.37',
      'sh',
      '-c',
      'chown 70:70 /v && printf "A=1\\n" > /v/app.env && chown 999:999 /v/app.env && chmod 640 /v/app.env && printf "a\\000b" > /v/bin.dat',
    );
    const stat = (p: string) => docker('run', '--rm', '-v', `${EDIT}:/v:ro`, 'busybox:1.37', 'stat', '-c', '%u:%g %a %s', `/v/${p}`).trim();
    const w = (path: string, contents: string) => v.write('WriteVolumeFile', { server: sid, volume: EDIT, path, contents });
    // an existing file keeps its owner and mode
    await w('app.env', 'A=2\nTOKEN_VALUE=g3-not-in-any-log\n');
    assert.equal(stat('app.env'), `999:999 640 ${'A=2\nTOKEN_VALUE=g3-not-in-any-log\n'.length}`);
    // (the viewer reads as nobody, so a 640 file of another owner is read here with docker)
    assert.equal(docker('run', '--rm', '-v', `${EDIT}:/v:ro`, 'busybox:1.37', 'cat', '/v/app.env'), 'A=2\nTOKEN_VALUE=g3-not-in-any-log\n');
    await assert.rejects(w('conf/new.env', 'x'), /no such folder/);
    await v.write('CreateVolumeFolder', { server: sid, volume: EDIT, path: 'conf' });
    assert.match(stat('conf'), /^70:70 /, 'a new folder belongs to its parent folder’s owner');
    await w('conf/new.env', 'B=1\n');
    assert.match(stat('conf/new.env'), /^70:70 644 4$/);
    assert.equal((await v.read('ReadVolumeFile', { server: sid, volume: EDIT, path: 'conf/new.env' })).contents, 'B=1\n');
    await assert.rejects(w('bin.dat', 'x'), /not text/);
    await assert.rejects(w('../escape.txt', 'x'), /leave the volume/);
    await assert.rejects(w('big.txt', 'x'.repeat(256 * 1024 + 1)), /256 KB/);
    await assert.rejects(v.write('CreateVolumeFolder', { server: sid, volume: EDIT, path: 'conf' }), /already there/);
    await v.write('MoveVolumeFile', { server: sid, volume: EDIT, from: 'conf/new.env', to: 'moved.env' });
    await assert.rejects(v.write('MoveVolumeFile', { server: sid, volume: EDIT, from: 'moved.env', to: 'app.env' }), /already there/);
    await v.write('DeleteVolumeFile', { server: sid, volume: EDIT, path: 'conf' });
    await assert.rejects(v.write('DeleteVolumeFile', { server: sid, volume: EDIT, path: 'conf' }), /nothing of that name/);

    // links made inside the volume never lead an edit out of it; deleting a link removes the link only
    docker(
      'run',
      '--rm',
      '-v',
      `${EDIT}:/v`,
      'busybox:1.37',
      'sh',
      '-c',
      'mkdir /v/d && ln -s /etc /v/etc-link && ln -s ../.. /v/d/up && ln -s /etc/hostname /v/host',
    );
    await assert.rejects(w('etc-link/passwd', 'x'), /through a link/);
    await assert.rejects(w('d/up/x', 'x'), /through a link/);
    await assert.rejects(w('host', 'x'), /is a link/);
    await assert.rejects(v.write('CreateVolumeFolder', { server: sid, volume: EDIT, path: 'etc-link/new' }), /through a link/);
    await assert.rejects(
      v.write('MoveVolumeFile', { server: sid, volume: EDIT, from: 'bin.dat', to: 'etc-link/bin.dat' }),
      /through a link/,
    );
    await assert.rejects(v.write('MoveVolumeFile', { server: sid, volume: EDIT, from: 'd', to: 'd/inside' }), /into itself/);
    await assert.rejects(v.write('DeleteVolumeFile', { server: sid, volume: EDIT, path: 'etc-link/hostname' }), /through a link/);
    await v.write('DeleteVolumeFile', { server: sid, volume: EDIT, path: 'etc-link' });
    await v.write('DeleteVolumeFile', { server: sid, volume: EDIT, path: 'host' });
    await v.write('DeleteVolumeFile', { server: sid, volume: EDIT, path: 'd' });
    assert.equal(
      docker('run', '--rm', '-v', `${EDIT}:/v:ro`, 'busybox:1.37', 'sh', '-c', 'ls -A /v | sort | tr "\\n" " "').trim(),
      'app.env bin.dat moved.env',
    );

    // an upload: streamed, the bytes as sent; refused without the page's header, over the cap, or onto a name in use
    const data = Buffer.alloc(700 * 1024);
    for (let i = 0; i < data.length; i++) data[i] = (i * 7919) % 251;
    const up = (path: string, headers: Record<string, string> = { 'x-vigil-upload': '1' }) =>
      v.fetch(`/volume-data/files/upload?server=${sid}&volume=${EDIT}&path=${encodeURIComponent(path)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/octet-stream', ...headers },
        body: data,
      });
    const ok = await up('conf2 ü/data.bin').catch((e) => e);
    assert.equal((ok as Response).status, 400, 'its folder is not there yet');
    const good = await up('data ü.bin');
    assert.equal(good.status, 200, await good.clone().text());
    assert.equal(((await good.json()) as { size: number }).size, data.length);
    const back = docker(
      'run',
      '--rm',
      '-v',
      `${EDIT}:/v:ro`,
      'busybox:1.37',
      'sh',
      '-c',
      'sha256sum < "/v/data ü.bin" | cut -c1-64',
    ).trim();
    assert.equal(back, createHash('sha256').update(data).digest('hex'));
    assert.equal((await up('data ü.bin')).status, 400, 'a name in use');
    assert.equal((await up('../out.bin')).status, 400);
    assert.equal((await up('x.bin', {})).status, 403, 'no x-vigil-upload header: a form on another site');
    assert.equal((await up('x.bin', { 'x-vigil-upload': '1', origin: 'https://evil.example' })).status, 403);
    const tooBig = await new Promise<number>((resolve, reject) => {
      const req = request(
        `${v.url}/volume-data/files/upload?server=${sid}&volume=${EDIT}&path=huge.bin`,
        {
          method: 'POST',
          headers: {
            cookie: v.cookie,
            'x-vigil-upload': '1',
            'content-type': 'application/octet-stream',
            'content-length': String(600 * 1024 * 1024),
          },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
          req.destroy();
        },
      );
      req.on('error', reject);
      req.write(Buffer.alloc(1024));
    });
    assert.equal(tooBig, 413);
    assert.equal(
      tryDocker('run', '--rm', '-v', `${EDIT}:/v:ro`, 'busybox:1.37', 'ls', '-A', '/v').split('\n').filter(Boolean).sort().join(' '),
      'app.env bin.dat data ü.bin moved.env',
    );

    // every edit is recorded in Activity on the server, with the path and never the contents
    const ups = await v.read<any[]>('ListActivity', { target: { type: 'Server', id: sid }, limit: 100 });
    const ops = new Set(ups.map((u) => u.operation));
    for (const op of ['WriteVolumeFile', 'CreateVolumeFolder', 'MoveVolumeFile', 'DeleteVolumeFile', 'UploadVolumeFile'])
      assert.ok(ops.has(op), op);
    for (const u of ups.filter((x) => /Volume(File|Folder)$/.test(x.operation))) {
      const full = JSON.stringify(await v.read('GetRun', { id: u.id }));
      assert.ok(!full.includes('g3-not-in-any-log'), `${u.operation} logs contents`);
    }
  },
);
