/**
 * A workflow at a glance, the work beside what it is:
 *   main   what is wrong (only when something is), then its steps as a flow of cards, each with how it went last time
 *   side   what starts it, its inputs, its webhook, its last runs, what it touches
 */
import { Fragment, type ReactNode } from 'react';
import { Badge } from '@/etro/ui/badge';
import { Button } from '@/etro/ui/button';
import { ArrowDownIcon, CodeIcon, BranchIcon, PlayIcon, SlidersIcon, TimerIcon, WorkflowIcon } from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import type { UpdateItem } from '../../lib/store';
import { A } from '../../lib/router';
import { hrefOf } from '../../lib/paths';
import { opWords } from '../../lib/format';
import { seeded } from '../../lib/seeded';
import { useCanChange } from '../../lib/access';
import { cronWords } from '../../lib/schedule-words';
import { TYPE_ICON, type Icon } from '../../lib/icons';
import { Columns, Facts, Section } from '../../components/page';
import { Empty } from '../../components/app-parts';
import { ChangeLink, MovingRows, NameState, Problems, Titled } from '../../components/AutomateKit';
import { Countdown, HookCard, LastRuns } from '../../components/RunParts';
import { runSteps, StepMark, stepStatusWord, stepTime, type RunStep } from '../../components/WorkflowRun';
import { useRead } from '../../lib/reads';
import { read } from '../../lib/api';
import { store } from '../../lib/store';
import { useValue } from '../../lib/signal';
import {
  eventWords,
  firstPlan,
  hitsOf,
  hookVerbs,
  kindWords,
  META,
  stepWords,
  touchesOf,
  type Leaf,
  type Step,
  type WorkflowConfig,
} from './model';
import { t } from '../../i18n';

const KIND_ICON: Record<Step['kind'], Icon> = { call: PlayIcon, script: CodeIcon, checkout: BranchIcon, parallel: WorkflowIcon };

/** A step's tile: what a call acts on (its type's icon), else its kind's. */
export function StepTile({ s, className }: { s: Step; className?: string }) {
  const m = s.kind === 'call' ? META[s.call] : undefined;
  const I: Icon =
    m && m.target !== 'System' ? TYPE_ICON[m.target] : s.kind === 'call' && s.call === 'Sleep' ? TimerIcon : KIND_ICON[s.kind];
  return (
    <span aria-hidden="true" className={cn('grid size-8 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground', className)}>
      <I className="size-4" />
    </span>
  );
}

/** a run's steps, read once and followed live while it runs */
function useRunSteps(id: string | undefined): RunStep[] {
  const live = useValue(store.running);
  const kept = useValue(store.updates);
  const fetched = useRead(() => read('GetRun', { id: id! }), id ? [id] : null);
  if (!id) return [];
  return runSteps(live[id] ?? kept.find((u) => u.id === id) ?? fetched.value);
}

/** How a step went last time: its mark, its word and how long it took. */
function Ran({ r }: { r: RunStep }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5 text-meta text-muted-foreground" title={t('workflow.lastRun')}>
      <StepMark s={r} />
      <span className={r.status === 'failed' && !r.continued ? 'text-destructive-text' : undefined}>{stepStatusWord(r)}</span>
      {r.status !== 'skipped' && r.status !== 'notrun' && r.ms !== undefined ? (
        <span className="tabular-nums">{stepTime(r.ms)}</span>
      ) : null}
    </span>
  );
}

