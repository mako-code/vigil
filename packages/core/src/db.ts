/**
 * Core's store: one SQLite file (node:sqlite, WAL). Rows keep their structured parts as JSON columns; the
 * helpers here are the only place SQL is written, so the rest of Core reads like it works with objects.
 */
import { DatabaseSync } from 'node:sqlite';
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { log } from './log.ts';

export type Row = Record<string, unknown>;

/**
 * Core's schema. 1.0 starts from one baseline (BASELINE, migration 0): a fresh store is made by it alone, with every
 * table, column and default 1.0 has (tables a module makes for itself are made by that module). A change after 1.0
 * appends a migration to MIGRATIONS (never edits one, never the baseline), with a marker comment of its own
 * (`-- <feature>: …`). A store without the 1.0 baseline (`schema_baseline` holding BASELINE_NAME) was made before 1.0 and
 * is refused, and so is one a newer Core migrated (`refuseNewerStore`).
 */
export const BASELINE_NAME = '1.0.0';
export const BASELINE = `
  -- 1.0 baseline: every table of Core's store as 1.0 makes it
  CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS resources (id TEXT PRIMARY KEY, type TEXT NOT NULL, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', template INTEGER NOT NULL DEFAULT 0, tags TEXT NOT NULL DEFAULT '[]', config TEXT NOT NULL DEFAULT '{}', info TEXT NOT NULL DEFAULT '{}', base_permission TEXT NOT NULL DEFAULT '{"level":"None","specific":[]}', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, UNIQUE(type, name));
  CREATE INDEX IF NOT EXISTS resources_type ON resources(type);
  CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE, password_hash TEXT, totp_secret TEXT, data TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS user_groups (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, data TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS permissions (id TEXT PRIMARY KEY, user_type TEXT NOT NULL, user_id TEXT NOT NULL, resource_type TEXT NOT NULL, resource_id TEXT NOT NULL, level TEXT NOT NULL, specific TEXT NOT NULL DEFAULT '[]', UNIQUE(user_type, user_id, resource_type, resource_id));
  CREATE TABLE IF NOT EXISTS api_keys (key TEXT PRIMARY KEY, secret_hash TEXT NOT NULL, user_id TEXT NOT NULL, name TEXT NOT NULL, created_at INTEGER NOT NULL, expires INTEGER NOT NULL DEFAULT 0, last_used_at INTEGER, access TEXT NOT NULL DEFAULT 'Manage', scope TEXT NOT NULL DEFAULT '{}', reveal_paths TEXT NOT NULL DEFAULT '[]', allowed_cidrs TEXT NOT NULL DEFAULT '[]', disabled_at INTEGER, disabled_reason TEXT NOT NULL DEFAULT '');
  CREATE TABLE IF NOT EXISTS tags (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, owner TEXT NOT NULL DEFAULT '', color TEXT NOT NULL DEFAULT 'Slate');
  CREATE TABLE IF NOT EXISTS git_accounts (id TEXT PRIMARY KEY, domain TEXT NOT NULL, https INTEGER NOT NULL DEFAULT 1, username TEXT NOT NULL, token TEXT NOT NULL DEFAULT '', UNIQUE(domain, username));
  CREATE TABLE IF NOT EXISTS registry_accounts (id TEXT PRIMARY KEY, domain TEXT NOT NULL, username TEXT NOT NULL, token TEXT NOT NULL DEFAULT '', UNIQUE(domain, username));
  CREATE TABLE IF NOT EXISTS onboarding_keys (id TEXT PRIMARY KEY, secret_hash TEXT NOT NULL, data TEXT NOT NULL);
  -- Activity: one row a run (runs.id is what run_id names everywhere)
  CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, operation TEXT NOT NULL, start_ts INTEGER NOT NULL, end_ts INTEGER, success INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL, operator TEXT NOT NULL, target_type TEXT NOT NULL, target_id TEXT NOT NULL, data TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS runs_target ON runs(target_type, target_id, start_ts DESC);
  CREATE INDEX IF NOT EXISTS runs_ts_who ON runs(start_ts DESC, operator, target_type, target_id);
  CREATE INDEX IF NOT EXISTS runs_type_ts ON runs(target_type, start_ts DESC);
  CREATE INDEX IF NOT EXISTS runs_failed ON runs(start_ts DESC) WHERE status = 'Complete' AND success = 0;
  CREATE INDEX IF NOT EXISTS runs_unfinished ON runs(start_ts DESC) WHERE status != 'Complete';
  CREATE TABLE IF NOT EXISTS alerts (id TEXT PRIMARY KEY, ts INTEGER NOT NULL, resolved INTEGER NOT NULL DEFAULT 0, resolved_ts INTEGER, level TEXT NOT NULL, target_type TEXT NOT NULL, target_id TEXT NOT NULL, type TEXT NOT NULL, data TEXT NOT NULL DEFAULT '{}');
  CREATE INDEX IF NOT EXISTS alerts_open ON alerts(resolved, ts DESC);
  CREATE INDEX IF NOT EXISTS alerts_target ON alerts(target_type, target_id, type, resolved);
  CREATE TABLE IF NOT EXISTS stats (server_id TEXT NOT NULL, ts INTEGER NOT NULL, data TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS stats_server ON stats(server_id, ts DESC);
  CREATE INDEX IF NOT EXISTS stats_ts ON stats(ts);
  CREATE TABLE IF NOT EXISTS deploy_history (id TEXT PRIMARY KEY, target_type TEXT NOT NULL, target_id TEXT NOT NULL, ts INTEGER NOT NULL, run_id TEXT, data TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS deploy_history_target ON deploy_history(target_type, target_id, ts DESC);
  CREATE TABLE IF NOT EXISTS terminals (name TEXT NOT NULL, server_id TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(server_id, name));
  -- builds run on a server or on a build machine (Settings › Build machines), kept by name
  CREATE TABLE IF NOT EXISTS build_machines (name TEXT PRIMARY KEY, kind TEXT NOT NULL, config TEXT NOT NULL DEFAULT '{}', info TEXT NOT NULL DEFAULT '{}', created_by TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
  -- the audit log (audit.ts): hash-chained, append-only, deleted only by retention behind a 'pruned' anchor
  CREATE TABLE IF NOT EXISTS audit_events (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, ts INTEGER NOT NULL, action TEXT NOT NULL, outcome TEXT NOT NULL, actor_type TEXT NOT NULL, actor_id TEXT NOT NULL DEFAULT '', actor_name TEXT NOT NULL DEFAULT '', credential TEXT NOT NULL DEFAULT '', ip TEXT NOT NULL DEFAULT '', user_agent TEXT NOT NULL DEFAULT '', via TEXT NOT NULL DEFAULT '', target_type TEXT NOT NULL DEFAULT '', target_id TEXT NOT NULL DEFAULT '', target_name TEXT NOT NULL DEFAULT '', reason_code TEXT NOT NULL DEFAULT '', details TEXT NOT NULL DEFAULT '{}', run_id TEXT, prev_hash TEXT NOT NULL, hash TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS audit_ts ON audit_events(ts DESC);
  CREATE INDEX IF NOT EXISTS audit_actor ON audit_events(actor_id, ts DESC);
  CREATE INDEX IF NOT EXISTS audit_action ON audit_events(action, ts DESC);
  CREATE INDEX IF NOT EXISTS audit_target ON audit_events(target_type, target_id, ts DESC);
  CREATE TABLE IF NOT EXISTS audit_anchors (id INTEGER PRIMARY KEY AUTOINCREMENT, seq INTEGER NOT NULL, ts INTEGER NOT NULL, hash TEXT NOT NULL, kind TEXT NOT NULL, signature TEXT NOT NULL, pub TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS audit_anchors_seq ON audit_anchors(seq);
  CREATE TABLE IF NOT EXISTS audit_sinks (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, kind TEXT NOT NULL, config TEXT NOT NULL, secret TEXT NOT NULL DEFAULT '', enabled INTEGER NOT NULL DEFAULT 1, cursor INTEGER NOT NULL DEFAULT 0, last_ok INTEGER, last_error TEXT NOT NULL DEFAULT '', failing_since INTEGER, created_at INTEGER NOT NULL);
  CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit_events BEGIN SELECT RAISE(ABORT, 'audit events are append-only'); END;
  CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit_events WHEN NOT EXISTS (SELECT 1 FROM audit_anchors WHERE kind = 'pruned' AND seq >= OLD.seq) BEGIN SELECT RAISE(ABORT, 'audit events are deleted only by retention'); END;
  CREATE TRIGGER IF NOT EXISTS audit_anchor_no_update BEFORE UPDATE ON audit_anchors BEGIN SELECT RAISE(ABORT, 'audit anchors are append-only'); END;
  CREATE TRIGGER IF NOT EXISTS audit_anchor_no_delete BEFORE DELETE ON audit_anchors BEGIN SELECT RAISE(ABORT, 'audit anchors are append-only'); END;
  -- people: sessions as rows, lockout counts, invitations, live roles, SCIM connections, sign-in providers
  CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL, idle_expires_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, method TEXT NOT NULL, second_factor TEXT NOT NULL DEFAULT '', ip TEXT NOT NULL DEFAULT '', user_agent TEXT NOT NULL DEFAULT '', restricted TEXT NOT NULL DEFAULT '', revoked_at INTEGER, revoked_by TEXT, revoke_reason TEXT, signed_in_at INTEGER NOT NULL DEFAULT 0);
  CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id, revoked_at);
  CREATE TABLE IF NOT EXISTS auth_failures (key TEXT PRIMARY KEY, n INTEGER NOT NULL DEFAULT 0, first_ts INTEGER NOT NULL, last_ts INTEGER NOT NULL, locked_until INTEGER NOT NULL DEFAULT 0, locks INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE IF NOT EXISTS invitations (id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, username TEXT NOT NULL COLLATE NOCASE, email TEXT NOT NULL DEFAULT '', groups TEXT NOT NULL DEFAULT '[]', admin INTEGER NOT NULL DEFAULT 0, created_by TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, accepted_at INTEGER, accepted_user TEXT, revoked_at INTEGER, revoked_by TEXT);
  CREATE INDEX IF NOT EXISTS invitations_open ON invitations(accepted_at, revoked_at, expires_at);
  CREATE TABLE IF NOT EXISTS roles (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, description TEXT NOT NULL DEFAULT '', grants TEXT NOT NULL DEFAULT '{}', capabilities TEXT NOT NULL DEFAULT '[]', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS role_bindings (role_id TEXT NOT NULL REFERENCES roles(id) ON DELETE CASCADE, subject_type TEXT NOT NULL, subject_id TEXT NOT NULL, created_at INTEGER NOT NULL, created_by TEXT NOT NULL, PRIMARY KEY(role_id, subject_type, subject_id));
  CREATE INDEX IF NOT EXISTS role_bindings_subject ON role_bindings(subject_type, subject_id);
  -- a SCIM connection changes the accounts it made; every account only where an admin turned that on (manage_all)
  CREATE TABLE IF NOT EXISTS scim_connections (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, token_hash TEXT NOT NULL UNIQUE, token_hint TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, created_by TEXT NOT NULL, last_used_at INTEGER, manage_all INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE IF NOT EXISTS sign_in_providers (id TEXT PRIMARY KEY, name TEXT NOT NULL, icon TEXT NOT NULL DEFAULT 'key', kind TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 0, client_id TEXT NOT NULL, client_secret TEXT NOT NULL DEFAULT '', config TEXT NOT NULL DEFAULT '{}', first_sign_in TEXT NOT NULL DEFAULT 'pending', groups TEXT NOT NULL DEFAULT '[]', tested_at INTEGER, tested_by TEXT NOT NULL DEFAULT '', test TEXT NOT NULL DEFAULT 'null', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS sign_in_identities (provider_id TEXT NOT NULL, subject TEXT NOT NULL, user_id TEXT NOT NULL, username TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '', linked_at INTEGER NOT NULL, last_sign_in_at INTEGER, PRIMARY KEY(provider_id, subject));
  CREATE UNIQUE INDEX IF NOT EXISTS sign_in_identities_user ON sign_in_identities(user_id, provider_id);
  -- the secret manager: environments (each its own data key), secrets in folders, every value a version
  CREATE TABLE IF NOT EXISTS secret_environments (id TEXT PRIMARY KEY, slug TEXT NOT NULL UNIQUE, name TEXT NOT NULL, position INTEGER NOT NULL DEFAULT 0, protected INTEGER NOT NULL DEFAULT 0, data_key TEXT NOT NULL, data_key_id TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS secrets (id TEXT PRIMARY KEY, path TEXT NOT NULL DEFAULT '/', name TEXT NOT NULL, is_secret INTEGER NOT NULL DEFAULT 1, description TEXT NOT NULL DEFAULT '', generator TEXT NOT NULL DEFAULT '{}', rotation TEXT NOT NULL DEFAULT '{}', rotated_at INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, created_by TEXT NOT NULL DEFAULT '', updated_at INTEGER NOT NULL, deleted_at INTEGER, UNIQUE(path, name));
  CREATE TABLE IF NOT EXISTS secret_versions (id TEXT PRIMARY KEY, secret_id TEXT NOT NULL REFERENCES secrets(id) ON DELETE CASCADE, env_id TEXT NOT NULL DEFAULT 'base', target_type TEXT NOT NULL DEFAULT '', target_id TEXT NOT NULL DEFAULT '', version INTEGER NOT NULL, value TEXT NOT NULL, sealed INTEGER NOT NULL DEFAULT 1, digest TEXT NOT NULL, removed INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, created_by TEXT NOT NULL, change_id TEXT NOT NULL, superseded_at INTEGER, UNIQUE(secret_id, env_id, target_type, target_id, version));
  CREATE INDEX IF NOT EXISTS secret_versions_current ON secret_versions(secret_id, env_id, target_type, target_id) WHERE superseded_at IS NULL;
  CREATE INDEX IF NOT EXISTS secret_versions_env ON secret_versions(env_id, created_at);
  CREATE TABLE IF NOT EXISTS secret_changes (id TEXT PRIMARY KEY, ts INTEGER NOT NULL, user_id TEXT NOT NULL, env_id TEXT NOT NULL, summary TEXT NOT NULL, status TEXT NOT NULL, draft TEXT NOT NULL DEFAULT '', draft_digest TEXT NOT NULL DEFAULT '', items TEXT NOT NULL DEFAULT '[]', comment TEXT NOT NULL DEFAULT '', approval_id TEXT, applied_at INTEGER, applied_by TEXT NOT NULL DEFAULT '', source TEXT NOT NULL DEFAULT 'ui');
  CREATE INDEX IF NOT EXISTS secret_changes_env ON secret_changes(env_id, ts DESC);
  CREATE TABLE IF NOT EXISTS secret_snapshots (id TEXT PRIMARY KEY, env_id TEXT NOT NULL, ts INTEGER NOT NULL, label TEXT NOT NULL, made_by TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS secret_uses (resource_type TEXT NOT NULL, resource_id TEXT NOT NULL, ref TEXT NOT NULL, secret_id TEXT NOT NULL, env_id TEXT NOT NULL, deployed_digest TEXT NOT NULL DEFAULT '', deployed_at INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(resource_type, resource_id, ref));
  CREATE INDEX IF NOT EXISTS secret_uses_secret ON secret_uses(secret_id);
  CREATE TABLE IF NOT EXISTS secret_shares (id TEXT PRIMARY KEY, ciphertext TEXT NOT NULL, created_by TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, views_left INTEGER NOT NULL DEFAULT 1, require_sign_in INTEGER NOT NULL DEFAULT 0, source TEXT NOT NULL DEFAULT '', secret_id TEXT NOT NULL DEFAULT '', env_id TEXT NOT NULL DEFAULT '', secret_version INTEGER NOT NULL DEFAULT 0, ended_at INTEGER, ended_reason TEXT NOT NULL DEFAULT '');
  -- approvals (approvals.ts): a protected app's or secret environment's policy, the requests that wait on it, what each
  -- app was last deployed with (for a request's diff), and break-glass windows
  CREATE TABLE IF NOT EXISTS approval_policies (
    id TEXT PRIMARY KEY, target_type TEXT NOT NULL, target_id TEXT NOT NULL, approver_groups TEXT NOT NULL DEFAULT '[]', required INTEGER NOT NULL DEFAULT 1,
    covers TEXT NOT NULL DEFAULT '[]', expires_hours INTEGER NOT NULL DEFAULT 24, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    updated_by TEXT NOT NULL, UNIQUE(target_type, target_id)
  );
  CREATE TABLE IF NOT EXISTS approval_requests (
    id TEXT PRIMARY KEY, kind TEXT NOT NULL, status TEXT NOT NULL, target_type TEXT NOT NULL, target_id TEXT NOT NULL, target_name TEXT NOT NULL DEFAULT '',
    operation TEXT NOT NULL DEFAULT '', origin TEXT NOT NULL DEFAULT 'manual', summary TEXT NOT NULL DEFAULT '', comment TEXT NOT NULL DEFAULT '',
    requested_by TEXT NOT NULL, requesters TEXT NOT NULL DEFAULT '[]', requested_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
    payload TEXT NOT NULL DEFAULT '{}', payload_digest TEXT NOT NULL DEFAULT '', salt TEXT NOT NULL DEFAULT '', digest TEXT NOT NULL DEFAULT '',
    preview TEXT NOT NULL DEFAULT '{}', decisions TEXT NOT NULL DEFAULT '[]', run_id TEXT, change_id TEXT, closed_at INTEGER, closed_reason TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX IF NOT EXISTS approval_requests_status ON approval_requests(status, expires_at);
  CREATE INDEX IF NOT EXISTS approval_requests_target ON approval_requests(target_type, target_id, status);
  CREATE TABLE IF NOT EXISTS approval_deployed (target_id TEXT PRIMARY KEY, config TEXT NOT NULL, at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS break_glass (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL, reason TEXT NOT NULL, started_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
    ended_at INTEGER, ended_reason TEXT NOT NULL DEFAULT '', ended_by TEXT NOT NULL DEFAULT '', bypassed INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS break_glass_open ON break_glass(user_id, ended_at);
  -- CI trust (ci-trust.ts): the rules that say which CI jobs Vigil believes, and each token's jti until it would have
  -- expired (a token is taken once); secret syncs (secret-sync.ts): what Vigil pushes to GitHub Actions secrets and what
  -- it pushed (a keyed digest of each value, never the value)
  CREATE TABLE IF NOT EXISTS ci_trust_rules (
    id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, config TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
    created_by TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, updated_by TEXT NOT NULL DEFAULT '',
    last_used_at INTEGER, last_used TEXT NOT NULL DEFAULT ''
  );
  CREATE TABLE IF NOT EXISTS ci_jti (iss TEXT NOT NULL, jti TEXT NOT NULL, exp INTEGER NOT NULL, PRIMARY KEY (iss, jti));
  CREATE INDEX IF NOT EXISTS ci_jti_exp ON ci_jti(exp);
  CREATE TABLE IF NOT EXISTS secret_syncs (
    id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, config TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
    created_by TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    last_push_at INTEGER, last_push_by TEXT NOT NULL DEFAULT '', last_run TEXT NOT NULL DEFAULT '', last_error TEXT NOT NULL DEFAULT '',
    checked_at INTEGER, remote TEXT NOT NULL DEFAULT '[]', check_error TEXT NOT NULL DEFAULT ''
  );
  CREATE TABLE IF NOT EXISTS secret_sync_items (
    sync_id TEXT NOT NULL REFERENCES secret_syncs(id) ON DELETE CASCADE, name TEXT NOT NULL, source TEXT NOT NULL DEFAULT '',
    digest TEXT NOT NULL, pushed_at INTEGER NOT NULL, remote_updated_at TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (sync_id, name)
  );
  -- importer: what an import brought over, by the source's id (importing again changes nothing; a stopped import resumes)
  CREATE TABLE IF NOT EXISTS import_items (
    source TEXT NOT NULL, instance TEXT NOT NULL, kind TEXT NOT NULL, source_id TEXT NOT NULL, source_name TEXT NOT NULL DEFAULT '',
    target_type TEXT NOT NULL, target_id TEXT NOT NULL, target_name TEXT NOT NULL DEFAULT '', run_id TEXT NOT NULL DEFAULT '',
    imported_at INTEGER NOT NULL, handed_over_at INTEGER,
    PRIMARY KEY (source, instance, kind, source_id)
  );
  -- the mark of the 1.0 baseline: a store without it was made before 1.0 (storeSchema)
  CREATE TABLE IF NOT EXISTS schema_baseline (name TEXT PRIMARY KEY);
  INSERT OR IGNORE INTO schema_baseline (name) VALUES ('${BASELINE_NAME}');
`;

