/**
 * One run (/activity/:id): its header (what ran, its state, by whom, when; Open the thing it ran on), then the run as
 * the page's main column (a workflow's steps, then the log, each step a headed section of mono lines, errors red,
 * warnings amber; then what changed, before against after), beside it its details and the other runs of the same
 * thing (or Core's other changes). The header is drawn at once from what the store has, so a row grows into it.
 */
import { useMemo } from 'react';
import { type ResourceType } from '@vigil/shared';
import { Button } from '@/etro/ui/button';
import { CopyButton } from '@/etro/ui/copy-button';
import { useValue } from '../lib/signal';
import { store, type UpdateItem } from '../lib/store';
import { A } from '../lib/router';
import { hrefOf, isResourceType } from '../lib/paths';
import { ago, dateTime, duration, opWords, short, stageWords, tick } from '../lib/format';
import { useRunDetail } from '../lib/run-detail';
import { TYPE_ICON } from '../lib/icons';
import { kindName } from '../lib/kinds';
import { Columns, Facts, Page, ResourceHeader, Section } from '../components/page';
import { RunLog } from '../components/RunBrowser';
import { RecentRuns } from '../components/SidePanels';
import { CodeDiff, CodeEditor } from '../components/CodeEditor';
import { useMediaQuery } from '../lib/media';
import { FaultNotice } from '../components/FaultNotice';
import { RunRow } from '../components/AutomateKit';
import { WorkflowSteps, runSteps, sayLabel } from '../components/WorkflowRun';
import { t } from '../i18n';

/** the run's state, as StateMark names it */
const stateOf = (u: UpdateItem | undefined) =>
  !u ? undefined : u.status !== 'Complete' ? 'RunWorking' : u.success ? 'RunDone' : u.cancelled ? 'Cancelled' : 'RunFailed';