/** One leaf as a line of the flow: its tile, what it does, what it acts on (a link), how it went last time. */
function FlowLine({ s, ran, alone }: { s: Leaf; ran?: RunStep; alone?: boolean }) {
  const hits = hitsOf(s);
  const one = hits.length === 1 && !(s.kind === 'call' && s.targets) ? hits[0] : undefined;
  const what = s.kind === 'call' ? opWords(s.call) : s.kind === 'script' ? t('workflow.kindScript') : t('workflow.kindCheckout');
  const target =
    s.kind === 'script'
      ? t('workflow.linesOfTypescript', {
          n: String(s.source ?? '')
            .replace(/\n$/, '')
            .split('\n')
            .filter(Boolean).length,
        })
      : s.kind === 'checkout'
        ? `${s.repo || '…'}@${s.branch || 'main'}`
        : s.targets
          ? s.targets.includes('${{')
            ? `${s.targets} · ${t('workflow.fromAnInput')}`
            : t('workflow.matchesNow', { pattern: s.targets, n: hits.length })
          : s.call === 'Sleep'
            ? stepWords({ ...s, name: '' })
            : stepWords({ ...s, name: '' })
                .slice(what.length)
                .trim() || (META[s.call]?.target === 'System' ? t('workflow.coreWide') : '');
  return (
    <li className={cn('flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5', !s.enabled && 'opacity-60')}>
      <StepTile s={s} />
      <span className="grid min-w-0 flex-1 basis-32 gap-0.5 text-ui">
        <span className="wrap-anywhere text-foreground">{s.name && !alone ? seeded(s.name) : what}</span>
        {one ? (
          <A
            href={hrefOf(one.type, one.id)}
            data-morph-key={one.id}
            className="w-fit max-w-full wrap-anywhere text-meta text-muted-foreground underline-offset-4 hover:underline"
          >
            {one.name}
          </A>
        ) : (
          <span className="wrap-anywhere text-meta text-muted-foreground">
            {s.enabled ? target : t('workflow.wordsOff', { words: target })}
          </span>
        )}
      </span>
      {s.continue_on_error ? <Badge variant="outline">{t('workflow.mayFail')}</Badge> : null}
      {ran ? <Ran r={ran} /> : null}
    </li>
  );
}

/**
 * The steps as a flow of cards, one under the other: each step's place, what it is, and how it went last time (`ran`:
 * the last run's steps, matched by place and kind); a group's steps as rows inside it. Between two steps, what carries
 * the run on.
 */
function Flow({ steps, label, ran }: { steps: Step[]; label: string; ran: RunStep[] }) {
  const ranOf = (i: number, s: Step) => {
    const r = ran[i];
    return r && r.kind === s.kind ? r : undefined;
  };
  return (
    <div role="list" aria-label={label} className="grid grid-cols-1">
      {steps.map((s, i) => {
        const r = ranOf(i, s);
        return (
          <Fragment key={i}>
            {i > 0 ? (
              <div aria-hidden="true" className="flex items-center gap-2 px-6 py-2 text-meta text-muted-foreground">
                <ArrowDownIcon className="size-3.5" />
                {steps[i - 1]!.continue_on_error ? t('workflow.thenWhatever') : t('workflow.thenOnceItWentWell')}
              </div>
            ) : null}
            <section
              role="listitem"
              aria-label={t('workflow.stepNName', { n: i + 1, name: stepWords(s) })}
              className={cn('rounded-xl border border-border bg-card text-card-foreground', !s.enabled && 'opacity-70')}
            >
              <header className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-border px-4 py-2.5">
                <span className="grid size-6 shrink-0 place-items-center rounded-md border border-border font-mono text-meta tabular-nums">
                  {i + 1}
                </span>
                <span className="flex min-w-0 flex-1 basis-36 flex-wrap items-baseline gap-x-2">
                  <b className="wrap-anywhere text-ui font-semibold">{stepWords(s)}</b>
                  <span className="shrink-0 text-meta text-muted-foreground">{s.enabled ? kindWords(s.kind) : t('workflow.off')}</span>
                </span>
                {r ? <Ran r={r} /> : null}
              </header>
              <ul className="grid divide-y divide-border">
                {s.kind === 'parallel' ? (
                  s.steps.length ? (
                    s.steps.map((c, j) => <FlowLine key={j} s={c} ran={r?.children?.[j]} />)
                  ) : (
                    <li className="px-4 py-2.5 text-ui text-muted-foreground">{t('workflow.noStepsInGroup')}</li>
                  )
                ) : (
                  <FlowLine s={s} alone />
                )}
              </ul>
            </section>
          </Fragment>
        );
      })}
    </div>
  );
}

/** A section's title with its quiet facts beside it. */

