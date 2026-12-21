/**
 * What a resource list page shows beyond its list items, read in batches: one read for every row on the page, never
 * one per row.
 *
 *   useActivity(type, ids)  each shown resource's last runs, the type's latest runs and its counts (GetListActivity),
 *                           read again a moment after a run on the type starts or ends, and every minute; runs that
 *                           start or end meanwhile come from the live socket (store.updates), so a strip moves at once
 *   useLoad(type, ids)      apps' and deployments' CPU and memory (GetListLoad), read every 5 s while the page is in
 *                           view, the points kept per resource for ten minutes (they stay when the page is left);
 *                           servers': Core's kept stats once, then the live socket's (store.stats)
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { EXECUTIONS, type ResourceType } from '@vigil/shared';
import { read, type ReadResult } from './api';
import { onLive } from './live';
import { signal, useValue } from './signal';
import { useRead } from './reads';
import { store, type UpdateItem } from './store';

type Activity = ReadResult<'GetListActivity'>;
export type Run = Activity['recent'][number];

/** a run: an execution (a saved config makes an update too, and is not one) */
export const isRun = (op: string) => Object.hasOwn(EXECUTIONS, op);
const PER = 12;
/** how many of the type's latest runs a list's summary shows: more on a taller window (a large display), so the summary
 *  with none chosen reads full rather than half bare (Core gives up to 20) */
const RECENT = typeof window === 'undefined' ? 8 : window.innerHeight >= 1300 ? 18 : window.innerHeight >= 1000 ? 12 : 8;
const midnight = () => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};
const slim = (u: UpdateItem): Run => ({
  id: u.id,
  operation: u.operation,
  start_ts: u.start_ts,
  end_ts: u.end_ts,
  success: u.success,
  cancelled: u.cancelled,
  status: u.status,
  operator_name: u.operator_name,
  target_id: u.target.id,
  target_name: u.target_name,
});
/** two lists of runs as one, newest first: the live copy of a run wins (it knows how it ended) */
function merge(a: Run[], b: Run[], n: number): Run[] {
  const by = new Map<string, Run>();
  for (const r of a) by.set(r.id, r);
  for (const r of b) by.set(r.id, { ...by.get(r.id), ...r });
  return [...by.values()].sort((x, y) => y.start_ts - x.start_ts).slice(0, n);
}
const NO_RUNS: Run[] = [];

export function useActivity(type: ResourceType, ids: string[]) {
  const r = useRead(() => read('GetListActivity', { type, ids, per: PER, since: midnight(), recent: RECENT }), [type, ids], {
    pollMs: 60_000,
  });
  // a run on this type that starts or ends: the counts are read again a moment later (several at once, once)
  useEffect(() => {
    let soon: ReturnType<typeof setTimeout> | undefined;
    const off = onLive((e) => {
      if (e.type !== 'run' || e.run.target?.type !== type || !isRun(e.run.operation)) return;
      clearTimeout(soon);
      soon = setTimeout(r.refetch, 1200);
    });
    return () => {
      off();
      clearTimeout(soon);
    };
  }, [type, r.refetch]);
  // the live runs on this type, by target
  const updates = useValue(store.updates);
  const running = useValue(store.running);
  const live = useMemo(() => {
    const by = new Map<string, Run[]>();
    const add = (u: UpdateItem) => {
      if (u.target.type !== type || !isRun(u.operation)) return;
      const xs = by.get(u.target.id) ?? [];
      xs.push(slim(u));
      by.set(u.target.id, xs);
    };
    for (const u of updates) add(u);
    for (const u of Object.values(running)) add(u);
    return by;
  }, [type, updates, running]);
  const data = r.value;
  const recent = useMemo(() => merge(data?.recent ?? NO_RUNS, [...live.values()].flat(), RECENT), [data, live]);
  const runsOf = useCallback((id: string): Run[] => merge(data?.runs[id] ?? NO_RUNS, live.get(id) ?? NO_RUNS, PER), [data, live]);
  return {
    data,
    loading: r.loading && !data,
    failed: !!r.fault,
    /** a resource's last runs, newest first */
    runsOf,
    /** the type's latest runs, newest first */
    recent,
    deliveriesOf: (id: string) => data?.deliveries?.[id],
  };
}
export type ActivityData = ReturnType<typeof useActivity>;

// ---------------------------------------------------------------- live load
type LoadAnswer = ReadResult<'GetListLoad'>;
type AppLoad = Extract<LoadAnswer, { type: 'App' }>['items'][string];
/** All rows carry points. Only apps have instantaneous stats and services. */
type Load = Pick<AppLoad, 'points'> & Partial<AppLoad>;

