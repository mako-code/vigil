/**
 * What the app knows, kept live: every resource list (a row patched from the socket, so a page that shows it changes in
 * place rather than reloading), the recent updates and the ones running now, each server's latest stats with a short
 * history for sparklines, busy flags, tags, open alerts, and the signed-in user.
 *
 * Each is a signal (lib/signal.ts): `store.user()` reads it anywhere, `useValue(store.user)` in a component that draws
 * again when it changes. A change replaces the value (a new list, a new row), never edits it in place.
 */
import { adoptUser } from '../i18n';
import { signal, useValue } from './signal';
import type { Reads } from '@vigil/shared/api-calls';
import type { ResourceListItem, ResourceType } from '@vigil/shared';
import { applyLogEvent, RESOURCE_PLURALS, RESOURCE_TYPES } from '@vigil/shared';
import { read, write, type CurrentUser } from './api';
import { keepLists, keepRows, rowsById } from './list-index';
import { createActivity } from './activity';
import { createUnseenActivity } from './unseen-activity';
import { createOpenAlerts } from './alerts';
import { earlyRead } from './early';
import { onLive, onReconnect } from './live';

export interface ListItem extends Omit<ResourceListItem, 'state' | 'info'> {
  state: string;
  info: Record<string, any>;
}

type ListRow<T extends ResourceType> = Reads['ListAllResources']['result'][T][number];
type Lists = { [T in ResourceType]: ListRow<T>[] };
export type UpdateItem = Reads['ListActivity']['result'][number];

type Reading = Reads['GetServerStatsHistory']['result'][number] & { uptime?: number; disks_unseen?: string[] };
export interface StatsPoint {
  ts: number;
  cpu: number;
  mem: number;
  rx: number;
  tx: number;
}

export const pointOf = (s: Reading): StatsPoint => ({
  ts: s.ts,
  cpu: s.cpu_perc,
  mem: s.mem_total_gb ? (s.mem_used_gb / s.mem_total_gb) * 100 : 0,
  rx: s.network_ingress_bps,
  tx: s.network_egress_bps,
});

const EMPTY = Object.fromEntries(RESOURCE_TYPES.map((t) => [t, []])) as unknown as Lists;
type Stats = Record<string, { latest?: Reading; history: StatsPoint[]; past?: StatsPoint[] }>;