/** Migration 0 is the baseline; every change after 1.0 is appended here. */
const MIGRATIONS: string[] = [BASELINE];

/** The schema version a database file is at (the highest migration it ran). */
export const SCHEMA_VERSION = MIGRATIONS.length - 1;

/** A restore staged by RestoreCoreDatabase, swapped in when Core next starts (never under a running Core). */
export const RESTORE_PENDING = 'restore-pending.db';

export interface RestoreMeta {
  file: string;
  /** when the backup was made (ms), as the backups list shows it; missing when the restore has no note */
  backup_ts?: number;
  staged_at: number;
  staged_by: string;
  staged_by_id?: string;
  kept?: string;
  restored_at?: number;
}

function swapInPendingRestore(dir: string, file: string): RestoreMeta | null {
  const pending = join(dir, RESTORE_PENDING);
  if (!existsSync(pending)) return null;
  const live = join(dir, file);
  // the old database was copied to backups/pre-restore when the restore was staged; its WAL goes with it
  for (const f of [`${live}-wal`, `${live}-shm`]) rmSync(f, { force: true });
  renameSync(pending, live);
  let meta: RestoreMeta = { file: '(unknown)', staged_at: 0, staged_by: '' };
  try {
    meta = { ...meta, ...JSON.parse(readFileSync(join(dir, 'restore-pending.json'), 'utf8')) };
  } catch {
    // a restore without its note still restores
  }
  meta.restored_at = Date.now();
  rmSync(join(dir, 'restore-pending.json'), { force: true });
  writeFileSync(join(dir, 'last-restore.json'), JSON.stringify(meta));
  log.info(`Restored the database from ${meta.file}`);
  return meta;
}

