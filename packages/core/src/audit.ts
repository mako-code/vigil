/**
 * The audit log: the security record, apart from Activity. Who signed in and who did not, who saw a
 * secret, who changed who may do what, what left Vigil. Append-only and tamper-evident:
 *
 *   - every event carries the hash of the one before it: `hash = SHA-256(prev_hash ‖ canonical JSON of the event)`
 *     (`auditCanonical`, @vigil/shared/audit). The first event's `prev_hash` is `SHA-256('vigil-audit:' + install id)`;
 *   - the database refuses an UPDATE of an event, and a DELETE that no signed `pruned` anchor covers (db.ts triggers);
 *   - every hour, and when Core stops, the chain's head is signed with Core's Ed25519 identity (the key agents pin): a
 *     checkpoint anchor. An anchor is also an event (`audit.chain.anchored`), so it reaches every sink in order: a copy
 *     outside the database is what makes a rewrite of the whole chain evident;
 *   - retention writes a `pruned` anchor (the last pruned event's seq and hash) before it deletes, and a restored
 *     database gets a `restored` anchor and an `audit.chain.restored` event.
 *
 * Values are never written. `details` holds only the fields of `AUDIT_DETAIL_FIELDS`, and every string in an event is
 * checked once more against every secret value Core knows (`setAuditScrubber`).
 *
 * Who made the request (address, user agent, credential) comes from `auditRequest` (AsyncLocalStorage), set by the
 * server for every call; a module only says what happened: `audit({ action, actor, target, details })`.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, createHmac, sign as edSign, verify as edVerify } from 'node:crypto';
import type { ResourceTarget, User } from '@vigil/shared';
import {
  AUDIT_ACTIONS,
  AUDIT_DETAIL_FIELDS,
  auditAnchorText,
  auditCanonical,
  isAuditAction,
  type AuditAction,
  type AuditActorType,
  type AuditAnchor,
  type AuditAnchorKind,
  type AuditDetails,
  type AuditEvent,
  type AuditGroup,
  type AuditOutcome,
  type AuditVia,
} from '@vigil/shared';
import { importPub } from '@vigil/shared/node/keys';
import { core } from './core.ts';
import { currentVia } from './call-origin.ts';
import { newId } from './db.ts';
import { log } from './log.ts';

// ------------------------------------------------------------------ who is asking
export interface AuditRequest {
  ip?: string;
  user_agent?: string;
  via?: AuditVia;
  /** the session's id or the API key's public id */
  credential?: string;
}
const requests = new AsyncLocalStorage<AuditRequest>();
/** Run `fn` as this request: every event written inside it carries its address, user agent and credential. */
export const auditRequest = <T>(r: AuditRequest, fn: () => T): T => requests.run(r, fn);

// ------------------------------------------------------------------ what may be written
/** Every secret value Core knows, for the second net (set by the module that can read them). */
let secretValues: () => string[] = () => [];
export const setAuditScrubber = (f: () => string[]) => void (secretValues = f);

const UA_MAX = 256;
const TEXT_MAX = 512;
const NAME_MAX = 200;
const LIST_MAX = 100;
const HIDDEN = '[hidden]';
const allowed = new Set<string>(AUDIT_DETAIL_FIELDS);

/**
 * A text at most `max` long, never ending in half a character: a cut through an emoji leaves half of one, which SQLite
 * keeps as U+FFFD, so what is read back is not what was hashed and the chain would no longer verify. A half that came
 * in by itself is made U+FFFD here, before anything is hashed.
 */
export const cutText = (s: string, max: number): string =>
  (s.length > max ? s.slice(0, max).replace(/[\ud800-\udbff]$/, '') : s).toWellFormed();

/** A string that holds a secret value Core knows is not written (values of six characters or more). */
function scrubber(): (s: string) => string {
  let values: string[] | null = null;
  return (s) => {
    if (!s) return s;
    if (!values) {
      try {
        values = secretValues().filter((v) => v.length >= 6);
      } catch {
        values = [];
      }
    }
    for (const v of values) if (s.includes(v)) return HIDDEN;
    return s;
  };
}

function cleanDetails(d: AuditDetails | undefined, scrub: (s: string) => string): AuditDetails {
  const out: Record<string, string | number | boolean | string[]> = {};
  for (const [k, v] of Object.entries(d ?? {})) {
    if (!allowed.has(k) || v === undefined || v === null) continue;
    if (typeof v === 'string') out[k] = scrub(cutText(v, TEXT_MAX));
    else if (typeof v === 'number') {
      if (Number.isFinite(v)) out[k] = v;
    } else if (typeof v === 'boolean') out[k] = v;
    else if (Array.isArray(v))
      out[k] = v
        .filter((x): x is string => typeof x === 'string')
        .slice(0, LIST_MAX)
        .map((x) => scrub(cutText(x, NAME_MAX)));
  }
  return out as AuditDetails;
}

