/**
 * Every terminal session across the fleet: "Terminals" with its numbers, Close all and New
 * terminal in its header; then the sessions as a table in a card (each its name and command, its state, what it is
 * attached to, when it was opened, what it keeps; Close under the pointer, asking first) with a search when there are
 * several, and a shell in each running container, beside the ways to start one (a shell on each connected server, one
 * in a container). A row opens the session (it grows into the terminal page's line). New terminal is a small dialog: a server shell, a shell in a container, or attached to a
 * container's main process (for those with Attach on the server), kept until you close it.
 *
 * Live: read again every 8 s, and when a terminal run ends.
 */
import { useEffect, useMemo, useState, type MouseEvent } from 'react';
import { Button } from '@/etro/ui/button';
import { DataTable, type DataTableColumn } from '@/etro/ui/data-table';
import { ScrollCue } from '@/components/Table';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/etro/ui/dialog';
import { Label } from '@/etro/ui/label';
import { SearchInput } from '@/etro/ui/search-input';
import { SegmentedControl, SegmentedControlItem } from '@/etro/ui/segmented-control';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/etro/ui/select';
import { toast } from '@/etro/ui/toast';
import { ChevronRightIcon, CloseIcon, ContainerIcon, PlusIcon, ServerIcon, TerminalIcon } from '@/etro/ui/icons';
import { type ReadResult, read, write, ApiError } from '../lib/api';
import { rowsById } from '../lib/list-index';
import { useList, type ListItem } from '../lib/store';
import { useRead } from '../lib/reads';
import { onLiveRefresh } from '../lib/live';
import { A, go } from '../lib/router';
import { ago, bytes, dateTime } from '../lib/format';
import { kindWord, kindWords } from '../lib/kinds';
import { Columns, ListHeader, Page, Section } from '../components/page';
import { StateMark } from '../components/StateMark';
import { useAsk } from '../components/AskFirst';
import { FaultNotice } from '../components/FaultNotice';
import { TextField } from '../components/ConfigForm';
import { execHref, sessionHref, shellOptions, targetIcon, targetWord, termKey } from './fleet-shared';
import { t, locale } from '../i18n';
import { Scene } from '../components/Scene';

type Session = ReadResult<'ListTerminals'>[number];