/** the kv record of the Core that brought a store to its schema: who to name when an older Core is started on it */
export const SCHEMA_BY = 'schema_by';
export interface SchemaBy {
  version: string;
  schema: number;
  at: number;
}

/**
 * The schema a store file is at and which Core brought it there, read without changing a byte of it (read-only; no
 * WAL mode, no table, no migration). A file that is not a store yet (empty, no migrations table) is at -1.
 */
export function storeSchema(path: string): { schema: number; by?: SchemaBy; before_1_0?: true } {
  if (!existsSync(path) || statSync(path).size === 0) return { schema: -1 };
  // with no WAL content the file is the whole store: read as immutable, SQLite makes no -wal or -shm beside it. A WAL
  // left by a Core that stopped uncleanly holds the newest commits (a migration among them): read through it
  const wal = `${path}-wal`;
  const whole = !existsSync(wal) || statSync(wal).size === 0;
  const url = pathToFileURL(path);
  url.searchParams.set('immutable', '1');
  const db = whole ? new DatabaseSync(url, { readOnly: true }) : new DatabaseSync(path, { readOnly: true });
  try {
    const has = (t: string) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
    const schema = has('migrations')
      ? Number((db.prepare('SELECT MAX(n) AS n FROM migrations').get() as { n: number | null }).n ?? -1)
      : -1;
    let by: SchemaBy | undefined;
    if (has('kv')) {
      const r = db.prepare('SELECT value FROM kv WHERE key = ?').get(SCHEMA_BY) as { value: string } | undefined;
      by = r ? json<SchemaBy | undefined>(r.value, undefined) : undefined;
    }
    // a store with migrations but not 1.0's baseline was made before 1.0: its numbers mean other migrations
    return { schema, by, ...(schema >= 0 && !hasBaseline(db) ? { before_1_0: true as const } : {}) };
  } finally {
    db.close();
  }
}