/**
 * A name someone typed at the sign-in form, for an event: the name itself only when an account has it. Otherwise an
 * HMAC of it under the session key, so the same wrong name can be counted, and a password typed into the username
 * field is never stored.
 */
export function typedUsername(username: unknown, known: boolean): Pick<AuditDetails, 'username' | 'username_hash'> {
  if (typeof username !== 'string' || !username) return {};
  if (known) return { username: username.slice(0, 64) };
  return {
    username_hash: createHmac('sha256', core.jwt_secret).update(`audit-username:${username.toLowerCase()}`).digest('hex').slice(0, 32),
  };
}

// ------------------------------------------------------------------ the chain
interface EventRow extends Omit<AuditEvent, 'details'> {
  details: string;
}
const rowToEvent = (r: EventRow): AuditEvent => {
  let details: AuditDetails = {};
  try {
    details = JSON.parse(r.details) as AuditDetails;
  } catch {
    // details that no longer read are shown as none
  }
  return { ...r, details };
};
const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');
/** An event's hash: over the hash before it and its canonical form. */
export const auditHash = (e: Omit<AuditEvent, 'hash'>) => sha(e.prev_hash + auditCanonical(e));

/** The first event's `prev_hash`: this install's own (a random id made with the first event, kept in the database). */
export function auditGenesis(): string {
  let id = core.db.kvGet<string>('audit_genesis');
  if (!id) {
    id = newId() + newId();
    core.db.kvSet('audit_genesis', id);
  }
  return sha(`vigil-audit:${id}`);
}

/** Where the chain stands: its last event, or, when retention has taken every event, the last pruned anchor. */
function head(): { seq: number; hash: string } {
  const last = core.db.get<{ seq: number; hash: string }>('SELECT seq, hash FROM audit_events ORDER BY seq DESC LIMIT 1');
  if (last) return last;
  const pruned = core.db.get<{ seq: number; hash: string }>(
    "SELECT seq, hash FROM audit_anchors WHERE kind = 'pruned' ORDER BY seq DESC, id DESC LIMIT 1",
  );
  return pruned ?? { seq: 0, hash: auditGenesis() };
}

/** In a transaction of its own (taken for writing at once: another process may be appending), or inside the caller's. */
function inTx<T>(fn: () => T): T {
  if (core.db.sql.isTransaction) return fn();
  core.db.sql.exec('BEGIN IMMEDIATE');
  try {
    const r = fn();
    core.db.sql.exec('COMMIT');
    return r;
  } catch (e) {
    core.db.sql.exec('ROLLBACK');
    throw e;
  }
}

const appended: ((e: AuditEvent) => void)[] = [];
/** Called after each event is written (the forwarder wakes on it). */
export const onAuditAppend = (f: (e: AuditEvent) => void) => void appended.push(f);

export interface AuditInput {
  action: AuditAction;
  outcome?: AuditOutcome;
  /** who did it: a user (as the request made them), `null` for nobody signed in, or Core itself when left out */
  actor?: User | null | { type: AuditActorType; id?: string; name?: string };
  target?: { type: string; id?: string; name?: string };
  /** the refusal (its `err.*` code is kept), or a code */
  reason?: unknown;
  details?: AuditDetails;
  run_id?: string;
  /** set only where there is no request to read them from */
  ip?: string;
  user_agent?: string;
  via?: AuditVia;
  credential?: string;
}

function actorOf(a: AuditInput['actor']): { type: AuditActorType; id: string; name: string; credential?: string } {
  if (a === null) return { type: 'anonymous', id: '', name: '' };
  if (a === undefined) return { type: 'system', id: 'System', name: 'System' };
  if ('type' in a && !('username' in a)) return { type: a.type, id: a.id ?? '', name: a.name ?? '' };
  const u = a as User;
  if (u.id === 'System') return { type: 'system', id: 'System', name: 'System' };
  const type: AuditActorType = u.service_user ? 'service' : u.key_scope ? 'api_key' : 'user';
  return { type, id: u.id, name: u.username, credential: u.key_scope?.key };
}

const reasonCode = (r: unknown): string => {
  if (!r) return '';
  if (typeof r === 'string') return cutText(r, 120);
  const code = (r as { code?: unknown }).code;
  return typeof code === 'string' ? cutText(code, 120) : '';
};

