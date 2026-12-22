import { useEffect, useRef, useSyncExternalStore } from 'react';
import { lacksOutput } from './activity';
import { onReconnect } from './live';
import { useRead } from './reads';
import { store } from './store';

/** One detail read per open run, shared by its header, steps, output and config diff. */
export function useRunDetail(id: string) {
  const live = useSyncExternalStore(store.running.subscribe, () => store.running()[id]);
  const summary = useSyncExternalStore(store.updates.subscribe, () => store.updates().find((u) => u.id === id));
  const full = useRead(() => store.runDetail(id), [id], { keepPrevious: false });
  const { value, loading, fault, mutate, refetch } = full;
  const fetched = value?.id === id ? value : undefined;
  const refreshed = useRef<string | null>(null);
  const ended = summary?.status === 'Complete';
  const complete = fetched?.status === 'Complete';
  useEffect(() => {
    if (complete || loading || fault) return;
    if (live?.status === 'Complete' && !lacksOutput(live)) mutate(live);
    else if (ended && refreshed.current !== id) {
      refreshed.current = id;
      refetch();
    }
  }, [id, live, ended, complete, loading, fault, mutate, refetch]);
  useEffect(() => {
    if (!complete) return onReconnect(refetch);
  }, [complete, refetch]);
  const run = complete ? fetched : (live ?? (ended ? summary : (fetched ?? summary)));
  return { run, full };
}
