/**
 * What each type's rows and cards say, from real data (the list item, and the page's batched reads in
 * lib/list-data.ts): a column each, compact, the same cells in a row and on a card.
 *
 *   RunStrip      the last twelve runs, oldest to newest: a bar each, its height its time, red where it failed
 *   LoadCell      a live line (the last five minutes) and the figure now: an app's CPU and memory; a series that idles
 *                 (CPU at about zero, memory that hardly moves) is its figure alone, no flat line
 *   ServiceDots   an app's services, a mark each in its state
 *   TagChips      a resource's tags in their colours (a press filters the list by one)
 *   columnsOf     each type's columns (label, width, cell); `viz` ones lead a card, the rest sit inline under them
 */
import { useMemo, type ReactNode } from 'react';
import type { ResourceType } from '@vigil/shared';
import { Badge } from '@/etro/ui/badge';
import { Progress } from '@/etro/ui/progress';
import { Sparkline } from '@/etro/ui/sparkline';
import { cn } from '@/etro/lib/utils';
import { StateMark, stateWord } from './StateMark';
import { SecretsChangedMark } from './SecretsSection';
import { store, type ListItem } from '../lib/store';
import { useValue } from '../lib/signal';
import { ago, bytes, duration, num, opWords, pct, tick } from '../lib/format';
import { evenly, serverSeries, type ActivityData, type LoadData, type Run } from '../lib/list-data';
import { runFailed, runOutcome, runSaid } from '../lib/runs';
import { tagColor } from '../lib/tags';
import { t, lower, locale } from '../i18n';

export interface ListData {
  activity: ActivityData;
  load: LoadData;
}
export interface Col {
  label: string;
  /** about how wide it draws, in px: the table lets it go when it has no room (least useful first) */
  px: number;
  num?: boolean;
  /** a picture (a strip, a line, meters): it leads a card */
  viz?: boolean;
  /** only on a card, or only in a row (default: both) */
  only?: 'card' | 'row';
  /** in a row: after the tags (an app's last deploy) */
  tail?: boolean;
  /** when rows stack (a phone): no name beside it, it rides at the end of the row's first line (a strip its own label names) */
  bare?: boolean;
  cell: (r: ListItem, d: ListData) => ReactNode;
}

/** Quiet words: a dash, "never", a second figure. */
const Quiet = ({ children }: { children: ReactNode }) => <span className="text-muted-foreground">{children}</span>;
const Dash = () => <Quiet>—</Quiet>;

const SLOTS = 12;
const TONE = { running: 'bg-foreground', ok: 'bg-muted-foreground/60', cancelled: 'bg-border-strong', failed: 'bg-destructive' } as const;

/** The last runs, oldest to newest (empty slots first): a bar each, height its time against the longest shown. */
function RunStrip({ runs, label }: { runs: Run[]; label: string }) {
  useValue(tick);
  const shown = runs.slice(0, SLOTS).reverse();
  const took = (r: Run) => (r.end_ts ?? Date.now()) - r.start_ts;
  const longest = Math.max(1, ...shown.map(took));
  const failed = shown.filter(runFailed).length;
  const cancelled = shown.filter((run) => runOutcome(run) === 'cancelled').length;
  return (
    <span
      role="img"
      aria-label={
        runs.length
          ? t('parts.labelTheLastMinOther', { label, min: shown.length, failed, cancelled })
          : t('parts.labelNoRunsYet', { label })
      }
      className="inline-flex h-5 items-end gap-0.5"
    >
      {Array.from({ length: SLOTS - shown.length }, (_, i) => (
        <i key={`e${i}`} className="h-0.5 w-1.5 rounded-full bg-border" />
      ))}
      {shown.map((r) => {
        // a square root, so a short run next to a long one still shows
        const h = r.status !== 'Complete' ? 1 : Math.max(0.18, Math.sqrt(took(r) / longest));
        return (
          <i
            key={r.id}
            title={`${opWords(r.operation)}: ${runSaid(r)}${r.status === 'Complete' ? `, ${duration(took(r))}` : ''}, ${ago(r.start_ts)}`}
            style={{ height: `${h * 100}%` }}
            className={cn(
              'w-1.5 rounded-full transition-[height] duration-(--etro-dur-morph) ease-morph reduced:transition-none',
              TONE[runOutcome(r)],
            )}
          />
        );
      })}
    </span>
  );
}

