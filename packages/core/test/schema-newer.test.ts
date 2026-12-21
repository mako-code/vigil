/**
 * A store a newer Core migrated is refused, untouched (db.ts refuseNewerStore): Core names the version that made it,
 * the schemas, and what to do, before the WAL mode, a migration or a pending restore's swap changes a byte. A store at
 * this Core's schema opens and records which Core brought it there (kv schema_by).
 */
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Db, RESTORE_PENDING, SCHEMA_BY, SCHEMA_VERSION, storeSchema, type SchemaBy } from '../src/db.ts';

const tmp = (tag: string) => mkdtempSync(join(tmpdir(), `vigil-cmp-schema-${tag}-`));
/** every file of the store (the database and its WAL and shared memory, when there), by content */
function fingerprint(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of readdirSync(dir).sort())
    if (/^vigil\.db|^restore-pending/.test(f))
      out[f] = createHash('sha256')
        .update(readFileSync(join(dir, f)))
        .digest('hex');
  return out;
}
/** a store made by this code, then moved on as a newer Core would: one migration further, and (maybe) its version noted */
function newerStore(dir: string, version?: string) {
  const db = new Db(dir, 'vigil.db', { version: '0.0.1-test' });
  db.sql.prepare('INSERT INTO migrations (n) VALUES (?)').run(SCHEMA_VERSION + 1);
  if (version) db.kvSet(SCHEMA_BY, { version, schema: SCHEMA_VERSION + 1, at: Date.now() } satisfies SchemaBy);
  else db.run('DELETE FROM kv WHERE key = ?', SCHEMA_BY);
  db.sql.close();
}

