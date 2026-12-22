/**
 * The one list of containers: the Containers place (every server, with its header)
 * and a server's Containers tab (`server` set: that server's containers only, no header, no server column or filter).
 *
 * One card: its bar holds the search, the states with their counts (All, Running, Not running, Unhealthy when any:
 * `?state=`), the server (the place, with more than one) and the owner, then New container (a server the person may
 * manage) and the table or cards switch. The table: the name on its tile with its image in mono under it, the state,
 * the server, the owner (its app or swarm, a link), the published ports, live CPU and memory beside short bars, how
 * long it has been up; under the pointer Start or Restart and a shell, then the row's More (Stop asks first, Logs,
 * Shell, Inspect). Rows can be chosen together for Start, Restart, Stop and Remove (asks with the count). A row opens
 * the container's page, growing into its header. After the place's list: the busiest now. Live: read again when Core
 * says the containers changed, the load every 3 s while the page is in view.
 *
 * Who may act comes from the person's permission on each container's server (containers have none of their own):
 * Operate starts, stops and removes, the Terminal permission opens a shell, Manage makes a container.
 */
import type { FleetContainer, PortBinding } from '@vigil/shared';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { SortingState } from '@tanstack/react-table';
import { AnimatedNumber } from '@/etro/ui/animated-number';
import { Button } from '@/etro/ui/button';
import { Card } from '@/etro/ui/card';
import { DataTable, type DataTableColumn } from '@/etro/ui/data-table';
import { ScrollCue } from '@/components/Table';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@/etro/ui/dropdown-menu';
import { SearchInput } from '@/etro/ui/search-input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/etro/ui/select';
import { Toggle } from '@/etro/ui/toggle';
import { ToggleGroup, ToggleGroupItem } from '@/etro/ui/toggle-group';
import {
  BracesIcon,
  ContainerIcon,
  GridIcon,
  ListIcon,
  LogsIcon,
  PlayIcon,
  PlusIcon,
  RefreshIcon,
  ServerIcon,
  StopIcon,
  TerminalIcon,
  TrashIcon,
} from '@/etro/ui/icons';
import type { MarkStatus } from '@/etro/ui/status-mark';
import { cn } from '@/etro/lib/utils';
import { read, type Execution } from '../lib/api';
import { rowsById } from '../lib/list-index';
import { store, useList, type ListItem } from '../lib/store';
import { useRead } from '../lib/reads';
import { useValue } from '../lib/signal';
import { A, go, setQuery, useQuery } from '../lib/router';
import { runExecution } from '../lib/run';
import { bytes, pct } from '../lib/format';
import { hrefOf, containerHref, containerKey } from '../lib/paths';
import { kindName, kindWord, kindWords } from '../lib/kinds';
import { useContainerTime } from '../lib/uptime';
import { pollVisible } from '../lib/poll';
import { execHref, ownerIcon, remember, remembered } from '../pages/fleet-shared';
import { ListHeader, Section } from './page';
import { StateMark } from './StateMark';
import { Empty } from './app-parts';
import { ServerCoverage, useServerCoverage } from './ServerCoverage';
import { FaultNotice } from './FaultNotice';
import { MoreButton, type MenuItem } from './ResourceMenu';
import { BulkBar, useSelection, type BulkAction, type RowRun } from './BulkBar';
import { IDLE_CPU } from './SidePanels';
import { tableCells } from './table-cells';
import { useAsk } from './AskFirst';
import { NewContainer } from './NewContainer';
import { t, locale } from '../i18n';

type StateKey = 'running' | 'stopped' | 'unhealthy';
const STATE_KEYS: readonly StateKey[] = ['running', 'stopped', 'unhealthy'];
type View = 'table' | 'cards';
interface Row extends FleetContainer {
  key: string;
  cpu?: number;
  mem_mb?: number;
  mem_perc?: number;
}

const cells = tableCells<
  Row,
  {
    servers: ReadonlyMap<string, ListItem>;
    menuOf: (r: Row) => MenuItem[];
  }
>();
const portsCell = cells.cell((r, { servers }) => <PortsCell r={r} host={servers.get(r.server_id)?.info.public_address} />);
const actionsCell = cells.cell((r, { servers, menuOf }) => <RowActs r={r} server={servers.get(r.server_id)} menu={menuOf(r)} />);