/** whether an open store carries 1.0's baseline (its `schema_baseline` row) */
export function hasBaseline(db: DatabaseSync): boolean {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_baseline'").get()) return false;
  return !!db.prepare('SELECT 1 FROM schema_baseline WHERE name = ?').get(BASELINE_NAME);
}

/**
 * Core never opens a store a newer Core has migrated: it has no way to know what that schema means, and its own
 * writes could break it. It refuses before anything touches the file (the WAL mode, the migrations, a pending
 * restore's swap), saying who made the store and what to do. No setting overrides it.
 */
function refuseNewerStore(path: string, version: string, what = 'This database') {
  const { schema, by, before_1_0 } = storeSchema(path);
  if (before_1_0) {
    throw new Error(
      `${what} (${path}) was made by ${by?.version ? `Vigil ${by.version}` : 'a Vigil before 1.0'}, before 1.0's database; this Core is ${version || 'a 1.x Core'} and does not carry it over. ` +
        `Core did not open it and changed nothing in it. Start this Core on a fresh data directory, or run the version that made it.`,
    );
  }
  if (schema <= SCHEMA_VERSION) return;
  const maker = by?.version ? `Vigil ${by.version}` : 'a newer Vigil';
  throw new Error(
    `${what} (${path}) was made by ${maker} (schema ${schema}); this Core is ${version || 'an older version'} and knows schema ${SCHEMA_VERSION} at most. ` +
      `Core did not open it and changed nothing in it. Run ${by?.version ? `Vigil ${by.version} or newer` : 'the Vigil version that made it, or a newer one'} on this data directory, ` +
      `or restore the backup taken before the upgrade (Settings › Backups; the files are in the backups folder of the data directory) into a fresh data directory.`,
  );
}