export function TerminalsPage() {
  const list = useRead(() => read('ListTerminals', { sort_by: 'Created', sort_desc: true }), [], { pollMs: 8000 });
  useEffect(() => {
    return onLiveRefresh((e) => e.type === 'run' && /Terminal/.test(e.run.operation), list.refetch, 0);
  }, [list.refetch]);
  const all = list.value ?? [];
  const [search, setSearch] = useState('');
  const needle = search.trim().toLowerCase();
  const rows = all.filter(
    (x) => !needle || `${x.name} ${x.target_name} ${x.container ?? ''} ${x.command} ${x.server_name ?? ''}`.toLowerCase().includes(needle),
  );
  const servers = new Set(all.map((x) => x.server_id)).size;
  const alive = all.filter((x) => x.alive).length;
  const kept = all.reduce((n, x) => n + (x.stored_size_kb ?? 0), 0);
  const has = all.length > 0;
  const [making, setMaking] = useState(false);
  // where the person may open a shell (Terminal) or attach (Attach): what this page offers follows it
  const hosts = useList('Server');
  const byId = rowsById(hosts);
  const ok = hosts.filter((s) => s.state === 'Ok');
  const shellOn = (id: string) => byId.get(id)?.can_terminal === true;
  const reach = ok.filter((s) => s.can_terminal || s.can_attach);
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());

  // closing one session ends its shell and its history, as Close all does for every one: it asks first
  const { ask, Asking } = useAsk();
  const close = async (it: Session) => {
    const ok = await ask({
      title: t('terminal.closeName', { name: it.name }),
      body: t('terminal.itsShellEndsAndIts'),
      confirm: t('terminal.closeSession'),
      danger: true,
    });
    if (!ok) return;
    setGone((s) => new Set([...s, termKey(it)]));
    try {
      await write('DeleteTerminal', { target: it.target, terminal: it.name });
    } catch (e) {
      toast.error(t('terminal.nameDidnTClose', { name: it.name }), { description: e instanceof ApiError ? e.message : String(e) });
    }
    list.refetch();
  };
  const closeAll = async () => {
    const ok = await ask({
      title: t('terminal.closeListcountOtherSessions', { listCount: all.length }),
      body: t('terminal.everyShellYouMayReach'),
      confirm: t('terminal.closeAll'),
      danger: true,
    });
    if (!ok) return;
    try {
      const r = await write('DeleteAllTerminals', {});
      toast.success(t('terminal.closedDeletedOtherSessions', { deleted: r.deleted }));
    } catch (e) {
      toast.error(t('terminal.sessionsDidnTClose'), { description: e instanceof ApiError ? e.message : String(e) });
    }
    list.refetch();
  };
  const shown = rows.filter((x) => !gone.has(termKey(x)));

  const columns = useMemo<DataTableColumn<Session>[]>(
    () => [
      {
        id: 'name',
        header: t('terminal.session'),
        accessorFn: (r) => r.name,
        enableHiding: false,
        cell: ({ row }) => <SessionName it={row.original} />,
      },
      {
        id: 'state',
        header: t('fleet.state'),
        accessorFn: (r) => (r.alive ? 0 : 1),
        cell: ({ row }) => <StateMark state={row.original.alive ? 'Running' : 'Exited'} />,
      },
      {
        id: 'target',
        header: t('terminal.attachedTo'),
        accessorFn: (r) => r.target_name,
        meta: { hideBelow: 480 },
        cell: ({ row }) => {
          const it = row.original;
          const I = targetIcon(it.target.type);
          return (
            <span className="flex min-w-0 items-center gap-1.5" title={`${targetWord(it.target.type)} · ${it.target_name}`}>
              <I aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
              <span className="truncate">
                {it.target_name}
                {it.container ? ` · ${it.container}` : ''}
              </span>
            </span>
          );
        },
      },
      {
        id: 'opened',
        header: t('terminal.opened'),
        accessorFn: (r) => r.created_at,
        meta: { hideBelow: 560 },
        cell: ({ row }) => (
          <span className="text-muted-foreground tabular-nums" title={dateTime(row.original.created_at)}>
            {ago(row.original.created_at)}
          </span>
        ),
      },
      {
        id: 'kept',
        header: t('terminal.kept'),
        accessorFn: (r) => r.stored_size_kb ?? 0,
        meta: { align: 'right', hideBelow: 640 },
        cell: ({ row }) => <span className="text-muted-foreground tabular-nums">{bytes((row.original.stored_size_kb ?? 0) * 1024)}</span>,
      },
      {
        id: 'close',
        header: '',
        enableSorting: false,
        enableHiding: false,
        meta: { align: 'right', label: '' },
        cell: ({ row }) => (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t('terminal.closeName2', { name: row.original.name })}
            title={t('terminal.closeName2', { name: row.original.name })}
            className="opacity-0 [tr:hover_&]:opacity-100 [tr:focus-within_&]:opacity-100 [@media(hover:none)]:opacity-100"
            onClick={() => void close(row.original)}
          >
            <CloseIcon aria-hidden="true" />
          </Button>
        ),
      },
    ],
    // the cells' words follow the language
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [locale()],
  );
  const openRow = (e: MouseEvent) => {
    const el = e.target as HTMLElement;
    if (e.button !== 0 || el.closest('a, button, input, label')) return;
    const tr = el.closest<HTMLElement>('tr[data-row-id]');
    const it = tr && shown.find((x) => termKey(x) === tr.dataset.rowId);
    if (!it) return;
    if (e.metaKey || e.ctrlKey) return void window.open(sessionHref(it), '_blank', 'noopener');
    go(sessionHref(it), { from: tr });
  };

  return (
    <Page kind="list">
      <ListHeader
        title={t('terminal.terminals')}
        // no sessions: the note below says what one is, once
        description={
          has
            ? t('terminal.tOnT2AliveRunning', { n: all.length, m: servers, alive, bytes: bytes(kept * 1024) })
            : list.value
              ? undefined
              : t('terminal.readingTheSessions')
        }
        actions={
          has ? (
            <span className="flex items-center gap-2">
              <Button variant="ghost" onClick={() => void closeAll()}>
                <CloseIcon aria-hidden="true" />
                {t('terminal.closeAll')}
              </Button>
              {reach.length ? (
                <Button onClick={() => setMaking(true)}>
                  <PlusIcon aria-hidden="true" />
                  {t('terminal.newTerminal')}
                </Button>
              ) : null}
            </span>
          ) : undefined
        }
      />
      <div className="grid gap-5 px-5 pt-5" data-page-part="1">
        <FaultNotice of={list} />
        {list.value && !has ? (
          // no sessions: what one is, then the ways to start one
          <Columns
            main={
              <>
                <Section>
                  <div className="flex flex-wrap items-center gap-5">
                    <Scene name="terminals" className="w-32 sm:w-36" />
                    <div className="grid min-w-0 flex-1 basis-60 gap-1">
                      <h2 className="text-title text-foreground">{t('terminal.noSessionsOpen')}</h2>
                      <p className="text-ui text-pretty text-muted-foreground">{t('terminal.aTerminalYouOpenStays')}</p>
                    </div>
                  </div>
                </Section>
                <InContainers shellOn={shellOn} />
              </>
            }
            side={<StartOne servers={ok.filter((s) => s.can_terminal)} container={reach.length > 0} onContainer={() => setMaking(true)} />}
          />
        ) : has ? (
          <Columns
            main={
              <>
                <Section
                  title={t('terminal.sessions')}
                  description={t('terminal.aliveOfTRunning', { alive, t: t('count.session', { n: all.length }) })}
                  actions={
                    all.length > 1 ? (
                      <SearchInput
                        size="sm"
                        shortcut={null}
                        className="w-56"
                        aria-label={t('terminal.findASession')}
                        placeholder={t('terminal.findASession')}
                        value={search}
                        onValueChange={setSearch}
                      />
                    ) : undefined
                  }
                  flush
                >
                  {shown.length ? (
                    <div
                      onClick={openRow}
                      // fixed columns from 720 px, so the widths hold whatever the rows say: the name a third, the
                      // state 16 %, what it is attached to 17 %, the size 10 %, the close button 4rem, the opened time
                      // the rest; the first and last cells at the card's inset (px-5). The card of shells in
                      // containers below draws its columns on the same lines (InContainers)
                      className="[&_tbody_tr[data-row-id]]:cursor-pointer [&_[data-slot=table-container]]:rounded-none [&_[data-slot=table-container]]:border-0 [&_:is(th,td):first-child]:ps-5 [&_:is(th,td):last-child]:pe-5 min-[720px]:[&_table]:table-fixed min-[720px]:[&_th[data-col=name]]:w-[33%] min-[720px]:[&_th[data-col=state]]:w-[16%] min-[720px]:[&_th[data-col=target]]:w-[17%] min-[720px]:[&_th[data-col=kept]]:w-[10%] min-[720px]:[&_th[data-col=close]]:w-16"
                    >
                      {/* clipped to the card's bottom corners: the last row never paints over them */}
                      <ScrollCue className="overflow-hidden rounded-b-xl">
                        <DataTable<Session>
                          caption={t('terminal.sessions')}
                          columns={columns}
                          data={shown}
                          getRowId={(r) => termKey(r)}
                          getRowLabel={(r) => r.name}
                          search={false}
                          columnsMenu={false}
                          pageSize={50}
                          noun={[kindWord('Session'), kindWords('Session')]}
                          className="[&>[data-slot=data-table-footer]]:hidden"
                        />
                      </ScrollCue>
                    </div>
                  ) : (
                    <p className="px-5 py-8 text-center text-ui text-muted-foreground">{t('terminal.noSessionMatchesQ', { q: search })}</p>
                  )}
                </Section>
                <InContainers shellOn={shellOn} />
              </>
            }
            side={<StartOne servers={ok.filter((s) => s.can_terminal)} container={reach.length > 0} onContainer={() => setMaking(true)} />}
          />
        ) : null}
      </div>
      <NewTerminal open={making} onClose={() => setMaking(false)} servers={reach} />
      <Asking />
    </Page>
  );
}

