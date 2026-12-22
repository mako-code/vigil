/**
 * Activity › Runs and changes: every run and change, what runs now first, then newest first, a band before each day,
 * as a table in a card: the run's mark (at work while it runs, its check or cross once done), what ran on what, who
 * or what started it, how long it took and when. A row opens the run's page (the row grows into its header). The
 * search finds by words (`?q`); the chips narrow to running, failed or a kind, each with the day's count
 * (`?show=failed|running`, `?type=<Kind>`), and Core is asked for the rows that match; Show older reads the next
 * hundred. New runs wait behind "N new" while you read.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useDebouncedValue } from '@/etro/hooks/use-debounced-value';
import { Button } from '@/etro/ui/button';
import { SearchInput } from '@/etro/ui/search-input';
import { ScrollCue, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/Table';
import { HistoryIcon } from '@/etro/ui/icons';
import { read } from '../../lib/api';
import { useValue } from '../../lib/signal';
import { store, type UpdateItem } from '../../lib/store';
import { A, go, setQuery, useQuery } from '../../lib/router';
import { ago, clock, dateTime, duration, opWords, tick } from '../../lib/format';
import { faultOf, useRead, type ReadFault } from '../../lib/reads';
import { onReconnect } from '../../lib/live';
import { useHeldNew } from '../../lib/held-new';
import { TYPE_ICON } from '../../lib/icons';
import { kindNames } from '../../lib/kinds';
import { RunMark } from '../../components/RunBrowser';
import { FaultNotice } from '../../components/FaultNotice';
import { CountChip, NewRows } from '../watch/parts';
import { fmt, matchingOperations, t, useWords } from '../../i18n';
import { Scene } from '../../components/Scene';
import { isResourceType } from '../../lib/paths';

/** a kind's chip: its name, or Core for changes to Core itself */
const kindsWord = (it: string) => (isResourceType(it) ? kindNames(it) : t('shell.core'));
/** writes that take no time: "0 ms" says nothing about them */
const WRITE = /^(Create|Update|Rename|Delete|Copy|Write|Refresh|Set|Add|Remove)/;
/** how long it took: running for, its time, or nothing for a change that took no time */
const took = (u: UpdateItem, now: number) =>
  u.status !== 'Complete'
    ? t('activity.runningDuration', { duration: duration(now - u.start_ts) })
    : !u.end_ts || (u.end_ts - u.start_ts < 1000 && WRITE.test(u.operation))
      ? ''
      : duration(u.end_ts - u.start_ts);
/** what a run acted on, in words: its name, or Core for a change to Core itself */
const onWord = (u: UpdateItem) => (u.target.type === 'System' ? t('shell.core') : (u.target_name ?? u.target.type));
const whoOf = (u: UpdateItem) => {
  const by = u.via === 'mcp' ? t('parts.byViaMcp', { by: u.operator_name ?? u.operator }) : (u.operator_name ?? u.operator);
  return u.key_name ? t('parts.whoWithKey', { who: by, key: u.key_name }) : by;
};
const dayOf = (ts: number) => {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};
const dayWord = (day: number, today: number) => {
  if (day === today) return t('activity.today');
  // the day before by the calendar: the days the clocks change have 23 or 25 hours
  if (day === dayOf(new Date(today).setDate(new Date(today).getDate() - 1))) return t('activity.yesterday');
  return fmt().date(day);
};

type Count = { all: number; ok: number; failed: number; running: number };
type Counts = { from: number; runs: Count; changes: Count; types: Record<string, { runs: Count; changes: Count }> };
type Outcome = 'failed' | 'running';
const PAGE = 100;

/** the day's counts (Core's, the whole day), read again as runs come and go; the header says them */
export function useDayCounts() {
  const updates = useValue(store.updates);
  const first = updates[0];
  // (the clock's day: a page left open over midnight counts the new one)
  const today = dayOf(useValue(tick));
  return useRead(() => read('GetActivityCounts', { from: today }), [today, first?.id, first?.status, updates.length]);
}

/** "Today: 12 runs and 27 changes" */
export function headLine(c: Counts | undefined) {
  if (!c) return t('activity.everyDeployBuildRunAnd');
  if (!c.runs.all && !c.changes.all) return t('activity.nothingRanOrChangedToday');
  return t('activity.todayJoinTheFiltersCount', {
    join: fmt().list(
      [c.runs.all ? t('count.run', { n: c.runs.all }) : '', c.changes.all ? t('count.change', { n: c.changes.all }) : ''].filter(Boolean),
    ),
  });
}

