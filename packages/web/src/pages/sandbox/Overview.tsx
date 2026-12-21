/**
 * A sandbox's Overview (SandboxPage.tsx): what is wrong first (its open alerts and its server's, only when any), then the
 * work beside what it is. Across the page, its load now as one row of figures (CPU of its vCPUs and memory of its limit,
 * each over the last two minutes, read every 2 s; its network; its root disk; how long it has been up), or, stopped,
 * what it is. The main column: how to reach it (its ports, a link where bound to every address, and its own links), then
 * what it printed lately (the last lines of its log, for those with Logs). The side
 * column: the microVM and how it boots (Change opens Settings), and its last runs. Not on a server yet (never deployed,
 * or its server out of reach), one card says so with what it will be.
 */
import { focusWhenScrollable } from '../../lib/scroll-focus';
import { pollVisible } from '../../lib/poll';
import { useEffect, useState, type ReactNode } from 'react';
import { Sparkline } from '@/etro/ui/sparkline';
import { Button } from '@/etro/ui/button';
import {
  ExternalIcon,
  GaugeIcon,
  HardDriveIcon,
  HistoryIcon,
  LinkIcon,
  MemoryChipIcon,
  PlugIcon,
  StopCircleIcon,
  SwapVerticalIcon,
  TimerIcon,
} from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import { read } from '../../lib/api';
import { store, useList } from '../../lib/store';
import { useValue } from '../../lib/signal';
import { setQuery } from '../../lib/router';
import { ago, bytes, pct, rate, tick, uptime, webHref } from '../../lib/format';
import { TYPE_ICON } from '../../lib/icons';
import { useRead, type Read } from '../../lib/reads';
import { Columns, Facts, Section } from '../../components/page';
import { Mono } from '../../components/app-parts';
import { FaultNotice } from '../../components/FaultNotice';
import { Figure, Figures } from '../../components/Figures';
import { flatSeries, OpenAlerts, RecentRuns } from '../../components/SidePanels';
import { memWords } from '../../components/ListCells';
import { ListNote, splitUnit } from '../fleet-ui';
import { mountLines, networkWords, timeoutWords, type SandboxRecord, type SandboxStats, type SandboxStatus } from './shape';
import { locale, t } from '../../i18n';

type Point = { t: number; v: number };
interface Load {
  cpu: Point[];
  mem: Point[];
  last: SandboxStats | null;
  /** network and disk as rates, from two readings */
  rates: { rx: number; tx: number; dw: number } | null;
}
const NONE: Load = { cpu: [], mem: [], last: null, rates: null };
const EVERY = 2000;
const SPAN = 120_000;

/** its load while it runs: msb's metrics every 2 s (while the page is in view), CPU as a share of its vCPUs */
function useLoad(id: string, running: boolean): Load {
  const [load, setLoad] = useState<Load>(NONE);
  useEffect(() => {
    if (!running) return;
    let live = true;
    let prev: SandboxStats | null = null;
    const sample = async () => {
      const m = await read('GetSandboxStats', { sandbox: id }).catch(() => null);
      if (!m || !live) return;
      const at = Date.now();
      const before = prev;
      prev = m;
      const s = before && m.ts > before.ts ? (m.ts - before.ts) / 1000 : 0;
      setLoad((x) => ({
        last: m,
        rates:
          s && before
            ? {
                rx: Math.max(0, (m.net_rx_bytes - before.net_rx_bytes) / s),
                tx: Math.max(0, (m.net_tx_bytes - before.net_tx_bytes) / s),
                dw: Math.max(0, (m.disk_write_bytes - before.disk_write_bytes) / s),
              }
            : x.rates,
        cpu: [...x.cpu.slice(-80), { t: at, v: m.cpu_percent / Math.max(1, m.cpus) }],
        mem: [...x.mem.slice(-80), { t: at, v: m.memory_bytes / 1048576 }],
      }));
    };
    const stop = pollVisible(EVERY, sample);
    return () => {
      live = false;
      stop();
    };
  }, [id, running]);
  return running ? load : NONE;
}

