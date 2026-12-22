/**
 * Activity: the activity log. Every execution and every write makes one; a running one streams its logs to
 * every viewer as they happen (bus 'update_log'), and is written to the store as it changes (throttled).
 */
import type { Log, ResourceTarget, StreamEvent, Run, User, Version } from '@vigil/shared';
import { addLogText, ciNoteOf, EXECUTIONS, printed, ResourceTargetSchema, UNSEEN_CAP } from '@vigil/shared';
import { coreText } from '@vigil/shared/i18n/core';
import { bus } from './bus.ts';
import { core } from './core.ts';
import { json, newId } from './db.ts';
import { log } from './log.ts';
import { can } from './permissions.ts';
import { currentVia } from './call-origin.ts';
import { saidOf } from './said.ts';
import { auditWrite, type AuditHint } from './audit.ts';
import { AUDIT_MIRROR } from './audit-map.ts';

/** updates still running, by id: what `getUpdate` answers before they are complete */
const live = new Map<string, Run>();

interface UpdateRow {
  id: string;
  operation: string;
  start_ts: number;
  end_ts: number | null;
  success: number;
  status: string;
  operator: string;
  target_type: ResourceTarget['type'];
  target_id: string;
  data: string;
}

function rowToUpdate(r: UpdateRow): Run {
  const d = json<Partial<Run>>(r.data, {});
  return {
    ...d,
    id: r.id,
    operation: r.operation,
    start_ts: r.start_ts,
    end_ts: r.end_ts ?? undefined,
    success: !!r.success,
    status: r.status as Run['status'],
    operator: r.operator,
    target: { type: r.target_type, id: r.target_id },
    logs: d.logs ?? [],
  };
}

function save(u: Run) {
  const { id, operation, start_ts, end_ts, success, status, operator, target, ...rest } = u;
  core.db.run(
    `INSERT INTO runs (id, operation, start_ts, end_ts, success, status, operator, target_type, target_id, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET end_ts = excluded.end_ts, success = excluded.success, status = excluded.status, data = excluded.data`,
    id,
    operation,
    start_ts,
    end_ts ?? null,
    success ? 1 : 0,
    status,
    operator,
    target.type,
    target.id,
    JSON.stringify(rest),
  );
}

function targetName(t: ResourceTarget): string | undefined {
  if (t.type === 'System') return 'System';
  const live = core.db.get<{ name: string }>('SELECT name FROM resources WHERE id = ?', t.id)?.name;
  if (live) return live;
  // a resource already deleted (its Delete is recorded after it is gone): the name its last update knew it by
  return (
    core.db.get<{ name: string | null }>(
      "SELECT json_extract(data, '$.target_name') AS name FROM runs WHERE target_type = ? AND target_id = ? AND json_extract(data, '$.target_name') IS NOT NULL ORDER BY start_ts DESC LIMIT 1",
      t.type,
      t.id,
    )?.name ?? undefined
  );
}

/**
 * Rewrites every log line before it is kept or sent (the GitHub App's installation tokens, wherever they show up).
 * The agent already hides the secrets it was given; this is Core's own second net.
 */
const scrubbers: ((s: string) => string)[] = [];
export const addLogScrubber = (f: (s: string) => string) => void scrubbers.push(f);
/** a text with what every log scrubber takes out (tokens) taken out: for what is kept or shown outside a run's log too */
export const scrub = (s: string | undefined) => (s && scrubbers.length ? scrubbers.reduce((t, f) => f(t), s) : (s ?? ''));
const scrubLog = (l: Log): Log =>
  scrubbers.length ? { ...l, command: scrub(l.command), stdout: scrub(l.stdout), stderr: scrub(l.stderr) } : l;

/** an unfinished streamed line is held at most this long before it goes out as it is */
const HOLD_MAX = 8192;

export class UpdateLog {
  readonly update: Run;
  private dirty = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** the log currently being streamed into */
  private current: Log | null = null;
  /**
   * Each stream's unfinished line, held until it ends (or its stage does, or the update), so the
   * scrubbers see a token whole: a chunk boundary that cuts one in two would otherwise let its halves through.
   */
  private held = { out: '', err: '' };

