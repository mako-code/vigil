/**
 * An app's services: the list in a card (the Overview's, and the Services tab of an app on a swarm) and the Services
 * tab of an app on a server, a card per service with its load and its latest lines (AppPage.tsx). Each service's row
 * or card carries `data-morph-key={serviceKey(…)}` and grows into the service's page.
 */
import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { Badge } from '@/etro/ui/badge';
import { Button, buttonVariants } from '@/etro/ui/button';
import { Card } from '@/etro/ui/card';
import { Sparkline } from '@/etro/ui/sparkline';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/Table';
import { GaugeIcon, LogsIcon, PlugIcon, TerminalIcon, TimerIcon } from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import { aheadAnswer, read } from '../../lib/api';
import { store, useList } from '../../lib/store';
import { useRead, type Read } from '../../lib/reads';
import { useValue } from '../../lib/signal';
import { openStream, type StreamHandle } from '../../lib/live';
import { A, setQuery } from '../../lib/router';
import { ago, bytes, clock, dateTime, niceCeil, num, pct, short, tick } from '../../lib/format';
import { ContainerStatus, ContainerUptime } from '../../lib/uptime';
import { TYPE_ICON } from '../../lib/icons';
import { Section } from '../../components/page';
import { ExecButton } from '../../components/run';
import { StateMark } from '../../components/StateMark';
import { Empty, Mono } from '../../components/app-parts';
import { FaultNotice } from '../../components/FaultNotice';
import { RunServiceDialog } from '../../components/RunServiceDialog';
import { flatSeries, IDLE_CPU, spanWords } from '../../components/SidePanels';
import { serviceHref, serviceKey, replicaState, taskState } from '../ServicePage';
import type { AppService, AppServices } from './service-data';
import { servicesUp } from './services-count';
import { t, locale } from '../../i18n';

type Perm = { level: string; specific: string[] } | undefined;

/** a container's state as its service's: unhealthy when its health check says so */
const svcState = (svc: AppService) => (svc.container ? (svc.container.health === 'unhealthy' ? 'unhealthy' : svc.container.state) : 'Down');
/** its published ports, each once (its IPv4 and IPv6 bindings are one) */
const portsOf = (svc: AppService) =>
  (svc.container?.ports ?? []).filter((x) => x.public_port).filter((x, i, a) => a.findIndex((y) => y.public_port === x.public_port) === i);
const health = (svc: AppService) =>
  svc.container?.health && svc.container.health !== 'none'
    ? t('swarm.healthHealth', { health: svc.container.health })
    : t('apps.noHealthCheck');
const may = (perm: Perm, specific: string) => (perm?.specific ?? []).includes(specific);
const quiet = (s: ReactNode) => <span className="text-muted-foreground">{s}</span>;
const ghostXs = cn(buttonVariants({ variant: 'ghost', size: 'xs' }));

/** a shell in a service's container: its page's Shell tab */
function ShellLink(p: { app: string; service: string }) {
  const label = t('apps.aShellInService', { service: p.service });
  return (
    <A
      href={`${serviceHref(p.app, p.service)}?tab=shell`}
      aria-label={label}
      title={label}
      className={buttonVariants({ variant: 'ghost', size: 'icon-sm' })}
    >
      <TerminalIcon aria-hidden="true" />
    </A>
  );
}
/** a table that runs to its section's edges (the section is its card) */
const FLUSH = cn('rounded-none border-0 bg-transparent');

/**
 * The app's server as this person sees it: undefined when they may not see it (its load is the server's to read, so
 * it is not asked for), and where the app's published ports are reached (its public address, else this page's host).
 */
function useServer(serverId: string | undefined) {
  const server = useList('Server').find((x) => x.id === serverId);
  return { server, host: (server?.info.public_address as string | undefined) || location.hostname };
}

/**
 * The app's services (ListAppServices), read again whenever what they show may have changed: the server's containers
 * (the monitor's poll), the app's row (its state and counts, patched live as Core says the app changed) and a run on
 * it that ended (a deploy, a stop, a start changes its containers before the monitor next looks). `on` false: not
 * read (a swarm app's panel; a part handed the page's own read).
 */
