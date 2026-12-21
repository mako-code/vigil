import { useMemo } from 'react';
import type { TargetType } from '@vigil/shared';
import { read } from './api';
import { useRead } from './reads';
import { useValue } from './signal';
import { store, type UpdateItem } from './store';

function newest(live: UpdateItem[], saved: UpdateItem[]) {
  const seen = new Set(live.map((u) => u.id));
  return [...live, ...saved.filter((u) => !seen.has(u.id))].sort((a, b) => b.start_ts - a.start_ts);
}

/** One read feeds a resource's header, chart and run browser. Live events win over the saved copy. */
export function useTargetRuns(type: TargetType, id: string | undefined, limit = 60) {
  const older = useRead(() => read('ListActivity', { target: { type, id: id! }, limit }), id ? [type, id, limit] : null, { fallback: [] });
  const updates = useValue(store.updates);
  const { live, saved, runs } = useMemo(() => {
    const matches = (u: UpdateItem) => u.target.type === type && u.target.id === id;
    const live = updates.filter(matches);
    const saved = (older.value ?? []).filter(matches);
    return { live, saved, runs: newest(live, saved) };
  }, [type, id, updates, older.value]);
  return { type, older, live, saved, runs, read: older.value !== undefined };
}

export type TargetRuns = ReturnType<typeof useTargetRuns>;

const PER_STACK = 20;
const STACKS_PER_READ = 500 / PER_STACK;

/** Preserve each stack's history within Core's 500-row response limit. */
async function stackRuns(ids: string[]) {
  const batches = [];
  for (let i = 0; i < ids.length; i += STACKS_PER_READ) {
    const targets = ids.slice(i, i + STACKS_PER_READ).map((id) => ({ type: 'App' as const, id }));
    batches.push(read('ListActivity', { targets, per_target: PER_STACK, limit: targets.length * PER_STACK }));
  }
  return (await Promise.all(batches)).flat();
}

export function useSwarmRuns(swarm: TargetRuns, stackIds: string[]) {
  const stacks = useRead(() => stackRuns(stackIds), stackIds.length ? stackIds : null, { fallback: [] });
  const updates = useValue(store.updates);
  const runs = useMemo(() => {
    const ids = new Set(stackIds);
    const matches = (u: UpdateItem) => u.target.type === 'App' && ids.has(u.target.id);
    return newest([...swarm.live, ...updates.filter(matches)], [...swarm.saved.slice(0, 50), ...(stacks.value ?? []).filter(matches)]);
  }, [swarm.live, swarm.saved, stackIds, updates, stacks.value]);
  return { runs, read: swarm.read && (!stackIds.length || stacks.value !== undefined) };
}
