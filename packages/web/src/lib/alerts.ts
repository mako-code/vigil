import type { Alert as AlertEvent } from '@vigil/shared';
import type { Reads } from '@vigil/shared/api-calls';
import { signal } from './signal.ts';
import { initialSnapshot, snapshot } from './snapshot.ts';

/** an alert level's place, worst first: Critical, Warning, then the rest */
export const levelRank = (l: string) => (l === 'Critical' ? 0 : l === 'Warning' ? 1 : 2);

type Params = Reads['ListAlerts']['params'];
export type AlertItem = Reads['ListAlerts']['result'][number];
export type AlertFilter = NonNullable<Params['query']>;
export const alertTargetName = (a: AlertItem) => a.target_name ?? (typeof a.data.name === 'string' ? a.data.name : undefined);
type FetchPage = (params: Params) => Promise<AlertItem[]>;
const MAX_PAGE = 500;

/** The extra row distinguishes a full last page from a page followed by more. */
export async function alertWindow(fetch: FetchPage, query: AlertFilter, current: () => boolean, take = Infinity, after?: AlertItem) {
  const items: AlertItem[] = [];
  let cursor = after;
  while (items.length <= take) {
    const limit = Math.min(MAX_PAGE, take + 1 - items.length);
    const page = await fetch({ query, limit, ...(cursor && { before: cursor.ts, before_id: cursor.id }) });
    if (!current()) return;
    items.push(...page);
    if (page.length < limit) break;
    cursor = page.at(-1);
  }
  const more = items.length > take;
  if (more) items.pop();
  return { items, more };
}

function merge(items: AlertItem[], changes: Map<string, AlertItem | null>) {
  if (!changes.size) return items;
  const kept = items.filter((a) => !changes.has(a.id));
  for (const a of changes.values()) if (a) kept.push(a);
  return kept.sort((a, b) => b.ts - a.ts || b.id.localeCompare(a.id));
}

/** A snapshot can span several reads. Live changes win even when the first response arrives last. */
export function createOpenAlerts(fetch: FetchPage) {
  const alerts = signal<AlertItem[]>([]);
  const status = snapshot();
  let pending: Map<string, AlertItem | null> | undefined;
  function reset() {
    pending = undefined;
    alerts.set([]);
    status.set(initialSnapshot);
  }
  async function refresh() {
    const changes = new Map<string, AlertItem | null>();
    pending = changes;
    try {
      const result = await alertWindow(fetch, { resolved: false }, () => pending === changes);
      if (result && pending === changes) {
        alerts.set(merge(result.items, changes));
        status.set({ at: Date.now(), error: null });
      }
    } catch (e) {
      if (pending === changes) status.set({ at: status().at, error: e });
    } finally {
      if (pending === changes) pending = undefined;
    }
  }

  function update(a: AlertEvent | AlertItem) {
    const next = a.resolved ? null : 'words' in a ? a : undefined;
    if (next === undefined) {
      // an alert without its words: they come with a read
      void refresh();
      return;
    }
    pending?.set(a.id, next);
    const items = alerts();
    if (!next && !items.some((item) => item.id === a.id)) return;
    alerts.set(merge(items, new Map([[a.id, next]])));
  }
  return { alerts, status, refresh, update, reset };
}