export function Overview(p: { wf: { id: string; name: string }; c: WorkflowConfig; runs: UpdateItem[]; onTab: (it: string) => void }) {
  const c = p.c;
  const steps = c.steps ?? [];
  const touches = touchesOf(steps);
  const first = firstPlan(c);
  const on = !!(first && c.schedules_enabled && first.s.enabled);
  const next = on && first && !first.plan.error ? first.plan.runs?.[0]?.getTime() : undefined;
  const ran = useRunSteps(p.runs[0]?.id);
  const canChange = useCanChange();
  const events = (c.events ?? []).filter((e) => e.enabled);
  const scheds = (c.schedules ?? []).filter((s) => s.schedule.trim());
  const main = (
    <>
      <Problems ids={[p.wf.id]} last={p.runs.find((u) => u.status === 'Complete')} alert="WorkflowFailed" />
      {steps.length ? (
        <Section
          title={<Titled title={t('workflow.howItRuns')} facts={t('workflow.howItRunsFacts', { n: steps.length })} />}
          actions={<ChangeLink tab="steps" onTab={p.onTab} />}
        >
          <Flow steps={steps} label={t('workflow.theStepsOfName', { name: p.wf.name })} ran={ran} />
        </Section>
      ) : (
        <Empty
          icon={WorkflowIcon}
          title={t('workflow.noStepsYet')}
          line={t('workflow.noStepsLine')}
          className="rounded-xl border border-border bg-card"
          action={
            canChange ? (
              <Button variant="outline" onClick={() => p.onTab('steps')}>
                {t('workflow.addTheFirstStep')}
              </Button>
            ) : undefined
          }
        />
      )}
    </>
  );
  const side = (
    <>
      <Section title={t('workflow.whatStartsIt')} actions={<ChangeLink tab="triggers" onTab={p.onTab} />}>
        <Facts
          rows={[
            [
              t('workflow.schedules'),
              first && !first.plan.error ? (
                <span className="inline-flex flex-wrap items-center gap-1.5">
                  {cronWords(first.plan.cron!)}
                  {scheds.length > 1 ? ` ${t('workflow.andNMore', { n: scheds.length - 1 })}` : ''}
                  {!on ? <Badge variant="outline">{t('workflow.paused')}</Badge> : null}
                </span>
              ) : first?.plan.error ? (
                <span className="text-warning-text">{first.plan.error}</span>
              ) : (
                t('workflow.none')
              ),
            ],
            ...(next ? [[t('workflow.nextRun'), <Countdown key="next" to={next} />] as [ReactNode, ReactNode]] : []),
            [t('workflow.events'), events.length ? events.map(eventWords).join(', ') : t('workflow.none')],
            [t('workflow.onAPush'), c.webhook_enabled ? t('workflow.listening') : t('workflow.offWord')],
            [t('workflow.byHand'), t('workflow.byHandLine')],
          ]}
        />
      </Section>
      {c.inputs?.length ? (
        <Section
          title={<Titled title={t('workflow.inputs')} facts={String(c.inputs.length)} />}
          actions={<ChangeLink tab="steps" onTab={p.onTab} />}
          flush
        >
          <MovingRows className="py-1">
            {c.inputs.map((i) => (
              <div key={i.name} className="flex min-w-0 items-start gap-3 px-4 py-2.5 text-ui">
                <SlidersIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                <span className="grid min-w-0 gap-0.5">
                  <code className="font-mono text-foreground">{i.name}</code>
                  <span className="text-meta text-muted-foreground">
                    {[i.default ? t('workflow.defaultIs', { v: i.default }) : t('workflow.noDefault'), i.description]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </span>
              </div>
            ))}
          </MovingRows>
        </Section>
      ) : null}
      {c.webhook_enabled ? <HookCard kind="workflow" id={p.wf.id} on verbs={hookVerbs()} onTab={p.onTab} tab="triggers" /> : null}
      <LastRuns runs={p.runs} onTab={p.onTab} />
      {touches.length ? (
        <Section title={<Titled title={t('workflow.whatItTouches')} facts={String(touches.length)} />} flush>
          <MovingRows className="py-1">
            {touches.map((it) => {
              const I = TYPE_ICON[it.type];
              return (
                <A
                  key={it.id}
                  href={hrefOf(it.type, it.id)}
                  data-morph-key={it.id}
                  className="flex min-w-0 items-center gap-3 px-4 py-2.5 text-ui hover:bg-accent focus-visible:focus-ring"
                >
                  <span aria-hidden="true" className="grid size-8 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
                    <I className="size-4" />
                  </span>
                  <span className="grid min-w-0 flex-1 gap-0.5">
                    <NameState name={it.name} state={it.state} type={it.type} />
                    <span className="truncate text-meta text-muted-foreground">{it.what.join(', ')}</span>
                  </span>
                </A>
              );
            })}
          </MovingRows>
        </Section>
      ) : null}
    </>
  );
  return <Columns main={main} side={side} />;
}
