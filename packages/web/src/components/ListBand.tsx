/**
 * A list's counts. `filters`: its states as one segmented control in the list's filter bar ("All 12 · Running 10 ·
 * Unhealthy 1 · Stopped 1", a count in amber or red while a warning or failure has any); the chosen one filters the
 * list, and its choice lives in the address as `state`, like the sort and the arrangement. `figures`: what the list
 * comes to, after it, where the list does not say it already (runs today once there were any, the next run, what a
 * channel sent), from the page's batched reads and the live socket. Numbers roll as they change.
 */
import { useRef } from 'react';
import type { ResourceType } from '@vigil/shared';
import { SegmentedControl, SegmentedControlItem } from '@/etro/ui/segmented-control';
import { AnimatedNumber } from '@/etro/ui/animated-number';
import { Sparkline } from '@/etro/ui/sparkline';
import { Stat, StatLabel, StatValue } from '@/etro/ui/stat';
import { cn } from '@/etro/lib/utils';
import type { MarkStatus } from '@/etro/ui/status-mark';
import { markOf } from './StateMark';
import type { ListItem } from '../lib/store';
import { A } from '../lib/router';
import { ago, duration } from '../lib/format';
import type { ListData } from './ListCells';
import { t, locale } from '../i18n';

/** a state's tone: failed, warned of, working, at rest and alive, quiet */
export type Tone = 'fail' | 'warn' | 'work' | 'ink' | 'quiet';
const TONE: Partial<Record<MarkStatus, Tone>> = {
  failed: 'fail',
  error: 'fail',
  missing: 'fail',
  unhealthy: 'warn',
  running: 'work',
  starting: 'work',
  restarting: 'work',
  stopping: 'work',
  queued: 'work',
  healthy: 'ink',
  success: 'ink',
  passed: 'ink',
};
export const toneOf = (state: string | undefined): Tone => TONE[markOf(state)] ?? 'quiet';

interface BandFilter {
  key: string;
  label: string;
  match: (r: ListItem) => boolean;
  /** amber or red when there is any */
  tone?: 'warn' | 'fail';
  /** the chip's word, when the label's phrase is not one ("with changes waiting": Changes waiting) */
  chip?: string;
}
const tone = (r: ListItem) => toneOf(r.state);
const is =
  (...states: string[]) =>
  (r: ListItem) =>
    states.includes(r.state);
const failing: BandFilter = {
  key: 'failed',
  get label() {
    return t('parts.bandFailed');
  },
  match: (r) => tone(r) === 'fail',
  tone: 'fail',
};
const working = (label: () => string): BandFilter => ({
  key: 'working',
  get label() {
    return label();
  },
  match: (r) => tone(r) === 'work',
});