/** a container's state as the marks know it: unhealthy over running */
export const containerState = (r: { state?: string; health?: string }) => (r.health === 'unhealthy' ? 'unhealthy' : (r.state ?? ''));
const operates = (s?: ListItem) => s?.permission_level === 'Operate' || s?.permission_level === 'Manage';

/** the published ports as host→container (udp said), each once */
export function publishedPorts(ports: PortBinding[] | undefined) {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of ports ?? []) {
    if (!p.public_port) continue;
    const k = `${p.public_port}:${p.private_port}/${p.type}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(p.type === 'tcp' ? `${p.public_port}→${p.private_port}` : `${p.public_port}→${p.private_port}/${p.type}`);
  }
  return out;
}

const level = (v: number | undefined, warn: number, fail: number) =>
  v === undefined ? undefined : v >= fail ? 'fail' : v >= warn ? 'warn' : undefined;

/**
 * a figure beside a short bar (a cell's CPU or memory): amber from `warn`, red from `fail`. With no figure (a stopped
 * container) a quiet dash in the figure's place and the bar's room kept, so the column's figures stay in one line.
 */
function Meter(p: { value?: number; text?: string; warn?: number; fail?: number }) {
  const l = level(p.value, p.warn ?? 70, p.fail ?? 90);
  const v = Math.min(100, Math.max(0, p.value ?? 0));
  return (
    <span className="inline-flex items-center justify-end gap-2 tabular-nums">
      {p.text === undefined ? <span className="text-muted-foreground">—</span> : <span>{p.text}</span>}
      <span
        aria-hidden="true"
        className={cn('relative h-1 w-8 overflow-hidden rounded-full bg-muted', p.text === undefined && 'invisible')}
      >
        <span
          className={cn(
            'absolute inset-y-0 start-0 rounded-full',
            l === 'fail' ? 'bg-destructive' : l === 'warn' ? 'bg-warning' : 'bg-muted-foreground/60',
          )}
          style={{ width: `${v}%` }}
        />
      </span>
    </span>
  );
}

/** the states chosen in the address (`?state=running,unhealthy`): none chosen is every one */
const statesFrom = (v: string | null): StateKey[] => STATE_KEYS.filter((k) => (v ?? '').split(',').includes(k));

export function ContainerList({ server }: { server?: string }) {
  const q = useQuery();
  const place = !server;
  const search = q.get('q') ?? '';
  const states = statesFrom(q.get('state'));
  const serverFilter = place ? (q.get('server') ?? '') : '';
  const owner = q.get('owner') ?? '';
  const [stored, setStored] = useState<View>(() => (remembered('vigil.containers.view', 'table') === 'cards' ? 'cards' : 'table'));
  const view: View = q.get('view') === 'cards' || q.get('view') === 'table' ? (q.get('view') as View) : stored;
  const changed = useValue(store.containersTick);
  const servers = useList('Server').filter((s) => !s.template);
  const scope = server ?? serverFilter;
  const coverage = useServerCoverage(scope ? servers.filter((s) => s.id === scope) : servers);
  const statesKey = servers.map((s) => s.id + s.state + s.info.docker).join(',');
  const byId = rowsById(servers);
  const serverName = (id: string) => byId.get(id)?.name ?? id;

  const list = useRead(() => read('ListAllContainers', server ? { servers: [server] } : {}), [server ?? '', statesKey], {
    refreshTick: changed,
  });

  // live CPU and memory: a reading every 3 s while the page is in view
  const [stats, setStats] = useState<Record<string, { cpu: number; mem_mb: number; mem_perc: number }>>({});
  useEffect(() => {
    let gone = false;
    const pull = async () => {
      try {
        const xs = await read('ListAllContainerStats', server ? { servers: [server] } : {});
        if (gone) return;
        const next: Record<string, { cpu: number; mem_mb: number; mem_perc: number }> = {};
        for (const x of xs) next[`${x.server_id}:${x.name}`] = { cpu: x.cpu_perc, mem_mb: x.mem_used_mb, mem_perc: x.mem_perc };
        setStats(next);
      } catch {}
    };
    const stop = pollVisible(3000, pull);
    return () => {
      gone = true;
      stop();
    };
  }, [server]);

  const rows = useMemo<Row[]>(
    () =>
      (list.value ?? []).map((c) => {
        const key = `${c.server_id}:${c.name}`;
        const s = stats[key];
        return {
          ...c,
          key,
          server_name: c.server_name ?? byId.get(c.server_id)?.name ?? c.server_id,
          cpu: s?.cpu,
          mem_mb: s?.mem_mb,
          mem_perc: s?.mem_perc,
        };
      }),
    [list.value, stats, byId],
  );
  const multi = new Set(rows.map((r) => r.server_id)).size > 1;

  const inServer = rows.filter((r) => !serverFilter || r.server_id === serverFilter);
  const counts = {
    all: inServer.length,
    running: inServer.filter((r) => r.state === 'running').length,
    stopped: inServer.filter((r) => r.state !== 'running').length,
    unhealthy: inServer.filter((r) => containerState(r) === 'unhealthy').length,
  };
  const owners = useMemo(() => {
    const m = new Map<string, string>();
    for (const r of rows)
      if (r.owner) m.set(`${r.owner.type}:${r.owner.id}`, t('container.ownerOfKind', { name: r.owner.name, type: r.owner.type }));
    return [...m].sort((a, b) => a[1].localeCompare(b[1]));
  }, [rows]);
  const needle = search.trim().toLowerCase();
  const filtered = inServer.filter((r) => {
    if (owner === 'none' && r.owner) return false;
    if (owner && owner !== 'none' && `${r.owner?.type}:${r.owner?.id}` !== owner) return false;
    // the states chosen are alternatives: a row in any of them stays
    if (
      states.length &&
      !states.some((k) =>
        k === 'running' ? r.state === 'running' : k === 'stopped' ? r.state !== 'running' : containerState(r) === 'unhealthy',
      )
    )
      return false;
    if (needle && !`${r.name} ${r.image} ${r.owner?.name ?? ''} ${r.service ?? ''} ${r.project ?? ''}`.toLowerCase().includes(needle))
      return false;
    return true;
  });
  const filtering = !!(needle || states.length || serverFilter || owner);

  // the order: the place by name, a server's tab what Vigil owns first (then compose projects, then the loose ones)
  const [sorting, setSorting] = useState<SortingState>(() => [{ id: place ? 'name' : 'owner', desc: false }]);
  const sel = useSelection(useMemo(() => filtered.map((r) => r.key), [filtered]));
  const picked = filtered.filter((r) => sel.has(r.key));
  const [rowRuns, setRowRuns] = useState<Record<string, RowRun>>({});
  const rowStatus = (r: Row): MarkStatus | undefined => {
    const s = rowRuns[r.key];
    return s === 'running' ? 'running' : s === 'failed' ? 'failed' : s === 'success' ? 'success' : undefined;
  };

  const sync = (k: string, v: string | null) => setQuery({ [k]: v || null });
  const pickView = (v: View) => {
    if (v === 'cards') sel.clear();
    setStored(v);
    remember('vigil.containers.view', v);
    setQuery({ view: v });
  };
  const clearFilters = () => setQuery({ q: null, state: null, server: null, owner: null });

  const { ask, Asking } = useAsk();
  const stop = async (r: Row) => {
    const ok = await ask({
      title: t('container.stopName', { name: r.name }),
      body: t('container.dockerStopsNameOnNameof', { name: r.name, nameOf: r.server_name || 'none' }),
      confirm: t('container.stop'),
      cancel: t('apppage.keepItRunning'),
      danger: true,
    });
    if (ok) void runExecution('StopContainer', { server: r.server_id, container: r.name }, r.name);
  };
  const on =
    (name: 'StartContainer' | 'RestartContainer' | 'StopContainer' | 'DestroyContainer') =>
    (r: Row): Execution => ({ name, params: { server: r.server_id, container: r.name } });
  const mayOperate = picked.length ? picked.every((r) => operates(byId.get(r.server_id))) : true;
  const bulk: BulkAction<Row>[] = mayOperate
    ? [
        { label: t('container.start'), icon: <PlayIcon aria-hidden="true" />, working: t('work.starting'), exec: on('StartContainer') },
        {
          label: t('container.restart'),
          icon: <RefreshIcon aria-hidden="true" />,
          working: t('work.restarting'),
          exec: on('RestartContainer'),
        },
        { label: t('container.stop'), icon: <StopIcon aria-hidden="true" />, working: t('work.stopping'), exec: on('StopContainer') },
        {
          label: t('container.remove'),
          icon: <TrashIcon aria-hidden="true" />,
          working: t('work.removing'),
          destructive: true,
          ask: (n, as) => t('container.bulkRemove', { n, as }),
          exec: on('DestroyContainer'),
        },
      ]
    : [];

  /** a row's More: start or restart, stop (asks first), then its logs, a shell and what Docker says */
  const menuOf = (r: Row): MenuItem[] => {
    const host = byId.get(r.server_id);
    const running = r.state === 'running';
    const base = { server: r.server_id, container: r.name };
    return [
      ...(operates(host)
        ? running
          ? [
              { label: t('container.restart'), icon: RefreshIcon, onSelect: () => void runExecution('RestartContainer', base, r.name) },
              { label: t('container.stop2'), icon: StopIcon, onSelect: () => void stop(r) },
            ]
          : [{ label: t('container.start'), icon: PlayIcon, onSelect: () => void runExecution('StartContainer', base, r.name) }]
        : []),
      { label: '', separator: true },
      { label: t('container.logs'), icon: LogsIcon, onSelect: () => go(`${containerHref(r.server_id, r.name)}?tab=logs`) },
      ...(running && host?.can_terminal
        ? [{ label: t('container.shell'), icon: TerminalIcon, onSelect: () => go(execHref({ server: r.server_id }, r.name)) }]
        : []),
      { label: t('container.inspect'), icon: BracesIcon, onSelect: () => go(`${containerHref(r.server_id, r.name)}?tab=inspect`) },
    ];
  };

  const columns = useMemo<DataTableColumn<Row>[]>(
    () => [
      {
        id: 'name',
        header: t('container.container'),
        accessorFn: (r) => r.name,
        enableHiding: false,
        cell: ({ row }) => <NameCell r={row.original} />,
      },
      {
        id: 'state',
        header: t('container.state'),
        accessorFn: (r) => containerState(r),
        // a phone's card: the state goes under the name, which takes the row
        meta: { hideBelow: 520 },
        cell: ({ row }) => <StateCell r={row.original} />,
      },
      ...(place && multi
        ? [
            {
              id: 'server',
              header: t('container.server'),
              accessorFn: (r: Row) => r.server_name,
              meta: { hideBelow: 1000 },
              cell: ({ row }: { row: { original: Row } }) => <span className="truncate">{row.original.server_name}</span>,
            } as DataTableColumn<Row>,
          ]
        : []),
      {
        id: 'owner',
        header: t('container.owner'),
        // what Vigil owns first, then compose projects, then the loose ones
        accessorFn: (r) => `${r.owner ? 0 : r.project ? 1 : 2}:${(r.owner?.name ?? r.project ?? '').toLowerCase()}:${r.name}`,
        meta: { hideBelow: 680 },
        cell: ({ row }) => <OwnerCell r={row.original} />,
      },
      {
        id: 'ports',
        header: t('container.ports'),
        enableSorting: false,
        meta: { hideBelow: 960 },
        cell: portsCell,
      },
      {
        id: 'cpu',
        header: 'CPU',
        accessorFn: (r) => r.cpu ?? -1,
        meta: { align: 'right', hideBelow: 800 },
        cell: ({ row }) => <Meter value={row.original.cpu} text={row.original.cpu === undefined ? undefined : pct(row.original.cpu, 1)} />,
      },
      {
        id: 'mem',
        header: t('container.memory'),
        accessorFn: (r) => r.mem_mb ?? -1,
        meta: { align: 'right', hideBelow: 880 },
        cell: ({ row }) => (
          <Meter
            value={row.original.mem_perc}
            text={row.original.mem_mb === undefined ? undefined : bytes(row.original.mem_mb * 1048576)}
          />
        ),
      },
      {
        id: 'uptime',
        header: t('container.upFor'),
        enableSorting: false,
        meta: { hideBelow: 1080 },
        cell: ({ row }) => <UptimeCell r={row.original} />,
      },
      {
        id: 'more',
        header: '',
        enableSorting: false,
        enableHiding: false,
        meta: { align: 'right', label: '' },
        cell: actionsCell,
      },
    ],
    [place, multi, locale()],
  );

  /** a row opens its page from anywhere on it but its box, its links and its buttons */
  const openRow = (e: React.MouseEvent) => {
    const el = e.target as HTMLElement;
    if (e.button !== 0 || el.closest('a, button, input, label, [role="checkbox"], [role="menuitem"], [data-slot="checkbox"]')) return;
    const tr = el.closest<HTMLElement>('tr[data-row-id]');
    if (!tr || window.getSelection()?.toString()) return;
    const r = filtered.find((x) => x.key === tr.dataset.rowId);
    if (!r) return;
    const href = containerHref(r.server_id, r.name);
    if (e.metaKey || e.ctrlKey) return void window.open(href, '_blank', 'noopener');
    go(href, { from: tr });
  };

  // New container: on a connected server this person may manage
  const writable = servers.filter((s) => s.state === 'Ok' && (!server || s.id === server) && s.permission_level === 'Manage');
  const [making, setMaking] = useState<{ id: string; name: string } | null>(null);
  const newButton = writable.length ? (
    writable.length === 1 ? (
      <Button variant={place ? 'default' : 'outline'} size="sm" onClick={() => setMaking({ id: writable[0]!.id, name: writable[0]!.name })}>
        <PlusIcon aria-hidden="true" />
        {t('container.newContainer')}
      </Button>
    ) : (
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant={place ? 'default' : 'outline'} size="sm" />}>
          <PlusIcon aria-hidden="true" />
          {t('container.newContainer')}
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-56">
          <DropdownMenuLabel>{t('container.onWhichServer')}</DropdownMenuLabel>
          {writable.map((s) => (
            <DropdownMenuItem key={s.id} onClick={() => setMaking({ id: s.id, name: s.name })}>
              <ServerIcon aria-hidden="true" />
              {s.name}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    )
  ) : null;

  const counted = !!list.value && !list.fault && !!coverage.count && !coverage.failed;
  const bar = (
    <div className="flex flex-wrap items-center gap-2" data-filter-bar="">
      <SearchInput
        size="sm"
        shortcut={null}
        className="w-full max-w-80"
        aria-label={place ? t('container.searchContainersImagesAndOwners') : t('server.findAContainer')}
        placeholder={place ? t('container.searchContainersImagesAndOwners') : t('server.findAContainer')}
        value={search}
        onValueChange={(v) => sync('q', v)}
      />
      {needle && counted ? (
        <span className="text-ui text-muted-foreground tabular-nums" role="status">
          {t('count.container', { n: filtered.length })}
        </span>
      ) : null}
      {/* the states, each on or off on its own (none on: every one); All turns them all off */}
      <div role="group" aria-label={t('server.whichContainers')} className="flex flex-wrap items-center gap-1">
        {(
          [
            [null, t('parts.allStates'), counts.all],
            ['running', t('container.running'), counts.running],
            ['stopped', t('server.notRunning'), counts.stopped],
            ...(counts.unhealthy || states.includes('unhealthy') ? [['unhealthy', t('container.unhealthy'), counts.unhealthy]] : []),
          ] as [StateKey | null, string, number][]
        ).map(([k, label, n]) => (
          <Toggle
            key={k ?? 'all'}
            variant="outline"
            size="sm"
            data-key={k ?? 'all'}
            pressed={k ? states.includes(k) : !states.length}
            onPressedChange={(on) => sync('state', k ? (on ? [...states, k] : states.filter((x) => x !== k)).join(',') : null)}
          >
            {label}
            {counted ? (
              <AnimatedNumber
                value={n}
                locales={locale()}
                className={k === 'unhealthy' && n ? 'text-warning-text' : 'text-muted-foreground'}
              />
            ) : null}
          </Toggle>
        ))}
      </div>
      {place && (multi || serverFilter) ? (
        <PillSelect
          label={t('container.server')}
          value={serverFilter || ANY}
          options={[{ value: ANY, label: t('container.everyServer') }, ...servers.map((s) => ({ value: s.id, label: s.name }))]}
          onChange={(v) => sync('server', v === ANY ? null : v)}
        />
      ) : null}
      {owners.length || owner ? (
        <PillSelect
          label={t('container.owner')}
          value={owner || ANY}
          options={[
            { value: ANY, label: t('container.anyOwner') },
            { value: 'none', label: t('container.notManaged2') },
            ...owners.map(([value, label]) => ({ value, label })),
          ]}
          onChange={(v) => sync('owner', v === ANY ? null : v)}
        />
      ) : null}
      <span className="ms-auto flex items-center gap-2">
        {!place ? newButton : null}
        <ToggleGroup
          aria-label={t('container.arrangement')}
          value={[view]}
          onValueChange={(v) => v.length && pickView(v[v.length - 1] as View)}
          size="sm"
        >
          <ToggleGroupItem value="table" aria-label={t('container.table')} title={t('container.table')}>
            <ListIcon aria-hidden="true" />
          </ToggleGroupItem>
          <ToggleGroupItem value="cards" aria-label={t('container.cards')} title={t('container.cards')}>
            <GridIcon aria-hidden="true" />
          </ToggleGroupItem>
        </ToggleGroup>
      </span>
    </div>
  );

  const empty =
    counted && !rows.length && !coverage.missing.length && !serverFilter ? (
      place ? (
        <Empty
          scene="containers"
          title={t('container.noContainers')}
          line={t('container.containersYourAppsAndDeployments')}
          action={newButton}
        />
      ) : (
        <Empty
          scene="containers"
          title={t('container.noContainers')}
          line={t('server.nothingRunsOnNameYet', { name: serverName(server!) })}
          action={newButton}
        />
      )
    ) : null;

  const body = (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-5">
      <FaultNotice of={list} />
      <ServerCoverage coverage={coverage} />
      {empty ?? (
        <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3" data-view={view} data-page-part="1">
          {bar}
          {list.fault ? null : !list.value ? (
            <p role="status" className="px-1 py-6 text-ui text-muted-foreground">
              {t('container.readingTheContainers')}
            </p>
          ) : !filtered.length &&
            (!coverage.count || coverage.failed || (!rows.length && coverage.missing.length)) ? null : !filtered.length ? (
            <p
              className="flex flex-wrap items-center justify-center gap-2 rounded-xl border border-border bg-card px-4 py-10 text-center text-ui text-muted-foreground"
              data-nothing=""
            >
              {place ? t('container.nothingMatches') : t('server.noContainerMatches', { q: search || 'none' })}
              {filtering ? (
                <Button variant="link" size="sm" onClick={clearFilters}>
                  {t('parts.showEveryOneAgain')}
                </Button>
              ) : null}
            </p>
          ) : view === 'table' ? (
            <div onClick={openRow} className="[&_tbody_tr[data-row-id]]:cursor-pointer">
              <cells.Provider value={{ servers: byId, menuOf }}>
                <ScrollCue>
                  <DataTable<Row>
                    caption={place ? t('container.containers') : t('server.containersOfName', { name: serverName(server!) })}
                    columns={columns}
                    data={filtered}
                    getRowId={(r) => r.key}
                    getRowLabel={(r) => r.name}
                    selectable
                    rowSelection={sel.rowSelection}
                    onRowSelectionChange={sel.onRowSelectionChange}
                    sorting={sorting}
                    onSortingChange={setSorting}
                    rowStatus={rowStatus}
                    pageSize={50}
                    search={false}
                    columnsMenu={false}
                    noun={[kindWord('Container'), kindWords('Container')]}
                    foot={
                      <BulkBar
                        sel={sel}
                        items={picked}
                        idOf={(r) => r.key}
                        nameOf={(r) => (multi ? t('container.nameOnServerName', { name: r.name, server_name: r.server_name }) : r.name)}
                        actions={bulk}
                        noun={[kindWord('Container'), kindWords('Container')]}
                        rest={t('count.container', { n: filtered.length })}
                        onRow={(id, s) =>
                          setRowRuns((was) => {
                            const next = { ...was };
                            if (s) next[id] = s;
                            else delete next[id];
                            return next;
                          })
                        }
                      />
                    }
                  />
                </ScrollCue>
              </cells.Provider>
            </div>
          ) : (
            <Cards rows={filtered} />
          )}
        </div>
      )}
      {place && rows.length ? <Busiest rows={filtered} /> : null}
      {making ? <NewContainer open={!!making} onClose={() => setMaking(null)} server={making} /> : null}
      <Asking />
    </div>
  );

  if (!place) return body;
  return (
    <>
      <ListHeader
        title={t('container.containers')}
        description={list.loading && !list.value ? t('container.readingTheContainers') : coverage.summary}
        actions={newButton}
      />
      <div className="px-5 pt-5">{body}</div>
    </>
  );
}

/** the select's value for "any" (a select's value is never empty) */
const ANY = '*';

function PillSelect({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (v: string) => void;
}) {
  return (
    <Select<string> items={options} value={value} onValueChange={(v) => v !== null && onChange(v)}>
      <SelectTrigger size="sm" aria-label={label} className="w-auto min-w-32">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((o) => (
          <SelectItem key={o.value} value={o.value}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function StateCell({ r, className }: { r: Row; className?: string }) {
  const { status } = useContainerTime(r);
  return (
    <span className={className} title={status}>
      <StateMark state={containerState(r)} />
    </span>
  );
}

function UptimeCell({ r }: { r: Row }) {
  const { status, span } = useContainerTime(r);
  return (
    <span className="text-muted-foreground tabular-nums" title={status}>
      {span ?? '—'}
    </span>
  );
}

/** a row's name: the container's tile, its name as the link to its page, its image under it; the row is the morph */
function NameCell({ r }: { r: Row }) {
  const key = containerKey(r.server_id, r.name);
  const href = containerHref(r.server_id, r.name);
  return (
    <span
      ref={(el) => {
        el?.closest('tr')?.setAttribute('data-morph-key', key);
      }}
      className="flex min-w-0 items-center gap-3 py-0.5"
    >
      <span className="grid size-8 shrink-0 place-items-center rounded-md border border-border bg-muted text-muted-foreground">
        <ContainerIcon aria-hidden="true" className="size-4" />
      </span>
      <span className="grid min-w-0">
        <A
          href={href}
          className="truncate font-medium text-foreground outline-none hover:underline focus-visible:focus-ring"
          onClick={(e) => {
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
            e.preventDefault();
            go(href, { from: e.currentTarget.closest('tr') });
          }}
        >
          {r.name}
        </A>
        <span className="truncate font-mono text-meta text-muted-foreground max-[560px]:hidden" title={r.image}>
          {String(r.image).split('@')[0]}
        </span>
        <StateCell r={r} className="min-[561px]:hidden" />
      </span>
    </span>
  );
}

function OwnerCell({ r }: { r: Row }): ReactNode {
  if (!r.owner)
    return (
      <span className="text-muted-foreground">
        {r.project ? t('container.projectCompose', { project: r.project }) : t('container.notManaged')}
      </span>
    );
  const I = ownerIcon(r.owner.type);
  return (
    <A
      href={hrefOf(r.owner.type, r.owner.id)}
      data-morph-key={r.owner.id}
      title={`${kindName(r.owner.type)} ${r.owner.name}`}
      className="inline-flex max-w-44 min-w-0 items-center gap-1.5 text-foreground hover:text-mark"
    >
      <I aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
      <span className="truncate">{r.owner.name}</span>
    </A>
  );
}

/** the published ports, the first three as links to the server's address, then how many more */
function PortsCell({ r, host }: { r: Row; host?: string }) {
  const ports = (r.ports ?? []).filter(
    (x, i, a) => x.public_port && a.findIndex((y) => y.public_port === x.public_port && y.type === x.type) === i,
  );
  if (!ports.length) return <span className="text-muted-foreground">—</span>;
  const at = host || location.hostname;
  return (
    <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-0.5 tabular-nums">
      {ports.slice(0, 3).map((x) => (
        <a
          key={`${x.public_port}/${x.type}`}
          href={`http://${at}:${x.public_port}`}
          target="_blank"
          rel="noreferrer"
          className="inline-flex min-h-6 items-center font-mono text-meta text-foreground hover:text-mark"
          title={t('server.hostPortPublicPortTo', { public_port: x.public_port, private_port: x.private_port, type: x.type })}
        >
          {x.public_port}→{x.private_port}
          {x.type === 'tcp' ? '' : `/${x.type}`}
        </a>
      ))}
      {ports.length > 3 ? <span className="text-meta text-muted-foreground">+{ports.length - 3}</span> : null}
    </span>
  );
}

