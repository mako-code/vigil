/**
 * The parts a resource's Overview shares, so every Overview reads the same way:
 *
 *   RecentRuns, OpenAlerts   the side column: its last runs and its open alerts, as lists in cards
 *   AlertRow, SideRow        one open alert as a row (its type's icon in its level's tone, what happened, where, how
 *                            long); a side list's row (a tile, what it is, a quiet line), a link as a whole
 *   RunBars, runFacts        the last runs as bars (height its duration, red when it failed) and in a line of words
 *   LogTail                  the latest lines its containers printed, followed live (the Logs permission's streams)
 *   portHref, publishedOf    what a container publishes; flatSeries, IDLE_CPU, spanWords: what live load lines share
 */
import { useEffect, useMemo, useState, type MouseEvent, type ReactNode } from 'react';
import { buttonVariants } from '@/etro/ui/button';
import { cn } from '@/etro/lib/utils';
import { alertRecordPath, type TargetType } from '@vigil/shared';
import { openStream, type StreamHandle } from '../lib/live';
import { A } from '../lib/router';
import { read } from '../lib/api';
import { store, type UpdateItem } from '../lib/store';
import { useValue } from '../lib/signal';
import { useRead } from '../lib/reads';
import { ago, dateTime, duration, now, opWords, tick } from '../lib/format';
import { ALERT_WORDS } from '../lib/alert-words';
import { alertSaid } from '../lib/alert-said';
import type { Icon } from '../lib/icons';
import { runFailed, runOutcome } from '../lib/runs';
import { runTiming } from '../lib/run-words';
import { locale, t } from '../i18n';
import { Section } from './page';
import { FaultNotice } from './FaultNotice';
import { RunRow } from './AutomateKit';
import type { LogSource } from '../lib/log-sources';
import { levelRank } from '../lib/alerts';
import { alertIcon, alertLevelWord, span } from './AlertRow';

const textXs = cn(buttonVariants({ variant: 'ghost', size: 'xs' }));

// ---------------------------------------------------------------- its last runs

/** The last runs on a target (read from Core too, so a quiet app still shows its history). */
export function RecentRuns(p: { type: TargetType; id: string; rows?: number; title?: string; all?: string }) {
  const older = useRead(() => read('ListActivity', { target: { type: p.type, id: p.id }, limit: 12 }), [p.type, p.id], {
    fallback: [],
  });
  const updates = useValue(store.updates);
  const list = useMemo(() => {
    const live = updates.filter((u) => u.target.id === p.id);
    const seen = new Set(live.map((u) => u.id));
    return [...live, ...(older.value ?? []).filter((u) => !seen.has(u.id))].sort((a, b) => b.start_ts - a.start_ts).slice(0, p.rows ?? 6);
  }, [updates, older.value, p.id, p.rows]);
  const known = list.length > 0 || older.value !== undefined;
  return (
    <Section
      title={p.title ?? t('parts.recentRuns')}
      description={!list.length && known && !older.fault ? t('parts.nothingHasRunHereYet') : undefined}
      actions={
        <A href={p.all ?? '/activity'} morph={false} className={textXs}>
          {t('parts.allRuns')}
        </A>
      }
      flush
    >
      {older.fault && !list.length ? (
        <div className="p-3">
          <FaultNotice of={older} />
        </div>
      ) : !known ? (
        <p role="status" className="px-5 py-3 text-ui text-muted-foreground">
          {t('parts.readingItsRuns')}
        </p>
      ) : list.length ? (
        <div className="divide-y divide-border">
          {list.map((u) => (
            <RunRow key={u.id} u={u} on={u.target.id !== p.id ? u.target_name : undefined} />
          ))}
        </div>
      ) : null}
    </Section>
  );
}

// ---------------------------------------------------------------- open alerts

/** A row's tile: an icon on its tone (failed, wants the person, or quiet), its word for readers when the tone says one. */
export function RowTile({ icon: I, tone, label }: { icon: Icon; tone?: 'fail' | 'warn'; label?: string }) {
  return (
    <span
      role={label ? 'img' : undefined}
      aria-label={label}
      className={cn(
        'grid size-9 shrink-0 place-items-center rounded-md',
        tone === 'fail'
          ? 'bg-destructive/12 text-destructive-text'
          : tone === 'warn'
            ? 'bg-warning/15 text-warning-text'
            : 'bg-muted text-muted-foreground',
      )}
    >
      <I aria-hidden="true" className="size-4.5" />
    </span>
  );
}

