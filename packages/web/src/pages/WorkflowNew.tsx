/**
 * A new workflow from a starting point: blank, the call ones (deploy in order, build then deploy, clean up every
 * server, deploy what changed, the nightly backup) and the scripts (a fleet report, a webhook handler, an alert on
 * stopped apps, a rollback when a deploy fails). Each brings its steps, its inputs and the triggers that suit it (a
 * schedule, the push webhook, an event), which stay editable here. Create opens its steps on its page. New schedule
 * (`?trigger=schedule`) starts with a schedule chosen; `?template=` chooses a starting point.
 */
import { useState } from 'react';
import { patternProblem, slugify } from '@vigil/shared';
import { Field, FieldDescription, FieldError, FieldLabel } from '@/etro/ui/field';
import { Input } from '@/etro/ui/input';
import {
  AlertIcon,
  BoltIcon,
  BranchIcon,
  CalendarClockIcon,
  HammerIcon,
  InfoIcon,
  ListChecksIcon,
  PencilIcon,
  RocketIcon,
  ServerIcon,
  SlidersIcon,
  TrashIcon,
  WebhookIcon,
  WorkflowIcon,
} from '@/etro/ui/icons';
import { read, write } from '../lib/api';
import { store, useUser } from '../lib/store';
import { useRead } from '../lib/reads';
import { go, useQuery } from '../lib/router';
import { scheduleWords, zoneOf } from '../lib/schedule-words';
import type { Icon } from '../lib/icons';
import {
  FlowGate,
  FlowPage,
  FlowResult,
  FlowSteps,
  NameField,
  ScheduleField,
  Summary,
  Tiles,
  scheduleProblem,
  useFlowRun,
  useName,
  type Need,
  type SummaryRow,
  SwitchRow,
} from '../components/NewFlow';
import { stepWords, type Step } from './workflow/model';
import { locale, t } from '../i18n';

interface Template {
  id: string;
  name: string;
  description: string;
  icon: string;
  shape: 'calls' | 'script';
  admin?: boolean;
  config: {
    steps?: Step[];
    inputs?: { name: string; default: string }[];
    schedules?: { format: 'English' | 'Cron'; schedule: string }[];
    webhook_enabled?: boolean;
    events?: { on: string; enabled: boolean; names: string }[];
  };
  /** its name and description in German (Core's template definitions) */
  de?: { name: string; description: string };
}

/** a starting point's icon, by the name Core gives it */
const ICON: Record<string, Icon> = {
  pencil: PencilIcon,
  'v-rocket': RocketIcon,
  branch: BranchIcon,
  'v-build': HammerIcon,
  trash: TrashIcon,
  'v-schedule': CalendarClockIcon,
  'v-server': ServerIcon,
  'v-webhook': WebhookIcon,
  'v-alert': AlertIcon,
};

/** a template's name and description in the person's language */
const said = (x: Template | undefined) => (x && locale() === 'de' && x.de ? x.de : x);
const q = (s: unknown) => JSON.stringify(String(s ?? ''));