/** Each type's state counts, each a filter. */
export const FILTERS: Partial<Record<ResourceType, BandFilter[]>> = {
  App: [
    {
      key: 'running',
      get label() {
        return t('parts.bandRunning');
      },
      match: is('Running'),
    },
    {
      key: 'stopped',
      get label() {
        return t('parts.bandStopped');
      },
      match: is('Stopped', 'Exited', 'Paused', 'Created'),
    },
    {
      key: 'down',
      get label() {
        return t('parts.bandDown');
      },
      match: is('Down', 'NotDeployed', 'Unknown'),
    },
    {
      key: 'unhealthy',
      get label() {
        return t('parts.bandUnhealthy');
      },
      match: (r) => tone(r) === 'warn' || tone(r) === 'fail',
      tone: 'fail',
    },
    {
      key: 'changes',
      get label() {
        return t('parts.withChangesWaiting');
      },
      get chip() {
        return t('parts.changesWaiting');
      },
      match: (r) => !!(r.info.update_available || r.info.changed),
      tone: 'warn',
    },
  ],
  Server: [
    {
      key: 'reachable',
      get label() {
        return t('parts.bandReachable');
      },
      match: is('Ok'),
    },
    {
      key: 'away',
      get label() {
        return t('parts.bandUnreachable');
      },
      match: is('NotOk'),
      tone: 'fail',
    },
    {
      key: 'disabled',
      get label() {
        return t('parts.turnedOff');
      },
      match: is('Disabled'),
    },
  ],
  Workflow: [
    failing,
    working(() => t('parts.bandRunning')),
    {
      key: 'scheduled',
      get label() {
        return t('parts.bandScheduled');
      },
      match: (r) => !!r.info.next_run,
    },
    {
      key: 'never',
      get label() {
        return t('parts.neverRun');
      },
      match: is('Unknown'),
    },
  ],
  Build: [failing, working(() => t('parts.bandBuilding'))],
  Blueprint: [
    {
      key: 'pending',
      get label() {
        return t('parts.withChangesWaiting');
      },
      get chip() {
        return t('parts.changesWaiting');
      },
      match: (r) => !!r.info.pending,
      tone: 'warn',
    },
    failing,
    working(() => t('parts.bandApplying')),
  ],
  NotificationChannel: [
    {
      key: 'on',
      get label() {
        return t('parts.bandOn');
      },
      match: is('Enabled'),
    },
    {
      key: 'off',
      get label() {
        return t('parts.bandOff');
      },
      match: is('Disabled'),
    },
    {
      key: 'failing',
      get label() {
        return t('parts.lastSendFailed');
      },
      match: (r) => r.info.last_delivery_ok === false,
      tone: 'fail',
    },
  ],
  Swarm: [
    {
      key: 'healthy',
      get label() {
        return t('parts.bandHealthy');
      },
      match: (r) => tone(r) === 'ink',
    },
    {
      key: 'unhealthy',
      get label() {
        return t('parts.bandUnhealthy');
      },
      match: (r) => tone(r) === 'warn' || tone(r) === 'fail',
      tone: 'fail',
    },
  ],
  Sandbox: [
    {
      key: 'running',
      get label() {
        return t('parts.bandRunning');
      },
      match: is('Running'),
    },
    {
      key: 'stopped',
      get label() {
        return t('parts.bandStopped');
      },
      match: (r) => tone(r) === 'quiet',
    },
    failing,
  ],
};

interface BandFigure {
  key: string;
  value: string;
  label: string;
  tone?: 'warn' | 'fail';
  trend?: number[];
  title?: string;
  /** what it opens: the runs it counts, on Activity */
  href?: string;
}
// the lists whose runs are counted after them (an app's and a server's figures are the dashboard's; a blueprint's
// state says how its last apply went)
const RUN_TYPES = new Set<ResourceType>(['Workflow', 'Build', 'Sandbox']);
const RUN_WORD: Partial<Record<ResourceType, () => string>> = { Build: () => t('parts.buildsToday') };
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const TONE_TEXT = { warn: 'text-warning-text', fail: 'text-destructive-text' } as const;

function figuresOf(type: ResourceType, items: ListItem[], data: ListData): BandFigure[] {
  const a = data.activity.data;
  const out: BandFigure[] = [];
  // the runs of the last day, once there were any (a row of zeros says nothing)
  if (RUN_TYPES.has(type) && a && (a.counts.today || a.counts.failed)) {
    out.push({
      key: 'today',
      value: String(a.counts.today),
      label: RUN_WORD[type]?.() ?? t('parts.runsToday'),
      trend: a.counts.hours.map((h) => h.ok + h.failed + (h.cancelled ?? 0)),
      title: t('parts.runsAnHourTheLast'),
      href: `/activity?type=${type}`,
    });
    // a failure count opens the failures (Activity, filtered to the failed runs of this kind)
    out.push({
      key: 'failed24',
      value: String(a.counts.failed),
      label: t('parts.failedIn24Hours'),
      tone: a.counts.failed ? 'fail' : undefined,
      href: a.counts.failed ? `/activity?show=failed&type=${type}` : undefined,
      title: a.counts.failed ? t('parts.openTheFailedRuns') : undefined,
    });
    if (a.counts.median_ms !== null) out.push({ key: 'usual', value: duration(a.counts.median_ms), label: t('parts.usualTime') });
  }
  if (type === 'Workflow') {
    const next = items
      .map((r) => r.info.next_run as number | undefined)
      .filter((x): x is number => !!x && x > Date.now())
      .sort((x, y) => x - y)[0];
    const who = next ? items.find((r) => r.info.next_run === next) : undefined;
    if (next) out.push({ key: 'next', value: ago(next), label: t('parts.nextRunName', { name: who?.name }) });
  }
  if (type === 'NotificationChannel' && a?.delivery_counts) {
    const per = Array.from({ length: 24 }, (_, i) =>
      Object.values(a.deliveries ?? {}).reduce((n, d) => n + (d.hours[i]?.ok ?? 0) + (d.hours[i]?.failed ?? 0), 0),
    );
    out.push({ key: 'sent', value: String(a.delivery_counts.sent), label: t('parts.sentIn24Hours'), trend: per });
    out.push({
      key: 'sendfail',
      value: String(a.delivery_counts.failed),
      label: t('parts.failedSends'),
      tone: a.delivery_counts.failed ? 'fail' : undefined,
    });
  }
  return out;
}

