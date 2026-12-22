/**
 * What a server is at a glance: the work in the main column (a newer agent, what is on it, the containers working
 * hardest, what could run here, its usage, its processes), what it is in the side column (its open alerts, its details,
 * its last runs). A server that does not answer shows what Vigil knows without asking it: its alerts, what of Vigil's
 * is placed there, its details.
 *
 *   On this server      Vigil itself, what Vigil runs here, what nothing of Vigil's owns (a table; Adopt)
 *   Busiest containers  the running containers working hardest (only while something does)
 *   With no server yet  what could run here (Place it here; only when any)
 *   Usage               CPU, memory and each disk as meters, then CPU and memory as lines over a range (server/Load)
 *   Processes           the host's processes, folded until opened (the Processes specific)
 */
import { useMemo, useState, type ReactNode } from 'react';
import { Button } from '@/etro/ui/button';
import { Progress } from '@/etro/ui/progress';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/Table';
import { ArrowRightIcon, BoxIcon, ContainerIcon, GaugeIcon, HardDriveIcon, LayersIcon, MemoryChipIcon, PlusIcon } from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import { rowsById } from '../../lib/list-index';
import type { ContainerStats, FleetContainer, SystemInformation } from '@vigil/shared';
import { read, type ReadResult } from '../../lib/api';
import { mayCreate, store, useList, type ListItem } from '../../lib/store';
import { useValue } from '../../lib/signal';
import { useRead } from '../../lib/reads';
import { A, setQuery } from '../../lib/router';
import { hrefOf } from '../../lib/paths';
import { kindName } from '../../lib/kinds';
import { TYPE_ICON, type Icon } from '../../lib/icons';
import { ago, bytes, gb, num, pct, uptime } from '../../lib/format';
import { ContainerStatus, ContainerUptime } from '../../lib/uptime';
import { Columns, Section } from '../../components/page';
import { StateMark } from '../../components/StateMark';
import { FaultNotice } from '../../components/FaultNotice';
import { AlertRow, RecentRuns } from '../../components/SidePanels';
import { ServerProcesses } from '../../components/ServerProcesses';
import { Mono } from '../../components/app-parts';
import { FactList, levelTone, MonoCell, NameCell, RowActs, TableNote } from '../fleet-ui';
import { ServerLoad } from './Load';
import { AgentUpgrade } from './Upgrade';
import { ctrState, imageWords, type ServerCan, type ServerRecord } from './shared';
import { Msg, t } from '../../i18n';

const rankAlert = (l: string) => (l === 'Critical' ? 0 : l === 'Warning' ? 1 : 2);
const ON_SERVER_ROWS = 12;
const KIND_WORDS: Record<string, () => string> = {
  local: () => t('server.thisHost'),
  inbound: () => t('server.coreDialsIt'),
  outbound: () => t('server.itDialsCore'),
};
/** a table that runs to its section's edges (the section is its card) */
const FLUSH = 'rounded-none border-0 bg-transparent';

/** a row's tile: its kind's icon on a quiet tile (its state is its own column) */
export function Tile({ icon: I, accent }: { icon: Icon; accent?: boolean }) {
  return (
    <span className={cn('grid size-7 place-items-center rounded-md', accent ? 'bg-mark-wash text-mark' : 'bg-muted text-muted-foreground')}>
      <I aria-hidden="true" className="size-3.5" />
    </span>
  );
}

/** how much of an app runs, in one unit: its services (compose), or its replicas or containers */
function appRunning(i: { services?: unknown[]; services_running?: number; running?: number; containers?: number; swarm_id?: string }) {
  if (i.services?.length)
    return t('server.servicesRunningOfTRunning', {
      services_running: i.services_running ?? 0,
      t: t('count.service', { n: i.services.length }),
    });
  return t('server.runningOfPluralRunning', { running: i.running ?? 0, n: i.containers ?? 0, swarm: i.swarm_id ? 'yes' : 'no' });
}

const toTab = (tab: string, at?: string) => (e: React.MouseEvent) => {
  e.preventDefault();
  setQuery({ tab, at: at ?? null });
};

