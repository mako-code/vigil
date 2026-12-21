/** The record of every run and change (Activity): what ran, what runs now, and what a person has not seen yet. */
import type { ResourceTarget, ResourceType } from '@vigil/shared';
import { read, write, runningFor } from '../api.ts';
import { can } from '../permissions.ts';
import { getUpdate, listUpdates, unseenActivity, updateActivity, updateCounts, updateVisibleTo } from '../updates.ts';
import { HttpError, updateStored, storedData } from '../users.ts';
import { limitedKey } from '../key-scope.ts';

export function registerActivity() {
  // ---------------------------------------------------------------- updates
  read(
    'ListActivity',
    (
      p: {
        target?: ResourceTarget;
        /** Only these targets. An empty list selects none. */
        targets?: ResourceTarget[];
        /** Maximum rows for each target, within the overall limit. */
        per_target?: number;
        types?: string[];
        operation?: string;
        operations?: string[];
        operations_containing?: string[];
        /** Literal text in the operation, target name or operator name. */
        q?: string;
        /** Also match operations whose translated labels contain q. */
        q_operations?: string[];
        complete?: boolean;
        operator?: string;
        before?: number;
        /** ID of the last row, to continue within the same millisecond. */
        before_id?: string;
        limit?: number;
        outcome?: 'failed' | 'running';
        mentions?: string;
      },
      ctx,
    ) => listUpdates({ ...p, allowed: updateVisibleTo(ctx.user) }),
  );
  // the Activity page's counts: a window's runs and changes apart, failed and running, per kind, as this person may see them
  read('GetActivityCounts', (p: { from?: number; to?: number }, ctx) => updateCounts(ctx.user, { from: p.from, to: p.to }));
  // the dashboard's pulse: runs per slice of the last hours, fine and failed, as this person may see them
  read('GetActivityTimeline', (p: { hours?: number; buckets?: number }, ctx) =>
    updateActivity(ctx.user, { hours: p.hours, buckets: p.buckets }),
  );
  read('GetRun', (p: { id: string }, ctx) => {
    const u = getUpdate(p.id);
    if (!u) throw new HttpError(404, { code: 'err.misc.noSuchRun' });
    // a run its person started is a limited API key's to read only inside the key (or on Core itself: what
    // the key started for several at once); elsewhere the key reads what it may View, like any other run
    const mine = u.operator === ctx.user.id && (!limitedKey(ctx.user) || u.target.type === 'System');
    if (
      !ctx.user.admin &&
      !mine &&
      (u.target.type === 'System' || !can(ctx.user, { type: u.target.type as ResourceType, id: u.target.id }, 'View'))
    )
      throw new HttpError(403, { code: 'err.alerts.notYoursToRead' });
    return u;
  });
  read('ListRunning', (p: { target: ResourceTarget }, ctx) => {
    if (!ctx.user.admin && (p.target.type === 'System' || !can(ctx.user, { type: p.target.type as ResourceType, id: p.target.id }, 'View')))
      throw new HttpError(403, { code: 'err.alerts.notYoursToRead' });
    return runningFor(p.target);
  });
  // the updates badge counts from here (/auth/me answers last_activity_view and unseen_activity)
  write('SetLastSeenActivity', (_p, ctx) => {
    const last_activity_view = Date.now();
    updateStored(ctx.user.id, (d) => (d.last_activity_view = last_activity_view));
    return { ok: true, last_activity_view };
  });
  read('GetUnseenActivityCount', (_p, ctx) => {
    const last_activity_view = storedData(ctx.user.id).last_activity_view ?? 0;
    return unseenActivity(ctx.user, last_activity_view);
  });
}