/** a session's name as the link to its page, its command under it; the row is the morph */
function SessionName({ it }: { it: Session }) {
  const key = termKey(it);
  return (
    <span
      ref={(el) => {
        el?.closest('tr')?.setAttribute('data-morph-key', key);
      }}
      className="flex min-w-0 items-center gap-3 py-0.5"
    >
      <span className="grid size-8 shrink-0 place-items-center rounded-md border border-border bg-muted text-muted-foreground">
        <TerminalIcon aria-hidden="true" className="size-4" />
      </span>
      <span className="grid min-w-0">
        <A
          href={sessionHref(it)}
          className="truncate font-mono font-medium text-foreground outline-none hover:underline focus-visible:focus-ring"
          onClick={(e) => {
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
            e.preventDefault();
            go(sessionHref(it), { from: e.currentTarget.closest('tr') });
          }}
        >
          {it.name}
        </A>
        <span className="truncate font-mono text-meta text-muted-foreground">{it.command}</span>
      </span>
    </span>
  );
}

/** a shell in each of the running containers (the first eight, Vigil's first): a fresh one, gone when its page is left */
function InContainers({ shellOn }: { shellOn: (server: string) => boolean }) {
  const ctrs = useRead(() => read('ListAllContainers', {}).then((cs) => cs.filter((c) => c.state === 'running')), [], {
    fallback: [],
  });
  const servers = useList('Server');
  const shells = [...(ctrs.value ?? [])]
    .filter((c) => shellOn(c.server_id))
    .sort(
      (a, b) =>
        Number(!a.owner) - Number(!b.owner) || (a.owner?.name ?? a.project ?? a.name).localeCompare(b.owner?.name ?? b.project ?? b.name),
    )
    .slice(0, 8);
  if (!shells.length) return null;
  return (
    <Section title={t('terminal.aShellInAContainer')} description={t('count.runningContainer', { n: (ctrs.value ?? []).length })} flush>
      <div className="grid divide-y divide-border">
        {shells.map((c) => (
          <A
            key={`${c.server_id}:${c.name}`}
            href={execHref({ server: c.server_id }, c.name)}
            data-morph-key={`exec:${c.server_id}:${c.name}`}
            // its columns on the Sessions table's lines above, the same shares of the same width: the name a third
            // (under Session), the owner 16 % (under State), the image the rest (from Attached to on); each cell with
            // the table cell's inset, the first and last at the card's (px-5)
            className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center py-2.5 hover:bg-accent focus-visible:focus-ring min-[720px]:grid-cols-[33%_16%_minmax(0,1fr)]"
          >
            <span className="flex min-w-0 items-center gap-3 ps-5 pe-3">
              <ContainerIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
              <span className="grid min-w-0">
                <span className="truncate text-ui font-medium text-foreground">{c.service ?? c.name}</span>
                <span className="truncate text-meta text-muted-foreground">
                  {c.service ? `${c.name} · ` : ''}
                  {servers.find((s) => s.id === c.server_id)?.name ?? c.server_id}
                </span>
              </span>
            </span>
            <span className="hidden truncate px-3 text-ui text-muted-foreground min-[720px]:block">
              {c.owner?.name ?? (c.project ? t('terminal.projectName', { name: c.project }) : '—')}
            </span>
            <span className="flex min-w-0 items-center justify-end gap-3 ps-3 pe-5">
              <span className="hidden min-w-0 flex-1 truncate font-mono text-meta text-muted-foreground min-[720px]:block">{c.image}</span>
              <ChevronRightIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
            </span>
          </A>
        ))}
      </div>
    </Section>
  );
}