const KEEP = 10 * 60_000;
// kept for the session, per type and id: a page that comes back has its last minutes at once
const loads = signal<Record<string, Load>>({});
const totals = signal<Record<string, Record<string, number>>>({});

export function useLoad(type: ResourceType, ids: string[]) {
  const live = type === 'App';
  const want = type === 'App' || type === 'Server';
  // when the figures were last read, and whether the last try failed (the list then says how old they are)
  const [okAt, setOkAt] = useState(0);
  const [failed, setFailed] = useState(false);
  const now = useRef({ type, ids });
  now.current = { type, ids };
  const flight = useRef({ inFlight: false, again: false });
  const pull = useCallback(async (): Promise<void> => {
    const { type: t, ids: xs } = now.current;
    if ((t !== 'App' && t !== 'Server') || document.visibilityState !== 'visible') return;
    // asked again while a read was out (the list's rows arrived while the first read, made before them, was on its
    // way): read again as soon as it is back, never wait for the next tick
    if (flight.current.inFlight) {
      flight.current.again = true;
      return;
    }
    // only what is newer than the oldest last point held (every one then gets what it lacks)
    const held = loads();
    const lasts = xs.map((id) => held[`${t}:${id}`]?.points.at(-1)?.[0]);
    const since = t === 'Server' || !lasts.length ? 0 : Math.min(...lasts.map((ts) => ts ?? 0));
    flight.current.inFlight = true;
    try {
      const a = await read('GetListLoad', { type: t, ids: xs, since });
      totals.set((all) => ({ ...all, [t]: a.total }));
      setOkAt(Date.now());
      setFailed(false);
      loads.set((all) => {
        const next = { ...all };
        for (const [id, x] of Object.entries(a.items)) {
          const k = `${t}:${id}`;
          const had = all[k]?.points ?? [];
          const last = had.at(-1)?.[0] ?? 0;
          const points = (t === 'Server' ? x.points : [...had, ...x.points.filter((p) => p[0] > last)])
            .filter((p) => p[0] > a.ts - KEEP)
            .slice(-150);
          next[k] = { ...x, points };
        }
        return next;
      });
    } catch {
      setFailed(true);
    } finally {
      flight.current.inFlight = false;
    }
    if (flight.current.again) {
      flight.current.again = false;
      return pull();
    }
  }, []);
  const key = `${type}|${ids.join(',')}`;
  // asked as the list is put on screen, not after it is drawn (as useRead does)
  useLayoutEffect(() => {
    void pull();
  }, [key, pull]);
  useEffect(() => {
    if (!want) return;
    // servers come live from the socket: their figures are read again only now and then
    const every = setInterval(() => void pull(), live ? 5000 : 60_000);
    const back = () => {
      if (document.visibilityState === 'visible') void pull();
    };
    document.addEventListener('visibilitychange', back);
    return () => {
      clearInterval(every);
      document.removeEventListener('visibilitychange', back);
    };
  }, [want, live, pull]);
  const all = useValue(loads);
  const tot = useValue(totals);
  return {
    of: (id: string): Load | undefined => all[`${type}:${id}`],
    total: tot[type],
    /** the last read failed: when the figures shown were read (0: never) */
    stale: failed ? okAt : null,
    retry: () => void pull(),
  };
}
export type LoadData = ReturnType<typeof useLoad>;

/** a series of [ts, …values] as n evenly spaced values over the last `span` ms (gaps hold the last value) */
export function evenly(points: { ts: number; v: number }[], span = 5 * 60_000, n = 30, now = Date.now()): number[] {
  const from = now - span;
  const step = span / n;
  const acc = Array.from({ length: n }, () => ({ s: 0, c: 0 }));
  for (const p of points) {
    const i = Math.floor((p.ts - from) / step);
    if (i < 0) continue;
    const a = acc[Math.min(n - 1, i)]!;
    a.s += p.v;
    a.c++;
  }
  const first = acc.find((a) => a.c);
  let last: number | undefined = first ? first.s / first.c : undefined;
  return acc.map((a) => {
    if (a.c) last = a.s / a.c;
    return last ?? 0;
  });
}

/** a server's last minutes: Core's kept stats, then the live ones the socket brought */
export function serverSeries(load: LoadData, id: string, k: 'cpu' | 'mem'): { ts: number; v: number }[] {
  const live = store.stats()[id]?.history ?? [];
  const first = live[0]?.ts ?? Infinity;
  const past = (load.of(id)?.points ?? []).filter((p) => p[0] < first).map((p) => ({ ts: p[0], v: k === 'cpu' ? p[1] : p[2] }));
  return [...past, ...live.map((p) => ({ ts: p.ts, v: p[k] }))];
}
