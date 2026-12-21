/**
 * Activity › Docker events: Docker's events as they happen on every server, the last quarter
 * hour first, then each connected server's stream live, as a dense table in a card (the time, the kind's mark and what
 * it touched, what happened in its tone, the server, Docker's detail). Rows never animate. An event has no page: a
 * press opens its whole record under its row (what Docker said, what it touched, its other events; Open the container
 * and Only this name at its end); a container's name opens it.
 *
 * The bar filters by kind (chips with counts) and server, or finds by name. Vigil's own events (the execs of its
 * terminals and health checks, its helper containers such as a volume backup's `vigil-vol-…`) are left out unless
 * Vigil's own is on. Pause holds new events back and counts them; while you read away from the top, new ones wait
 * behind "N new" too. Beside the table: events a minute over the last fifteen, and the
 * names with the most.
 *
 * The table fits its card at every width: its columns have their widths (`table-fixed`: the time, what happened and
 * the server are as wide as their words; the name and Docker's detail share the rest), so it never scrolls sideways,
 * and what does not fit its cell ends in an ellipsis with the whole text in its title. The row's record, a press away,
 * says all of it in full (Docker's attributes, the name on "Only …"), for a touch screen.
 */
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Button } from '@/etro/ui/button';
import { SearchInput } from '@/etro/ui/search-input';
import { Switch } from '@/etro/ui/switch';
import { CopyButton } from '@/etro/ui/copy-button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/etro/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/Table';
import {
  ActivityIcon,
  ContainerIcon,
  DatabaseIcon,
  EraserIcon,
  ExternalIcon,
  FilterIcon,
  LayersIcon,
  RouteIcon,
  PauseIcon,
  PlayIcon,
} from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import { read } from '../../lib/api';
import { connected, onReconnect, openStream, type StreamHandle } from '../../lib/live';
import { signal, useValue } from '../../lib/signal';
import { store, useList } from '../../lib/store';
import { A } from '../../lib/router';
import { clock } from '../../lib/format';
import { useHeldNew } from '../../lib/held-new';
import type { Icon } from '../../lib/icons';
import { reportsDocker, ServerCoverage, useServerCoverage } from '../../components/ServerCoverage';
import { Notice } from '../../components/Notice';
import { Columns, Facts, Section } from '../../components/page';
import { RowTile, SideRow } from '../../components/SidePanels';
import { Bars, CountChip, NewRows } from '../watch/parts';
import { fmt, t } from '../../i18n';
import { containerKey, containerHref } from '../../lib/paths';

interface Ev {
  key: string;
  ts: number;
  type: string;
  action: string;
  actor_id: string;
  actor_name?: string;
  attributes: Record<string, string>;
  server_id: string;
}
type Kind = 'container' | 'image' | 'network' | 'volume' | 'other';
const KINDS: Kind[] = ['container', 'image', 'network', 'volume', 'other'];
const kindOf = (it: string): Kind => (KINDS.includes(it as Kind) ? (it as Kind) : 'other');
const ICON: Record<Kind, Icon> = {
  container: ContainerIcon,
  image: LayersIcon,
  network: RouteIcon,
  volume: DatabaseIcon,
  other: ActivityIcon,
};
const KIND_WORD: Record<Kind, () => string> = {
  container: () => t('events.kindContainers'),
  image: () => t('events.kindImages'),
  network: () => t('events.kindNetworks'),
  volume: () => t('events.kindVolumes'),
  other: () => t('events.kindOther'),
};
/** a clock for the minute bars, ticking every 10 s */
const minuteTick = signal(Date.now());
setInterval(() => minuteTick.set(Date.now()), 10_000);
const MAX = 600;
const SHOWN = 250;
const MINUTES = 15;
/** a select's value for every server */
const ALL = '*';

