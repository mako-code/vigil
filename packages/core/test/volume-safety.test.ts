/**
 * What a backup took, a restore gives back, and nothing is lost on the way: odd paths and links, very many files, a full
 * volume, containers that restart or are paused, swarm services, two backups at once, a dead S3. On the dind.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { RUN, startCore, type Vigil } from './helpers.ts';
import { dind, ensureSwarmManager } from './dind.ts';
import { ensure } from './images.ts';
import { startFakeS3, type FakeS3 } from './fake-s3.ts';

const P = `vs-${RUN}-`;
const BOX = 'busybox:1.37';
const S = { server: 'local' };
const tryDind = (...a: string[]) => {
  try {
    return dind(...a);
  } catch {
    return '';
  }
};
const sh = (volume: string, script: string) => dind('run', '--rm', '-v', `${volume}:/v`, BOX, 'sh', '-c', `cd /v; ${script}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, f: () => T | Promise<T>, ms = 60_000): Promise<NonNullable<Awaited<T>>> {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(250)) {
    const r = await f();
    if (r) return r as NonNullable<Awaited<T>>;
  }
  throw new Error(`Timed out waiting for ${what}`);
}

let v: Vigil;
let s3: FakeS3;
const sweep = () => {
  for (const id of tryDind('service', 'ls', '-q', '--filter', `name=${P}`).split('\n').filter(Boolean)) tryDind('service', 'rm', id);
  for (const id of tryDind('ps', '-aq', '--filter', `name=${P}`).split('\n').filter(Boolean)) tryDind('rm', '-f', id);
  for (const n of tryDind('volume', 'ls', '-q', '--filter', `name=${P}`).split('\n').filter(Boolean)) tryDind('volume', 'rm', '-f', n);
};
before(async () => {
  ensure(BOX);
  sweep();
  s3 = await startFakeS3();
  v = await startCore({});
});
after(async () => {
  await v?.stop();
  await s3?.close();
  // a removed service's containers go a moment later, and hold their volumes until then
  sweep();
  await sleep(3000);
  sweep();
});

const make = (name: string, script = 'true') => {
  dind('volume', 'create', P + name);
  sh(P + name, script);
  return P + name;
};
const backup = async (volume: string, o: object = {}) => {
  const u = await v.run('BackupVolume', { ...S, volume, ...o });
  assert.ok(u.success, v.logsOf(u));
  return (await v.read<any[]>('ListVolumeBackups', { ...S, volume }))[0];
};
// what is there; without the times of links, and of a folder with a hard link in it (busybox's tar makes those at the end)
const LIST = `find . -mindepth 1 | sort | while IFS= read -r f; do if [ -L "$f" ]; then stat -c '%N %a %u:%g' "$f"; elif [ "$f" = ./d ]; then stat -c '%n %a %u:%g' "$f"; else stat -c '%n %a %u:%g %F %s %Y' "$f"; fi; [ -f "$f" ] && [ ! -L "$f" ] && md5sum < "$f"; done; stat -c '%a %u:%g' .`;

test('odd paths and links come back as they were, into a new volume and over the old one', { timeout: 180_000 }, async () => {
  const deep = '0'.repeat(97);
  const vol = make(
    'odd',
    `chmod 700 .; chown 999:999 .; mkdir -p ${deep}/sub ${'1'.repeat(95)} rel/1/public ro d; echo a > ${deep}/sub/x; echo b > ${'1'.repeat(95)}/..data; echo page > rel/1/public/i.html
     ln -s rel/1 current; ln -s current/public web; ln -s /var/log/app.log app.log; ln -s ../../up out; ln app.log same.log 2>/dev/null; echo hl > d/f; ln d/f d/hard; mkfifo pipe
     printf x > "$(printf 'n\\374.txt')"; printf y > "$(printf 'line\\nbreak')"; touch -d '2020-01-02 03:04:05' ro d/f; chmod 555 ro; touch -d '2021-01-02 03:04:05' rel/1`,
  );
  const want = sh(vol, LIST);
  const b = await backup(vol);
  const fresh = await v.run('RestoreVolume', { ...S, backup: b.id, target: `${P}odd2`, new: true });
  assert.ok(fresh.success, v.logsOf(fresh));
  assert.equal(sh(`${P}odd2`, LIST), want);
  sh(vol, 'rm -rf web rel; echo changed > d/f; echo new > .hidden; ln -s / evil');
  const over = await v.run('RestoreVolume', { ...S, backup: b.id });
  assert.ok(over.success, v.logsOf(over));
  assert.equal(sh(vol, LIST), want);
  // single files: one refused link takes nothing else with it, and is named
  const some = await v.run('RestoreVolumeFiles', { ...S, backup: b.id, paths: ['rel', 'web', 'app.log'], into: 'back' });
  assert.ok(some.success, v.logsOf(some));
  assert.match(v.logsOf(some), /Left out: app\.log: a link to \/var\/log\/app\.log, outside the volume/);
  assert.equal(sh(vol, 'cat back/rel/1/public/i.html; readlink back/web; ls back').trim(), 'page\ncurrent/public\nrel\nweb');
  const none = await v.run('RestoreVolumeFiles', { ...S, backup: b.id, paths: ['app.log'], into: 'back2' });
  assert.equal(none.success, false);
  assert.match(v.logsOf(none), /Nothing that was chosen can be restored: a link to/);
  assert.equal(sh(vol, 'ls -d back2 2>/dev/null; true'), '');
});

test('a volume of very many files is restored in place, listed, and written over whole', { timeout: 300_000 }, async () => {
  const vol = make(
    'many',
    `awk 'BEGIN{for(i=1;i<=80000;i++)printf "session_%020d\\n",i}' | xargs touch; echo keep > session_00000000000000000001`,
  );
  const b = await backup(vol);
  sh(vol, 'rm session_00000000000000000001; touch extra');
  const u = await v.run('RestoreVolume', { ...S, backup: b.id });
  assert.ok(u.success, v.logsOf(u));
  assert.equal(sh(vol, 'ls | wc -l; cat session_00000000000000000001').trim(), '80000\nkeep');
  const top = await v.read<any>('BrowseVolume', { ...S, volume: vol });
  assert.equal(top.entries.length, 20_000);
  assert.equal(top.total, 80_000);
  const inBackup = await v.read<any>('ListVolumeBackupFiles', { ...S, backup: b.id });
  assert.deepEqual([inBackup.entries.length, inBackup.here], [20_000, 80_000]);

  // more names than were ever read back at once: every one is replaced, or none
  const long = make(
    'long',
    `D=${'d'.repeat(100)}/${'e'.repeat(100)}; mkdir -p $D; cd $D; awk 'BEGIN{for(i=1;i<=22000;i++){f=sprintf("file_%06d.txt",i);print "old">f;close(f)}}'`,
  );
  const lb = await backup(long);
  sh(long, 'cd */*; for f in *; do echo new > $f; done');
  const r = await v.run('RestoreVolumeFiles', { ...S, backup: lb.id, paths: ['d'.repeat(100)], overwrite: true });
  assert.ok(r.success, v.logsOf(r));
  assert.match(v.logsOf(r), /22000 already there, replaced as asked/);
  assert.equal(sh(long, 'find . -type f -exec cat {} + | sort | uniq -c').trim(), '22000 old');
});