export const store = (() => {
  const lists = signal<Lists>(EMPTY);
  const setList = <T extends ResourceType>(t: T, items: Lists[T]) =>
    lists.set((all) => {
      const next = keepRows<ListRow<T>>(all[t], items);
      return next === all[t] ? all : { ...all, [t]: next };
    });
  const loaded = signal(false);
  const activity = createActivity((id) => read('GetRun', { id }));
  const { updates, running } = activity;
  const stats = signal<Stats>({});
  const busy = signal<Record<string, Record<string, boolean>>>({});
  const tags = signal<{ id: string; name: string; color: string }[]>([]);
  const open = createOpenAlerts((params) => earlyRead('ListAlerts', params, () => read('ListAlerts', params)));
  const { alerts } = open;
  const user = signal<CurrentUser | null>(null);
  const badge = createUnseenActivity(
    () => read('GetUnseenActivityCount'),
    () => write('SetLastSeenActivity', {}),
  );
  const setUser = (u: CurrentUser | null) => {
    if (user()?.id !== u?.id) open.reset();
    user.set(u);
    adoptUser(u);
    badge.reset(u);
  };
  const patchUser = (id: string, patch: Partial<Pick<CurrentUser, 'username' | 'super_admin'>>) => {
    user.set((current) => (current?.id === id ? { ...current, ...patch } : current));
  };
  const containersTick = signal(0);
  let containersSoon: ReturnType<typeof setTimeout> | null = null;
  const core = signal<Reads['GetCoreInfo']['result'] | null>(null);

  // when the lists were last read, and whether the last read failed (a list then says how old its rows are)
  const listsAt = signal(0);
  const listsFailed = signal(false);
  const refreshType = async (t: ResourceType) => {
    try {
      const items = await read(`List${RESOURCE_PLURALS[t]}`, { query: { templates: 'Include' } });
      setList(t, items);
      listsAt.set(Date.now());
      listsFailed.set(false);
    } catch {
      listsFailed.set(true);
    }
  };
  // all at once. The first time, each read's answer is the one public/boot.js asked for as the page loaded
  // (lib/early.ts): the window's first frame has them; every later read asks anew
  const refreshAll = async () => {
    void activity.refresh(earlyRead('ListActivity', { limit: 60 }, () => read('ListActivity', { limit: 60 }))).catch(() => {});
    earlyRead('ListTags', {}, () => read('ListTags'))
      .then((x) => tags.set(x))
      .catch(() => {});
    void open.refresh();
    earlyRead('GetCoreInfo', {}, () => read('GetCoreInfo'))
      .then((c) => core.set(c))
      .catch(() => {});
    try {
      const all = await earlyRead('ListAllResources', {}, () => read('ListAllResources'));
      lists.set((was) => keepLists(was, all));
      loaded.set(true);
      listsAt.set(Date.now());
      listsFailed.set(false);
    } catch {
      listsFailed.set(true);
    }
  };

  const pending = new Set<ResourceType>();
  let flush: ReturnType<typeof setTimeout> | null = null;
  const later = (t: ResourceType) => {
    pending.add(t);
    if (flush) return;
    flush = setTimeout(() => {
      flush = null;
      const ts = [...pending];
      pending.clear();
      for (const x of ts) void refreshType(x);
    }, 150);
  };

  onLive((e) => {
    switch (e.type) {
      case 'resource': {
        const t = e.target.type as ResourceType;
        if (!RESOURCE_TYPES.includes(t)) return;
        if (e.created || e.deleted) return later(t);
        const i = lists()[t].findIndex((x) => x.id === e.target.id);
        if (i < 0) return later(t);
        lists.set((all) => {
          const row = { ...all[t][i]! };
          if (e.state) row.state = e.state as typeof row.state;
          if (e.info) row.info = { ...row.info, ...e.info };
          // a rename or a meta write says what changed
          if (e.meta) for (const [k, v] of Object.entries(e.meta)) if (v !== undefined) (row as unknown as Record<string, unknown>)[k] = v;
          const list = [...all[t]];
          list[i] = row;
          return { ...all, [t]: list };
        });
        return;
      }
      case 'action_state':
        busy.set((b) => ({ ...b, [`${e.target.type}:${e.target.id}`]: e.busy }));
        return;
      case 'run': {
        const u = e.run;
        activity.receive(u);
        // a saved config is the resource's last change (Core's resource event for it says only the state): lists
        // sorted by last change move it up as it lands
        const rt = u.target.type as ResourceType;
        // a run that ended changed what its resource is (Destroy, Stop, Deploy): its list item (state, facts) is read
        // again at once, rather than when the next poll says so
        if (u.status === 'Complete' && RESOURCE_TYPES.includes(rt) && !u.operation.startsWith('Update')) later(rt);
        if (u.status === 'Complete' && u.success && u.operation === `Update${rt}` && RESOURCE_TYPES.includes(rt)) {
          lists.set((all) => {
            const j = all[rt].findIndex((x) => x.id === u.target.id);
            if (j < 0 || (all[rt][j]!.updated_at ?? 0) >= u.start_ts) return all;
            const list = [...all[rt]];
            list[j] = { ...list[j]!, updated_at: u.start_ts };
            return { ...all, [rt]: list };
          });
        }
        badge.receive(u);
        return;
      }
      case 'update_log': {
        const run = running()[e.id];
        if (!run || run.status === 'Complete') return;
        const logs = applyLogEvent(run.logs, e);
        if (logs === run.logs) return;
        running.set((r) => ({ ...r, [e.id]: { ...run, logs } }));
        return;
      }
      case 'server_stats': {
        const st = e.stats;
        stats.set((all) => {
          const cur = all[e.server_id];
          return { ...all, [e.server_id]: { ...cur, latest: st, history: [...(cur?.history ?? []), pointOf(st)].slice(-120) } };
        });
        return;
      }
      case 'containers':
        // the monitor polls every server at once: their changes arrive together and are read again once (perf: a
        // page that reads containers read them once per server that changed)
        containersSoon ??= setTimeout(() => {
          containersSoon = null;
          containersTick.set((n) => n + 1);
        }, 300);
        return;
      case 'alert':
        open.update(e.alert);
        return;
    }
  });
  onReconnect(() => {
    void refreshAll();
    void badge.refresh();
  });

  // a server's last minutes from Core's kept stats (one every 15 s), kept beside the live points (`past`): a line
  // that lays them before the live ones (pastAndLive) shows its past the moment a page draws it instead of starting
  // flat. Read once per server; a failed read may be tried again.
  const seeded = new Set<string>();
  const seedStats = async (id: string, minutes = 10) => {
    if (seeded.has(id)) return;
    seeded.add(id);
    try {
      const rows = await read('GetServerStatsHistory', { server: id, since: Date.now() - minutes * 60_000, points: 240 });
      stats.set((all) => {
        const cur = all[id];
        return { ...all, [id]: { ...cur, history: cur?.history ?? [], latest: cur?.latest ?? rows.at(-1), past: rows.map(pointOf) } };
      });
    } catch {
      seeded.delete(id);
    }
  };
  const pastAndLive = (id: string): StatsPoint[] => {
    const s = stats()[id];
    const live = s?.history ?? [];
    const first = live[0]?.ts ?? Infinity;
    return [...(s?.past ?? []).filter((p) => p.ts < first), ...live];
  };

  return {
    lists,
    loaded,
    updates,
    running,
    activeRuns: activity.active,
    runOutcome: activity.outcome,
    finished: activity.finished,
    oldestRead: activity.oldestRead,
    runDetail: activity.detail,
    stats,
    busy,
    tags,
    alerts,
    alertsRead: open.status,
    refreshAlerts: open.refresh,
    user,
    setUser,
    patchUser,
    unseen: badge.count,
    lastActivityView: badge.since,
    markUpdatesSeen: badge.mark,
    containersTick,
    core,
    refreshAll,
    refreshType,
    /** the last read of the lists failed: when they were last read (0: never); else null */
    listsStale: () => (listsFailed() ? listsAt() : null),
    listsFailed,
    seedStats,
    pastAndLive,
    find: <T extends ResourceType>(t: T, idOrName: string): ListRow<T> | undefined =>
      lists()[t].find((x) => x.id === idOrName || x.name === idOrName),
    nameOf: (t: string, id: string) =>
      RESOURCE_TYPES.includes(t as ResourceType) ? rowsById(lists()[t as ResourceType]).get(id)?.name : undefined,
    busyOf: (t: string, id: string) => busy()[`${t}:${id}`] ?? NONE,
  };
})();
const NONE: Record<string, boolean> = {};

/** One type's list, in a component that draws again when it changes. */
export const useList = <T extends ResourceType>(t: T): ListRow<T>[] => useValue(store.lists)[t];
/** The level behind a dashboard or alert action, from the same live list as its target. */
export function useListLevel() {
  const user = useUser();
  const lists = useValue(store.lists);
  return (type?: string, id?: string) => {
    if (user?.admin || user?.super_admin) return 'Manage';
    if (!type || !id || !Object.hasOwn(lists, type)) return 'None';
    return rowsById(lists[type as ResourceType]).get(id)?.permission_level ?? 'None';
  };
}
/** The signed-in person (null: nobody), in a component. */
export const useUser = () => useValue(store.user);
/** What is running on a resource right now (`{ Deploy: true }`), in a component. */
export const useBusy = (t: string, id: string): Record<string, boolean> => useValue(store.busy)[`${t}:${id}`] ?? NONE;

/** Whether Core lets the signed-in person make a thing of this type (`/auth/me` may_create): an offer to make one (the
 * sidebar's "Deploy an app", a list's New, the dashboard's first step, the search's Create commands) shows only then. */
export const mayCreate = (t: ResourceType) => store.user()?.may_create?.includes(t) ?? false;