/** the readings of the last two minutes, oldest first (a sparkline needs two) */
const vals = (xs: Point[]) => {
  const from = Date.now() - SPAN;
  const v = xs.filter((x) => x.t >= from).map((x) => x.v);
  return v.length > 1 ? v : [v[0] ?? 0, v[0] ?? 0];
};
const pctWords = (n: number) => pct(n, n < 10 ? 1 : 0);

export function Overview(p: {
  sb: SandboxRecord;
  state?: string;
  status: Read<SandboxStatus>;
  /** may change its settings: Change on the microVM's card */
  canWrite: boolean;
}) {
  const c = p.sb.config;
  const st = p.status.value;
  const listed = st?.listed;
  const servers = useList('Server');
  const server = servers.find((x) => x.id === (p.sb.info?.deployed_server_id || st?.server?.id || c.server_id));
  const alerts = useValue(store.alerts);
  const any = alerts.some((a) => a.target?.id === p.sb.id || (!!server && a.target?.id === server.id));
  const openAlerts = any ? (
    <OpenAlerts
      ids={[p.sb.id]}
      title={t('sandbox.openAlerts')}
      also={server ? { ids: [server.id], label: t('sandbox.onItsServer') } : undefined}
    />
  ) : null;

  // not on a server yet: what it will be, and why it is not there
  if (!listed) {
    if (p.status.fault)
      return (
        <div className="grid gap-5">
          {openAlerts}
          <FaultNotice of={p.status} />
        </div>
      );
    if (!st)
      return (
        <p role="status" className="text-ui text-muted-foreground">
          {t('sandbox.readingTheSandbox')}
        </p>
      );
    const away = p.state === 'Unknown';
    const I = TYPE_ICON.Sandbox;
    return (
      <div className="grid gap-5">
        {openAlerts}
        <Section>
          <div className="grid gap-5">
            <div className="flex min-w-0 items-start gap-3">
              <span
                aria-hidden="true"
                className={cn(
                  'grid size-12 shrink-0 place-items-center rounded-lg border',
                  away ? 'border-warning/40 bg-warning/10 text-warning-text' : 'border-border bg-muted text-muted-foreground',
                )}
              >
                <I className="size-6" />
              </span>
              <div className="grid min-w-0 gap-1">
                <h2 className="text-title text-foreground">{away ? t('sandbox.itsServerIsNotReachable') : t('sandbox.notDeployedYet2')}</h2>
                <p className="max-w-[70ch] text-ui text-pretty text-muted-foreground">
                  {away
                    ? t('sandbox.vigilReadsTheSandboxAgain')
                    : t('sandbox.deployAndAMicrovmBoots', { image: c.image, name: st.server?.name ?? t('sandbox.itsServer2') })}
                </p>
              </div>
            </div>
            <Facts
              className="max-w-2xl"
              rows={[
                [t('sandbox.image'), <Mono>{c.image}</Mono>],
                [t('sandbox.size'), t('sandbox.cpusVcpuMemwords', { cpus: c.cpus, memWords: memWords(c.memory_mib) })],
                [t('sandbox.network'), networkWords(c)],
                [t('sandbox.runs'), c.command ? <Mono>{c.command}</Mono> : t('sandbox.nothingItWaitsForCommands')],
              ]}
            />
          </div>
        </Section>
      </div>
    );
  }

  return (
    <div className="grid gap-5">
      {openAlerts}
      {/* its load across the page: five figures read best in one row */}
      <LoadFigures sb={p.sb} running={p.state === 'Running'} listed={listed} />
      <Columns
        main={
          <>
            <Reach status={st!} links={c.links ?? []} />
            {/* what it printed lately, for those who may read its logs */}
            {p.sb.permission?.specific?.includes('Logs') ? (
              <LatestOutput sb={p.sb} running={p.state === 'Running'} state={p.state} />
            ) : null}
          </>
        }
        side={
          <>
            <Section
              title={t('sandbox.theMicrovm')}
              description={t('sandbox.howItBoots')}
              actions={
                p.canWrite ? (
                  <Button type="button" variant="ghost" size="xs" onClick={() => setQuery({ tab: 'settings' })}>
                    {t('parts.change')}
                  </Button>
                ) : undefined
              }
            >
              <MicroVm sb={p.sb} created={listed.created_at} version={st?.capability?.version} />
            </Section>
            <RecentRuns type="Sandbox" id={p.sb.id} rows={4} all={`/sandboxes/${p.sb.id}?tab=runs`} />
          </>
        }
      />
    </div>
  );
}