test(
  'a restore there is no room for is refused before anything is cleared; a new volume is not left behind',
  { timeout: 120_000 },
  async () => {
    const b = await backup(make('big', 'dd if=/dev/urandom of=f bs=1M count=20 2>/dev/null'));
    dind('volume', 'create', '--opt', 'type=tmpfs', '--opt', 'device=tmpfs', '--opt', 'o=size=5m', `${P}tiny`);
    for (const [call, p] of [
      ['RestoreVolume', {}],
      ['RestoreVolumeFiles', { paths: ['f'] }],
    ] as const) {
      const u = await v.run(call, { ...S, backup: b.id, target: `${P}tiny`, ...p });
      assert.equal(u.success, false);
      assert.match(v.logsOf(u), /There is no room for it: it holds 20\.0 MB, and \S+ has room for 5\.00 MB\. Nothing was changed\./);
    }
    // an upload into it says what stopped it
    const up = await v.fetch(`/volume-data/files/upload?server=local&volume=${P}tiny&path=f`, {
      method: 'POST',
      headers: { 'x-vigil-upload': '1' },
      body: Buffer.alloc(8_000_000),
    });
    assert.match(((await up.json()) as { error: string }).error, /There is no room for it: the volume is full/);
  },
);

test(
  'a container that starts again and again, or is paused, is stopped for a restore and is as it was after',
  { timeout: 180_000 },
  async () => {
    const vol = make('loop', 'dd if=/dev/urandom of=base bs=1M count=300 2>/dev/null; echo 1 > zz_VERSION');
    const b = await backup(vol);
    dind(
      ...['run', '-d', '--restart', 'always', '--name', `${P}loop`, '-v', `${vol}:/v`, BOX],
      ...['sh', '-c', '[ -f /v/zz_VERSION ] || echo made >> /v/fresh_cluster; exit 1'],
    );
    await until('the restart loop', () => dind('inspect', '-f', '{{.State.Status}}', `${P}loop`).trim() === 'restarting');
    const refused = await v.run('RestoreVolume', { ...S, backup: b.id });
    assert.equal(refused.success, false);
    assert.match(v.logsOf(refused), /is running\. Choose to stop it/);
    const u = await v.run('RestoreVolume', { ...S, backup: b.id, stop: true });
    assert.ok(u.success, v.logsOf(u));
    assert.match(v.logsOf(u), new RegExp(`Stopped ${P}loop[\\s\\S]*Restored[\\s\\S]*Started ${P}loop`));
    assert.equal(sh(vol, 'ls').trim(), 'base\nzz_VERSION');
    dind('rm', '-f', `${P}loop`);

    dind('run', '-d', '--name', `${P}paused`, '-v', `${vol}:/v`, BOX, 'sleep', '3600');
    dind('pause', `${P}paused`);
    assert.equal((await v.run('RestoreVolume', { ...S, backup: b.id })).success, false);
    const p = await v.run('RestoreVolume', { ...S, backup: b.id, stop: true });
    assert.ok(p.success, v.logsOf(p));
    assert.equal(dind('inspect', '-f', '{{.State.Status}}', `${P}paused`).trim(), 'paused');
    dind('rm', '-f', `${P}paused`);
  },
);