/**
 * Write one event. Never throws into the caller (a sign-in does not fail because its record could not be written; the
 * failure is logged), except for a name that is not in the registry while tests run.
 */
export function audit(i: AuditInput): AuditEvent | undefined {
  if (!isAuditAction(i.action)) {
    const msg = `audit: ${String(i.action)} is not a registered action (packages/shared/src/audit.ts)`;
    if (process.env.NODE_TEST_CONTEXT) throw new Error(msg);
    log.error(msg);
    return undefined;
  }
  try {
    const req = requests.getStore();
    const actor = actorOf(i.actor);
    const scrub = scrubber();
    const via: AuditVia = i.via ?? (currentVia() === 'mcp' ? 'mcp' : (req?.via ?? ''));
    const e = inTx(() => {
      const h = head();
      const row: Omit<AuditEvent, 'hash'> = {
        seq: h.seq + 1,
        id: newId(),
        ts: Date.now(),
        action: i.action,
        outcome: i.outcome ?? 'success',
        actor_type: actor.type,
        actor_id: actor.id.toWellFormed(),
        actor_name: scrub(cutText(actor.name, NAME_MAX)),
        credential: cutText(i.credential ?? actor.credential ?? req?.credential ?? '', 64),
        ip: cutText(i.ip ?? req?.ip ?? '', 64),
        user_agent: cutText(i.user_agent ?? req?.user_agent ?? '', UA_MAX),
        via,
        target_type: cutText(i.target?.type ?? '', 64),
        target_id: cutText(i.target?.id ?? '', NAME_MAX),
        target_name: scrub(cutText(i.target?.name ?? '', NAME_MAX)),
        reason_code: reasonCode(i.reason),
        details: cleanDetails(i.details, scrub),
        run_id: i.run_id ?? null,
        prev_hash: h.hash,
      };
      const full: AuditEvent = { ...row, hash: auditHash(row) };
      core.db.run(
        `INSERT INTO audit_events (seq, id, ts, action, outcome, actor_type, actor_id, actor_name, credential, ip, user_agent, via, target_type, target_id, target_name, reason_code, details, run_id, prev_hash, hash)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        full.seq,
        full.id,
        full.ts,
        full.action,
        full.outcome,
        full.actor_type,
        full.actor_id,
        full.actor_name,
        full.credential,
        full.ip,
        full.user_agent,
        full.via,
        full.target_type,
        full.target_id,
        full.target_name,
        full.reason_code,
        JSON.stringify(full.details),
        full.run_id,
        full.prev_hash,
        full.hash,
      );
      return full;
    });
    for (const f of appended) {
      try {
        f(e);
      } catch (err) {
        log.error('audit listener failed', err);
      }
    }
    return e;
  } catch (err) {
    log.error(`The audit event ${i.action} was not written`, err);
    return undefined;
  }
}

// ------------------------------------------------------------------ what a write mirrors
export interface AuditHint {
  target?: { type: string; id?: string; name?: string };
  details?: AuditDetails;
  /** the action, where one operation means different things (a user enabled or disabled) */
  action?: AuditAction;
}
/**
 * A write's record, mirrored (updates.ts `recordWrite`): the action its operation maps to (audit-map.ts), the run
 * it belongs to, and what the run says of it in its own words (never a value: a run's summary names things).
 */
export function auditWrite(
  action: AuditAction,
  operation: string,
  target: ResourceTarget,
  target_name: string | undefined,
  operator: User,
  summary: string,
  run_id: string,
  hint?: AuditHint,
) {
  audit({
    action: hint?.action ?? action,
    actor: operator,
    target: hint?.target ?? (target.type === 'System' ? undefined : { type: target.type, id: target.id, name: target_name }),
    details: { operation, summary: cutText(summary, 300), ...hint?.details },
    run_id,
  });
}

// ------------------------------------------------------------------ anchors
interface AnchorRow {
  id: number;
  seq: number;
  ts: number;
  hash: string;
  kind: AuditAnchorKind;
  signature: string;
  pub: string;
}
const rowToAnchor = (r: AnchorRow): AuditAnchor => ({
  seq: r.seq,
  ts: r.ts,
  hash: r.hash,
  kind: r.kind,
  signature: r.signature,
  key: r.pub,
});

function writeAnchor(kind: AuditAnchorKind, at: { seq: number; hash: string }): AuditAnchor {
  const a = { kind, seq: at.seq, ts: Date.now(), hash: at.hash };
  const signature = edSign(null, Buffer.from(auditAnchorText(a)), core.identity.privateKey).toString('base64');
  core.db.run(
    'INSERT INTO audit_anchors (seq, ts, hash, kind, signature, pub) VALUES (?, ?, ?, ?, ?, ?)',
    a.seq,
    a.ts,
    a.hash,
    kind,
    signature,
    core.identity.pub,
  );
  return { ...a, signature, key: core.identity.pub };
}
/** Whether an anchor's signature is its key's over its own text. */
export function anchorSigned(a: AuditAnchor): boolean {
  try {
    return edVerify(null, Buffer.from(auditAnchorText(a)), importPub(a.key), Buffer.from(a.signature, 'base64'));
  } catch {
    return false;
  }
}

/**
 * Sign the chain's head now, unless nothing but anchors was written since the last one. `force` signs it anyway (a
 * Core key that just changed signs the head again, so the newest anchor is always by the current key).
 */
export function auditCheckpoint(force = false): AuditAnchor | undefined {
  try {
    const made = inTx(() => {
      const h = core.db.get<{ seq: number; hash: string }>('SELECT seq, hash FROM audit_events ORDER BY seq DESC LIMIT 1');
      if (!h) return undefined;
      const last = core.db.get<{ seq: number }>("SELECT seq FROM audit_anchors WHERE kind != 'pruned' ORDER BY id DESC LIMIT 1");
      if (
        !force &&
        last &&
        !core.db.get("SELECT 1 AS x FROM audit_events WHERE seq > ? AND action != 'audit.chain.anchored' LIMIT 1", last.seq)
      )
        return undefined;
      return writeAnchor('checkpoint', h);
    });
    if (made)
      audit({
        action: 'audit.chain.anchored',
        details: { kind: made.kind, seq: made.seq, hash: made.hash, signature: made.signature, key: made.key },
      });
    return made;
  } catch (e) {
    log.error('The audit checkpoint was not written', e);
    return undefined;
  }
}

/**
 * Core's key changed (RotateCoreKeys): the anchors verification leans on are signed again by the new one, as new rows
 * (the old ones stay): the pruned anchor the chain starts from, and the head.
 */
export function auditReanchor() {
  try {
    inTx(() => {
      const p = core.db.get<AnchorRow>("SELECT * FROM audit_anchors WHERE kind = 'pruned' ORDER BY seq DESC, id DESC LIMIT 1");
      if (p && p.pub !== core.identity.pub) writeAnchor('pruned', p);
    });
    auditCheckpoint(true);
  } catch (e) {
    log.error('The audit anchors were not signed again', e);
  }
}

/** A database restore was swapped in at this start: the chain says where it stood when it came back. */
export function auditNoteRestore() {
  const r = core.db.restored;
  if (!r) return;
  const at = inTx(() => {
    const h = head();
    // the restored chain's beginning is vouched for by the key Core has now (the copy may be from before a key change)
    const p = core.db.get<AnchorRow>("SELECT * FROM audit_anchors WHERE kind = 'pruned' ORDER BY seq DESC, id DESC LIMIT 1");
    if (p && p.pub !== core.identity.pub) writeAnchor('pruned', p);
    return writeAnchor('restored', h);
  });
  audit({
    action: 'audit.chain.restored',
    actor: r.staged_by_id ? { type: 'user', id: r.staged_by_id, name: r.staged_by } : undefined,
    details: {
      kind: 'restored',
      seq: at.seq,
      hash: at.hash,
      signature: at.signature,
      key: at.key,
      restored_file: r.file,
      // when the backup was made, so the event says how far back the database went
      ...(r.backup_ts ? { backup_made_at: new Date(r.backup_ts).toISOString() } : {}),
    },
  });
}

// ------------------------------------------------------------------ retention
interface AuditSettings {
  keep_days: number;
}
export const auditKeepDays = (): number => {
  const s = core.db.kvGet<Partial<AuditSettings>>('audit_settings');
  return typeof s?.keep_days === 'number' && s.keep_days >= 0 ? s.keep_days : core.config.keep_audit_for_days;
};

/**
 * Delete events older than the retention, oldest first and never past one a sink has not taken yet. The `pruned`
 * anchor (the last deleted event's seq and hash, signed) is written first, in the same transaction: the trigger lets
 * a delete through only under it, and verification starts from it.
 */
export function pruneAudit(now = Date.now()): number {
  const days = auditKeepDays();
  if (!(days > 0)) return 0;
  const cutoff = now - days * 86_400_000;
  let made: AuditAnchor | undefined;
  let count = 0;
  inTx(() => {
    const firstKept = core.db.get<{ seq: number }>('SELECT seq FROM audit_events WHERE ts >= ? ORDER BY seq LIMIT 1', cutoff);
    const top = core.db.get<{ seq: number }>('SELECT seq FROM audit_events ORDER BY seq DESC LIMIT 1');
    if (!top) return;
    let through = firstKept ? firstKept.seq - 1 : top.seq;
    const waiting = core.db.get<{ c: number | null }>('SELECT MIN(cursor) AS c FROM audit_sinks WHERE enabled = 1');
    if (waiting && waiting.c !== null) through = Math.min(through, waiting.c);
    const last = core.db.get<{ seq: number; hash: string }>(
      'SELECT seq, hash FROM audit_events WHERE seq <= ? ORDER BY seq DESC LIMIT 1',
      through,
    );
    if (!last) return;
    made = writeAnchor('pruned', last);
    count = Number(core.db.run('DELETE FROM audit_events WHERE seq <= ?', last.seq).changes);
  });
  const a = made as AuditAnchor | undefined;
  if (a)
    audit({
      action: 'audit.retention.pruned',
      details: { kind: 'pruned', through_seq: a.seq, count, hash: a.hash, signature: a.signature, key: a.key, keep_days: days },
    });
  return count;
}

// ------------------------------------------------------------------ reading
export interface AuditQuery {
  from?: number;
  to?: number;
  actions?: string[];
  groups?: string[];
  actor?: string;
  target?: string;
  outcome?: string;
  ip?: string;
  q?: string;
  /** Also match these actions, whose words in the reader's language contain `q`. */
  q_actions?: string[];
  /** Read the next matching events after this sequence, newest first within each page. */
  after_seq?: number;
  before_seq?: number;
  limit?: number;
}
const like = (s: string) => `%${s.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
const words = (x: unknown, max = 64): string[] =>
  Array.isArray(x) ? x.filter((w): w is string => typeof w === 'string' && w.length > 0 && w.length <= 80).slice(0, max) : [];

function whereOf(o: AuditQuery): { sql: string; args: unknown[] } {
  const where: string[] = [];
  const args: unknown[] = [];
  if (typeof o.from === 'number') (where.push('ts >= ?'), args.push(o.from));
  if (typeof o.to === 'number') (where.push('ts <= ?'), args.push(o.to));
  const names = new Set(words(o.actions, 200).filter(isAuditAction) as string[]);
  const groups = new Set(words(o.groups));
  if (groups.size) for (const [name, meta] of Object.entries(AUDIT_ACTIONS)) if (groups.has(meta.group)) names.add(name);
  if (names.size) (where.push(`action IN (${[...names].map(() => '?').join(',')})`), args.push(...names));
  else if ((Array.isArray(o.actions) && o.actions.length) || groups.size) where.push('0');
  if (typeof o.actor === 'string' && o.actor)
    (where.push("(actor_id = ? OR actor_name LIKE ? ESCAPE '\\')"), args.push(o.actor, like(o.actor)));
  if (typeof o.target === 'string' && o.target)
    (where.push("(target_id = ? OR target_name LIKE ? ESCAPE '\\' OR target_type = ?)"), args.push(o.target, like(o.target), o.target));
  if (typeof o.outcome === 'string' && o.outcome) (where.push('outcome = ?'), args.push(o.outcome));
  if (typeof o.ip === 'string' && o.ip) (where.push('ip = ?'), args.push(o.ip));
  if (typeof o.q === 'string' && o.q.trim()) {
    const q = like(o.q.trim().slice(0, 120));
    where.push(
      "(action LIKE ? ESCAPE '\\' OR action IN (SELECT value FROM json_each(?)) OR actor_name LIKE ? ESCAPE '\\' OR target_name LIKE ? ESCAPE '\\' OR ip LIKE ? ESCAPE '\\' OR details LIKE ? ESCAPE '\\' OR reason_code LIKE ? ESCAPE '\\')",
    );
    args.push(q, JSON.stringify(words(o.q_actions, 200).filter(isAuditAction)), q, q, q, q, q);
  }
  if (typeof o.before_seq === 'number') (where.push('seq < ?'), args.push(o.before_seq));
  if (typeof o.after_seq === 'number') (where.push('seq > ?'), args.push(o.after_seq));
  return { sql: where.length ? `WHERE ${where.join(' AND ')}` : '', args };
}

/** Select the page nearest the cursor in the direction of travel. Display each page newest first. */
export function listAuditEvents(o: AuditQuery = {}) {
  const w = whereOf(o);
  const limit = Math.min(Math.max(Math.floor(Number(o.limit) || 100), 1), 500);
  const forward = typeof o.after_seq === 'number';
  const rows = core.db.all<EventRow>(
    `SELECT * FROM audit_events ${w.sql} ORDER BY seq ${forward ? 'ASC' : 'DESC'} LIMIT ?`,
    ...w.args,
    limit + 1,
  );
  const has_more = rows.length > limit;
  if (has_more) rows.pop();
  if (forward) rows.reverse();
  return { events: rows.map(rowToEvent), has_more, head_seq: auditHead().seq };
}
const ACCESS_GROUPS: AuditGroup[] = ['user', 'group', 'permission', 'role', 'policy', 'api_key', 'scim', 'ci', 'vault'];

/** Counts cover the full day even when a burst has pushed a matching event off the first page. */
export function auditSummary() {
  const to = Date.now();
  const from = to - 86_400_000;
  // Seek each count by action or by the partial index for refusals, leaving unrelated events unread.
  const totals = core.db.get<{ sign_ins: number; people: number; failed: number; locked: number; refused: number }>(
    `SELECT count(*) AS sign_ins, count(DISTINCT actor_id) AS people,
            (SELECT count(*) FROM audit_events WHERE action IN ('auth.sign_in.failed', 'auth.second_factor.failed') AND ts BETWEEN :from AND :to) AS failed,
            (SELECT count(*) FROM audit_events WHERE action = 'auth.locked' AND ts BETWEEN :from AND :to) AS locked,
            (SELECT count(*) FROM audit_events WHERE outcome = 'denied' AND ts BETWEEN :from AND :to) AS refused
       FROM audit_events WHERE action = 'auth.sign_in.succeeded' AND ts BETWEEN :from AND :to`,
    { from, to },
  )!;
  const w = whereOf({ from, to, groups: ACCESS_GROUPS, outcome: 'success' });
  type Change = Pick<AuditEvent, 'id' | 'ts' | 'actor_id' | 'actor_name' | 'action'>;
  const changes: (Change & { group: AuditGroup })[] = core.db
    .all<Change & { action: AuditAction }>(
      `SELECT id, ts, actor_id, actor_name, action FROM audit_events ${w.sql} ORDER BY seq DESC LIMIT 3`,
      ...w.args,
    )
    .map((event) => ({ ...event, group: AUDIT_ACTIONS[event.action].group }));
  return { from, to, ...totals, changes };
}

export const getAuditEvent = (id: string): AuditEvent | undefined => {
  const r = core.db.get<EventRow>('SELECT * FROM audit_events WHERE id = ?', id);
  return r ? rowToEvent(r) : undefined;
};
/** Events in order after a seq (what a sink reads). */
export const auditEventsAfter = (seq: number, limit: number): AuditEvent[] =>
  core.db.all<EventRow>('SELECT * FROM audit_events WHERE seq > ? ORDER BY seq LIMIT ?', seq, limit).map(rowToEvent);
export const auditHead = () =>
  core.db.get<{ seq: number; ts: number }>('SELECT seq, ts FROM audit_events ORDER BY seq DESC LIMIT 1') ?? { seq: 0, ts: 0 };
export const listAuditAnchors = (from_seq = 0, to_seq = Number.MAX_SAFE_INTEGER): AuditAnchor[] =>
  core.db.all<AnchorRow>('SELECT * FROM audit_anchors WHERE seq >= ? AND seq <= ? ORDER BY id', from_seq, to_seq).map(rowToAnchor);

// ------------------------------------------------------------------ verifying
export interface ChainVerdict {
  ok: boolean;
  /** events checked */
  checked: number;
  first_seq: number;
  head_seq: number;
  /** the first event (or anchor's seq) where the chain does not hold */
  broken_at?: number;
  /**
   * why: `hash` (an event was changed), `link` (it does not follow the one before), `gap` (events are missing),
   * `start` (the chain's beginning was removed without retention's anchor), `anchor` (a signed anchor names another
   * hash), `truncated` (a signed anchor names an event past the end), `signature` (an anchor's signature is not its key's)
   */
  reason?: 'hash' | 'link' | 'gap' | 'start' | 'anchor' | 'truncated' | 'signature';
  /** anchors checked against the chain, and how many of them an earlier Core key signed (they prove less) */
  anchors: number;
  anchors_other_key: number;
  /**
   * events Vigil 1.1.3 or older stored with half a character where a name was cut (`cutOnly`), and the first of them.
   * Their hash proves nothing else in them changed, so they do not break the chain
   */
  cut?: number;
  cut_at?: number[];
}

/** The columns a name, an id or a request's facts are kept in as plain text (the details are JSON, which keeps a half). */
const TEXT_COLUMNS = ['actor_id', 'actor_name', 'credential', 'user_agent', 'target_id', 'target_name', 'reason_code'] as const;
/** The halves an emoji's cut leaves most often first, then every other. */
const HALVES = (() => {
  const all = Array.from({ length: 0x800 }, (_, i) => 0xd800 + i);
  const likely = [0xd83c, 0xd83d, 0xd83e];
  return [...likely, ...all.filter((c) => !likely.includes(c))].map((c) => String.fromCharCode(c));
})();
/**
 * Whether an event whose hash does not fit was stored by a Vigil that cut a name through a character (1.1.3 and older):
 * the half was hashed, and SQLite kept U+FFFD in its place. There are 2048 halves: when the event with one of them put
 * back has exactly the stored hash, that half is the only thing that differs from what was hashed. Anything else
 * changed in the row fits no half, so this never passes a changed event.
 */
function cutOnly(e: Omit<AuditEvent, 'hash'>, hash: string): boolean {
  const columns = TEXT_COLUMNS.filter((k) => e[k].includes('\ufffd'));
  if (!columns.length) return false;
  return HALVES.some((half) => {
    const was = { ...e };
    for (const k of columns) was[k] = e[k].replaceAll('\ufffd', half);
    if (auditHash(was) === hash) return true;
    // a name that held a U+FFFD of its own as well: only its end was cut
    for (const k of columns) was[k] = e[k].replace(/\ufffd$/, half);
    return auditHash(was) === hash;
  });
}

/**
 * Check the chain: every event's hash, every link, the beginning (the genesis, or the pruned anchor retention left),
 * and every signed anchor against the event it names. `anchors` are anchors kept outside the database (an export, a
 * sink): signed by Core's key, they catch a chain rewritten whole, which the database alone cannot.
 */
export function verifyAuditChain(o: { from_seq?: number; anchors?: unknown } = {}): ChainVerdict {
  const v: ChainVerdict = { ok: true, checked: 0, first_seq: 0, head_seq: 0, anchors: 0, anchors_other_key: 0 };
  const broken = (at: number, reason: NonNullable<ChainVerdict['reason']>): ChainVerdict => ({ ...v, ok: false, broken_at: at, reason });
  const from = Math.max(1, Math.floor(Number(o.from_seq) || 1));
  const stored = core.db.all<AnchorRow>('SELECT * FROM audit_anchors ORDER BY id').map(rowToAnchor);
  const given: AuditAnchor[] = (Array.isArray(o.anchors) ? o.anchors : [])
    .slice(0, 5000)
    .filter(
      (a): a is AuditAnchor =>
        !!a &&
        typeof a === 'object' &&
        typeof (a as AuditAnchor).seq === 'number' &&
        typeof (a as AuditAnchor).hash === 'string' &&
        typeof (a as AuditAnchor).signature === 'string',
    )
    // an anchor from outside counts only as Core's own: its key is not taken from it
    .map((a) => ({ seq: a.seq, ts: Number(a.ts) || 0, hash: a.hash, kind: a.kind, signature: a.signature, key: core.identity.pub }));
  const trusted = (a: AuditAnchor) => a.key === core.identity.pub;

  const rows = core.db.sql.prepare('SELECT * FROM audit_events WHERE seq >= ? ORDER BY seq').iterate(from) as IterableIterator<EventRow>;
  let prev: { seq: number; hash: string } | null = null;
  const hashes = new Map<number, string>();
  const wanted = new Set([...stored, ...given].map((a) => a.seq));
  for (const r of rows) {
    const e = rowToEvent(r);
    if (!prev) {
      v.first_seq = e.seq;
      if (e.seq === 1) {
        if (e.prev_hash !== auditGenesis()) return broken(1, 'start');
      } else {
        const before = core.db.get<{ hash: string }>('SELECT hash FROM audit_events WHERE seq = ?', e.seq - 1);
        if (before) {
          if (before.hash !== e.prev_hash) return broken(e.seq, 'link');
        } else {
          // nothing before it: retention's signed anchor must say so, for exactly this place
          // signed by Core's key as it is now (a key change and a restore sign the newest one again):
          // an anchor carries its own key, so one signed by any other key is one anybody could have written
          const p = stored.filter(
            (a) => a.kind === 'pruned' && a.seq === e.seq - 1 && a.hash === e.prev_hash && trusted(a) && anchorSigned(a),
          );
          if (!p.length) return broken(e.seq, 'start');
        }
      }
    } else {
      if (e.seq !== prev.seq + 1) return broken(prev.seq + 1, 'gap');
      if (e.prev_hash !== prev.hash) return broken(e.seq, 'link');
    }
    const { hash, ...rest } = e;
    if (auditHash(rest) !== hash) {
      if (!cutOnly(rest, hash)) return broken(e.seq, 'hash');
      v.cut = (v.cut ?? 0) + 1;
      if (v.cut <= 20) v.cut_at = [...(v.cut_at ?? []), e.seq];
    }
    if (wanted.has(e.seq)) hashes.set(e.seq, hash);
    prev = { seq: e.seq, hash };
    v.checked++;
  }
  v.head_seq = prev?.seq ?? head().seq;
  if (!v.first_seq) v.first_seq = v.head_seq;

  for (const a of [...stored, ...given]) {
    if (!anchorSigned(a)) return broken(a.seq, 'signature');
    if (!trusted(a)) v.anchors_other_key++;
    if (a.kind === 'pruned') {
      // an event at or before a pruned mark was put back
      if (v.checked && a.seq >= v.first_seq) return broken(a.seq, 'anchor');
      v.anchors++;
      continue;
    }
    if (a.seq < v.first_seq || a.seq < from) continue;
    if (a.seq > v.head_seq) return broken(a.seq, 'truncated');
    if (hashes.get(a.seq) !== a.hash) return broken(a.seq, 'anchor');
    v.anchors++;
  }
  return v;
}

// ------------------------------------------------------------------ exporting
const CSV_COLUMNS = [
  'record',
  'seq',
  'ts',
  'time',
  'action',
  'outcome',
  'actor_type',
  'actor_id',
  'actor_name',
  'credential',
  'ip',
  'user_agent',
  'via',
  'target_type',
  'target_id',
  'target_name',
  'reason_code',
  'details',
  'run_id',
  'prev_hash',
  'hash',
  'signature',
  'key',
] as const;
/** One CSV cell: quoted, and never read as a formula by a spreadsheet (a leading = + - @ is held by an apostrophe). */
const cell = (v: unknown) => {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
};

/**
 * The events of a time range with the anchors that cover them, as text. JSONL: a header line, one event a line, then
 * one anchor a line (`{"anchor": …}`). CSV: one row an event, then one an anchor (`record` says which).
 */
export function exportAuditText(o: { from: number; to: number; format: 'jsonl' | 'csv' }): {
  text: string;
  events: number;
  anchors: number;
} {
  const events = core.db.all<EventRow>('SELECT * FROM audit_events WHERE ts >= ? AND ts <= ? ORDER BY seq', o.from, o.to).map(rowToEvent);
  const first = events[0]?.seq ?? 0;
  const anchors = events.length ? listAuditAnchors(first - 1, events[events.length - 1].seq) : [];
  const lines: string[] = [];
  if (o.format === 'jsonl') {
    lines.push(
      JSON.stringify({
        vigil_audit_export: 1,
        exported_at: Date.now(),
        from: o.from,
        to: o.to,
        events: events.length,
        anchors: anchors.length,
        core_public_key: core.identity.pub,
        genesis: auditGenesis(),
      }),
    );
    for (const e of events) lines.push(JSON.stringify(e));
    for (const a of anchors) lines.push(JSON.stringify({ anchor: a }));
  } else {
    lines.push(CSV_COLUMNS.join(','));
    for (const e of events)
      lines.push(
        CSV_COLUMNS.map((c) =>
          cell(
            c === 'record'
              ? 'event'
              : c === 'time'
                ? new Date(e.ts).toISOString()
                : c === 'details'
                  ? JSON.stringify(e.details)
                  : c === 'signature' || c === 'key'
                    ? ''
                    : (e as unknown as Record<string, unknown>)[c],
          ),
        ).join(','),
      );
    for (const a of anchors)
      lines.push(
        CSV_COLUMNS.map((c) =>
          cell(
            c === 'record'
              ? 'anchor'
              : c === 'time'
                ? new Date(a.ts).toISOString()
                : c === 'action'
                  ? a.kind
                  : c === 'seq' || c === 'ts' || c === 'hash' || c === 'signature' || c === 'key'
                    ? (a as unknown as Record<string, unknown>)[c]
                    : '',
          ),
        ).join(','),
      );
  }
  return { text: `${lines.join('\n')}\n`, events: events.length, anchors: anchors.length };
}
