import { applyLogEvent, printed, type Log, type Run, type RunLogEvent, type RunEventStep } from '@vigil/shared';
import { signal } from './signal.ts';
import { keepRows } from './list-index.ts';
import { showActivityMark, SLOW_WRITE_MS } from './activity-mark.ts';

const RECENT = 200;
const RESULT_MS = 6000;
const QUIET_MS = 30_000;
const AGAIN_MS = 500;
/** how often a run's end is read before it is shown with the output that is here */
const END_READS = 4;

/** runs that ended and could not be read: their copy here may lack output */
const partial = new WeakSet<Run>();
export const lacksOutput = (run: Run) => partial.has(run);

function unavailable(error: unknown) {
  return error && typeof error === 'object' && 'status' in error && (error.status === 403 || error.status === 404);
}

function summary({ prev_yaml: _prev, current_yaml: _next, ...run }: Run): Run {
  return { ...run, logs: run.logs.map((log) => ({ ...log, stdout: '', stderr: '' })) };
}

/** Whether an event goes on from further than what is here. */
const beyond = (logs: Log[], e: RunLogEvent) => {
  const log = logs[e.log_index];
  if (!log) return e.log_index > logs.length || (e.offset ?? 0) > 0;
  return (e.stream === 'out' || e.stream === 'err') && (e.offset ?? 0) > printed(log, e.stream);
};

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
    wanted.delete(id);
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

  // The socket says a run's steps and prints their output piece by piece. Whoever opens a run midway, or missed some of
  // it, reads the run as it is; what is printed meanwhile is kept and goes on top. Only a run someone looks at or waits
  // for is read for that: the others are shown by their steps alone.
  const wanted = new Set<string>();
  const reading = new Map<string, { missed: RunLogEvent[]; moved: boolean; answer: Promise<Run> }>();
  function readWhole(id: string): Promise<Run> {
    const going = reading.get(id);
    if (going) return going.answer;
    const under = { missed: [] as RunLogEvent[], moved: false };
    const answer = getRun(id)
      .finally(() => reading.delete(id))
      .then((run) => {
        const now = running()[id];
        if (now?.status === 'Complete' || updates().find((u) => u.id === id)?.status === 'Complete') return run;
        if (run.status === 'Complete') {
          if (now) receive(run);
          return run;
        }
        const logs = under.missed.reduce(applyLogEvent, run.logs);
        receive(logs === run.logs ? run : { ...run, logs });
        // its steps moved on while it was read, before or after: read once more
        if (under.moved) setTimeout(() => catchUp(id), AGAIN_MS);
        return running()[id] ?? run;
      });
    reading.set(id, Object.assign(under, { answer }));
    return answer;
  }
  const catchUp = (id: string) => void (wanted.has(id) && readWhole(id).catch(() => {}));

  /** A run that ended, read whole. When Core does not answer, what is here has to do, and says so (`lacksOutput`). */
  async function readEnd(here: Run) {
    for (let n = 1; ; n++)
      try {
        return receive(await getRun(here.id));
      } catch (error) {
        if (n === END_READS || unavailable(error)) break;
        await new Promise((r) => setTimeout(r, AGAIN_MS * n));
      }
    partial.add(here);
    receive(here);
  }

  /** A run's live event: its steps, with the output that is already here. */
  function follow(run: Omit<Run, 'logs'>, steps: RunEventStep[]) {
    const had = running()[run.id]?.logs ?? [];
    const read = reading.get(run.id);
    if (read) read.moved = true;
    let same = true;
    const logs = steps.map(({ out, err, ...step }, i): Log => {
      const log = had[i]?.stage === step.stage ? had[i] : undefined;
      if ((log ? printed(log, 'out') : 0) !== out || (log ? printed(log, 'err') : 0) !== err) same = false;
      return { ...step, stdout: log?.stdout ?? '', stderr: log?.stderr ?? '', ...(log?.cut ? { cut: log.cut } : {}) };
    });
    const next = { ...run, logs };
    // its end is what whoever waits for it reads: said once the output is here
    if (!same && run.status === 'Complete' && wanted.has(run.id)) return void readEnd(next);
    receive(next);
    if (!same && run.status !== 'Complete') catchUp(run.id);
  }

  /** A piece of a run's output. */
  function print(e: RunLogEvent) {
    reading.get(e.id)?.missed.push(e);
    const run = running()[e.id];
    if (!run || run.status === 'Complete') return;
    const logs = applyLogEvent(run.logs, e);
    if (beyond(run.logs, e)) return catchUp(e.id);
    if (logs !== run.logs) running.set((r) => ({ ...r, [e.id]: { ...run, logs } }));
  }

  async function detail(id: string) {
    wanted.add(id);
    // a read under way may have begun before the connection was lost: once more after it
    const going = reading.get(id);
    if (going) going.moved = true;
    const run = await readWhole(id);
    if (run.status === 'Complete' && !running()[id]) wanted.delete(id);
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
    wanted.add(id);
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

  return { updates, running, active, outcome, receive, follow, print, refresh, finished, detail, oldestRead };
}
