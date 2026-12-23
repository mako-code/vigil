/**
 * What a list page goes on with under its card: the latest runs on the type (the run rows, arriving live), its open
 * alerts, and what the type has coming (workflows' next runs, blueprints' changes waiting, notification channels'
 * latest sends), the runs beside the rest.
 *
 *   RunRow       one run as a link to its page: its mark, what ran on what, who and how long, when
 *   AlertRow     one open alert: what happened, where and for how long
 *   OpenAlerts   the open alerts on some resources, worst first
 */
import type { ReactNode } from 'react';
import type { ResourceType } from '@vigil/shared';
import { Button } from '@/etro/ui/button';
import { Sparkline } from '@/etro/ui/sparkline';
import { cn } from '@/etro/lib/utils';
import { read } from '../lib/api';
import { useRead } from '../lib/reads';
import { store, type ListItem, type UpdateItem } from '../lib/store';
import { useValue } from '../lib/signal';
import { A } from '../lib/router';
import { SLUG } from '../lib/paths';
import { ago, dateTime, duration, tick } from '../lib/format';
import { runOutcome, runState } from '../lib/runs';
import { runLine } from '../lib/run-words';
import { scheduleWords, zoneOf } from '../lib/schedule-words';
import { ALERT_WORDS } from '../lib/alert-words';
import { alertSaid } from '../lib/alert-said';
import { opWords } from '../lib/format';
import type { Run } from '../lib/list-data';
import { Columns, Section } from './page';
import { StateMark } from './StateMark';
import type { ListData } from './ListCells';
import { t, Msg, locale } from '../i18n';
import { levelRank } from '../lib/alerts';

const Quiet = ({ children }: { children: ReactNode }) => <p className="text-ui text-muted-foreground">{children}</p>;
/** a section's way to where all of them are: a quiet link at its head */
const AllLink = ({ href, children }: { href: string; children: ReactNode }) => (
  <Button variant="ghost" size="xs" nativeButton={false} render={<A href={href} morph={false} />}>
    {children}
  </Button>
);
const Rows = ({ label, children }: { label?: string; children: ReactNode }) => (
  <div role="list" aria-label={label} className="-mx-2 grid">
    {children}
  </div>
);

/** One run as a link to the run's page: its mark, what ran (and `on` what), who and how long, when it ran. */
export function RunRow({ u, on }: { u: Run & { operator?: string }; on?: string }) {
  useValue(tick);
  const line = runLine(u);
  return (
    <A
      href={`/activity/${u.id}`}
      morph={false}
      role="listitem"
      data-key={u.id}
      data-out={runOutcome(u)}
      className="flex min-w-0 items-center gap-3 rounded-md px-2 py-2 outline-none hover:bg-accent focus-visible:focus-ring-inset"
    >
      <StateMark state={runState(u)} bare className="shrink-0" />
      <span className="grid min-w-0 flex-1">
        <span className="truncate text-ui text-foreground">
          {on ? (
            <Msg
              k="parts.runOnName"
              values={{ opWords: opWords(u.operation), name: on, on: (inner) => <span className="text-muted-foreground">{inner}</span> }}
            />
          ) : (
            opWords(u.operation)
          )}
        </span>
        {line ? <span className="truncate text-meta text-muted-foreground">{line}</span> : null}
      </span>
      <span className="shrink-0 text-meta text-muted-foreground tabular-nums" title={dateTime(u.start_ts)}>
        {u.status !== 'Complete' ? t('parts.now') : ago(u.start_ts)}
      </span>
    </A>
  );
}

/** One open alert as a row (a press opens the alerts): what happened, then where and for how long. */
export function AlertRow({ alert: a, here }: { alert: any; here?: boolean }) {
  useValue(tick);
  return (
    <A
      href="/alerts"
      morph={false}
      role="listitem"
      data-key={a.id}
      className="flex min-w-0 items-center gap-3 rounded-md px-2 py-2 outline-none hover:bg-accent focus-visible:focus-ring-inset"
    >
      <StateMark state={a.level === 'Critical' ? 'Failed' : 'Unhealthy'} bare className="shrink-0" />
      <span className="grid min-w-0 flex-1">
        <span className="truncate text-ui text-foreground">{alertSaid(a, (x) => ALERT_WORDS[x]).title}</span>
        <span className="truncate text-meta text-muted-foreground">
          {[here ? '' : a.target_name, a.ts ? duration(Date.now() - a.ts) : ''].filter(Boolean).join(' · ')}
        </span>
      </span>
    </A>
  );
}

