/**
 * Key figures, the one way the app shows them: a row of stat cards. A figure says what it counts (a small label with
 * its icon), the number large in tabular figures (it rolls when it changes; a unit or "of N" beside it, smaller), and
 * under it what it comes to: a breakdown bar with its state words, a line, a meter, a chart. A figure that opens or
 * filters is a link or a button.
 *
 *   <Figures label={t('…')}>
 *     <Figure label={t('…')} icon={ServerIcon} value={3} unit={t('…')}
 *             parts={[{ n: 3, tone: 'live', label: t('…') }, { n: 1, tone: 'warn', label: t('…') }]} />
 *     <Figure label={t('…')} value={2} tone="fail" icon={AlertCircleIcon} sub={t('…')} />
 *   </Figures>
 *   <Figure label={t('…')} icon={MemoryChipIcon} value="254 MB" meter={0.42} sub={t('…')} />
 *
 * value: a number rolls; a string with a number first ("5.8 MB", "0.52%") rolls its number and sets its unit beside
 * it; other words and elements are drawn as they are. `live`: the first reading arrives, later ones roll.
 * parts: the breakdown; each part with a count is a segment of the bar and its words with a dot in its state's ink:
 * `live` (running, reachable), `warn`, `fail`, `off` (stopped, not counted). A part of 0 draws nothing.
 * tone: `warn` and `fail` give the figure the state's mark and its number in the state's ink; a figure of 0 is calm
 * whatever its tone.
 *
 * The row lays itself out by its own width: all in one row while there is room, then as many as fit.
 */
import type { MouseEvent, ReactNode } from 'react';
import { AnimatedNumber } from '@/etro/ui/animated-number';
import { Progress } from '@/etro/ui/progress';
import { Roll } from '@/etro/ui/roll';
import { AlertCircleIcon, AlertIcon } from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import type { Icon } from '../lib/icons';
import { A } from '../lib/router';
import { locale } from '../i18n';

/** plain (the default), or a state's: its mark and its number in the state's ink */
export type FigureTone = 'plain' | 'warn' | 'fail';

/** a part of a figure's breakdown: its count, its state, its words ("3 reachable") */
interface FigurePart {
  n: number;
  tone: 'live' | 'warn' | 'fail' | 'off';
  label: ReactNode;
}

/** A row of figures, laid out by its own width (all in one row while there is room). */
export function Figures(p: { label: string; children: ReactNode; className?: string }) {
  return (
    <div role="group" aria-label={p.label} className={cn('grid grid-cols-[repeat(auto-fit,minmax(11rem,1fr))] gap-3', p.className)}>
      {p.children}
    </div>
  );
}

export interface FigureProps {
  label: ReactNode;
  value: ReactNode | number | string;
  /** a quiet word after the number ("of 6", "MB") */
  unit?: ReactNode;
  /** the line under the number (`line` is the same) */
  sub?: ReactNode;
  line?: ReactNode;
  tone?: FigureTone;
  icon?: Icon;
  /** the breakdown: a bar of segments and the state words under it */
  parts?: FigurePart[];
  /** a share, 0–1: a meter at the figure's foot (warn and fail by the tone, or by `meterTone`) */
  meter?: number;
  meterTone?: 'warn' | 'fail';
  /** a chart at its foot (a sparkline of its series) */
  chart?: ReactNode;
  /** more at its foot, over the chart */
  extra?: ReactNode;
  /** beside its words at the end (a ring, a few bars) */
  trailing?: ReactNode;
  /** its chart series: its icon and chart in the series' colour */
  series?: 'cpu' | 'mem' | 'net';
  /** a reading that comes and goes: the first arrives, later ones roll */
  live?: boolean;
  href?: string;
  onClick?: (e: MouseEvent) => void;
  /** a figure that filters: pressed while its filter is on */
  selected?: boolean;
  title?: string;
  className?: string;
}

/** "5.8 MB" → 5.8 and MB, "0.52%" → 0.52 and %, "12:30" → 12:30; words are not a number */
const split = (v: string) => {
  const m = /^(\d[\d.,:]*)(%|\s+(.+))?$/.exec(v.trim());
  return m ? { n: m[1]!, unit: m[2] === '%' ? '%' : m[3] } : null;
};
const SERIES_INK = { cpu: 'text-chart-1', mem: 'text-chart-2', net: 'text-chart-3' } as const;
const PART_INK = {
  live: 'bg-foreground',
  warn: 'bg-warning',
  fail: 'bg-destructive',
  off: 'bg-transparent ring-1 ring-inset ring-border-strong',
} as const;

