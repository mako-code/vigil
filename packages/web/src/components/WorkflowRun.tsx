/**
 * A workflow's run, step by step (its Runs tab, the run page): each step with its mark, its words, how long it took;
 * the one running is lit; a press opens its own log under its row (a call's own run, or what a script or a checkout
 * printed); a group's steps under it. Core keeps the steps on the run (`other_data.workflow`), live while it runs.
 *
 *   <WorkflowRun id={run.id} />
 *   sayLabel('DeployApp web')   Core's words for an unnamed step, as the UI says the call: "Deploy web"
 *   runSteps(run)               the steps Core keeps on a run (the Overview's last run, matched to the steps)
 */
import { useState } from 'react';
import { StatusMark, type MarkStatus } from '@/etro/ui/status-mark';
import { Button } from '@/etro/ui/button';
import { ChevronDownIcon, ExternalIcon } from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import type { UpdateItem } from '../lib/store';
import { useRunDetail } from '../lib/run-detail';
import { A } from '../lib/router';
import { EXEC_META } from '../lib/kinds';
import { num, opWords } from '../lib/format';
import { saidOr } from '../lib/alert-said';
import { UpdateLog } from './RunBrowser';
import { t } from '../i18n';

/** A step of a run as Core keeps it: its place (`key`, "2" or "2.1"), its words, how it went, its own run or log. */
export interface RunStep {
  key: string;
  kind: 'call' | 'script' | 'checkout' | 'parallel';
  label: string;
  status: 'pending' | 'running' | 'ok' | 'failed' | 'skipped' | 'cancelled' | 'notrun';
  continued?: boolean;
  ms?: number;
  run_id?: string;
  error?: string;
  error_said?: { code: string; params?: Record<string, unknown> };
  children?: RunStep[];
}

/** the steps Core keeps on a run (none for a run of something else, or one not read yet) */
export function runSteps(u: Pick<UpdateItem, 'other_data'> | undefined): RunStep[] {
  try {
    return JSON.parse(u?.other_data ?? '{}').workflow?.steps ?? [];
  } catch {
    return [];
  }
}

/** a step's status as Etro's mark draws it */
const STEP_MARK: Record<RunStep['status'], MarkStatus> = {
  pending: 'queued',
  running: 'running',
  ok: 'success',
  failed: 'failed',
  skipped: 'skipped',
  cancelled: 'canceled',
  notrun: 'skipped',
};

/** a step's status in words ("Succeeded", "Failed, continued") */
export function stepStatusWord(s: Pick<RunStep, 'status' | 'continued'>): string {
  if (s.status === 'failed' && s.continued) return t('workflow.failedWentOn');
  return {
    pending: t('workflow.stWaiting'),
    running: t('workflow.stRunning'),
    ok: t('workflow.stWentWell'),
    failed: t('workflow.stFailed'),
    skipped: t('workflow.stOff'),
    cancelled: t('workflow.stCancelled'),
    notrun: t('workflow.stNotRun'),
  }[s.status];
}

/** a step's time: "300 ms", "1.2 s" */
export const stepTime = (ms?: number) => (ms === undefined ? '' : ms < 1000 ? `${num(ms)} ms` : `${num(ms / 1000, { min: 1, max: 1 })} s`);

/** A step's mark, with its status as its word for readers. */
export function StepMark({ s }: { s: Pick<RunStep, 'status' | 'continued'> }) {
  const m = STEP_MARK[s.status];
  return <StatusMark status={m} size="sm" labels={{ [m]: stepStatusWord(s) }} />;
}

/** Core's words for an unnamed step ("DeployApp web") as the UI says the call ("Deploy web"). */
export const sayLabel = (label: string): string => {
  const [first, ...rest] = label.split(' ');
  return first && EXEC_META[first] ? [opWords(first), ...rest].join(' ') : label;
};

const anyError = (xs: RunStep[]): boolean => xs.some((s) => !!s.error || anyError(s.children ?? []));

/** A script's or a checkout's lines, as it printed them: what went to stderr in the failure colour when it failed. */
function StepLog({ logs }: { logs: UpdateItem['logs'] }) {
  if (!logs.length) return <p className="px-3 py-2 text-ui text-muted-foreground">{t('workflow.printedNothing')}</p>;
  return (
    <div
      role="log"
      className="max-h-96 overflow-auto rounded-lg border border-border bg-background px-3 py-2 font-mono text-meta leading-5 break-words whitespace-pre-wrap [overflow-wrap:anywhere]"
    >
      {logs.map((l, i) => (
        <div key={i}>
          {l.stdout ? <div className="text-foreground">{l.stdout}</div> : null}
          {l.stderr ? <div className={l.success ? 'text-muted-foreground' : 'text-destructive-text'}>{l.stderr}</div> : null}
        </div>
      ))}
    </div>
  );
}

