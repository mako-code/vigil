/**
 * SetUserAppearance: the colours a person wears (Your account › Appearance: a colour pair) kept on their own account
 * so they follow them to any browser. Their own account only (the call names no user), held to its shape (a pair's
 * id and a time: nothing else can reach another browser's page), answered by /auth/me, left out of an admin's lists,
 * and never blocked as config when writes from the UI are off.
 */
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { startCore, type Vigil } from './helpers.ts';

let v: Vigil;
let off: Vigil;
before(async () => {
  [v, off] = await Promise.all([startCore({ port: 9183 }), startCore({ port: 9184, env: { VIGIL_READ_ONLY_UI: 'true' } })]);
});
after(async () => {
  await Promise.all([v?.stop(), off?.stop()]);
});

const me = async (x: Pick<Vigil, 'cookie'>, url = v.url): Promise<any> =>
  ((await (await fetch(`${url}/auth/me`, { headers: { cookie: x.cookie } })).json()) as any).user;
const enable = async (core: Vigil, username: string) => {
  const u = (await core.read<any[]>('ListUsers')).find((x) => x.username === username);
  await core.write('UpdateUserCreateRights', { user: u.id, enabled: true });
};

test('a person keeps their colour pair on their own account, and /auth/me gives it back', async () => {
  const r = await v.write('SetUserAppearance', { appearance: { scheme: 'jade', at: 1700000000123.7 } });
  assert.equal(r.ok, true);
  assert.deepEqual((await me(v)).appearance, { scheme: 'jade', at: 1700000000123 });
  // null forgets it
  await v.write('SetUserAppearance', { appearance: null });
  assert.equal((await me(v)).appearance, undefined);
});

test('only the pair and its time are kept: anything else sent with them is left out', async () => {
  await v.write('SetUserAppearance', {
    appearance: { scheme: 'rose', at: 1, own: { dark: { primary: '#000000' } }, favourites: ['iris'], extra: 'x' },
  });
  assert.deepEqual((await me(v)).appearance, { scheme: 'rose', at: 1 });
  await v.write('SetUserAppearance', { appearance: null });
});

test('only a pair id and a time: anything else is refused', async () => {
  const bad = [
    { scheme: 'Jade', at: 1 },
    { scheme: 'x"; } body { display: none', at: 1 },
    { scheme: 'a'.repeat(30), at: 1 },
    { scheme: 'jade' },
    { scheme: 'jade', at: -1 },
    { scheme: 'jade', at: 'now' },
    [],
    'jade',
  ];
  for (const appearance of bad) await assert.rejects(v.write('SetUserAppearance', { appearance }), /400/, JSON.stringify(appearance));
});

test("one person's colours never touch another's, and an admin's lists leave them out", async () => {
  await v.as('ap-ann', 'ap-ann-password');
  await enable(v, 'ap-ann');
  const ann = await v.as('ap-ann', 'ap-ann-password');
  await v.write('SetUserAppearance', { appearance: { scheme: 'azure', at: 5 } });
  // the call names no user: whatever Ann sends lands on Ann's account
  await ann.write('SetUserAppearance', { appearance: { scheme: 'reef', at: 6, user_id: 'admin' }, user_id: (await me(v)).id });
  assert.equal((await me(ann)).appearance.scheme, 'reef');
  assert.equal((await me(v)).appearance.scheme, 'azure', "the admin's stays theirs");
  const listed = (await v.read<any[]>('ListUsers')).find((u) => u.username === 'ap-ann');
  assert.ok(listed, 'Ann is listed');
  assert.equal(listed.appearance, undefined, "an admin's list leaves a person's colours out");
  assert.equal((await v.read<any>('GetUser')).appearance, undefined);
});

test('a person who is not enabled cannot keep anything; writes from the UI being off never block it', async () => {
  const eve = await v.as('ap-eve', 'ap-eve-password');
  await assert.rejects(eve.write('SetUserAppearance', { appearance: { scheme: 'azure', at: 1 } }), /40[13]/);
  await off.as('ap-bo', 'ap-bo-password');
  await enable(off, 'ap-bo');
  const bo = await off.as('ap-bo', 'ap-bo-password');
  await assert.rejects(bo.write('CreateTag', { name: 'ap-tag' }), /403/, 'config writes from the UI are off');
  await bo.write('SetUserAppearance', { appearance: { scheme: 'cobalt', at: 2 } });
  assert.equal((await me(bo, off.url)).appearance.scheme, 'cobalt');
});