test('a file that goes away while a live volume is copied is no failure', { timeout: 120_000 }, async () => {
  const vol = make('churn', 'seq 1 3000 | xargs touch');
  dind(
    ...['run', '-d', '--name', `${P}churn`, '-v', `${vol}:/v`, BOX],
    ...['sh', '-c', 'i=0; while :; do i=$((i+1)); echo $i > /v/tmp.$i; rm -f /v/tmp.$((i-200)); done'],
  );
  let gone = 0;
  for (let i = 0; i < 4; i++) {
    const u = await v.run('BackupVolume', { ...S, volume: vol });
    assert.ok(u.success, v.logsOf(u));
    if (/went away while the volume was copied/.test(v.logsOf(u))) gone++;
  }
  assert.ok(gone > 0, 'no file went away in four backups');
  dind('rm', '-f', `${P}churn`);
});

test(
  'single files: a hard link gets its contents, folders their owner, a large owner stays, and no file goes for want of room',
  {
    timeout: 180_000,
  },
  async () => {
    const restore = (backup: string, paths: string[], o: object = {}) => v.run('RestoreVolumeFiles', { ...S, backup, paths, ...o });
    const vol = make(
      'some',
      `mkdir -p data app/up; echo precious > data/a.conf; ln data/a.conf data/b.conf; echo f > app/up/f; chown 200000000:4000000000 app/up/f
     chown 999:999 app app/up; chmod 700 app; chmod 750 app/up`,
    );
    const b = await backup(vol);
    sh(vol, 'echo edited > data/a.conf');
    const link = await restore(b.id, ['data/b.conf'], { overwrite: true });
    assert.ok(link.success, v.logsOf(link));
    assert.equal(sh(vol, 'cat data/a.conf data/b.conf').trim(), 'edited\nprecious');

    sh(vol, 'rm -rf app');
    const one = await restore(b.id, ['app/up/f']);
    assert.ok(one.success, v.logsOf(one));
    assert.equal(
      sh(vol, "stat -c '%n %a %u:%g' app app/up app/up/f").trim(),
      'app 700 999:999\napp/up 750 999:999\napp/up/f 644 200000000:4000000000',
    );

    // a full volume: replacing a small file makes room for nothing but itself
    const small = `${P}small`;
    dind('volume', 'create', '--opt', 'type=tmpfs', '--opt', 'device=tmpfs', '--opt', 'o=size=40m', small);
    dind('run', '-d', '--name', `${P}small`, '-v', `${small}:/v`, BOX, 'sleep', '3600');
    const inIt = (script: string) => dind('exec', `${P}small`, 'sh', '-c', `cd /v; ${script}`).trim();
    inIt('mkdir d; echo v1 > d/app.conf; dd if=/dev/urandom of=d/big bs=1M count=15 2>/dev/null');
    const s = await backup(small);
    inIt('rm d/big; echo v2 > d/app.conf; dd if=/dev/zero of=other bs=1M count=31 2>/dev/null');
    const no = await restore(s.id, ['d'], { overwrite: true });
    assert.equal(no.success, false);
    assert.match(v.logsOf(no), /There is no room for it.*Nothing was changed/);
    assert.equal(inIt('cat d/app.conf; ls d'), 'v2\napp.conf');
    // one that takes the place of itself has room
    inIt('rm other; dd if=/dev/zero of=d/big bs=1M count=15 2>/dev/null; dd if=/dev/zero of=other bs=1M count=20 2>/dev/null');
    const yes = await restore(s.id, ['d'], { overwrite: true });
    assert.ok(yes.success, v.logsOf(yes));
    assert.equal(inIt('cat d/app.conf'), 'v1');
    dind('rm', '-f', `${P}small`);
  },
);