/** Under this share of one core a CPU line is flat at zero: it says nothing its figure does not. */
const IDLE_CPU = 0.5;
/** a series that hardly moved (memory within 3% or half a MB): a line would be flat */
const flatSeries = (xs: number[], idle?: number) => {
  if (!xs.length) return true;
  const hi = Math.max(...xs);
  return idle !== undefined ? hi < idle : hi - Math.min(...xs) <= Math.max(0.5, hi * 0.03);
};

/** where a line or a meter would be when there is no figure: an empty track, so the dash sits where a figure does */
const NoTrack = () => <span aria-hidden="true" className="block h-px w-full bg-border" />;

/** a figure now and its last minutes as a line (nothing running: a dash at the end of an empty track) */
function LoadLine({ values, now, text, label }: { values: number[]; now: number | null | undefined; text: string; label: string }) {
  const known = now !== null && now !== undefined;
  return (
    <span className="inline-flex w-full min-w-0 items-center gap-2">
      <span className="min-w-0 flex-1">
        {values.length > 1 && known ? <Sparkline data={values} label={label} height={18} locale={locale()} /> : known ? null : <NoTrack />}
      </span>
      <span className="shrink-0 tabular-nums">{known ? text : <Dash />}</span>
    </span>
  );
}

function LoadCell({ r, d, k }: { r: ListItem; d: ListData; k: 'cpu' | 'mem' }) {
  const load = d.load.of(r.id);
  const points = useMemo(() => (load?.points ?? []).map((x) => (k === 'cpu' ? x[1] : x[2])), [load, k]);
  const values = useMemo(() => evenly((load?.points ?? []).map((x) => ({ ts: x[0], v: k === 'cpu' ? x[1] : x[2] }))), [load, k]);
  const now = k === 'cpu' ? load?.cpu : load?.mem_mb;
  // an idle series draws no line (a flat line says nothing its figure does not)
  const idle = flatSeries(points, k === 'cpu' ? IDLE_CPU : undefined);
  return (
    <LoadLine
      values={idle ? [] : values}
      now={now}
      text={k === 'cpu' ? pct(now ?? 0, (now ?? 0) < 10 ? 1 : 0) : bytes((now ?? 0) * 1048576)}
      label={t('parts.nameVTheLast5', { name: r.name, k })}
    />
  );
}

/** its last deploy failed (after any that went well): "Failed 2 minutes ago", in red */
function FailedDeploy({ runs, deployed, fallback }: { runs: Run[]; deployed?: number; fallback: ReactNode }) {
  const last = runs.find((u) => /^Deploy/.test(u.operation) && u.status === 'Complete');
  if (!last || !runFailed(last) || (deployed && last.start_ts < deployed)) return <>{fallback}</>;
  return (
    <span className="text-destructive-text" title={t('parts.theLastDeployFailedAgo', { ago: ago(last.start_ts) })}>
      {t('parts.failedAgo', { ago: ago(last.start_ts) })}
    </span>
  );
}

const levelTone = (level: string | undefined) =>
  level === 'Critical' ? 'text-destructive-text' : level === 'Warning' ? 'text-warning-text' : undefined;

function ServerLoad({ r, d, k }: { r: ListItem; d: ListData; k: 'cpu' | 'mem' }) {
  const stats = useValue(store.stats);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const values = useMemo(() => evenly(serverSeries(d.load, r.id, k), 10 * 60_000, 40), [stats, d.load, r.id, k]);
  const now = r.state === 'Ok' ? (k === 'cpu' ? r.info.cpu_perc : r.info.mem_perc) : null;
  return (
    <span className={cn('block w-full', levelTone(r.info.levels?.[k]))}>
      <LoadLine values={values} now={now} text={pct(now)} label={t('parts.nameVTheLast10', { name: r.name, k })} />
    </span>
  );
}

/** a share as a meter and its figure, laid out as CPU's and memory's line and figure (the figure at the right) */
function Meter({ value, text, title, className }: { value: number | null; text: ReactNode; title?: string; className?: string }) {
  return (
    <span className={cn('inline-flex w-full min-w-0 items-center gap-2', className)} title={title}>
      <span className="min-w-0 flex-1">
        {value !== null ? <Progress value={Math.round(value * 100)} aria-label={title ?? String(text)} /> : <NoTrack />}
      </span>
      <span className="shrink-0 tabular-nums">{text}</span>
    </span>
  );
}

