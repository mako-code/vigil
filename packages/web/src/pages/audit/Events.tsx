/**
 * The audit log's Events tab: who signed in and who did not, who saw a secret, who changed who may do what, newest
 * first, as a table of 32 px rows (time, who, what happened, whom or what, how it ended, from where). Filters by time,
 * kind, outcome and a search; older events load as you ask. A row opens the whole event in a sheet: every field, its
 * hash, the run it belongs to.
 *
 * The log is a timeline that never moves under its reader: new events that match the
 * filters are asked for every 10 seconds; at the top, untouched, they arrive directly, and while the rows are scrolled,
 * pointed at or focused, or an event is open, they wait behind "N new events".
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AUDIT_GROUPS, type AuditEvent, type Run } from '@vigil/shared';
import { Button } from '@/etro/ui/button';
import { ButtonGroup } from '@/etro/ui/button-group';
import { CopyButton } from '@/etro/ui/copy-button';
import { DataTable, type DataTableColumn } from '@/etro/ui/data-table';
import { ScrollCue } from '@/components/Table';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/etro/ui/dropdown-menu';
import { SearchInput } from '@/etro/ui/search-input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/etro/ui/select';
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/etro/ui/sheet';
import { toast } from '@/etro/ui/toast';
import { StatusMark, type MarkStatus } from '@/etro/ui/status-mark';
import { useDebouncedValue } from '@/etro/hooks/use-debounced-value';
import { ArrowUpIcon, ChevronDownIcon, DownloadIcon, ExternalIcon, HistoryIcon, ShieldIcon, UserIcon } from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import { ApiError, execute, read, type ReadResult } from '../../lib/api';
import { pollVisible } from '../../lib/poll';
import { faultOf, type ReadFault } from '../../lib/reads';
import { A, query } from '../../lib/router';
import { ago, dateTime } from '../../lib/format';
import { kindName } from '../../lib/kinds';
import { Facts, Section, useShellApi } from '../../components/page';
import { FaultNotice } from '../../components/FaultNotice';
import { Empty } from '../../components/app-parts';
import {
  OUTCOMES,
  RANGES,
  RANGE_MS,
  actionWords,
  actorTypeWords,
  actorWords,
  detailWords,
  groupWords,
  outcomeWords,
  rangeWords,
  shortId,
  targetWords,
  viaWords,
  type Range,
} from './words';
import { fmt, matchingWords, t } from '../../i18n';

const PAGE = 200;
/** how often new events are asked for while the tab is open and the window is shown */
const POLL_MS = 10_000;
const ROW = 32;

export interface EventFilter {
  q: string;
  /** a kind (AUDIT_GROUPS), '' for every kind */
  group: string;
  /** success, failure or denied; '' for every outcome */
  outcome: string;
  range: Range;
}

/** The filters, starting where a link says (the Dashboard's Security card: ?group=auth&outcome=failure&range=day). */
export function useEventFilter() {
  return useState<EventFilter>(() => {
    const q = query();
    const pick = <T extends string>(k: string, from: readonly T[], or: T | '') => {
      const v = q.get(k) ?? '';
      return (from as readonly string[]).includes(v) ? (v as T) : or;
    };
    return {
      q: '',
      group: pick('group', AUDIT_GROUPS, ''),
      outcome: pick('outcome', OUTCOMES, ''),
      range: pick('range', RANGES, 'week') as Range,
    };
  });
}

/** ListAuditEvents' filter params for a filter (the time range from now) */
const ask = (f: EventFilter) => ({
  ...(f.q.trim() ? { q: f.q.trim(), q_actions: matchingWords('audit.action.', f.q) } : {}),
  ...(f.group ? { groups: [f.group] } : {}),
  ...(f.outcome ? { outcome: f.outcome } : {}),
  ...(RANGE_MS[f.range] ? { from: Date.now() - RANGE_MS[f.range] } : {}),
});