  private append(log: Log, stream: 'out' | 'err', text: string) {
    if (!text) return;
    const offset = printed(log, stream);
    addLogText(log, stream, text);
    bus.emit({
      type: 'update_log',
      id: this.id,
      target: this.update.target,
      stage: log.stage,
      log_index: this.update.logs.length - 1,
      stream,
      offset,
      text,
    });
  }

  /**
   * Sends what a finished log holds beyond what was streamed of it (`was`): a `run` event carries no output, so whoever
   * follows the run has it from here. One that differs from what was streamed is read again instead (GetRun).
   */
  private tell(index: number, was: Log | undefined) {
    const log = this.update.logs[index]!;
    const at = { type: 'update_log' as const, id: this.id, target: this.update.target, stage: log.stage, log_index: index };
    if (!was) bus.emit({ ...at, stream: 'stage', command: log.command });
    for (const stream of ['out', 'err'] as const) {
      const field = stream === 'out' ? 'stdout' : 'stderr';
      const had = was?.[field] ?? '';
      if (log[field].length > had.length && log[field].startsWith(had))
        bus.emit({ ...at, stream, offset: (log.cut?.[stream] ?? 0) + had.length, text: log[field].slice(had.length) });
    }
    if (!was) bus.emit({ ...at, stream: 'end', success: log.success });
  }

  /** What is held goes into the current log, scrubbed whole. */
  private release() {
    const c = this.current;
    for (const k of ['out', 'err'] as const) {
      const rest = this.held[k];
      if (!rest) continue;
      this.held[k] = '';
      if (!c) continue;
      this.append(c, k, scrub(rest));
    }
  }

  constructor(operation: string, target: ResourceTarget, operator: User, extra: Partial<Run> = {}, existing?: Run) {
    // a run a Core before this one began (an upgrade of Core, finished by the Core it started): carried on
    if (existing) {
      this.update = existing;
      live.set(existing.id, existing);
      bus.emit({ type: 'run', run: existing });
      return;
    }
    this.update = {
      id: newId(),
      operation,
      start_ts: Date.now(),
      success: false,
      status: 'InProgress',
      operator: operator.id,
      operator_name: operator.username,
      target,
      target_name: targetName(target),
      logs: [],
      // made while an MCP tool ran (call-origin.ts): it says so beside its operator
      ...(currentVia() ? { via: currentVia() } : {}),
      // made with an API key: which one, by name
      ...(operator.key_scope ? { key_name: operator.key_scope.name } : {}),
      // asked for by a CI job with its own identity: the repository, the workflow and the run (never its token)
      ...(operator.key_scope?.ci ? { ci: ciNoteOf(operator.key_scope.ci) } : {}),
      ...extra,
    };
    save(this.update);
    live.set(this.update.id, this.update);
    bus.emit({ type: 'run', run: this.update });
  }

  get id() {
    return this.update.id;
  }

  /** Carry on a run still in progress in the store (a run a Core before this one began). */
  static reopen(id: string): UpdateLog | undefined {
    const row = core.db.get<UpdateRow>('SELECT * FROM runs WHERE id = ?', id);
    if (!row) return undefined;
    const u = rowToUpdate(row);
    if (u.status === 'Complete') return undefined;
    return new UpdateLog(u.operation, u.target, { id: u.operator, username: u.operator_name } as User, {}, u);
  }

  /** Write what it holds now to the store (before Core stops on purpose). */
  flush() {
    this.release();
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.dirty = false;
    save(this.update);
  }