/** the ways to start one: a shell on each connected server, a shell in a container */
function StartOne({ servers: ok, container, onContainer }: { servers: ListItem[]; container: boolean; onContainer: () => void }) {
  if (!ok.length && !container) return null;
  return (
    <Section title={t('terminal.startOne')} description={t('terminal.keptUntilYouCloseIt')} flush>
      <div className="grid divide-y divide-border">
        {ok.map((s) => (
          <A
            key={s.id}
            href={`/terminals/server?server=${encodeURIComponent(s.id)}`}
            morph={false}
            className="flex min-w-0 items-center gap-3 px-5 py-3 hover:bg-accent focus-visible:focus-ring"
          >
            <span className="grid size-9 shrink-0 place-items-center rounded-md border border-border bg-muted text-muted-foreground">
              <ServerIcon aria-hidden="true" className="size-4" />
            </span>
            <span className="grid min-w-0 flex-1 gap-0.5">
              <span className="truncate text-ui font-medium text-foreground">{t('terminal.aShellOnName', { name: s.name })}</span>
              <span className="truncate text-meta text-muted-foreground">{t('terminal.itsDefaultShellKeptAs')}</span>
            </span>
            <ChevronRightIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
          </A>
        ))}
        {container ? (
          <button
            type="button"
            onClick={onContainer}
            className="flex min-w-0 items-center gap-3 px-5 py-3 text-start hover:bg-accent focus-visible:focus-ring"
          >
            <span className="grid size-9 shrink-0 place-items-center rounded-md border border-mark-edge bg-mark-wash text-mark">
              <ContainerIcon aria-hidden="true" className="size-4" />
            </span>
            <span className="grid min-w-0 flex-1 gap-0.5">
              <span className="truncate text-ui font-medium text-foreground">{t('terminal.aShellInAContainer2')}</span>
              <span className="truncate text-meta text-muted-foreground">{t('terminal.orAttachedToItsMain')}</span>
            </span>
            <ChevronRightIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
          </button>
        ) : null}
      </div>
    </Section>
  );
}

