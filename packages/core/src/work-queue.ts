/**
 * Work that waits for a busy resource: a push that landed while the same work ran, an app's redeploy after a build that
 * ended while it deployed. One line per resource: what came first starts first once the resource is free, so a newer
 * release is never followed by an older one. It runs as whoever the resource runs as then, and once: more of the same
 * while it waits is folded into it, in its place. Kept in SQLite (webhook_queue) until it starts and queued again when Core starts
 * (resumeWebhookQueue), so work taken before a restart is not lost (a delivery's redelivery is refused as a replay).
 */
import type { ResourceType } from '@vigil/shared';
import { ApprovalPending, runningFor, startExecution, type StartedExecution } from './api.ts';
import { core } from './core.ts';
import { log } from './log.ts';
import { findResource, runnerFor } from './resources.ts';
import { HttpError } from './users.ts';

/** A commit whose status on GitHub says how the work went (modules/github-app.ts reports it). */
export interface CommitReport {
  installation: number;
  repo: string;
  sha: string;
}
export type QueuedJob = { name: string; params: Record<string, unknown>; parent: string; reports?: CommitReport[] };
type Target = { type: ResourceType; id: string };

/** Told how queued work with commits to report went: its run once it started, or none when it never will. */
let report: (target: Target, reports: CommitReport[], run: StartedExecution | undefined) => void = () => {};
export const setQueueReporter = (f: typeof report) => void (report = f);

/** at most this many commits are marked with one run */
const KEEP_REPORTS = 50;
/** how long work waits for a resource that never gets free */
const WAIT_MS = 60 * 60_000;
/** the resources whose line is being worked through */
const working = new Set<string>();
let ready = false;
function ensureQueue() {
  if (ready) return;
  core.db.sql.exec(
    'CREATE TABLE IF NOT EXISTS webhook_queue (key TEXT PRIMARY KEY, target_type TEXT NOT NULL, target_id TEXT NOT NULL, job TEXT NOT NULL, ts INTEGER NOT NULL)',
  );
  ready = true;
}
type Row = { key: string; job: string; ts: number };
/** What waits longest for a resource (`last`: what came last). */
const inLine = (target: Target, last = false) =>
  core.db.get<Row>(
    `SELECT key, job, ts FROM webhook_queue WHERE target_type = ? AND target_id = ? ORDER BY ts ${last ? 'DESC' : 'ASC'} LIMIT 1`,
    target.type,
    target.id,
  );
/** Whether work waits for a resource: what comes now goes behind it, also while the resource is free for a moment. */
export function hasWaiting(target: Target): boolean {
  ensureQueue();
  return !!inLine(target);
}
function jobOf(row: Row): QueuedJob | undefined {
  try {
    return JSON.parse(row.job) as QueuedJob;
  } catch {
    // a queued job that no longer reads is not run
    return undefined;
  }
}

/** Start what waits for a resource, one after the other, each once the resource is free. */
function work(target: Target, delay: number) {
  const id = `${target.type}:${target.id}`;
  if (working.has(id)) return;
  working.add(id);
  let t0 = Date.now();
  const again = () => void setTimeout(tick, 500).unref();
  const tick = () => {
    // the first in the line, as it is now: a newer one may have taken its place
    const row = inLine(target);
    if (!row) return void working.delete(id);
    const waited = Date.now() - t0 > WAIT_MS;
    if (runningFor(target).length && !waited) return again();
    const job = jobOf(row);
    const next = () => {
      core.db.run('DELETE FROM webhook_queue WHERE key = ?', row.key);
      again();
    };
    const drop = (why: string, e?: unknown) => {
      next();
      log.error(`queued ${job?.name ?? 'work'} on ${findResource(target.type, target.id)?.name ?? target.id} ${why}`, e);
      if (job?.reports?.length) report(target, job.reports, undefined);
    };
    if (!job) return drop('is gone');
    // as whoever the resource runs as now: a saver gone since runs nothing
    const r = findResource(target.type, target.id);
    const runner = r ? runnerFor(r) : null;
    if (!runner) return drop('was not started: whoever last saved it can no longer run it');
    try {
      const run = startExecution(job.name, job.params, { user: runner, parent: job.parent });
      // it got free: the next one waits for this one, not since it came
      t0 = Date.now();
      next();
      if (job.reports?.length) report(target, job.reports, run);
    } catch (e) {
      // busy with something that is no run (a delete, a scan), or taken by other work a moment ago
      if (e instanceof HttpError && e.status === 409 && !(e instanceof ApprovalPending) && !waited) return again();
      drop('failed to start', e);
    }
  };
  setTimeout(tick, delay).unref();
}

/**
 * Queue work to start once the resource is free, behind what waits already. False when the same work waits: it is folded
 * into that one and keeps its place (whose run then answers for the commits of both), or with `replace` (a CI body),
 * takes the place of it and goes last: what came between the two is older.
 */
export function queueAfter(target: Target, name: string, job: QueuedJob, o: { replace?: boolean } = {}): boolean {
  ensureQueue();
  const k = `${target.type}:${target.id}:${name}`;
  const row = core.db.get<Row>('SELECT key, job, ts FROM webhook_queue WHERE key = ?', k);
  const waits = row && jobOf(row);
  const reports = [...(waits?.reports ?? []), ...(job.reports ?? [])].slice(-KEEP_REPORTS);
  const keep = waits && !o.replace;
  core.db.run(
    'INSERT OR REPLACE INTO webhook_queue (key, target_type, target_id, job, ts) VALUES (?, ?, ?, ?, ?)',
    k,
    target.type,
    target.id,
    JSON.stringify({ ...(keep ? waits : job), ...(reports.length ? { reports } : {}) }),
    // after everything that waits, whatever the clock says
    keep ? row.ts : Math.max(Date.now(), (inLine(target, true)?.ts ?? 0) + 1),
  );
  work(target, 500);
  return !row;
}

/** On start, the work queued before the restart is queued again (once agents have had a moment to connect). */
export function resumeWebhookQueue(delay = 5000) {
  ensureQueue();
  for (const row of core.db.all<{ target_type: ResourceType; target_id: string }>(
    'SELECT DISTINCT target_type, target_id FROM webhook_queue',
  ))
    work({ type: row.target_type, id: row.target_id }, delay);
}
