/**
 * Every workflow's schedules, the Workflows page's Schedules tab: the
 * search, All / On / Paused with their counts and the order (next, last, name) over one table in a card. Each row says
 * what runs (its name, a link to its workflow's Triggers tab), when in words, the next run, how its last run went, and
 * its switch (on or paused). After the table, what every schedule comes to: the next 24 hours across them beside the
 * week ahead (when its days differ). Search, filter and order live in the address (q, kind, sort).
 */
import { useEffect, useRef } from 'react';
import { nextRuns, type Schedule } from '@vigil/shared';
import { Button } from '@/etro/ui/button';
import { Card } from '@/etro/ui/card';
import { SearchInput } from '@/etro/ui/search-input';
import { SegmentedControl, SegmentedControlItem } from '@/etro/ui/segmented-control';
import { Switch } from '@/etro/ui/switch';
import { ToggleGroup, ToggleGroupItem } from '@/etro/ui/toggle-group';
import { toast } from '@/etro/ui/toast';
import { AlarmIcon, HistoryIcon, PlusIcon, SwapVerticalIcon, WorkflowIcon } from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import { read, write, errorText } from '../../lib/api';
import { onLive } from '../../lib/live';
import { A, go, setQuery, useQuery } from '../../lib/router';
import { ago, dateTime, tick } from '../../lib/format';
import { mayCreate, store, useListLevel, type UpdateItem } from '../../lib/store';
import { useValue } from '../../lib/signal';
import { useRead } from '../../lib/reads';
import { kindName } from '../../lib/kinds';
import { cronWords, withZone } from '../../lib/schedule-words';
import { readCron } from '../../lib/schedule-read';
import { countRuns } from '../../lib/schedule-count';
import { Section } from '../../components/page';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../../components/Table';
import { Empty } from '../../components/app-parts';
import { FaultNotice } from '../../components/FaultNotice';
import { MovingRows, RunMark } from '../../components/AutomateKit';
import { runState } from '../../lib/runs';
import { Countdown } from '../../components/RunParts';
import { fmt, t } from '../../i18n';

type Sort = 'next' | 'name' | 'last';
type Kind = 'all' | 'on' | 'off';
const hrefOf = (s: Schedule) => `/workflows/${s.target.id}?tab=triggers`;
const keyOf = (s: Schedule) => `${s.target.id}:${s.index}`;
const DAY = 86_400_000;
const isOn = (s: Schedule) => s.enabled && !s.schedule_error;
const zone = (s: Schedule) => s.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone;
const when = (s: Schedule) => (s.cron ? withZone(cronWords(s.cron), readCron(s.cron), zone(s), s.next_run ?? Date.now()) : s.schedule);

/** the card's own gutter on the table's first and last cells (5, and 4 on a phone), where Etro's table has 4 */
const FIRST = 'first:pl-5 max-sm:first:pl-4';
const LAST = 'last:pr-5 max-sm:last:pr-4';

/** "New schedule": a schedule is a workflow's trigger, so it opens New workflow with one chosen. */
export function NewSchedule() {
  if (!mayCreate('Workflow')) return null;
  return (
    <Button nativeButton={false} render={<A href="/workflows/new?trigger=schedule" />}>
      <PlusIcon aria-hidden="true" />
      {t('schedules.newSchedule')}
    </Button>
  );
}

