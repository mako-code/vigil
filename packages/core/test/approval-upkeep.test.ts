/**
 * What approvals and the security policy keep when something under them changes, against a running Core (no agent, no
 * network): a request whose asker an older Vigil deleted, the values a waiting change holds, the only group that
 * approves, a group the environment's policy names.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { startCore, testDataDir, type Vigil } from './helpers.ts';
import { rmSync } from 'node:fs';

const env = {
  VIGIL_LOCAL_AGENT: 'false',
  VIGIL_SECURITY_POLICY: JSON.stringify({
    password: { block_username: false },
    two_step: { required: 'groups', groups: ['Finance'], grace_days: 0 },
  }),
};
const dir = testDataDir(0);
let v: Vigil;
let app = '';
before(async () => {
  v = await startCore({ dataDir: dir, keep: true, approveSignUps: true, env });
  const server = await v.write<{ id: string }>('CreateServer', { name: 'upk', config: { address: 'wss://127.0.0.1:1', enabled: false } });
  app = (
    await v.write<{ id: string }>('CreateApp', {
      name: 'upk-shop',
      config: { server_id: server.id, compose: 'services:\n  a:\n    image: busybox:1.37\n' },
    })
  ).id;
  await v.write('CreateLocalUser', { username: 'adm2', password: 'adm2-Passw0rd-xyz' });
  await v.write('UpdateUserAdmin', { user: 'adm2', admin: true });
});
after(async () => {
  await v?.stop();
  rmSync(dir, { recursive: true, force: true });
});
const post = async (name: string, params: object, cookie = v.cookie) => {
  const r = await fetch(`${v.url}/api/v1/${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify(params),
  });
  return { status: r.status, json: (await r.json()) as any };
};
const onDisk = (s: string) => readdirSync(dir).filter((f) => /\.db(-wal)?$/.test(f) && readFileSync(join(dir, f)).includes(s));
const db = <T>(f: (d: DatabaseSync) => T): T => {
  const d = new DatabaseSync(join(dir, 'vigil.db'));
  d.exec('PRAGMA busy_timeout = 5000');
  try {
    return f(d);
  } finally {
    d.close();
  }
};
const adm2 = () => v.as('adm2', 'adm2-Passw0rd-xyz');
const target = () => ({ type: 'App', id: app });

test('a waiting config change keeps nothing readable: not while it waits, not after a new vault key, not once it is decided', async () => {
  await v.write('SetApprovalPolicy', { target: target(), required: 1, covers: ['config', 'deploy'] });
  const ask = async (webhook_secret: string) => {
    const r = await post('UpdateApp', { app, config: { webhook_secret } });
    assert.equal(r.status, 202);
    return r.json.approval_request.id as string;
  };
  const payload = (id: string) =>
    db((d) => (d.prepare('SELECT payload FROM approval_requests WHERE id = ?').get(id) as any).payload as string);
  const first = await ask('upk-hook-first-aaaa');
  assert.deepEqual(onDisk('upk-hook-first-aaaa'), []);
  const was = payload(first);
  await v.write('RotateVaultKey', {});
  assert.notEqual(payload(first), was, 'sealed again with the new key');
  await (await adm2()).write('ApproveRequest', { id: first });
  assert.deepEqual([payload(first), onDisk('upk-hook-first-aaaa')], ['{}', []]);
  assert.equal((await v.read<any>('GetApprovalRequest', { id: first })).status, 'approved');
  const second = await ask('upk-hook-second-bbbb');
  await (await adm2()).write('RejectRequest', { id: second });
  assert.equal(payload(second), '{}');
  // a run's request goes on showing what was asked to run
  const run = (await post('DeployApp', { app, services: ['a'] })).json.approval_request.id;
  await v.write('WithdrawApprovalRequest', { id: run });
  assert.deepEqual((await v.read<any>('GetApprovalRequest', { id: run })).params.services, ['a']);
  assert.deepEqual(onDisk('"services":["a"]'), []);
});

test('after an upgrade, a request of an account that is gone is refused by the decision itself, and old payloads are sealed at start', async () => {
  await v.write('CreateSecretEnvironment', { name: 'Prod', slug: 'prod', protected: true });
  const eve = await v.as('eve', 'eve-Passw0rd-xyz');
  await v.write('SetSecretGrant', { subject: { type: 'User', id: 'eve' }, pattern: 'prod:/**', level: 'Manage' });
  const ask = async (name: string) =>
    (await eve.write<any>('SetSecrets', { env: 'prod', changes: [{ name, value: 'postgres://eve-host/db' }] })).change.approval_id;
  const ids = [await ask('DB_URL'), await ask('DB_URL_2')];
  // a request whose asker is gone while Core runs, before any sweep looked at it
  const second = await adm2();
  const old = (await post('UpdateApp', { app, config: { webhook_secret: 'upk-hook-old-cccc' } })).json.approval_request.id;
  db((d) => d.prepare("DELETE FROM users WHERE username = 'eve'").run());
  await assert.rejects(second.write('ApproveRequest', { id: ids[0] }), /409.*withdrawn/);
  const at = await v.read<any>('GetApprovalRequest', { id: ids[0] });
  assert.deepEqual([at.status, at.closed_reason], ['withdrawn', 'requester_deactivated']);
  // as 1.1.4 left the file: the other request still waits, and a payload is as it was typed
  await v.stop();
  db((d) => {
    d.prepare("UPDATE approval_requests SET status = 'pending', closed_at = NULL, closed_reason = '' WHERE id = ?").run(ids[1]);
    const plain = { params: { app, config: { webhook_secret: 'upk-hook-old-cccc' } }, run_as: { user_id: 'x' } };
    d.prepare('UPDATE approval_requests SET payload = ? WHERE id = ?').run(JSON.stringify(plain), old);
    d.prepare("UPDATE approval_requests SET payload = ? WHERE status = 'rejected'").run(JSON.stringify(plain));
  });
  assert.notDeepEqual(onDisk('upk-hook-old-cccc'), []);
  v = await startCore({ dataDir: dir, keep: true, approveSignUps: true, env });
  assert.deepEqual(onDisk('upk-hook-old-cccc'), []);
  await assert.rejects((await adm2()).write('ApproveRequest', { id: ids[1] }), /409/);
  assert.equal((await post('RevealSecret', { name: 'DB_URL_2', env: 'prod' })).status, 404);
  await v.write('WithdrawApprovalRequest', { id: old });
});

test('the only group that approves for something is not deleted; one of two is, and one nothing names', async () => {
  const group = (name: string) => v.write<{ id: string }>('CreateUserGroup', { name });
  await group('Release');
  await group('Ops');
  await group('Other');
  await v.write('SetApprovalPolicy', { target: { type: 'SecretEnvironment', id: 'prod' }, approver_groups: [], required: 1 });
  const shop = await v.write<{ id: string }>('CopyApp', { app, name: 'upk-two' });
  await v.write('SetApprovalPolicy', { target: { type: 'App', id: shop.id }, approver_groups: ['Release', 'Ops'], required: 1 });
  await v.write('DeleteUserGroup', { user_group: 'Ops' });
  const r = await post('DeleteUserGroup', { user_group: 'Release' });
  assert.equal(r.status, 409);
  assert.match(r.json.error, /Release is the only group that approves for the app upk-two/);
  assert.equal(
    (await v.read<any>('GetApprovalPolicy', { target: { type: 'App', id: shop.id } })).policy.approver_groups[0].name,
    'Release',
  );
  await v.write('DeleteUserGroup', { user_group: 'Other' });
});

test("a group the environment's policy names by name keeps its two-step rule under a new name", async () => {
  const g = await v.write<{ id: string }>('CreateUserGroup', { name: 'Finance' });
  const ana = await v.as('ana', 'ana-Passw0rd-xyz');
  await v.write('AddUserToUserGroup', { user_group: g.id, user: 'ana' });
  const asked = async () => (await post('ListApps', {}, (await v.as('ana', 'ana-Passw0rd-xyz')).cookie)).status;
  assert.ok(ana.cookie);
  assert.equal(await asked(), 403);
  await v.write('RenameUserGroup', { user_group: g.id, name: 'Finance team' });
  assert.equal(await asked(), 403, 'still asked for two-step');
  assert.deepEqual((await v.read<any>('GetSecurityPolicy')).policy.two_step.groups, [g.id], 'its page finds the group');
  assert.equal((await post('DeleteUserGroup', { user_group: g.id })).status, 409);
  await v.write('RenameUserGroup', { user_group: g.id, name: 'Money' });
  assert.equal(await asked(), 403);
  // a group made under the old name is meant too: the policy says that name
  const again = await v.write<{ id: string }>('CreateUserGroup', { name: 'Finance' });
  assert.equal((await post('DeleteUserGroup', { user_group: again.id })).status, 409);
});
