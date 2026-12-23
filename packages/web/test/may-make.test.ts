/** Why someone may not make a thing, said as its page opens (lib/may-make.ts; components/NewFlow FlowGate). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeRefusal, seesAll } from '../src/lib/may-make.ts';

const member = { may_create: ['App', 'Workflow', 'Sandbox'], may_deploy_app: false };

test('a type Core lets them make none of is refused, whatever servers there are', () => {
  for (const type of ['Server', 'Build', 'Blueprint', 'NotificationChannel']) assert.equal(makeRefusal(type, member, true), 'create', type);
  assert.equal(makeRefusal('App', { may_create: [] }, true), 'create');
});

test('an app needs Attach somewhere: Core’s first answer counts until the servers are read, then what they hold', () => {
  assert.equal(makeRefusal('App', member), 'attach');
  assert.equal(makeRefusal('App', { ...member, may_deploy_app: true }), undefined);
  assert.equal(makeRefusal('App', { ...member, may_deploy_app: true }, false), 'attach');
  assert.equal(makeRefusal('App', member, true), undefined, 'a grant that arrived since');
  assert.equal(makeRefusal('Workflow', member, false), undefined, 'a workflow needs no server');
});

test('an admin is never refused, and nothing is said before it is known', () => {
  assert.equal(makeRefusal('App', { admin: true, may_create: ['App'] }, false), undefined);
  assert.equal(makeRefusal('Blueprint', { super_admin: true, may_create: [] }), undefined);
  assert.equal(makeRefusal('App', null), undefined);
  assert.equal(makeRefusal('App', {}), undefined, 'a sign-in’s own answer does not list what they may make');
});

test('only an admin’s empty list says there is nothing', () => {
  assert.equal(seesAll({ admin: true }), true);
  assert.equal(seesAll({ super_admin: true }), true);
  assert.equal(seesAll({ may_create: ['NotificationChannel'] }), false);
  assert.equal(seesAll(undefined), false);
});
