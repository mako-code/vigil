/**
 * A read that may fail, and what a page shows when it does. A failed read is never "nothing there":
 *
 *   const r = useRead(() => read('GetThing', { id }), [id], { fallback })
 *       r.value     the answer (or `fallback` once a read failed; undefined while the first read runs)
 *       r.loading   a read is on its way
 *       r.fault     notFound, forbidden, failed or unreachable, with Core's words (undefined while it reads well)
 *       r.refetch   read again;  r.mutate(v | (prev) => v)  change what is shown (after a save)
 *   deps `null`: nothing is read (yet): an id not known, nobody signed in.
 *
 * Every fault reaches the page it was read on (PageReads, one per page slot: lib/router Stage). A part of the page
 * that shows its own failure in place (<FaultNotice of={r}>) says so while it is shown; the
 * faults nobody shows are said once for the page by its notice ("2 parts of this page could not be loaded", with Try
 * again). A read that is rightly best-effort (a hint, a suggestion list) keeps its own `.catch` with a line that says
 * why, and never comes here.
 */
import { createContext, useCallback, useContext, useLayoutEffect, useRef, useState } from 'react';
import { ApiError, ApprovalWaits } from './api';
import { pollVisible } from './poll';
import { signal, type Signal } from './signal';

export type FaultKind = 'notFound' | 'forbidden' | 'failed' | 'unreachable';
export interface ReadFault {
  kind: FaultKind;
  /** what Core said (in the person's language when it gave a code), or what the browser said */
  message: string;
}

/** What a failed read was: not there, not theirs, refused or broken, or Core not answering at all. */
export function faultOf(e: unknown): ReadFault {
  if (e instanceof ApiError) {
    if (e.status === 404) return { kind: 'notFound', message: e.message };
    if (e.status === 403) return { kind: 'forbidden', message: e.message };
    // a proxy's answer while Core is down (no code of Core's): Core is not there to ask
    if (e.status >= 502 && !e.code) return { kind: 'unreachable', message: e.message };
    return { kind: 'failed', message: e.message };
  }
  // fetch itself failed: the network, or Core is down
  if (e instanceof TypeError) return { kind: 'unreachable', message: e.message };
  return { kind: 'failed', message: e instanceof Error ? e.message : String(e) };
}

// ------------------------------------------------------------------ the page's reads
interface Entry {
  fault: ReadFault;
  retry: () => void;
}
export interface PageReads {
  report: (fault: ReadFault, retry: () => void) => () => void;
  show: (fault: ReadFault) => () => void;
  unshown: () => Entry[];
  changed: Signal<number>;
}

export const PageReadsContext = createContext<PageReads | undefined>(undefined);
export const usePageReads = () => useContext(PageReadsContext);

export function useFaultShown(fault: ReadFault | undefined) {
  const page = usePageReads();
  useLayoutEffect(() => {
    if (fault) return page?.show(fault);
  }, [fault, page]);
}

/** A child can claim a fault before the parent reports it. Both register during the same commit. */
export function createPageReads(): PageReads {
  const failures = new Map<ReadFault, () => void>();
  const shown = new Map<ReadFault, number>();
  const changed = signal(0);
  const bump = () => changed.set((n) => n + 1);
  return {
    report(fault, retry) {
      failures.set(fault, retry);
      if (!shown.has(fault)) bump();
      return () => {
        failures.delete(fault);
        if (!shown.has(fault)) bump();
      };
    },
    show(fault) {
      shown.set(fault, (shown.get(fault) ?? 0) + 1);
      if (failures.has(fault)) bump();
      return () => {
        const remaining = (shown.get(fault) ?? 0) - 1;
        if (remaining > 0) shown.set(fault, remaining);
        else {
          shown.delete(fault);
          if (failures.has(fault)) bump();
        }
      };
    },
    unshown: () => [...failures].filter(([fault]) => !shown.has(fault)).map(([fault, retry]) => ({ fault, retry })),
    changed,
  };
}

