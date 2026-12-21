/** Activity and capacity below the server list. */
import { useEffect, useMemo } from 'react';
import type { ResourceType } from '@vigil/shared';
import { Button } from '@/etro/ui/button';
import { cn } from '@/etro/lib/utils';
import { read } from '../lib/api';
import { useRead } from '../lib/reads';
import { onLiveRefresh } from '../lib/live';
import { store, type ListItem as Item } from '../lib/store';
import { useValue } from '../lib/signal';
import { isRun } from '../lib/list-data';
import { A } from '../lib/router';
import { duration } from '../lib/format';
import { Section } from '../components/page';
import { AlertRow, RunRow, runOfUpdate } from '../components/ListBelow';
import { t, locale } from '../i18n';
import { levelRank } from '../lib/alerts';

/** what Vigil runs on servers: the runs that touch the fleet are on a server, or on what runs on one */
const FLEET_TARGETS = new Set(['Server', 'App', 'Sandbox', 'Swarm']);
const KINDS: ResourceType[] = ['App', 'Sandbox', 'Swarm'];
const AllLink = ({ href, children }: { href: string; children: string }) => (
  <Button variant="ghost" size="sm" nativeButton={false} render={<A href={href} morph={false} />}>
    {children}
  </Button>
);

/**
 * What the whole fleet comes to, after the servers' list and its figures, the most relevant first: the open alerts on
 * servers and what runs on them (only when there are any), the runs of the last seven days by day (each day a bar,
 * red where runs failed, today last), the latest runs on servers and what runs on them. Read when it shows, again
 * every minute and a moment after a run ends.
 */