/** The open alerts on these resources, worst first (only those, nothing when there are none). */
export function OpenAlerts({ ids, title }: { ids: string[]; title?: string }) {
  const alerts = useValue(store.alerts);
  const own = alerts
    .filter((a) => ids.includes(a.target?.id))
    .sort((x, y) => levelRank(x.level) - levelRank(y.level) || (y.ts ?? 0) - (x.ts ?? 0));
  return (
    <Section
      title={title ?? t('parts.openAlerts')}
      description={own.length ? <span className="tabular-nums">{own.length}</span> : undefined}
      actions={<AllLink href="/alerts">{t('parts.allAlerts')}</AllLink>}
    >
      {own.length ? (
        <Rows label={title ?? t('parts.openAlerts')}>
          {own.map((a) => (
            <AlertRow key={a.id} alert={a} />
          ))}
        </Rows>
      ) : (
        <Quiet>{t('parts.noneOpen')}</Quiet>
      )}
    </Section>
  );
}

export function LatestRuns({ type, data }: { type: ResourceType; data: ListData }) {
  const lists = useValue(store.lists);
  const runs = data.activity.recent;
  const a = data.activity.data;
  if (!runs.length && data.activity.failed) return null;
  const facts = a ? (
    <span className="tabular-nums">
      {a.counts.ok + a.counts.failed + (a.counts.cancelled ?? 0)} {t('parts.in24Hours')}
      {a.counts.failed ? (
        <>
          {', '}
          <A href={`/activity?show=failed&type=${type}`} morph={false} className="text-destructive-text underline underline-offset-4">
            {t('parts.failedFailed2', { failed: a.counts.failed })}
          </A>
        </>
      ) : null}
    </span>
  ) : undefined;
  return (
    <Section
      title={t('parts.latestRuns')}
      // nothing run yet is said in the heading's line: no box holding one line
      description={runs.length ? facts : data.activity.loading ? t('parts.reading') : t('parts.nothingHasRunOnTolowercase', { type })}
      actions={<AllLink href="/activity">{t('parts.allRuns')}</AllLink>}
    >
      {runs.length ? (
        <Rows label={t('parts.latestRunsOnTolowercase', { type })}>
          {runs.map((r) => (
            <RunRow key={r.id} u={r} on={lists[type].find((x) => x.id === r.target_id)?.name ?? r.target_name ?? ''} />
          ))}
        </Rows>
      ) : null}
    </Section>
  );
}

/** workflows: their next runs, soonest first */
function ComingUp({ type, items }: { type: ResourceType; items: ListItem[] }) {
  useValue(tick);
  const next = items
    .filter((r) => r.info.next_run && r.info.next_run > Date.now() - 60_000)
    .sort((a, b) => a.info.next_run - b.info.next_run)
    .slice(0, 6);
  return (
    <Section
      title={t('parts.comingUp')}
      description={next.length ? t('parts.nScheduled', { n: items.filter((r) => r.info.next_run).length }) : undefined}
      actions={<AllLink href="/workflows?tab=schedules">{t('parts.schedules')}</AllLink>}
    >
      {next.length ? (
        <Rows>
          {next.map((r) => (
            <A
              key={r.id}
              href={`/${SLUG[type]}/${r.id}`}
              morph={false}
              role="listitem"
              className="flex min-w-0 items-center gap-3 rounded-md px-2 py-2 outline-none hover:bg-accent focus-visible:focus-ring-inset"
            >
              {/* when it runs next beside its name, its schedule in the words the Schedules page uses */}
              <span className="grid min-w-0 flex-1">
                <span className="flex min-w-0 items-baseline gap-2 text-ui">
                  <span className="truncate text-foreground">{r.name}</span>
                  <span className="shrink-0 text-muted-foreground tabular-nums">{ago(r.info.next_run)}</span>
                </span>
                <span className="truncate text-meta text-muted-foreground">
                  {scheduleWords(r.info.schedule_format, r.info.schedule, zoneOf(r.info.schedule_timezone), r.info.next_run)}
                </span>
              </span>
              {/* its state, its mark and its word, at the row's end */}
              <StateMark state={r.state} type={type} className="shrink-0" />
            </A>
          ))}
        </Rows>
      ) : (
        <Quiet>{t('parts.nothingIsScheduledASchedule')}</Quiet>
      )}
    </Section>
  );
}

