/**
 * A workflow: steps that run in order, a call (any execution, on one thing or on every match of a name pattern), a
 * script (TypeScript with a ready client), a checkout (a repository on a server, and commands there) or a group that
 * runs at once.
 *
 * The header (the morph target, drawn at once from the list's row): its name with its state, how many steps, its first
 * schedule (paused or not) and how many events start it; its description, the next run to the minute, when it last
 * ran, its tags; Cancel while a run is under way, Run with inputs when it takes some, Run as the one filled button,
 * then More. The tabs: the Overview (workflow/Overview: what is wrong, then its steps as a flow beside what starts it),
 * Steps (workflow/Steps: the editor, or the last run step by step), Triggers (workflow/Triggers: its schedules with the
 * next runs as you type, its events, its webhook), Runs (each run with its steps over its log) and Settings.
 */
import { useState } from 'react';
import { Badge } from '@/etro/ui/badge';
import { Button } from '@/etro/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/etro/ui/dialog';
import {
  BoltIcon,
  CalendarClockIcon,
  CursorClickIcon,
  ListChecksIcon,
  NotificationsPauseIcon,
  PlayIcon,
  SlidersIcon,
  StopIcon,
  WebhookIcon,
} from '@/etro/ui/icons';
import { useResource } from '../lib/resource';
import { setQuery, useTab } from '../lib/router';
import { useLacksExecute } from '../lib/access';
import { runExecution } from '../lib/run';
import { ago } from '../lib/format';
import { seeded } from '../lib/seeded';
import { cronWords } from '../lib/schedule-words';
import { useValue } from '../lib/signal';
import { tick } from '../lib/format';
import { Columns, Page, ResourceHeader, TabBody } from '../components/page';
import { ExecButton, useRunOn } from '../components/run';
import { ResourceMoreButton, ResourceTitle } from '../components/ResourceMenu';
import { BoolRow, FormSection, SaveBar, TextField, useDraft } from '../components/ConfigForm';
import { FaultNotice } from '../components/FaultNotice';
import { TagChips } from '../components/ListCells';
import { RunsTab } from '../components/AutomateKit';
import { Countdown, useRuns } from '../components/RunParts';
import { WorkflowSteps } from '../components/WorkflowRun';
import { usePageCommands } from '../shell/page-commands';
import { ALERT_WORDS } from '../lib/alert-words';
import { eventWords, firstPlan, type Input, type WorkflowConfig } from './workflow/model';
import { Overview } from './workflow/Overview';
import { StepsTab } from './workflow/Steps';
import { TriggersTab } from './workflow/Triggers';
import { lower, t } from '../i18n';
import { NotHere } from './NotFound';

const TABS = ['overview', 'steps', 'triggers', 'runs', 'settings'] as const;