/** a disk's use */
function DiskCell({ r }: { r: ListItem }) {
  const known = r.state === 'Ok' && r.info.disk_perc !== undefined;
  return (
    <Meter
      value={known ? (r.info.disk_perc ?? 0) / 100 : null}
      text={known ? pct(r.info.disk_perc) : <Dash />}
      className={levelTone(r.info.levels?.disk)}
    />
  );
}

/** an app's services, a mark each in its state, and how many run */
function ServiceDots({ r, d }: { r: ListItem; d: ListData }) {
  const services = d.load.of(r.id)?.services;
  // before the first reading: the list item's counts
  const total = services?.length ?? (r.info.services ?? []).length;
  const running = services?.filter((s) => s.running > 0).length ?? r.info.services_running ?? 0;
  return (
    <span className="inline-flex min-w-0 items-center gap-2">
      <span className="tabular-nums">
        {running}
        <Quiet>/{total}</Quiet>
      </span>
      {services?.length ? (
        <span className="inline-flex min-w-0 items-center gap-0.5 overflow-hidden" aria-hidden="true">
          {services.slice(0, 12).map((s) => (
            <span
              key={s.name}
              className="inline-flex"
              title={`${s.name}: ${
                s.containers
                  ? s.containers > 1
                    ? t('parts.runningOfContainersRunning', { running: s.running, containers: s.containers })
                    : lower(stateWord(s.state))
                  : t('parts.noContainer2')
              }`}
            >
              <StateMark state={s.state} bare />
            </span>
          ))}
        </span>
      ) : null}
    </span>
  );
}

/** an alerter's last 24 hours, an hour a bar (its height the sends; red where one failed) */
export function SendStrip({ r, d }: { r: ListItem; d: Pick<ListData, 'activity'> }) {
  const sum = d.activity.deliveriesOf(r.id);
  const hours = sum?.hours?.length ? sum.hours : Array.from({ length: 24 }, () => ({ ok: 0, failed: 0 }));
  const top = Math.max(1, ...hours.map((h) => h.ok + h.failed));
  return (
    <span
      role="img"
      aria-label={t('parts.nameOkSentAndFailed', { name: r.name, ok: sum?.ok ?? 0, failed: sum?.failed ?? 0 })}
      className="inline-flex h-5 items-end gap-px"
    >
      {hours.map((h, i) => {
        const n = h.ok + h.failed;
        return (
          <i
            key={i}
            style={{ height: n ? `${Math.max(0.25, n / top) * 100}%` : undefined }}
            className={cn('w-1 rounded-full', n ? (h.failed ? 'bg-destructive' : 'bg-muted-foreground/60') : 'h-0.5 bg-border')}
          />
        );
      })}
    </span>
  );
}

/** when it last ran, and how that went */
function LastRun({ runs, fallback }: { runs: Run[]; fallback?: number }) {
  const last = runs[0];
  if (!last) return <Quiet>{fallback ? ago(fallback) : t('parts.never')}</Quiet>;
  const outcome = runOutcome(last);
  if (outcome === 'running') return <span>{t('parts.runningNow')}</span>;
  if (outcome === 'cancelled') return <Quiet>{t('parts.cancelledAgo', { ago: ago(last.start_ts) })}</Quiet>;
  const failed = outcome === 'failed';
  return (
    <span className={failed ? 'text-destructive-text' : undefined}>
      {ago(last.start_ts)}
      {failed ? t('parts.failed3') : ''}
    </span>
  );
}

/** an app's newer images: a badge in the accent's tint ("2 updates", "1.29.4 out"), "Up to date" once deployed and
 * checked, a dash before its first deploy */
