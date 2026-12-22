import type { Run } from '@vigil/shared';
import { signal } from './signal.ts';
import { keepRows } from './list-index.ts';
import { showActivityMark, SLOW_WRITE_MS } from './activity-mark.ts';

const RECENT = 200;
const RESULT_MS = 6000;
const QUIET_MS = 30_000;

function unavailable(error: unknown) {
  return error && typeof error === 'object' && 'status' in error && (error.status === 403 || error.status === 404);
}

function summary({ prev_yaml: _prev, current_yaml: _next, ...run }: Run): Run {
  return { ...run, logs: run.logs.map((log) => ({ ...log, stdout: '', stderr: '' })) };
}

// An active run stays reachable even when a busy fleet fills the history window.
function recent(list: Run[]) {
  return list.length <= RECENT ? list : list.filter((u, i) => i < RECENT || u.status !== 'Complete');
}

export function createActivity(getRun: (id: string) => Promise<Run>) {
  const updates = signal<Run[]>([]);
  const running = signal<Record<string, Run>>({});
  const active = signal(0);
  const outcome = signal<Run | undefined>(undefined);
  const seen = new Map<string, number>();
  /** the last row of the page last read: what is older and still listed (a long run) has unread rows before it */
  let read: Run | undefined;
  let slow: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;

  // Only status changes affect the closed button. Streamed text and clock ticks belong to the open panel.
  function count() {
    clearTimeout(slow);
    const now = Date.now();
    let next = Infinity;
    let total = 0;
    for (const u of updates()) {
      if (u.status === 'Complete') continue;
      if (showActivityMark(u, now, seen)) total++;
      else if (seen.has(u.id)) next = Math.min(next, seen.get(u.id)! + SLOW_WRITE_MS);
    }
    active.set(total);
    if (next < Infinity) slow = setTimeout(count, next - now);
  }
  updates.subscribe(count);

  function forget(id: string) {
    if (!running()[id]) return;
    const rest = { ...running() };
    delete rest[id];
    running.set(rest);
  }

  function finish(u: Run) {
    if (showActivityMark(u, Date.now(), seen)) outcome.set(u);
    setTimeout(() => {
      if (outcome()?.id === u.id) outcome.set(undefined);
      if (running()[u.id] === u) forget(u.id);
    }, RESULT_MS);
  }

  function receive(u: Run) {
    const list = updates();
    const i = list.findIndex((x) => x.id === u.id);
    if (list[i]?.status === 'Complete') return;
    // Publish the full log before the summary wakes anyone waiting for an error message.
    running.set((r) => ({ ...r, [u.id]: u }));
    if (u.status === 'Complete') finish(u);
    const next = [...list];
    if (i < 0) next.unshift(summary(u));
    else next[i] = summary(u);
    updates.set(recent(next));
  }

  // Opening a run midway through must also attach its live output. A newer socket event wins the race.
  async function detail(id: string) {
    const prior = running()[id];
    const run = await getRun(id);
    if (prior === running()[id] && (run.status !== 'Complete' || prior)) receive(run);
    return run;
  }

  async function refresh(answer: Promise<Run[]>) {
    const request = ++generation;
    const before = new Map(updates().map((u) => [u.id, u]));
    const rows = await answer;
    if (generation !== request) return;
    read = rows.at(-1);
    const next = new Map(rows.map((u) => [u.id, u]));
    const missing: Run[] = [];
    for (const u of updates()) {
      const row = next.get(u.id);
      if (u !== before.get(u.id) || (row && u.status === 'Complete' && row.status !== 'Complete')) {
        next.set(u.id, u);
      } else if (u.status !== 'Complete') {
        if (!row) {
          missing.push(u);
          next.set(u.id, u);
        } else if (row.status === 'Complete') {
          forget(u.id);
          finish(row);
        }
      }
    }
    updates.set(keepRows(updates(), recent([...next.values()].sort((a, b) => b.start_ts - a.start_ts))));
    // A long run may predate the first page. Recover only those missing runs, without a burst of reads.
    for (const old of missing) {
      if (generation !== request) return;
      try {
        const run = await getRun(old.id);
        if (generation === request && updates().includes(old)) receive(run);
      } catch (error) {
        if (generation !== request || !updates().includes(old)) continue;
        if (unavailable(error)) {
          seen.delete(old.id);
          forget(old.id);
          updates.set(updates().filter((u) => u !== old));
        }
      }
    }
  }

  // An execution can be accepted while the socket is still connecting. Follow the live record, checking
  // Core only after a quiet interval, and share that check across every control waiting for the same run.
  const waiting = new Map<string, Promise<Run>>();
  function finished(id: string) {
    const pending = waiting.get(id);
    if (pending) return pending;
    const result = new Promise<Run>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout>;
      let previous = running()[id];
      let done = false;
      const stop = () => {
        done = true;
        clearTimeout(timer);
        off();
      };
      const check = () => {
        const run = running()[id] ?? updates().find((u) => u.id === id);
        if (run?.status !== 'Complete') return;
        stop();
        resolve(running()[id] || run.success || run.cancelled ? run : getRun(id).catch(() => run));
      };
      const recover = async () => {
        if (previous === running()[id]) {
          try {
            const run = await getRun(id);
            if (!done && previous === running()[id]) receive(run);
          } catch (error) {
            if (unavailable(error)) {
              stop();
              reject(error);
            }
          }
        }
        if (done) return;
        previous = running()[id];
        timer = setTimeout(recover, QUIET_MS);
      };
      const off = updates.subscribe(check);
      timer = setTimeout(recover, QUIET_MS);
      check();
    }).finally(() => waiting.delete(id));
    waiting.set(id, result);
    return result;
  }

  /** The oldest record with nothing missing between it and the newest: where the next older page begins. */
  function oldestRead(): Run | undefined {
    return updates()
      .slice(0, RECENT)
      .filter((u) => !read || u.id === read.id || u.start_ts > read.start_ts)
      .sort((a, b) => b.start_ts - a.start_ts)
      .at(-1);
  }

  return { updates, running, active, outcome, receive, refresh, finished, detail, oldestRead };
}