/** The filter bar's states: All, then each state with something in it (and the one chosen), one at a time. */
export function StateFilter({
  type,
  items,
  active,
  onFilter,
}: {
  type: ResourceType;
  items: ListItem[];
  active: string | null;
  onFilter: (key: string | null) => void;
}) {
  const counts = (FILTERS[type] ?? []).map((f) => ({ f, n: items.filter(f.match).length }));
  const pressedChosen = useRef(false);
  if (!counts.length) return null;
  return (
    <SegmentedControl
      size="sm"
      aria-label={t('parts.showOnly')}
      value={active ?? 'all'}
      onValueChange={(v) => onFilter(v === 'all' ? null : v)}
    >
      <SegmentedControlItem value="all" data-key="all">
        {t('parts.allStates')}
        <AnimatedNumber value={items.length} locales={locale()} className="text-muted-foreground" />
      </SegmentedControlItem>
      {counts
        .filter((c) => c.n || active === c.f.key)
        .map((c) => (
          <SegmentedControlItem
            key={c.f.key}
            value={c.f.key}
            data-key={c.f.key}
            title={active === c.f.key ? t('parts.showEveryOneAgain') : t('parts.showOnlyTheLabelOnes', { label: c.f.label })}
            // the chosen one, pressed again, shows every one again (a mouse chooses on its press: what was chosen is
            // read then, not after)
            onPointerDown={() => (pressedChosen.current = active === c.f.key)}
            onClick={() => {
              if (pressedChosen.current) onFilter(null);
              pressedChosen.current = false;
            }}
          >
            {c.f.chip ?? cap(c.f.label)}
            <AnimatedNumber value={c.n} locales={locale()} className={c.n && c.f.tone ? TONE_TEXT[c.f.tone] : 'text-muted-foreground'} />
          </SegmentedControlItem>
        ))}
    </SegmentedControl>
  );
}

/** What the list comes to, after it: the figures the list's bar does not already say; nothing when it has none. */
export function ListFigures({ type, items, data }: { type: ResourceType; items: ListItem[]; data: ListData }) {
  const figures = figuresOf(type, items, data);
  if (!figures.length) return null;
  return (
    // each card's label, value and trend share their rows with the cards beside it (subgrid): a label that wraps (German's
    // are longer) moves every value in its row down with it, never one alone; the cards share the row's whole width
    <section aria-label={t('parts.atAGlance')} className="grid gap-3 [grid-template-columns:repeat(auto-fit,minmax(12rem,1fr))]">
      {figures.map((f) => {
        const body = (
          <Stat
            key={f.key}
            title={f.title}
            className={cn('row-span-3 grid-rows-subgrid gap-y-1 p-4', f.href && 'transition-colors hover:border-mark-edge')}
          >
            <StatLabel>{cap(f.label)}</StatLabel>
            {/^\d+$/.test(f.value) ? (
              <StatValue value={Number(f.value)} locale={locale()} className={cn('text-2xl', f.tone && TONE_TEXT[f.tone])} />
            ) : (
              <span className={cn('text-display text-2xl', f.tone && TONE_TEXT[f.tone])}>{f.value}</span>
            )}
            {f.trend && f.trend.some((x) => x > 0) ? (
              <Sparkline data={f.trend} variant="bar" height={24} label={f.title ?? f.label} locale={locale()} />
            ) : null}
          </Stat>
        );
        return f.href ? (
          <A
            key={f.key}
            href={f.href}
            morph={false}
            className="row-span-3 grid grid-rows-subgrid gap-y-1 rounded-xl outline-none focus-visible:focus-ring"
          >
            {body}
          </A>
        ) : (
          body
        );
      })}
    </section>
  );
}
