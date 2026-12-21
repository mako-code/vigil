/**
 * A container's load as it moves, as the key figures of its page: a row of figure cards, each figure large in tabular
 * type that rolls to its new value over a sparkline of its last readings (CPU in chart-1, memory chart-2, network
 * chart-3; the icons stay quiet, the series' colour is its chart's). Two across in a narrow column, an odd last one
 * the row's whole width; all in one row once there is room for four. A `lead` figure, given by the page, says where it
 * stands: running plain, a failed exit in the failure's ink, stopped quiet.
 *
 *   <LiveFigures label="pa-ticker" active={running} read={() => …} lead={{ label: 'Up', figure: '4 min', line: '2 processes' }} />
 *
 * It reads every `every` ms while `active` and the page is in view. Not active: a note across the row says so. A series
 * that idles (CPU at about zero, memory that hardly moves, a network under 1 KB/s) draws no line: its figure says it
 * and its line its peak ("peak 0.1% in 2 min"), never a flat line in a frame; its line comes once it moves.
 */
import { useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { Sparkline } from '@/etro/ui/sparkline';
import { pollVisible } from '../lib/poll';
import { Progress } from '@/etro/ui/progress';
import { Roll } from '@/etro/ui/roll';
import type { ChartColor } from '@/etro/ui/chart';
import { AlertCircleIcon, GaugeIcon, HardDriveIcon, HeartPulseIcon, MemoryChipIcon, SwapVerticalIcon } from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import type { Icon } from '../lib/icons';
import { bytes, pct, rate } from '../lib/format';
import { flatSeries, IDLE_CPU, spanWords } from './SidePanels';
import { t, locale } from '../i18n';

export interface FigureSample {
  cpu: number;
  mem_mb: number;
  mem_limit_mb?: number;
  rx: number;
  tx: number;
  pids?: number;
  block_read?: number;
  block_write?: number;
}

const SPAN = 120_000;
const cpuWords = (n: number) => pct(n, n < 10 ? 2 : 1);
const mb = (n: number) => bytes(n * 1048576);

type Point = { t: number; v: number };
interface Readings {
  cpu: Point[];
  mem: Point[];
  net: Point[];
  last: FigureSample | null;
}
const NONE: Readings = { cpu: [], mem: [], net: [], last: null };

export function LiveFigures(p: {
  label: string;
  active: boolean;
  read: () => Promise<FigureSample | null>;
  every?: number;
  /** the first tile: where it stands (`fail`: the failure's ink, a non-zero exit; `quiet`: stopped) */
  lead?: { icon?: Icon; label: string; figure: string | ReactElement; line?: ReactNode; state?: 'fail' | 'quiet' };
  /** the sparklines' height (default 48) */
  chart?: number;
  /** what the tiles say while it does not run */
  idle?: string;
  /** a fifth tile: disk reads and writes */
  disk?: boolean;
  /** memory's line when there is no one limit to measure it against (an app: its containers added up) */
  memLine?: string;
}) {
  const every = p.every ?? 3000;
  const [r, setR] = useState<Readings>(NONE);
  // the latest read and state, for a timer that outlives a draw
  const latest = useRef(p);
  latest.current = p;
  useEffect(() => {
    if (!p.active) return;
    let live = true;
    const sample = async () => {
      const s = await latest.current.read().catch(() => null);
      if (!s || !live) return;
      const at = Date.now();
      setR((x) => ({
        last: s,
        cpu: [...x.cpu.slice(-80), { t: at, v: s.cpu }],
        mem: [...x.mem.slice(-80), { t: at, v: s.mem_mb }],
        net: [...x.net.slice(-80), { t: at, v: s.rx + s.tx }],
      }));
    };
    const stop = pollVisible(every, sample);
    return () => {
      live = false;
      stop();
    };
  }, [p.active, every]);

  const h = p.chart ?? 48;
  const peak = (xs: Point[]) => Math.max(0, ...xs.map((x) => x.v));
  /** the readings of the last two minutes, oldest first (a sparkline needs two) */
  const vals = (xs: Point[]) => {
    const from = Date.now() - SPAN;
    const v = xs.filter((x) => x.t >= from).map((x) => x.v);
    return v.length > 1 ? v : [v[0] ?? 0, v[0] ?? 0];
  };
  const last = r.last;
  const memShare = last?.mem_limit_mb ? last.mem_mb / last.mem_limit_mb : undefined;
  // a series that idles is its figure and its peak, no line (it comes once the series moves)
  const flatCpu = flatSeries(
    r.cpu.map((x) => x.v),
    IDLE_CPU,
  );
  const flatMem = flatSeries(r.mem.map((x) => x.v));
  const flatNet = flatSeries(
    r.net.map((x) => x.v),
    1024,
  );
  const over = (xs: Point[]) => (xs.length > 1 ? ' ' + t('parts.inSpanwords', { spanWords: spanWords(xs.map((x) => x.t)) }) : '');
  const minutes = Math.round(SPAN / 60000);
  const spark = (xs: Point[], color: ChartColor, label: string) => (
    <Sparkline variant="area" color={color} label={label} data={vals(xs)} height={h} locale={locale()} />
  );
  // the inbound rate is the figure ("0 B/s in"), the outbound its line: one sentence, never split across the two
  const netIn = last ? /^([\d.,]+)\s*(.*)$/.exec(rate(last.rx)) : null;
  // the same for the disk: the read rate is the figure ("0 B/s read"), the written rate its line
  const diskRead = last?.block_read !== undefined ? /^([\d.,]+)\s*(.*)$/.exec(rate(last.block_read)) : null;
  return (
    <div className="@container min-w-0">
      <div
        role="group"
        aria-label={t('parts.labelItsLoadNow', { label: p.label })}
        className="grid grid-cols-2 gap-3 @max-3xl:[&>:last-child:nth-child(odd)]:col-span-full @3xl:grid-cols-[repeat(auto-fit,minmax(11rem,1fr))]"
      >
        {p.lead ? (
          <Figure
            tone={p.lead.state === 'fail' ? 'fail' : p.lead.state === 'quiet' ? 'quiet' : 'plain'}
            icon={p.lead.icon ?? HeartPulseIcon}
            label={p.lead.label}
            value={p.lead.figure}
            sub={p.lead.line}
          />
        ) : null}
        {!p.active ? (
          <div className="col-span-full grid gap-1 rounded-xl border border-dashed border-border bg-card/60 p-4 text-card-foreground">
            <span className="inline-flex items-center gap-1.5 text-ui font-medium text-muted-foreground">
              <HeartPulseIcon aria-hidden="true" className="size-4" />
              {t('parts.cpuMemoryAndNetwork')}
            </span>
            <span className="text-ui text-muted-foreground">{t('parts.idleLoadShowsHere', { idle: p.idle ?? t('parts.notRunning') })}</span>
          </div>
        ) : (
          <>
            <Figure
              icon={GaugeIcon}
              label="CPU"
              value={last ? cpuWords(last.cpu) : '—'}
              sub={
                r.cpu.length > 1
                  ? t('parts.ofOneCorePeakCpuwords', { cpuWords: cpuWords(peak(r.cpu)), over: flatCpu ? over(r.cpu) : '' })
                  : t('parts.ofOneCore')
              }
              chart={flatCpu ? undefined : spark(r.cpu, 'chart-1', t('parts.labelCpuOverTheLast', { label: p.label, round: minutes }))}
            />
            <Figure
              icon={MemoryChipIcon}
              label={t('parts.memory')}
              value={last ? mb(last.mem_mb) : '—'}
              sub={
                last?.mem_limit_mb
                  ? t('parts.ofMbV', {
                      mb: mb(last.mem_limit_mb),
                      v: memShare !== undefined ? `, ${pct(memShare * 100, memShare < 0.1 ? 1 : 0)}` : '',
                    })
                  : (p.memLine ?? t('parts.noLimitSet'))
              }
              meter={memShare}
              meterTone={memShare === undefined ? undefined : memShare >= 0.95 ? 'fail' : memShare >= 0.85 ? 'warn' : undefined}
              chart={flatMem ? undefined : spark(r.mem, 'chart-2', t('parts.labelMemoryOverTheLast', { label: p.label, round: minutes }))}
            />
            <Figure
              icon={SwapVerticalIcon}
              label={t('parts.network')}
              value={netIn ? netIn[1]! : last ? rate(last.rx) : '—'}
              unit={netIn ? t('sandbox.splitunitIn', { splitUnit: netIn[2]! }) : undefined}
              sub={
                last ? (
                  // each part whole on a line: a count never leaves its noun ("2 Prozesse"), the line breaks between them
                  <>
                    <span className="whitespace-nowrap">{t('sandbox.rateOut', { rate: rate(last.tx) })}</span>
                    {last.pids !== undefined ? (
                      <>
                        {' '}
                        <span className="whitespace-nowrap">· {t('count.process', { n: last.pids })}</span>
                      </>
                    ) : null}
                  </>
                ) : (
                  t('parts.fromTheNextReading')
                )
              }
              chart={flatNet ? undefined : spark(r.net, 'chart-3', t('parts.labelNetworkOverTheLast', { label: p.label, round: minutes }))}
            />
            {p.disk ? (
              <Figure
                icon={HardDriveIcon}
                label={t('parts.disk')}
                value={diskRead ? diskRead[1]! : last?.block_read !== undefined ? rate(last.block_read) : '—'}
                unit={diskRead ? t('parts.splitunitRead', { splitUnit: diskRead[2]! }) : undefined}
                sub={
                  last?.block_write !== undefined ? t('parts.rateWritten', { rate: rate(last.block_write) }) : t('parts.fromTheNextReading')
                }
              />
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}

/**
 * One key figure: what it counts (its icon and a small label), the number large in tabular figures that rolls when it
 * changes, and under it a line, a meter, a chart. `fail` gives it the failure's mark and ink; `quiet` mutes it.
 */
function Figure(p: {
  label: ReactNode;
  value: string | ReactElement;
  sub?: ReactNode;
  /** a quiet word after the number ("B/s in") */
  unit?: ReactNode;
  icon?: Icon;
  tone?: 'plain' | 'fail' | 'quiet';
  meter?: number;
  meterTone?: 'warn' | 'fail';
  chart?: ReactNode;
}) {
  const Glyph = p.tone === 'fail' ? AlertCircleIcon : p.icon;
  return (
    <div
      data-slot="figure"
      data-tone={p.tone ?? 'plain'}
      className="grid min-w-0 content-start gap-1 rounded-xl border border-border bg-card p-4 text-card-foreground"
    >
      <span className="inline-flex min-w-0 items-center gap-1.5 text-ui font-medium text-muted-foreground">
        {Glyph ? <Glyph aria-hidden="true" className={cn('size-4 shrink-0', p.tone === 'fail' && 'text-destructive-text')} /> : null}
        <span className="truncate">{p.label}</span>
      </span>
      <span
        className={cn(
          'flex min-w-0 items-baseline text-display text-2xl tabular-nums',
          p.tone === 'fail' ? 'text-destructive-text' : p.tone === 'quiet' ? 'text-muted-foreground' : 'text-foreground',
        )}
      >
        {typeof p.value === 'string' ? (
          <Roll k={p.value} nowrap>
            {p.value}
          </Roll>
        ) : (
          p.value
        )}
        {p.unit ? <small className="ms-1 text-ui font-normal text-muted-foreground">{p.unit}</small> : null}
      </span>
      {p.sub ? <span className="min-w-0 text-meta text-muted-foreground">{p.sub}</span> : null}
      {p.meter !== undefined ? (
        <Progress
          value={Math.min(100, p.meter * 100)}
          aria-label={typeof p.label === 'string' ? p.label : undefined}
          className={cn(
            'mt-1',
            p.meterTone === 'fail' && '[&_[data-slot=progress-indicator]]:bg-destructive',
            p.meterTone === 'warn' && '[&_[data-slot=progress-indicator]]:bg-warning',
          )}
        />
      ) : null}
      {p.chart ? <span className="mt-1 block min-w-0">{p.chart}</span> : null}
    </div>
  );
}
