/**
 * A resource's runs, and a run's log, the one form wherever a run is shown.
 *
 *   <RunBrowser history={history} title={t('…')} empty={t('…')} />   every run on a resource, newest first; the chosen
 *       run's log opens under its row (the latest until another is chosen; a press on the open run closes it). The
 *       choice is the address's (`?run=`; `run=none` with none open), so a reload or a link keeps it.
 *   <UpdateLog id={run.id} initial={run} />   a run's steps, live while it runs: each a head (its mark, its name, when
 *       it began, the command it ran, how long it took and how many lines) with its output under it, errors in red and
 *       warnings in amber. The output follows its foot while you are there. Finished steps fold to their head; the
 *       failed one stays open (every one, with `open`: a run whose output is the point).
 */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { Button } from '@/etro/ui/button';
import { StatusMark, type MarkStatus } from '@/etro/ui/status-mark';
import { ArrowUpIcon, ExternalIcon, ChevronRightIcon, BranchIcon, CommitIcon, TagIcon, UndoIcon, ShieldAlertIcon } from '@/etro/ui/icons';
import { parseAnsi, ansiClass } from '@/etro/lib/ansi';
import { cn } from '@/etro/lib/utils';
import type { TargetRuns } from '../lib/target-runs';
import type { UpdateItem } from '../lib/store';
import { useValue } from '../lib/signal';
import { A, setQuery, useQuery } from '../lib/router';
import { useRunDetail } from '../lib/run-detail';
import { FaultNotice } from './FaultNotice';
import { useHeldNew } from '../lib/held-new';
import { ago, clock, dateTime, duration, opWords, stageWords, tick } from '../lib/format';
import { runFailed, runOutcome, runState, type RunOutcome } from '../lib/runs';
import { ExecButton, failedWhy } from './run';
import { useAsk } from './AskFirst';
import { t, lower, has } from '../i18n';

type Ver = { major: number; minor: number; patch: number };
const verNone = (v?: Ver | null) => !v || (v.major === 0 && v.minor === 0 && v.patch === 0);
const verText = (v?: Ver | null) => (v ? `${v.major}.${v.minor}.${v.patch}` : '');

// ---------------------------------------------------------------- what a run says of itself (its other_data)

interface RolledBack {
  to: string;
  ok: boolean;
  by: 'core' | 'agent' | 'swarm';
  history_id?: string;
}
interface HeldUp {
  images: { image: string; service?: string; scan_id?: string; failed?: boolean; ids: string[]; counts: Record<string, number> }[];
  server_id: string;
  kind: 'update' | 'deploy';
  policy: { block_at: string; fixable_only: boolean; own: boolean };
}
const otherData = (u: { other_data?: string } | undefined) => {
  try {
    return JSON.parse(u?.other_data ?? '{}') as { rolled_back?: RolledBack; ref?: { kind: string; name: string }; scan_blocked?: HeldUp };
  } catch {
    return {};
  }
};
/** what a run that a scan held up says about it (undefined for any other run) */
export const heldUpOf = (u: { other_data?: string } | undefined): HeldUp | undefined => otherData(u).scan_blocked;

const chip = cn('inline-flex items-center gap-1 rounded-sm px-1 text-meta font-normal [&_svg]:size-3.5');

/** A tag, branch or exact commit a run deployed (beside its commit when known). */
function RefMark({ u }: { u: { other_data?: string } }) {
  const r = otherData(u).ref;
  if (!r) return null;
  const Icon = r.kind === 'tag' ? TagIcon : r.kind === 'commit' ? CommitIcon : BranchIcon;
  return (
    <span className={cn(chip, 'bg-muted font-mono text-muted-foreground')}>
      <Icon aria-hidden="true" />
      {r.kind === 'commit' ? r.name.slice(0, 7) : r.name}
    </span>
  );
}

/** A run that rolled back says so, beside its name: what it went back to, or that going back failed too. */
function RolledBackMark({ u }: { u: { other_data?: string } }) {
  const rb = otherData(u).rolled_back;
  if (!rb) return null;
  return (
    <span
      className={cn(chip, rb.ok ? 'bg-warning/15 text-warning-text' : 'bg-destructive/10 text-destructive-text')}
      title={rb.ok ? t('parts.rolledBackToTo', { to: rb.to }) : t('parts.theRollBackToTo', { to: rb.to })}
    >
      <UndoIcon aria-hidden="true" />
      {rb.ok ? t('parts.rolledBack') : t('parts.rollBackFailed')}
    </span>
  );
}