export function ServerOverview({ server, sys, can }: { server: ServerRecord; sys?: SystemInformation; can: ServerCan }) {
  const item = useList('Server').find((x) => x.id === server.id);
  const up = item?.state === 'Ok';
  const noDocker = item?.info.docker === false;
  const lists = useValue(store.lists);
  const on = (x: ListItem) => (x.info.deployed_server_id || x.info.server_id) === server.id;
  const apps = lists.App.filter((x) => !x.template && on(x));
  const sandboxes = lists.Sandbox.filter((x) => !x.template && on(x));
  // the containers on it, read again when they change: what is on it, and what works hardest
  const changed = useValue(store.containersTick);
  const ctrs = useRead(() => read('ListAllContainers', { servers: [server.id] }), up && !noDocker ? [server.id] : null, {
    refreshTick: changed,
  });
  const ctrList = noDocker ? [] : (ctrs.value ?? (ctrs.fault ? [] : undefined));
  // its open alerts and those of what runs on it, worst first; while it does not answer, the row under its header says
  // so, and its own "unreachable" alert is not said a second time
  const ids = new Set([server.id, ...apps.map((x) => x.id), ...sandboxes.map((x) => x.id)]);
  const alerts = useValue(store.alerts)
    .filter((a) => ids.has(a.target?.id) && !(a.type === 'ServerUnreachable' && !up))
    .sort((x, y) => rankAlert(x.level) - rankAlert(y.level) || (y.ts ?? 0) - (x.ts ?? 0));
  const latest = useValue(store.stats)[server.id]?.latest;
  const disks = (latest?.disks ?? []).filter((d) => d.total_gb > 0);
  return (
    <Columns
      main={
        <>
          {/* a newer agent in Vigil's release channel: one press from here (only while one is out) */}
          <AgentUpgrade server={server} />
          <OnServer
            server={server}
            up={up}
            docker={!noDocker}
            attach={can.attach}
            ctrs={ctrList}
            fault={ctrs}
            apps={apps}
            sandboxes={sandboxes}
          />
          {up && !noDocker ? <Busiest server={server} list={ctrList} /> : null}
          <Unplaced server={server} up={up} docker={!noDocker} />
          {up ? (
            <ServerLoad server={server} lead={<Usage server={server} sys={sys} disks={disks} unseen={latest?.disks_unseen} />} />
          ) : null}
          {up && can.processes ? <ServerProcesses server={server} folded /> : null}
        </>
      }
      side={
        <>
          {alerts.length ? (
            <Section
              title={
                <span className="inline-flex items-baseline gap-2">
                  {t('server.openAlerts')}
                  <span className="text-muted-foreground tabular-nums">{alerts.length}</span>
                </span>
              }
              actions={
                <Button variant="ghost" size="xs" nativeButton={false} render={<A href="/alerts" morph={false} />}>
                  {t('server.allAlerts')}
                </Button>
              }
              flush
            >
              <div className="divide-y divide-border">
                {alerts.map((a) => (
                  <AlertRow key={a.id} alert={a} here={a.target?.id === server.id} />
                ))}
              </div>
            </Section>
          ) : null}
          <Details server={server} sys={sys} up={up} />
          <RecentRuns type="Server" id={server.id} rows={4} title={t('fleet.recentRuns')} all={`/servers/${server.id}?tab=runs`} />
        </>
      }
    />
  );
}

/** A meter: what it measures, its figure, a line under it, past its levels in amber and red. */
function Meter(p: { icon: Icon; label: string; value: number; figure: string; detail?: ReactNode; tone?: 'warn' | 'fail' }) {
  const I = p.icon;
  return (
    <div className="grid min-w-0 gap-1.5">
      <span className="flex min-w-0 items-baseline gap-2 text-ui">
        <I aria-hidden="true" className="size-4 shrink-0 self-center text-muted-foreground" />
        <span className="text-muted-foreground">{p.label}</span>
        <span
          className={cn(
            'ms-auto font-medium tabular-nums',
            p.tone === 'fail' ? 'text-destructive-text' : p.tone === 'warn' ? 'text-warning-text' : 'text-foreground',
          )}
        >
          {p.figure}
        </span>
      </span>
      <Progress
        value={Math.min(100, Math.max(0, p.value * 100))}
        aria-label={p.label}
        className={cn(
          p.tone === 'fail' && '[&_[data-slot=progress-indicator]]:bg-destructive',
          p.tone === 'warn' && '[&_[data-slot=progress-indicator]]:bg-warning',
        )}
      />
      {p.detail ? <span className="truncate text-meta text-muted-foreground tabular-nums">{p.detail}</span> : null}
    </div>
  );
}
const meterTone = (levels: Record<string, string> | undefined, k: 'cpu' | 'mem' | 'disk') => {
  const tone = levelTone(levels, k);
  return tone === 'plain' ? undefined : tone;
};
const shareTone = (share: number) => (share >= 0.95 ? 'fail' : share >= 0.85 ? 'warn' : undefined);