  private touch() {
    this.dirty = true;
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.dirty) this.store();
    }, 750);
  }

  /** Writes it to the store. A write that fails (a full disk) is tried again, and never ends Core: it carries the run on. */
  private store() {
    try {
      save(this.update);
      this.dirty = false;
      if (this.update.status === 'Complete') live.delete(this.update.id);
    } catch (e) {
      log.error(`The run ${this.update.operation} (${this.update.id}) could not be saved; trying again`, e);
      this.dirty = true;
      this.timer ??= setTimeout(() => {
        this.timer = null;
        this.store();
      }, 5000);
    }
  }

  /** What it holds beside its logs changed (a workflow's steps): said, and written with the next save. */
  changed() {
    bus.emit({ type: 'run', run: this.update });
    this.touch();
  }

  /** A finished log (a step that did not stream, or one the agent returned whole). */
  push(log: Log) {
    log = scrubLog(log);
    // the agent already streamed this stage: replace the streamed copy with the authoritative one
    const i = this.update.logs.findIndex((l) => l === this.current && l.stage === log.stage);
    // what is held belongs to the streamed copy: dropped with it when it is replaced, kept when it is not
    if (i >= 0) this.held = { out: '', err: '' };
    else this.release();
    const was = this.update.logs[i];
    const index = i >= 0 ? i : this.update.logs.length;
    this.update.logs[index] = log;
    this.current = null;
    this.tell(index, was);
    bus.emit({ type: 'run', run: this.update });
    this.touch();
  }

  pushAll(logs: Log[]) {
    for (const l of logs) this.push(l);
  }

  /** Where the logs stand now: pass to settle() after a streamed call. */
  mark(): number {
    return this.update.logs.length;
  }

  /**
   * A streamed call returned its logs: they replace what was streamed since the mark (same steps, now
   * complete and in the agent's order).
   */
  settle(mark: number, logs: Log[]) {
    // the streamed copy (and what it still held) gives way to the agent's complete logs
    this.held = { out: '', err: '' };
    this.current = null;
    const streamed = this.update.logs.splice(mark, this.update.logs.length - mark, ...logs.map(scrubLog));
    for (const i of logs.keys()) if (!streamed[i] || streamed[i].stage === logs[i]!.stage) this.tell(mark + i, streamed[i]);
    bus.emit({ type: 'run', run: this.update });
    this.touch();
  }

  /** Begin a log Core writes itself, line by line. */
  stage(stage: string, command = '') {
    this.onStream({ kind: 'stage', stage, command });
  }
  out(text: string) {
    this.onStream({ kind: 'out', text: text.endsWith('\n') ? text : text + '\n' });
  }
  err(text: string) {
    this.onStream({ kind: 'err', text: text.endsWith('\n') ? text : text + '\n' });
  }
  end(success: boolean) {
    this.onStream({ kind: 'end', success });
  }

  /** The agent's live events for this update (pass as onEvent). */
  readonly onStream = (e: StreamEvent) => {
    if (e.kind === 'stage') {
      this.release();
      this.current = {
        stage: e.stage ?? 'Step',
        command: scrub(e.command),
        stdout: '',
        stderr: '',
        success: true,
        start_ts: Date.now(),
        end_ts: 0,
      };
      this.update.logs.push(this.current);
      bus.emit({
        type: 'update_log',
        id: this.id,
        target: this.update.target,
        stage: this.current.stage,
        log_index: this.update.logs.length - 1,
        stream: 'stage',
        command: this.current.command,
      });
    } else if (e.kind === 'out' || e.kind === 'err') {
      if (!this.current) this.onStream({ kind: 'stage', stage: 'Output' });
      const c = this.current!;
      // whole lines only (a long one without an end goes out after HOLD_MAX)
      const raw = this.held[e.kind] + (e.text ?? '');
      let cut = Math.max(raw.lastIndexOf('\n'), raw.lastIndexOf('\r')) + 1;
      if (raw.length - cut > HOLD_MAX) cut = raw.length;
      this.held[e.kind] = raw.slice(cut);
      this.append(c, e.kind, scrub(raw.slice(0, cut)));
    } else if (e.kind === 'end' && this.current) {
      this.release();
      this.current.success = e.success ?? true;
      this.current.end_ts = Date.now();
      bus.emit({
        type: 'update_log',
        id: this.id,
        target: this.update.target,
        stage: this.current.stage,
        log_index: this.update.logs.length - 1,
        stream: 'end',
        success: this.current.success,
      });
    }
    this.touch();
  };

  /** Close the update; success defaults to "every log succeeded". */
  finish(success?: boolean, extra: Partial<Run> = {}) {
    this.release();
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    Object.assign(this.update, extra);
    this.update.success = success ?? (this.update.logs.length > 0 && this.update.logs.every((l) => l.success));
    this.update.status = 'Complete';
    this.update.end_ts = Date.now();
    this.store();
    bus.emit({ type: 'run', run: this.update });
    return this.update;
  }

  /** stopped because someone asked: its own end, never a failure (no failure alert follows) */
  cancel() {
    this.push({
      stage: 'Cancelled',
      command: '',
      stdout: 'Cancelled before it finished.',
      stderr: '',
      success: true,
      start_ts: Date.now(),
      end_ts: Date.now(),
    });
    return this.finish(false, { cancelled: true });
  }

  fail(err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    // a refusal in Core's own words keeps its code, so the UI says it in the reader's language
    const said = saidOf(err, 'x').x_said;
    this.push({
      stage: 'Error',
      command: '',
      stdout: '',
      stderr: msg,
      success: false,
      start_ts: Date.now(),
      end_ts: Date.now(),
      ...(said ? { code: said.code, ...(said.params ? { params: said.params } : {}) } : {}),
    });
    return this.finish(false);
  }

  setVersion(v: Version) {
    this.update.version = v;
  }
}