/** A run Core keeps short (an export, a sink's test): read until it ends, at most `tries` times 300 ms. */
export async function settledRun(run: Run, tries: number): Promise<Run> {
  let done = run;
  for (let i = 0; i < tries && done.status !== 'Complete'; i++) {
    await new Promise((r) => setTimeout(r, 300));
    done = await read('GetRun', { id: run.id });
  }
  return done;
}

// ------------------------------------------------------------------ export
/**
 * The header's Export: a file of the events in the time range shown, with the anchors that cover them (CSV, JSONL from
 * its menu). A side action, so outlined. The run names the file once it is done; the browser downloads it.
 */
export function ExportButton({ range, onDone }: { range: Range; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const run = async (format: 'csv' | 'jsonl') => {
    if (busy) return;
    setBusy(true);
    try {
      const from = RANGE_MS[range] ? Date.now() - RANGE_MS[range] : 0;
      const done = await settledRun(await execute('ExportAuditEvents', { from, to: Date.now(), format }), 100);
      const file = done.success ? (JSON.parse(done.other_data ?? '{}') as { file?: string; events?: number }) : {};
      if (!file.file) throw new Error(t('audit.theExportDidNotFinish'));
      const a = document.createElement('a');
      a.href = `/audit-export/${file.file}`;
      a.download = file.file;
      a.click();
      toast.success(t('audit.exported', { n: file.events ?? 0 }), { description: t('audit.theExportIsInTheLogToo') });
      onDone();
    } catch (e) {
      toast.error(t('audit.theExportDidNotFinish'), { description: e instanceof ApiError ? e.message : (e as Error).message });
    } finally {
      setBusy(false);
    }
  };
  return (
    <ButtonGroup>
      <Button variant="outline" working={busy} aria-busy={busy || undefined} onClick={() => void run('csv')}>
        <DownloadIcon aria-hidden="true" />
        {t('audit.exportCsv')}
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger
          disabled={busy}
          render={<Button variant="outline" size="icon" aria-label={t('audit.otherFormats')} title={t('audit.otherFormats')} />}
        >
          <ChevronDownIcon aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onClick={() => void run('jsonl')}>
            <DownloadIcon aria-hidden="true" />
            {t('audit.exportJsonl')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </ButtonGroup>
  );
}

// ------------------------------------------------------------------ the events
/**
 * The events the filter asks for, newest first: the first page, older pages as asked, and the new ones that wait while
 * the reader is busy with the rows (`hold`).
 */
function useEventLog(f: EventFilter, again: number, hold: boolean) {
  const [{ rows, waiting, more }, setLog] = useState<{ rows: AuditEvent[]; waiting: AuditEvent[]; more: boolean }>({
    rows: [],
    waiting: [],
    more: false,
  });
  const [busy, setBusy] = useState(true);
  const [fault, setFault] = useState<ReadFault>();
  const asked = useRef(0);
  const cursor = useRef<number | undefined>(undefined);
  const latest = useRef({ rows, f, busy, fault });
  latest.current = { rows, f, busy, fault };
  const load = async (older = false) => {
    const mine = ++asked.current;
    if (!older) cursor.current = undefined;
    setBusy(true);
    try {
      const before_seq = older ? latest.current.rows.at(-1)?.seq : undefined;
      const { events, head_seq, has_more } = await read('ListAuditEvents', { ...ask(latest.current.f), limit: PAGE, before_seq });
      if (mine !== asked.current) return;
      if (!older) cursor.current = head_seq;
      setLog((prev) =>
        older ? { ...prev, rows: [...prev.rows, ...events], more: has_more } : { rows: events, waiting: [], more: has_more },
      );
      setFault(undefined);
    } catch (e) {
      if (mine === asked.current) setFault(faultOf(e));
    } finally {
      if (mine === asked.current) setBusy(false);
    }
  };
  const key = JSON.stringify(f);
  useEffect(() => {
    void load();
    const stop = pollVisible(POLL_MS, async () => {
      const { busy, fault, f } = latest.current;
      if (busy || fault || cursor.current === undefined) return;
      const mine = asked.current;
      const filter = ask(f);
      // Bound the catch-up to the first response's head, even while events keep arriving.
      let head: number | undefined;
      try {
        do {
          const page: ReadResult<'ListAuditEvents'> = await read('ListAuditEvents', {
            ...filter,
            after_seq: cursor.current,
            before_seq: head === undefined ? undefined : head + 1,
            limit: PAGE,
          });
          if (mine !== asked.current) return;
          head ??= page.head_seq;
          const { events, has_more } = page;
          if (events.length) setLog((prev) => ({ ...prev, waiting: [...events, ...prev.waiting] }));
          cursor.current = has_more ? events[0]!.seq : head;
          if (!has_more) return;
        } while (!document.hidden);
      } catch {
        // Resume at the last successful page on the next tick.
      }
    });
    return () => {
      ++asked.current;
      stop();
    };
  }, [key, again]);
  const release = () => setLog((prev) => (prev.waiting.length ? { ...prev, rows: [...prev.waiting, ...prev.rows], waiting: [] } : prev));
  useEffect(() => {
    if (!hold && waiting.length) release();
  }, [hold, waiting.length]);
  return { rows, waiting, more, busy, fault, load, release };
}

/** each outcome as the mark Etro draws for it: a failure failed, a refusal wants the person, a success done */
const OUTCOME_MARK: Record<string, MarkStatus> = { failure: 'failed', denied: 'unhealthy', success: 'success' };

/** How an event ended: its state's mark and its word, as every state is shown (a refusal amber, a failure red). */
function Outcome({ outcome }: { outcome: string }) {
  const status = OUTCOME_MARK[outcome] ?? 'idle';
  const word = outcomeWords(outcome);
  return (
    <StatusMark status={status} labels={{ [status]: word }} showLabel size="sm" data-outcome={outcome} className="whitespace-nowrap" />
  );
}

/** A filter of the bar: a select that says its choice. */
function FilterSelect({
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
/** a select's value for "every" (a select's value is never empty) */
const EVERY = '*';

export function EventsTab({
  filter,
  onFilter,
  again,
  admin,
}: {
  filter: EventFilter;
  onFilter: (f: EventFilter) => void;
  /** bumped to read the log again (after an export, which is itself an event) */
  again: number;
  admin: boolean;
}) {
  // the search asks a moment after the last key; the selects at once
  const q = useDebouncedValue(filter.q, 250);
  const asked = useMemo(
    () => ({ q, group: filter.group, outcome: filter.outcome, range: filter.range }),
    [q, filter.group, filter.outcome, filter.range],
  );
  const [open, setOpen] = useState<AuditEvent | null>(null);
  // the reader is busy with the rows: scrolled down them, the table's top scrolled away, the pointer or the focus in
  // them, or an event open
  const [scrolled, setScrolled] = useState(false);
  const [away, setAway] = useState(false);
  // the pointer and the focus apart: the focus leaving the rows says nothing of where the pointer is
  const [pointed, setPointed] = useState(false);
  const [focused, setFocused] = useState(false);
  const log = useEventLog(asked, again, scrolled || away || pointed || focused || !!open);
  const top = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const scroller = useShellApi()?.scroller;
  useEffect(() => {
    const el = top.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    // away: the rows' top out of view above (scrolled past), not below
    const io = new IntersectionObserver(([e]) => setAway(!e!.isIntersecting && e!.boundingClientRect.top < (e!.rootBounds?.top ?? 0)));
    io.observe(el);
    return () => io.disconnect();
  }, []);
  /** the waiting events join, and the rows' top comes into view */
  const release = () => {
    log.release();
    // The button unmounts on activation. Its blur may never reach the wrapper,
    // leaving a previous row's focus latched after the reader moves away.
    setFocused(!!box.current?.contains(document.activeElement));
    setScrolled(false);
    box.current?.querySelector('[data-slot=table-container]')?.scrollTo({ top: 0 });
    if (away) scroller?.current?.scrollTo({ top: 0 });
  };
  const columns = useColumns(setOpen);

  const fault = { fault: log.fault, refetch: () => void log.load() };
  const set = (patch: Partial<EventFilter>) => onFilter({ ...filter, ...patch });
  const height = Math.max(4, Math.min(20, log.rows.length)) * ROW + ROW + 2;
  return (
    <div
      className="grid min-w-0 gap-3"
      // Reach the new-events button from the rows without losing it on the way.
      onPointerLeave={() => setPointed(false)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setFocused(false);
      }}
    >
      <div className="flex flex-wrap items-center gap-2" data-filter-bar="">
        <SearchInput
          size="sm"
          shortcut={null}
          // on a phone the line's width, the cards' edge under it (the filters wrap below); from sm, its own size
          className="min-w-0 grow basis-60 sm:max-w-80"
          aria-label={t('audit.findAnEvent')}
          placeholder={t('audit.findAnEvent')}
          value={filter.q}
          onValueChange={(v) => set({ q: String(v) })}
        />
        <FilterSelect
          label={t('audit.kind')}
          value={filter.group || EVERY}
          options={[
            { value: EVERY, label: t('audit.everyKind') },
            ...AUDIT_GROUPS.map((g) => ({ value: g as string, label: groupWords(g) })),
          ]}
          onChange={(v) => set({ group: v === EVERY ? '' : v })}
        />
        <FilterSelect
          label={t('audit.colOutcome')}
          value={filter.outcome || EVERY}
          options={[
            { value: EVERY, label: t('audit.everyOutcome') },
            ...OUTCOMES.map((o) => ({ value: o as string, label: outcomeWords(o) })),
          ]}
          onChange={(v) => set({ outcome: v === EVERY ? '' : v })}
        />
        <FilterSelect
          label={t('audit.time')}
          value={filter.range}
          options={RANGES.map((r) => ({ value: r as string, label: rangeWords(r) }))}
          onChange={(v) => set({ range: v as Range })}
        />
        <span className="ms-auto flex items-center gap-3">
          {/* the events that wait while the reader is busy with the rows: one press brings them in, at the top */}
          {log.waiting.length ? (
            <Button variant="secondary" size="sm" onClick={release} aria-live="polite">
              <ArrowUpIcon aria-hidden="true" />
              {t('audit.newEvents', { n: log.waiting.length })}
            </Button>
          ) : null}
          {/* how many are shown (Load older adds more), said again as a search narrows them */}
          {!log.fault && (log.rows.length || !log.busy) ? (
            <span className="text-ui text-muted-foreground tabular-nums" role="status">
              {t('count.event', { n: log.rows.length })}
            </span>
          ) : null}
        </span>
      </div>
      <div className="min-w-0">
        <div ref={top} aria-hidden="true" />
        {log.fault ? (
          <FaultNotice of={fault} />
        ) : !log.rows.length && !log.busy ? (
          <Section flush>
            <Empty icon={ShieldIcon} title={t('audit.nothingMatches')} line={t('audit.changeTheFilters')} />
          </Section>
        ) : (
          <div
            ref={box}
            aria-busy={log.busy || undefined}
            onScrollCapture={(e) => {
              const el = e.target as HTMLElement;
              if (el.dataset.slot === 'table-container') setScrolled(el.scrollTop > 8);
            }}
            onPointerEnter={(e) => e.pointerType === 'mouse' && setPointed(true)}
            onFocus={() => setFocused(true)}
            onClick={(e) => {
              // a press anywhere on a row opens its event, but not on its own controls or while text is chosen
              const el = e.target as HTMLElement;
              if (e.button !== 0 || el.closest('a, button, [role="menuitem"]') || window.getSelection()?.toString()) return;
              const id = el.closest<HTMLElement>('tr[data-row-id]')?.dataset.rowId;
              const ev = id ? log.rows.find((x) => x.id === id) : undefined;
              if (ev) setOpen(ev);
            }}
            className="min-w-0 [&_tbody_tr[data-row-id]]:cursor-pointer"
          >
            <ScrollCue>
              <DataTable<AuditEvent>
                caption={t('audit.auditLog')}
                columns={columns}
                data={log.rows}
                getRowId={(e) => e.id}
                getRowLabel={(e) => actionWords(e.action)}
                rowHeader="action"
                virtual={{ height, rowHeight: ROW }}
                stackBelow={640}
                loading={log.busy && !log.rows.length}
                search={false}
                columnsMenu={false}
                noun={[t('audit.eventNoun'), t('audit.eventsNoun')]}
                // the count is the bar's (in the person's language), and the rows scroll in their window: no pages
                className="[&>[data-slot=data-table-footer]]:hidden"
                foot={
                  log.more ? (
                    <div className="flex justify-center border-t border-border p-2">
                      <Button variant="outline" size="sm" working={log.busy} onClick={() => !log.busy && void log.load(true)}>
                        <HistoryIcon aria-hidden="true" />
                        {t('audit.loadOlder')}
                      </Button>
                    </div>
                  ) : undefined
                }
              />
            </ScrollCue>
          </div>
        )}
      </div>
      <EventSheet event={open} onClose={() => setOpen(null)} admin={admin} />
    </div>
  );
}

/** The table's columns: time, who, what happened (a button that opens the event), target, outcome, from where. */
function useColumns(open: (e: AuditEvent) => void) {
  const lang = t('audit.colWhat');
  return useMemo<DataTableColumn<AuditEvent>[]>(
    () => [
      {
        id: 'ts',
        header: t('audit.colTime'),
        enableSorting: false,
        meta: { width: 168 },
        cell: ({ row }) => (
          <span title={ago(row.original.ts)} className="font-mono text-meta text-muted-foreground tabular-nums">
            {dateTime(row.original.ts)}
          </span>
        ),
      },
      {
        id: 'actor',
        header: t('audit.colWho'),
        enableSorting: false,
        meta: { width: 200 },
        cell: ({ row }) => {
          const e = row.original;
          return (
            <span className="flex min-w-0 items-center gap-2">
              <span className={cn('truncate', !e.actor_name && 'text-muted-foreground')}>{actorWords(e)}</span>
              {e.actor_type === 'api_key' || e.actor_type === 'service' ? (
                <span className="shrink-0 rounded-sm border border-border px-1 text-meta text-muted-foreground">{t('audit.apiKey')}</span>
              ) : null}
            </span>
          );
        },
      },
      {
        id: 'action',
        header: t('audit.colWhat'),
        enableSorting: false,
        meta: { width: 280 },
        cell: ({ row }) => (
          // the event's stable name is in its record (a press opens it) and on hover, never in the row
          <button
            type="button"
            title={row.original.action}
            onClick={() => open(row.original)}
            className="max-w-full truncate text-left text-foreground outline-none hover:underline focus-visible:focus-ring"
          >
            {actionWords(row.original.action)}
          </button>
        ),
      },
      {
        id: 'target',
        header: t('audit.colTarget'),
        enableSorting: false,
        meta: { width: 200, hideBelow: 860 },
        cell: ({ row }) => {
          const e = row.original;
          const words = targetWords(e);
          return (
            <span
              title={e.target_type === 'Session' ? shortId(e) : undefined}
              className={cn(
                'block truncate',
                !e.target_name && e.target_id && e.target_type !== 'Session' && 'font-mono text-meta text-muted-foreground',
              )}
            >
              {words}
            </span>
          );
        },
      },
      {
        id: 'outcome',
        header: t('audit.colOutcome'),
        enableSorting: false,
        meta: { width: 132 },
        cell: ({ row }) => <Outcome outcome={row.original.outcome} />,
      },
      {
        id: 'ip',
        header: t('audit.colFrom'),
        enableSorting: false,
        meta: { width: 150, hideBelow: 1000 },
        cell: ({ row }) => <span className="font-mono text-meta text-muted-foreground">{row.original.ip}</span>,
      },
    ],
    // the headers follow the language
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [lang],
  );
}

// ------------------------------------------------------------------ one event
/** A value in mono with its copy button. */
function Mono({ value, shown, what }: { value: string; shown?: string; what: string }) {
  return (
    <span className="inline-flex min-w-0 max-w-full items-center gap-1">
      <code className="min-w-0 truncate font-mono text-meta" title={value}>
        {shown ?? value}
      </code>
      <CopyButton
        value={value}
        size="icon-sm"
        aria-label={t('parts.copyName', { name: what })}
        title={t('parts.copyName', { name: what })}
        copiedLabel={t('parts.copied')}
        failedLabel={t('login.copyFailed')}
      />
    </span>
  );
}
/** two words side by side, a dot between */
const dots = (...xs: (string | undefined)[]) => xs.filter(Boolean).join(' · ');

/** One event, whole, beside the table; it stays drawn while the sheet leaves. */
function EventSheet({ event, onClose, admin }: { event: AuditEvent | null; onClose: () => void; admin: boolean }) {
  const [last, setLast] = useState<AuditEvent | null>(event);
  if (event && event !== last) setLast(event);
  const e = event ?? last;
  const details = Object.entries(e?.details ?? {});
  const rows = (xs: [string, ReactNode][]) => xs.filter(([, v]) => v !== '' && v !== null && v !== undefined && v !== false);
  return (
    <Sheet open={!!event} onOpenChange={(o) => !o && onClose()}>
      <SheetContent side="right" className="w-[min(35rem,calc(100vw-3rem))]">
        {e ? (
          <>
            <SheetHeader>
              <SheetTitle className="text-heading">{actionWords(e.action)}</SheetTitle>
              <SheetDescription>{dateTime(e.ts)}</SheetDescription>
            </SheetHeader>
            <SheetBody className="grid content-start gap-6 pb-6">
              <Facts
                rows={rows([
                  [t('audit.event'), <Mono value={e.action} what={t('audit.event')} />],
                  [t('audit.colOutcome'), <Outcome outcome={e.outcome} />],
                  [t('audit.why'), e.reason_code && <code className="font-mono text-meta break-all">{e.reason_code}</code>],
                  [t('audit.colWho'), dots(actorWords(e), actorTypeWords(e.actor_type))],
                  [t('audit.signedInWith'), e.credential && <Mono value={e.credential} what={t('audit.signedInWith')} />],
                  [t('audit.colTarget'), (e.target_name || e.target_id) && dots(targetWords(e), kindName(e.target_type))],
                  [t('audit.colFrom'), e.ip && <Mono value={e.ip} what={t('audit.colFrom')} />],
                  [t('audit.came'), e.via && viaWords(e.via)],
                  [t('audit.browser'), e.user_agent],
                ])}
              />
              {details.length ? (
                <section className="grid gap-3">
                  <h3 className="text-meta font-medium text-muted-foreground">{t('audit.details')}</h3>
                  <Facts rows={details.map(([k, v]) => [<span className="font-mono text-meta">{k}</span>, detailWords(k, v)])} />
                </section>
              ) : null}
              <section className="grid gap-3">
                <h3 className="text-meta font-medium text-muted-foreground">{t('audit.inTheChain')}</h3>
                <Facts
                  rows={[
                    [t('audit.number'), <span className="tabular-nums">{fmt().number(e.seq)}</span>],
                    [t('audit.hash'), <Mono value={e.hash} shown={`${e.hash.slice(0, 20)}…`} what={t('audit.hash')} />],
                    [
                      t('audit.hashBefore'),
                      <Mono value={e.prev_hash} shown={`${e.prev_hash.slice(0, 20)}…`} what={t('audit.hashBefore')} />,
                    ],
                  ]}
                />
              </section>
              {admin && (e.run_id || (e.target_type === 'User' && e.target_id)) ? (
                <div className="flex flex-wrap gap-2">
                  {e.run_id ? (
                    <Button variant="outline" size="sm" nativeButton={false} render={<A href={`/activity/${e.run_id}`} morph={false} />}>
                      <ExternalIcon aria-hidden="true" />
                      {t('audit.openTheRun')}
                    </Button>
                  ) : null}
                  {e.target_type === 'User' && e.target_id ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      nativeButton={false}
                      render={<A href={`/settings/users/${e.target_id}`} morph={false} />}
                    >
                      <UserIcon aria-hidden="true" />
                      {t('audit.openThePerson')}
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </SheetBody>
          </>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}
