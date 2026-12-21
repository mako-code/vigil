/**
 * Perf: the resource lists Core keeps between reads (resources.ts) are never stale and never
 * shared. Every write path that reaches the table (a row added, changed, renamed, removed, a transaction rolled back)
 * is seen by the next read, and what one caller changes on what it was given is never what the next one reads.
 * In process, on a store of its own (no Docker, no network).
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'vigil-perf-cache-'));
let R: typeof import('../src/resources.ts');
let db: import('../src/db.ts').Db;

const add = (id: string, name: string, config: object = {}) =>
  db.run(
    "INSERT INTO resources (id, type, name, config, created_at, updated_at) VALUES (?, 'Server', ?, ?, 1, 1)",
    id,
    name,
    JSON.stringify(config),
  );

before(async () => {
  const { initCore } = await import('../src/core.ts');
  db = initCore({ data_dir: dir }).db;
  R = await import('../src/resources.ts');
  add('aaaaaaaaaaaaaaaaaaaaaaaa', 'alpha', { address: 'ws://127.0.0.1:1' });
  add('bbbbbbbbbbbbbbbbbbbbbbbb', 'beta');
});
after(() => rmSync(dir, { recursive: true, force: true }));

test('a read sees every change to the table: added, changed, renamed, removed', () => {
  assert.deepEqual(
    R.allResources('Server').map((s) => s.name),
    ['alpha', 'beta'],
  );
  add('cccccccccccccccccccccccc', 'gamma');
  assert.deepEqual(
    R.allResources('Server').map((s) => s.name),
    ['alpha', 'beta', 'gamma'],
  );
  db.run("UPDATE resources SET config = ? WHERE id = 'cccccccccccccccccccccccc'", JSON.stringify({ address: 'ws://10.0.0.9:8461' }));
  assert.equal(R.findResource('Server', 'gamma')?.config.address, 'ws://10.0.0.9:8461');
  db.run("UPDATE resources SET info = ? WHERE id = 'cccccccccccccccccccccccc'", JSON.stringify({ note: 'x' }));
  assert.equal((R.findResource('Server', 'gamma')?.info as { note?: string }).note, 'x');
  db.run("UPDATE resources SET name = 'delta' WHERE id = 'cccccccccccccccccccccccc'");
  assert.equal(R.findResource('Server', 'gamma'), undefined);
  assert.equal(R.findResource('Server', 'delta')?.id, 'cccccccccccccccccccccccc');
  db.run("DELETE FROM resources WHERE id = 'cccccccccccccccccccccccc'");
  assert.equal(R.findResource('Server', 'delta'), undefined);
  assert.deepEqual(
    R.allResources('Server').map((s) => s.name),
    ['alpha', 'beta'],
  );
});

test('what a caller changes on its copy is never what the next read gets', () => {
  const a = R.findResource('Server', 'alpha')!;
  a.config.address = 'ws://evil:1';
  a.name = 'changed';
  (a.info as Record<string, unknown>).x = 1;
  const all = R.allResources('Server');
  all[0]!.config.enabled = false;
  const again = R.findResource('Server', 'alpha')!;
  assert.equal(again.config.address, 'ws://127.0.0.1:1');
  assert.equal(again.name, 'alpha');
  assert.equal((again.info as Record<string, unknown>).x, undefined);
  assert.equal(again.config.enabled, true);
  const [found] = R.resourcesWhere('Server', (s) => s.name === 'alpha');
  found.config.address = 'ws://evil:2';
  assert.equal(R.resourcesWhere('Server', (s) => s.name === 'alpha')[0]!.config.address, 'ws://127.0.0.1:1');
});

test('a derived index is reused until a write, copied on read and refreshed after rollback', () => {
  let builds = 0;
  const byName = R.resourceIndex('Server', (rows) => {
    builds++;
    return new Map(rows.map((s) => [s.name, { address: s.config.address }]));
  });
  byName('alpha')!.address = 'changed';
  assert.equal(byName('alpha')?.address, 'ws://127.0.0.1:1');
  assert.equal(builds, 1);
  assert.throws(
    () =>
      db.tx(() => {
        db.run("UPDATE resources SET name = 'renamed' WHERE name = 'alpha'");
        assert.ok(byName('renamed'));
        assert.equal(byName('alpha'), undefined);
        throw new Error('rollback');
      }),
    /rollback/,
  );
  assert.equal(byName('renamed'), undefined);
  assert.ok(byName('alpha'));
  assert.equal(builds, 3);
});

test('a rolled back transaction leaves no read of what it wrote', () => {
  assert.throws(() =>
    db.tx(() => {
      db.run("UPDATE resources SET name = 'renamed' WHERE id = 'aaaaaaaaaaaaaaaaaaaaaaaa'");
      // read inside the transaction: the list kept now holds the rename
      assert.equal(R.findResource('Server', 'renamed')?.id, 'aaaaaaaaaaaaaaaaaaaaaaaa');
      throw new Error('no');
    }),
  );
  assert.equal(R.findResource('Server', 'renamed'), undefined);
  assert.equal(R.findResource('Server', 'alpha')?.id, 'aaaaaaaaaaaaaaaaaaaaaaaa');
});

test('an id is found before a name that looks like one', () => {
  add('dddddddddddddddddddddddd', 'aaaaaaaaaaaaaaaaaaaaaaaa');
  assert.equal(R.findResource('Server', 'aaaaaaaaaaaaaaaaaaaaaaaa')?.name, 'alpha');
});

test('history keeps both ends of a range, samples by time and leaves gaps empty', async () => {
  const { historicalStats } = await import('../src/monitor.ts');
  const put = (server: string, ts: number) => db.run('INSERT INTO stats VALUES (?, ?, ?)', server, ts, JSON.stringify({ ts }));
  db.tx(() => {
    for (let i = 0; i <= 600; i++) put('dense', i * 15000);
    for (const t of [0, 1, 2, 3, 4, 5, 6, 90, 100]) put('sparse', t);
  });
  const read = (server: string, since: number, points: number) => historicalStats(server, since, points).map((s) => s.ts);
  const ts = read('dense', 0, 600);
  assert.equal(ts.length, 600);
  assert.equal(ts[0], 0);
  assert.equal(ts.at(-1), 9000000);
  assert.deepEqual(read('dense', 0, 1), [9000000]);
  assert.deepEqual(read('dense', 15000, 2), [15000, 9000000]);
  assert.deepEqual(read('dense', 8999999, 10), [9000000]);
  assert.deepEqual(read('dense', 9000001, 10), []);
  assert.deepEqual(read('missing', 0, 1), []);
  assert.deepEqual(read('sparse', 0, 6), [0, 90, 100]);
  assert.deepEqual(read('sparse', 5, 4), [5, 6, 90, 100]);
});