export function useServices(appId: string, on = true): Read<AppServices> {
  const changed = useValue(store.containersTick);
  const item = useList('App').find((x) => x.id === appId);
  const ended = useValue(store.updates).filter((u) => u.target.id === appId && u.status === 'Complete').length;
  // a fresh load asked for them ahead (routes.tsx): the page's first draw has them
  const [initial] = useState(() => aheadAnswer('ListAppServices', { app: appId }));
  return useRead(() => read('ListAppServices', { app: appId }), on ? [appId, item?.state, item?.info, ended] : null, {
    refreshTick: changed,
    fallback: [],
    initial,
  });
}

/** its containers' load, read every 5 s (`server` null: not read) */
function useStats(server: string | null | undefined, names: string) {
  const on = !!server;
  return useRead(
    () => (names ? read('GetContainerStats', { server: server!, containers: names.split(',') }) : Promise.resolve([])),
    on ? [server, names] : null,
    { fallback: [], pollMs: names ? 5000 : undefined },
  );
}

/**
 * Repeat the column heading visually when the table fits only one field per line. A cell that carries one is `LABELLED`:
 * on a phone it is two columns, the heading in the first and the value in the second, so every label and every value
 * of a card start at the same edge and share a baseline.
 */
const LABELLED =
  '@max-[42rem]/services:grid @max-[42rem]/services:grid-cols-[minmax(5rem,8rem)_minmax(0,1fr)] @max-[42rem]/services:items-baseline @max-[42rem]/services:gap-x-3';
function ServiceLabel({ children }: { children: string }) {
  return (
    <span aria-hidden="true" className="hidden text-meta text-muted-foreground @max-[42rem]/services:block">
      {children}
    </span>
  );
}

function PortLinks({ svc, host, none }: { svc: AppService; host: string; none: ReactNode }) {
  const ports = portsOf(svc);
  if (!ports.length) return <>{none}</>;
  return (
    <span className="inline-flex flex-wrap gap-x-3 gap-y-0.5 tabular-nums">
      {ports.map((port) => (
        <a
          key={`${port.public_port}/${port.type}`}
          href={`http://${host}:${port.public_port}`}
          target="_blank"
          rel="noreferrer"
          className="inline-flex min-h-6 items-center text-foreground underline-offset-4 hover:text-mark hover:underline"
        >
          {port.public_port} → {port.private_port}/{port.type}
        </a>
      ))}
    </span>
  );
}

/** "Reading the services…", or nothing runs yet: what the list says while it has no rows */
function NoRows({ r }: { r: Read<AppServices> }) {
  if (r.fault) return null;
  return (
    <p role="status" className="px-5 py-4 text-ui text-muted-foreground">
      {r.value === undefined ? t('apps.readingTheServices') : t('apps.nothingRunsYetDeployThe')}
    </p>
  );
}

/** The services as a list in a card: running against declared in its head, a row each. `short` (the Overview's): its
 * state, image, ports and the load `live` carries, its quick way in (its logs); the Services tab adds Restart and
 * Run… to each row. */
export function ServicesPanel(p: {
  app: any;
  info: any;
  swarmId: string;
  canExec: boolean;
  short?: boolean;
  live?: any[];
  /** the page's own read of the services (AppPage reads them once for its header); else read here */
  services?: Read<AppServices>;
}) {
  // an app on a server: its head counts the rows its list shows, the same count as the page's header
  const own = useServices(p.app.id, !p.swarmId && !p.services);
  const r = p.services ?? own;
  const { up, of: n } = servicesUp(p.swarmId ? undefined : r.value, p.info);
  return (
    <Section
      title={t('apps.services')}
      description={n ? t('apps.servicesRunningOfNRunning', { services_running: up, n }) : undefined}
      actions={
        p.short ? (
          <A
            href="?tab=services"
            morph={false}
            className={ghostXs}
            onClick={(e) => {
              e.preventDefault();
              setQuery({ tab: 'services' });
            }}
          >
            {t('apps.allServices')}
          </A>
        ) : undefined
      }
      flush
    >
      {p.swarmId ? (
        <SwarmServices app={p.app} project={p.info.project_name ?? p.app.name} canExec={p.canExec} />
      ) : (
        <Services r={r} app={p.app} perm={p.app.permission} canExec={p.canExec} short={p.short} live={p.live} />
      )}
    </Section>
  );
}

