import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import type { User } from '@vigil/shared';
import type { Reads } from '@vigil/shared/api-calls';
import { startCore } from './helpers.ts';

test('alert deliveries include older attempts, restricted to visible alerts and channels', async (t) => {
  const v = await startCore({ approveSignUps: true, env: { VIGIL_LOCAL_AGENT: 'false' } });
  t.after(() => v.stop());
  const viewer = await v.as('observer', 'example-observer-password');
  const user = (await v.read<User[]>('ListUsers')).find((u) => u.username === 'observer')!;
  const channel = (name: string) =>
    v.write('CreateNotificationChannel', {
      name,
      config: { enabled: true, endpoint: { type: 'Browser', params: {} }, alert_types: ['Custom'] },
    });
  const a = await channel('operations');
  const b = await channel('engineering');
  await v.write('GrantOnResource', {
    user_target: { type: 'User', id: user.id },
    resource_target: { type: 'NotificationChannel', id: a.id },
    permission: 'View',
  });
  const message = 'Maintenance completed';
  const recorded = await v.run('SendAlert', { message, record_only: true });
  assert.ok(recorded.success, v.logsOf(recorded));
  const alert = (await v.read<Reads['ListAlerts']['result']>('ListAlerts')).find((row) => row.data.message === message)!;
  const { id, ts } = alert;
  assert.deepEqual(await v.read('ListAlertDeliveries', { id }), []);
  const db = new DatabaseSync(join(v.dataDir, 'vigil.db'));
  try {
    db.exec('BEGIN');
    const add = db.prepare(
      'INSERT INTO alert_deliveries (id, alerter_id, alert_id, ts, ok, status, error, ms, data) VALUES (?,?,?,?,?,?,?,?,?)',
    );
    add.run('attempt', a.id, id, ts, 0, 503, 'Unavailable', 27, '{"resolved":false}');
    add.run('retry', a.id, id, ts, 1, 200, null, 12, '{"resolved":true}');
    add.run('other', b.id, id, ts + 1, 1, null, null, 6, '{}');
    add.run('deleted', 'gone', id, ts + 1, 1, null, null, 6, '{}');
    for (let i = 1; i <= 201; i++) add.run('recent-' + i, a.id, 'unrelated', ts + i, 1, 200, null, 0, '{}');
    db.exec('COMMIT');
    assert.ok(
      !(await v.read<Reads['ListNotificationDeliveries']['result']>('ListNotificationDeliveries', { channel: a.id, limit: 200 })).some(
        (d) => d.alert_id === id,
      ),
    );
    const visible = [
      { id: 'retry', channel_id: a.id, channel_name: a.name, ts, ok: true, status: 200, ms: 12, resolved: true },
      { id: 'attempt', channel_id: a.id, channel_name: a.name, ts, ok: false, status: 503, error: 'Unavailable', ms: 27, resolved: false },
    ];
    assert.deepEqual(await v.read('ListAlertDeliveries', { id }), [
      { id: 'other', channel_id: b.id, channel_name: b.name, ts: ts + 1, ok: true, ms: 6 },
      ...visible,
    ]);
    assert.deepEqual(await viewer.read('ListAlertDeliveries', { id }), visible);
    db.prepare('UPDATE alerts SET target_type = ?, target_id = ? WHERE id = ?').run('NotificationChannel', b.id, id);
    await assert.rejects(viewer.read('ListAlertDeliveries', { id }), /403/);
    await assert.rejects(v.read('ListAlertDeliveries', { id: 'missing' }), /404/);
  } finally {
    db.close();
  }
});

