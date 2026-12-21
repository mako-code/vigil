/**
 * The processes on a server's host (ListServerProcesses; the Processes specific on the server), or in one of its
 * containers (`container`: ListContainerProcesses, docker top), read again every 3 seconds while shown and the window is
 * in view. Sorted by CPU or memory (the column heads, or the switch), found by name, command or pid; Hold keeps the list
 * where it is. `folded` (the server's Overview) starts it closed under its head: nothing is read until it is opened, or
 * a link lands on it (`?at=processes`). A container with six processes or fewer shows each one's CPU and memory over
 * the last minutes under the list.
 *
 *   <ServerProcesses server={{ id, name }} />                       the host's
 *   <ServerProcesses server={{ id, name }} container="web-1" />     a container's
 */
import { useMemo, useRef, useState } from 'react';
import { Button } from '@/etro/ui/button';
import { SearchInput } from '@/etro/ui/search-input';
import { SegmentedControl, SegmentedControlItem } from '@/etro/ui/segmented-control';
import { Sparkline } from '@/etro/ui/sparkline';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/Table';
import { ActivityIcon, ChevronDownIcon, ChevronUpIcon, PauseIcon, PlayIcon } from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import { read } from '../lib/api';
import { useRead } from '../lib/reads';
import { useQuery } from '../lib/router';
import { ago, bytes, dateTime, num, pct } from '../lib/format';
import { Section } from './page';
import { Empty } from './app-parts';
import { FaultNotice } from './FaultNotice';
import { t, locale } from '../i18n';

interface Proc {
  pid: number;
  /** who runs it (may be missing on older agents) */
  user?: string;
  name: string;
  exe: string;
  cmd: string[];
  start_time: number;
  /** a container's processes may come without CPU (busybox's ps) */
  cpu_perc?: number;
  mem_mb?: number;
}
type SortKey = 'cpu' | 'mem';
const SHOWN = 150;
/** a container with this many processes or fewer shows each one's load over the last minutes under the list */
const EACH = 6;
/** readings kept per process: 3 minutes at one every 3 seconds */
const KEPT = 60;
const EVERY = 3000;
type Reading = { cpu?: number; mem?: number };

const cpuWords = (n: number | undefined) => (n === undefined ? '—' : n < 10 ? pct(n, 1) : pct(n, 0));
/** a table that runs to its section's edges (the section is its card) */
const FLUSH = 'rounded-none border-0 bg-transparent';