test('two backups of one volume at once are two backups: the second waits', { timeout: 120_000 }, async () => {
  const vol = make('two', 'dd if=/dev/urandom of=f bs=1M count=200 2>/dev/null');
  const [a, b] = await Promise.all([1, 2].map(() => v.run('BackupVolume', { ...S, volume: vol })));
  assert.ok(a.success && b.success, v.logsOf(a) + v.logsOf(b));
  assert.match(v.logsOf(a) + v.logsOf(b), new RegExp(`${vol} is being backed up now: this goes on when that is done`));
  assert.equal((await v.read<any[]>('ListVolumeBackups', { ...S, volume: vol })).length, 2);
});

test('S3 that fails ends the backup at once, not when the whole volume was read', { timeout: 180_000 }, async () => {
  const vol = make('dead-s3', 'dd if=/dev/urandom of=f bs=1M count=1500 2>/dev/null');
  await v.write('UpdateVolumeBackupSettings', {
    ...S,
    s3: {
      endpoint: s3.url,
      bucket: s3.bucket,
      region: s3.region,
      prefix: 'x/',
      allow_http: true,
      access_key_id: s3.key,
      secret_access_key: s3.secret,
    },
  });
  const whole = await v.run('BackupVolume', { ...S, volume: vol });
  s3.fail = true;
  const u = await v.run('BackupVolume', { ...S, volume: vol, destination: 's3' });
  s3.fail = false;
  assert.equal(u.success, false);
  assert.match(v.logsOf(u), /S3 said 500/);
  const took = (x: any) => x.logs.find((l: any) => l.stage === 'Back up').end_ts - x.logs.find((l: any) => l.stage === 'Back up').start_ts;
  // (a second is what it takes to begin at all on a busy machine)
  assert.ok(took(u) < took(whole) / 2 + 1000, `${took(u)} ms of ${took(whole)} ms`);

  // its alert closes with its volume: no good backup of it can ever come
  const open = () =>
    v
      .read<any[]>('ListAlerts', { query: { type: 'VolumeBackupFailed', resolved: false } })
      .then((l) => l.filter((x) => x.data.volume === vol));
  await until('the alert', async () => (await open()).length === 1);
  const del = await v.run('DeleteVolume', { ...S, volume: vol });
  assert.ok(del.success, v.logsOf(del));
  assert.deepEqual(await open(), []);
});