/**
 * A write's record: one log saying what changed, already complete. A write that is a security event (audit-map.ts
 * `AUDIT_MIRROR`) is also written to the audit log, with `hint` saying whom or what it was about.
 */
export function recordWrite(
  operation: string,
  target: ResourceTarget,
  operator: User,
  summary: string,
  extra: Partial<Run> = {},
  hint?: AuditHint,
): Run {
  const u = new UpdateLog(operation, target, operator, extra);
  u.push({ stage: operation, command: '', stdout: summary, stderr: '', success: true, start_ts: Date.now(), end_ts: Date.now() });
  const done = u.finish(true);
  const action = AUDIT_MIRROR[operation];
  if (action) auditWrite(action, operation, target, done.target_name, operator, summary, done.id, hint);
  return done;
}

export function getUpdate(id: string): Run | undefined {
  // a running update as it stands now (the stored copy is saved at most every 750 ms, and an agent call's
  // streamed stages would otherwise be missing to someone who starts following midway)
  const running = live.get(id);
  if (running) return structuredClone(running);
  const r = core.db.get<UpdateRow>('SELECT * FROM runs WHERE id = ?', id);
  return r ? rowToUpdate(r) : undefined;
}

type ActivityIndexRow = Pick<UpdateRow, 'target_type' | 'target_id'> & { rowid: number; start_ts: number };

/** A stack view asks for a small slice of each history. Seek by target before combining the slices.
 * If a filter also needs the full log, apply its per-target limit only after the text has matched. */
function activityRows(where: string[], args: unknown[], targets: ResourceTarget[] | undefined, per: number) {
  const select = 'SELECT rowid, start_ts, target_type, target_id FROM runs';
  const order = 'ORDER BY start_ts DESC, rowid DESC';
  if (targets?.length && per && targets.length * per <= 500) {
    const terms = [...where, 'target_type = ?', 'target_id = ?'];
    const query = `${select} WHERE ${terms.join(' AND ')} ${order} LIMIT ?`;
    const recent = targets.flatMap(({ type, id }) => core.db.all<ActivityIndexRow>(query, ...args, type, id, per));
    return recent.sort((a, b) => b.start_ts - a.start_ts || b.rowid - a.rowid);
  }
  if (targets) {
    where.push(`(target_type, target_id) IN (
      SELECT json_extract(value, '$.type'), json_extract(value, '$.id') FROM json_each(?)
    )`);
    args.push(JSON.stringify(targets));
  }
  return core.db.iterate<ActivityIndexRow>(`${select} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ${order}`, ...args);
}

type Visible = (target: ResourceTarget) => boolean;

/** Most readers see most recent rows. When a busy target hides the rest, switch to its reader's
 * visible histories, resuming after the last row even if several runs have the same timestamp. */
