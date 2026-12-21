/**
 * The pieces a resource's pages share about its runs and its tabs, on Etro:
 *
 *   NameState    a row's name with its state beside it (never floated to the row's far end)
 *   RunRow       the one run row (a resource's last runs, a list's latest runs): its mark, what ran (and on what), who
 *                and how long under it, when quiet at its end; runLine its quiet line, RunWhen its time
 *   TabLink      a quiet link in a section's head that opens another tab of the page
 *   ChangeLink   "Change" in the head of a section that says how a thing is set up: opens its Settings (for someone who
 *                may change it)
 *
 * and for the build and automation pages (and a channel's or a secret's runs):
 *
 *   MovingRows   a side card's rows, divided by hairlines
 *   Problems     what is wrong with a thing now, first on its Overview and only when something is
 *   RunsView     a Runs tab's runs, the chosen one open under its row; RunsTab: the bars, then RunsView
 *
 * The empty card is components/app-parts `Empty`.
 */
import type { MouseEvent, ReactNode } from 'react';
import { buttonVariants } from '@/etro/ui/button';
import { HistoryIcon } from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import { store, type UpdateItem } from '../lib/store';
import type { Icon } from '../lib/icons';
import { A, setQuery } from '../lib/router';
import { useCanChange } from '../lib/access';
import { useValue } from '../lib/signal';
import { ago, duration, opWords, tick } from '../lib/format';
import { runFailed, runOutcome } from '../lib/runs';
import { runLine } from '../lib/run-words';
import { RunList, RunMark, RunWhen } from './RunBrowser';
import { failedWhy } from './run';
import { StateMark } from './StateMark';
import { Section } from './page';
import { Empty } from './app-parts';
import { AlertRow, RowTile, RunBars, runFacts } from './SidePanels';
import { Msg, t } from '../i18n';
import { levelRank } from '../lib/alerts';

export { RunMark };

/** A row's name with its state beside it. */
export function NameState({ name, state, type }: { name: ReactNode; state?: string; type?: string }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-2">
      <span className="min-w-0 truncate">{name}</span>
      {state ? <StateMark state={state} type={type} /> : null}
    </span>
  );
}

/** The one run row, a link to the run's page. `on`: the thing it ran on, when that is not the page's own. */
export function RunRow({ u, on, line, morph }: { u: UpdateItem; on?: string; line?: string; morph?: boolean }) {
  useValue(tick);
  const said = line ?? runLine(u);
  return (
    <A
      href={`/activity/${u.id}`}
      data-out={runOutcome(u)}
      data-morph-key={morph ? u.id : undefined}
      morph={morph ? undefined : false}
      className="flex min-w-0 items-center gap-3 px-4 py-2.5 text-ui hover:bg-accent focus-visible:focus-ring"
    >
      <RunMark u={u} />
      <span className="grid min-w-0 flex-1">
        <span className="truncate text-foreground">
          {on ? (
            <Msg
              k="parts.runOnName"
              values={{ opWords: opWords(u.operation), name: on, on: (inner) => <span className="text-muted-foreground">{inner}</span> }}
            />
          ) : (
            opWords(u.operation)
          )}
        </span>
        {said ? <span className="truncate text-meta text-muted-foreground">{said}</span> : null}
      </span>
      <RunWhen u={u} />
    </A>
  );
}

// ---------------------------------------------------------------- the build and automation pages' parts

/** A side card's rows, divided by hairlines. */
export function MovingRows(p: { children: ReactNode; className?: string }) {
  return <div className={cn('grid divide-y divide-border', p.className)}>{p.children}</div>;
}

/**
 * What is wrong with a thing now, first on its Overview and only when something is: its open alerts (`ids`: its own),
 * and its last run when that failed, unless an open alert of `alert`'s
 * type already says so. Each row opens what it is about. Nothing at all when nothing is wrong. `skip`: alert types the
 * page says itself (a blueprint's changes waiting are its plan); `what`: the run's name ("The last sync failed").
 */