test('what a killed agent left half written goes with the next backup', { timeout: 60_000 }, async () => {
  const vol = make('parts', 'echo 1 > f');
  await backup(vol);
  const dir = join(v.dataDir, 'agent', 'volume-backups', vol);
  const [old, live] = ['20260101T000000Z-aaaa.tar.gz.vgb.part', '20260101T000000Z-bbbb.tar.gz.vgb.part'].map((n) => join(dir, n));
  for (const f of [old!, live!]) writeFileSync(f, 'x');
  utimesSync(old!, new Date(Date.now() - 2 * 3_600_000), new Date(Date.now() - 2 * 3_600_000));
  await backup(vol);
  assert.deepEqual([existsSync(old!), existsSync(live!)], [false, true]);
  assert.equal(readdirSync(dir).filter((f) => f.endsWith('.tar.gz.vgb')).length, 2);
});

test(
  'reading a volume: private folders, a file of one long line, one that is not UTF-8; the agent lives on',
  { timeout: 120_000 },
  async () => {
    const vol = make(
      'read',
      `chmod 700 .; chown 999:999 .; mkdir -m 700 priv; echo s > priv/a; chmod 600 priv/a; printf 'n=M\\374ller\\n' > latin1; head -c 200000 /dev/zero | tr '\\0' a > min.js; ln -s priv l; ln -s /etc out; ln -s /etc/passwd pw; printf x > "$(printf 'a\\nb')"`,
    );
    const top = await v.read<any>('BrowseVolume', { ...S, volume: vol });
    assert.deepEqual(
      top.entries.map((e: any) => [e.name, e.dir]),
      [['l', true], ['out', true], ['priv', true], ['a\nb', false], ['latin1', false], ['min.js', false], ['pw', false]], // prettier-ignore
    );
    assert.deepEqual(
      (await v.read<any>('BrowseVolume', { ...S, volume: vol, path: 'l' })).entries.map((e: any) => e.name),
      ['a'],
    );
    await assert.rejects(v.read('BrowseVolume', { ...S, volume: vol, path: 'out' }), /There is no folder/);
    await assert.rejects(v.read('ReadVolumeFile', { ...S, volume: vol, path: 'pw' }), /not a file/);
    const get = (path: string) => v.read<any>('ReadVolumeFile', { ...S, volume: vol, path });
    assert.deepEqual(await get('priv/a'), { contents: 's\n', truncated: false, utf8: true });
    assert.equal((await get('latin1')).utf8, false);
    assert.equal((await get('min.js')).contents.length, 200_000);
    assert.doesNotMatch(v.output(), /panic:|agent stopped/);
    // reading changed nothing about who may read it
    assert.equal(sh(vol, 'stat -c "%a %u" . priv priv/a').trim(), '700 999\n700 0\n600 0');
  },
);