function* visibleRows(where: string[], args: unknown[], per: number, allowed?: Visible): Iterable<ActivityIndexRow> {
  let skipped = 0;
  for (const row of activityRows(where, args, undefined, per)) {
    if (!allowed || allowed({ type: row.target_type, id: row.target_id })) yield row;
    else if (++skipped === 128) {
      const targets = core.db.all<ResourceTarget>('SELECT DISTINCT target_type AS type, target_id AS id FROM runs').filter(allowed);
      if (targets.length) yield* activityRows([...where, '(start_ts, rowid) < (?, ?)'], [...args, row.start_ts, row.rowid], targets, per);
      return;
    }
  }
}

export function listUpdates(o: {
  target?: ResourceTarget;
  targets?: ResourceTarget[];
  per_target?: number;
  types?: string[];
  operation?: string;
  operations?: string[];
  operations_containing?: string[];
  q?: string;
  q_operations?: string[];
  complete?: boolean;
  operator?: string;
  before?: number;
  before_id?: string;
  limit?: number;
  outcome?: 'failed' | 'running';
  mentions?: string;
  allowed?: Visible;
}) {
  const where: string[] = [];
  const args: unknown[] = [];
  // only what failed (finished, not a success) or what still runs: the Activity page's Failed and Running filters
  // a cancelled run is not a failure: it counts under neither
  if (o.outcome === 'failed') where.push("status = 'Complete' AND success = 0 AND IFNULL(json_extract(data, '$.cancelled'), 0) = 0");
  else if (o.outcome === 'running') where.push("status != 'Complete'");
  if (o.target) {
    if (o.allowed && !o.allowed(o.target)) return [];
    where.push('target_type = ? AND target_id = ?');
    args.push(o.target.type, o.target.id);
  }
  let targets: ResourceTarget[] | undefined;
  if (o.targets != null) {
    const asked = ResourceTargetSchema.array().safeParse(o.targets);
    if (!asked.success) return [];
    targets = [...new Map(asked.data.map((t) => [`${t.type}:${t.id}`, t])).values()].filter((t) => !o.allowed || o.allowed(t));
    if (!targets.length) return [];
  }
  if (o.types?.length) {
    where.push('target_type IN (SELECT value FROM json_each(?))');
    args.push(JSON.stringify(o.types));
  }
  if (o.operation) {
    where.push('operation = ?');
    args.push(o.operation);
  }
  // a category's changes (Settings' "Latest changes"): any of these operations, or any whose name holds one of these
  // words (literal words, never a pattern; at most 32 of them)
  const words = (x: unknown) =>
    Array.isArray(x) ? x.filter((w): w is string => typeof w === 'string' && w.length > 0 && w.length <= 64).slice(0, 32) : [];
  const ops = words(o.operations);
  if (ops.length) {
    where.push(`operation IN (${ops.map(() => '?').join(',')})`);
    args.push(...ops);
  }
  const parts = words(o.operations_containing);
  if (parts.length) {
    where.push(`(${parts.map(() => 'instr(operation, ?) > 0').join(' OR ')})`);
    args.push(...parts);
  }
  // Match the labels in the Activity table before any per-target or overall limit. Never search the log or YAML.
  const q = typeof o.q === 'string' ? o.q.trim().toLowerCase() : '';
  if (q) {
    const translated = Array.isArray(o.q_operations) ? o.q_operations.slice(0, 500) : [];
    where.push(`(operation IN (SELECT value FROM json_each(?))
      OR instr(lower(operation), ?) > 0
      OR instr(vigil_lower(coalesce(json_extract(data, '$.target_name'), target_type)), ?) > 0
      OR (target_type = 'System' AND instr('core', ?) > 0)
      OR instr(vigil_lower(coalesce(json_extract(data, '$.operator_name'), operator)), ?) > 0)`);
    args.push(JSON.stringify(translated), q, q, q, q);
  }
  if (o.complete) where.push("status = 'Complete'");
  // the runs whose words name one thing (a secret's key): looked for in what they said, as a whole word
  const mentions = typeof o.mentions === 'string' && o.mentions.length > 0 && o.mentions.length <= 200 ? o.mentions : undefined;
  if (mentions) {
    where.push('instr(data, ?) > 0');
    args.push(mentions);
  }
  const named = mentions
    ? new RegExp(`(^|[^A-Za-z0-9_./-])${mentions.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}($|[^A-Za-z0-9_./-])`)
    : undefined;
  if (o.operator) {
    where.push('operator = ?');
    args.push(o.operator);
  }
  if (o.before != null) {
    where.push(o.before_id ? '(start_ts, rowid) < (?, (SELECT rowid FROM runs WHERE id = ? AND start_ts = ?))' : 'start_ts < ?');
    args.push(o.before);
    if (o.before_id) args.push(o.before_id, o.before);
  }
  const limit = Math.min(500, Math.floor(o.limit ?? 50));
  const per = Math.min(limit, Math.floor(o.per_target ?? limit));
  if (!(per > 0)) return [];
  const counts = per < limit ? new Map<string, number>() : undefined;
  // Load a run’s full record only after the target qualifies. The limit counts visible matches, even when many newer
  // entries belong to other targets. The row id breaks ties between starts in the same millisecond.
  const seek = named ? 0 : per;
  const rows = targets ? activityRows(where, args, targets, seek) : visibleRows(where, args, seek, o.allowed);
  const out: Run[] = [];
  for (const { rowid, target_type: type, target_id: id } of rows) {
    const key = counts ? `${type}:${id}` : '';
    const n = counts?.get(key) ?? 0;
    if (n >= per) continue;
    const u = rowToUpdate(core.db.get<UpdateRow>('SELECT * FROM runs WHERE rowid = ?', rowid)!);
    if (named && !u.logs.some((l) => named.test(l.stdout ?? ''))) continue;
    counts?.set(key, n + 1);
    // lists carry no logs and no YAML; GetRun has them
    const { prev_yaml: _p, current_yaml: _c, ...row } = u;
    out.push({ ...row, logs: u.logs.map((l) => ({ ...l, stdout: '', stderr: '' })) });
    if (out.length >= limit) break;
  }
  return out;
}

