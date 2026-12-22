/**
 * A server's usage as one card of its Overview: CPU, memory and each disk as meters now (`lead`, the page's), then CPU
 * and memory as lines over a range, the network as a line of words (an idle CPU, one that stays under 1% for the whole
 * range, is a line of words too: "CPU 0.2%, at most 0.4% in the last 10 minutes"). Its range is a switch in the card's
 * head (Live, 1 h, 6 h, 24 h, 7 d), remembered in this browser.
 *
 * Live is the last ten minutes, read from the live samples with Core's kept ones laid before them (store.seedStats),
 * so the lines have their past the moment they are drawn. 1 h, 6 h, 24 h and 7 d read the kept stats
 * (GetServerStatsHistory), again every half minute. Every range is cut into 60 even buckets, so a change of range
 * glides each point to its new height; a bucket with no sample is a gap, not a zero. The warning levels are the
 * labelled lines.
 */
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { LineChart } from '@/etro/ui/line-chart';
import { SegmentedControl, SegmentedControlItem } from '@/etro/ui/segmented-control';
import { read } from '../../lib/api';
import { pointOf, store } from '../../lib/store';
import { useValue } from '../../lib/signal';
import { useRead } from '../../lib/reads';
import { bytes, num, pct } from '../../lib/format';
import { Section } from '../../components/page';
import { FaultNotice } from '../../components/FaultNotice';
import type { ServerRecord } from './shared';
import { t, locale } from '../../i18n';
import { HOURS, loadSeries, type LoadRange } from './load-series';

const RANGES: LoadRange[] = ['live', '1h', '6h', '24h', '7d'];
const KEY = 'vigil.load-range';

const remembered = (): LoadRange => {
  try {
    const v = localStorage.getItem(KEY) as LoadRange | null;
    return v && RANGES.includes(v) ? v : 'live';
  } catch {
    return 'live';
  }
};
const remember = (r: LoadRange) => {
  try {
    localStorage.setItem(KEY, r);
  } catch {}
};

const two = (n: number) => String(n).padStart(2, '0');
function chartPoints(series: ReturnType<typeof loadSeries>, language: string) {
  const hours = HOURS[series.range];
  const weekday = hours > 24 ? new Intl.DateTimeFormat(language, { weekday: 'short' }) : undefined;
  return series.data.map((point) => {
    const d = new Date(point.at);
    const time = two(d.getHours()) + ':' + two(d.getMinutes());
    const at = weekday ? weekday.format(d) + ' ' + time : hours < 1 ? time + ':' + two(d.getSeconds()) : time;
    return { ...point, at };
  });
}
const rangeWords = (r: LoadRange) =>
  ({
    live: t('server.theLast10MinutesLive'),
    '1h': t('server.theLastHour'),
    '6h': t('server.theLast6Hours'),
    '24h': t('server.theLast24Hours'),
    '7d': t('server.theLast7Days'),
  })[r];
/** the same span as a line of its own (a card's description starts with a capital) */
const rangeLine = (r: LoadRange) =>
  ({
    live: t('server.rangeLineLive'),
    '1h': t('server.rangeLine1h'),
    '6h': t('server.rangeLine6h'),
    '24h': t('server.rangeLine24h'),
    '7d': t('server.rangeLine7d'),
  })[r];
const RANGE_LABEL: Record<LoadRange, () => string> = {
  live: () => t('server.live'),
  '1h': () => t('server.rangeHours', { n: 1 }),
  '6h': () => t('server.rangeHours', { n: 6 }),
  '24h': () => t('server.rangeHours', { n: 24 }),
  '7d': () => t('server.rangeDays', { n: 7 }),
};

const pctf = (n: number) => (n < 10 ? pct(n, 1) : pct(n, 0));
const ratef = (n: number) => `${bytes(n)}/s`;