test(
  'a swarm service is scaled to 0 for a backup and back to what it was, also when the agent is killed',
  { timeout: 240_000 },
  async (t) => {
    if (!ensureSwarmManager()) return t.skip('the dind is no swarm manager');
    const vol = make('svc', 'dd if=/dev/urandom of=big bs=1M count=800 2>/dev/null');
    const svc = `${P}svc`;
    const mount = ['--mount', `type=volume,src=${vol},dst=/v`, '--stop-grace-period', '1s'];
    dind(
      'service',
      'create',
      '-d',
      '--name',
      svc,
      '--replicas',
      '2',
      ...mount,
      BOX,
      'sh',
      '-c',
      'while :; do hostname >> /v/log; sleep 0.1; done',
    );
    const up = () => tryDind('ps', '-q', '--filter', `name=${svc}`).split('\n').filter(Boolean).length;
    const replicas = () => dind('service', 'inspect', '-f', '{{.Spec.Mode.Replicated.Replicas}}', svc).trim();
    await until('two tasks', () => up() === 2);
    const u = await v.run('BackupVolume', { ...S, volume: vol, stop: true });
    assert.ok(u.success, v.logsOf(u));
    assert.match(v.logsOf(u), /Scaled \S+ from 2 to 0[\s\S]*Back up[\s\S]*Scaled \S+ back to 2/);
    assert.equal(replicas(), '2');
    assert.equal(dind('service', 'inspect', '-f', '{{.PreviousSpec.Mode.Replicated.Replicas}}', svc).trim(), '2', 'a rollback keeps it up');
    await until('two tasks again', () => up() === 2);
    await sleep(4000);
    assert.equal(up(), 2, 'nothing but its two tasks runs');

    // killed in between: the next agent scales it back
    const agentPid = () =>
      execFileSync('ps', ['-axo', 'pid=,ppid=,command='], { encoding: 'utf8' })
        .split('\n')
        .map((l) => l.trim().split(/\s+/))
        .find((x) => x[1] === String(v.proc.pid) && /vigil-agent/.test(x[2] ?? ''))?.[0];
    const running = await v.execute<any>('BackupVolume', { ...S, volume: vol, stop: true });
    await until('the scale to 0', () => replicas() === '0');
    process.kill(Number(agentPid()), 'SIGKILL');
    await until('its replicas back', () => replicas() === '2');
    const ended = await v.waitUpdate(running.id);
    assert.equal(ended.success, false);
    assert.match(v.logsOf(ended), /This host's agent closed the connection/, 'the run says what ended it');
    assert.equal(existsSync(join(v.dataDir, 'agent', 'scaled-services.json')), false);
    dind('service', 'rm', svc);

    // a global one cannot be: said before anything is stopped
    await until('its tasks gone', () => up() === 0);
    // A task of the previous service can still be starting after the scale back to two.
    const globalId = dind('service', 'create', '-d', '--name', svc, '--mode', 'global', ...mount, BOX, 'sleep', '3600').trim();
    const globalTask = () => dind('ps', '-q', '--filter', `label=com.docker.swarm.service.id=${globalId}`).trim();
    dind('run', '-d', '--name', `${P}beside`, '-v', `${vol}:/v`, BOX, 'sleep', '3600');
    const task = await until('the global task', globalTask);
    await until('the server again', async () => (await v.read<any[]>('ListServers'))[0].state === 'Ok');
    const g = await v.run('BackupVolume', { ...S, volume: vol, stop: true });
    assert.equal(g.success, false);
    assert.match(v.logsOf(g), /a global service[\s\S]*Nothing was stopped/);
    assert.equal(globalTask(), task);
    assert.equal(dind('inspect', '-f', '{{.State.Running}}', `${P}beside`).trim(), 'true');
  },
);