/** A row of a side list: its tile, what it is, why when there is more to say, a quiet line under it; the whole row is a link. */
export function SideRow({
  href,
  lead,
  over,
  title,
  body,
  line,
}: {
  href: string;
  lead: ReactNode;
  over?: ReactNode;
  title: ReactNode;
  /** why, in full */
  body?: ReactNode;
  line?: ReactNode;
}) {
  return (
    <A href={href} morph={false} className="flex min-w-0 items-start gap-3 px-5 py-2.5 text-ui hover:bg-accent focus-visible:focus-ring">
      {lead}
      <span className="grid min-w-0 flex-1 gap-0.5">
        {over ? <span className="text-meta text-muted-foreground">{over}</span> : null}
        <span className="break-words text-foreground">{title}</span>
        {body ? <span className="text-pretty wrap-anywhere text-muted-foreground">{body}</span> : null}
        {line ? <span className="break-words text-meta text-muted-foreground">{line}</span> : null}
      </span>
    </A>
  );
}

/**
 * One open alert as a row, in the words and icon every alert row has: its type's icon on a tile in its level's tone,
 * what happened, the alert's own words of why, then where and for how long; a press opens that alert. `over`: a line over it (an alert of something
 * else that matters here: "On its server"); `here`: the alert is on the page's own thing, so its name is not said again.
 */
export function AlertRow({ alert: a, over, here }: { alert: any; over?: string; here?: boolean }) {
  useValue(tick);
  const said = alertSaid(a, (x) => ALERT_WORDS[x]);
  return (
    <SideRow
      href={alertRecordPath(a)}
      lead={
        <RowTile
          icon={alertIcon(a.type, a.target?.type)}
          tone={a.level === 'Critical' ? 'fail' : a.level === 'Warning' ? 'warn' : undefined}
          label={alertLevelWord(a.level)}
        />
      }
      over={over}
      title={said.title}
      body={said.body}
      line={[here ? '' : a.target_name, a.ts ? span(now() - a.ts) : ''].filter(Boolean).join(' · ')}
    />
  );
}

/** The open alerts on these targets, worst first. `also`: other targets whose alerts matter here (its server's), said so. */
export function OpenAlerts(p: { ids: string[]; title?: string; also?: { ids: string[]; label: string }; name?: string }) {
  const alerts = useValue(store.alerts);
  const own = alerts.filter((a) => p.ids.includes(a.target?.id));
  const list = [
    ...own.map((a) => ({ a, near: false })),
    ...alerts.filter((a) => p.also?.ids.includes(a.target?.id)).map((a) => ({ a, near: true })),
  ].sort((x, y) => levelRank(x.a.level) - levelRank(y.a.level) || (y.a.ts ?? 0) - (x.a.ts ?? 0));
  return (
    <Section
      title={
        <span className="inline-flex items-baseline gap-2">
          {p.title ?? t('parts.openAlerts')}
          {own.length ? <span className="text-muted-foreground tabular-nums">{own.length}</span> : null}
        </span>
      }
      description={!own.length && p.name ? t('parts.noneOnName', { name: p.name }) : undefined}
      actions={
        <A href="/alerts" morph={false} className={textXs}>
          {t('parts.allAlerts')}
        </A>
      }
      flush
    >
      {list.length ? (
        <div className="divide-y divide-border">
          {list.map((x) => (
            <AlertRow key={x.a.id} alert={x.a} over={x.near ? p.also!.label : undefined} />
          ))}
        </div>
      ) : (
        <p className="px-5 py-3 text-ui text-muted-foreground">{t('parts.noneOpen')}</p>
      )}
    </Section>
  );
}

// ---------------------------------------------------------------- the last runs as bars

const runMs = (u: UpdateItem) => (u.end_ts ?? now()) - u.start_ts;

/** "12 runs, 1 failed, usually 14 s": what the bars say, in a line (the usual time is the median of the good ones). */
export function runFacts(runs: UpdateItem[]): string {
  if (!runs.length) return '';
  const done = runs.filter((u) => u.status === 'Complete');
  const failed = done.filter(runFailed).length;
  const ok = done
    .filter((u) => u.success)
    .map(runMs)
    .sort((a, b) => a - b);
  const usual = ok.length ? ok[Math.floor(ok.length / 2)] : undefined;
  return [
    t('count.run', { n: runs.length }),
    failed ? t('parts.failedFailed2', { failed }) : done.length ? t('parts.noneFailed') : '',
    usual !== undefined ? t('parts.usuallyDuration', { duration: duration(usual) }) : '',
  ]
    .filter(Boolean)
    .join(', ');
}

