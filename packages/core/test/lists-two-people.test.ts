/**
 * Two people with one list open, each saving their own change to it: a server's volume backup rules, a resource's tags,
 * a group's members. Whoever saves last sends the list as they read it, and Core keeps what the other one changed. A
 * Core on a free port with its agent on the dind; nothing is backed up.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeList, mergeNames } from '../src/merge-list.ts';
import { RUN, startCore, type Vigil } from './helpers.ts';

let v: Vigil;
let server: string;
before(async () => {
  v = await startCore({});
  server = (await v.read<any[]>('ListServers'))[0].id;
});
after(async () => {
  await v?.stop();
});

test('a change to a copy of a list is made to the list as it is now', () => {
  const o = { key: (x: string[]) => x[0]!, same: (a: string[], b: string[]) => a[1] === b[1] };
  const was = [
    ['a', '1'],
    ['b', '1'],
    ['c', '1'],
  ];
  const now = [
    ['a', '1'],
    ['b', '2'],
    ['d', '1'],
  ];
  // mine: a changed, e added; theirs: b changed, c removed, d added
  const mine = [
    ['a', '9'],
    ['b', '1'],
    ['c', '1'],
    ['e', '1'],
  ];
  assert.deepEqual(mergeList(now, was, mine, o), {
    list: [
      ['a', '9'],
      ['b', '2'],
      ['d', '1'],
      ['e', '1'],
    ],
  });
  // both changed one, one of them removed it: refused, unless both did the same
  assert.deepEqual(mergeList([['a', '2']], [['a', '1']], [['a', '3']], o), { clash: ['a', '2'] });
  assert.deepEqual(mergeList([['a', '2']], [['a', '1']], [], o), { clash: ['a', '2'] });
  assert.deepEqual(mergeList([], [['a', '1']], [['a', '3']], o), { clash: ['a', '1'] });
  assert.deepEqual(mergeList([['a', '3']], [['a', '1']], [['a', '3']], o), { list: [['a', '3']] });
  assert.deepEqual(mergeList([], [['a', '1']], [], o), { list: [] });
  assert.deepEqual(mergeNames(['x', 'theirs'], ['x', 'y'], ['y', 'mine']), ['theirs', 'mine']);
});

test('backup rules: a rule somebody else added stays, one both changed is refused and nothing is saved', async () => {
  const rule = (name: string, o: object = {}) => ({
    volumes: `ltp-${RUN}-${name}`,
    schedule: 'every day at 03:00',
    destination: 'local',
    ...o,
  });
  const save = (rules: object[], was_rules?: object[]) =>
    v.write<any>('UpdateVolumeBackupSettings', { server, rules, ...(was_rules ? { was_rules } : {}) });
  const names = async () => (await v.read<any>('GetVolumeBackupSettings', { server })).rules.map((r: any) => r.volumes.split('-').at(-1));
  await save([rule('one')], []);
  await save([rule('two')], []);
  assert.deepEqual(await names(), ['one', 'two']);

  // both have the two rules open, as they were read (with when each runs next)
  const { rules } = await v.read<any>('GetVolumeBackupSettings', { server });
  await save([rules[0], { ...rules[1], keep_last: 3 }], rules);
  await save([rules[1]], rules);
  const left = (await v.read<any>('GetVolumeBackupSettings', { server })).rules;
  assert.deepEqual(
    left.map((r: any) => [r.id, r.keep_last]),
    [[rules[1].id, 3]],
  );
  await assert.rejects(
    save([rules[0], { ...rules[1], keep_last: 5 }], rules),
    (e: Error) => /409/.test(e.message) && e.message.includes(rules[1].volumes),
  );
  assert.deepEqual((await v.read<any>('GetVolumeBackupSettings', { server })).rules[0].keep_last, 3);
  // without the rules as they were read, the list sent is the list
  await save([]);
  assert.deepEqual(await names(), []);
});

test('tags and group members: what somebody else put in or took out stays so', async () => {
  const app = await v.write<any>('CreateApp', { name: `ltp-${RUN}`, config: { server_id: 'local', compose: 'services: {}\n' } });
  const target = { type: 'App', id: app.id };
  const [a, b, c] = ['a', 'b', 'c'].map((x) => `ltp-${x}`);
  for (const name of [a, b, c]) await v.write('CreateTag', { name });
  const tags = async () => (await v.read<any>('GetApp', { app: app.id })).tags;
  await v.write('UpdateResourceDetails', { target, tags: [a] });
  const read = await tags();
  await v.write('UpdateResourceDetails', { target, tags: [b!], was_tags: [] });
  assert.equal((await tags()).length, 2);
  await v.write('UpdateResourceDetails', { target, tags: [c!], was_tags: read });
  assert.equal((await tags()).length, 2);
  assert.ok(!(await tags()).includes(read[0]));
  await v.write('DeleteApp', { app: app.id });

  for (const who of ['ltp-ada', 'ltp-ben']) await v.as(who, `${who}-password-1`);
  const id = async (who: string) => (await v.read<any[]>('ListUsers')).find((u) => u.username === who).id;
  const group = await v.write<any>('CreateUserGroup', { name: `ltp-${RUN}` });
  await v.write('SetUsersInUserGroup', { user_group: group.id, users: ['ltp-ada'], was_users: [] });
  const next = await v.write<any>('SetUsersInUserGroup', { user_group: group.id, users: ['ltp-ben'], was_users: [] });
  assert.deepEqual(next.users.sort(), [await id('ltp-ada'), await id('ltp-ben')].sort());
  // named as `users` is, by username, someone taken out is out
  const out = await v.write<any>('SetUsersInUserGroup', {
    user_group: group.id,
    users: ['ltp-ada'],
    was_users: ['ltp-ada', 'ltp-ben', 'ltp-gone'],
  });
  assert.deepEqual(out.users, [await id('ltp-ada')]);
});