/** the last lines it printed (GetSandboxLog), read again every 10 s while it runs and when its state changes */
function LatestOutput(p: { sb: SandboxRecord; running: boolean; state?: string }) {
  const log = useRead(() => read('GetSandboxLog', { sandbox: p.sb.id, tail: 14 }), [p.sb.id, p.state], {
    pollMs: p.running ? 10_000 : undefined,
  });
  return (
    <Section
      title={t('sandbox.latestOutput')}
      description={t('sandbox.latestOutputLine')}
      actions={
        <Button type="button" variant="ghost" size="xs" onClick={() => setQuery({ tab: 'logs' })}>
          {t('sandbox.allLogs')}
        </Button>
      }
    >
      {log.fault ? (
        <FaultNotice of={log} />
      ) : log.value === undefined ? (
        <p role="status" className="text-ui text-muted-foreground">
          {t('sandbox.reading')}
        </p>
      ) : !log.value.length ? (
        <p className="text-ui text-muted-foreground">{t('sandbox.nothingPrintedYet')}</p>
      ) : (
        <pre
          ref={focusWhenScrollable}
          className="focus-visible:focus-ring-inset max-h-80 overflow-auto rounded-lg border border-border bg-muted/40 px-3 py-2 font-mono text-meta leading-relaxed break-all whitespace-pre-wrap text-foreground"
        >
          {log.value.map((l) => l.text).join('\n')}
        </pre>
      )}
    </Section>
  );
}

/** what the microVM is and how it boots (its name, image and size are the header's) */
function MicroVm(p: { sb: SandboxRecord; created?: number; version?: string }) {
  useValue(tick);
  const c = p.sb.config;
  const mounts = mountLines(c);
  const rows: [ReactNode, ReactNode | undefined][] = [
    [t('sandbox.disk'), memWords(c.root_disk_mib || 4096)],
    [t('sandbox.network'), networkWords(c)],
    [t('sandbox.runs'), c.command ? <Mono>{c.command}</Mono> : t('sandbox.nothingItWaitsForCommands')],
    [t('sandbox.workingFolder'), c.workdir ? <Mono>{c.workdir}</Mono> : undefined],
    [t('sandbox.stopsItself'), timeoutWords(c) || undefined],
    [
      t('sandbox.mounts'),
      mounts.length ? (
        <span className="grid gap-0.5">
          {mounts.map((l) => (
            <Mono key={l}>{l}</Mono>
          ))}
        </span>
      ) : (
        t('sandbox.noneAHostFolderOr')
      ),
    ],
    [t('sandbox.made'), p.created ? ago(p.created) : undefined],
    // the runtime's own name and version, as msb says them
    [t('sandbox.runtime'), p.version ? `msb ${p.version}` : undefined],
  ];
  return <Facts rows={rows.filter((r): r is [ReactNode, ReactNode] => r[1] !== undefined)} />;
}

