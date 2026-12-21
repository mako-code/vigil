/**
 * One schema: a fresh store is made by the 1.0 baseline alone (db.ts BASELINE, migration 0), carries its mark
 * (`schema_baseline` holding BASELINE_NAME) and is not taken for a store made before 1.0. A store without the mark is
 * refused (schema-newer.test.ts).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BASELINE, BASELINE_NAME, Db, SCHEMA_VERSION, storeSchema } from '../src/db.ts';

test('the baseline makes the whole store and its mark, and nothing but tables, indices and triggers', () => {
  assert.equal(SCHEMA_VERSION, 0);
  const statements = BASELINE.replace(/--.*$/gm, '')
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean);
  const verbs = new Set(statements.map((s) => s.split(/\s+/).slice(0, 2).join(' ').toUpperCase()));
  assert.deepEqual(
    [...verbs].filter((v) => !/^(CREATE (TABLE|INDEX|UNIQUE|TRIGGER)|INSERT OR|SELECT RAISE|END)/.test(v)),
    [],
    'only tables, indices, triggers and the mark',
  );
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(BASELINE);
  const objects = (db.prepare('SELECT COUNT(*) AS n FROM sqlite_master').get() as { n: number }).n;
  assert.ok(objects > 60, `the baseline makes the store (${objects} objects)`);
  assert.deepEqual(
    db
      .prepare('SELECT name FROM schema_baseline')
      .all()
      .map((r) => (r as { name: string }).name),
    [BASELINE_NAME],
  );
  // run again (every statement is idempotent): nothing changes
  db.exec(BASELINE);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM sqlite_master').get() as { n: number }).n, objects);
  db.close();
});

test('a fresh store is migration 0 alone, with every table and the defaults 1.0 has', () => {
  const dir = mkdtempSync(join(tmpdir(), 'vigil-schema-baseline-'));
  try {
    const db = new Db(dir, 'vigil.db', { version: '1.0.0' });
    assert.deepEqual(
      db.all<{ n: number }>('SELECT n FROM migrations').map((r) => r.n),
      [0],
    );
    const cols = (t: string) => db.all<{ name: string; dflt_value: string | null }>(`PRAGMA table_info(${t})`);
    assert.ok(cols('runs').some((c) => c.name === 'operation'));
    assert.ok(cols('deploy_history').some((c) => c.name === 'run_id'));
    assert.ok(cols('audit_events').some((c) => c.name === 'run_id'));
    assert.ok(cols('sessions').some((c) => c.name === 'signed_in_at'));
    assert.ok(cols('secret_shares').some((c) => c.name === 'secret_id'));
    // an API key's access is Manage when it is not said
    assert.equal(cols('api_keys').find((c) => c.name === 'access')?.dflt_value, "'Manage'");
    assert.equal(cols('scim_connections').find((c) => c.name === 'manage_all')?.dflt_value, '0');
    for (const t of [
      'build_machines',
      'approval_policies',
      'approval_requests',
      'approval_deployed',
      'break_glass',
      'ci_trust_rules',
      'ci_jti',
      'secret_syncs',
      'secret_sync_items',
      'import_items',
    ])
      assert.ok(cols(t).length > 0, `${t} is in the baseline`);
    db.sql.close();
    assert.equal(storeSchema(join(dir, 'vigil.db')).before_1_0, undefined);
    // opened again: no migration runs twice
    const again = new Db(dir, 'vigil.db', { version: '1.0.0' });
    assert.deepEqual(
      again.all<{ n: number }>('SELECT n FROM migrations').map((r) => r.n),
      [0],
    );
    again.sql.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