export function WorkflowPage({ id }: { id: string }) {
  useValue(tick);
  const r = useResource('Workflow', id);
  const wf = r.full;
  const c = wf?.config as WorkflowConfig | undefined;
  const info: Record<string, any> = r.item?.info ?? wf?.info ?? {};
  const state = r.item?.state ?? wf?.state;
  const tab = useTab(TABS);
  const pick = (it: string) => setQuery({ tab: it === 'overview' ? null : it });
  const wid = wf?.id ?? r.item?.id ?? id;
  const { runs } = useRuns('Workflow', wf?.id, ['RunWorkflow']);
  const running = runs.find((u) => u.status !== 'Complete');
  const steps = c?.steps ?? [];
  const inputs = c?.inputs ?? [];
  const first = firstPlan(c);
  const scheduled = !!(first && c?.schedules_enabled && first.s.enabled);
  const events = (c?.events ?? []).filter((e) => e.enabled);
  const [asking, setAsking] = useState(false);
  const lacks = useLacksExecute();
  const mayRun = !!wf && !lacks('RunWorkflow', { workflow: wid });
  const name = wf?.name ?? r.item?.name ?? id;
  const noSteps = !steps.length;

  usePageCommands(
    mayRun && !noSteps
      ? [
          {
            id: 'run',
            label: t('shell.runName', { name }),
            icon: <PlayIcon aria-hidden="true" />,
            runs: true,
            run: () => void runExecution('RunWorkflow', { workflow: wid }, name),
          },
        ]
      : [],
  );

  const chips = c ? (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <Badge variant="outline">
        <ListChecksIcon aria-hidden="true" />
        {t('count.step', { n: steps.length })}
      </Badge>
      {first && !first.plan.error ? (
        <Badge variant="outline" title={scheduled ? t('workflow.runsOnItsSchedule') : t('workflow.itsScheduleIsPaused')}>
          {scheduled ? <CalendarClockIcon aria-hidden="true" /> : <NotificationsPauseIcon aria-hidden="true" />}
          {scheduled ? cronWords(first.plan.cron!) : t('workflow.scheduleWordsPaused', { words: cronWords(first.plan.cron!) })}
        </Badge>
      ) : null}
      {events.length ? (
        <Badge variant="outline">
          <BoltIcon aria-hidden="true" />
          {t('workflow.eventsN', { n: events.length })}
        </Badge>
      ) : null}
    </span>
  ) : null;

  const facts = wf ? (
    <span className="flex min-w-0 flex-wrap items-baseline gap-x-4 gap-y-1">
      {wf.description ? <span className="text-muted-foreground">{seeded(wf.description)}</span> : null}
      {scheduled && info.next_run ? (
        <span>
          <span className="text-muted-foreground">{t('workflow.nextRun')}</span> <Countdown to={info.next_run} />
        </span>
      ) : null}
      {info.last_run_at ? <span className="text-muted-foreground">{t('workflow.ranAgo', { ago: ago(info.last_run_at) })}</span> : null}
      <TagChips ids={wf.tags ?? []} />
    </span>
  ) : undefined;

  const actions = wf ? (
    <>
      {running ? (
        <ExecButton
          size="default"
          name="CancelWorkflowRun"
          params={{ workflow: wf.id }}
          label={t('workflow.cancel')}
          icon={<StopIcon aria-hidden="true" />}
        />
      ) : null}
      {inputs.length && mayRun ? (
        <Button
          variant="outline"
          onClick={() => setAsking(true)}
          disabled={noSteps}
          focusableWhenDisabled
          title={noSteps ? t('workflow.noStepsYet') : undefined}
        >
          <SlidersIcon aria-hidden="true" />
          {t('workflow.runWithInputs')}
        </Button>
      ) : null}
      <ExecButton
        size="default"
        name="RunWorkflow"
        params={{ workflow: wf.id }}
        label={t('workflow.run')}
        variant="default"
        icon={<PlayIcon aria-hidden="true" />}
        disabled={noSteps}
        why={t('workflow.noStepsYet')}
        onStarted={() => pick('runs')}
      />
      <ResourceMoreButton type="Workflow" resource={wf} deleteBody={t('workflow.itsRunsStay')} />
    </>
  ) : undefined;

  const tabs = [
    { id: 'overview', label: t('workflow.overview') },
    { id: 'steps', label: t('workflow.steps'), count: steps.length || undefined },
    { id: 'triggers', label: t('workflow.triggers') },
    { id: 'runs', label: t('workflow.runs'), count: runs.length || undefined },
    { id: 'settings', label: t('workflow.settings') },
  ];

  let body = null;
  if (!wf || !c) body = r.fault ? <FaultNotice of={r} /> : null;
  else if (tab === 'overview') body = <Overview wf={wf} c={c} runs={runs} onTab={pick} />;
  else if (tab === 'steps') body = <StepsTab c={c} runs={runs} save={r.save} />;
  else if (tab === 'triggers') body = <TriggersTab id={wf.id} c={c} save={r.save} />;
  else if (tab === 'runs')
    body = (
      <RunsTab
        runs={runs}
        label={t('workflow.theRunsOfName', { name: wf.name })}
        words={() => t('workflow.run')}
        empty={t('workflow.itHasNotRunYet')}
        extra={(u) => <WorkflowSteps run={u} />}
        start={
          <ExecButton
            name="RunWorkflow"
            params={{ workflow: wf.id }}
            label={t('workflow.run')}
            icon={<PlayIcon aria-hidden="true" />}
            disabled={noSteps}
            why={t('workflow.noStepsYet')}
          />
        }
        ways={[
          { icon: CursorClickIcon, what: t('workflow.byHand'), line: noSteps ? t('workflow.onceItHasAStep') : t('workflow.byHandLine') },
          {
            icon: CalendarClockIcon,
            what: t('workflow.onItsSchedules'),
            line:
              first && !first.plan.error
                ? scheduled
                  ? cronWords(first.plan.cron!)
                  : t('workflow.scheduleWordsPaused', { words: cronWords(first.plan.cron!) })
                : t('workflow.noScheduleSetOne'),
            on: scheduled,
          },
          {
            icon: WebhookIcon,
            what: t('workflow.onAPush'),
            line: c.webhook_enabled ? t('workflow.itsGitHostTellsVigil') : t('workflow.offInTriggers'),
            on: !!c.webhook_enabled,
          },
          {
            icon: BoltIcon,
            what: t('workflow.onAnEvent'),
            line: events.length ? events.map(eventWords).join(', ') : t('workflow.offInTriggers'),
            on: events.length > 0,
          },
        ]}
      />
    );
  else if (tab === 'settings') body = <Settings c={c} save={r.save} />;

  if (r.gone) return <NotHere of={r} />;
  return (
    <Page kind="resource">
      {/* the header is drawn at once from the list and never replaced: a row flying into it needs it to stay */}
      <ResourceHeader
        morphKey={r.item?.id ?? id}
        type="Workflow"
        title={<ResourceTitle type="Workflow" resource={wf} fallback={r.item?.name ?? id} />}
        titleText={name}
        state={state}
        chips={chips}
        facts={facts}
        actions={actions}
        tabs={tabs}
        tab={tab}
        onTabChange={pick}
      />
      <TabBody tab={tab}>{body}</TabBody>
      {wf && inputs.length ? (
        <RunWithInputs open={asking} onClose={() => setAsking(false)} id={wf.id} inputs={inputs} onStarted={() => pick('runs')} />
      ) : null}
    </Page>
  );
}