function ImageUpdates({ r }: { r: ListItem }) {
  const i = r.info;
  const n = (i.services_with_update ?? []).length || (i.update_available || i.newer_tag ? 1 : 0);
  if (!n) return r.state === 'NotDeployed' || (r.type === 'App' && !i.last_deployed_at) ? <Dash /> : <Quiet>{t('parts.upToDate')}</Quiet>;
  const title = i.newer_tag
    ? t('parts.newerTagIsOut', { newer_tag: i.newer_tag })
    : (i.services_with_update ?? []).length
      ? t('parts.aNewerImageForJoin', { join: (i.services_with_update as string[]).join(', ') })
      : t('parts.theRegistryHasANewer');
  return (
    <Badge variant="outline" className="border-mark-edge bg-mark-wash" title={title}>
      {i.newer_tag ? t('parts.newerTagOut', { newer_tag: i.newer_tag }) : t('parts.nUpdates', { n })}
    </Badge>
  );
}

/** A resource's tags in their colours. With `onPick`, a press on one filters by it (a pointer shortcut, kept out of
 * the tab order: the list's own tag filter is the way there by keyboard). */
export function TagChips({ ids, onPick }: { ids: string[]; onPick?: (id: string) => void }) {
  const all = useValue(store.tags);
  const tags = ids.map((id) => all.find((x) => x.id === id)).filter((x): x is (typeof all)[number] => !!x);
  if (!tags.length) return null;
  return (
    <span className="inline-flex min-w-0 flex-wrap items-center gap-1">
      {tags.map((it) => (
        <Badge
          key={it.id}
          variant="outline"
          data-tag={it.name}
          title={onPick ? t('parts.showOnlyName', { name: it.name }) : undefined}
          className={cn('gap-1.5 font-normal', onPick && 'cursor-pointer hover:border-mark-edge')}
          onClick={
            onPick
              ? (e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  onPick(it.id);
                }
              : undefined
          }
        >
          <i aria-hidden="true" className="size-2 rounded-full" style={{ background: tagColor(it.color) }} />
          {it.name}
        </Badge>
      ))}
    </span>
  );
}

const srvName = (r: ListItem) =>
  r.info.server_name ?? (r.info.server_id ? (store.lists().Server.find((s) => s.id === r.info.server_id)?.name ?? '—') : '—');
const usual = (runs: Run[]) => {
  const xs = runs
    .filter((r) => r.status === 'Complete' && r.success && r.end_ts)
    .map((r) => r.end_ts! - r.start_ts)
    .sort((a, b) => a - b);
  return xs.length ? duration(xs[Math.floor(xs.length / 2)]) : '—';
};
const strip = (label: () => string): Col => ({
  get label() {
    return label();
  },
  px: 132,
  viz: true,
  bare: true,
  cell: (r, d) => <RunStrip runs={d.activity.runsOf(r.id)} label={`${r.name}, ${lower(label())}`} />,
});
const usualCol: Col = {
  get label() {
    return t('parts.usualTime2');
  },
  px: 96,
  num: true,
  cell: (r, d) => <span className="tabular-nums">{usual(d.activity.runsOf(r.id))}</span>,
};
const server: Col = {
  get label() {
    return t('parts.server');
  },
  px: 120,
  cell: (r) => srvName(r),
};
const Mono = ({ children }: { children: ReactNode }) => <span className="font-mono text-meta">{children}</span>;

/** a sandbox's published ports, as msb lists them ("127.0.0.1:8080->80/tcp"): the first as 8080 → 80, then how many more */
function PortsCell({ ports }: { ports: string[] }) {
  if (!ports.length) return <Dash />;
  const m = /:(\d+)->(\d+)/.exec(ports[0]!);
  return (
    <span className="font-mono text-meta tabular-nums" title={ports.join('\n')}>
      {m ? `${m[1]} → ${m[2]}` : ports[0]}
      {ports.length > 1 ? <Quiet>{` +${ports.length - 1}`}</Quiet> : null}
    </span>
  );
}