/** the workflow as a blueprint declares it (its steps by what they call; a script's first lines) */
function workflowYaml(name: string, x: Template | undefined, when: { schedule: string; format: string; push: boolean }): string {
  const out = ['kind: Workflow', `name: ${q(name || 'my-workflow')}`, 'config:']; // i18n-ignore: code
  const c = x?.config ?? {};
  if (c.inputs?.length) {
    out.push('  inputs:'); // i18n-ignore: code
    for (const i of c.inputs) out.push(`    - { name: ${i.name}, default: ${q(i.default)} }`); // i18n-ignore: code
  }
  if (when.schedule) out.push('  schedules:', `    - { format: ${when.format}, schedule: ${q(when.schedule)} }`); // i18n-ignore: code
  if (when.push) out.push('  webhook_enabled: true'); // i18n-ignore: code
  if (c.events?.length) out.push('  events:', ...c.events.map((e) => `    - { on: ${e.on}, enabled: ${e.enabled}, names: ${q(e.names)} }`)); // i18n-ignore: code
  out.push('  steps:'); // i18n-ignore: code
  const leaf = (s: any, pad: string): string[] => {
    if (s.kind === 'script')
      return [
        `${pad}- name: ${q(s.name)}`,
        `${pad}  source: |`,
        ...String(s.source)
          .trimEnd()
          .split('\n')
          .slice(0, 6)
          .map((l) => `${pad}    ${l}`),
      ]; // i18n-ignore: code
    const params = Object.entries(s.params ?? {}).map(([k, v]) => `${k}: ${typeof v === 'number' ? v : q(v)}`);
    return [
      `${pad}- { name: ${q(s.name)}, call: ${s.call}${params.length ? `, params: { ${params.join(', ')} }` : ''}${s.targets ? `, targets: ${q(s.targets)}` : ''} }`,
    ]; // i18n-ignore: code
  };
  for (const s of c.steps ?? []) {
    if (s.kind === 'parallel')
      out.push(`    - name: ${q(s.name)}`, '      steps:', ...s.steps.flatMap((x: any) => leaf(x, '        '))); // i18n-ignore: code
    else out.push(...leaf(s, '    '));
  }
  if (!c.steps?.length) out[out.length - 1] = '  steps: []'; // i18n-ignore: code
  return out.join('\n');
}

const STEPS = ['template', 'when', 'name'] as const;

export function WorkflowNew() {
  return (
    <FlowGate type="Workflow" page={{ title: t('workflow.newWorkflow'), sub: t('workflow.newWorkflowLine') }}>
      <WorkflowFlow />
    </FlowGate>
  );
}