export function Problems(p: { ids: string[]; last?: UpdateItem; alert?: string; what?: string; skip?: string[] }) {
  useValue(tick);
  const all = useValue(store.alerts);
  const alerts = all
    .filter((a) => p.ids.includes(a.target?.id) && !p.skip?.includes(a.type))
    .sort((x, y) => levelRank(x.level) - levelRank(y.level) || (y.ts ?? 0) - (x.ts ?? 0));
  const u = p.last;
  const failed = u && runFailed(u) && !alerts.some((a) => a.type === p.alert && p.ids.includes(a.target?.id)) ? u : undefined;
  const count = alerts.length + (failed ? 1 : 0);
  if (!count) return null;
  return (
    <Section
      title={
        <span className="inline-flex items-baseline gap-2">
          {t('parts.problems')}
          <span className="font-normal text-muted-foreground tabular-nums">{count}</span>
        </span>
      }
      actions={
        alerts.length ? (
          <A href="/alerts" morph={false} className={cn(buttonVariants({ variant: 'ghost', size: 'xs' }))}>
            {t('parts.allAlerts')}
          </A>
        ) : undefined
      }
      flush
    >
      <MovingRows className="py-1">
        {alerts.map((a) => (
          <AlertRow key={a.id} alert={a} here />
        ))}
        {failed ? (
          <A
            href={`/activity/${failed.id}`}
            morph={false}
            className="flex min-w-0 items-start gap-3 px-4 py-2.5 text-ui hover:bg-accent focus-visible:focus-ring"
          >
            <RunMark u={failed} />
            <span className="grid min-w-0 flex-1 gap-0.5">
              <span className="text-foreground">{p.what ? t('parts.whatFailed', { what: p.what }) : t('parts.theLastRunFailed')}</span>
              <span className="text-meta text-muted-foreground">
                {[
                  ago(failed.start_ts),
                  failed.operator_name ? t('parts.runByOperatorName', { operator_name: failed.operator_name }) : '',
                  t('parts.itsLogSaysWhatWent'),
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            </span>
          </A>
        ) : null}
      </MovingRows>
    </Section>
  );
}

/** One way a run starts (by hand, a schedule, a push), on or off: said under an empty Runs tab. */
interface RunWay {
  icon: Icon;
  what: string;
  line: string;
  on?: boolean;
}

export interface RunsViewProps {
  runs: UpdateItem[];
  /** said with no run yet */
  empty: ReactNode;
  /** the card's title (Every run) */
  title?: string;
  /** a run's name ("Build 0.0.6"); its operation's words by default */
  words?: (u: UpdateItem) => string;
  /** more for a run's quiet second line */
  line?: (u: UpdateItem) => string;
  /** names the list */
  label: string;
  /** a run's own view, over its log when it is open (a workflow's steps) */
  extra?: (u: UpdateItem) => ReactNode;
  /** with no run yet: the button that starts the first, beside the words */
  start?: ReactNode;
  /** with no run yet: what starts a run, each on or off */
  ways?: RunWay[];
}

/** how long a run took, or that it still runs */
const took = (u: UpdateItem) => (u.end_ts ? duration(u.end_ts - u.start_ts) : t('parts.stillRunning'));

/** The ways a run starts, each on or off (an empty Runs tab says them under its start). */
function Ways({ ways }: { ways: RunWay[] }) {
  return (
    <Section
      title={
        <span className="inline-flex items-baseline gap-2">
          {t('parts.whatStartsARun')}
          <span className="text-ui font-normal text-muted-foreground">
            {t('parts.nOfMOn', { n: ways.filter((w) => w.on !== false).length, m: ways.length })}
          </span>
        </span>
      }
      flush
    >
      <MovingRows className="py-1">
        {ways.map((w) => (
          <div key={w.what} data-off={w.on === false ? '' : undefined} className="flex min-w-0 items-start gap-3 px-4 py-2.5 text-ui">
            <RowTile icon={w.icon} />
            <span className="grid min-w-0 flex-1 gap-0.5">
              <span className={w.on === false ? 'text-muted-foreground' : 'text-foreground'}>{w.what}</span>
              <span className="text-meta text-muted-foreground">{w.line}</span>
            </span>
          </div>
        ))}
      </MovingRows>
    </Section>
  );
}

/**
 * A Runs tab's runs: every run, newest first, the chosen one open under its row with its own view (`extra`) and its
 * steps, and a way to its page. The chosen run is the address's (`?run=`; `run=none` with none open): the newest is open
 * until another is pressed; a press on the open one closes it; ↑↓ move between runs. New runs wait behind "N new runs"
 * while the list is read. With no run yet: what a run is, `start` and `ways`.
 */
export function RunsView(p: RunsViewProps) {
  if (!p.runs.length)
    return (
      <div className="grid gap-5">
        <Empty
          icon={HistoryIcon}
          title={t('parts.noRunsYet')}
          line={p.empty}
          action={p.start}
          className="rounded-xl border border-border bg-card"
        />
        {p.ways?.length ? <Ways ways={p.ways} /> : null}
      </div>
    );
  return (
    <RunList
      runs={p.runs}
      label={p.label}
      title={p.title ?? t('parts.everyRun')}
      words={p.words ?? ((u) => opWords(u.operation))}
      line={(u) =>
        [u.operator_name ?? u.operator, took(u), runFailed(u) ? failedWhy(u) : u.cancelled ? t('state.Cancelled') : '', p.line?.(u)]
          .filter(Boolean)
          .join(' · ')
      }
      extra={p.extra}
    />
  );
}

/** A Runs tab: how its runs go (the last runs as bars, the figures in words in its head), then RunsView. */
export function RunsTab(p: RunsViewProps & { bars?: string }) {
  return (
    <div className="grid gap-5">
      {p.runs.length ? (
        <Section
          title={
            <span className="inline-flex min-w-0 flex-wrap items-baseline gap-x-2">
              {p.bars ?? t('parts.howItsRunsGo')}
              <span className="text-ui font-normal text-muted-foreground">{runFacts(p.runs)}</span>
            </span>
          }
        >
          <RunBars runs={p.runs} label={t('parts.labelTheLastRuns', { label: p.label })} words={p.words} />
        </Section>
      ) : null}
      <RunsView {...p} />
    </div>
  );
}

/** A quiet link in a section's head that opens another tab of this page. */
export function TabLink({ tab, children, onTab }: { tab: string; children: ReactNode; onTab?: (it: string) => void }) {
  return (
    <A
      href={`?tab=${tab}`}
      morph={false}
      className={cn(buttonVariants({ variant: 'ghost', size: 'xs' }))}
      onClick={(e: MouseEvent) => {
        e.preventDefault();
        if (onTab) onTab(tab);
        else setQuery({ tab });
      }}
    >
      {children}
    </A>
  );
}

/**
 * "Change" in the head of a section that says how a thing is set up: it opens the tab where that is changed. Drawn only
 * for someone who may change it: with View alone the tab is read-only, and a "Change" there would promise what it
 * cannot do.
 */
export function ChangeLink({ tab, onTab }: { tab?: string; onTab?: (it: string) => void }) {
  const canChange = useCanChange();
  if (!canChange) return null;
  return (
    <TabLink tab={tab ?? 'settings'} onTab={onTab}>
      {t('parts.change')}
    </TabLink>
  );
}

/** A section's title with its facts beside it, quieter. */
export function Titled({ title, facts }: { title: ReactNode; facts?: ReactNode }) {
  return (
    <span className="inline-flex min-w-0 flex-wrap items-baseline gap-x-2">
      {title}
      {facts !== undefined ? <span className="text-ui font-normal text-muted-foreground">{facts}</span> : null}
    </span>
  );
}