export function RunsTab({ counts }: { counts: ReturnType<typeof useDayCounts> }) {
  // opening the list is looking at it: the unseen count on the top bar clears
  useEffect(() => {
    void store.markUpdatesSeen();
  }, []);
  const query = useQuery();
  const now = useValue(tick);
  const q = query.get('q') ?? '';
  // the filters live in the address, so a figure elsewhere can open "the failed builds"
  const show = query.get('show');
  const outcome: Outcome | null = show === 'failed' || show === 'running' ? show : null;
  const kind = query.get('type');
  const setOutcome = (o: Outcome) => setQuery({ show: outcome === o ? null : o, type: kind });
  const setKind = (k: string) => setQuery({ type: kind === k ? null : k, show: outcome });

  const updates = useValue(store.updates);
  const words = useWords();
  const term = q.trim().toLowerCase();
  const debounced = useDebouncedValue(term, 200);
  const typing = !!term && term !== debounced;
  const filtered = !!(outcome || kind || term);
  // Core applies every filter together before counting a page. An extra match means there is an older page.
  const filter = useMemo(
    () => ({
      outcome: outcome ?? undefined,
      types: kind ? [kind] : undefined,
      ...(term && !typing ? { q: term, q_operations: matchingOperations(words.locale, term) } : {}),
    }),
    [outcome, kind, term, typing, words.locale, words.version],
  );
  const matching = useRead(() => read('ListActivity', { ...filter, limit: PAGE + 1 }), filtered && !typing ? [filter] : null, {
    keepPrevious: false,
  });
  useEffect(() => {
    return onReconnect(matching.refetch);
  }, [matching.refetch]);
  const pending = typing || (filtered && matching.loading);
  const [more, setMore] = useState<UpdateItem[]>([]);
  const [older, setOlder] = useState<'idle' | 'reading' | 'end'>('idle');
  const [olderFault, setOlderFault] = useState<ReadFault>();
  const generation = useRef(0);
  // A slow older page must not land under a new search, even if the new one has no matches.
  useLayoutEffect(() => {
    setMore([]);
    setOlder('idle');
    setOlderFault(undefined);
    return () => {
      generation.current++;
    };
  }, [filter]);
  const all = useMemo(() => {
    const seen = new Set<string>();
    return [...updates, ...(filtered && !typing ? (matching.value?.slice(0, PAGE) ?? []) : []), ...more].filter((u) =>
      seen.has(u.id) ? false : (seen.add(u.id), true),
    );
  }, [updates, matching.value, more, filtered, typing]);
  const shown = useMemo(() => {
    // The store also brings live arrivals and completions, including changes to older rows.
    const matches = (u: UpdateItem) =>
      (!kind || u.target.type === kind) &&
      (outcome === 'failed'
        ? u.status === 'Complete' && !u.success && !u.cancelled
        : outcome === 'running'
          ? u.status !== 'Complete'
          : true) &&
      (!term ||
        [opWords(u.operation), u.operation, onWord(u), u.target_name, u.operator_name ?? u.operator].some((s) =>
          s?.toLowerCase().includes(term),
        ));
    const xs = all.filter(matches).sort((a, b) => b.start_ts - a.start_ts);
    // live first: what runs now at the top, then the rest newest first
    return [...xs.filter((u) => u.status !== 'Complete'), ...xs.filter((u) => u.status === 'Complete')];
  }, [all, term, kind, outcome, words.locale, words.version]);
  const held = useHeldNew(shown, { key: (u) => u.id, ts: (u) => u.start_ts });

  const today = dayOf(now);
  /** the rows with a band before each day (and one before what runs now) */
  const rows = useMemo(() => {
    const out: ({ band: string; key: string; n: number } | UpdateItem)[] = [];
    let band: { band: string; key: string; n: number } | undefined;
    let day: number | 'live' | undefined;
    for (const u of held.shown) {
      const d = u.status !== 'Complete' ? 'live' : dayOf(u.start_ts);
      if (d !== day) {
        day = d;
        band = { band: d === 'live' ? t('activity.runningNow') : dayWord(d, today), key: `day:${d}`, n: 0 };
        out.push(band);
      }
      band!.n++;
      out.push(u);
    }
    return out;
  }, [held.shown, today, words.locale, words.version]);

  const c = counts.value;
  const both = (x?: { runs: Count; changes: Count }) => (x ? x.runs.all + x.changes.all : 0);
  // the kinds that had something today, most first, each with the day's count (the chosen one stays)
  const kinds = useMemo(() => {
    const it = c?.types ?? {};
    const xs = Object.entries(it).map(([k, x]) => [k, both(x)] as [string, number]);
    if (kind && !it[kind]) xs.push([kind, 0]);
    return xs.sort((a, b) => b[1] - a[1]);
  }, [c, kind]);
  const running = all.filter((u) => u.status !== 'Complete').length;
  const failedToday = c ? c.runs.failed + c.changes.failed : 0;

  const loadMore = async () => {
    const mine = ++generation.current;
    setOlder('reading');
    setOlderFault(undefined);
    // Use Core's order, before pinning live rows. Unrelated recent rows may predate the oldest match.
    const last = more.at(-1) ?? (filtered ? matching.value?.[PAGE - 1] : store.oldestRead());
    try {
      const got = await read('ListActivity', {
        ...filter,
        before: last?.start_ts,
        before_id: last?.id,
        limit: PAGE + 1,
      });
      if (mine !== generation.current) return;
      setMore((m) => [...m, ...got.slice(0, PAGE)]);
      setOlder(got.length > PAGE ? 'idle' : 'end');
    } catch (e) {
      if (mine !== generation.current) return;
      setOlderFault(faultOf(e));
      setOlder('idle');
    }
  };
  const canOlder = !pending && older !== 'end' && (filtered ? (matching.value?.length ?? 0) > PAGE : !!updates.length);

  return (
    <section data-slot="activity" className="min-w-0 rounded-xl border border-border bg-card text-card-foreground">
      <div ref={held.top as never} className="grid gap-2.5 border-b border-border px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <SearchInput
            size="sm"
            shortcut={null}
            // on a phone the card's width, the chips' edge under it; from sm, a field of its own size
            className="min-w-0 grow basis-48 sm:max-w-72"
            aria-label={t('activity.searchActivity')}
            placeholder={`${t('activity.searchActivity')}…`}
            value={q}
            onValueChange={(v: string) => setQuery({ q: v || null })}
          />
          {pending || (term && !matching.fault) ? (
            <span className="text-ui text-muted-foreground tabular-nums" role="status">
              {pending ? t('activity.reading') : t(canOlder ? 'activity.updatesLoaded' : 'count.update', { n: shown.length })}
            </span>
          ) : null}
        </div>
        {/* on a phone the chips are one row that scrolls sideways: the edge with more wears the tables' cue */}
        <ScrollCue box="[data-chips]" lines className="max-sm:-mx-4 max-sm:-my-1">
          <div data-chips="" className="max-sm:overflow-x-auto">
            <div
              className="flex flex-wrap items-center gap-1.5 max-sm:w-max max-sm:flex-nowrap max-sm:px-4 max-sm:py-1"
              role="group"
              aria-label={t('activity.showWithTodaySCounts')}
            >
              <CountChip pressed={outcome === 'running'} onPress={() => setOutcome('running')} count={running}>
                {t('activity.running')}
              </CountChip>
              <CountChip pressed={outcome === 'failed'} onPress={() => setOutcome('failed')} count={failedToday}>
                {t('activity.failed')}
              </CountChip>
              {kinds.map(([it, n]) => (
                <CountChip key={it} pressed={kind === it} onPress={() => setKind(it)} count={n}>
                  {kindsWord(it)}
                </CountChip>
              ))}
            </div>
          </div>
        </ScrollCue>
      </div>
      {matching.fault ? (
        <div className="p-3">
          <FaultNotice of={matching} />
        </div>
      ) : null}
      <NewRows n={held.fresh.length} label={t('forms.newRuns', { n: held.fresh.length })} onRelease={held.release} />
      {!shown.length && !filtered ? (
        <div className="grid justify-items-center gap-1 px-5 py-10 text-center">
          <Scene name="activity" className="mb-3" />
          <span className="text-title">{t('activity.nothingHasRunYet')}</span>
          <span className="text-ui text-muted-foreground">{t('activity.deploysBuildsAndEveryChange')}</span>
        </div>
      ) : (
        <div {...held.rows}>
          <Table caption={t('activity.activity')} containerClassName="rounded-none border-0 bg-transparent">
            <TableHeader>
              <TableRow>
                <TableHead className="w-10">
                  <span className="sr-only">{t('activity.colState')}</span>
                </TableHead>
                <TableHead>{t('activity.colWhat')}</TableHead>
                <TableHead className="max-md:hidden">{t('activity.colBy')}</TableHead>
                <TableHead className="text-right max-md:hidden">{t('activity.colTook')}</TableHead>
                <TableHead className="max-sm:hidden">{t('activity.colWhen')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) =>
                'band' in r ? (
                  <TableRow key={r.key} className="bg-muted/40 hover:bg-muted/40">
                    <TableCell colSpan={5} className="py-1.5 text-meta font-medium text-muted-foreground">
                      {r.band} <span className="ms-1 tabular-nums">{t('activity.nLoaded', { n: r.n })}</span>
                    </TableCell>
                  </TableRow>
                ) : (
                  <RunLine key={r.id} u={r} now={now} />
                ),
              )}
            </TableBody>
          </Table>
          {!shown.length && !pending && !matching.fault ? (
            <div className="grid gap-1 px-5 py-8 text-center">
              <span className="text-title">{t('activity.nothingMatches')}</span>
              <span className="text-ui text-muted-foreground">{t('activity.clearTheSearchOrThe')}</span>
            </div>
          ) : null}
          {olderFault ? (
            <div className="p-3">
              <FaultNotice of={{ fault: olderFault, refetch: loadMore }} />
            </div>
          ) : canOlder ? (
            <div className="flex justify-center border-t border-border p-2">
              <Button variant="ghost" size="sm" disabled={older === 'reading'} onClick={() => void loadMore()}>
                <HistoryIcon aria-hidden="true" />
                {older === 'reading' ? t('activity.readingOlderRuns') : t('activity.showOlder')}
              </Button>
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
}

/** One run in the table: a press anywhere on it opens its page, growing from the row. */
function RunLine({ u, now }: { u: UpdateItem; now: number }) {
  const href = `/activity/${u.id}`;
  const Icon = isResourceType(u.target.type) ? TYPE_ICON[u.target.type] : null;
  const who = whoOf(u);
  const tookSaid = took(u, now);
  return (
    <TableRow
      data-key={u.id}
      data-morph-key={u.id}
      className="cursor-pointer"
      onClick={(e) => {
        if ((e.target as Element).closest('a')) return;
        if (e.metaKey || e.ctrlKey) return void window.open(href, '_blank');
        go(href, { from: e.currentTarget });
      }}
    >
      <TableCell className="w-10">
        <RunMark u={u} />
      </TableCell>
      <TableCell className="min-w-0">
        <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
          <A href={href} className="font-medium text-foreground hover:underline" onClick={(e) => e.stopPropagation()}>
            {opWords(u.operation)}
          </A>
          <span className="inline-flex min-w-0 items-center gap-1 text-muted-foreground">
            {Icon ? <Icon aria-hidden="true" className="size-3.5 shrink-0" /> : null}
            <span className="truncate">{onWord(u)}</span>
          </span>
        </span>
        {/* a narrow pane has no By and Took columns: they are this line (a phone's, with no When column, ends in when) */}
        <span className="block text-meta text-muted-foreground md:hidden">
          {[who, tookSaid].filter(Boolean).join(' · ')}
          {u.status === 'Complete' ? (
            <span className="sm:hidden">
              {who || tookSaid ? ' · ' : ''}
              {ago(u.start_ts, Math.max(now, u.start_ts))}
            </span>
          ) : null}
        </span>
      </TableCell>
      <TableCell className="max-md:hidden">{who}</TableCell>
      <TableCell className="text-right whitespace-nowrap text-muted-foreground tabular-nums max-md:hidden">{tookSaid}</TableCell>
      <TableCell className="whitespace-nowrap tabular-nums max-sm:hidden" title={dateTime(u.start_ts)}>
        {u.status !== 'Complete' ? (
          t('parts.now')
        ) : (
          <>
            {clock(u.start_ts).slice(0, 5)}
            <span className="text-muted-foreground"> · {ago(u.start_ts, Math.max(now, u.start_ts))}</span>
          </>
        )}
      </TableCell>
    </TableRow>
  );
}