export function SchedulesTab() {
  useValue(tick);
  const list = useRead(() => read('ListSchedules'), [], { fallback: [] });
  // each schedule's last run, for its outcome: the runs this page already knows (live), then Core's older ones
  const older = useRead(() => read('ListActivity', { operations: ['RunWorkflow'], limit: 200 }), [], { fallback: [] });
  const updates = useValue(store.updates);
  const level = useListLevel();
  const qp = useQuery();
  const q = qp.get('q') ?? '';
  const sort = (qp.get('sort') as Sort) || 'next';
  const kind = (qp.get('kind') as Kind) || 'all';
  const all = list.value ?? [];

  // schedules move when workflows change, and after each run: read again, once for a burst
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const soon = useRef<(ms?: number) => void>(() => {});
  soon.current = (ms = 400) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      list.refetch();
      older.refetch();
    }, ms);
  };
  useEffect(() => {
    const off = onLive((e) => {
      if (e.type === 'resource' && e.target.type === 'Workflow') soon.current();
    });
    return () => {
      off();
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  const lastRun = new Map<string, UpdateItem>();
  for (const u of [...updates, ...(older.value ?? [])]) {
    if (u.operation !== 'RunWorkflow') continue;
    const had = lastRun.get(u.target.id);
    if (!had || had.start_ts < u.start_ts) lastRun.set(u.target.id, u);
  }
  const it = q.trim().toLowerCase();
  const by: Record<Sort, (a: Schedule, b: Schedule) => number> = {
    next: (a, b) =>
      (a.enabled && a.next_run ? a.next_run : Infinity) - (b.enabled && b.next_run ? b.next_run : Infinity) || a.name.localeCompare(b.name),
    name: (a, b) => a.name.localeCompare(b.name),
    last: (a, b) => (b.last_run_at ?? 0) - (a.last_run_at ?? 0),
  };
  const rows = all
    .filter(
      (s) =>
        (kind === 'all' || (kind === 'on' ? isOn(s) : !isOn(s))) &&
        (!it || s.name.toLowerCase().includes(it) || s.schedule.toLowerCase().includes(it)),
    )
    .sort(by[sort]);
  const on = all.filter(isOn).length;

  const toggle = async (s: Schedule, v: boolean) => {
    list.mutate((xs) => xs?.map((x) => (keyOf(x) === keyOf(s) ? { ...x, enabled: v, next_run: v ? x.next_run : undefined } : x)));
    try {
      // one schedule of the workflow's: the others stay as they are (turning one on turns its workflow's schedules on)
      const w = await read('GetWorkflow', {
        workflow: s.target.id,
      });
      // the row says which of its schedules by its place: one that is another by now is not touched
      const now = w.config.schedules[s.index];
      if (now?.schedule.trim() !== s.schedule.trim() || now.format !== s.format) throw new Error(t('schedules.changedMeanwhile'));
      const schedules = w.config.schedules.map((x, i) => (i === s.index ? { ...x, enabled: v } : x));
      await write('UpdateWorkflow', {
        workflow: s.target.id,
        config: { schedules, ...(v && !w.config.schedules_enabled ? { schedules_enabled: true } : {}) },
      });
      soon.current(150);
    } catch (e) {
      toast.error(t('schedules.nameDidNotChange', { name: s.name }), { description: errorText(e) });
      list.refetch();
    }
  };

  if (list.fault && !all.length) return <FaultNotice of={list} />;
  if (!all.length)
    return list.loading ? (
      <p role="status" className="text-ui text-muted-foreground">
        {t('schedules.readingTheSchedules')}
      </p>
    ) : (
      <Empty
        scene="workflows"
        title={t('schedules.nothingOnAScheduleYet')}
        line={t('workflow.giveAWorkflowASchedule')}
        action={<NewSchedule />}
        className="rounded-xl border border-border bg-card"
      />
    );
  return (
    <div className="grid gap-5">
      <div className="grid gap-3" data-page-part="1">
        <div className="flex flex-wrap items-center gap-2" data-filter-bar="">
          <SearchInput
            size="sm"
            shortcut={null}
            className="min-w-0 grow basis-48 sm:max-w-64"
            aria-label={t('schedules.searchSchedules')}
            placeholder={`${t('schedules.searchSchedules')}…`}
            value={q}
            onValueChange={(v) => setQuery({ q: v || null })}
          />
          {q ? (
            <span className="text-ui text-muted-foreground tabular-nums" role="status">
              {t('count.schedule', { n: rows.length })}
            </span>
          ) : null}
          <SegmentedControl
            size="sm"
            aria-label={t('schedules.show')}
            value={kind}
            onValueChange={(v) => setQuery({ kind: v === 'all' ? null : (v as string) })}
          >
            <SegmentedControlItem value="all">
              {t('schedules.everyOne')}
              <span className="text-muted-foreground tabular-nums">{all.length}</span>
            </SegmentedControlItem>
            <SegmentedControlItem value="on">
              {t('schedules.on')}
              <span className="text-muted-foreground tabular-nums">{on}</span>
            </SegmentedControlItem>
            {all.length - on || kind === 'off' ? (
              <SegmentedControlItem value="off">
                {t('schedules.paused')}
                <span className="text-muted-foreground tabular-nums">{all.length - on}</span>
              </SegmentedControlItem>
            ) : null}
          </SegmentedControl>
          <span className="ms-auto flex items-center gap-2">
            <span className="inline-flex items-center gap-1.5 text-ui text-muted-foreground">
              <SwapVerticalIcon aria-hidden="true" className="size-4" />
              <span className="max-sm:sr-only">{t('schedules.sortBy')}</span>
            </span>
            <ToggleGroup
              aria-label={t('schedules.sortBy')}
              value={[sort]}
              onValueChange={(v) => v.length && setQuery({ sort: v[v.length - 1] === 'next' ? null : v[v.length - 1] })}
              size="sm"
            >
              <ToggleGroupItem value="next">
                <AlarmIcon aria-hidden="true" />
                {t('schedules.next')}
              </ToggleGroupItem>
              <ToggleGroupItem value="last">
                <HistoryIcon aria-hidden="true" />
                {t('schedules.last')}
              </ToggleGroupItem>
              <ToggleGroupItem value="name">{t('schedules.name')}</ToggleGroupItem>
            </ToggleGroup>
          </span>
        </div>
        <Card className="gap-0 overflow-hidden py-0">
          {rows.length ? (
            <>
              {/* Etro's table, inside this card (the card is its edge and its ground). On a phone a row is its name
                  with when it runs under it, its next run and its switch */}
              <Table caption={t('schedules.schedules')} containerClassName="rounded-none border-0" className="md:min-w-[44rem]">
                <TableHeader>
                  <TableRow>
                    <TableHead className={FIRST}>{t('schedules.whatRuns')}</TableHead>
                    <TableHead className="max-sm:hidden">{t('schedules.when')}</TableHead>
                    <TableHead>{t('schedules.nextRun')}</TableHead>
                    <TableHead className="max-md:hidden">{t('schedules.lastOutcome')}</TableHead>
                    <TableHead className={LAST}>
                      <span className="sr-only">{t('schedules.on')}</span>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((s) => {
                    const u = lastRun.get(s.target.id);
                    return (
                      <TableRow
                        key={keyOf(s)}
                        data-key={keyOf(s)}
                        data-morph-key={s.index === 0 ? s.target.id : undefined}
                        onClick={(e) => {
                          if ((e.target as HTMLElement).closest('a, button, [role=switch], input')) return;
                          go(hrefOf(s), { from: e.currentTarget });
                        }}
                        className={cn('cursor-pointer', !isOn(s) && 'text-muted-foreground')}
                      >
                        <TableCell className={cn('py-2.5', FIRST)}>
                          <span className="flex min-w-0 items-center gap-3">
                            <span
                              aria-hidden="true"
                              className={cn(
                                'grid size-8 shrink-0 place-items-center rounded-md max-sm:hidden',
                                s.schedule_error ? 'bg-warning/15 text-warning-text' : 'bg-muted text-muted-foreground',
                              )}
                            >
                              <WorkflowIcon className="size-4" />
                            </span>
                            <span className="grid min-w-0">
                              <A href={hrefOf(s)} className="truncate font-medium text-foreground underline-offset-4 hover:underline">
                                {s.name}
                              </A>
                              <span className="truncate text-meta text-muted-foreground max-sm:hidden">
                                {s.index > 0 ? t('workflow.scheduleN', { n: s.index + 1 }) : kindName(s.target.type)}
                              </span>
                              <span className={cn('text-meta sm:hidden', s.schedule_error ? 'text-warning-text' : 'text-muted-foreground')}>
                                {s.schedule_error ?? when(s)}
                              </span>
                            </span>
                          </span>
                        </TableCell>
                        <TableCell className="py-2.5 max-sm:hidden">
                          {s.schedule_error ? <span className="text-warning-text">{s.schedule_error}</span> : when(s)}
                        </TableCell>
                        <TableCell className="py-2.5 whitespace-nowrap">
                          {isOn(s) && s.next_run ? (
                            <Countdown to={s.next_run} className="text-foreground" />
                          ) : (
                            <span className="text-muted-foreground">{s.schedule_error ? t('schedules.never') : t('schedules.paused')}</span>
                          )}
                        </TableCell>
                        <TableCell className="py-2.5 max-md:hidden">
                          {u ? (
                            <span className="flex items-center gap-2">
                              <RunMark u={u} size="sm" />
                              <span className="grid">
                                <span className="text-foreground">{t(`state.${runState(u)}`)}</span>
                                <span className="text-meta text-muted-foreground tabular-nums" title={dateTime(u.start_ts)}>
                                  {u.status !== 'Complete' ? t('parts.now') : ago(u.start_ts)}
                                </span>
                              </span>
                            </span>
                          ) : (
                            <span className="text-muted-foreground">
                              {s.last_run_at ? t('schedules.ranAgo', { ago: ago(s.last_run_at) }) : t('schedules.neverRan')}
                            </span>
                          )}
                        </TableCell>
                        <TableCell className={cn('py-2.5 text-right', LAST)}>
                          {level('Workflow', s.target.id) === 'Manage' ? (
                            <Switch
                              checked={s.enabled}
                              onCheckedChange={(v) => void toggle(s, v)}
                              aria-label={t('schedules.nameRunsOnItsSchedule', { name: s.name })}
                              disabled={!!s.schedule_error}
                            />
                          ) : (
                            <span className="text-muted-foreground">{s.enabled ? t('schedules.on') : t('schedules.paused')}</span>
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </>
          ) : (
            <p className="flex flex-wrap items-center gap-2 px-5 py-4 text-ui text-muted-foreground">
              {q ? `${t('schedules.nothingMatches')} “${q}”.` : `${t('schedules.nothingMatches')}.`}
              <Button variant="ghost" size="xs" onClick={() => setQuery({ q: null, kind: null })}>
                {t('schedules.showEverySchedule')}
              </Button>
            </p>
          )}
          <div className="border-t border-border px-5 py-2.5 text-meta text-muted-foreground tabular-nums">
            {t('count.schedule', { n: all.length })}
          </div>
        </Card>
      </div>
      <Summary all={all} />
    </div>
  );
}

/** What every schedule comes to, after the list: the next 24 hours across them, in order, then the week ahead. */
function Summary({ all }: { all: Schedule[] }) {
  useValue(tick);
  const now = Date.now();
  const end = now + DAY;
  const day: { s: Schedule; at: number }[] = [];
  for (const s of all.filter(isOn)) {
    const n = nextRuns(s.format, s.schedule, zone(s), 24);
    // a few of each, so a schedule every few minutes does not crowd out the rest
    for (const r of (n.runs ?? []).slice(0, 4)) if (r.getTime() <= end) day.push({ s, at: r.getTime() });
  }
  day.sort((a, b) => a.at - b.at).splice(12);
  // the list is cut; what it is a list of is counted whole
  const running = all.filter((s) => isOn(s) && !!s.cron);
  const inDay = running.reduce((n, s) => n + countRuns(s.cron!, zone(s), [{ from: now, to: end }])[0]!, 0);
  // the week ahead: each of the next seven days, how many runs and which schedules run then
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const days = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(start);
    d.setDate(start.getDate() + i);
    return {
      start: d.getTime(),
      label: i === 0 ? t('schedules.today') : i === 1 ? t('schedules.tomorrow') : fmt().weekday(d.getTime()),
      n: 0,
      names: new Map<string, number>(),
    };
  });
  const weekEnd = new Date(start);
  weekEnd.setDate(start.getDate() + 7);
  const stretches = days.map((d, i) => ({ from: Math.max(now, d.start), to: days[i + 1]?.start ?? weekEnd.getTime() }));
  for (const s of running)
    countRuns(s.cron!, zone(s), stretches).forEach((n, i) => {
      if (!n) return;
      const d = days[i]!;
      d.n += n;
      d.names.set(s.name, (d.names.get(s.name) ?? 0) + n);
    });
  // a week of days alike (the same runs every day after today) says nothing the next 24 hours do not
  const sig = (d: { n: number; names: Map<string, number> }) => `${d.n}|${[...d.names.entries()].sort().join(',')}`;
  const rest = days.slice(1);
  const sameEveryDay = rest.length > 0 && rest.every((d) => sig(d) === sig(rest[0]!));
  const hm = (ts: number) => fmt().zoned(ts, { weekday: new Date(ts).getDate() !== new Date().getDate() });
  const next24 = (
    <Section
      title={
        <span className="inline-flex flex-wrap items-baseline gap-x-2">
          {t('schedules.theNext24Hours')}
          <span className="text-ui font-normal text-muted-foreground">
            {day.length
              ? inDay > day.length
                ? t('schedules.firstOfRuns', { n: inDay, shown: day.length })
                : t('count.run', { n: day.length })
              : all.some(isOn)
                ? t('schedules.nothingRunsEveryScheduleOn')
                : t('schedules.nothingRunsEveryScheduleIs')}
          </span>
        </span>
      }
      flush
    >
      {day.length ? (
        <MovingRows className="py-1">
          {day.map((x) => (
            <A
              key={`${keyOf(x.s)}:${x.at}`}
              href={hrefOf(x.s)}
              morph={false}
              className="flex min-w-0 items-center gap-3 px-4 py-2 text-ui hover:bg-accent focus-visible:focus-ring"
            >
              <span aria-hidden="true" className="grid size-7 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
                <WorkflowIcon className="size-3.5" />
              </span>
              <span className="grid min-w-0 flex-1">
                <span className="flex min-w-0 items-baseline gap-2">
                  <span className="shrink-0 font-medium text-foreground tabular-nums">{hm(x.at)}</span>
                  <span className="truncate text-foreground">{x.s.name}</span>
                </span>
                <span className="truncate text-meta text-muted-foreground">{when(x.s)}</span>
              </span>
            </A>
          ))}
        </MovingRows>
      ) : null}
    </Section>
  );
  if (sameEveryDay) return <div className="grid gap-5 min-[1080px]:grid-cols-2">{next24}</div>;
  return (
    <div className="grid gap-5 min-[1080px]:grid-cols-2">
      {next24}
      <Section
        title={
          <span className="inline-flex flex-wrap items-baseline gap-x-2">
            {t('schedules.theWeekAhead')}
            <span className="text-ui font-normal text-muted-foreground">
              {t('schedules.tIn7Days', { t: t('count.run', { n: days.reduce((a, d) => a + d.n, 0) }) })}
            </span>
          </span>
        }
        flush
      >
        <MovingRows className="py-1">
          {days.map((d) => (
            <div key={d.start} className="flex min-w-0 items-start gap-3 px-4 py-2 text-ui">
              <span className="min-w-7 shrink-0 text-right font-medium text-foreground tabular-nums">{fmt().int(d.n)}</span>
              <span className="grid min-w-0">
                <span className="text-foreground">{d.label}</span>
                <span className="truncate text-meta text-muted-foreground">
                  {d.n
                    ? [...d.names.entries()]
                        .sort((a, b) => b[1] - a[1])
                        .map(([n, k]) => (k > 1 ? `${n} ×${fmt().int(k)}` : n))
                        .join(', ')
                    : t('schedules.nothingRuns')}
                </span>
              </span>
            </div>
          ))}
        </MovingRows>
      </Section>
    </div>
  );
}