/** blueprints: what each would change when it is applied (one that cannot read its files has no plan: its row says
 * so, beside its Failed state) */
function Waiting({ items }: { items: ListItem[] }) {
  const pending = items.filter((r) => r.info.pending && !r.info.plan_error);
  return (
    <Section
      title={t('parts.waitingToApply')}
      description={pending.length ? <span className="tabular-nums">{pending.length}</span> : undefined}
    >
      {pending.length ? (
        <Rows>
          {pending.map((r) => (
            <A
              key={r.id}
              href={`/blueprints/${r.id}`}
              morph={false}
              role="listitem"
              className="flex min-w-0 items-center gap-3 rounded-md px-2 py-2 outline-none hover:bg-accent focus-visible:focus-ring-inset"
            >
              <span className="grid min-w-0 flex-1">
                <span className="flex min-w-0 items-baseline gap-2 text-ui">
                  <span className="truncate text-foreground">{r.name}</span>
                  <span className="shrink-0 text-muted-foreground">
                    {r.info.last_synced_at ? t('parts.syncedAgo', { ago: ago(r.info.last_synced_at) }) : t('parts.neverSynced')}
                  </span>
                </span>
                <span className="truncate text-meta text-muted-foreground">
                  {[
                    r.info.creates && t('parts.createsToAdd', { creates: r.info.creates }),
                    r.info.updates && t('parts.updatesToChange', { updates: r.info.updates }),
                    r.info.deletes && t('parts.deletesToRemove', { deletes: r.info.deletes }),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </span>
              <StateMark state={r.state} className="shrink-0" />
            </A>
          ))}
        </Rows>
      ) : (
        <Quiet>{t('parts.everySyncIsInStep')}</Quiet>
      )}
    </Section>
  );
}

/** notification channels' latest sends (the Notifications settings page shows them too) */
export function LatestSends({ data }: { data: Pick<ListData, 'activity'> }) {
  useValue(tick);
  const lists = useValue(store.lists);
  const sends = data.activity.data?.recent_deliveries ?? [];
  const c = data.activity.data?.delivery_counts;
  return (
    <Section
      title={t('parts.latestSends')}
      description={
        c ? (
          <span className="tabular-nums">
            {c.sent + c.failed} {t('parts.in24Hours')}
            {c.failed ? <span className="text-destructive-text"> {t('parts.failedFailed3', { failed: c.failed })}</span> : null}
          </span>
        ) : undefined
      }
      actions={<AllLink href="/alerts">{t('parts.alerts')}</AllLink>}
    >
      {sends.length ? (
        <Rows label={t('parts.latestSends')}>
          {sends.map((d) => (
            <A
              key={d.id}
              href={`/alerts/channels/${d.alerter_id}`}
              morph={false}
              role="listitem"
              // a row on a wide window, its columns in line with the others' (each row is a grid of its own, so the time has one width); three short lines on a phone (what and when, the channel, how it went), never five
              // columns cut to a few letters each
              className={cn(
                'grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 rounded-md px-2 py-2 text-ui outline-none hover:bg-accent focus-visible:focus-ring-inset',
                'sm:grid-cols-[auto_minmax(0,1.4fr)_minmax(0,0.8fr)_minmax(0,1fr)_7.5rem] sm:gap-3',
              )}
            >
              <StateMark state={d.ok ? 'Ok' : 'Failed'} bare className="row-span-3 self-start sm:row-span-1 sm:self-center" />
              {/* what it was about in the reader's words (the title as it was sent is in the channel's language) */}
              <span className="truncate">
                {(d.alert_type && ALERT_WORDS[d.alert_type]) || d.title || t('parts.alert')}
                {d.target_name ? <span className="text-muted-foreground"> · {d.target_name}</span> : null}
              </span>
              <span className="col-span-2 col-start-2 row-start-2 truncate text-meta text-muted-foreground sm:col-span-1 sm:col-start-auto sm:row-start-auto sm:text-ui sm:text-foreground">
                {lists.NotificationChannel.find((x) => x.id === d.alerter_id)?.name ?? '—'}
              </span>
              <span
                className={cn(
                  'col-span-2 col-start-2 row-start-3 truncate text-meta sm:col-span-1 sm:col-start-auto sm:row-start-auto sm:text-ui',
                  d.ok ? 'text-muted-foreground' : 'text-destructive-text',
                )}
                title={d.error}
                lang={d.ok || !d.error ? undefined : 'en'}
              >
                {d.ok ? t('parts.sentInDuration', { duration: duration(d.ms) }) : (d.error ?? t('parts.failed2'))}
              </span>
              <span className="col-start-3 row-start-1 text-right whitespace-nowrap text-muted-foreground tabular-nums sm:col-start-auto sm:row-start-auto">
                {ago(d.ts)}
              </span>
            </A>
          ))}
        </Rows>
      ) : (
        <Quiet>{t('parts.nothingSentInTheLast')}</Quiet>
      )}
    </Section>
  );
}

/** every build Core ran, the last 30 days: how many a day and how long they took (Core-wide); only once something was built */
function BuildMonth() {
  const stats = useRead(() => read('GetBuildStats', {}), []).value;
  if (!stats?.total_count) return null;
  const took = (h: number) => (h * 60 >= 2 ? `${Math.round(h * 60)} ${t('when.m')}` : `${Math.round(h * 3600)} ${t('when.s')}`);
  return (
    <Section
      title={t('parts.everyBuildTheLast30')}
      description={t('parts.tTookOfBuilding', { t: t('count.build', { n: stats.total_count }), took: took(stats.total_time) })}
    >
      <div className="grid gap-4">
        <div className="grid gap-1">
          <span className="text-meta text-muted-foreground">{t('parts.buildsADay')}</span>
          <Sparkline
            data={stats.days.map((d) => d.count)}
            variant="bar"
            height={40}
            label={t('parts.buildsADayTheLast')}
            locale={locale()}
          />
        </div>
        <div className="grid gap-1">
          <span className="text-meta text-muted-foreground">{t('parts.buildTimeADay')}</span>
          <Sparkline data={stats.days.map((d) => d.time)} variant="bar" height={40} label={t('parts.buildTimeADayThe')} locale={locale()} />
        </div>
      </div>
    </Section>
  );
}

/** What a list comes to, after the list: its latest runs (a channel's latest sends, the builds of the month) in the
 * main column, and beside them what wants a look or comes next: its open alerts (only when there are any),
 * workflows' next runs, blueprints' changes waiting. One column when there is nothing for the side. */
export function ListBelow({ type, items, data }: { type: ResourceType; items: ListItem[]; data: ListData }) {
  const all = useValue(store.alerts);
  const ids = items.map((r) => r.id);
  const alerts = all.some((a) => ids.includes(a.target?.id));
  const main =
    type === 'NotificationChannel' ? (
      <LatestSends data={data} />
    ) : (
      <>
        <LatestRuns type={type} data={data} />
        {type === 'Build' ? <BuildMonth /> : null}
      </>
    );
  const side =
    alerts || type === 'Workflow' || type === 'Blueprint' ? (
      <>
        {alerts ? <OpenAlerts ids={ids} title={t('parts.openAlertsOnTolowercase', { type })} /> : null}
        {type === 'Workflow' ? <ComingUp type={type} items={items} /> : null}
        {type === 'Blueprint' ? <Waiting items={items} /> : null}
      </>
    ) : undefined;
  return <Columns main={main} side={side} />;
}

/** what UpdateItem gives a run row (the fleet's latest runs pass the store's updates) */
export const runOfUpdate = (u: UpdateItem): Run & { operator?: string } => ({
  id: u.id,
  operation: u.operation,
  start_ts: u.start_ts,
  end_ts: u.end_ts,
  success: u.success,
  cancelled: u.cancelled,
  status: u.status,
  operator_name: u.operator_name,
  operator: u.operator,
  target_id: u.target.id,
  target_name: u.target_name,
});