// ---------------------------------------------------------------- a run's mark and when

const RUN_MARK: Record<RunOutcome, MarkStatus> = { running: 'running', ok: 'success', cancelled: 'canceled', failed: 'failed' };

/** A run's mark: under way, went well, cancelled, failed (its word for readers). */
export function RunMark({ u, size }: { u: Pick<UpdateItem, 'status' | 'success' | 'cancelled'>; size?: 'sm' | 'default' }) {
  const out = runOutcome(u);
  const status = RUN_MARK[out];
  return <StatusMark status={status} labels={{ [status]: t(`state.${runState(u)}`) }} showLabel={false} size={size} />;
}

/** When a run started, quiet: "now" while it runs, else how long ago, the full date and time in its tooltip. */
export function RunWhen({ u }: { u: Pick<UpdateItem, 'status' | 'start_ts'> }) {
  useValue(tick);
  return (
    <span className="shrink-0 text-meta text-muted-foreground tabular-nums" title={dateTime(u.start_ts)}>
      {u.status !== 'Complete' ? t('parts.now') : ago(u.start_ts)}
    </span>
  );
}

// ---------------------------------------------------------------- the runs

/**
 * Deploy anyway: the held-up run again, its scan's verdict set aside once (Manage on the app; asks first). On a held-up
 * run's row here, and on the card that says a scan held an update up.
 */
export function DeployAnywayButton({
  id,
  update,
  images = [],
  size = 'xs',
}: {
  type?: 'App';
  id: string;
  update: string;
  images?: string[];
  size?: 'xs' | 'sm';
}) {
  const { ask, Asking } = useAsk();
  const what = images.length ? images.join(', ') : t('parts.theNewImage');
  return (
    <>
      <ExecButton
        name="DeployApp"
        params={{ app: id, anyway: update }}
        label={t('parts.deployAnyway')}
        icon={<ShieldAlertIcon aria-hidden="true" />}
        size={size}
        confirm={() =>
          ask({
            title: t('parts.deployWhatAnyway', { what }),
            body: t('parts.itsVulnerabilitiesStayAsThe'),
            confirm: t('parts.deployAnyway'),
          })
        }
      />
      <Asking />
    </>
  );
}

/** a run's name and when it started: what holds a new one back (lib/held-new) */
const RUN_ROW = { key: (u: UpdateItem) => u.id, ts: (u: UpdateItem) => u.start_ts };

/**
 * Every run on a resource as a list whose chosen run opens its log under its row. The latest is open until another is
 * chosen; a press on the open run closes it. Its page (`/activity/:id`) is a press away. `strip` takes a type's word
 * off its runs' names where the shorter name has words of its own ("RestartApp" → "Restart"); `canWrite` offers Deploy
 * anyway on a run a scan held up. New runs never
 * move the list under the reader (`useHeldNew`).
 */
export function RunBrowser(p: { history: TargetRuns; strip?: RegExp; empty: string; title: string; canWrite?: boolean }) {
  // the shorter name only where it has words of its own ("StopApp" on an app's page: "Stop"), else the run's own
  const words = (op: string) => {
    const short = p.strip ? op.replace(p.strip, '') : op;
    return short && short !== op && has(`op.${short}`) ? opWords(short) : opWords(op);
  };
  const took = (u: UpdateItem) =>
    !u.end_ts
      ? t('parts.stillRunning')
      : u.end_ts - u.start_ts < 1000 && /^(Create|Update|Rename|Delete|Copy|Write|Refresh)/.test(u.operation)
        ? ''
        : duration(u.end_ts - u.start_ts);
  const line = (u: UpdateItem) =>
    [
      u.version && !verNone(u.version) ? verText(u.version) : '',
      u.operator_name ?? '',
      took(u),
      runFailed(u) ? failedWhy(u) : u.cancelled ? lower(t('state.Cancelled')) : '',
    ]
      .filter(Boolean)
      .join(' · ');
  return (
    <RunList
      history={p.history}
      label={t('parts.runs')}
      title={p.title}
      words={(u) => words(u.operation)}
      line={line}
      empty={p.empty}
      canWrite={p.canWrite}
    />
  );
}