/** A small form: a server shell or a shell in a container (or attached to its main process). */
function NewTerminal(p: { open: boolean; onClose: () => void; servers: ListItem[] }) {
  const [kind, setKind] = useState<'server' | 'container'>('server');
  const ok = p.servers;
  const [server, setServer] = useState('');
  const sid = server || ok[0]?.id || '';
  const [container, setContainer] = useState('');
  const [shell, setShell] = useState('');
  const [mode, setMode] = useState<'exec' | 'attach'>('exec');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  // attaching needs Attach on the server: offered only to those who have it
  const perm = useRead(
    () =>
      read('GetServer', { server: sid }).then(
        (x) => x.permission?.specific ?? [],
        () => [] as string[],
      ),
    p.open && kind === 'container' && sid ? [sid] : null,
  );
  const canAttach = (perm.value ?? []).includes('Attach');
  const attach = kind === 'container' && mode === 'attach' && canAttach;
  const containers = useRead(
    () => read('ListAllContainers', { servers: [sid] }).then((cs) => cs.filter((c) => c.state === 'running')),
    p.open && kind === 'container' && sid ? [sid] : null,
  );
  // each opening starts clean
  useEffect(() => {
    if (!p.open) return;
    setErr('');
    setBusy(false);
  }, [p.open]);
  const pickKind = (k: 'server' | 'container') => {
    setKind(k);
    // a container's best-available shell, a server's own default: each list's first
    setShell(shellOptions(k === 'container')[0]!.value);
    setErr('');
  };
  const open = async () => {
    setErr('');
    if (kind === 'container' && !container) return setErr(t('terminal.pickAContainer'));
    setBusy(true);
    try {
      const target =
        kind === 'server'
          ? { type: 'Server' as const, params: { server: sid } }
          : { type: 'Container' as const, params: { server: sid, container } };
      const it = attach
        ? await write('CreateTerminal', { name: name.trim() || `${container}-attach`, target, mode: 'attach', recreate: 'Never' })
        : await write('CreateTerminal', {
            name: name.trim() || (kind === 'container' ? container : shell || 'term'),
            target,
            command: shell || undefined,
            recreate: 'Never',
          });
      p.onClose();
      go(sessionHref(it));
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const running = containers.value ?? [];
  return (
    <Dialog open={p.open} onOpenChange={(o) => !o && p.onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('terminal.newTerminal')}</DialogTitle>
          <DialogDescription>{t('terminal.itKeepsRunningWhenYou')}</DialogDescription>
        </DialogHeader>
        <div className="grid min-w-0 gap-4">
          <SegmentedControl
            value={kind}
            onValueChange={(v) => pickKind(v as 'server' | 'container')}
            aria-label={t('terminal.where')}
            className="w-full"
          >
            <SegmentedControlItem value="server">{t('terminal.serverShell')}</SegmentedControlItem>
            <SegmentedControlItem value="container">{t('terminal.inAContainer')}</SegmentedControlItem>
          </SegmentedControl>
          <div className="grid gap-1.5">
            <Label htmlFor="nt-server">{t('terminal.server')}</Label>
            <Select<string>
              items={ok.map((s) => ({ value: s.id, label: s.name }))}
              value={sid || null}
              onValueChange={(v) => {
                if (v === null) return;
                setServer(v);
                setContainer('');
              }}
            >
              <SelectTrigger id="nt-server" className="w-full">
                <SelectValue placeholder={t('terminal.noServerIsConnected')} />
              </SelectTrigger>
              <SelectContent>
                {ok.map((s) => (
                  <SelectItem key={s.id} value={s.id}>
                    {s.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {kind === 'container' ? (
            <div className="grid gap-1.5">
              <Label htmlFor="nt-container">{t('terminal.container')}</Label>
              <Select<string>
                items={running.map((c) => ({ value: c.name, label: c.name }))}
                value={container || null}
                onValueChange={(v) => v !== null && setContainer(v)}
              >
                <SelectTrigger id="nt-container" className="w-full" disabled={!running.length}>
                  <SelectValue
                    placeholder={
                      containers.loading
                        ? t('terminal.readingContainers')
                        : running.length
                          ? t('terminal.pickARunningContainer')
                          : t('terminal.noRunningContainers')
                    }
                  />
                </SelectTrigger>
                <SelectContent>
                  {running.map((c) => (
                    <SelectItem key={c.name} value={c.name}>
                      {c.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : null}
          {kind === 'container' && canAttach ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span id="nt-mode" className="text-ui font-medium">
                {t('terminal.mode')}
              </span>
              <SegmentedControl size="sm" value={mode} onValueChange={(v) => setMode(v as 'exec' | 'attach')} aria-labelledby="nt-mode">
                <SegmentedControlItem value="exec">{t('terminal.runAShell')}</SegmentedControlItem>
                <SegmentedControlItem value="attach">{t('terminal.attach')}</SegmentedControlItem>
              </SegmentedControl>
            </div>
          ) : null}
          {attach ? (
            <p className="text-meta text-muted-foreground">{t('terminal.itsMainProcessSOwn')}</p>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span id="nt-shell" className="text-ui font-medium">
                {t('terminal.shell')}
              </span>
              <SegmentedControl size="sm" value={shell} onValueChange={(v) => setShell(String(v))} aria-labelledby="nt-shell">
                {shellOptions(kind === 'container').map((o) => (
                  <SegmentedControlItem key={o.value || 'default'} value={o.value}>
                    {o.label}
                  </SegmentedControlItem>
                ))}
              </SegmentedControl>
            </div>
          )}
          <div className="grid gap-1.5">
            <Label htmlFor="nt-name">{t('terminal.name')}</Label>
            <TextField
              id="nt-name"
              value={name}
              onInput={setName}
              onEnter={() => void open()}
              placeholder={
                attach
                  ? t('terminal.containerAttach', { container: container || t('terminal.container2') })
                  : kind === 'server'
                    ? shell || t('terminal.term')
                    : shell === 'auto'
                      ? container || t('terminal.exec')
                      : shell
              }
            />
            <p className="text-meta text-muted-foreground">{t('terminal.optionalANameAlreadyOpen')}</p>
          </div>
          {err ? (
            <p role="alert" className="text-meta text-destructive-text">
              {err}
            </p>
          ) : null}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={p.onClose}>
            {t('terminal.cancel')}
          </Button>
          <Button disabled={!sid} working={busy} onClick={() => void open()}>
            {busy ? t('terminal.opening') : t('terminal.open')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