/** Who may see an update's target in the log: admins everything; others what they can Read (not System). */
export function updateVisibleTo(user: User): Visible {
  if (user.admin || user.super_admin) return () => true;
  const seen = new Map<string, boolean>();
  return ({ type, id }) => {
    if (type === 'System') return false;
    const key = `${type}:${id}`;
    let ok = seen.get(key);
    if (ok === undefined) seen.set(key, (ok = can(user, { type, id }, 'View')));
    return ok;
  };
}

/**
 * Activity since the person last opened the log (SetLastSeenActivity) that they may see, not counting what they did
 * themselves. Counted up to UNSEEN_CAP + 1 so the badge can say "99+" without reading the whole table.
 */
export function unseenActivity(user: User, since: number) {
  const as_of = Date.now();
  const rows = visibleRows(['start_ts > ?', 'operator != ?'], [since, user.id], UNSEEN_CAP + 1, updateVisibleTo(user));
  let n = 0;
  for (const _ of rows) if (++n > UNSEEN_CAP) break;
  return { count: n, cap: UNSEEN_CAP, as_of, last_activity_view: since };
}

/**
 * The fleet's runs over time, as one person may see them (the dashboard's pulse): the executions (deploys, builds,
 * runs; not config saves) that started in the last `hours`, counted in `buckets` even slices, oldest first, each
 * split into fine and failed; the totals, how many still run, and the median time a finished run took.
 */