/** under the pointer: Start or Restart, a shell; then the row's More */
function RowActs({ r, server, menu }: { r: Row; server?: ListItem; menu: MenuItem[] }) {
  const running = r.state === 'running';
  const base = { server: r.server_id, container: r.name };
  const shell = running && server?.can_terminal;
  const reveal = 'opacity-0 [tr:hover_&]:opacity-100 [tr:focus-within_&]:opacity-100 [@media(hover:none)]:opacity-100';
  return (
    <span className="inline-flex items-center justify-end gap-0.5">
      {operates(server) ? (
        <Button
          variant="ghost"
          size="icon-sm"
          className={reveal}
          aria-label={running ? t('server.restartName', { name: r.name }) : t('server.startName', { name: r.name })}
          title={running ? t('server.restartName', { name: r.name }) : t('server.startName', { name: r.name })}
          onClick={() => void runExecution(running ? 'RestartContainer' : 'StartContainer', base, r.name)}
        >
          {running ? <RefreshIcon aria-hidden="true" /> : <PlayIcon aria-hidden="true" />}
        </Button>
      ) : null}
      {shell ? (
        <A
          href={execHref({ server: r.server_id }, r.name)}
          aria-label={t('server.aShellInName', { name: r.name })}
          title={t('server.aShellInName', { name: r.name })}
          className={cn('inline-grid size-8 place-items-center rounded-md text-foreground hover:bg-accent', reveal)}
        >
          <TerminalIcon aria-hidden="true" className="size-4" />
        </A>
      ) : null}
      <MoreButton items={menu} label={t('container.moreForName', { name: r.name })} />
    </span>
  );
}

