/**
 * The directory's bind password can be removed (UpdateLdapSettings remove_bind_password), while sign-in is
 * off, by an admin who may see secrets; with sign-in on it is refused, and a new password and a removal at once too.
 * No directory is needed: nothing binds.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { startCore, type Vigil } from './helpers.ts';

let v: Vigil;
before(async () => {
  v = await startCore({});
});
after(() => v?.stop());

test('the bind password is removed while sign-in is off, and only then', async () => {
  const base = { urls: ['ldaps://127.0.0.1:9'], bind_dn: 'cn=vigil,dc=example,dc=org', user_base: 'ou=people,dc=example,dc=org' };
  let s = await v.write<any>('UpdateLdapSettings', { ...base, enabled: false, bind_password: 'lv4-bind-pw' });
  assert.equal(s.has_bind_password, true);
  await assert.rejects(v.write('UpdateLdapSettings', { remove_bind_password: true, bind_password: 'other' }), /400/);
  // on: refused (Vigil binds with it). Turning on needs nothing that would connect here
  await v.write('UpdateLdapSettings', { enabled: true });
  await assert.rejects(v.write('UpdateLdapSettings', { remove_bind_password: true }), /400.*Turn directory sign-in off/);
  assert.equal((await v.read<any>('GetLdapSettings')).has_bind_password, true);
  // off: removed, and the change is recorded
  s = await v.write<any>('UpdateLdapSettings', { enabled: false, remove_bind_password: true });
  assert.equal(s.has_bind_password, false);
  assert.equal((await v.read<any>('GetLdapSettings')).has_bind_password, false);
  const [u] = await v.read<any[]>('ListActivity', { limit: 1 });
  assert.match(JSON.stringify(await v.read('GetRun', { id: u.id })), /bind password removed/);
});