function WorkflowFlow() {
  const qp = useQuery();
  const user = useUser();
  const admin = !!user?.admin;
  const templates = useRead(() => read('ListWorkflowTemplates'), [], { fallback: [] });
  const [pick, setPick] = useState(qp.get('template') ?? 'blank');
  const it = templates.value?.find((x) => x.id === pick);

  // what the starting point suits, editable; taken in again when another is chosen
  const [onSchedule, setOnSchedule] = useState(false);
  const [format, setFormat] = useState<'English' | 'Cron'>('English');
  const [schedule, setSchedule] = useState('');
  const [onPush, setOnPush] = useState(false);
  const rollback = it?.id === 'on-failed-deploy' ? it.config.events?.find((e) => e.on === 'deploy_failed') : undefined;
  const [onFailure, setOnFailure] = useState(false);
  const [names, setNames] = useState('');
  const [seeded, setSeeded] = useState<string>();
  if (it && it.id !== seeded) {
    setSeeded(it.id);
    const s = it.config.schedules?.[0];
    // New schedule (the Schedules tab) starts with a schedule chosen
    setOnSchedule(!!s || qp.get('trigger') === 'schedule');
    setFormat(s?.format ?? 'English');
    setSchedule(s?.schedule ?? '');
    setOnPush(!!it.config.webhook_enabled);
    setOnFailure(!!rollback?.enabled);
    setNames(rollback?.names ?? '');
  }
  const scope = names.trim();
  const scopeProblem =
    rollback && onFailure && scope && (!/[^,\s]/.test(scope) || patternProblem(scope)) ? t('workflow.invalidScope') : undefined;
  const rollbackSummary = !onFailure
    ? t('workflow.rollbackOff')
    : scope
      ? t('workflow.rollbackSome', { scope })
      : t('workflow.rollbackAll');
  // Preview and create from the same template, keeping all other trigger properties.
  const resolved =
    rollback && it
      ? {
          ...it,
          config: { ...it.config, events: it.config.events?.map((e) => (e === rollback ? { ...e, names: scope, enabled: onFailure } : e)) },
        }
      : it;
  const whenProblem =
    scopeProblem || (onSchedule ? (!schedule.trim() ? t('workflow.sayWhenItRuns') : scheduleProblem(format, schedule)) : undefined);
  const n = useName('Workflow', pick === 'blank' ? 'my-workflow' : slugify(said(it)?.name ?? it?.name ?? 'workflow'));
  const run = useFlowRun('Workflow');
  const [step, setStep] = useState(0);
  const goStep = (id: string) => setStep(Math.max(0, STEPS.indexOf(id as (typeof STEPS)[number])));

  const create = async () => {
    const c = resolved?.config ?? {};
    const w = await write('CreateWorkflow', {
      name: n.final,
      description: it?.id === 'blank' ? '' : (said(it)?.description ?? ''),
      config: {
        ...c,
        schedules: onSchedule && schedule.trim() ? [{ format, schedule: schedule.trim(), timezone: '', enabled: true }] : [],
        webhook_enabled: onPush,
      },
    } as never);
    n.setMade(w.id);
    await store.refreshType('Workflow');
    return { id: w.id, name: w.name ?? n.final };
  };
  const finish = async () => {
    const made = await run.work(create);
    // its steps, on its page
    go(`/workflows/${made.id}?tab=steps`, { from: run.head.current });
  };

  const steps = it?.config.steps ?? [];
  const stepLine = steps.length ? steps.map((s) => stepWords(s)).join(' → ') : t('workflow.noStepsYetShort');
  const whenWords = [
    onSchedule && schedule.trim() ? scheduleWords(format, schedule.trim(), zoneOf()) : '',
    onPush ? t('workflow.onAGitPush') : '',
    ...(it?.config.events ?? []).map((e) => (e === rollback ? rollbackSummary : t('workflow.onAnEvent'))),
    t('workflow.byHandLower'),
  ]
    .filter(Boolean)
    .join(', ');
  const needs: Need[] = [
    ...(!it ? [{ key: 'template', what: t('parts.needAStartingPoint'), step: 'template' }] : []),
    ...(whenProblem
      ? [{ key: 'when', what: schedule.trim() ? t('workflow.aScheduleThatReads') : t('workflow.whenItRunsLower'), step: 'when' }]
      : []),
    ...(n.problem ? [{ key: 'name', what: n.need, step: 'name' }] : []),
  ];
  const rows: SummaryRow[] = [
    {
      key: 'from',
      label: t('workflow.startFrom'),
      value: said(it)?.name ?? '…',
      step: 'template',
      icon: ICON[it?.icon ?? ''] ?? PencilIcon,
    },
    { key: 'steps', label: t('workflow.steps'), value: stepLine, step: 'template', icon: ListChecksIcon },
    ...(it?.config.inputs?.length
      ? [
          {
            key: 'inputs',
            label: t('workflow.inputs'),
            value: <code className="font-mono text-meta">{it.config.inputs.map((i) => `${i.name}=${i.default}`).join(' · ')}</code>,
            step: 'template',
            icon: SlidersIcon,
          },
        ]
      : []),
    { key: 'when', label: t('workflow.runs'), value: whenWords, step: 'when', icon: CalendarClockIcon, warn: !!whenProblem },
    { key: 'open', label: t('workflow.onceItIsMade'), value: t('workflow.opensItsSteps'), step: 'name', icon: PencilIcon },
  ];
  const side = (
    <Summary
      type="Workflow"
      name={n.final}
      sub={t('workflow.workflowFrom', { name: said(it)?.name ?? t('workflow.blankWord') })}
      flow={run}
      rows={rows}
      needs={needs}
      goStep={goStep}
      file={
        it
          ? {
              label: t('workflow.asYaml'),
              text: workflowYaml(n.final, resolved, { schedule: onSchedule ? schedule.trim() : '', format, push: onPush }),
              lines: 14,
              facts: t('count.step', { n: steps.length }),
            }
          : undefined
      }
    />
  );

  return (
    <FlowPage
      type="Workflow"
      title={t('workflow.newWorkflow')}
      sub={t('workflow.newWorkflowLine')}
      phase={run.made ? run.phase : 'form'}
      dirty={pick !== 'blank' || onSchedule || onPush || !!n.name}
      side={side}
    >
      {!run.made ? (
        <FlowSteps
          label={t('workflow.newWorkflow')}
          step={step}
          onStep={setStep}
          finish={
            rollback ? (onFailure ? t('workflow.createRollbackOn') : t('workflow.createRollbackOff')) : t('workflow.createAndOpenItsSteps')
          }
          onFinish={finish}
          steps={[
            {
              id: 'template',
              title: t('workflow.startFrom'),
              ask: t('workflow.startFromLine'),
              done: said(it)?.name,
              why: it ? undefined : templates.loading ? t('workflow.readingTheTemplates') : t('workflow.chooseAStartingPoint'),
              body: (
                <div className="grid gap-3">
                  <Tiles
                    label={t('workflow.startFrom')}
                    value={pick}
                    onChange={setPick}
                    min={260}
                    options={(templates.value ?? []).map((x) => ({
                      value: x.id,
                      title: said(x)!.name,
                      line: said(x)!.description,
                      icon: ICON[x.icon] ?? WorkflowIcon,
                      why: x.shape === 'script' && !admin ? t('workflow.itNeedsAnAdmin') : undefined,
                      aside: x.config.schedules?.[0]
                        ? scheduleWords('English', x.config.schedules[0].schedule)
                        : x.config.webhook_enabled
                          ? t('workflow.onAPush')
                          : x.config.events?.length
                            ? t('workflow.onAnEvent')
                            : x.shape === 'script'
                              ? t('workflow.kindScript')
                              : x.config.steps?.length
                                ? t('count.step', { n: x.config.steps.length })
                                : undefined,
                    }))}
                  />
                  {it?.admin && !admin ? (
                    <p className="flex items-center gap-2 text-ui text-warning-text">
                      <InfoIcon aria-hidden="true" className="size-4" />
                      {t('workflow.itNeedsAnAdmin')}
                    </p>
                  ) : null}
                </div>
              ),
            },
            {
              id: 'when',
              title: t('workflow.whenItRuns'),
              ask: t('workflow.whenItRunsLine'),
              done: whenWords,
              why: whenProblem,
              body: (
                <div className="grid gap-4">
                  <SwitchRow
                    label={t('workflow.onASchedule')}
                    line={t('workflow.onAScheduleLine')}
                    checked={onSchedule}
                    onChange={setOnSchedule}
                  />
                  {onSchedule ? <ScheduleField format={format} onFormat={setFormat} value={schedule} onInput={setSchedule} /> : null}
                  <SwitchRow
                    label={t('workflow.onAGitPushTitle')}
                    line={t('workflow.onAGitPushLine')}
                    checked={onPush}
                    onChange={setOnPush}
                  />
                  {rollback ? (
                    <>
                      <SwitchRow
                        label={t('workflow.rollbackTrigger')}
                        line={t('workflow.rollbackLine')}
                        checked={onFailure}
                        onChange={setOnFailure}
                      />
                      {onFailure ? (
                        <Field invalid={!!scopeProblem}>
                          <FieldLabel>{t('workflow.rollbackScope')}</FieldLabel>
                          <Input
                            value={names}
                            onValueChange={(v) => setNames(String(v))}
                            placeholder={t('workflow.anyName')}
                            spellCheck={false}
                            autoComplete="off"
                          />
                          <FieldDescription>{t('workflow.rollbackScopeHelp')}</FieldDescription>
                          {scopeProblem ? <FieldError match>{scopeProblem}</FieldError> : null}
                        </Field>
                      ) : null}
                      <p className="text-ui wrap-anywhere">{rollbackSummary}</p>
                    </>
                  ) : (
                    <p className="flex items-start gap-2 text-ui text-muted-foreground">
                      <BoltIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                      {t('workflow.eventsLater')}
                    </p>
                  )}
                </div>
              ),
            },
            {
              id: 'name',
              title: t('workflow.name'),
              ask: t('workflow.nameLine'),
              done: n.final,
              why: n.problem,
              whyShown: !!n.name.trim(),
              body: (
                <div className="grid min-w-0 gap-4">
                  <NameField n={n} alone description={t('workflow.filledInFromTheTemplate')} />
                  {rollback ? <p className="text-ui wrap-anywhere">{rollbackSummary}</p> : null}
                </div>
              ),
            },
          ]}
        />
      ) : (
        <FlowResult
          type="Workflow"
          id={run.made?.id}
          head={run.head}
          title={n.final}
          state="done"
          line={t('workflow.madeOpeningItsSteps')}
        />
      )}
    </FlowPage>
  );
}

/** A switch with its words: what it turns on, and a line under it. */