test('CountAlerts includes every open alert the reader may see, even past the page limit', async (t) => {
  const v = await startCore({ approveSignUps: true, env: { VIGIL_LOCAL_AGENT: 'false' } });
  t.after(() => v.stop());
  const viewer = await v.as('observer', 'example-observer-password');
  const user = (await v.read<User[]>('ListUsers')).find((u) => u.username === 'observer')!;
  const server = await v.write('CreateServer', { name: 'monitored', config: { enabled: false, address: 'ws://127.0.0.1:1' } });
  await v.write('GrantOnResource', {
    user_target: { type: 'User', id: user.id },
    resource_target: { type: 'Server', id: server.id },
    permission: 'View',
  });
  const db = new DatabaseSync(join(v.dataDir, 'vigil.db'));
  try {
    db.exec('BEGIN');
    const add = db.prepare(
      "INSERT INTO alerts(id, ts, level, target_type, target_id, type) VALUES(?, ?, ?, 'Server', ?, 'ServerUnreachable')",
    );
    const now = Date.now();
    for (let i = 0; i < 507; i++) add.run('event-' + i, now + i, i < 501 ? 'Critical' : 'Warning', server.id);
    add.run('private', now + 508, 'Ok', 'hidden');
    db.exec('COMMIT');
    assert.deepEqual(await v.read('CountAlerts'), { open: 508, critical: 501, warning: 6, ok: 1 });
    assert.deepEqual(await viewer.read('CountAlerts'), { open: 507, critical: 501, warning: 6, ok: 0 });
    assert.deepEqual(await viewer.read('CountAlerts', { day_bounds: null }), await viewer.read('CountAlerts'));
    const rows = await viewer.read<Reads['ListAlerts']['result']>('ListAlerts', { query: { resolved: false }, limit: 1000 });
    assert.equal(rows.length, 500);
    assert.ok(rows.every((a) => a.target.id === server.id));
    // The report spans all matching pages, open and resolved, using half-open intervals.
    db.prepare("UPDATE alerts SET resolved = 1 WHERE id = 'event-506'").run();
    add.run('outside', now + 509, 'Warning', server.id);
    const report = await viewer.read<Reads['CountAlerts']['result']>('CountAlerts', {
      day_bounds: [now + 1, now + 500, now + 506, now + 509],
    });
    assert.deepEqual(report.period, {
      days: [499, 6, 1],
      top: [{ type: 'Server', id: server.id, name: server.name, count: 506 }],
    });
    await assert.rejects(v.read('CountAlerts', { day_bounds: [now, now] }), /400/);
    await assert.rejects(v.read('CountAlerts', { day_bounds: Array.from({ length: 33 }, (_, i) => now + i) }), /400/);
  } finally {
    db.close();
  }
});

test('ListAlerts can continue inside a timestamp without losing ties or repeating a row', async (t) => {
  const v = await startCore({ env: { VIGIL_LOCAL_AGENT: 'false' } });
  t.after(() => v.stop());
  const ts = Date.now();
  const db = new DatabaseSync(join(v.dataDir, 'vigil.db'));
  const ids = ['a', 'b', 'c', 'd', 'e'];
  try {
    const add = db.prepare(
      "INSERT INTO alerts(id, ts, resolved, level, target_type, target_id, type) VALUES(?, ?, 1, 'Warning', 'System', '', 'Custom')",
    );
    for (const id of ids) add.run(id, id === 'e' ? ts - 1 : ts);
    const query = { type: 'Custom', resolved: true };
    const list = (more: object = {}) => v.read<Reads['ListAlerts']['result']>('ListAlerts', { query, limit: 2, ...more });
    const first = await list();
    const before = (a: Reads['ListAlerts']['result'][number]) => ({ before: a.ts, before_id: a.id });
    const cursor = before(first[1]!);
    const second = await list(cursor);
    const last = await list(before(second[1]!));
    assert.deepEqual([...first, ...second, ...last].map((a) => a.id).sort(), ids);
    assert.deepEqual(await list({ page: 1 }), second);
    assert.deepEqual(await list({ before: ts }), last);
    // A newer alert and an expired cursor row cannot shift the next page.
    add.run('new', ts + 1);
    db.prepare('DELETE FROM alerts WHERE id = ?').run(cursor.before_id);
    assert.deepEqual(await list(cursor), second);
  } finally {
    db.close();
  }
});