/** the language an action is said in: a health check's in the person's, every other Docker's own word in English */
const actionLang = (e: Ev) => (e.action.split(':')[0]!.trim() === 'health_status' ? undefined : 'en');
/** the words of an action, with the noisy exec ones made short */
const actionWords = (e: Ev) => {
  const a = e.action.split(':')[0]!.trim();
  if (a === 'health_status') return t('events.healthStatus', { status: e.action.split(':')[1]?.trim() ?? '' });
  return a.replace(/_/g, ' ');
};
const toneOf = (e: Ev): 'fail' | 'warn' | undefined => {
  const a = e.action;
  if (/^(die|kill|oom|destroy)$/.test(a) && e.attributes.exitCode && e.attributes.exitCode !== '0') return 'fail';
  if (a === 'oom' || /unhealthy/.test(a)) return 'fail';
  if (/^(kill|stop|pause)/.test(a)) return 'warn';
  return undefined;
};
const TONE = { fail: 'text-destructive-text', warn: 'text-warning-text' } as const;
// Docker's own words, as it gives them (an image, an exit code, a signal), never translated
const detailOf = (e: Ev) => {
  const a = e.attributes;
  const out: string[] = [];
  if (e.type === 'container' && a.image) out.push(a.image);
  if (a.exitCode) out.push(`exit ${a.exitCode}`); // i18n-ignore: Docker's words
  if (a.signal) out.push(`signal ${a.signal}`); // i18n-ignore: Docker's words
  if (e.type === 'network' && a.container) out.push(`container ${a.container.slice(0, 12)}`); // i18n-ignore: Docker's words
  if (a['com.docker.compose.project']) out.push(a['com.docker.compose.project']);
  if (/^exec_/.test(e.action)) out.push(e.action.split(':').slice(1).join(':').trim());
  return out.filter(Boolean).join(' · ');
};
/** an event Vigil caused itself: an exec (a terminal's shell, a health check) or one of its helper containers */
const vigilsOwn = (e: Ev) => /^exec_/.test(e.action) || /^vigil-/.test(e.actor_name ?? '');
const nameOfEv = (e: Ev) => e.actor_name ?? (e.type === 'container' ? e.actor_id.slice(0, 12) : e.actor_id);
const linkOf = (e: Ev) => e.type === 'container' && !!e.actor_name && e.action !== 'destroy';

/** The stream: the backlog, then every connected server live; after a reconnect the backlog fills the gap. */
function useDockerEvents(paused: boolean, enabled: boolean) {
  const [events, setEvents] = useState<Ev[]>([]);
  const [held, setHeld] = useState<Ev[]>([]);
  const pausedNow = useRef(paused);
  pausedNow.current = paused;
  const servers = useList('Server').filter((s) => !s.template);
  const online = useValue(connected) === 'open';
  const [ended, setEnded] = useState<string[]>([]);
  const [attempt, setAttempt] = useState(0);
  const [backlogFailed, setBacklogFailed] = useState(false);
  const [reload, setReload] = useState(0);
  const coverage = useServerCoverage(servers, (s) => online && reportsDocker(s) && !ended.includes(s.id));
  const serverIds = servers
    .filter(reportsDocker)
    .map((s) => s.id)
    .join(',');
  const seen = useRef(new Set<string>());
  const seq = useRef(0);
  const queue = useRef<Ev[]>([]);
  const raf = useRef(0);
  const push = useRef((e: Omit<Ev, 'key'>) => {
    const id = `${e.server_id}:${e.ts}:${e.actor_id}:${e.action}`;
    if (seen.current.has(id)) return;
    seen.current.add(id);
    queue.current.push({ ...e, key: `e${seq.current++}` });
    if (raf.current) return;
    raf.current = requestAnimationFrame(() => {
      raf.current = 0;
      if (!queue.current.length) return;
      const add = queue.current.sort((a, b) => b.ts - a.ts);
      queue.current = [];
      if (pausedNow.current) setHeld((h) => [...add, ...h].slice(0, MAX));
      else setEvents((cur) => [...add, ...cur].slice(0, MAX));
    });
  }).current;
  // the last quarter hour, once
  useEffect(() => {
    if (!enabled) return;
    let current = 0;
    const backlog = (since: number) => {
      const mine = ++current;
      return (
        read('ListDockerEvents', { since, limit: 200 })
          .then((xs) => {
            if (current !== mine) return;
            setBacklogFailed(false);
            for (const x of [...xs].reverse()) push(x);
          })
          // the live streams still come; the quarter hour before them is missing
          .catch(() => {
            if (current === mine) setBacklogFailed(true);
          })
      );
    };
    backlog(Date.now() - MINUTES * 60_000);
    // the socket opens its streams again by itself; what happened while it was away comes from the backlog
    let lostAt = 0;
    const offConn = connected.subscribe(() => {
      if (connected() !== 'open' && !lostAt) lostAt = Date.now() - 1000;
    });
    const offRe = onReconnect(() => {
      backlog(lostAt || Date.now() - 60_000);
      lostAt = 0;
    });
    return () => {
      current++;
      offConn();
      offRe();
    };
  }, [push, enabled, reload]);
  useEffect(() => () => cancelAnimationFrame(raf.current), []);
  // Keep healthy subscriptions running when one source ends or comes back.
  const streams = useRef(new Map<string, StreamHandle>());
  useEffect(() => {
    const active = streams.current;
    return () => {
      active.forEach((h) => h.close());
      active.clear();
    };
  }, []);
  useEffect(() => {
    if (!enabled) return;
    const active = streams.current;
    const ids = new Set(serverIds ? serverIds.split(',') : []);
    for (const [id, handle] of active) {
      if (!ids.has(id)) {
        handle.close();
        active.delete(id);
      }
    }
    setEnded([]);
    for (const id of ids) {
      if (active.has(id)) continue;
      active.set(
        id,
        openStream(
          'docker_events',
          { server: id, since: Date.now() },
          (d) => push({ ...d, server_id: id }),
          () => {
            active.delete(id);
            setEnded((prev) => [...prev, id]);
          },
        ),
      );
    }
  }, [serverIds, push, enabled, attempt]);
  const resume = () => {
    setEvents((cur) => [...held, ...cur].slice(0, MAX));
    setHeld([]);
  };
  const clear = () => {
    setEvents([]);
    setHeld([]);
  };
  return {
    events,
    held,
    resume,
    clear,
    coverage,
    backlogFailed,
    reload: () => setReload((x) => x + 1),
    retry:
      online && ended.length
        ? () => {
            setAttempt((x) => x + 1);
            setReload((x) => x + 1);
          }
        : undefined,
  };
}