/** One step of the run: its head (a press opens its log when it has one), its error, its group's steps under it. */
function StepRow({
  s,
  depth,
  u,
  open,
  onOpen,
}: {
  s: RunStep;
  depth: number;
  u: UpdateItem | undefined;
  open: string | null;
  onOpen: (k: string | null) => void;
}) {
  const isOpen = open === s.key;
  const hasLog = !!s.run_id || (u?.logs ?? []).some((l) => l.step === s.key);
  const head = (
    <>
      <StepMark s={s} />
      <span className="w-6 shrink-0 text-meta text-muted-foreground tabular-nums">{depth ? '' : s.key}</span>
      <span className={cn('min-w-0 flex-1 truncate', s.status === 'running' ? 'font-medium text-foreground' : 'text-foreground')}>
        {sayLabel(s.label)}
      </span>
      <span className={cn('shrink-0 text-meta', s.status === 'failed' && !s.continued ? 'text-destructive-text' : 'text-muted-foreground')}>
        {stepStatusWord(s)}
      </span>
      <span className="w-14 shrink-0 text-right text-meta text-muted-foreground tabular-nums">
        {s.status === 'skipped' || s.status === 'notrun' ? '' : stepTime(s.ms)}
      </span>
      <ChevronDownIcon
        aria-hidden="true"
        className={cn(
          'size-4 shrink-0 text-muted-foreground transition-transform duration-(--etro-dur-morph) ease-morph reduced:transition-none',
          !hasLog && 'invisible',
          isOpen && 'rotate-180',
        )}
      />
    </>
  );
  return (
    <li data-state={s.status} data-depth={depth} className={cn('grid gap-1', depth > 0 && 'ps-8')}>
      {hasLog ? (
        <button
          type="button"
          aria-expanded={isOpen}
          onClick={() => onOpen(isOpen ? null : s.key)}
          className="flex min-h-9 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left text-ui outline-none hover:bg-accent focus-visible:focus-ring"
        >
          {head}
        </button>
      ) : (
        <div className="flex min-h-9 min-w-0 items-center gap-2 px-2 text-ui">{head}</div>
      )}
      {s.error ? <p className="ps-10 pe-2 text-meta break-words text-destructive-text">{saidOr(s.error, s.error_said)}</p> : null}
      {isOpen ? (
        <div className="grid gap-2 ps-10 pe-2 pb-2">
          {s.run_id ? (
            <>
              <UpdateLog id={s.run_id} open />
              <div className="flex justify-end">
                <Button variant="ghost" size="xs" render={<A href={`/activity/${s.run_id}`} />} nativeButton={false}>
                  <ExternalIcon aria-hidden="true" />
                  {t('workflow.openThisRun')}
                </Button>
              </div>
            </>
          ) : (
            <StepLog logs={(u?.logs ?? []).filter((l) => l.step === s.key)} />
          )}
        </div>
      ) : null}
      {s.children?.length ? (
        <ul className="grid gap-0.5">
          {s.children.map((c) => (
            <StepRow key={c.key} s={c} depth={depth + 1} u={u} open={open} onOpen={onOpen} />
          ))}
        </ul>
      ) : null}
    </li>
  );
}

/** The run, step by step: the one running is lit, each carries its mark; a press opens its own log under its row. */
export function WorkflowRun({ id }: { id: string }) {
  const { run } = useRunDetail(id);
  return <WorkflowSteps run={run} />;
}

export function WorkflowSteps({ run: u }: { run?: UpdateItem }) {
  const steps = runSteps(u);
  const [open, setOpen] = useState<string | null>(null);
  const failedLine = (() => {
    const l = u?.logs.find((x) => !x.success && x.stage === 'Error');
    return l ? saidOr(l.stderr, l) : undefined;
  })();
  return (
    <div data-slot="workflow-run" className="grid gap-2">
      <ul aria-label={t('workflow.stepsOfThisRun')} className="grid gap-0.5">
        {steps.length ? (
          steps.map((s) => <StepRow key={s.key} s={s} depth={0} u={u} open={open} onOpen={setOpen} />)
        ) : (
          <li className="px-2 py-1.5 text-ui text-muted-foreground">{t('workflow.noStepsInRun')}</li>
        )}
      </ul>
      {/* the run's closing sentence, only where no step already says what went wrong */}
      {u?.status === 'Complete' && !u.success && !u.cancelled && !anyError(steps) && failedLine ? (
        <p className="px-2 text-ui text-destructive-text">{failedLine}</p>
      ) : null}
    </div>
  );
}
