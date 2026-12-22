/**
 * The fleet in figures, as one compact row of Etro's stat (about 96 px tall): apps (running, unhealthy, failing, not
 * running), servers (reachable of all; unreachable; disabled), containers (running, not running), the runs of the last
 * 24 hours (succeeded, failed, running; the typical run), and sandboxes when there are any (running, crashed, not
 * running). Each figure's name opens its list; each exception word (unhealthy, failing, unreachable, crashed, failed) is
 * a link to the list filtered to it (ResourceList's `?state=`, Activity's `?show=failed`). A state's colour always comes
 * with its word. On a phone the figures are a two by two of the number, its name and its exceptions, so the open
 * alerts start on the first screen.
 */
import { useEffect, type ReactNode } from 'react';
import { Stat, StatLabel, StatValue } from '@/etro/ui/stat';
import { cn } from '@/etro/lib/utils';
import { read } from '../../lib/api';
import { onLiveRefresh } from '../../lib/live';
import { useRead } from '../../lib/reads';
import { A } from '../../lib/router';
import { duration } from '../../lib/format';
import { useValue } from '../../lib/signal';
import { store, type ListItem } from '../../lib/store';
import { PLACE_ICON, TYPE_ICON, type Icon } from '../../lib/icons';
import { partOf, type Part } from './model';
import { FILTERS } from '../../components/ListBand';
import { t, locale } from '../../i18n';

interface FigurePart {
  n: number;
  tone: Part;
  label: string;
  /** the list filtered to it: an exception's link */
  href?: string;
  title?: string;
}

const DOT: Record<Part, string> = {
  live: 'bg-success',
  warn: 'bg-warning',
  fail: 'bg-destructive',
  off: 'bg-muted-foreground/45',
};
const INK: Record<Part, string> = {
  live: 'text-muted-foreground',
  warn: 'text-warning-text',
  fail: 'text-destructive-text',
  off: 'text-muted-foreground',
};

function Figure({
  label,
  icon: I,
  href,
  value,
  unit,
  parts,
  sub,
  kind,
  title,
}: {
  label: string;
  icon: Icon;
  href: string;
  /** what the name's link opens, when it says more than the name */
  title?: string;
  value: number | undefined;
  unit?: string;
  parts: FigurePart[];
  sub?: ReactNode;
  kind: string;
}) {
  const l = useValue(locale);
  const shown = parts.filter((p) => p.n > 0);
  return (
    <Stat data-stat={kind} className="min-w-0 gap-1 px-4 py-3">
      <StatLabel className="flex min-w-0 items-center gap-1.5 max-sm:min-h-10">
        <I aria-hidden="true" className="size-3.5 shrink-0" />
        <A
          href={href}
          title={title}
          className="min-w-0 whitespace-normal text-balance rounded-sm outline-none hover:text-foreground hover:underline focus-visible:focus-ring"
        >
          {label}
        </A>
      </StatLabel>
      {/* the number, and its parts beside it: two short lines sit in the number's height, a third runs below it, so
          every figure's number in the row stays on one line */}
      <div className="flex min-w-0 items-start gap-3">
        <span className="flex shrink-0 items-baseline gap-1.5">
          {value === undefined ? (
            <span className="text-display text-2xl text-muted-foreground" aria-hidden="true">
              –
            </span>
          ) : (
            <StatValue value={value} locale={l} className="text-2xl" />
          )}
          {unit ? <span className="text-ui text-muted-foreground">{unit}</span> : null}
        </span>
        {shown.length || sub ? (
          <p className="flex min-w-0 flex-wrap items-center gap-x-2.5 pt-0.5 text-meta leading-4">
            {shown.map((p) => (
              // the calm parts make way on a phone: what is wrong stays
              <span key={p.tone} data-part={p.tone} className={cn('inline-flex items-center gap-1', !p.href && 'max-sm:hidden')}>
                <span aria-hidden="true" className={cn('size-1.5 shrink-0 rounded-full', DOT[p.tone])} />
                {p.href ? (
                  <A
                    href={p.href}
                    title={p.title}
                    className={cn(
                      'rounded-sm font-medium underline-offset-2 outline-none hover:underline focus-visible:focus-ring',
                      INK[p.tone],
                    )}
                  >
                    {p.label}
                  </A>
                ) : (
                  <span className={INK[p.tone]}>{p.label}</span>
                )}
              </span>
            ))}
            {sub ? <span className="text-muted-foreground max-sm:hidden">{sub}</span> : null}
          </p>
        ) : null}
      </div>
    </Stat>
  );
}

/** the runs of the last day, read again 1.5 s after a run ends and every 5 minutes while the page is seen */
function useRunsToday() {
  const runs = useRead(() => read('GetActivityTimeline', { hours: 24, buckets: 24 }), [], { pollMs: 300_000 });
  useEffect(() => {
    return onLiveRefresh((e) => e.type === 'run' && e.run.status === 'Complete', runs.refetch, 1500);
  }, [runs.refetch]);
  return runs;
}

