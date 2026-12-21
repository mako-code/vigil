import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { startCore, type Vigil } from './helpers.ts';

let v: Vigil;
before(async () => {
  v = await startCore({ env: { VIGIL_LOCAL_AGENT: 'false' } });
});
after(() => v?.stop());

test('an administrator can rename, disable and remove an onboarding key without changing its tags', async () => {
  const { id } = await v.write('CreateOnboardingKey', { name: 'first', tags: ['canary'] });
  const get = async () =>
    (await v.read<{ id: string; enabled: boolean; name: string; tags: string[] }[]>('ListOnboardingKeys')).find((key) => key.id === id);
  assert.equal((await get())?.enabled, true);
  await v.write('UpdateOnboardingKey', { id, enabled: false, name: 'retired' });
  const row = await get();
  assert.equal(row?.name, 'retired');
  assert.equal(row?.enabled, false);
  assert.deepEqual(row?.tags, ['canary']);
  await v.write('DeleteOnboardingKey', { id });
  assert.equal(await get(), undefined);
});

test('withdrawing an open invitation updates its state in the invitation history', async () => {
  const { invitation } = await v.write('CreateInvitation', { username: 'invited' });
  const state = async () => (await v.read<{ id: string; state: string }[]>('ListInvitations')).find((i) => i.id === invitation.id)?.state;
  assert.equal(await state(), 'open');
  await v.write('RevokeInvitation', { id: invitation.id });
  assert.equal(await state(), 'revoked');
});

test('a sign-in reset on a new local account preserves its name and disabled two-step state', async () => {
  const username = 'local-person';
  await v.write('CreateLocalUser', { username, password: randomUUID() });
  const reset = await v.write('ResetUserTwoFactor', { user: username });
  assert.equal(reset.username, username);
  assert.equal(reset.totp_enabled, false);
  assert.deepEqual(reset.passkeys, []);
});

test('CI setup reflects the new receive key after rotation', async () => {
  const current = async () => (await v.read('GetCiTrustSetup')).receive_key.key_id;
  const before = await current();
  const next = await v.write('RotateCiReceiveKey');
  assert.ok(next.key_id);
  assert.notEqual(next.key_id, before);
  assert.equal(await current(), next.key_id);
});