/** Run once with other inputs: each input with its default, then Run. */
function RunWithInputs(p: { open: boolean; onClose: () => void; id: string; inputs: Input[]; onStarted: () => void }) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [was, setWas] = useState(false);
  // each opening starts from the defaults
  if (p.open !== was) {
    setWas(p.open);
    if (p.open) setValues(Object.fromEntries(p.inputs.map((i) => [i.name, i.default])));
  }
  const { run, phase } = useRunOn();
  const start = () => {
    void run('RunWorkflow', { workflow: p.id, inputs: values }, () => p.onStarted());
    p.onClose();
  };
  return (
    <Dialog open={p.open} onOpenChange={(o) => !o && p.onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('workflow.runWithInputs')}</DialogTitle>
          <DialogDescription>{t('workflow.runWithInputsLine')}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          {p.inputs.map((i) => (
            <label key={i.name} className="grid gap-1.5">
              <span className="font-mono text-ui font-medium">{i.name}</span>
              <TextField
                ariaLabel={i.name}
                value={values[i.name] ?? ''}
                onInput={(v) => setValues({ ...values, [i.name]: v })}
                placeholder={i.default}
                mono
                onEnter={start}
              />
              {i.description ? <span className="text-meta text-muted-foreground">{i.description}</span> : null}
            </label>
          ))}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={p.onClose}>
            {t('workflow.cancel')}
          </Button>
          <Button data-dialog-main="" working={phase.working} onClick={start}>
            <PlayIcon aria-hidden="true" />
            {t('workflow.run')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Settings: an alert when a run fails, and who it runs as. */
function Settings(p: { c: WorkflowConfig; save: (c: Record<string, unknown>) => Promise<unknown> }) {
  const d = useDraft({ alert_on_failure: p.c.alert_on_failure });
  return (
    <Columns
      main={
        <>
          <FormSection title={t('workflow.alerts')}>
            <BoolRow
              d={d}
              k="alert_on_failure"
              label={t('workflow.alertWhenARunFails')}
              line={t('workflow.alertSentTo', { alert: lower(ALERT_WORDS.WorkflowFailed ?? '') })}
            />
          </FormSection>
          <FormSection title={t('workflow.whoItRunsAs')} description={t('workflow.whoItRunsAsLine')}>
            <p className="px-5 py-3 text-ui text-muted-foreground">{t('workflow.whoItRunsAsMore')}</p>
          </FormSection>
          <SaveBar
            dirty={d.dirty}
            count={Object.keys(d.changes).length}
            onReset={d.reset}
            conflict={d.conflictBar}
            onSave={() => p.save(d.changes)}
          />
        </>
      }
    />
  );
}