/** its load now: CPU and memory over the last two minutes, its network, its root disk, how long it has been up */
function LoadFigures(p: { sb: SandboxRecord; running: boolean; listed: NonNullable<SandboxStatus['listed']> }) {
  useValue(tick);
  const c = p.sb.config;
  const load = useLoad(p.sb.id, p.running);
  if (!p.running) {
    const made = p.listed.created_at ? splitUnit(ago(p.listed.created_at)) : null;
    return (
      <Figures label={t('sandbox.nameNow', { name: p.sb.name })}>
        <Figure
          label={t('sandbox.notRunning')}
          icon={StopCircleIcon}
          value={p.listed.status ?? t('sandbox.stoppedWord')}
          line={t('sandbox.startItToSeeIts')}
        />
        <Figure
          label={t('sandbox.size')}
          icon={MemoryChipIcon}
          value={String(p.listed.cpus ?? c.cpus)}
          unit={t('sandbox.vcpuMemwords', { memWords: memWords(p.listed.memory_mib ?? c.memory_mib) })}
          line={c.root_disk_mib ? t('sandbox.memwordsDisk', { memWords: memWords(c.root_disk_mib) }) : t('sandbox.ibDisk')}
        />
        <Figure
          label={t('sandbox.made')}
          icon={HistoryIcon}
          value={made ? made[0] : '—'}
          unit={made ? made[1] : undefined}
          line={t('sandbox.fromImage', { image: c.image })}
        />
      </Figures>
    );
  }
  const { last, rates, cpu, mem } = load;
  const cpuNow = cpu.length ? cpu[cpu.length - 1]!.v : undefined;
  const cpuTop = Math.max(0, ...cpu.map((x) => x.v));
  const memShare = last?.memory_limit_bytes ? last.memory_bytes / last.memory_limit_bytes : undefined;
  // a CPU that stayed under 1% the whole time says so in words instead of a flat line
  const idleCpu = cpu.length > 2 && cpuTop < 1;
  const flatMem = mem.length < 2 || flatSeries(mem.map((x) => x.v));
  const diskTotal = last?.disk_used_bytes !== undefined ? last.disk_used_bytes + (last.disk_free_bytes ?? 0) : undefined;
  const spark = (xs: Point[], color: 'chart-1' | 'chart-2', label: string) => (
    <Sparkline variant="area" color={color} label={label} data={vals(xs)} height={40} locale={locale()} />
  );
  const net = rates ? splitUnit(rate(rates.rx)) : null;
  return (
    <section aria-labelledby={`load-${p.sb.id}`} className="grid min-w-0 gap-2">
      <div className="flex flex-wrap items-baseline gap-x-3 px-1">
        <h2 id={`load-${p.sb.id}`} className="text-ui font-medium text-foreground">
          {t('sandbox.load')}
        </h2>
        <span className="text-meta text-muted-foreground">{t('sandbox.theLast2MinutesRead')}</span>
      </div>
      <Figures label={t('sandbox.nameNow', { name: p.sb.name })}>
        <Figure
          label="CPU"
          icon={GaugeIcon}
          series="cpu"
          live
          value={cpuNow !== undefined ? pctWords(cpuNow) : '—'}
          meter={cpuNow !== undefined ? Math.min(1, cpuNow / 100) : undefined}
          line={t('sandbox.ofItsCpusVcpu', { cpus: last?.cpus ?? c.cpus })}
          chart={
            idleCpu ? (
              <span className="text-meta text-muted-foreground tabular-nums">
                {t('sandbox.cpuNowAtMost', { now: pctWords(cpuNow ?? 0), top: pctWords(cpuTop) })}
              </span>
            ) : cpu.length > 1 ? (
              spark(cpu, 'chart-1', t('sandbox.nameCpu', { name: p.sb.name }))
            ) : undefined
          }
        />
        <Figure
          label={t('sandbox.memory')}
          icon={MemoryChipIcon}
          series="mem"
          live
          value={last ? bytes(last.memory_bytes) : '—'}
          meter={memShare}
          meterTone={memShare === undefined ? undefined : memShare >= 0.95 ? 'fail' : memShare >= 0.85 ? 'warn' : undefined}
          line={last ? t('sandbox.ofBytes', { bytes: bytes(last.memory_limit_bytes) }) : t('sandbox.reading')}
          chart={flatMem ? undefined : spark(mem, 'chart-2', t('sandbox.nameMemory', { name: p.sb.name }))}
        />
        <Figure
          label={t('sandbox.network')}
          icon={SwapVerticalIcon}
          series="net"
          live
          value={net ? net[0] : '—'}
          unit={net ? t('sandbox.splitunitIn', { splitUnit: net[1] }) : undefined}
          line={rates ? t('sandbox.rateOut', { rate: rate(rates.tx) }) : t('sandbox.fromTheNextTwoReadings')}
        />
        <Figure
          label={diskTotal !== undefined ? t('sandbox.rootDiskUsed') : t('sandbox.diskWritten')}
          icon={HardDriveIcon}
          live
          value={last ? bytes(diskTotal !== undefined ? last.disk_used_bytes : last.disk_write_bytes) : '—'}
          unit={diskTotal !== undefined ? t('sandbox.ofBytes', { bytes: bytes(diskTotal) }) : undefined}
          meter={diskTotal ? last!.disk_used_bytes! / diskTotal : undefined}
          line={
            diskTotal !== undefined
              ? t('sandbox.writtenRate', { rate: rates ? rate(rates.dw) : bytes(last!.disk_write_bytes) })
              : rates
                ? rate(rates.dw)
                : undefined
          }
        />
        <Figure
          label={t('sandbox.upFor')}
          icon={TimerIcon}
          value={<span className="text-title">{last ? uptime(last.uptime_secs) : '—'}</span>}
          line={t('sandbox.sinceItsLastStart')}
        />
      </Figures>
    </section>
  );
}