// ------------------------------------------------------------------ useRead
export interface Read<T> {
  value: T | undefined;
  loading: boolean;
  fault: ReadFault | undefined;
  refetch: () => void;
  mutate: (v: T | undefined | ((prev: T | undefined) => T | undefined)) => void;
}
interface ReadOptions<T> {
  /** Refresh a visible page at this interval, in milliseconds. Skip overlapping reads. */
  pollMs?: number;
  /** A change to this counter asks for fresh data without invalidating an in-flight answer for the same resource. */
  refreshTick?: number;
  /** the value while the read has failed (an empty list where the page lists them): the fault says it failed */
  fallback?: T;
  /** a 404 is an answer, not a failure: nothing of the kind exists yet (a scan not made, a setting not written) */
  notFoundIsEmpty?: boolean;
  /** keep the last value while a new one is read (the default), or clear it */
  keepPrevious?: boolean;
  /** For the same resource only, when the caller visibly labels the previous value as stale. */
  keepOnFailure?: boolean;
  /**
   * the answer already here as the part is first drawn (a read asked for ahead: lib/api `aheadAnswer`): shown at once,
   * not loading; the first read still runs and takes that same answer (lib/api `read`), so nothing is asked twice
   */
  initial?: T;
}

export function useRead<T>(fetcher: () => Promise<T>, deps: readonly unknown[] | null, o: ReadOptions<T> = {}): Read<T> {
  const page = usePageReads();
  const [value, setValue] = useState<T | undefined>(o.initial);
  const [failure, setFailure] = useState<{ depKey: string; fault: ReadFault }>();
  const [loading, setLoading] = useState(deps !== null && o.initial === undefined);
  // drawn with its answer already: the first read only takes it, and says nothing of loading
  const seeded = useRef(o.initial !== undefined);
  const [again, setAgain] = useState(0);
  const latest = useRef({ fetcher, o });
  latest.current = { fetcher, o };
  const refetch = useCallback(() => setAgain((n) => n + 1), []);
  // what the read depends on, as one value (ids and the like: plain values)
  const depKey = deps === null ? null : JSON.stringify(deps);
  const pollMs = o.pollMs;
  // A busy fleet can emit changes faster than Docker can list volumes. Keep the current
  // request alive and read once more after it settles, regardless of the number of events.
  const requested = useRef(o.refreshTick);
  useLayoutEffect(() => {
    if (depKey !== null && !loading && requested.current !== o.refreshTick) {
      requested.current = o.refreshTick;
      refetch();
    }
  }, [depKey, loading, o.refreshTick, refetch]);
  // asked as the page is put on screen, not once it has been drawn: on a fresh load the window's first draw is long,
  // and the answer is then here for the frame right after it instead of a few frames on
  useLayoutEffect(() => {
    if (depKey === null) {
      setLoading(false);
      setFailure(undefined);
      return;
    }
    requested.current = latest.current.o.refreshTick;
    let active = true;
    const pull = async () => {
      if (seeded.current) seeded.current = false;
      else {
        setLoading(true);
        if (latest.current.o.keepPrevious === false) setValue(undefined);
      }
      try {
        const value = await latest.current.fetcher();
        if (!active) return;
        setValue(value);
        setFailure(undefined);
      } catch (e) {
        if (!active) return;
        const { o } = latest.current;
        if (e instanceof ApprovalWaits || (o.notFoundIsEmpty && e instanceof ApiError && e.status === 404)) setFailure(undefined);
        else setFailure({ depKey, fault: faultOf(e) });
        if (!o.keepOnFailure) setValue(o.fallback);
      } finally {
        if (active) setLoading(false);
      }
    };
    const stop = pollMs ? pollVisible(pollMs, pull) : undefined;
    if (!stop) void pull();
    return () => {
      active = false;
      stop?.();
    };
  }, [depKey, again, pollMs]);
  const fault = failure?.depKey === depKey ? failure.fault : undefined;
  useLayoutEffect(() => {
    if (fault) return page?.report(fault, refetch);
  }, [fault, page, refetch]);
  return { value, loading, fault, refetch, mutate: setValue };
}