/** the cards: each container's tile, name, image and state, its load as two meters, where it runs and who owns it */
function Cards({ rows }: { rows: Row[] }) {
  return (
    <div className="grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(18rem,1fr))]" data-cards="">
      {rows.map((r) => {
        const I = r.owner ? ownerIcon(r.owner.type) : null;
        const ports = publishedPorts(r.ports);
        return (
          <Card
            key={r.key}
            interactive
            data-morph-key={containerKey(r.server_id, r.name)}
            className="min-w-0 gap-3 p-4"
            render={<A href={containerHref(r.server_id, r.name)} />}
          >
            <div className="flex min-w-0 items-center gap-3">
              <span className="grid size-9 shrink-0 place-items-center rounded-md border border-border bg-muted text-muted-foreground">
                <ContainerIcon aria-hidden="true" className="size-4" />
              </span>
              <span className="grid min-w-0 flex-1">
                <span className="truncate text-title font-medium text-foreground">{r.name}</span>
                <span className="truncate font-mono text-meta text-muted-foreground">{String(r.image).split('@')[0]}</span>
              </span>
              <StateMark state={containerState(r)} />
            </div>
            <div className="grid grid-cols-2 gap-3 text-ui">
              <span className="grid gap-0.5">
                <span className="text-meta text-muted-foreground">CPU</span>
                {r.cpu === undefined ? <span className="text-muted-foreground">—</span> : <Meter value={r.cpu} text={pct(r.cpu, 1)} />}
              </span>
              <span className="grid gap-0.5">
                <span className="text-meta text-muted-foreground">{t('container.memory')}</span>
                {r.mem_mb === undefined ? (
                  <span className="text-muted-foreground">—</span>
                ) : (
                  <Meter value={r.mem_perc} text={bytes(r.mem_mb * 1048576)} />
                )}
              </span>
            </div>
            <div className="mt-auto flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 border-t border-border pt-3 text-meta text-muted-foreground">
              <span className="inline-flex items-center gap-1">
                <ServerIcon aria-hidden="true" className="size-3.5" />
                {r.server_name}
              </span>
              {r.owner && I ? (
                <span className="inline-flex min-w-0 items-center gap-1">
                  <I aria-hidden="true" className="size-3.5" />
                  <span className="truncate">{r.owner.name}</span>
                </span>
              ) : null}
              {ports.length ? <span className="font-mono">{ports.slice(0, 3).join(' ')}</span> : null}
            </div>
          </Card>
        );
      })}
    </div>
  );
}