type RunListProps = {
  title: string;
  label: string;
  words: (u: UpdateItem) => string;
  line: (u: UpdateItem) => string;
} & ({ history: TargetRuns; empty: string; canWrite?: boolean } | { runs: UpdateItem[]; extra?: (u: UpdateItem) => ReactNode });

export function RunList(p: RunListProps) {
  const resource = 'history' in p;
  const older = resource ? p.history.older : undefined;
  const all = resource ? p.history.runs : p.runs;
  const held = useHeldNew(all, RUN_ROW);
  // what is drawn: every run but those waiting behind "N new runs"
  const list = held.shown;
  const asked = useQuery().get('run');
  const chosen = asked === 'none' ? undefined : (list.find((u) => u.id === asked) ?? list[0]);
  const choose = (id: string) => setQuery({ run: chosen?.id === id ? 'none' : id === list[0]?.id ? null : id });
  const failed = list.filter(runFailed).length;
  const panel = useId();
  const focusRun = useRef<string | null>(null);
  const rows = useRef<HTMLOListElement>(null);
  const focus = (id: string) => rows.current?.querySelector<HTMLButtonElement>(`[data-key="${CSS.escape(id)}"]`)?.focus();
  useLayoutEffect(() => {
    if (focusRun.current === chosen?.id) focus(chosen.id);
    focusRun.current = null;
  }, [chosen?.id]);
  const step = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    let next;
    switch (e.key) {
      case 'ArrowDown':
        next = list[index + 1];
        break;
      case 'ArrowUp':
        next = list[index - 1];
        break;
      case 'Home':
        next = list[0];
        break;
      case 'End':
        next = list.at(-1);
        break;
      default:
        return;
    }
    if (!next) return;
    e.preventDefault();
    if (next.id === chosen?.id) return focus(next.id);
    focusRun.current = next.id;
    choose(next.id);
  };
  const reading = !list.length && older?.value === undefined;
  const facts = list.length
    ? t('parts.runsNewestFirst', { runs: t('count.run', { n: list.length }), failed })
    : older?.fault
      ? undefined
      : reading
        ? undefined
        : t('parts.noneYet');
  return (
    <section
      data-slot={resource ? 'run-browser' : 'runs-view'}
      aria-label={p.label}
      className="min-w-0 rounded-xl border border-border bg-card text-card-foreground"
    >
      <header ref={held.top} className="flex min-h-12 flex-wrap items-baseline gap-x-3 gap-y-0.5 px-5 py-3">
        <h3 className="text-title">{p.title}</h3>
        {facts ? <span className="text-ui text-muted-foreground">{facts}</span> : null}
      </header>
      {/* the runs that wait: one press brings them in, and the list's top into view; it rides the top of the view while
          the list is scrolled (it takes no room of its own) */}
      {held.fresh.length ? (
        <div className="sticky top-2 z-10 flex h-0 justify-center overflow-visible">
          <Button variant="secondary" size="sm" className="shadow-float" onClick={held.release} aria-live="polite">
            <ArrowUpIcon aria-hidden="true" />
            {t('forms.newRuns', { n: held.fresh.length })}
          </Button>
        </div>
      ) : null}
      {/* the runs could not be read: said here, never "none yet" (the live ones still show) */}
      {older?.fault ? (
        <div className="px-4 py-3 text-ui">
          <FaultNotice of={older} inline />
        </div>
      ) : null}
      {reading ? (
        <p role="status" className="border-t border-border px-5 py-4 text-ui text-muted-foreground">
          {t('parts.readingItsRuns')}
        </p>
      ) : !list.length ? (
        older?.fault ? null : (
          <p className="border-t border-border px-5 py-4 text-ui text-muted-foreground">{resource ? p.empty : null}</p>
        )
      ) : (
        <ol ref={rows} aria-label={p.label} {...held.rows} className="grid border-t border-border">
          {list.map((u, index) => {
            const open = chosen?.id === u.id;
            const held = resource && p.canWrite && p.history.type === 'App' ? heldUpOf(u) : undefined;
            return (
              <li key={u.id} className="min-w-0 border-b border-border last:border-b-0">
                <button
                  type="button"
                  data-key={u.id}
                  data-out={runOutcome(u)}
                  aria-expanded={open}
                  aria-controls={open ? panel : undefined}
                  onKeyDown={(e) => step(e, index)}
                  onClick={() => choose(u.id)}
                  className={cn(
                    'etro-press flex w-full min-w-0 items-start gap-3 px-5 py-2.5 text-left outline-none [--etro-press-scale:0.995] focus-visible:focus-ring-inset',
                    'transition-colors duration-(--etro-dur-fade) ease-out hover:bg-accent',
                    open && 'bg-selected',
                  )}
                >
                  <span className="pt-0.5">
                    <RunMark u={u} />
                  </span>
                  <span className="grid min-w-0 flex-1 gap-0.5">
                    <span className="flex min-w-0 items-baseline gap-2">
                      <span className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 text-ui font-medium text-foreground">
                        {p.words(u)}
                        <RefMark u={u} />
                        <RolledBackMark u={u} />
                      </span>
                      <RunWhen u={u} />
                    </span>
                    <span className={cn('truncate text-meta', runFailed(u) ? 'text-destructive-text' : 'text-muted-foreground')}>
                      {p.line(u)}
                    </span>
                  </span>
                  <ChevronRightIcon
                    aria-hidden="true"
                    className={cn(
                      'mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform duration-(--etro-dur-morph) ease-morph reduced:transition-none',
                      open && 'rotate-90',
                    )}
                  />
                </button>
                {open ? (
                  <div
                    id={panel}
                    role="group"
                    aria-label={`${p.words(u)}, ${dateTime(u.start_ts)}`}
                    className={cn('grid px-5 pb-4', resource ? 'gap-2' : 'gap-3')}
                  >
                    <UpdateLog id={u.id} initial={u} before={resource ? undefined : p.extra} open={!resource} />
                    <div className="flex flex-wrap items-center justify-end gap-2">
                      {/* a run a scan held up: allowed once from here (Manage) */}
                      {held ? <DeployAnywayButton id={u.target.id} update={u.id} images={held.images.map((x) => x.image)} /> : null}
                      <Button variant="ghost" size="xs" render={<A href={`/activity/${u.id}`} morph={false} />} nativeButton={false}>
                        <ExternalIcon aria-hidden="true" />
                        {t('parts.openTheRun')}
                      </Button>
                    </div>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

// ---------------------------------------------------------------- a run's log

type Log = UpdateItem['logs'][number];

/** a line's tone, read from its words (never from the stream it came on): red for an error, amber for a warning */
const ERROR = /\b(fatal|panic|error|err|exception|failed|failure|traceback|denied|refused)\b/i;
const WARN = /\b(warn|warning|deprecated|deprecation)\b/i;
const toneOf = (line: string): 'error' | 'warn' | undefined => (ERROR.test(line) ? 'error' : WARN.test(line) ? 'warn' : undefined);
const TONE = { error: 'text-destructive-text', warn: 'text-warning-text' } as const;
const STEP_MARK = { working: 'running', done: 'success', failed: 'failed' } as const satisfies Record<string, MarkStatus>;

/** A line with its colour codes drawn (docker's and the build tools' own), in its tone when it has one. */
function LogLine({ text, tone }: { text: string; tone?: 'error' | 'warn' }) {
  const runs = useMemo(() => parseAnsi(text), [text]);
  return (
    <span className={cn('block min-h-5', tone && TONE[tone])}>
      {runs.length
        ? runs.map((r, i) => (
            <span key={i} className={tone ? undefined : ansiClass(r.style)}>
              {r.text}
            </span>
          ))
        : ' '}
    </span>
  );
}

function Step({ log, live, last, open }: { log: Log; live: boolean; last: boolean; open?: boolean }) {
  const state = live && !log.end_ts ? 'working' : log.success ? 'done' : 'failed';
  /** the step's lines: what it printed, then what it said on stderr (all red when the step failed) */
  const lines = useMemo(() => {
    const split = (text: string, err: boolean) =>
      text
        ? text
            .replace(/\n$/, '')
            .split('\n')
            .map((it) => ({ it, tone: toneOf(it) ?? (err && !log.success ? ('error' as const) : undefined) }))
        : [];
    return [...split(log.stdout, false), ...split(log.stderr, true)];
  }, [log.stdout, log.stderr, log.success]);
  const pre = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  // the output follows its foot while you are there
  useEffect(() => {
    if (pre.current && stick.current) pre.current.scrollTop = pre.current.scrollHeight;
  }, [lines.length]);
  const shouldOpen = !!open || state !== 'done' || (last && live);
  return (
    <details open={shouldOpen} data-state={state} className="group/step border-t border-border first:border-t-0">
      <summary
        className={cn(
          'flex min-h-8 cursor-pointer list-none items-center gap-2 px-3 py-1.5 font-sans text-ui outline-none focus-visible:focus-ring-inset [&::-webkit-details-marker]:hidden',
          'hover:bg-[color-mix(in_oklab,var(--background),var(--foreground)_4%)]',
          state === 'failed' && 'text-destructive-text',
        )}
      >
        <ChevronRightIcon
          aria-hidden="true"
          className={cn(
            'size-3.5 shrink-0 text-muted-foreground transition-transform duration-(--etro-dur-morph) ease-morph group-open/step:rotate-90 reduced:transition-none',
            !lines.length && 'invisible',
          )}
        />
        <StatusMark
          status={STEP_MARK[state]}
          size="sm"
          showLabel={false}
          labels={{
            [STEP_MARK[state]]: t(state === 'working' ? 'state.RunWorking' : state === 'done' ? 'state.RunDone' : 'state.RunFailed'),
          }}
        />
        <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
          {/* a write's one step is named by Core after its call (CreateNotificationChannel): said in words */}
          <span className="font-medium">{stageWords(log.stage)}</span>
          <span className="text-meta text-muted-foreground tabular-nums">{log.start_ts ? clock(log.start_ts) : ''}</span>
          {log.command ? <code className="min-w-0 truncate font-mono text-meta text-muted-foreground">{log.command}</code> : null}
        </span>
        <span className="flex shrink-0 items-baseline gap-2 text-meta text-muted-foreground tabular-nums">
          {log.end_ts ? duration(log.end_ts - log.start_ts) : state === 'working' ? t('parts.stillRunning') : ''}
          {lines.length ? <span>{lines.length === 1 ? t('parts.ine') : t('parts.linesLines', { lines: lines.length })}</span> : null}
        </span>
      </summary>
      {lines.length ? (
        <div
          ref={pre}
          onScroll={(e) => {
            const el = e.currentTarget;
            stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
          }}
          className="max-h-96 overflow-auto px-3 pt-0.5 pb-2 font-mono text-meta leading-5 break-words whitespace-pre-wrap text-foreground [overflow-wrap:anywhere] [scrollbar-width:thin]"
        >
          {lines.map((l, i) => (
            <LogLine key={i} text={l.it} tone={l.tone} />
          ))}
        </div>
      ) : null}
    </details>
  );
}

/** The run of an update by id, live while it runs. */
interface LogOptions {
  open?: boolean;
  hide?: (l: UpdateItem['logs'][number]) => boolean;
}

export function UpdateLog({
  id,
  initial,
  before,
  ...options
}: LogOptions & {
  id: string;
  initial?: UpdateItem;
  before?: (run: UpdateItem) => ReactNode;
}) {
  const { run, full } = useRunDetail(id);
  const current = run ?? initial;
  return (
    <>
      {current && before?.(current)}
      <RunLog run={current} missing={!!full.fault} {...options} />
    </>
  );
}

export function RunLog({ run: u, missing, open, hide }: LogOptions & { run?: UpdateItem; missing: boolean }) {
  let body: ReactNode;
  if (!u)
    body = missing ? (
      <p className="px-3 py-2 text-ui text-muted-foreground">{t('parts.thereIsNoRunWith')}</p>
    ) : (
      <p role="status" className="px-3 py-2 text-ui text-muted-foreground">
        {t('parts.readingTheRun')}
      </p>
    );
  else {
    const logs = hide ? u.logs.filter((l) => !hide!(l)) : u.logs;
    body = (
      <>
        {logs.map((l, i) => (
          <Step key={`${i}:${l.stage}`} log={l} live={u.status !== 'Complete'} last={i === u.logs.length - 1} open={open} />
        ))}
        {u.status !== 'Complete' && !u.logs.length ? (
          <div data-state="working" className="flex min-h-8 items-center gap-2 px-3 py-1.5 text-ui">
            <span className="size-3.5" />
            <StatusMark status="running" size="sm" showLabel={false} labels={{ running: t('state.RunWorking') }} />
            <span className="font-medium">{t('parts.starting')}</span>
          </div>
        ) : null}
      </>
    );
  }
  return (
    <div data-slot="update-log" className="min-w-0 overflow-hidden rounded-lg border border-border bg-background">
      {body}
    </div>
  );
}
