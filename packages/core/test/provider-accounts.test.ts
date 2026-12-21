import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { startCore } from './helpers.ts';

const v = await startCore({});
after(() => v.stop());

for (const kind of ['GitAccount', 'RegistryAccount']) {
  test(`${kind} edits save all fields together, including when a name is taken`, async () => {
    const create = (domain: string, username: string) => v.write('Create' + kind, { account: { domain, username, token: '' } });
    const first = await create('first.invalid', 'one');
    await create('second.invalid', 'two');
    const read = () => v.read('Get' + kind, { id: first.id });
    const edit = (account: object) => v.write('Update' + kind, { id: first.id, account });
    const before = await read();
    assert.equal(before.domain, 'first.invalid');
    await assert.rejects(edit({ domain: 'second.invalid', username: 'two' }), { status: 409 });
    await assert.rejects(create('first.invalid', 'one'), { status: 409 });
    await assert.rejects(edit({ username: '   ' }), { status: 400 });
    assert.deepEqual(await read(), before, 'a duplicate leaves the original account intact');
    await create('next.invalid', 'one');
    assert.deepEqual(await edit({ domain: 'next.invalid', username: 'next', https: false }), { ok: true });
    assert.deepEqual(await read(), {
      ...before,
      username: 'next',
      domain: 'next.invalid',
      ...(kind === 'GitAccount' ? { https: 0 } : {}),
    });
  });
}