/** Each type's columns, in the order they read. */
export function columnsOf(it: ResourceType): Col[] {
  switch (it) {
    case 'App':
      return [
        server,
        {
          get label() {
            return t('parts.services');
          },
          px: 120,
          viz: true,
          cell: (r, d) => <ServiceDots r={r} d={d} />,
        },
        {
          label: 'CPU',
          px: 140,
          viz: true,
          num: true,
          only: 'card',
          cell: (r, d) => <LoadCell r={r} d={d} k="cpu" />,
        },
        {
          get label() {
            return t('parts.memory');
          },
          px: 140,
          viz: true,
          num: true,
          only: 'card',
          cell: (r, d) => <LoadCell r={r} d={d} k="mem" />,
        },
        {
          get label() {
            return t('parts.images');
          },
          px: 120,
          cell: (r) => <ImageUpdates r={r} />,
        },
        {
          get label() {
            return t('parts.lastDeploy');
          },
          px: 150,
          tail: true,
          cell: (r, d) => (
            <span className="inline-flex min-w-0 items-center gap-1.5">
              <SecretsChangedMark names={r.info.secrets_changed} lead />
              <FailedDeploy
                runs={d.activity.runsOf(r.id)}
                deployed={r.info.last_deployed_at}
                fallback={r.info.last_deployed_at ? ago(r.info.last_deployed_at) : <Quiet>{t('parts.never')}</Quiet>}
              />
              {r.info.changed ? (
                <span className="text-warning-text" title={t('parts.itsFilesChangedSinceIt')}>
                  {' · '}
                  {t('parts.filesChanged')}
                </span>
              ) : null}
            </span>
          ),
        },
      ];
    case 'Server':
      return [
        { label: 'CPU', px: 150, viz: true, num: true, cell: (r, d) => <ServerLoad r={r} d={d} k="cpu" /> },
        {
          get label() {
            return t('parts.memory');
          },
          px: 150,
          viz: true,
          num: true,
          cell: (r, d) => <ServerLoad r={r} d={d} k="mem" />,
        },
        {
          get label() {
            return t('parts.disk');
          },
          px: 150,
          viz: true,
          num: true,
          cell: (r) => <DiskCell r={r} />,
        },
        {
          get label() {
            return t('parts.containers');
          },
          px: 96,
          num: true,
          // its agent runs with Docker off: no containers to count, and it says so
          cell: (r) =>
            r.info.docker === false ? (
              <Quiet>{t('server.dockerOff')}</Quiet>
            ) : (
              <span className="tabular-nums">
                {r.info.containers_running ?? 0}
                <Quiet>/{r.info.containers ?? 0}</Quiet>
              </span>
            ),
        },
        {
          get label() {
            return t('parts.agent');
          },
          px: 120,
          cell: (r) =>
            r.info.connection ? (
              <span>
                {r.info.connection} · v{r.info.version ?? '?'}
                {/* a newer agent in the release channel: said beside its version (Settings › Core upgrades) */}
                {r.info.version_newer ? (
                  <span className="text-warning-text" title={t('parts.agentVersionNewerIsOut', { version_newer: r.info.version_newer })}>
                    {' ' + t('parts.versionNewerOut', { version_newer: r.info.version_newer })}
                  </span>
                ) : null}
              </span>
            ) : (
              // its state already says Unreachable: the agent's column does not say it again (the cause on hover)
              <span className="text-muted-foreground" title={r.info.error ?? t('parts.notConnected')}>
                —
              </span>
            ),
        },
        {
          get label() {
            return t('parts.address');
          },
          px: 140,
          cell: (r) => (r.info.local ? t('parts.coreSOwnHost') : r.info.address || r.info.region || <Dash />),
        },
      ];
    case 'Build':
      return [
        {
          get label() {
            return t('parts.version');
          },
          px: 80,
          cell: (r) => <span className="tabular-nums">{r.info.version ?? '0.0.0'}</span>,
        },
        strip(() => t('fleet.builds')),
        {
          get label() {
            return t('parts.image');
          },
          px: 160,
          cell: (r) => <Mono>{r.info.image || '—'}</Mono>,
        },
        {
          get label() {
            return t('parts.built');
          },
          px: 130,
          cell: (r, d) => <LastRun runs={d.activity.runsOf(r.id)} fallback={r.info.last_built_at} />,
        },
        usualCol,
        {
          get label() {
            return t('parts.source');
          },
          px: 160,
          cell: (r) => (r.info.repo ? `${r.info.repo}${r.info.branch ? ` @ ${r.info.branch}` : ''}` : t('parts.dockerfileHere')),
        },
        {
          get label() {
            return t('parts.runsOn');
          },
          px: 120,
          cell: (r) => r.info.build_machine ?? r.info.server_name ?? <Quiet>{t('parts.coresHost')}</Quiet>,
        },
      ];
    case 'Swarm':
      return [
        {
          get label() {
            return t('parts.nodes');
          },
          px: 130,
          viz: true,
          cell: (r) => <Ratio n={r.info.nodes_ready ?? 0} of={r.info.nodes ?? 0} what={t('parts.ratioReady')} />,
        },
        {
          get label() {
            return t('parts.services');
          },
          px: 130,
          viz: true,
          cell: (r) => <Ratio n={r.info.services_healthy ?? 0} of={r.info.services ?? 0} what={t('parts.ratioHealthy')} />,
        },
        {
          get label() {
            return t('parts.apps');
          },
          px: 64,
          num: true,
          cell: (r) => <span className="tabular-nums">{r.info.apps ?? 0}</span>,
        },
        {
          get label() {
            return t('parts.manager');
          },
          px: 130,
          cell: (r) => r.info.manager_server ?? <Quiet>{t('parts.noneReachable')}</Quiet>,
        },
        {
          get label() {
            return t('parts.checked');
          },
          px: 110,
          cell: (r) => (r.info.checked_at ? ago(r.info.checked_at) : <Quiet>{t('parts.never')}</Quiet>),
        },
      ];
    case 'Sandbox':
      // its image is the name's second line in a row; a card says it here
      return [
        server,
        {
          get label() {
            return t('parts.image');
          },
          px: 160,
          only: 'card',
          cell: (r) => <Mono>{r.info.image || '—'}</Mono>,
        },
        {
          get label() {
            return t('parts.size');
          },
          px: 130,
          cell: (r) => (
            <span className="tabular-nums">
              {t('parts.cpusVcpuMemwords', { cpus: r.info.cpus ?? 1, memWords: memWords(r.info.memory_mib) })}
            </span>
          ),
        },
        {
          get label() {
            return t('sandbox.ports');
          },
          px: 110,
          cell: (r) => <PortsCell ports={(r.info.ports as string[] | undefined) ?? []} />,
        },
        strip(() => t('parts.runs')),
        {
          get label() {
            return t('sandbox.deployedLabel');
          },
          px: 110,
          num: true,
          tail: true,
          cell: (r) =>
            r.info.last_deployed_at ? (
              <span className="text-muted-foreground">{ago(r.info.last_deployed_at)}</span>
            ) : (
              <Quiet>{t('sandbox.notDeployedYet')}</Quiet>
            ),
        },
      ];
    default:
      return [];
  }
}