/** Docker's events for the tab: read from the first time the tab is shown, then kept streaming while Activity is open,
 * so going back to Runs and changes and returning loses nothing */
export function useDockerEventsState(shown: boolean) {
  const [paused, setPaused] = useState(false);
  const [wanted, setWanted] = useState(shown);
  if (shown && !wanted) setWanted(true);
  const s = useDockerEvents(paused, wanted);
  return { ...s, paused, pause: () => setPaused(true), go: () => (s.resume(), setPaused(false)) };
}
export type DockerEventsState = ReturnType<typeof useDockerEventsState>;

/** the tab's header actions: Show N new while paused, Pause or Resume, Clear the list */
export function DockerEventsActions({ s, onClear }: { s: DockerEventsState; onClear: () => void }) {
  return (
    <>
      {s.paused && s.held.length ? (
        <Button variant="outline" onClick={s.go}>
          {t('events.showHeldcountNew', { heldCount: s.held.length })}
        </Button>
      ) : null}
      <Button variant="outline" aria-pressed={s.paused} onClick={() => (s.paused ? s.go() : s.pause())}>
        {s.paused ? <PlayIcon aria-hidden="true" /> : <PauseIcon aria-hidden="true" />}
        {s.paused ? t('events.resume') : t('events.pause')}
      </Button>
      <Button variant="ghost" size="icon" aria-label={t('events.clearTheList')} title={t('events.clearTheList')} onClick={onClear}>
        <EraserIcon aria-hidden="true" />
      </Button>
    </>
  );
}

/** Coverage across the visible fleet, or how much arrived while paused. */
export const eventsLine = (s: DockerEventsState) => (s.paused ? t('events.pausedWaiting', { n: s.held.length }) : s.coverage.summary);

