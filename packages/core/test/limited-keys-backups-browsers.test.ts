/**
 * Scoped API keys against encrypted backups, single-file restores and Web Push browsers: a key that is not its
 * admin's whole self (View and operate on all resources; Manage on one app) is refused every backup file, restore,
 * download and backup-key call and cannot take over another person's browser, while a Manage key on all resources
 * does what its admin does. A Core on a free port with its agent on the dind; one volume named iw2-<run>-vol, removed
 * after.
 *
 *   node --test --test-concurrency=1 packages/core/test/limited-keys-backups-browsers.test.ts
 */
import { DIND as DOCKER_HOST } from './dind.ts';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createECDH, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { RUN, startCore, type Vigil } from './helpers.ts';

const docker = (...a: string[]) =>
  execFileSync('docker', a, { env: { ...process.env, DOCKER_HOST }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const P = `iw2-${RUN}`;
const VOL = `${P}-vol`;
const b64u = (b: Buffer) => b.toString('base64url');
/** a browser's subscription on a public https push address (never contacted: only the call is tested) */
const browser = (id: string) => {
  const ua = createECDH('prime256v1');
  ua.generateKeys();
  return { endpoint: `https://93.184.216.34/push/${P}-${id}`, keys: { p256dh: b64u(ua.getPublicKey()), auth: b64u(randomBytes(16)) } };
};

type Key = { key: string; secret: string };
let v: Vigil;
let sid = '';
let appId = '';
let backupId = '';
let alerterId = '';
const keys: Record<'run' | 'oneApp' | 'full', Key> = {} as never;
const headers = (k: Key) => ({ 'content-type': 'application/json', 'x-api-key': k.key, 'x-api-secret': k.secret });
const call =
  (k: Key) =>
  async <T = any>(kind: string, name: string, params: object = {}): Promise<T> => {
    const r = await fetch(`${v.url}/api/v1/${name}`, { method: 'POST', headers: headers(k), body: JSON.stringify(params) });
    const text = await r.text();
    const data = text ? JSON.parse(text) : null;
    if (!r.ok) throw Object.assign(new Error(`${kind}/${name} ${r.status}: ${data?.error ?? text}`), { status: r.status });
    return data as T;
  };
const get = (k: Key, path: string) => fetch(`${v.url}${path}`, { headers: { 'x-api-key': k.key, 'x-api-secret': k.secret } });
const refused = (e: any) => e.status === 403;

before(async () => {
  try {
    docker('volume', 'rm', '-f', VOL);
  } catch {}
  v = await startCore({});
  sid = (await v.read<any[]>('ListServers'))[0].id;
  docker('volume', 'create', VOL);
  docker('run', '--rm', '-v', `${VOL}:/v`, 'busybox:1.37', 'sh', '-c', 'mkdir -p /v/conf && printf "port=8080\\n" > /v/conf/app.env');
  const u = await v.run('BackupVolume', { server: sid, volume: VOL });
  assert.equal(u.success, true, 'the volume was backed up');
  backupId = (await v.read<any[]>('ListVolumeBackups', { server: sid, volume: VOL }))[0].id;
  appId = (
    await v.write('CreateApp', {
      name: `${P}-a`,
      config: { server_id: sid, project_name: `${P}-a`, compose: 'services:\n  app:\n    image: busybox:1.37\n' },
    })
  ).id;
  alerterId = (
    await v.write<{ id: string }>('CreateNotificationChannel', {
      name: `${P}-browsers`,
      config: { endpoint: { type: 'Browser', params: {} } },
    })
  ).id;
  keys.run = await v.write<Key>('CreateApiKey', { name: `${P} run`, access: 'Operate' });
  keys.oneApp = await v.write<Key>('CreateApiKey', { name: `${P} one app`, access: 'Manage', resources: [{ type: 'App', id: appId }] });
  keys.full = await v.write<Key>('CreateApiKey', { name: `${P} full`, access: 'Manage' });
});
after(async () => {
  try {
    docker('volume', 'rm', '-f', VOL);
  } catch {}
  await v?.stop();
});

const fileParams = () => ({ server: sid, backup: backupId });

test('a limited key lists, plans, restores and downloads nothing of a backup', { timeout: 120_000 }, async () => {
  for (const k of [keys.run, keys.oneApp]) {
    const c = call(k);
    await assert.rejects(c('read', 'ListVolumeBackupFiles', { ...fileParams(), path: '' }), refused);
    await assert.rejects(c('read', 'PlanVolumeBackupFiles', { ...fileParams(), paths: ['conf/app.env'] }), refused);
    await assert.rejects(c('execute', 'RestoreVolumeFiles', { ...fileParams(), paths: ['conf/app.env'], target: `${P}-out` }), refused);
    await assert.rejects(c('execute', 'RestoreVolume', { ...fileParams(), target: `${P}-out`, new: true }), refused);
    const dl = await get(k, `/volume-data/backup/download?server=${sid}&id=${encodeURIComponent(backupId)}`);
    assert.equal(dl.status, 403, 'the download is refused');
    const one = await get(k, `/volume-data/backup/file?server=${sid}&id=${encodeURIComponent(backupId)}&path=conf/app.env`);
    assert.equal(one.status, 403, 'the single file is refused');
    await one.body?.cancel();
    await dl.body?.cancel();
  }
});

test('a limited key neither sees, shows, rotates nor adds the backup key, nor turns encryption off', async () => {
  for (const k of [keys.run, keys.oneApp]) {
    const c = call(k);
    await assert.rejects(c('read', 'GetBackupKey'), refused);
    await assert.rejects(c('write', 'ShowBackupKey'), refused);
    await assert.rejects(c('write', 'RotateBackupKey'), refused);
    await assert.rejects(c('write', 'AddBackupKey', { key: 'x' }), refused);
    await assert.rejects(c('write', 'UpdateBackupEncryption', { encrypt: false }), refused);
    await assert.rejects(c('execute', 'BackupCoreDatabase'), refused);
  }
  assert.equal((await v.read<any>('GetBackupKey')).encrypt, true, 'encryption is still on');
});

test('a limited key turns no browser on for someone else, and sees only its own person’s', async () => {
  // a reader with their own browser on the alerter
  const name = `${P}-reader`;
  await v.as(name, 'iw2-reader-password');
  const rid = (await v.read<any[]>('ListUsers')).find((x) => x.username === name).id;
  await v.write('UpdateUserCreateRights', { user: rid, enabled: true });
  await v.write('GrantOnResource', {
    user_target: { type: 'User', id: rid },
    resource_target: { type: 'NotificationChannel', id: alerterId },
    permission: 'View',
  });
  const reader = await v.as(name, 'iw2-reader-password');
  const theirs = browser('reader');
  await reader.write('AddPushSubscription', { channel: alerterId, subscription: theirs, label: 'Reader' });

  // View and operate makes no writes at all
  await assert.rejects(call(keys.run)('write', 'AddPushSubscription', { channel: alerterId, subscription: browser('run') }), refused);
  // a Manage key on one app does not reach the alerter
  await assert.rejects(call(keys.oneApp)('write', 'AddPushSubscription', { channel: alerterId, subscription: browser('one') }), refused);
  await assert.rejects(call(keys.oneApp)('read', 'ListPushSubscriptions', { channel: alerterId }), refused);
  // a Manage key on the alerter alone is no admin: the reader's browser stays theirs, and their list stays theirs
  const onNotificationChannel = await v.write<Key>('CreateApiKey', {
    name: `${P} alerter`,
    access: 'Manage',
    resources: [{ type: 'NotificationChannel', id: alerterId }],
  });
  const ca = call(onNotificationChannel);
  await assert.rejects(
    ca('write', 'AddPushSubscription', { channel: alerterId, subscription: theirs, label: 'Taken' }),
    (e: any) => e.status === 403 && /someone else/.test(e.message),
  );
  const subs = await v.read<any[]>('ListPushSubscriptions', { channel: alerterId });
  assert.equal(subs.find((s) => s.username === name)?.label, 'Reader', 'the reader’s browser is untouched');
  assert.ok(
    (await ca('read', 'ListPushSubscriptions', { channel: alerterId })).every((s: any) => s.mine),
    'only its person’s browsers',
  );
  await assert.rejects(
    ca('write', 'RemovePushSubscription', { channel: alerterId, id: subs.find((s) => s.username === name).id }),
    refused,
  );
});

test('a Manage key on all resources does what its admin does with backups, the backup key and browsers', { timeout: 120_000 }, async () => {
  const c = call(keys.full);
  const top = await c('read', 'ListVolumeBackupFiles', { ...fileParams(), path: '' });
  assert.ok(
    top.entries.some((e: any) => e.name === 'conf'),
    'the backup’s folders are listed',
  );
  const one = await get(keys.full, `/volume-data/backup/file?server=${sid}&id=${encodeURIComponent(backupId)}&path=conf/app.env`);
  assert.equal(one.status, 200);
  assert.equal(await one.text(), 'port=8080\n');
  const k = await c('read', 'GetBackupKey');
  assert.ok(k.key?.id, 'the key is there');
  const rot = await c('write', 'RotateBackupKey');
  assert.ok(rot.text && rot.old_id === k.key.id, 'a new key, the one before kept');
  // an admin may see every browser and turn one off
  const subs = await c('read', 'ListPushSubscriptions', { channel: alerterId });
  const theirs = subs.find((s: any) => !s.mine);
  assert.ok(theirs, 'another person’s browser is listed');
  assert.deepEqual(await c('write', 'RemovePushSubscription', { channel: alerterId, id: theirs.id }), { removed: true });
  await c('write', 'AddPushSubscription', { channel: alerterId, subscription: browser('full'), label: 'Admin by key' });
});