export function ServerLoad({ server, lead }: { server: ServerRecord; lead?: ReactNode }) {
  const [range, setRange] = useState<LoadRange>(remembered);
  const pick = (r: LoadRange) => {
    setRange(r);
    remember(r);
  };
  useEffect(() => {
    void store.seedStats(server.id);
  }, [server.id]);
  // a range is read again every half minute while shown, so its right end keeps up
  const history = useRead(
    async () => {
      const rows = await read('GetServerStatsHistory', { server: server.id, hours: HOURS[range], points: 1200 });
      return loadSeries(server.id, range, rows.map(pointOf));
    },
    range === 'live' ? null : [server.id, range],
    { pollMs: 30_000 },
  );
  const stats = useValue(store.stats)[server.id];
  const live = useMemo(
    () => (range === 'live' ? loadSeries(server.id, range, store.pastAndLive(server.id)) : undefined),
    [range, stats, server.id],
  );
  // During a switch, keep the drawing and its own time range together until the next reading arrives.
  const current = live ?? (history.value?.server === server.id && history.value.range === range ? history.value : undefined);
  const [last, setLast] = useState(current);
  if (current && current !== last) setLast(current);
  const series = current ?? (last?.server === server.id ? last : undefined);
  const displayed = series?.range ?? range;
  const waiting = !current && !history.fault;
  const facts = [
    rangeLine(displayed),
    series?.samples && displayed !== 'live' ? t('count.sample', { n: series.samples }) : undefined,
    waiting && series ? t('server.readingRangewords', { rangeWords: rangeWords(range) }) : undefined,
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <Section
      title={lead ? t('server.usage') : t('server.load')}
      description={<span role="status">{facts}</span>}
      actions={
        <SegmentedControl size="sm" aria-label={t('server.range')} value={range} onValueChange={(v) => pick(v as LoadRange)}>
          {RANGES.map((r) => (
            <SegmentedControlItem key={r} value={r}>
              {RANGE_LABEL[r]()}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>
      }
    >
      <div
        className="grid min-w-0 gap-5"
        aria-label={t('server.loadOnName', { name: server.name })}
        aria-busy={waiting || undefined}
        role="group"
      >
        {lead}
        {range !== 'live' ? <FaultNotice of={history} /> : null}
        {!series?.samples ? (
          history.fault || (waiting && series) ? null : (
            <p role="status" className="text-ui text-muted-foreground">
              {waiting ? t('server.readingRangewords', { rangeWords: rangeWords(range) }) : t('server.noSamples')}
            </p>
          )
        ) : (
          <LoadGraphs server={server} series={series} />
        )}
      </div>
    </Section>
  );
}

function LoadGraphs({ server, series }: { server: ServerRecord; series: ReturnType<typeof loadSeries> }) {
  const displayed = series.range;
  const language = locale();
  const data = useMemo(() => chartPoints(series, language), [series, language]);

  const warn = (k: 'cpu_warn_at' | 'memory_warn_at') =>
    server.config[k] ? [{ value: Number(server.config[k]), label: t('server.warning') }] : undefined;
  const chart = (k: 'cpu' | 'mem', title: string, summary: string, color: 'chart-1' | 'chart-2') => (
    <LineChart
      title={title}
      titleAs="h4"
      description={t('server.peakPctf', { pctf: pctf(series[k].peak) })}
      aria-label={summary}
      data={data}
      index="at"
      indexLabel={t('server.when')}
      series={[{ key: k, label: title, color }]}
      format={(n) => `${num(n, { min: 0, max: n < 10 ? 1 : 0 })} %`}
      locale={locale()}
      includeZero
      references={warn(k === 'cpu' ? 'cpu_warn_at' : 'memory_warn_at')}
      legend={false}
      endLabels={false}
      height={112}
      className="min-w-0"
    />
  );
  const cpuIdle = series.cpu.peak < 1;
  const summary = (k: 'cpu' | 'mem') =>
    t(k === 'cpu' ? 'server.nameCpuOverRangewordsOn' : 'server.nameMemoryOverRangewordsOn', {
      name: server.name,
      rangeWords: rangeWords(displayed),
      pctf: pctf(series[k].average),
      pctf2: pctf(series[k].peak),
    });
  return (
    <>
      <div className="grid min-w-0 gap-5 min-[1280px]:grid-cols-2">
        {cpuIdle ? (
          <p className="text-ui text-muted-foreground tabular-nums">
            {displayed === 'live'
              ? t('server.whatPctfAtMostPctf2', { what: 'CPU', pctf: pctf(series.cpu.latest), pctf2: pctf(series.cpu.peak) })
              : t('server.cpuPctfOnAverageAt', {
                  pctf: pctf(series.cpu.average),
                  pctf2: pctf(series.cpu.peak),
                  rangeWords: rangeWords(displayed),
                })}
          </p>
        ) : (
          chart('cpu', 'CPU', summary('cpu'), 'chart-1')
        )}
        {chart('mem', t('server.memory'), summary('mem'), 'chart-2')}
      </div>
      <p className="text-ui text-muted-foreground tabular-nums">
        {displayed === 'live'
          ? t('server.networkInRatefOutRatef2', {
              ratef: ratef(series.rx.latest),
              ratef2: ratef(series.tx.latest),
              how: t('server.rightNow'),
              ratef3: ratef(series.rx.peak),
              ratef4: ratef(series.tx.peak),
              when: t('server.inTheLast10Minutes'),
            })
          : t('server.networkInRatefOutRatef2', {
              ratef: ratef(series.rx.average),
              ratef2: ratef(series.tx.average),
              how: t('server.onAverage'),
              ratef3: ratef(series.rx.peak),
              ratef4: ratef(series.tx.peak),
              when: t('server.overRange', { range: rangeWords(displayed) }),
            })}
      </p>
    </>
  );
}
