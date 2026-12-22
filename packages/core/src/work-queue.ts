/**
 * Work that waits for a busy resource: a push that landed while the same work ran, an app's redeploy after a build that
 * ended while it deployed. Started once the resource is free, as whoever it runs as then, and once: more of the same
 * while it waits is folded into it. Kept in SQLite (webhook_queue) until it starts and queued again when Core starts
 * (resumeWebhookQueue), so work taken before a restart is not lost (a delivery's redelivery is refused as a replay).
 */
import type { ResourceType } from '@vigil/shared';
import { ApprovalPending, runningFor, startExecution, type StartedExecution } from './api.ts';
import { core } from './core.ts';
import { storeUnavailable } from './db.ts';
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
/** how long until the store is tried again when it cannot be written (a full disk) */
const STORE_WAIT_MS = 5000;
const pending = new Set<string>();
let ready = false;
function ensureQueue() {
  if (ready) return;
  core.db.sql.exec(
    'CREATE TABLE IF NOT EXISTS webhook_queue (key TEXT PRIMARY KEY, target_type TEXT NOT NULL, target_id TEXT NOT NULL, job TEXT NOT NULL, ts INTEGER NOT NULL)',
  );
  ready = true;
}
function jobOf(k: string): (QueuedJob & { ts: number }) | undefined {
  const row = core.db.get<{ job: string; ts: number }>('SELECT job, ts FROM webhook_queue WHERE key = ?', k);
  if (!row) return undefined;
  try {
    return { ...(JSON.parse(row.job) as QueuedJob), ts: row.ts };
  } catch {
    // a queued job that no longer reads is not run
    return undefined;
  }
}
/** Takes a job out of the queue. While the disk is full it is tried again, and never takes out one queued since. */
function remove(k: string, ts?: number) {
  try {
    core.db.run('DELETE FROM webhook_queue WHERE key = ? AND ts = coalesce(?, ts)', k, ts ?? null);
  } catch (e) {
    log.error('Queued work that is over could not be removed; trying again', e);
    setTimeout(() => remove(k, ts), STORE_WAIT_MS).unref();
  }
}

function schedule(k: string, target: Target, delay: number) {
  pending.add(k);
  const t0 = Date.now();
  const again = (ms = 500) => void setTimeout(tick, ms).unref();
  const tick = () => {
    try {
      start();
    } catch (e) {
      // the disk is full, say: nothing started, and the work waits until it can. A timer's error would end Core
      if (storeUnavailable(e)) return again(STORE_WAIT_MS);
      pending.delete(k);
      remove(k);
      log.error(`queued work on ${target.id} failed to start`, e);
    }
  };
  const start = () => {
    const waited = Date.now() - t0 > WAIT_MS;
    if (runningFor(target).length && !waited) return again();
    // the job as it is now: a newer one may have taken the place of the one first queued
    const job = jobOf(k);
    const drop = (why: string, e?: unknown) => {
      pending.delete(k);
      remove(k, job?.ts);
      log.error(`queued ${job?.name ?? 'work'} on ${findResource(target.type, target.id)?.name ?? target.id} ${why}`, e);
      if (job?.reports?.length) report(target, job.reports, undefined);
    };
    if (!job) return drop('is gone');
    // as whoever the resource runs as now: a saver gone since runs nothing
    const r = findResource(target.type, target.id);
    const runner = r ? runnerFor(r) : null;
    if (!runner) return drop('was not started: whoever last saved it can no longer run it');
    let run: StartedExecution;
    try {
      run = startExecution(job.name, job.params, { user: runner, parent: job.parent });
    } catch (e) {
      if (storeUnavailable(e)) throw e;
      // busy with something that is no run (a delete, a scan), or taken by other work a moment ago
      if (e instanceof HttpError && e.status === 409 && !(e instanceof ApprovalPending) && !waited) return again();
      return drop('failed to start', e);
    }
    pending.delete(k);
    remove(k, job.ts);
    if (job.reports?.length) report(target, job.reports, run);
  };
  setTimeout(tick, delay).unref();
}

/**
 * Queue work to start once the resource is free. False when the same work waits already: it is folded into that one
 * (whose run then answers for the commits of both), or with `replace` (a CI body), takes its place.
 */
export function queueAfter(target: Target, name: string, job: QueuedJob, o: { replace?: boolean } = {}): boolean {
  ensureQueue();
  const k = `${target.type}:${target.id}:${name}`;
  if (pending.has(k)) {
    const waits = jobOf(k);
    const reports = [...(waits?.reports ?? []), ...(job.reports ?? [])].slice(-KEEP_REPORTS);
    const next = { ...(o.replace || !waits ? job : waits), ...(reports.length ? { reports } : {}) };
    core.db.run('UPDATE webhook_queue SET job = ?, ts = ? WHERE key = ?', JSON.stringify(next), Date.now(), k);
    return false;
  }
  core.db.run(
    'INSERT OR REPLACE INTO webhook_queue (key, target_type, target_id, job, ts) VALUES (?, ?, ?, ?, ?)',
    k,
    target.type,
    target.id,
    JSON.stringify(job),
    Date.now(),
  );
  schedule(k, target, 500);
  return true;
}

/** On start, the work queued before the restart is queued again (once agents have had a moment to connect). */
export function resumeWebhookQueue(delay = 5000) {
  ensureQueue();
  for (const row of core.db.all<{ key: string; target_type: ResourceType; target_id: string }>(
    'SELECT key, target_type, target_id FROM webhook_queue',
  ))
    if (!pending.has(row.key)) schedule(row.key, { type: row.target_type, id: row.target_id }, delay);
}