export function FleetAround({ servers }: { servers: Item[] }) {
  const updates = useValue(store.updates);
  const lists = useValue(store.lists);
  const allAlerts = useValue(store.alerts);
  const { value: week, refetch: refreshWeek } = useRead(() => read('GetActivityTimeline', { hours: 168, buckets: 168 }), [], {
    pollMs: 60_000,
  });
  const { value: kept, refetch: refreshLatest } = useRead(() => read('ListActivity', { limit: 80 }), [], { pollMs: 60_000, fallback: [] });
  useEffect(() => {
    return onLiveRefresh(
      (e) => e.type === 'run' && e.run.status === 'Complete',
      () => {
        refreshWeek();
        refreshLatest();
      },
      1500,
    );
  }, [refreshWeek, refreshLatest]);
  // Core counts runs by the hour. The week starts at midnight six days ago.
  const days = useMemo(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const out = Array.from({ length: 7 }, (_, i) => {
      const d = new Date(today);
      d.setDate(today.getDate() - 6 + i);
      return {
        start: d.getTime(),
        ok: 0,
        failed: 0,
        today: i === 6,
        label: i === 6 ? t('fleet.today') : d.toLocaleDateString(locale(), { weekday: 'short' }),
        long: d.toLocaleDateString(locale(), { weekday: 'long', day: 'numeric', month: 'long' }),
      };
    });
    for (const b of week?.buckets ?? []) {
      const mid = b.ts + (week!.step_ms ?? 3_600_000) / 2;
      for (let i = 6; i >= 0; i--)
        if (mid >= out[i]!.start) {
          out[i]!.ok += b.ok;
          out[i]!.failed += b.failed;
          break;
        }
    }
    return out;
  }, [week]);
  const weekRuns = days.reduce((n, d) => n + d.ok + d.failed, 0);
  const weekFailed = days.reduce((n, d) => n + d.failed, 0);
  const most = Math.max(1, ...days.map((d) => d.ok + d.failed));
  // every update this page knows, newest first: the live ones (their copy wins) and Core's latest
  const runs = useMemo(() => {
    const seen = new Set(updates.map((u) => u.id));
    return [...updates, ...(kept ?? []).filter((u) => !seen.has(u.id))]
      .sort((a, b) => b.start_ts - a.start_ts)
      .filter((u) => isRun(u.operation) && FLEET_TARGETS.has(u.target.type))
      .slice(0, 4);
  }, [updates, kept]);
  // what runs on the servers, and their alerts with the servers' own
  const ids = new Set([...servers.map((s) => s.id), ...KINDS.flatMap((k) => lists[k].filter((x) => !x.template).map((x) => x.id))]);
  const alerts = allAlerts
    .filter((a) => ids.has(a.target?.id))
    .sort((x, y) => levelRank(x.level) - levelRank(y.level) || (y.ts ?? 0) - (x.ts ?? 0));
  return (
    <div className="grid gap-5">
      {alerts.length ? (
        <Section
          title={t('fleet.openAlerts')}
          description={t('fleet.alertscountOnServersAndWhat', { alertsCount: alerts.length })}
          actions={<AllLink href="/alerts">{t('fleet.allAlerts')}</AllLink>}
        >
          <div role="list" aria-label={t('fleet.openAlerts')} className="-mx-2 grid">
            {alerts.slice(0, 4).map((a) => (
              <AlertRow key={a.id} alert={a} />
            ))}
          </div>
        </Section>
      ) : null}
      <Section
        title={t('fleet.runsByDay')}
        description={
          week === undefined
            ? t('parts.reading')
            : weekRuns
              ? t('fleet.weekrunsIn7DaysV', {
                  weekRuns,
                  v: weekFailed ? t('fleet.weekfailedFailed', { weekFailed }) : t('fleet.noneFailed'),
                })
              : t('fleet.noneIn7Days')
        }
        actions={<AllLink href="/activity">{t('fleet.allRuns')}</AllLink>}
      >
        <div className="grid gap-3">
          {/* a bar a day once two days had runs: one day's bar beside six zeros says no more than the line above */}
          {days.filter((d) => d.ok + d.failed).length >= 2 ? (
            <div role="list" aria-label={t('fleet.runsByDayTheLast')} className="grid h-32 grid-cols-7 items-end gap-2">
              {days.map((d) => {
                const n = d.ok + d.failed;
                return (
                  <div
                    key={d.start}
                    role="listitem"
                    title={`${d.long}: ${t('count.run', { n })}${d.failed ? t('fleet.failedFailed', { failed: d.failed }) : ''}`}
                    className="grid h-full min-w-0 grid-rows-[auto_minmax(0,1fr)_auto] justify-items-center gap-1"
                  >
                    <span className="text-meta text-muted-foreground tabular-nums">{n}</span>
                    <span className="flex h-full w-full max-w-10 items-end">
                      <span
                        className={cn(
                          'flex w-full flex-col justify-end overflow-hidden rounded-sm',
                          n ? 'bg-muted-foreground/40' : 'h-0.5 bg-border',
                        )}
                        style={n ? { height: `${(n / most) * 100}%` } : undefined}
                      >
                        {d.failed ? <i className="block w-full bg-destructive" style={{ height: `${(d.failed / n) * 100}%` }} /> : null}
                      </span>
                    </span>
                    <span className={cn('text-meta', d.today ? 'font-medium text-foreground' : 'text-muted-foreground')}>{d.label}</span>
                  </div>
                );
              })}
            </div>
          ) : null}
          {week?.median_ms != null || week?.running ? (
            <p className="text-ui text-muted-foreground">
              {[
                week?.median_ms != null ? t('fleet.aRunUsuallyTakesDuration', { duration: duration(week.median_ms) }) : '',
                week?.running ? t('fleet.tGoingNow', { n: week.running }) : '',
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
          ) : null}
        </div>
      </Section>
      {runs.length ? (
        <Section
          title={t('fleet.latestRuns')}
          description={t('fleet.onServersAndWhatRuns')}
          actions={<AllLink href="/activity">{t('fleet.allRuns')}</AllLink>}
        >
          <div role="list" aria-label={t('fleet.latestRunsOnServersAnd')} className="-mx-2 grid">
            {runs.map((u) => (
              <RunRow key={u.id} u={runOfUpdate(u)} on={u.target_name} />
            ))}
          </div>
        </Section>
      ) : null}
    </div>
  );
}