/** After the place's list: the busiest now (while something uses more than a breath of CPU), by CPU, of those shown. */
function Busiest({ rows }: { rows: Row[] }) {
  const busiest = rows
    .filter((r) => r.state === 'running' && (r.cpu ?? 0) >= IDLE_CPU)
    .sort((a, b) => (b.cpu ?? 0) - (a.cpu ?? 0))
    .slice(0, 5);
  if (!busiest.length) return null;
  return (
    <Section title={t('container.busiestNow')} description={t('container.byCpuOfWhatIs')} flush>
      <div className="grid divide-y divide-border" data-page-part="2">
        {busiest.map((r) => (
          <A
            key={r.key}
            href={containerHref(r.server_id, r.name)}
            data-morph-key={containerKey(r.server_id, r.name)}
            className="flex min-w-0 items-center gap-3 px-5 py-2.5 hover:bg-accent focus-visible:focus-ring"
          >
            <StateMark state={containerState(r)} bare />
            <span className="grid min-w-0 flex-1 gap-0.5">
              <span className="truncate text-ui font-medium text-foreground">{r.name}</span>
              <span className="truncate text-meta text-muted-foreground">
                {r.owner ? `${r.server_name} · ${r.owner.name}` : r.server_name}
              </span>
            </span>
            <Meter value={r.cpu} text={pct(r.cpu ?? 0, 1)} />
          </A>
        ))}
      </div>
    </Section>
  );
}
