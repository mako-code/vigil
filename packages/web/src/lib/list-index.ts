import type { ListItem } from './store';

const indexes = new WeakMap<ListItem[], ReadonlyMap<string, ListItem>>();

/** A list is immutable. Its lookups can share an index until a live update replaces it. */
export function rowsById(rows: ListItem[]) {
  let index = indexes.get(rows);
  if (!index) {
    index = new Map(rows.map((item) => [item.id, item]));
    indexes.set(rows, index);
  }
  return index;
}

/** Preserve unchanged JSON rows and, when nothing moved or changed, the list itself. */
export function keepRows<T extends { id: string }>(was: T[], next: T[]): T[] {
  if (!was.length) return next.length ? next : was;
  let previous: Map<string, T> | undefined;
  let changed = was.length !== next.length;
  const items = next.map((row, i) => {
    let old: T | undefined = was[i];
    if (old?.id !== row.id) {
      changed = true;
      previous ??= new Map(was.map((item) => [item.id, item]));
      old = previous.get(row.id);
    }
    if (old && (old === row || JSON.stringify(old) === JSON.stringify(row))) return old;
    changed = true;
    return row;
  });
  return changed ? items : was;
}

/**
 * A list row as Core's live event about it says it is now. An event with `info` carries all the row's facts: one that
 * is no longer true (an error that passed, a server that answers) is left out of it, and goes.
 */
export function rowAfter<T extends { state: string; info: object }>(
  row: T,
  e: { state?: string; info?: Record<string, unknown>; meta?: Record<string, unknown> },
): T {
  const next = { ...row, ...(e.state ? { state: e.state } : {}), ...(e.info ? { info: e.info } : {}) } as T;
  // a rename or a meta write says what changed
  for (const [k, v] of Object.entries(e.meta ?? {})) if (v !== undefined) (next as Record<string, unknown>)[k] = v;
  return next;
}

/** Reconcile each kind against its previous rows. Preserve the store snapshot when every list is unchanged. */
export function keepLists<Rows extends Record<string, { id: string }>>(
  was: { [K in keyof Rows]: Rows[K][] },
  incoming: { [K in keyof Rows]: Rows[K][] },
) {
  const next = { ...was };
  let changed = false;
  for (const key in was) {
    next[key] = keepRows(was[key], incoming[key] ?? []);
    if (next[key] !== was[key]) changed = true;
  }
  return changed ? next : was;
}