/** how to reach it: its ports (a link where bound to every address), then its own links */
function Reach(p: { status: SandboxStatus; links: string[] }) {
  const host = p.status.server?.public_address || location.hostname;
  const ports = p.status.ports ?? [];
  const local = ports.find((x) => !x.public);
  const none = !ports.length && !p.links.length;
  const row = cn('flex min-w-0 items-start gap-3 px-4 py-2.5 text-ui');
  const link = cn(row, 'hover:bg-accent focus-visible:focus-ring');
  return (
    <Section title={t('sandbox.howToReachIt')} flush={!none}>
      {none ? (
        <p className="text-ui text-muted-foreground">{t('sandbox.itPublishesNoPortsHost')}</p>
      ) : (
        <div className="divide-y divide-border">
          {ports.map((x) =>
            x.public && x.protocol === 'tcp' ? (
              <a key={`${x.bind}:${x.host}`} href={`http://${host}:${x.host}`} target="_blank" rel="noreferrer" className={link}>
                <PlugIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                <span className="grid min-w-0 flex-1 gap-0.5">
                  <span className="text-foreground tabular-nums">
                    {x.host} → {x.guest}
                  </span>
                  <span className="font-mono text-meta break-all text-muted-foreground">
                    {host}:{x.host}
                  </span>
                </span>
                <ExternalIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              </a>
            ) : (
              <div key={`${x.bind}:${x.host}/${x.protocol}`} className={row}>
                <PlugIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                <span className="grid min-w-0 flex-1 gap-0.5">
                  <span className="text-foreground tabular-nums">
                    {x.bind}:{x.host} → {x.guest}
                    {x.protocol !== 'tcp' ? `/${x.protocol}` : ''}
                  </span>
                  <span className="text-meta text-muted-foreground">
                    {x.public ? t('sandbox.onEveryAddress') : t('sandbox.boundToBindReachableOn', { bind: x.bind })}
                  </span>
                </span>
              </div>
            ),
          )}
          {local ? <ListNote>{t('sandbox.writePublicPort', { port: `0.0.0.0:${local.host}:${local.guest}` })}</ListNote> : null}
          {p.links.map((l) => {
            const href = webHref(l);
            return href ? (
              <a key={l} href={href} target="_blank" rel="noreferrer" className={link}>
                <LinkIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                <span className="grid min-w-0 flex-1 gap-0.5">
                  <span className="break-all text-foreground">{l.replace(/^https?:\/\//, '')}</span>
                  <span className="text-meta text-muted-foreground">{t('sandbox.aLinkOfItsOwn')}</span>
                </span>
                <ExternalIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              </a>
            ) : (
              <div key={l} className={row}>
                <LinkIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 break-all text-foreground">{l}</span>
              </div>
            );
          })}
        </div>
      )}
    </Section>
  );
}