/**
 * The last runs, oldest on the left: each bar's height is how long it took, in the chosen colour (`--mark`, the first
 * series) when it went well, red when it failed, the working colour (`--signal`) while it runs. On a wide card the bars
 * keep a slim width (each at most 1.5rem, spread across the row), never slabs. Each bar opens its run.
 */
export function RunBars(p: { runs: UpdateItem[]; label: string; count?: number; words?: (u: UpdateItem) => string }) {
  useValue(tick);
  const places = p.count ?? 30;
  const shown = p.runs.slice(0, places).reverse();
  const longest = Math.max(1, ...shown.map(runMs));
  const empty = Math.max(0, places - shown.length);
  const say = (u: UpdateItem) => {
    const what = p.words ? p.words(u) : opWords(u.operation);
    const how = runTiming(u, 'chart');
    return `${what}: ${how}, ${dateTime(u.start_ts)}`;
  };
  return (
    <div className="grid w-full gap-1.5">
      <div role="list" aria-label={p.label} className="flex h-16 items-end justify-between gap-[3px]">
        {Array.from({ length: empty }, (_, i) => (
          <span key={`e${i}`} aria-hidden="true" className="h-1 min-w-0 max-w-6 flex-1 rounded-xs bg-muted" />
        ))}
        {shown.map((u) => {
          const o = runOutcome(u);
          return (
            <A
              key={u.id}
              href={`/activity/${u.id}`}
              role="listitem"
              data-out={o}
              morph={false}
              title={say(u)}
              aria-label={say(u)}
              style={{ height: `${Math.max(6, Math.round((runMs(u) / longest) * 100))}%` }}
              className={cn(
                'min-w-0 max-w-6 flex-1 rounded-xs hover:opacity-80 focus-visible:focus-ring',
                o === 'failed'
                  ? 'bg-destructive'
                  : o === 'running'
                    ? 'bg-signal'
                    : o === 'cancelled'
                      ? 'bg-muted-foreground/40'
                      : 'bg-mark',
              )}
            />
          );
        })}
      </div>
      {shown.length ? (
        <div aria-hidden="true" className="flex justify-between gap-2 text-meta text-muted-foreground tabular-nums">
          <span>{ago(shown[0]!.start_ts)}</span>
          <span>{t('parts.theLongestDuration', { duration: duration(longest) })}</span>
          <span>{ago(shown[shown.length - 1]!.start_ts)}</span>
        </div>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------- the latest log lines

const hms = (ts: number) =>
  new Date(ts).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
const levelOf = (it: string) =>
  /\b(fatal|panic|error|err|exception|failed|traceback)\b/i.test(it)
    ? 'error'
    : /\b(warn|warning|deprecated)\b/i.test(it)
      ? 'warn'
      : 'info';
type Line = { id: string; ts: number; source: string; text: string; level: string };

/**
 * The latest lines its containers printed, followed live: the streams the Logs tab reads (each asks Core for the Logs
 * permission on what it follows), the last few lines of each, merged by time, newest at the foot.
 */
export function LogTail(p: {
  sources: LogSource[];
  label: string;
  href: string;
  lines?: number;
  empty?: string;
  onOpen?: (e: MouseEvent<HTMLAnchorElement>) => void;
}) {
  const n = p.lines ?? 12;
  const [lines, setLines] = useState<Line[]>([]);
  const [error, setError] = useState('');
  const key = useMemo(() => JSON.stringify(p.sources), [p.sources]);
  useEffect(() => {
    setLines([]);
    setError('');
    let seq = 0;
    const handles: StreamHandle[] = [];
    for (const s of p.sources) {
      const service = s.follow === 'service';
      const params = service
        ? { ...s.scope, service: s.service ?? s.source, tail: n, timestamps: true }
        : { ...s.scope, container: s.container, tail: n, timestamps: true };
      const add = (d: { ts?: number; text: string }) =>
        setLines((cur) => {
          const next = [...cur, { id: `t${seq++}`, ts: d.ts ?? Date.now(), source: s.source, text: d.text, level: levelOf(d.text) }];
          if (next.length > 1 && next[next.length - 1]!.ts < next[next.length - 2]!.ts) next.sort((a, b) => a.ts - b.ts);
          return next.slice(-n);
        });
      handles.push(openStream(service ? 'service_logs' : 'container_logs', params, add, (r) => r.error && setError(r.error)));
    }
    return () => handles.forEach((h) => h.close());
    // the streams follow what the sources name, not each new array of them
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, n]);
  const names = [...new Set(p.sources.map((s) => s.source))];
  const many = names.length > 1;
  return (
    <Section
      title={t('parts.latestLogLines')}
      description={
        p.sources.length
          ? t('parts.sourcesLiveTheLast', { names: names.slice(0, 3).join(', '), more: Math.max(0, names.length - 3), n })
          : undefined
      }
      actions={
        <A href={p.href} onClick={p.onOpen} morph={false} className={textXs}>
          {t('parts.allLogs')}
        </A>
      }
      flush
    >
      {!p.sources.length ? (
        <p className="px-5 py-3 text-ui text-muted-foreground">{p.empty ?? t('parts.nothingRunsNowSoNothing')}</p>
      ) : error && !lines.length ? (
        <p className="px-5 py-3 text-ui text-muted-foreground">{t('parts.itsLogsCouldNotBe', { error })}</p>
      ) : (
        // a log is a stream: a new line is at the foot and the oldest goes at the top, at once (nothing slides)
        <div role="log" aria-label={p.label} data-stream="" className="grid gap-0.5 overflow-x-auto px-5 py-3 font-mono text-meta">
          {lines.length ? (
            lines.map((l) => (
              <div key={l.id} data-level={l.level} className="flex min-w-0 gap-3 whitespace-pre">
                <span className="shrink-0 text-muted-foreground tabular-nums">{hms(l.ts)}</span>
                {many ? <span className="shrink-0 text-muted-foreground">{l.source}</span> : null}
                <span
                  className={l.level === 'error' ? 'text-destructive-text' : l.level === 'warn' ? 'text-warning-text' : 'text-foreground'}
                >
                  {l.text}
                </span>
              </div>
            ))
          ) : (
            <p className="text-muted-foreground">{t('parts.waitingForALine')}</p>
          )}
        </div>
      )}
    </Section>
  );
}

// ---------------------------------------------------------------- live load

/** Under this share of one core a CPU line is flat at zero: it says nothing its figure does not. */
export const IDLE_CPU = 0.5;
/** a series that hardly moved (memory within 3% or half a MB): a line would be flat */
export const flatSeries = (xs: number[], idle?: number) => {
  if (!xs.length) return true;
  const hi = Math.max(...xs);
  return idle !== undefined ? hi < idle : hi - Math.min(...xs) <= Math.max(0.5, hi * 0.03);
};
/** how long the readings cover, in a few words ("40 s", "2 min") */
export const spanWords = (ts: number[]) => {
  const s = Math.max(1, Math.round(((ts[ts.length - 1] ?? 0) - (ts[0] ?? 0)) / 1000));
  return s < 90 ? `${s} ${t('when.s')}` : `${Math.round(s / 60)} ${t('when.m')}`;
};

// ---------------------------------------------------------------- what it publishes

export interface PublishedPort {
  public: number;
  private: number;
  type: string;
  /** the service that publishes it (an app's) */
  service?: string;
}

/** Container ports that speak the web, by habit: a link opens them; any other port is said, not linked. */
const WEB = new Set([80, 81, 2368, 3000, 3001, 4000, 4200, 5000, 5173, 8000, 8008, 8080, 8081, 8088, 8090, 8384, 8888, 9000, 9090]);
const TLS = new Set([443, 8443, 9443]);
export const portHref = (host: string, x: PublishedPort) =>
  x.type !== 'tcp'
    ? undefined
    : TLS.has(x.private)
      ? `https://${host}:${x.public}`
      : WEB.has(x.private)
        ? `http://${host}:${x.public}`
        : undefined;

/** The published ports of a container's port list (Docker's), each said once (its IPv4 and IPv6 bindings are one). */
export function publishedOf(
  list: { public_port?: number; private_port: number; type: string }[] | undefined,
  service?: string,
): PublishedPort[] {
  const out: PublishedPort[] = [];
  for (const x of list ?? [])
    if (x.public_port && !out.some((y) => y.public === x.public_port && y.type === x.type))
      out.push({ public: x.public_port, private: x.private_port, type: x.type, service });
  return out;
}
