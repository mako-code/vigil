import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startCore } from './helpers.ts';

test('user and group grant lists keep secret paths distinct from editable resource grants', async (t) => {
  const v = await startCore({ env: { VIGIL_LOCAL_AGENT: 'false' } });
  t.after(() => v.stop());
  const username = 'sample-operator';
  const password = 'Example-local-member9';
  const user = await v.write('CreateLocalUser', { username, password });
  const group = await v.write('CreateUserGroup', { name: 'sample-group' });
  const app = await v.write('CreateApp', { name: 'sample-app', config: { compose: 'services:\n  web:\n    image: nginx:alpine\n' } });
  const person = await v.as(username, password);
  for (const [type, id] of [
    ['User', user.id],
    ['UserGroup', group.id],
  ]) {
    const target = { type, id };
    const resource = { type: 'App', id: app.id };
    const pattern = type === 'User' ? 'base:/fixture/**' : '*:/fixture/**';
    await v.write('GrantOnResource', { user_target: target, resource_target: resource, permission: 'View' });
    await v.write('SetSecretGrant', { subject: target, pattern, level: 'View', reveal: true });
    const read = () => v.read('ListGrantsOf', { user_target: target });
    const grants = await read();
    assert.equal(grants.length, 2);
    assert.deepEqual(grants[0].resource_target, resource);
    assert.equal(grants[0].resource_name, app.name);
    assert.deepEqual(grants[1].resource_target, { type: 'Secrets', id: pattern });
    assert.deepEqual(grants[1].specific, ['Reveal']);
    if (type === 'User') assert.deepEqual(await person.read('ListPermissions'), grants);
    await v.write('SetSecretGrant', { subject: target, pattern, level: 'None' });
    assert.deepEqual(await read(), [grants[0]]);
  }
});
