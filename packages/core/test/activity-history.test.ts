import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import type { Log, ResourceTarget, Run, User } from '@vigil/shared';
import { startCore } from './helpers.ts';

test('activity limits count visible runs, including ties and quieter targets', async (t) => {
  const v = await startCore({ approveSignUps: true, env: { VIGIL_LOCAL_AGENT: 'false' } });
  t.after(() => v.stop());
  const reader = await v.as('observer', 'example-observer-password');
  const user = (await v.read<User[]>('ListUsers')).find((u) => u.username === 'observer')!;
  const create = async (name: string, visible = true): Promise<ResourceTarget> => {
    const { id } = await v.write('CreateSwarm', { name, config: { server_ids: [] } });
    const target = { type: 'Swarm', id } as const;
    if (visible)
      await v.write('GrantOnResource', { user_target: { type: 'User', id: user.id }, resource_target: target, permission: 'View' });
    return target;
  };
  const quiet = await create('quiet');
  const busy = await create('busy');
  const other = await create('other');
  const hidden = await create('unrelated', false);
  const { last_activity_view } = await reader.write('SetLastSeenActivity');
  const db = new DatabaseSync(join(v.dataDir, 'vigil.db'));
  try {
    const add = db.prepare(`INSERT INTO runs (id, operation, start_ts, end_ts, success, status, operator, target_type, target_id, data)
      VALUES (?, 'InitSwarm', ?, ?, 1, 'Complete', ?, ?, ?, ?)`);
    const run = (target: ResourceTarget, id: string, offset: number, stdout?: string) => {
      const start = last_activity_view + offset;
      const log: Log = { stage: 'Init', command: '', stdout: stdout ?? '', stderr: '', success: true, start_ts: start, end_ts: start + 10 };
      add.run(
        id,
        start,
        start + 10,
        target === hidden ? 'a' : 'b',
        target.type,
        target.id,
        stdout ? JSON.stringify({ logs: [log] }) : '{}',
      );
    };
    db.exec('BEGIN');
    run(quiet, 'first', 1, 'matched test/scope');
    run(quiet, 'second', 1, 'test/scope-extra');
    run(busy, 'busy-0', 2, 'matched test/scope');
    for (let i = 1; i < 9; i++) run(busy, 'busy-' + i, 2 + i);
    run(busy, 'busy-9', 11, 'test/scope-extra');
    run(other, 'other-same-time', 12);
    for (let i = 0; i < 510; i++) run(hidden, 'other-' + i, 12);
    db.exec('COMMIT');
  } finally {
    db.close();
  }
  const ids = async (params: object) => (await reader.read<Run[]>('ListActivity', { operation: 'InitSwarm', ...params })).map((r) => r.id);
  await t.test('a full page of unrelated activity does not hide older results', async () => {
    assert.deepEqual(await ids({ limit: 3 }), ['other-same-time', 'busy-9', 'busy-8']);
  });
  await t.test('an equal timestamp at a page boundary does not lose an unseen item', async () => {
    assert.equal((await reader.read('GetUnseenActivityCount')).count, 13);
  });
  await t.test('grouped histories respect per-target and total limits, sort ties and ignore duplicates', async () => {
    const targets = [busy, quiet, busy, hidden];
    assert.deepEqual(await ids({ targets, per_target: 2 }), ['busy-9', 'busy-8', 'second', 'first']);
    assert.deepEqual(await ids({ targets, per_target: 2, limit: 3 }), ['busy-9', 'busy-8', 'second']);
    assert.deepEqual(await ids({ targets, before: last_activity_view + 4 }), ['busy-1', 'busy-0', 'second', 'first']);
    assert.deepEqual(await ids({ targets: [quiet] }), await ids({ target: quiet }));
    assert.deepEqual(await ids({ targets: [] }), []);
  });
  await t.test('an exact text match counts toward the limit, a longer path does not', async () => {
    const results = await reader.read<Run[]>('ListActivity', {
      targets: [busy, quiet],
      mentions: 'test/scope',
      per_target: 1,
    });
    assert.deepEqual(
      results.map((r) => r.id),
      ['busy-0', 'first'],
    );
    for (const result of results) assert.equal(result.logs[0]?.stdout, '');
  });
  await t.test('text, type and outcome search the whole visible history before paging, including equal start times', async () => {
    const seed = new DatabaseSync(join(v.dataDir, 'vigil.db'));
    const ts = last_activity_view + 50;
    try {
      const add = seed.prepare(`INSERT INTO runs (id, operation, start_ts, end_ts, success, status, operator, target_type, target_id, data)
        VALUES (?, 'InitSwarm', ?, ?, ?, 'Complete', 'operator', 'Swarm', ?, ?)`);
      const data = { target_name: 'shop_100%', operator_name: 'Müller' };
      seed.exec('BEGIN');
      for (let i = 0; i < 102; i++) add.run('shop-' + i, ts, ts, 0, quiet.id, JSON.stringify(data));
      add.run('shop-cancelled', ts, ts, 0, quiet.id, JSON.stringify({ ...data, cancelled: true }));
      add.run('shop-ok', ts, ts, 1, quiet.id, JSON.stringify(data));
      add.run('shop-private', ts, ts, 0, hidden.id, JSON.stringify(data));
      for (let i = 0; i < 180; i++) add.run('noise-' + i, ts + i, ts + i, 0, busy.id, '{"target_name":"shopx100x"}');
      seed.exec('COMMIT');
    } finally {
      seed.close();
    }
    const filter = { types: ['Swarm'], outcome: 'failed', q: '  SHOP_100%  ', limit: 100 };
    const first = await ids(filter);
    assert.deepEqual(
      first,
      Array.from({ length: 100 }, (_, i) => 'shop-' + (101 - i)),
    );
    assert.deepEqual(await ids({ ...filter, before: ts, before_id: first.at(-1) }), ['shop-1', 'shop-0']);
    assert.deepEqual(await ids({ ...filter, before: ts }), []);
    assert.deepEqual(await ids({ ...filter, types: ['App'] }), []);
    assert.deepEqual(await ids({ ...filter, outcome: 'running' }), []);
    assert.deepEqual(await ids({ ...filter, q: 'MÜLLER', limit: 1 }), ['shop-101']);
    assert.deepEqual(await ids({ q: 'initswarm', limit: 1 }), ['noise-179']);
    assert.deepEqual(await ids({ q: 'Swarm starten', q_operations: ['InitSwarm'], limit: 1 }), ['noise-179']);
    assert.deepEqual(await ids({ q: 'test/scope' }), [], 'a log line is not a match');
  });
});