export function ServerProcesses(p: { server: { id: string; name: string }; container?: string; folded?: boolean }) {
  const landed = useQuery().get('at') === 'processes';
  const [open, setOpen] = useState(!p.folded || landed);
  const [paused, setPaused] = useState(false);
  const list = useRead(
    // a container that stops between two reads lists nothing (docker top refuses a stopped one)
    () =>
      p.container
        ? read('ListContainerProcesses', { server: p.server.id, container: p.container })
        : read('ListServerProcesses', { server: p.server.id }),
    open && !paused ? [p.server.id, p.container] : null,
    { pollMs: EVERY },
  );
  // the last list stays while the next is read, so rows never blank out between reads
  const last = useRef<Proc[] | undefined>(undefined);
  if (list.value) last.current = list.value;
  const procs = list.value ?? last.current;
  const [sort, setSort] = useState<SortKey>('cpu');
  const [q, setQ] = useState('');
  const it = q.trim().toLowerCase();
  const rows = useMemo(() => {
    const all = (procs ?? []).filter((x) => !it || String(x.pid) === it || `${x.name} ${x.cmd.join(' ')}`.toLowerCase().includes(it));
    const by = sort === 'cpu' ? (x: Proc) => x.cpu_perc ?? 0 : (x: Proc) => x.mem_mb ?? 0;
    return [...all].sort((a, b) => by(b) - by(a) || a.pid - b.pid);
  }, [procs, it, sort]);
  const shown = rows.slice(0, SHOWN);
  const totalMem = (procs ?? []).reduce((a, x) => a + (x.mem_mb ?? 0), 0);
  const top = Math.max(1, ...shown.map((x) => (sort === 'cpu' ? (x.cpu_perc ?? 0) : (x.mem_mb ?? 0))));

  // a container's few processes: each one's readings over the last minutes, kept by pid while it runs
  const series = useRef(new Map<number, Reading[]>());
  const seen = useRef<Proc[] | undefined>(undefined);
  if (p.container && list.value && list.value !== seen.current) {
    seen.current = list.value;
    const was = series.current;
    series.current = new Map(list.value.map((x) => [x.pid, [...(was.get(x.pid) ?? []), { cpu: x.cpu_perc, mem: x.mem_mb }].slice(-KEPT)]));
  }
  const each = !!p.container && !it && (procs?.length ?? 0) > 0 && (procs?.length ?? 0) <= EACH;

  const facts = procs
    ? [
        t('count.process', { n: procs.length }),
        t('server.bytesResident', { bytes: bytes(totalMem * 1048576) }),
        ...(rows.length > SHOWN ? [t('server.theShownBusiestShownFind', { SHOWN })] : []),
      ].join(' · ')
    : undefined;

  const head = (k: SortKey, label: string) => (
    <button
      type="button"
      aria-pressed={sort === k}
      onClick={() => setSort(k)}
      className={cn(
        'inline-flex items-center gap-1 rounded-sm hover:text-foreground focus-visible:focus-ring',
        sort === k && 'text-foreground',
      )}
    >
      {label}
      {sort === k ? <ChevronDownIcon aria-hidden="true" className="size-3" /> : null}
    </button>
  );
  const bar = (share: number, lead: boolean) => (
    <span aria-hidden="true" className="h-1 w-14 shrink-0 overflow-hidden rounded-full bg-muted">
      <span
        className={cn('block h-full rounded-full', lead ? 'bg-chart-1' : 'bg-muted-foreground/40')}
        style={{ width: `${Math.max(2, Math.min(1, share) * 100)}%` }}
      />
    </span>
  );

  const actions = open ? (
    <>
      <SearchInput
        size="sm"
        shortcut={null}
        className="w-44"
        aria-label={t('server.findAProcess')}
        placeholder={t('server.findAProcess')}
        value={q}
        onValueChange={(v) => setQ(String(v))}
      />
      {it ? (
        <span className="text-ui text-muted-foreground tabular-nums" role="status">
          {t('count.process', { n: rows.length })}
        </span>
      ) : null}
      <SegmentedControl size="sm" aria-label={t('server.sortBy')} value={sort} onValueChange={(v) => setSort(v as SortKey)}>
        <SegmentedControlItem value="cpu">CPU</SegmentedControlItem>
        <SegmentedControlItem value="mem">{t('server.memory')}</SegmentedControlItem>
      </SegmentedControl>
      <Button
        variant="ghost"
        size="sm"
        aria-pressed={paused}
        title={paused ? t('server.readEvery3SecondsAgain') : t('server.holdTheListWhereIt')}
        onClick={() => setPaused(!paused)}
      >
        {paused ? <PlayIcon aria-hidden="true" /> : <PauseIcon aria-hidden="true" />}
        {paused ? t('server.resume') : t('server.hold')}
      </Button>
      {p.folded ? (
        <Button variant="ghost" size="sm" onClick={() => setOpen(false)}>
          <ChevronUpIcon aria-hidden="true" />
          {t('server.hide')}
        </Button>
      ) : null}
    </>
  ) : (
    <Button variant="ghost" size="sm" onClick={() => setOpen(true)}>
      <ChevronDownIcon aria-hidden="true" />
      {t('server.showProcesses')}
    </Button>
  );

  return (
    <div id="processes" className="grid gap-5">
      <Section title={t('server.processes')} description={open ? facts : undefined} actions={actions} flush>
        {open ? (
          <>
            <FaultNotice of={list} />
            {!procs ? (
              list.fault ? null : (
                <p className="px-4 py-3 text-ui text-muted-foreground">{t('server.readingTheProcesses')}</p>
              )
            ) : !procs.length ? (
              <Empty
                icon={ActivityIcon}
                title={t('server.noProcesses')}
                line={p.container ? t('server.dockerTopListedNothingThe') : t('server.theAgentCouldNotList')}
              />
            ) : (
              <Table
                caption={
                  p.container
                    ? t('server.processesInContainer', { container: p.container })
                    : t('server.processesOnName', { name: p.server.name })
                }
                containerClassName={FLUSH}
                className="text-ui"
              >
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-20 text-right tabular-nums">{t('server.pid')}</TableHead>
                    <TableHead>{t('server.process2')}</TableHead>
                    <TableHead className="hidden md:table-cell">{t('server.user')}</TableHead>
                    <TableHead aria-sort={sort === 'cpu' ? 'descending' : undefined}>{head('cpu', 'CPU')}</TableHead>
                    <TableHead aria-sort={sort === 'mem' ? 'descending' : undefined}>{head('mem', t('parts.memory'))}</TableHead>
                    <TableHead className="hidden text-right sm:table-cell">{t('server.started')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {shown.map((x) => (
                    <TableRow key={x.pid}>
                      <TableCell className="py-1.5 text-right text-muted-foreground tabular-nums">{x.pid}</TableCell>
                      <TableCell className="max-w-0 py-1.5" title={x.cmd.join(' ')} translate="no">
                        <span className="flex min-w-0 flex-col">
                          <b className="truncate font-medium">{x.name}</b>
                          <span className="truncate font-mono text-meta text-muted-foreground">{x.cmd.join(' ') || x.exe}</span>
                        </span>
                      </TableCell>
                      <TableCell className="hidden max-w-32 truncate py-1.5 text-muted-foreground md:table-cell" title={x.user}>
                        {x.user || '—'}
                      </TableCell>
                      <TableCell className="py-1.5">
                        <span className="flex items-center gap-2">
                          {bar((x.cpu_perc ?? 0) / (sort === 'cpu' ? top : 100), sort === 'cpu')}
                          <span className="tabular-nums">{cpuWords(x.cpu_perc)}</span>
                        </span>
                      </TableCell>
                      <TableCell className="py-1.5">
                        <span className="flex items-center gap-2">
                          {bar((x.mem_mb ?? 0) / (sort === 'mem' ? top : Math.max(1, totalMem)), sort === 'mem')}
                          <span className="tabular-nums">{x.mem_mb === undefined ? '—' : bytes(x.mem_mb * 1048576)}</span>
                        </span>
                      </TableCell>
                      <TableCell
                        className="hidden py-1.5 text-right text-muted-foreground tabular-nums sm:table-cell"
                        title={x.start_time ? dateTime(x.start_time) : undefined}
                      >
                        {x.start_time ? ago(x.start_time) : '—'}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </>
        ) : null}
      </Section>
      {/* a container with a few processes: what each has done over the last minutes, so the tab reads full */}
      {open && each ? (
        <section aria-label={t('server.eachProcessOverTheLast')} className="grid gap-3">
          <h3 className="flex items-baseline gap-2 text-title">
            {t('server.eachProcess')}
            <span className="text-ui font-normal text-muted-foreground">{t('server.overTheLast3Minutes')}</span>
          </h3>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {shown.map((x) => {
              const r = series.current.get(x.pid) ?? [];
              const cpu = r.filter((v) => v.cpu !== undefined).map((v) => v.cpu!);
              const mem = r.filter((v) => v.mem !== undefined).map((v) => v.mem!);
              return (
                <div
                  key={x.pid}
                  role="group"
                  aria-label={t('server.namePidPid', { name: x.name, pid: String(x.pid) })}
                  className="grid min-w-0 gap-2 rounded-xl border border-border bg-card p-4"
                >
                  <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                    <b className="truncate text-title font-medium">{x.name}</b>
                    <span className="text-meta text-muted-foreground">
                      {t('server.processFacts', {
                        // an identifier, not a quantity: never grouped (590111, as the table shows it)
                        pid: String(x.pid),
                        user: x.user || 'none',
                        ago: x.start_time ? ago(x.start_time) : 'none',
                        cpu: r.length && !cpu.length ? 'none' : 'yes',
                      })}
                    </span>
                  </div>
                  <code className="truncate font-mono text-meta text-muted-foreground">{x.cmd.join(' ') || x.exe}</code>
                  <div className={cn('grid gap-3', cpu.length && mem.length && 'grid-cols-2')}>
                    {cpu.length ? (
                      <div className="grid min-w-0 gap-1">
                        <span className="flex items-baseline justify-between text-meta text-muted-foreground">
                          {t('server.cpuOfOneCore')}
                          <span className="text-foreground tabular-nums">{cpuWords(cpu.at(-1))}</span>
                        </span>
                        <Sparkline
                          variant="area"
                          color="chart-1"
                          height={48}
                          label={t('server.nameCpu', { name: x.name })}
                          data={cpu.length > 1 ? cpu : [cpu[0]!, cpu[0]!]}
                          format={(n) => (n < 10 ? num(n, { min: 1, max: 1 }) : num(n, { min: 0, max: 0 }))}
                          locale={locale()}
                        />
                      </div>
                    ) : null}
                    {mem.length ? (
                      <div className="grid min-w-0 gap-1">
                        <span className="flex items-baseline justify-between text-meta text-muted-foreground">
                          {t('server.memory')}
                          <span className="text-foreground tabular-nums">{bytes((mem.at(-1) ?? 0) * 1048576)}</span>
                        </span>
                        <Sparkline
                          variant="area"
                          color="chart-2"
                          height={48}
                          label={t('server.nameMemory', { name: x.name })}
                          data={mem.length > 1 ? mem : [mem[0]!, mem[0]!]}
                          format={(n) => bytes(n * 1048576)}
                          locale={locale()}
                        />
                      </div>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      ) : null}
    </div>
  );
}