export class Db {
  readonly sql: DatabaseSync;
  /** set when this start swapped a staged restore in: the audit log says so in its chain (audit.ts) */
  readonly restored: RestoreMeta | null = null;
  private stmts = new Map<string, ReturnType<DatabaseSync['prepare']>>();

  /** `version`: the Core opening it, recorded as the one that brought the store to its schema (`SCHEMA_BY`) */
  constructor(dir: string, file = 'vigil.db', o: { version?: string } = {}) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (file !== ':memory:') {
      // a store (or a restore waiting to be swapped in) that a newer Core migrated is refused before it is touched
      const pending = join(dir, RESTORE_PENDING);
      if (existsSync(pending)) refuseNewerStore(pending, o.version ?? '', 'The restore waiting to be swapped in');
      else refuseNewerStore(join(dir, file), o.version ?? '');
    }
    const restored = file !== ':memory:' ? swapInPendingRestore(dir, file) : null;
    this.restored = restored;
    if (file !== ':memory:') {
      // made 0600 before SQLite opens it (a new database is never readable by others, not even for a moment)
      if (!existsSync(join(dir, file))) closeSync(openSync(join(dir, file), 'a', 0o600));
      keepDbPrivate(dir, file);
    }
    this.sql = new DatabaseSync(file === ':memory:' ? ':memory:' : join(dir, file));
    // SQLite's lower() only handles ASCII. Activity searches names in the same case as the web app.
    this.sql.function('vigil_lower', { deterministic: true, directOnly: true }, (value) => String(value ?? '').toLowerCase());
    // secure_delete: a deleted or replaced value (a session key moved out, a token sealed) is zeroed, not left in a free page
    this.sql.exec(
      'PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA secure_delete = ON;',
    );
    if (file !== ':memory:') keepDbPrivate(dir, file);
    this.sql.exec('CREATE TABLE IF NOT EXISTS migrations (n INTEGER PRIMARY KEY)');
    const done = new Set((this.sql.prepare('SELECT n FROM migrations').all() as { n: number }[]).map((r) => r.n));
    let migrated = false;
    MIGRATIONS.forEach((m, i) => {
      if (done.has(i)) return;
      this.sql.exec('BEGIN');
      this.sql.exec(m);
      this.sql.prepare('INSERT INTO migrations (n) VALUES (?)').run(i);
      this.sql.exec('COMMIT');
      migrated = true;
    });
    // which Core brought the store to its schema (named when an older Core is started on it): set when the schema moved
    // (a store whose first migration ran has kv; a hand-made fixture may not: nothing is recorded there)
    const hasKv = !!this.sql.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'kv'").get();
    const by = hasKv ? this.kvGet<SchemaBy>(SCHEMA_BY) : undefined;
    if (hasKv && (migrated || !by || by.schema !== SCHEMA_VERSION))
      this.kvSet(SCHEMA_BY, { version: o.version || 'unknown', schema: SCHEMA_VERSION, at: Date.now() } satisfies SchemaBy);
    // the restored log says it was restored (the update made when it was staged lived in the database it replaced)
    if (restored) {
      const now = Date.now();
      const log = {
        stage: 'Restore the database',
        command: restored.file,
        stdout: `Restored ${restored.file}${restored.staged_by ? `, staged by ${restored.staged_by}` : ''}${restored.staged_at ? ` at ${new Date(restored.staged_at).toISOString()}` : ''}.${restored.kept ? ` The database it replaced is kept at ${restored.kept}.` : ''}\n`,
        stderr: '',
        success: true,
        start_ts: restored.staged_at || now,
        end_ts: now,
      };
      this.sql
        .prepare(
          'INSERT INTO runs (id, operation, start_ts, end_ts, success, status, operator, target_type, target_id, data) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?)',
        )
        .run(
          newId(),
          'RestoreCoreDatabase',
          restored.staged_at || now,
          now,
          'Complete',
          restored.staged_by_id || 'System',
          'System',
          '',
          JSON.stringify({ operator_name: restored.staged_by || 'System', target_name: 'System', logs: [log] }),
        );
      // a backup holds the update that was making it, still running: it did its work (this is that copy)
      for (const r of this.sql
        .prepare("SELECT id, data FROM runs WHERE operation = 'BackupCoreDatabase' AND status != 'Complete'")
        .all() as { id: string; data: string }[]) {
        const d = json<{ logs?: { stage: string; success: boolean; end_ts: number }[] }>(r.data, {});
        for (const l of d.logs ?? []) if (!l.end_ts) l.end_ts = now;
        this.sql
          .prepare("UPDATE runs SET status = 'Complete', success = 1, end_ts = ?, data = ? WHERE id = ?")
          .run(now, JSON.stringify(d), r.id);
      }
    }
  }

  private stmt(q: string) {
    let s = this.stmts.get(q);
    if (!s) {
      s = this.sql.prepare(q);
      this.stmts.set(q, s);
    }
    return s;
  }

  iterate<T = Row>(q: string, ...args: unknown[]): Iterable<T> {
    return this.stmt(q).iterate(...(args as never[])) as Iterable<T>;
  }
  all<T = Row>(q: string, ...args: unknown[]): T[] {
    return this.stmt(q).all(...(args as never[])) as T[];
  }
  get<T = Row>(q: string, ...args: unknown[]): T | undefined {
    return this.stmt(q).get(...(args as never[])) as T | undefined;
  }
  run(q: string, ...args: unknown[]) {
    return this.stmt(q).run(...(args as never[]));
  }
  tx<T>(fn: () => T): T {
    this.sql.exec('BEGIN');
    try {
      const r = fn();
      this.sql.exec('COMMIT');
      return r;
    } catch (e) {
      // SQLite ends the transaction itself on some errors (a full disk)
      if (this.sql.isTransaction) this.sql.exec('ROLLBACK');
      for (const f of this.rolledBack) f();
      throw e;
    }
  }

  private rolledBack: (() => void)[] = [];
  /** `f` runs after a transaction is rolled back (what a cache of rows read inside it holds may not be so any more) */
  onRollback(f: () => void) {
    this.rolledBack.push(f);
  }

  kvGet<T>(key: string): T | undefined {
    const r = this.get<{ value: string }>('SELECT value FROM kv WHERE key = ?', key);
    return r ? (JSON.parse(r.value) as T) : undefined;
  }
  kvSet(key: string, value: unknown) {
    this.run('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, JSON.stringify(value));
  }

  /**
   * Back the database up to a file (VACUUM INTO: a consistent copy while Core runs), on a thread and a connection of its
   * own: a large one takes seconds, which Core does not stop for. The copy is Core's user's alone from its first byte.
   */
  async backup(path: string) {
    closeSync(openSync(path, 'wx', 0o600));
    const from = this.sql.location();
    await new Promise<void>((resolve, reject) => {
      const w = new Worker(BACKUP_THREAD, { eval: true, workerData: { from, into: `VACUUM INTO '${path.replace(/'/g, "''")}'` } });
      w.once('error', reject);
      w.once('exit', (code) => (code ? reject(new Error(`The copy ended with code ${code}`)) : resolve()));
    }).catch((e) => {
      // one cut short is no copy
      rmSync(path, { force: true });
      throw e;
    });
  }

  /** Write the WAL into the database and empty it: what was deleted or replaced is then gone from both files. */
  checkpoint() {
    this.sql.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  }

  /**
   * The file written again whole, with no free page left (secure_delete zeroes only what is freed from now
   * on: a page an older store freed keeps what it held), then the WAL emptied.
   */
  compact() {
    this.sql.exec('VACUUM');
    this.checkpoint();
  }
}

