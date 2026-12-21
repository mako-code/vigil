import { UNSEEN_CAP, type Run } from '@vigil/shared';
import type { CurrentUser, ReadResult, WriteResult } from './api.ts';
import { signal } from './signal.ts';

interface ActivitySnapshot {
  owner: string;
  seen: number;
  through: number;
  base: number;
  live: Map<string, number>;
}

const limit = UNSEEN_CAP + 1;

/** Core counts through its own timestamp. Preserve later socket events across both refresh and mark-seen replies. */
export function createUnseenActivity(
  fetchCount: () => Promise<ReadResult<'GetUnseenActivityCount'>>,
  markSeen: () => Promise<WriteResult<'SetLastSeenActivity'>>,
) {
  const count = signal(0);
  let current: ActivitySnapshot | undefined;
  const publish = () => count.set(current ? Math.min(limit, current.base + current.live.size) : 0);

  function reset(user: Pick<CurrentUser, 'id' | 'last_activity_view' | 'unseen_activity_as_of' | 'unseen_activity'> | null) {
    current = user
      ? {
          owner: user.id,
          seen: user.last_activity_view ?? 0,
          through: user.unseen_activity_as_of ?? Date.now(),
          base: user.unseen_activity ?? 0,
          live: new Map(),
        }
      : undefined;
    publish();
  }

  function receive(run: Pick<Run, 'id' | 'operator' | 'start_ts'>) {
    if (!current || run.operator === current.owner || run.start_ts <= current.through) return;
    const { live } = current;
    if (live.has(run.id)) return;
    live.set(run.id, run.start_ts);
    // Only the newest 100 can affect a future count, even if a tab stays open for weeks.
    if (live.size > limit) {
      let oldest = run.id;
      for (const [id, at] of live) if (at < live.get(oldest)!) oldest = id;
      live.delete(oldest);
    }
    publish();
  }

  function merge(snapshot: ActivitySnapshot, seen: number, through: number, base: number) {
    if (current !== snapshot || seen < snapshot.seen || through < snapshot.through) return;
    snapshot.seen = seen;
    snapshot.through = through;
    snapshot.base = base;
    for (const [id, at] of snapshot.live) if (at <= through) snapshot.live.delete(id);
    publish();
  }

  async function refresh() {
    const snapshot = current;
    if (!snapshot) return;
    const started = Date.now();
    const result = await fetchCount().catch(() => null);
    if (result) merge(snapshot, result.last_activity_view, result.as_of ?? started, result.count);
  }

  async function mark() {
    const snapshot = current;
    if (!snapshot) return;
    const result = await markSeen().catch(() => null);
    if (result) merge(snapshot, result.last_activity_view, result.last_activity_view, 0);
  }

  return { count, since: () => current?.seen ?? 0, reset, receive, refresh, mark };
}