export function updateActivity(user: User, o: { hours?: number; buckets?: number; now?: number } = {}) {
  const hours = Math.min(168, Math.max(1, Number(o.hours) || 24));
  const n = Math.min(168, Math.max(1, Math.round(Number(o.buckets) || 24)));
  const to = o.now ?? Date.now();
  const from = to - hours * 3_600_000;
  const step = (to - from) / n;
  const buckets = Array.from({ length: n }, (_, i) => ({ ts: Math.round(from + i * step), ok: 0, failed: 0 }));
  const visible = updateVisibleTo(user);
  const rows = core.db.all<{
    operation: string;
    start_ts: number;
    end_ts: number | null;
    success: number;
    status: string;
    target_type: ResourceTarget['type'];
    target_id: string;
    cancelled: number | null;
  }>(
    "SELECT operation, start_ts, end_ts, success, status, target_type, target_id, json_extract(data, '$.cancelled') AS cancelled FROM runs WHERE start_ts >= ? AND start_ts <= ?",
    from,
    to,
  );
  let ok = 0;
  let failed = 0;
  let running = 0;
  const took: number[] = [];
  for (const r of rows) {
    if (!(r.operation in EXECUTIONS) || !visible({ type: r.target_type, id: r.target_id })) continue;
    if (r.status !== 'Complete') {
      running++;
      continue;
    }
    // a cancelled run is neither fine nor failed
    if (r.cancelled) continue;
    const b = buckets[Math.min(n - 1, Math.floor((r.start_ts - from) / step))]!;
    if (r.success) {
      b.ok++;
      ok++;
    } else {
      b.failed++;
      failed++;
    }
    if (r.end_ts && r.end_ts >= r.start_ts) took.push(r.end_ts - r.start_ts);
  }
  took.sort((a, b) => a - b);
  const median_ms = took.length
    ? took.length % 2
      ? took[(took.length - 1) / 2]!
      : Math.round((took[took.length / 2 - 1]! + took[took.length / 2]!) / 2)
    : null;
  return { from, to, step_ms: Math.round(step), buckets, runs: ok + failed, ok, failed, running, median_ms };
}

/**
 * What the log holds for a window (the Activity page's counts: the day, not the rows a page has loaded), as one person
 * may see it: runs (executions: deploys, builds, workflow runs) and changes (writes: saves, creations, deletions)
 * counted apart, each with how many failed and how many still run, in all and per kind of target ("System" for Core's
 * own). The window is `from` to `to` (default the last 24 hours), at most 31 days.
 */
export function updateCounts(user: User, o: { from?: number; to?: number } = {}) {
  const to = Number(o.to) || Date.now();
  const from = Math.max(to - 31 * 86_400_000, Number(o.from) || to - 86_400_000);
  const visible = updateVisibleTo(user);
  type Count = { all: number; ok: number; failed: number; running: number };
  const zero = (): Count => ({ all: 0, ok: 0, failed: 0, running: 0 });
  const runs = zero();
  const changes = zero();
  const types: Record<string, { runs: Count; changes: Count }> = {};
  const rows = core.db.all<{
    operation: string;
    success: number;
    status: string;
    target_type: ResourceTarget['type'];
    target_id: string;
    cancelled: number | null;
  }>(
    "SELECT operation, success, status, target_type, target_id, json_extract(data, '$.cancelled') AS cancelled FROM runs WHERE start_ts >= ? AND start_ts <= ?",
    from,
    to,
  );
  for (const r of rows) {
    if (!visible({ type: r.target_type, id: r.target_id })) continue;
    const run = r.operation in EXECUTIONS;
    const t = (types[r.target_type] ??= { runs: zero(), changes: zero() });
    for (const c of [run ? runs : changes, run ? t.runs : t.changes]) {
      c.all++;
      if (r.status !== 'Complete') c.running++;
      else if (r.success) c.ok++;
      // a cancelled run counts in all, never as failed
      else if (!r.cancelled) c.failed++;
    }
  }
  return { from, to, runs, changes, types };
}

// ------------------------------------------------------------------ runs a stop of Core cut off
/** the runs closed on start and not announced yet, oldest first (kv): announced once, whatever happens in between */
const UNTOLD = 'interrupted_runs';
interface Untold {
  id: string;
  /** its operation and target */
  of: string;
}
/** Told of every run a stop of Core cut off, once the modules listen: for what no `run` event finishes by itself. */
const interruptedHooks: ((u: Run) => void)[] = [];
export const onInterrupted = (f: (u: Run) => void) => void interruptedHooks.push(f);

/** Why a run ended, when a stop of Core ended it: Core's own words, for its alert. */
export const interruptedLog = (u: Run): Log | undefined => {
  const l = u.logs.at(-1);
  return l?.stage === 'Interrupted' && l.code ? l : undefined;
};