/** 512 MiB, 2 GiB */
export const memWords = (mib?: number) =>
  !mib
    ? '—'
    : mib >= 1024 && mib % 1024 === 0
      ? `${mib / 1024} GiB`
      : mib >= 1024
        ? `${num(mib / 1024, { min: 1, max: 1 })} GiB`
        : `${mib} MiB`;

/** n of a whole as a short meter and its figures */
function Ratio({ n, of, what }: { n: number; of: number; what: string }) {
  return (
    <Meter
      value={of ? n / of : 0}
      title={t('parts.nOfOfWhat', { n, of, what })}
      text={
        <>
          {n}
          <Quiet>/{of}</Quiet>
        </>
      }
    />
  );
}

/** A card's body: its pictures first (a strip, live lines, meters), then its facts inline, a label beside each. */
export function CardBody({ r, d, cols }: { r: ListItem; d: ListData; cols: Col[] }) {
  const shown = cols.filter((c) => c.only !== 'row');
  const viz = shown.filter((c) => c.viz);
  const rest = shown.filter((c) => !c.viz);
  return (
    <>
      {viz.length ? (
        <div className={cn('grid gap-3', viz.length > 1 && 'grid-cols-2')}>
          {viz.map((c) => (
            <div key={c.label} className="grid min-w-0 gap-1">
              <span className="text-meta text-muted-foreground">{c.label}</span>
              {c.cell(r, d)}
            </div>
          ))}
        </div>
      ) : null}
      {rest.length ? (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-ui">
          {rest.map((c) => (
            <div key={c.label} className="contents">
              <dt className="text-muted-foreground">{c.label}</dt>
              <dd className="min-w-0 truncate">{c.cell(r, d)}</dd>
            </div>
          ))}
        </dl>
      ) : null}
    </>
  );
}