export function Figures({
  apps,
  servers,
  sandboxes,
  tags,
}: {
  apps: ListItem[];
  servers: ListItem[];
  sandboxes: ListItem[];
  tags: string[];
}) {
  const scoped = (href: string) =>
    tags.length ? `${href}${href.includes('?') ? '&' : '?'}tags=${tags.map(encodeURIComponent).join(',')}` : href;
  const global = (label: string) => (tags.length ? t('dashboard.globalFigure', { label }) : label);
  const fleet = useValue(store.lists).Server.filter((s) => !s.template);
  useValue(store.containersTick);
  const runs = useRunsToday();
  const r = runs.value;
  const count = (xs: ListItem[], p: Part) => xs.filter((x) => partOf(x.state) === p).length;
  const containers = fleet.reduce((n, s) => n + (s.info.containers ?? 0), 0);
  const containersUp = fleet.reduce((n, s) => n + (s.info.containers_running ?? 0), 0);
  const up = servers.filter((s) => s.state === 'Ok').length;
  const away = servers.filter(FILTERS.Server!.find((f) => f.key === 'away')!.match).length;
  const off = servers.filter((s) => s.state === 'Disabled').length;
  const crashed = sandboxes.filter(FILTERS.Sandbox!.find((f) => f.key === 'failed')!.match).length;
  const sandboxesUp = count(sandboxes, 'live');
  // The list groups failing and unhealthy apps under its one "unhealthy" chip.
  const unhealthy = apps.filter(FILTERS.App!.find((f) => f.key === 'unhealthy')!.match).length;
  const appParts: FigurePart[] = [
    { n: count(apps, 'live'), tone: 'live', label: t('dashboard.nRunning', { n: count(apps, 'live') }) },
    {
      n: unhealthy,
      tone: count(apps, 'fail') ? 'fail' : 'warn',
      label: t('dashboard.nUnhealthy', { n: unhealthy }),
      href: scoped('/apps?state=unhealthy'),
    },
    {
      n: apps.length - count(apps, 'live') - unhealthy,
      tone: 'off',
      label: t('dashboard.nNotRunning', { n: apps.length - count(apps, 'live') - unhealthy }),
    },
  ];
  return (
    <section
      aria-label={t('dashboard.theFleetInFigures')}
      data-page-part="1"
      className={cn('grid grid-cols-2 gap-3 sm:grid-cols-3', sandboxes.length ? 'lg:grid-cols-5' : 'lg:grid-cols-4')}
    >
      <Figure
        kind="apps"
        label={t('dashboard.apps')}
        icon={TYPE_ICON.App}
        href={scoped('/apps')}
        value={apps.length}
        parts={appParts}
        sub={apps.length ? undefined : tags.length ? t('dashboard.noMatchingApps') : t('dashboard.noneYet')}
      />
      <Figure
        kind="servers"
        label={t('dashboard.servers')}
        icon={TYPE_ICON.Server}
        href={scoped('/servers')}
        value={up}
        unit={t('dashboard.ofOf', { of: servers.length })}
        parts={[
          { n: up, tone: 'live', label: t('dashboard.nReachable', { n: up }) },
          { n: away, tone: 'warn', label: t('dashboard.nUnreachable', { n: away }), href: scoped('/servers?state=away') },
          { n: off, tone: 'off', label: t('dashboard.nDisabled', { n: off }) },
        ]}
      />
      <Figure
        kind="containers"
        label={global(t('dashboard.containers'))}
        icon={PLACE_ICON.containers!}
        href="/containers"
        value={containers}
        parts={[
          { n: containersUp, tone: 'live', label: t('dashboard.nRunning', { n: containersUp }) },
          { n: containers - containersUp, tone: 'off', label: t('dashboard.nNotRunning', { n: containers - containersUp }) },
        ]}
      />
      <Figure
        kind="runs"
        label={global(t('dashboard.runsLast24Hours'))}
        icon={PLACE_ICON.activity!}
        href="/activity"
        title={t('dashboard.openEveryRun')}
        value={r?.runs}
        parts={[
          { n: r?.ok ?? 0, tone: 'live', label: t('dashboard.nSucceeded', { n: r?.ok ?? 0 }) },
          {
            n: r?.failed ?? 0,
            tone: 'fail',
            label: t('dashboard.failedFailed', { failed: r?.failed ?? 0 }),
            href: '/activity?show=failed',
            title: t('dashboard.openTheFailedRuns'),
          },
          { n: r?.running ?? 0, tone: 'off', label: t('dashboard.runningRunning', { running: r?.running ?? 0 }) },
        ]}
        sub={
          !r
            ? runs.loading
              ? t('dashboard.readingTheRuns')
              : t('dashboard.notCounted')
            : r.median_ms !== null
              ? t('dashboard.typicalRun', { duration: duration(r.median_ms) })
              : !r.runs
                ? t('dashboard.noneYet')
                : undefined
        }
      />
      {sandboxes.length ? (
        <Figure
          kind="sandboxes"
          label={t('dashboard.sandboxes')}
          icon={TYPE_ICON.Sandbox}
          href={scoped('/sandboxes')}
          value={sandboxes.length}
          parts={[
            { n: sandboxesUp, tone: 'live', label: t('dashboard.nRunning', { n: sandboxesUp }) },
            { n: crashed, tone: 'fail', label: t('dashboard.nCrashed', { n: crashed }), href: scoped('/sandboxes?state=failed') },
            {
              n: sandboxes.length - sandboxesUp - crashed,
              tone: 'off',
              label: t('dashboard.nNotRunning', { n: sandboxes.length - sandboxesUp - crashed }),
            },
          ]}
        />
      ) : null}
    </section>
  );
}