function Value({ value, live }: { value: FigureProps['value']; live?: boolean }) {
  if (typeof value === 'number') return <AnimatedNumber value={value} locales={locale()} animated={!live || undefined} />;
  if (typeof value !== 'string') return <>{value}</>;
  const x = split(value);
  if (!x) return <span className="text-title">{value}</span>;
  return (
    <>
      <Roll k={x.n} nowrap>
        {x.n}
      </Roll>
      {x.unit ? <small className="ms-0.5 text-ui font-normal text-muted-foreground">{x.unit}</small> : null}
    </>
  );
}

/** One figure: a link with `href`, a button with `onClick`, else a plain card. */
export function Figure(p: FigureProps) {
  const zero = p.value === 0 || p.value === '0';
  const tone: FigureTone = zero && !p.selected ? 'plain' : (p.tone ?? 'plain');
  const line = p.sub ?? p.line;
  const meterTone = p.meterTone ?? (tone === 'warn' ? 'warn' : tone === 'fail' ? 'fail' : undefined);
  const Glyph = tone === 'fail' ? AlertCircleIcon : tone === 'warn' ? AlertIcon : p.icon;
  const body = (
    <>
      <span className="flex min-w-0 items-start gap-2">
        <span className="grid min-w-0 flex-1 content-start gap-1">
          <span className="inline-flex min-w-0 items-center gap-1.5 text-ui font-medium text-muted-foreground">
            {Glyph ? (
              <Glyph
                aria-hidden="true"
                className={cn(
                  'size-4 shrink-0',
                  tone === 'fail'
                    ? 'text-destructive-text'
                    : tone === 'warn'
                      ? 'text-warning-text'
                      : p.series
                        ? SERIES_INK[p.series]
                        : undefined,
                )}
              />
            ) : null}
            <span className="truncate">{p.label}</span>
          </span>
          <span
            className={cn(
              'inline-flex items-baseline text-display text-2xl tabular-nums',
              tone === 'fail' ? 'text-destructive-text' : tone === 'warn' ? 'text-warning-text' : 'text-foreground',
            )}
          >
            <Value value={p.value} live={p.live} />
            {p.unit ? <small className="ms-1 text-ui font-normal text-muted-foreground">{p.unit}</small> : null}
          </span>
          {!p.parts && line ? <span className="min-w-0 text-meta text-muted-foreground">{line}</span> : null}
        </span>
        {p.trailing ? <span className="shrink-0">{p.trailing}</span> : null}
      </span>
      {p.parts ? (
        <>
          <span aria-hidden="true" className="mt-1 flex h-1.5 gap-0.5 overflow-hidden rounded-full">
            {p.parts
              .filter((x) => x.n > 0)
              .map((x, i) => (
                <i key={i} className={cn('block rounded-full', PART_INK[x.tone])} style={{ flexGrow: x.n }} />
              ))}
          </span>
          <span className="flex flex-wrap gap-x-3 gap-y-0.5 text-meta text-muted-foreground">
            {p.parts
              .filter((x) => x.n > 0)
              .map((x, i) => (
                <span key={i} className="inline-flex items-center gap-1.5">
                  <i aria-hidden="true" className={cn('size-1.5 rounded-full', PART_INK[x.tone])} />
                  {x.label}
                </span>
              ))}
            {line ? <span>{line}</span> : null}
          </span>
        </>
      ) : null}
      {p.meter !== undefined || p.extra || p.chart ? (
        <span className="mt-1 grid min-w-0 gap-2">
          {p.meter !== undefined ? (
            <Progress
              value={Math.min(100, Math.max(0, p.meter * 100))}
              aria-label={typeof p.label === 'string' ? p.label : undefined}
              className={cn(
                meterTone === 'fail' && '[&_[data-slot=progress-indicator]]:bg-destructive',
                meterTone === 'warn' && '[&_[data-slot=progress-indicator]]:bg-warning',
              )}
            />
          ) : null}
          {p.extra}
          {p.chart ? <span className="block min-w-0">{p.chart}</span> : null}
        </span>
      ) : null}
    </>
  );
  const cls = cn(
    'grid min-w-0 content-start gap-1 rounded-xl border border-border bg-card p-4 text-left text-card-foreground',
    (p.href || p.onClick) &&
      'transition-colors duration-(--etro-dur-fast) ease-out hover:border-mark-edge focus-visible:outline-none focus-visible:focus-ring',
    p.selected && 'border-mark bg-mark-wash',
    p.className,
  );
  const title = p.title ?? (typeof p.label === 'string' ? p.label : undefined);
  if (p.href)
    return (
      <A href={p.href} morph={false} onClick={p.onClick} className={cls} title={title} data-tone={tone} data-series={p.series}>
        {body}
      </A>
    );
  if (p.onClick)
    return (
      <button
        type="button"
        onClick={p.onClick}
        aria-pressed={p.selected}
        className={cls}
        title={title}
        data-tone={tone}
        data-series={p.series}
      >
        {body}
      </button>
    );
  return (
    <div className={cls} title={title} data-tone={tone} data-series={p.series}>
      {body}
    </div>
  );
}