test('a store this Core can read opens, and says which Core brought it to its schema', () => {
  const dir = tmp('ok');
  try {
    const db = new Db(dir, 'vigil.db', { version: '1.2.3' });
    const by = db.kvGet<SchemaBy>(SCHEMA_BY)!;
    assert.equal(by.version, '1.2.3');
    assert.equal(by.schema, SCHEMA_VERSION);
    db.sql.close();
    // opened again by another Core of the same schema: the record stays the one that migrated it
    const again = new Db(dir, 'vigil.db', { version: '1.2.4' });
    assert.equal(again.kvGet<SchemaBy>(SCHEMA_BY)!.version, '1.2.3');
    again.sql.close();
    assert.deepEqual(storeSchema(join(dir, 'vigil.db')), { schema: SCHEMA_VERSION, by });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a store a newer Core migrated is refused with who made it and what to do, and not a byte of it changes', () => {
  const dir = tmp('newer');
  try {
    newerStore(dir, '9.9.9');
    const before = fingerprint(dir);
    assert.ok(before['vigil.db'], 'the store is there');
    assert.throws(
      () => new Db(dir, 'vigil.db', { version: '1.0.0' }),
      (e: Error) => {
        assert.match(e.message, /made by Vigil 9\.9\.9 \(schema \d+\)/);
        assert.match(e.message, new RegExp(`schema ${SCHEMA_VERSION + 1}\\b`));
        assert.match(e.message, new RegExp(`this Core is 1\\.0\\.0 and knows schema ${SCHEMA_VERSION} at most`));
        assert.match(e.message, /changed nothing/);
        assert.match(e.message, /Run Vigil 9\.9\.9 or newer/);
        assert.match(e.message, /restore the backup taken before the upgrade/);
        return true;
      },
    );
    assert.deepEqual(fingerprint(dir), before, 'the store, its WAL and shared memory are as they were');
    // still the newer schema: no migration, no record of this Core
    assert.equal(storeSchema(join(dir, 'vigil.db')).schema, SCHEMA_VERSION + 1);
    assert.equal(storeSchema(join(dir, 'vigil.db')).by?.version, '9.9.9');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a newer Core that stopped uncleanly (its migration still in the WAL) is seen through the WAL, and neither file changes', () => {
  const live = tmp('wal-live');
  const dir = tmp('wal');
  try {
    const db = new Db(live, 'vigil.db', { version: '0.0.1-test' });
    db.sql.exec('PRAGMA wal_autocheckpoint = 0');
    db.sql.prepare('INSERT INTO migrations (n) VALUES (?)').run(SCHEMA_VERSION + 1);
    db.kvSet(SCHEMA_BY, { version: '9.9.9', schema: SCHEMA_VERSION + 1, at: Date.now() } satisfies SchemaBy);
    // a copy taken while it runs: what a crash leaves (the newest commits only in the WAL)
    for (const f of ['vigil.db', 'vigil.db-wal', 'vigil.db-shm']) copyFileSync(join(live, f), join(dir, f));
    db.sql.close();
    assert.ok(readFileSync(join(dir, 'vigil.db-wal')).length > 0, 'the WAL holds commits');
    const { ['vigil.db-shm']: _shm, ...before } = fingerprint(dir);
    assert.throws(() => new Db(dir, 'vigil.db', { version: '1.0.0' }), /made by Vigil 9\.9\.9/);
    const { ['vigil.db-shm']: _shm2, ...after } = fingerprint(dir);
    assert.deepEqual(after, before, 'the store and its WAL are as they were');
  } finally {
    rmSync(live, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a newer store with no record of its maker is refused as made by a newer Vigil', () => {
  const dir = tmp('nomaker');
  try {
    newerStore(dir);
    assert.throws(
      () => new Db(dir, 'vigil.db', { version: '1.0.0' }),
      /made by a newer Vigil \(schema \d+\).*Run the Vigil version that made it, or a newer one/s,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a pending restore of a newer store is refused and not swapped in: the live store stays as it was', () => {
  const src = tmp('pending-src');
  const dir = tmp('pending');
  try {
    newerStore(src, '9.9.9');
    const live = new Db(dir, 'vigil.db', { version: '1.0.0' });
    live.kvSet('marker', 'live');
    live.sql.close();
    copyFileSync(join(src, 'vigil.db'), join(dir, RESTORE_PENDING));
    const before = fingerprint(dir);
    assert.throws(() => new Db(dir, 'vigil.db', { version: '1.0.0' }), /The restore waiting to be swapped in .* was made by Vigil 9\.9\.9/);
    assert.deepEqual(fingerprint(dir), before, 'nothing swapped, nothing written');
    assert.ok(existsSync(join(dir, RESTORE_PENDING)));
    assert.equal(storeSchema(join(dir, 'vigil.db')).schema, SCHEMA_VERSION);
  } finally {
    rmSync(src, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Core started on a newer store exits before it listens, saying why', () => {
  const dir = tmp('main');
  try {
    newerStore(dir, '9.9.9');
    const before = fingerprint(dir);
    const main = fileURLToPath(new URL('../src/main.ts', import.meta.url));
    const r = spawnSync(process.execPath, [main], {
      env: { ...process.env, VIGIL_DATA_DIR: dir, VIGIL_PORT: '9650', VIGIL_BIND: '127.0.0.1', VIGIL_LOCAL_AGENT: 'false' },
      encoding: 'utf8',
      timeout: 60_000,
    });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /Core did not start: This database .* was made by Vigil 9\.9\.9/);
    assert.doesNotMatch(r.stdout, /Vigil Core .* on http/);
    assert.deepEqual(fingerprint(dir), before);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a store from before 1.0 (its migrations, no baseline) is refused by name, untouched; a 1.0 store has the baseline', () => {
  const dir = tmp('pre10');
  try {
    // as 0.1.0 left it: five migrations run, no record of the version, no baseline
    const old = new DatabaseSync(join(dir, 'vigil.db'));
    old.exec(
      'CREATE TABLE migrations (n INTEGER PRIMARY KEY); CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE resources (id TEXT PRIMARY KEY)',
    );
    for (let i = 0; i < 5; i++) old.prepare('INSERT INTO migrations (n) VALUES (?)').run(i);
    old.close();
    const before = fingerprint(dir);
    assert.equal(storeSchema(join(dir, 'vigil.db')).before_1_0, true);
    assert.throws(
      () => new Db(dir, 'vigil.db', { version: '1.0.0' }),
      /was made by a Vigil before 1\.0, before 1\.0's database; this Core is 1\.0\.0 and does not carry it over\. Core did not open it and changed nothing in it\. Start this Core on a fresh data directory/,
    );
    assert.deepEqual(fingerprint(dir), before, 'the store is as it was');
    // a store this Core makes carries the baseline
    const fresh = tmp('pre10-fresh');
    try {
      new Db(fresh, 'vigil.db', { version: '1.0.0' }).sql.close();
      assert.equal(storeSchema(join(fresh, 'vigil.db')).before_1_0, undefined);
    } finally {
      rmSync(fresh, { recursive: true, force: true });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