type CutStep = { status?: string; error?: string; error_said?: { code: string }; children?: CutStep[] };
function closeSteps(steps: CutStep[]) {
  for (const s of steps) {
    if (s.children) closeSteps(s.children);
    if (s.status === 'pending') s.status = 'notrun';
    if (s.status !== 'running') continue;
    s.status = 'failed';
    s.error = coreText('err.run.interrupted');
    s.error_said = { code: 'err.run.interrupted' };
  }
}

function closeInterrupted(id: string, quiet: boolean) {
  const row = core.db.get<UpdateRow>('SELECT * FROM runs WHERE id = ?', id);
  if (!row || row.status === 'Complete') return;
  const u = rowToUpdate(row);
  const now = Date.now();
  for (const l of u.logs)
    if (!l.end_ts) {
      l.end_ts = now;
      l.success = false;
    }
  const od = json<{ workflow?: { steps?: CutStep[] }; rolled_back?: { ok?: boolean } }>(u.other_data, {});
  if (od.workflow?.steps) {
    closeSteps(od.workflow.steps);
    u.other_data = JSON.stringify(od);
  }
  const deploy = (u.operation === 'DeployApp' || u.operation === 'RollbackApp') && u.target.type === 'App' && !od.rolled_back?.ok;
  const code = deploy ? 'err.run.deployInterrupted' : 'err.run.interrupted';
  u.logs.push({ stage: 'Interrupted', command: '', stdout: '', stderr: coreText(code), success: false, start_ts: now, end_ts: now, code });
  u.status = 'Complete';
  u.success = false;
  u.end_ts = now;
  core.db.tx(() => {
    save(u);
    if (!quiet)
      core.db.kvSet(UNTOLD, [
        ...(core.db.kvGet<Untold[]>(UNTOLD) ?? []),
        { id, of: `${u.operation}:${u.target.type}:${u.target.id}` } satisfies Untold,
      ]);
  });
}

/**
 * Activity left InProgress by a Core that stopped mid-run is closed as failed at boot. One that cannot be written (a
 * full disk) is tried again until it is, and never keeps Core from starting.
 */
export function closeInterruptedUpdates(keep: string[] = []) {
  // an upgrade of Core is finished by the Core it started (modules/upgrades.ts)
  const left = new Set(
    core.db
      .all<{ id: string }>("SELECT id FROM runs WHERE status != 'Complete' ORDER BY start_ts, rowid")
      .map((r) => r.id)
      .filter((id) => !keep.includes(id)),
  );
  // what ran when a restored backup was made is long over: closed without a word
  const quiet = !!core.db.restored;
  const close = () => {
    try {
      if (quiet) core.db.run('DELETE FROM kv WHERE key = ?', UNTOLD);
      for (const id of left) {
        closeInterrupted(id, quiet);
        left.delete(id);
      }
    } catch (e) {
      log.error(`${left.size} runs that were cut off could not be closed; trying again`, e);
      setTimeout(close, 5000).unref();
      return;
    }
    if (listening) announceNext();
  };
  close();
}

let listening = false;
let announcing = false;

/**
 * Says the end of the runs a stop cut off, as any run's end is said (alerts, workflows, a commit's status), once the
 * modules listen and agents have had a moment to connect. Of several runs of one thing on one target only the newest is
 * news.
 */
export function announceInterrupted(delay = 5000) {
  listening = true;
  setTimeout(announceNext, delay).unref();
}
function announceNext() {
  if (announcing) return;
  announcing = true;
  let wait = 0;
  try {
    const [next, ...rest] = core.db.kvGet<Untold[]>(UNTOLD) ?? [];
    if (!next) return void (announcing = false);
    // struck out first: a Core that stops here says it no second time
    core.db.kvSet(UNTOLD, rest);
    const u = getUpdate(next.id);
    if (u) {
      for (const f of interruptedHooks)
        try {
          f(u);
        } catch (e) {
          log.error('The end of a run that was cut off was not handled', e);
        }
      if (!rest.some((x) => x.of === next.of)) bus.emit({ type: 'run', run: u });
    }
  } catch (e) {
    log.error('The runs that were cut off could not be announced; trying again', e);
    wait = 5000;
  }
  setTimeout(() => {
    announcing = false;
    announceNext();
  }, wait).unref();
}