export function RunPage({ id }: { id: string }) {
  const { run: cur, full } = useRunDetail(id);
  useValue(tick);
  const lists = useValue(store.lists);
  const target = cur?.target;
  const known = target && isResourceType(target.type);
  const resource = known ? lists[target.type as ResourceType].find((r) => r.id === target.id) : undefined;
  const name = cur?.target_name ?? resource?.name ?? target?.id;
  const isWorkflow = cur?.operation === 'RunWorkflow';
  // a phone has no room for two columns: what was made (nothing before it) shows as one
  const wide = useMediaQuery('(min-width: 640px)');
  const steps = useMemo(() => runSteps(cur), [cur?.other_data]);
  const hasStages = isWorkflow && steps.length > 0;
  const failedStep = cur?.logs.find((l) => !l.success);
  // where it failed: the workflow's step, else the stage of the log, never the log's own "Error" summary
  const failedWorkflowStep = steps.find((x) => x.status === 'failed');
  const failedAt = failedWorkflowStep
    ? sayLabel(failedWorkflowStep.label || failedWorkflowStep.key)
    : failedStep && failedStep.stage !== 'Error'
      ? stageWords(failedStep.stage)
      : undefined;
  // what ran, as the title: a workflow's run is "Run of nightly", never a bare "Run"
  const title = cur ? (isWorkflow ? t('activity.runOfName', { name: name ?? '' }) : opWords(cur.operation)) : t('activity.run');
  const who = (x: UpdateItem) =>
    t('activity.byWhoVia', { who: x.operator_name ?? x.operator, mcp: x.via === 'mcp' ? 'yes' : 'no', key: x.key_name || 'none' });
  const Icon = known ? TYPE_ICON[target.type as ResourceType] : null;
  const href = known ? hrefOf(target.type, target.id) : undefined;
  const stepCount = cur?.logs.length ?? 0;
  const logLine = !cur
    ? t('activity.reading')
    : cur.status !== 'Complete'
      ? t('activity.streamingAsItRuns')
      : failedStep
        ? failedAt
          ? t('activity.stageFailed', { stage: failedAt })
          : t('activity.itFailed')
        : stepCount
          ? t('activity.everyStepWentWell')
          : t('activity.nothingToShow');
  const diff = cur?.prev_yaml || cur?.current_yaml ? cur : undefined;

  const details: [string, React.ReactNode][] = cur
    ? [
        [t('activity.factOn'), href ? <A href={href}>{name}</A> : t('activity.aChangeToCore')],
        [t('activity.factStarted'), <span className="tabular-nums">{dateTime(cur.start_ts)}</span>],
        [
          t('activity.factTook'),
          <span className="tabular-nums">
            {cur.status === 'Complete' ? (cur.end_ts ? duration(cur.end_ts - cur.start_ts) : '—') : t('workflow.running')}
          </span>,
        ],
      ]
    : [];
  // a workflow's steps are its steps card's; a log's sections are not its steps
  if (cur && stepCount && !isWorkflow) details.push([t('activity.factSteps'), t('count.step', { n: stepCount })]);
  if (cur?.version)
    details.push([
      t('activity.factVersion'),
      <span className="font-mono">{`${cur.version.major}.${cur.version.minor}.${cur.version.patch}`}</span>,
    ]);
  if (cur?.commit_hash)
    details.push([
      t('activity.factCommit'),
      <span className="inline-flex items-center gap-1">
        <code className="font-mono">{short(cur.commit_hash)}</code>
        <CopyButton value={cur.commit_hash} variant="ghost" size="icon-sm" aria-label={t('activity.copyTheCommit')} />
      </span>,
    ]);

  return (
    <Page kind="resource">
      <ResourceHeader
        morphKey={id}
        title={title}
        state={stateOf(cur)}
        chips={
          known ? (
            <span className="inline-flex items-center gap-1.5 text-ui text-muted-foreground">
              {Icon ? <Icon aria-hidden="true" className="size-3.5" /> : null}
              {kindName(target.type)}
              {href ? (
                <A href={href} className="text-foreground hover:underline">
                  {name}
                </A>
              ) : null}
            </span>
          ) : target ? (
            <span className="text-ui text-muted-foreground">{t('activity.aChangeToCore')}</span>
          ) : undefined
        }
        facts={
          cur ? (
            <span className="inline-flex flex-wrap gap-x-3 text-ui text-muted-foreground">
              <span>{who(cur)}</span>
              <span className="tabular-nums" title={dateTime(cur.start_ts)}>
                {ago(cur.start_ts)}
              </span>
            </span>
          ) : undefined
        }
        actions={
          href ? (
            <Button variant="outline" nativeButton={false} render={<A href={href} />}>
              {Icon ? <Icon aria-hidden="true" /> : null}
              {t('activity.openTargetName', { target_name: name ?? target!.id })}
            </Button>
          ) : undefined
        }
      />
      <div data-page-part="1" className="min-w-0 px-5 pt-5">
        {full.fault && !cur ? (
          <FaultNotice of={full} />
        ) : (
          <Columns
            main={
              <>
                {hasStages ? (
                  <Section title={t('activity.stages')} description={t('activity.eachStageAfterTheOne')}>
                    <WorkflowSteps run={cur} />
                  </Section>
                ) : null}
                {/* the log is the page: each step a headed section of its lines */}
                <Section
                  title={t('activity.log')}
                  description={
                    <span className={failedStep && cur?.status === 'Complete' ? 'text-destructive-text' : undefined}>{logLine}</span>
                  }
                >
                  {/* a workflow's error is said once, in its steps card: the log leaves out its closing summary */}
                  <RunLog run={cur} missing={!!full.fault} open hide={hasStages ? (l) => l.stage === 'Error' && !l.success : undefined} />
                </Section>
                {diff ? (
                  <Section title={t('activity.whatChanged')} description={t('activity.theChangedFieldsAsA')}>
                    {!wide && !diff.prev_yaml ? (
                      <CodeEditor value={diff.current_yaml ?? ''} lang="yaml" readOnly label={t('parts.after')} />
                    ) : (
                      <CodeDiff a={diff.prev_yaml ?? ''} b={diff.current_yaml ?? ''} lang="yaml" />
                    )}
                  </Section>
                ) : null}
              </>
            }
            side={
              <>
                <Section title={t('activity.details')}>
                  {cur ? <Facts rows={details} /> : <p className="text-ui text-muted-foreground">{t('activity.reading')}</p>}
                </Section>
                {/* the other runs of the same thing; a change to Core: Core's other changes */}
                {known ? (
                  <RecentRuns
                    type={target.type}
                    id={target.id}
                    title={t('activity.runsOfTargetName', { target_name: cur?.target_name ?? t('activity.it') })}
                    rows={8}
                    all={`/activity?type=${target.type}`}
                  />
                ) : target ? (
                  <CoreChanges not={id} />
                ) : null}
              </>
            }
          />
        )}
      </div>
    </Page>
  );
}

/** Core's own latest changes, beside a change to Core */
function CoreChanges({ not }: { not: string }) {
  const updates = useValue(store.updates);
  const runs = updates.filter((x) => x.target.type === 'System' && x.id !== not).slice(0, 6);
  return (
    <Section title={t('activity.coreSOtherChanges')} flush>
      {runs.length ? (
        <div className="divide-y divide-border">
          {runs.map((x) => (
            <RunRow key={x.id} u={x} morph line={`${x.operator_name ?? x.operator} · ${ago(x.start_ts)}`} />
          ))}
        </div>
      ) : (
        <p className="px-4 py-3 text-ui text-muted-foreground">{t('activity.nothingToShow')}</p>
      )}
    </Section>
  );
}