/** how loaded it is now: CPU (with its load average), memory, each disk, as meters past their levels in amber and red */
function Usage({
  server,
  sys,
  disks,
  unseen = [],
}: {
  server: ServerRecord;
  sys?: SystemInformation;
  disks: ReadResult<'GetServerStatsHistory'>[number]['disks'];
  unseen?: string[];
}) {
  const info = useList('Server').find((x) => x.id === server.id)?.info;
  const latest = useValue(store.stats)[server.id]?.latest;
  const memPct = latest?.mem_total_gb ? (latest.mem_used_gb / latest.mem_total_gb) * 100 : undefined;
  const la = latest?.load_average;
  const two = (n: number) => num(n, { min: 2, max: 2 });
  // disks the host has that its agent's container cannot read
  const dark = unseen.filter((m) => !server.config.skip_mounts.includes(m));
  return (
    <div className="grid min-w-0 gap-4 sm:grid-cols-[repeat(auto-fit,minmax(12rem,1fr))]">
      <Meter
        icon={GaugeIcon}
        label="CPU"
        value={(latest?.cpu_perc ?? 0) / 100}
        figure={latest ? pct(latest.cpu_perc, latest.cpu_perc < 10 ? 1 : 0) : '—'}
        detail={
          la
            ? t('server.loadFnumFnum2Fnum3', { fnum: two(la.one), fnum2: two(la.five), fnum3: two(la.fifteen) })
            : sys
              ? t('count.thread', { n: sys.logical_core_count })
              : undefined
        }
        tone={meterTone(info?.levels, 'cpu')}
      />
      <Meter
        icon={MemoryChipIcon}
        label={t('server.memory')}
        value={(memPct ?? 0) / 100}
        figure={memPct !== undefined ? pct(memPct, 0) : '—'}
        detail={latest?.mem_total_gb ? t('server.gbOfGb2', { gb: gb(latest.mem_used_gb), gb2: gb(latest.mem_total_gb) }) : undefined}
        tone={meterTone(info?.levels, 'mem')}
      />
      {disks.map((d) => {
        const share = d.used_gb / d.total_gb;
        return (
          <Meter
            key={d.mount}
            icon={HardDriveIcon}
            label={disks.length > 1 ? t('server.diskMount', { mount: d.mount }) : t('server.disk')}
            value={share}
            figure={pct(share * 100, 0)}
            detail={t('server.roundOfRound2Gb', { round: num(Math.round(d.used_gb)), round2: num(Math.round(d.total_gb)) })}
            tone={meterTone(info?.levels, 'disk') ?? shareTone(share)}
          />
        );
      })}
      {dark.length ? (
        <p className="col-span-full text-meta text-muted-foreground [overflow-wrap:anywhere]">
          {t('server.disksUnseen', { mounts: dark.join(', '), n: dark.length })}
        </p>
      ) : null}
    </div>
  );
}

/** what the host is: where Core reaches it, its system, CPU, memory, Docker and agent, how long it has been up */
function Details({ server, sys, up }: { server: ServerRecord; sys?: SystemInformation; up: boolean }) {
  const info = useList('Server').find((x) => x.id === server.id)?.info;
  const latest = useValue(store.stats)[server.id]?.latest;
  return (
    <Section title={t('server.details')} description={sys?.host_name}>
      <FactList
        label={t('server.whatNameIs', { name: server.name })}
        rows={[
          [
            t('server.address'),
            server.config.local ? (
              t('server.theAgentInsideCore')
            ) : server.config.address ? (
              <Mono>{server.config.address}</Mono>
            ) : (
              t('server.itsAgentDialsCore')
            ),
          ],
          [t('server.connection'), info?.connection ? (KIND_WORDS[info?.connection]?.() ?? info?.connection) : undefined],
          [t('server.region'), server.config.region || undefined],
          [t('server.system'), sys?.os],
          [t('server.kernel'), sys?.kernel],
          [t('server.architecture'), sys?.arch],
          [
            'CPU',
            sys
              ? t('server.cpuFacts', { brand: sys.cpu_brand || 'none', cores: sys.core_count ?? 0, threads: sys.logical_core_count ?? 0 })
              : undefined,
          ],
          [t('server.memory'), sys?.total_mem_gb ? gb(sys.total_mem_gb) : undefined],
          ['Docker', info?.docker === false ? t('server.dockerOffDetail') : sys?.docker_version],
          [t('server.compose'), sys?.compose_version],
          [t('server.agent'), info?.version ? <Mono>{`v${info?.version}`}</Mono> : undefined],
          [t('server.upFor'), up && latest?.uptime ? uptime(latest.uptime) : undefined],
          [t('server.lastSeen'), !up && info?.last_seen ? ago(info?.last_seen) : undefined],
        ]}
      />
      {up && !sys ? (
        <p role="status" className="mt-2 text-ui text-muted-foreground">
          {t('server.readingTheSystem')}
        </p>
      ) : null}
    </Section>
  );
}