const BACKUP_THREAD = `
  const { workerData } = require('node:worker_threads');
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(workerData.from, { readOnly: true });
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec(workerData.into);
  db.close();
`;

/** The database and its WAL and shared-memory files, Core's user's alone (SQLite gives the WAL the database's mode). */
function keepDbPrivate(dir: string, file: string) {
  for (const f of [file, `${file}-wal`, `${file}-shm`]) {
    const p = join(dir, f);
    if (!existsSync(p)) continue;
    try {
      chmodSync(p, 0o600);
    } catch (e) {
      log.warn(`Could not make ${p} private (mode 600): ${(e as Error).message}`);
    }
  }
}

/** SQLite's codes for a store that cannot be used now, and may be again: busy, locked, read-only, I/O, full, cannot open */
const PASSING = new Set([5, 6, 8, 10, 13, 14]);
/** Whether an error is the store's own for now (a full disk): what failed with it is worth trying again. */
export function storeUnavailable(e: unknown): boolean {
  const { code, errcode } = (e ?? {}) as { code?: string; errcode?: number };
  return code === 'ERR_SQLITE_ERROR' && typeof errcode === 'number' && PASSING.has(errcode & 0xff);
}

/** A write Core makes as it starts. While the store cannot be written it is tried again, and Core starts without it. */
export function writeOnStart(what: string, write: () => void) {
  try {
    write();
  } catch (e) {
    if (!storeUnavailable(e)) throw e;
    log.error(`${what}: the database cannot be written now; trying again`, e);
    setTimeout(() => writeOnStart(what, write), 5000).unref();
  }
}

export const newId = () => randomUUID().replace(/-/g, '').slice(0, 24);
export const json = <T>(s: unknown, d: T): T => {
  if (typeof s !== 'string') return d;
  try {
    return JSON.parse(s) as T;
  } catch {
    return d;
  }
};