function Services(p: { r: Read<AppServices>; app: any; perm: Perm; canExec: boolean; short?: boolean; live?: any[] }) {
  const r = p.r;
  const list = r.value ?? [];
  const names = list
    .map((x) => x.container?.name)
    .filter(Boolean)
    .join(',');
  // the short form shows the load its Load panel reads; the full one reads its own
  const { server, host } = useServer(p.app.config.server_id);
  const stats = useStats(p.short ? null : server?.id, names);
  const logs = may(p.perm, 'Logs');
  const shell = may(p.perm, 'Terminal');
  const [runFor, setRunFor] = useState<string | null>(null);
  const st = (svc: AppService) => (p.short ? p.live : stats.value)?.find((x) => x.name === svc.container?.name);
  const dash = quiet('—');
  return (
    <>
      <FaultNotice of={r} />
      {!list.length ? (
        <NoRows r={r} />
      ) : (
        <Table
          caption={t('apps.services')}
          containerClassName={cn(FLUSH, '@container/services')}
          className="@max-[42rem]/services:block @max-[42rem]/services:[&_tbody]:block @max-[42rem]/services:[&_thead]:sr-only"
        >
          <TableHeader>
            <TableRow>
              <TableHead className="w-10 ps-5">
                <span className="sr-only">{t('apps.kind')}</span>
              </TableHead>
              <TableHead>{t('apps.service')}</TableHead>
              <TableHead>{t('apps.state')}</TableHead>
              <TableHead>{t('apps.ports')}</TableHead>
              {p.short ? (
                <>
                  <TableHead>{t('apps.upFor')}</TableHead>
                  <TableHead className="text-right">CPU</TableHead>
                  <TableHead className="text-right">{t('apps.memory')}</TableHead>
                </>
              ) : (
                <TableHead className="text-right">{t('apps.cpuMemory')}</TableHead>
              )}
              <TableHead className="pe-5">
                <span className="sr-only">{t('apps.waysIn')}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {/* the Overview's preview shows five at most; "All services" in its head opens the rest */}
            {(p.short ? list.slice(0, 5) : list).map((svc) => {
              const s = st(svc);
              const Glyph = TYPE_ICON.App;
              return (
                // the row grows into the service's page
                <TableRow
                  className="@max-[42rem]/services:grid @max-[42rem]/services:grid-cols-1 @max-[42rem]/services:gap-2 @max-[42rem]/services:border-b @max-[42rem]/services:px-5 @max-[42rem]/services:py-4 @max-[42rem]/services:last:border-0 @max-[42rem]/services:[&>td]:border-0 @max-[42rem]/services:[&>td]:p-0"
                  key={svc.service}
                  data-morph-key={serviceKey(p.app.id, svc.service)}
                >
                  <TableCell className="ps-5 @max-[42rem]/services:hidden">
                    <Glyph aria-hidden="true" className="size-5 text-muted-foreground" />
                  </TableCell>
                  <TableCell className="max-w-[16rem] @max-[42rem]/services:max-w-none">
                    <A
                      href={serviceHref(p.app.id, svc.service)}
                      className="block wrap-anywhere font-medium text-foreground hover:text-mark"
                    >
                      {svc.service}
                    </A>
                    <span className="block wrap-anywhere text-meta text-muted-foreground">
                      <span className="font-mono">{String(svc.image).split('@')[0]}</span>
                      {svc.container && !p.short ? ` · ${svc.container.name}` : ''}
                    </span>
                  </TableCell>
                  <TableCell className={LABELLED}>
                    <ServiceLabel>{t('apps.state')}</ServiceLabel>
                    <span className="inline-flex flex-wrap items-center gap-2">
                      <StateMark state={svcState(svc)} type="Container" />
                      {svc.update_available ? <Badge variant="warning">{t('apps.newerImage')}</Badge> : null}
                    </span>
                  </TableCell>
                  <TableCell className={cn('whitespace-nowrap @max-[42rem]/services:whitespace-normal', LABELLED)}>
                    <ServiceLabel>{t('apps.ports')}</ServiceLabel>
                    <span className="min-w-0">
                      <PortLinks svc={svc} host={host} none={p.short ? dash : quiet(t('apps.noPorts'))} />
                      {p.short ? null : (
                        <span className="block text-meta text-muted-foreground">
                          {svc.container ? (
                            <>
                              <ContainerStatus container={svc.container} /> · {health(svc)}
                            </>
                          ) : (
                            t('apps.noContainerYet')
                          )}
                        </span>
                      )}
                    </span>
                  </TableCell>
                  {p.short ? (
                    <>
                      <TableCell className={cn('tabular-nums', LABELLED)}>
                        <ServiceLabel>{t('apps.upFor')}</ServiceLabel>
                        <span className="min-w-0">
                          <ContainerUptime container={svc.container ?? undefined} fallback={dash} />
                        </span>
                      </TableCell>
                      <TableCell className={cn('text-right tabular-nums @max-[42rem]/services:text-left', LABELLED)}>
                        <ServiceLabel>CPU</ServiceLabel>
                        <span className="min-w-0">{s ? pct(s.cpu_perc, 1) : dash}</span>
                      </TableCell>
                      <TableCell className={cn('text-right tabular-nums @max-[42rem]/services:text-left', LABELLED)}>
                        <ServiceLabel>{t('apps.memory')}</ServiceLabel>
                        <span className="min-w-0">{s ? bytes(s.mem_used_mb * 1048576) : dash}</span>
                      </TableCell>
                    </>
                  ) : (
                    <TableCell className={cn('text-right tabular-nums @max-[42rem]/services:text-left', LABELLED)}>
                      <ServiceLabel>{t('apps.cpuMemory')}</ServiceLabel>
                      <span className="min-w-0">
                        <span className="block">{s ? pct(s.cpu_perc, 1) : '—'}</span>
                        <span className="block text-meta text-muted-foreground">
                          {s ? t('apps.roundMb', { round: Math.round(s.mem_used_mb) }) : ''}
                        </span>
                      </span>
                    </TableCell>
                  )}
                  <TableCell className="pe-5 @max-[42rem]/services:has-[>span:empty]:hidden">
                    <span className="flex flex-wrap items-center justify-end gap-1">
                      {!p.short && p.canExec ? (
                        <>
                          <ExecButton
                            name="RestartApp"
                            params={{ app: p.app.id, services: [svc.service] }}
                            label={t('apps.restart')}
                            size="xs"
                            variant="ghost"
                            disabled={!svc.container}
                          />
                          <Button variant="ghost" size="xs" onClick={() => setRunFor(svc.service)}>
                            {t('apps.run')}
                          </Button>
                        </>
                      ) : null}
                      {svc.container && logs ? (
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label={t('apps.serviceSLogs', { service: svc.service })}
                          title={t('apps.serviceSLogs', { service: svc.service })}
                          onClick={() => setQuery({ tab: 'logs', service: svc.service })}
                        >
                          <LogsIcon aria-hidden="true" />
                        </Button>
                      ) : null}
                      {svc.container && shell ? <ShellLink app={p.app.id} service={svc.service} /> : null}
                    </span>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
      <RunServiceDialog
        open={!!runFor}
        onClose={() => setRunFor(null)}
        app={p.app}
        services={list.map((x) => x.service)}
        service={runFor ?? undefined}
        canType={shell}
      />
    </>
  );
}

const lineLevel = (it: string) =>
  /\b(fatal|panic|error|err|exception|failed|traceback)\b/i.test(it)
    ? 'error'
    : /\b(warn|warning|deprecated)\b/i.test(it)
      ? 'warn'
      : 'info';

/** The fewest lines a service's well has room for: one that printed a single line has a small well, not a tall void. */
const FEW_LINES = 2;
type Line = { id: string; ts: number; text: string; level: string };

/**
 * A service's latest lines inside its card: its container's stream (the Logs permission is Core's to check), the last
 * `lines` of it in a code well as tall as the lines it shows (never under FEW_LINES), the lines from the top. Its head
 * says how many lines it shows and since when ("1 line since 11:49:34", "the last 8 since 12:42:07"), or that none has
 * come; "All logs" opens the Logs tab on the service.
 */
function ServiceLines(p: {
  service: string;
  container: string;
  app: string;
  lines: number;
  running: boolean;
  onOpen: (e: MouseEvent) => void;
}) {
  const [lines, setLines] = useState<Line[]>([]);
  const [error, setError] = useState('');
  useEffect(() => {
    setLines([]);
    setError('');
    let seq = 0;
    const handle: StreamHandle = openStream(
      'container_logs',
      { app: p.app, container: p.container, tail: p.lines, timestamps: true },
      (d: { ts?: number; text: string }) =>
        setLines((cur) => {
          const next = [...cur, { id: `l${seq++}`, ts: d.ts ?? Date.now(), text: d.text, level: lineLevel(d.text) }];
          if (next.length > 1 && next[next.length - 1]!.ts < next[next.length - 2]!.ts) next.sort((a, b) => a.ts - b.ts);
          return next.slice(-p.lines);
        }),
      (r) => {
        if (r.error) setError(r.error);
      },
    );
    return () => handle.close();
  }, [p.app, p.container, p.lines]);
  const since = (ts: number) => (new Date(ts).toDateString() === new Date().toDateString() ? clock(ts) : dateTime(ts));
  const head = () => {
    if (error && !lines.length) return t('apps.couldNotBeFollowed');
    if (!lines.length) return p.running ? t('apps.noneYetLive') : t('apps.noneNotRunning');
    const count = lines.length >= p.lines ? t('apps.theLastXscount', { xsCount: lines.length }) : t('count.line', { n: lines.length });
    return t('apps.countSinceSinceV', { count, since: since(lines[0]!.ts), v: p.running ? ' ' + t('apps.live') : '' });
  };
  return (
    <div className="grid min-w-0 gap-2">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <span className="text-ui font-medium">{t('apps.latestLines')}</span>
        <span className="min-w-0 flex-1 text-meta text-muted-foreground tabular-nums">{head()}</span>
        <A href={`?tab=logs&service=${encodeURIComponent(p.service)}`} onClick={p.onOpen} className={ghostXs} morph={false}>
          {t('apps.allLogs')}
        </A>
      </div>
      <div
        role="log"
        aria-label={t('apps.serviceTheLatestLogLines', { service: p.service })}
        className="grid min-w-0 content-start overflow-hidden rounded-md border border-border bg-muted/50 px-3 py-2 font-mono text-meta leading-5"
        style={{ minHeight: `${Math.max(FEW_LINES, lines.length) * 1.25 + 1}rem` }}
      >
        {error && !lines.length ? (
          <div className="flex min-w-0 gap-3 text-destructive-text">
            <span className="shrink-0 text-muted-foreground">{t('apps.now')}</span>
            <span className="min-w-0 break-words">{error}</span>
          </div>
        ) : null}
        {lines.map((l) => (
          <div key={l.id} className="flex min-w-0 gap-3">
            <span className="shrink-0 text-muted-foreground tabular-nums">{clock(l.ts)}</span>
            <span
              className={cn(
                'min-w-0 truncate whitespace-pre',
                l.level === 'error' ? 'text-destructive-text' : l.level === 'warn' ? 'text-warning-text' : 'text-foreground',
              )}
            >
              {l.text}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * A service's load over the last minutes in its card, each series that moves as a short line under its words ("CPU
 * over the last 2 min · peak 3.1%"). A series that idles (CPU at about zero, memory that hardly moves) draws no line:
 * the card's facts already say its figure. Nothing moves: nothing is drawn.
 */
function ServiceLoad(p: { service: string; cpu: number[]; mem: number[]; ts: number[] }) {
  const has = p.cpu.length > 1;
  const peak = (xs: number[]) => Math.max(0, ...xs);
  const top = (xs: number[], least: number) => niceCeil(Math.max(least, peak(xs) * 1.25));
  const span = spanWords(p.ts);
  const cpuMoves = has && !flatSeries(p.cpu, IDLE_CPU);
  const memMoves = has && !flatSeries(p.mem);
  if (!cpuMoves && !memMoves) return null;
  return (
    <div className="grid min-w-0 gap-3 min-[700px]:grid-cols-2">
      {cpuMoves ? (
        <div className="grid min-w-0 gap-1">
          <span className="text-meta text-muted-foreground">
            {t('apps.cpuOverTheLastSpan', { span, toFixed: num(peak(p.cpu), { min: 1, max: 1 }), top: top(p.cpu, 1) })}
          </span>
          <Sparkline
            data={p.cpu}
            variant="area"
            color="chart-1"
            height={40}
            label={t('apps.serviceCpuOverTheLast', { service: p.service, span })}
            locale={locale()}
          />
        </div>
      ) : null}
      {memMoves ? (
        <div className="grid min-w-0 gap-1">
          <span className="text-meta text-muted-foreground">
            {t('apps.memoryOverTheLastSpan', { span, bytes: bytes(peak(p.mem) * 1048576), bytes2: bytes(top(p.mem, 1) * 1048576) })}
          </span>
          <Sparkline
            data={p.mem}
            variant="area"
            color="chart-2"
            height={40}
            label={t('apps.serviceMemoryOverTheLast', { service: p.service, span })}
            locale={locale()}
          />
        </div>
      ) : null}
    </div>
  );
}

type Series = Record<string, { cpu: number[]; mem: number[]; ts: number[] }>;

/**
 * The Services tab of an app on a server: one card per service, one under the other, each the morph source into the
 * service's page: its name, state and image with its ways in at the head's end (Restart, Run…); its ports, how long it
 * has been up and its health, its CPU and memory now; its load over the last minutes while it moves; the latest lines
 * it printed.
 */
export function ServiceBoard(p: { app: any; info: any; canExec: boolean; services?: Read<AppServices> }) {
  const perm = p.app.permission as Perm;
  const own = useServices(p.app.id, !p.services);
  const r = p.services ?? own;
  const list = r.value ?? [];
  const names = list
    .map((x) => x.container?.name)
    .filter(Boolean)
    .join(',');
  const { server, host } = useServer(p.app.config.server_id);
  const stats = useStats(server?.id, names);
  // each container's CPU and memory over the last minutes, as the readings come
  const [series, setSeries] = useState<Series>({});
  // a second reading soon after the first, so a load that moves draws at once
  const again = useRef(0);
  const restat = stats.refetch;
  useEffect(() => {
    const xs = stats.value;
    if (!xs?.length) return;
    const now = Date.now();
    setSeries((cur) => {
      const next = { ...cur };
      for (const x of xs) {
        const h = next[x.name] ?? { cpu: [], mem: [], ts: [] };
        next[x.name] = { cpu: [...h.cpu, x.cpu_perc].slice(-48), mem: [...h.mem, x.mem_used_mb].slice(-48), ts: [...h.ts, now].slice(-48) };
      }
      return next;
    });
    again.current ||= window.setTimeout(() => restat(), 1500);
  }, [stats.value, restat]);
  useEffect(() => () => clearTimeout(again.current), []);
  const logs = may(perm, 'Logs');
  const shell = may(perm, 'Terminal');
  const [runFor, setRunFor] = useState<string | null>(null);
  useValue(tick);
  const n = list.length;
  // a few services print more of their lines (each card stays short enough that the next one shows)
  const tail = n <= 2 ? 12 : n <= 4 ? 8 : 6;
  return (
    <section aria-label={t('apps.services')} className="grid min-w-0 gap-4">
      <div className="flex items-baseline gap-3">
        <h2 className="text-title">{t('apps.services')}</h2>
        {n ? (
          <span className="text-ui text-muted-foreground">
            {t('apps.servicesRunningOfNRunning', { services_running: servicesUp(r.value, p.info).up, n })}
          </span>
        ) : null}
      </div>
      <FaultNotice of={r} />
      {!n ? (
        <Card className="py-0">
          <NoRows r={r} />
        </Card>
      ) : (
        <div className="grid min-w-0 gap-4">
          {list.map((svc, i) => {
            const st = stats.value?.find((x) => x.name === svc.container?.name);
            const running = svc.container?.state === 'running';
            const load = svc.container ? series[svc.container.name] : undefined;
            const Glyph = TYPE_ICON.App;
            return (
              // the card grows into the service's page
              <Card
                key={svc.service}
                data-morph-key={serviceKey(p.app.id, svc.service)}
                aria-label={svc.service}
                className="min-w-0 gap-4 px-5 py-4"
              >
                <div className="flex min-w-0 flex-wrap items-start gap-3">
                  <Glyph aria-hidden="true" className="mt-0.5 size-6 shrink-0 text-muted-foreground" />
                  <div className="grid min-w-0 flex-1 gap-0.5">
                    <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                      <A href={serviceHref(p.app.id, svc.service)} className="truncate text-title text-foreground hover:text-mark">
                        {svc.service}
                      </A>
                      <StateMark state={svcState(svc)} type="Container" />
                      {svc.update_available ? <Badge variant="warning">{t('apps.newerImage')}</Badge> : null}
                    </span>
                    <span className="truncate text-meta text-muted-foreground">
                      <span className="font-mono">{String(svc.image).split('@')[0]}</span>
                      {svc.container ? ` · ${svc.container.name}` : ''}
                    </span>
                  </div>
                  {/* its ways in, together at the head's end (on a phone a row of their own, so the name, state and image keep the width) */}
                  {p.canExec || (svc.container && shell) ? (
                    <span className="flex items-center gap-1 max-sm:basis-full max-sm:ps-9">
                      {p.canExec ? (
                        <>
                          <ExecButton
                            name="RestartApp"
                            params={{ app: p.app.id, services: [svc.service] }}
                            label={t('apps.restart')}
                            size="xs"
                            variant="ghost"
                            disabled={!svc.container}
                          />
                          <Button variant="ghost" size="xs" onClick={() => setRunFor(svc.service)}>
                            {t('apps.run')}
                          </Button>
                        </>
                      ) : null}
                      {svc.container && shell ? <ShellLink app={p.app.id} service={svc.service} /> : null}
                    </span>
                  ) : null}
                </div>
                <div className="flex min-w-0 flex-wrap gap-x-6 gap-y-1.5 text-ui">
                  <span className="inline-flex min-w-0 items-center gap-1.5">
                    <PlugIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                    <PortLinks svc={svc} host={host} none={quiet(t('apps.noPorts'))} />
                  </span>
                  <span className="inline-flex min-w-0 items-center gap-1.5 text-muted-foreground">
                    <TimerIcon aria-hidden="true" className="size-4 shrink-0" />
                    {svc.container ? (
                      <>
                        <ContainerStatus container={svc.container} /> · {health(svc)}
                      </>
                    ) : (
                      t('apps.noContainerYet')
                    )}
                  </span>
                  {server ? (
                    <span className="inline-flex min-w-0 items-center gap-1.5 tabular-nums">
                      <GaugeIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                      {st
                        ? t('apps.tofixedCpuBytes', {
                            toFixed: num(st.cpu_perc, { min: 1, max: 1 }),
                            bytes: bytes(st.mem_used_mb * 1048576),
                          })
                        : running
                          ? t('apps.readingItsLoad')
                          : t('apps.noLoadNotRunning')}
                    </span>
                  ) : null}
                </div>
                <ServiceLoad service={svc.service} cpu={load?.cpu ?? []} mem={load?.mem ?? []} ts={load?.ts ?? []} />
                {/* its latest lines (the first six services: each follows its own stream) */}
                {logs && svc.container && i < 6 ? (
                  <ServiceLines
                    service={svc.service}
                    container={svc.container.name}
                    app={p.app.id}
                    lines={tail}
                    running={running}
                    onOpen={(e) => {
                      e.preventDefault();
                      setQuery({ tab: 'logs', service: svc.service });
                    }}
                  />
                ) : null}
              </Card>
            );
          })}
        </div>
      )}
      <RunServiceDialog
        open={!!runFor}
        onClose={() => setRunFor(null)}
        app={p.app}
        services={list.map((x) => x.service)}
        service={runFor ?? undefined}
        canType={shell}
      />
    </section>
  );
}

/** An app on a swarm: its services as the swarm runs them (replicas), each with its tasks under it. */
function SwarmServices(p: { app: any; project: string; canExec: boolean }) {
  const changed = useValue(store.containersTick);
  const r = useRead(() => read('InspectAppSwarm', { app: p.app.id }), [p.app.id], { refreshTick: changed, pollMs: 5000 });
  useValue(tick);
  const data = r.value;
  const name = (full: string) => (full.startsWith(`${p.project}_`) ? full.slice(p.project.length + 1) : full);
  const tasksOf = (id: string) =>
    (data?.tasks ?? [])
      .filter((x) => x.service_id === id && (x.desired_state === 'running' || x.state !== 'shutdown'))
      .sort((a, b) => (a.slot ?? 0) - (b.slot ?? 0));
  if (!data?.services.length)
    return (
      <Empty
        icon={TYPE_ICON.Swarm}
        title={r.fault ? t('apps.couldNotReadTheSwarm') : !data ? t('apps.readingTheSwarm') : t('apps.notOnTheSwarmYet')}
        line={r.fault?.message ?? t('apps.deployTheAppAndDocker')}
      />
    );
  return (
    <Table caption={t('apps.swarmServices')} containerClassName={FLUSH}>
      <TableHeader>
        <TableRow>
          <TableHead className="ps-5">{t('apps.service')}</TableHead>
          <TableHead>{t('apps.image')}</TableHead>
          <TableHead>{t('apps.replicas')}</TableHead>
          <TableHead>{t('apps.ports')}</TableHead>
          <TableHead className="text-right">{t('apps.updated')}</TableHead>
          <TableHead className="pe-5">
            <span className="sr-only">{t('apps.waysIn')}</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      {data.services.map((x) => {
        const svc = name(x.name);
        return (
          <TableBody key={x.id} aria-label={t('apps.tasksOfSvc', { svc })}>
            <TableRow data-morph-key={serviceKey(p.app.id, svc)}>
              <TableCell className="ps-5">
                <span className="inline-flex min-w-0 items-center gap-2">
                  <StateMark state={replicaState(x.replicas_running, x.replicas_desired)} bare />
                  <A href={serviceHref(p.app.id, svc)} className="font-medium text-foreground hover:text-mark">
                    {svc}
                  </A>
                  <span className="text-meta text-muted-foreground">{x.mode}</span>
                </span>
              </TableCell>
              <TableCell className="max-w-[18rem] truncate">
                <Mono>{String(x.image).split('@')[0]}</Mono>
              </TableCell>
              <TableCell className="tabular-nums">
                {t('apps.replicasRunningOfReplicasDesired', { replicas_running: x.replicas_running, replicas_desired: x.replicas_desired })}
              </TableCell>
              <TableCell className="tabular-nums">
                {(x.ports ?? [])
                  .filter((y: any) => y.public_port)
                  .map((port: any) => (
                    <span key={`${port.public_port}/${port.protocol ?? ''}`} className="me-3">
                      {port.public_port}
                      <span className="text-muted-foreground">→{port.private_port}</span>
                    </span>
                  ))}
              </TableCell>
              <TableCell className="text-right text-muted-foreground tabular-nums">{ago(x.updated)}</TableCell>
              <TableCell className="pe-5 text-right">
                {/* no Run here: docker compose run cannot join a swarm app's overlay network */}
                {p.canExec ? (
                  <ExecButton
                    name="RestartApp"
                    params={{ app: p.app.id, services: [svc] }}
                    label={t('apps.restart')}
                    size="xs"
                    variant="ghost"
                  />
                ) : null}
              </TableCell>
            </TableRow>
            {tasksOf(x.id).map((task) => (
              <TableRow key={task.id} className="text-meta">
                <TableCell className="ps-10">
                  <span className="inline-flex items-center gap-2">
                    <StateMark state={taskState(task.state)} bare />
                    {t('apps.replica')} {task.slot ?? '·'}
                  </span>
                </TableCell>
                <TableCell>{task.node_name ?? short(task.node_id)}</TableCell>
                <TableCell colSpan={2} className={task.error ? 'text-destructive-text' : 'text-muted-foreground'}>
                  {task.state}
                  {task.error ? `: ${task.error}` : task.message && task.message !== task.state ? ` · ${task.message}` : ''}
                </TableCell>
                <TableCell className="text-right tabular-nums">{ago(task.updated)}</TableCell>
                <TableCell />
              </TableRow>
            ))}
          </TableBody>
        );
      })}
    </Table>
  );
}