/**
 * The running containers working hardest on this server now (CPU, then memory), read every 5 s; each opens its page.
 * Drawn only while some container works (1% of a CPU or more; it goes once none uses a third of that), so an idle
 * server's Overview carries no table of zeros.
 */
function Busiest({ server, list }: { server: ServerRecord; list: FleetContainer[] | undefined }) {
  const running = useMemo(() => (list ?? []).filter((c) => c.state === 'running'), [list]);
  const names = useMemo(() => running.map((c) => c.name), [running]);
  const stats = useRead(
    () => read('GetContainerStats', { server: server.id, containers: names }),
    names.length ? [server.id, names] : null,
    { fallback: [], pollMs: 5000 },
  );
  const rows = useMemo(() => {
    const readings = new Map<string, ContainerStats>();
    for (const sample of stats.value ?? []) readings.set(sample.name, sample);
    const active: { c: FleetContainer; s: ContainerStats }[] = [];
    for (const c of running) {
      const s = readings.get(c.name);
      if (s && s.cpu_perc >= 0.1) active.push({ c, s });
    }
    return active
      .sort((a, b) => b.s.cpu_perc - a.s.cpu_perc || b.s.mem_used_mb - a.s.mem_used_mb || a.c.name.localeCompare(b.c.name))
      .slice(0, 5);
  }, [running, stats.value]);
  // shown from 1% of a CPU, kept until the busiest falls under a third of that: no section that comes and goes with
  // every reading round the line
  const top = rows[0]?.s.cpu_perc ?? 0;
  const [busy, setBusy] = useState(false);
  if (busy ? top < 0.3 : top >= 1) setBusy(!busy);
  if (!busy) return null;
  return (
    <Section
      title={t('server.busiestContainers')}
      description={t('server.runningcountRunningCpuAndMemory', { runningCount: running.length })}
      actions={
        <Button
          variant="ghost"
          size="sm"
          nativeButton={false}
          render={<A href="?tab=containers" morph={false} onClick={toTab('containers')} />}
        >
          {t('server.allContainers')}
        </Button>
      }
      flush
    >
      <Table caption={t('server.busiestContainers')} containerClassName={FLUSH}>
        <TableHeader>
          <TableRow>
            <TableHead className="w-[45%]">{t('server.container')}</TableHead>
            <TableHead className="hidden w-[30%] sm:table-cell">{t('server.image2')}</TableHead>
            <TableHead className="text-right">CPU</TableHead>
            <TableHead className="text-right">{t('server.memory')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map(({ c, s }) => (
            <TableRow key={c.name} className="relative">
              <TableCell className="max-w-0">
                <NameCell
                  href={`/containers/${server.id}/${encodeURIComponent(c.name)}`}
                  lead={<Tile icon={ContainerIcon} />}
                  name={c.service ?? c.name}
                  sub={c.owner?.name ?? c.project}
                />
              </TableCell>
              <TableCell className="hidden max-w-0 sm:table-cell">
                <MonoCell>{imageWords(c.image)}</MonoCell>
              </TableCell>
              <TableCell className="text-right tabular-nums">{pct(s.cpu_perc, 1)}</TableCell>
              <TableCell className="text-right tabular-nums">{bytes(s.mem_used_mb * 1048576)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Section>
  );
}

/**
 * What is on this server, Vigil's or not, as one table: the container Vigil itself runs in first (Core's own on Core's
 * host, an agent's on its server), then what Vigil runs here (its apps and sandboxes, and anything of Vigil's set for
 * another server whose containers are still here), then what nothing of Vigil's owns (a compose project as one row, a
 * container on its own as its own), each with a way to adopt it. Every row opens its page; twelve at most, then how
 * many more on the Containers tab.
 */
function OnServer(p: {
  server: ServerRecord;
  up: boolean;
  docker: boolean;
  /** the Attach specific on the server: what is placed or adopted here points at it */
  attach: boolean;
  ctrs: FleetContainer[] | undefined;
  fault: Parameters<typeof FaultNotice>[0]['of'];
  apps: ListItem[];
  sandboxes: ListItem[];
}) {
  const lists = useValue(store.lists);
  useValue(store.user);
  type Thing = { type: 'App' | 'Sandbox'; x: ListItem; what: string; mono: boolean; when?: number };
  const things: Thing[] = [
    ...p.apps.map((x) => ({
      type: 'App' as const,
      x,
      what: appRunning(x.info),
      mono: false,
      when: x.info.last_deployed_at as number | undefined,
    })),
    ...p.sandboxes.map((x) => ({
      type: 'Sandbox' as const,
      x,
      what: x.info.image ?? t('server.aMicrovm'),
      mono: !!x.info.image,
      when: x.info.last_deployed_at as number | undefined,
    })),
  ];
  // a container of something of Vigil's set for another server (moved, or not deployed again since): still here
  const seen = new Set(things.map((x) => x.x.id));
  for (const c of p.ctrs ?? []) {
    const o = c.owner;
    if (!o || o.type !== 'App' || seen.has(o.id)) continue;
    seen.add(o.id);
    const x = rowsById(lists.App).get(o.id);
    if (x) things.push({ type: 'App', x, what: t('server.itsContainersAreHereIt'), mono: false });
  }
  const own = (p.ctrs ?? []).filter((c) => c.vigil);
  // nothing of Vigil's owns it: no owner a reader may see, no mark of Vigil's, not a swarm's task
  const outside = (() => {
    const loose = (p.ctrs ?? []).filter((c) => !c.vigil && !c.owner && !c.swarm_task);
    const projects = new Map<string, FleetContainer[]>();
    const alone: FleetContainer[] = [];
    for (const c of loose) {
      if (!c.project) {
        alone.push(c);
        continue;
      }
      const group = projects.get(c.project);
      if (group) group.push(c);
      else projects.set(c.project, [c]);
    }
    return [
      ...[...projects].map(([name, cs]) => ({ key: `p:${name}`, project: name as string | undefined, cs })),
      ...alone.map((c) => ({ key: `c:${c.name}`, project: undefined as string | undefined, cs: [c] })),
    ];
  })();
  const total = own.length + things.length + outside.length;
  // the rows in order, twelve at most: Vigil itself, what Vigil runs, what it does not
  let room = ON_SERVER_ROWS;
  const take = <T,>(xs: T[]) => {
    const r = xs.slice(0, Math.max(0, room));
    room -= r.length;
    return r;
  };
  const cut = { own: take(own), things: take(things), outside: take(outside) };
  const reading = p.up && !p.ctrs;
  const facts = (() => {
    if (reading) return t('parts.reading');
    const parts = [
      own.length ? (own[0]!.vigil === 'core' ? t('server.vigilItself') : t('server.vigilsAgent')) : '',
      things.length ? t('server.thingscountOfVigilS', { thingsCount: things.length }) : '',
      outside.length ? t('server.outsidecountNotManaged', { outsideCount: outside.length }) : '',
    ].filter(Boolean);
    return parts.length ? parts.join(', ') : p.up ? t('server.nothingYet') : t('server.nothingOfVigilS');
  })();
  // what is placed or adopted here points at the server: Core asks Attach on it of whoever does it
  const canAdopt = p.attach && mayCreate('App');
  // with Docker off, a sandbox is what can run here
  const add =
    p.up && p.attach && (p.docker ? mayCreate('App') : mayCreate('Sandbox')) ? (
      <Button
        variant="ghost"
        size="sm"
        nativeButton={false}
        render={<A href={p.docker ? `/apps/new?server=${p.server.id}` : `/sandboxes/new?server=${p.server.id}`} morph={false} />}
      >
        <PlusIcon aria-hidden="true" />
        {p.docker ? t('server.deployAnAppHere') : t('server.startASandboxHere')}
      </Button>
    ) : null;
  return (
    <Section title={t('server.onThisServer')} description={facts} actions={add} flush>
      <FaultNotice of={p.fault} />
      {reading ? (
        <TableNote>{t('server.readingWhatIsOnIt')}</TableNote>
      ) : !total ? (
        <TableNote icon={BoxIcon}>
          {p.up
            ? p.docker
              ? t('server.nothingRunsOnNameYet', { name: p.server.name })
              : t('server.noSandboxesOnNameYet', { name: p.server.name })
            : t('server.nothingOfVigilS')}
        </TableNote>
      ) : (
        <>
          {/* On phones the name gets a full line above the state and optional Adopt action. */}
          <Table
            caption={t('server.onName', { name: p.server.name })}
            containerClassName={FLUSH}
            className="max-sm:block max-sm:[&_tbody]:block max-sm:[&_tbody_tr]:grid max-sm:[&_tbody_tr]:grid-cols-[minmax(0,1fr)_auto] max-sm:[&_td:first-child]:col-span-2 max-sm:[&_td:first-child]:max-w-none max-sm:[&_td:first-child]:border-b-0 max-sm:[&_td:first-child]:pb-0 max-sm:[&_td:first-child_.truncate]:whitespace-normal max-sm:[&_td:first-child_.truncate]:wrap-anywhere max-sm:[&_td:nth-child(2)]:ps-4"
          >
            <TableHeader className="max-sm:sr-only">
              <TableRow>
                <TableHead className="w-[40%]">{t('server.name')}</TableHead>
                <TableHead>{t('parts.state')}</TableHead>
                <TableHead className="hidden w-[24%] md:table-cell">{t('parts.what')}</TableHead>
                <TableHead className="hidden lg:table-cell">{t('parts.deployed')}</TableHead>
                <TableHead>
                  <span className="sr-only">{t('server.adopt')}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {cut.own.map((c) => (
                <TableRow key={`own:${c.name}`} className="relative">
                  <TableCell className="max-w-0">
                    <NameCell
                      href={`/containers/${p.server.id}/${encodeURIComponent(c.name)}`}
                      lead={<Tile icon={TYPE_ICON.Server} accent />}
                      name={c.name}
                      sub={c.vigil === 'core' ? t('server.vigilSOwnCore') : t('server.vigilsAgent')}
                    />
                  </TableCell>
                  <TableCell>
                    <StateMark state={ctrState(c)} type="Container" />
                  </TableCell>
                  <TableCell className="hidden max-w-0 md:table-cell">
                    <MonoCell>{imageWords(c.image)}</MonoCell>
                  </TableCell>
                  <TableCell className="hidden whitespace-nowrap text-muted-foreground lg:table-cell">
                    <ContainerStatus container={c} />
                  </TableCell>
                  <TableCell />
                </TableRow>
              ))}
              {cut.things.map((x) => (
                <TableRow key={`${x.type}:${x.x.id}`} className="relative" data-morph-key={x.x.id}>
                  <TableCell className="max-w-0">
                    <NameCell
                      href={hrefOf(x.type, x.x.id)}
                      morph
                      lead={<Tile icon={TYPE_ICON[x.type]} />}
                      name={x.x.name}
                      sub={kindName(x.type)}
                    />
                  </TableCell>
                  <TableCell>
                    <StateMark state={x.x.state} type={x.type} />
                  </TableCell>
                  <TableCell className="hidden max-w-0 md:table-cell">
                    {x.mono ? <MonoCell>{x.what}</MonoCell> : <span className="block truncate">{x.what}</span>}
                  </TableCell>
                  <TableCell className="hidden whitespace-nowrap text-muted-foreground lg:table-cell">
                    {x.when ? ago(x.when) : '—'}
                  </TableCell>
                  <TableCell />
                </TableRow>
              ))}
              {cut.outside.map((o) => {
                const running = o.cs.filter((c) => c.state === 'running').length;
                const one = o.cs.length === 1 ? o.cs[0] : undefined;
                const href = o.project
                  ? `/servers/${p.server.id}?tab=containers&at=compose`
                  : `/containers/${p.server.id}/${encodeURIComponent(o.cs[0]!.name)}`;
                const onClick = o.project ? toTab('containers', 'compose') : undefined;
                return (
                  <TableRow key={o.key} className="relative">
                    <TableCell className="max-w-0">
                      <NameCell
                        href={href}
                        onClick={onClick}
                        lead={<Tile icon={o.project ? LayersIcon : ContainerIcon} />}
                        name={o.project ?? o.cs[0]!.name}
                        sub={o.project ? t('server.composeProjectKind') : t('server.notManaged')}
                      />
                    </TableCell>
                    <TableCell>
                      <StateMark
                        state={one ? ctrState(one) : running === o.cs.length ? 'running' : running ? 'Pending' : 'exited'}
                        type="Container"
                      />
                    </TableCell>
                    <TableCell className="hidden max-w-0 md:table-cell">
                      {one ? (
                        <MonoCell>{imageWords(one.image)}</MonoCell>
                      ) : (
                        <span className="block truncate">
                          {t('server.runningOfTRunning', { running, t: t('count.container', { n: o.cs.length }) })}
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="hidden whitespace-nowrap text-muted-foreground lg:table-cell">
                      <ContainerUptime container={one} label />
                    </TableCell>
                    <TableCell className="text-right">
                      {canAdopt ? (
                        <RowActs always>
                          <Button
                            variant="outline"
                            size="xs"
                            nativeButton={false}
                            title={
                              o.project
                                ? t('server.adoptTheComposeProjectProject', { project: o.project })
                                : t('server.adoptNameAsADeployment', { name: o.cs[0]!.name })
                            }
                            render={<A href={href} morph={false} onClick={onClick} />}
                          >
                            {t('server.adopt')}
                            <ArrowRightIcon aria-hidden="true" />
                          </Button>
                        </RowActs>
                      ) : null}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
          {total > ON_SERVER_ROWS ? (
            <TableNote>
              <Msg
                k="server.andNMoreEveryContainer"
                values={{
                  n: total - ON_SERVER_ROWS,
                  link: (s) => (
                    <A
                      href="?tab=containers"
                      morph={false}
                      onClick={toTab('containers')}
                      className="text-foreground underline-offset-4 hover:underline"
                    >
                      {s}
                    </A>
                  ),
                }}
              />
            </TableNote>
          ) : null}
        </>
      )}
    </Section>
  );
}

/**
 * What has no server yet (no swarm either), so it could run here: a row each, its page a press away, and Place it here
 * (its settings, where its server is chosen). Only on a server that answers; only when there is any.
 */
function Unplaced({ server, up, docker }: { server: ServerRecord; up: boolean; docker: boolean }) {
  const lists = useValue(store.lists);
  // with Docker off, only a sandbox could run here
  const rows = up
    ? (docker ? (['App', 'Sandbox'] as const) : (['Sandbox'] as const)).flatMap((type) =>
        lists[type]
          .filter((x) => !x.template && !x.info.server_id && (x.type === 'Sandbox' ? !x.info.deployed_server_id : !x.info.swarm_id))
          .map((x) => ({ type, x })),
      )
    : [];
  if (!rows.length) return null;
  return (
    <Section title={t('server.withNoServerYet')} description={t('server.rowscountCouldRunHere', { rowsCount: rows.length })} flush>
      <Table caption={t('server.withNoServerYet')} containerClassName={FLUSH}>
        <TableBody>
          {rows.slice(0, 6).map(({ type, x }) => (
            <TableRow key={`${type}:${x.id}`} className="relative" data-morph-key={x.id}>
              <TableCell className="max-w-0">
                <NameCell href={hrefOf(type, x.id)} morph lead={<Tile icon={TYPE_ICON[type]} />} name={x.name} sub={kindName(type)} />
              </TableCell>
              <TableCell className="hidden max-w-0 text-muted-foreground md:table-cell">
                <span className="block truncate">{x.description || t('server.noServerChosen')}</span>
              </TableCell>
              <TableCell className="text-right">
                <RowActs always>
                  <Button
                    variant="outline"
                    size="xs"
                    nativeButton={false}
                    title={t('server.nameHasNoServerChoose', { name: x.name, name2: server.name })}
                    render={<A href={`${hrefOf(type, x.id)}?tab=settings`} morph={false} />}
                  >
                    {t('server.placeItHere')}
                    <ArrowRightIcon aria-hidden="true" />
                  </Button>
                </RowActs>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {rows.length > 6 ? <TableNote>{t('server.andNMoreWithNo', { n: rows.length - 6 })}</TableNote> : null}
    </Section>
  );
}