export function DockerEventsTab({
  s,
  opened,
  setOpened,
}: {
  s: DockerEventsState;
  opened: string | null;
  setOpened: (k: string | null) => void;
}) {
  const lists = useValue(store.lists);
  const [kinds, setKinds] = useState<Kind[]>([]);
  const [server, setServer] = useState(ALL);
  const [q, setQ] = useState('');
  const [own, setOwn] = useState(false);
  const now = useValue(minuteTick);
  const { events } = s;

  // what the person reads: Vigil's own events only when asked for
  const mine = useMemo(() => (own ? events : events.filter((e) => !vigilsOwn(e))), [events, own]);
  const ownCount = useMemo(() => events.filter(vigilsOwn).length, [events]);
  const shown = useMemo(() => {
    const it = q.trim().toLowerCase();
    return mine
      .filter(
        (e) =>
          (!kinds.length || kinds.includes(kindOf(e.type))) &&
          (server === ALL || e.server_id === server) &&
          (!it || `${e.actor_name ?? ''} ${e.action} ${detailOf(e)}`.toLowerCase().includes(it)),
      )
      .slice(0, SHOWN);
  }, [mine, kinds, server, q]);
  const held = useHeldNew(shown, { key: (e) => e.key, ts: (e) => e.ts });
  const counts = useMemo(() => {
    const c: Record<Kind, number> = { container: 0, image: 0, network: 0, volume: 0, other: 0 };
    for (const e of mine) c[kindOf(e.type)]++;
    return c;
  }, [mine]);
  // events a minute over the last fifteen, oldest first
  const perMinute = useMemo(() => {
    const end = Math.floor(now / 60_000);
    const bins = Array.from({ length: MINUTES }, () => 0);
    for (const e of mine) {
      const i = MINUTES - 1 - (end - Math.floor(e.ts / 60_000));
      if (i >= 0 && i < MINUTES) bins[i]!++;
    }
    return bins;
  }, [mine, now]);
  const busiest = useMemo(() => {
    const m = new Map<string, { e: Ev; n: number }>();
    for (const e of mine) {
      if (!e.actor_name) continue;
      const k = `${e.server_id}:${e.type}:${e.actor_name}`;
      const x = m.get(k) ?? { e, n: 0 };
      x.n++;
      m.set(k, x);
    }
    return [...m.values()].sort((a, b) => b.n - a.n).slice(0, 6);
  }, [mine]);
  const nameOf = (id: string) => lists.Server.find((x) => x.id === id)?.name ?? id;
  const appOf = (e: Ev) => {
    const p = e.attributes['com.docker.compose.project'];
    return p ? lists.App.find((x) => x.name === p || x.name.replace(/[^a-z0-9_-]/gi, '').toLowerCase() === p.toLowerCase()) : undefined;
  };
  const toggleKind = (k: Kind) => setKinds((ks) => (ks.includes(k) ? ks.filter((x) => x !== k) : [...ks, k]));
  const peak = Math.max(0, ...perMinute);
  const available = !!s.coverage.count && !s.coverage.failed;
  const unavailable = !available || s.coverage.missing.some((x) => x.id === server);
  const serverOptions = [{ value: ALL, label: t('events.allServers') }, ...lists.Server.map((x) => ({ value: x.id, label: x.name }))];

  /** what an event shows under its row: its whole record */
  const record = (e: Ev): ReactNode => {
    const theirs = events.filter((x) => x.key !== e.key && x.actor_id === e.actor_id && x.server_id === e.server_id).slice(0, 6);
    const attrs = Object.entries(e.attributes).filter(([k]) => k !== 'name');
    const app = appOf(e);
    const touched = (
      <span className="flex flex-wrap gap-1.5">
        {linkOf(e) ? <Chip href={containerHref(e.server_id, e.actor_name!)} icon={ContainerIcon} label={e.actor_name!} /> : null}
        {app ? <Chip href={`/apps/${app.id}`} icon={ICON.image} label={app.name} /> : null}
        <Chip href={`/servers/${e.server_id}`} icon={ICON.other} label={nameOf(e.server_id)} />
      </span>
    );
    const rows: [ReactNode, ReactNode][] = [
      // i18n-ignore: Docker's own words (its type, its action, the exit code), as it gives them
      [t('events.what'), `${e.type}, ${e.action}${e.attributes.exitCode ? `, exit ${e.attributes.exitCode}` : ''}`],
      [
        t('events.id'),
        <span className="inline-flex items-center gap-1">
          <code className="font-mono text-meta">{e.actor_id.length > 24 ? `${e.actor_id.slice(0, 24)}…` : e.actor_id}</code>
          <CopyButton value={e.actor_id} variant="ghost" size="icon-sm" aria-label={t('events.copyTheId')} />
        </span>,
      ],
      [t('events.when'), fmt().dateTimeFull(e.ts)],
      [t('events.whatItTouched'), touched],
    ];
    if (attrs.length)
      rows.push([
        t('events.whatDockerSaid'),
        <dl className="grid grid-cols-[minmax(6rem,auto)_minmax(0,1fr)] gap-x-3 gap-y-0.5 font-mono text-meta">
          {attrs.map(([k, v]) => (
            <Fragment key={k}>
              <dt className="text-muted-foreground">{k}</dt>
              <dd className="min-w-0 break-all">{v}</dd>
            </Fragment>
          ))}
        </dl>,
      ]);
    rows.push([
      t('events.itsOtherEvents'),
      theirs.length ? (
        <ul className="grid gap-0.5">
          {theirs.map((x) => (
            <li key={x.key}>
              {/* Docker's own word for what happened (create, die, destroy), as it came */}
              <span lang={actionLang(x)} className={toneOf(x) ? TONE[toneOf(x)!] : undefined}>
                {actionWords(x)}
              </span>{' '}
              <span className="text-muted-foreground tabular-nums">{clock(x.ts)}</span>
            </li>
          ))}
        </ul>
      ) : (
        t('events.noneInThisList')
      ),
    ]);
    return (
      <div className="grid gap-3">
        <Facts rows={rows} />
        <div className="flex flex-wrap gap-2">
          {linkOf(e) ? (
            <Button variant="outline" size="sm" nativeButton={false} render={<A href={containerHref(e.server_id, e.actor_name!)} />}>
              <ExternalIcon aria-hidden="true" />
              {t('events.openActorName', { actor_name: e.actor_name })}
            </Button>
          ) : null}
          <Button variant="ghost" size="sm" onClick={() => setQ(nameOfEv(e))}>
            <FilterIcon aria-hidden="true" />
            {t('events.onlyNameofev', { nameOfEv: nameOfEv(e) })}
          </Button>
        </div>
      </div>
    );
  };

  const table = (
    <section className="min-w-0 rounded-xl border border-border bg-card text-card-foreground">
      <div ref={held.top as never} className="grid gap-2.5 border-b border-border px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <SearchInput
            size="sm"
            shortcut={null}
            className="w-full max-w-64"
            aria-label={t('events.findAnEvent')}
            placeholder={`${t('events.findAnEvent')}…`}
            value={q}
            onValueChange={(v: string) => setQ(v)}
          />
          {q ? (
            <span className="text-ui text-muted-foreground tabular-nums" role="status">
              {t('count.event', { n: shown.length })}
            </span>
          ) : null}
          <Select<string> items={serverOptions} value={server} onValueChange={(v) => v !== null && setServer(v)}>
            <SelectTrigger size="sm" aria-label={t('events.server')} className="w-auto min-w-32">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {serverOptions.map((o) => (
                <SelectItem key={o.value} value={o.value}>
                  {o.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {ownCount || own ? (
            <label className="ms-auto inline-flex items-center gap-2 text-ui">
              <Switch checked={own} onCheckedChange={setOwn} aria-label={t('events.vigilsOwnLine')} />
              {t('events.vigilsOwn')}
            </label>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={t('events.kind')}>
          {KINDS.map((k) => (
            <CountChip
              key={k}
              pressed={kinds.includes(k)}
              count={(available && !s.backlogFailed) || events.length ? counts[k] : undefined}
              onPress={() => toggleKind(k)}
            >
              {KIND_WORD[k]()}
            </CountChip>
          ))}
        </div>
      </div>
      <NewRows n={held.fresh.length} label={t('events.newEvents', { n: held.fresh.length })} onRelease={held.release} />
      {!shown.length && (unavailable || (s.backlogFailed && !events.length)) ? null : !shown.length ? (
        <div className="grid gap-1 px-5 py-10 text-center">
          <span className="text-title">{events.length ? t('events.nothingMatches') : t('events.waitingForEvents')}</span>
          <span className="text-ui text-muted-foreground">
            {events.length ? t('events.changeTheFiltersToSee') : t('events.startStopOrPullSomething')}
          </span>
        </div>
      ) : (
        <div {...held.rows} role="log" aria-label={t('events.events')}>
          <Table
            caption={t('events.events')}
            className="table-fixed text-meta"
            containerClassName="rounded-none border-0 bg-transparent"
            data-docker-events=""
          >
            <TableHeader>
              <TableRow>
                <TableHead className="w-20">{t('events.colTime')}</TableHead>
                <TableHead className="truncate">{t('events.colWhat')}</TableHead>
                <TableHead className="w-24 truncate sm:w-28">{t('events.colAction')}</TableHead>
                <TableHead className="w-24 truncate max-md:hidden">{t('events.server')}</TableHead>
                <TableHead className="w-[34%] truncate max-lg:hidden">{t('events.colDetail')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {held.shown.map((e) => {
                const kind = kindOf(e.type);
                const tone = toneOf(e);
                const K = ICON[kind];
                const open = opened === e.key;
                return (
                  <Fragment key={e.key}>
                    <TableRow
                      aria-selected={open}
                      className={cn('h-8 cursor-pointer', open && 'bg-accent/40')}
                      onClick={(ev) => {
                        if ((ev.target as Element).closest('a')) return;
                        setOpened(open ? null : e.key);
                      }}
                    >
                      <TableCell className="py-1 font-mono text-muted-foreground tabular-nums">{clock(e.ts)}</TableCell>
                      <TableCell className="py-1">
                        <span className="flex min-w-0 items-center gap-1.5">
                          <K aria-label={KIND_WORD[kind]()} className="size-3.5 shrink-0 text-muted-foreground" />
                          {linkOf(e) ? (
                            <A
                              href={containerHref(e.server_id, e.actor_name!)}
                              data-morph-key={containerKey(e.server_id, e.actor_name!)}
                              title={e.actor_name}
                              className="truncate font-mono hover:underline"
                            >
                              {e.actor_name}
                            </A>
                          ) : (
                            <button
                              type="button"
                              aria-expanded={open}
                              title={nameOfEv(e)}
                              className="truncate rounded-sm text-left font-mono outline-none focus-visible:focus-ring"
                            >
                              {nameOfEv(e)}
                            </button>
                          )}
                        </span>
                      </TableCell>
                      <TableCell lang={actionLang(e)} title={actionWords(e)} className={cn('truncate py-1', tone && TONE[tone])}>
                        {actionWords(e)}
                      </TableCell>
                      <TableCell title={nameOf(e.server_id)} className="truncate py-1 text-muted-foreground max-md:hidden">
                        {nameOf(e.server_id)}
                      </TableCell>
                      <TableCell
                        title={detailOf(e) || (kind === 'other' ? e.type : undefined)}
                        className="truncate py-1 font-mono text-muted-foreground max-lg:hidden"
                      >
                        {detailOf(e) || (kind === 'other' ? e.type : '')}
                      </TableCell>
                    </TableRow>
                    {open ? (
                      <TableRow className="hover:bg-transparent">
                        <TableCell colSpan={5} className="px-4 pb-4 text-ui sm:pl-24">
                          {record(e)}
                        </TableCell>
                      </TableRow>
                    ) : null}
                  </Fragment>
                );
              })}
            </TableBody>
          </Table>
          <p className="border-t border-border px-4 py-2 text-meta text-muted-foreground tabular-nums">
            {t('count.event', { n: shown.length })}
          </p>
        </div>
      )}
    </section>
  );

  return (
    <Columns
      main={
        <div className="grid min-w-0 gap-4">
          <ServerCoverage coverage={s.coverage} retry={s.retry} />
          {s.backlogFailed ? (
            <Notice
              tone="warn"
              action={
                <Button variant="outline" size="xs" onClick={s.reload}>
                  {t('app.tryAgain')}
                </Button>
              }
            >
              {t('events.historyMissing')}
            </Notice>
          ) : null}
          {table}
        </div>
      }
      side={
        <>
          {available && !s.backlogFailed ? (
            <Bars
              title={t('events.aMinuteAtATime')}
              description={t('events.theLastMinutesMinutes', { MINUTES })}
              values={perMinute}
              labels={perMinute.map((_, i) => clock((Math.floor(now / 60_000) - (MINUTES - 1 - i)) * 60_000).slice(0, 5))}
              series={t('events.events')}
              axis={t('events.axisMinute')}
              footer={
                <>
                  {t('events.aBarAMinuteNow')} <span className="tabular-nums">{t('count.event', { n: peak })}</span>
                </>
              }
            />
          ) : null}
          {busiest.length ? (
            <Section title={t('events.theBusiest')} flush>
              <div className="divide-y divide-border">
                {busiest.map((x) => (
                  <SideRow
                    key={`${x.e.server_id}:${x.e.type}:${x.e.actor_name}`}
                    href={x.e.type === 'container' ? containerHref(x.e.server_id, x.e.actor_name!) : `/servers/${x.e.server_id}`}
                    lead={<RowTile icon={ICON[kindOf(x.e.type)]} />}
                    title={x.e.actor_name}
                    line={t('events.typeOnNameofNOther', { type: x.e.type, nameOf: nameOf(x.e.server_id), n: x.n })}
                  />
                ))}
              </div>
            </Section>
          ) : null}
        </>
      }
    />
  );
}

/** a link to what an event touched, as a small chip */
function Chip({ href, icon: I, label }: { href: string; icon: Icon; label: string }) {
  return (
    <A href={href} className="inline-flex h-6 items-center gap-1 rounded-full border border-border px-2 text-meta hover:bg-accent">
      <I aria-hidden="true" className="size-3" />
      {label}
    </A>
  );
}
