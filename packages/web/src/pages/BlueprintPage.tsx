/**
 * A blueprint: resources declared in YAML (written here, in a git repo, or in files on Core) and kept in step with them.
 *
 * The header (the morph target, drawn at once from the list's row): its name with its state, whether its files are in
 * step ("N changes waiting", "Its files have errors", "Its files cannot be read") and whether Commit writes back
 * (Managed); where its files are, its description, when it was last applied, the commit waiting (press to copy), its
 * tags; Check now (reads its files and plans again), Commit (managed ones), Apply blueprint as the one filled button
 * (unavailable while nothing waits; a started run opens Runs), then More with Export everything first. The plan is
 * read again whenever the page opens: variables and groups do not announce their changes.
 *
 * The tabs: the Overview (blueprint/Overview: what is wrong, the plan beside how it works, its webhook, its last runs),
 * Files (blueprint/Files: the YAML, editable, beside what it declares), Runs and Settings (blueprint/Settings). More ›
 * Export everything opens the export sheet (blueprint/Export) over the page.
 */
import { useEffect, useRef, useState } from 'react';
import { Badge } from '@/etro/ui/badge';
import { Button } from '@/etro/ui/button';
import { toast } from '@/etro/ui/toast';
import {
  AlertCircleIcon,
  CalendarClockIcon,
  CheckIcon,
  CommitIcon,
  CursorClickIcon,
  DownloadIcon,
  HourglassIcon,
  RefreshIcon,
  SyncIcon,
  WebhookIcon,
} from '@/etro/ui/icons';
import { ApiError, write } from '../lib/api';
import { useResource } from '../lib/resource';
import { setQuery, useTab } from '../lib/router';
import { useLacksExecute } from '../lib/access';
import { runExecution } from '../lib/run';
import { ago, short, tick } from '../lib/format';
import { seeded } from '../lib/seeded';
import { useValue } from '../lib/signal';
import { Page, ResourceHeader, TabBody } from '../components/page';
import { ExecButton } from '../components/run';
import { ResourceMoreButton, ResourceTitle } from '../components/ResourceMenu';
import { FaultNotice } from '../components/FaultNotice';
import { TagChips } from '../components/ListCells';
import { RunsTab } from '../components/AutomateKit';
import { useRuns } from '../components/RunParts';
import { Mono } from '../components/app-parts';
import { useWork } from '../components/use-work';
import { usePageCommands } from '../shell/page-commands';
import { pendingOf, sourceWords, type BlueprintConfig, type Plan } from './blueprint/model';
import { Overview } from './blueprint/Overview';
import { FilesTab } from './blueprint/Files';
import { ExportSheet } from './blueprint/Export';
import { SettingsTab } from './blueprint/Settings';
import { t } from '../i18n';
import { NotHere } from './NotFound';

const TABS = ['overview', 'files', 'runs', 'settings'] as const;

export function BlueprintPage({ id }: { id: string }) {
  useValue(tick);
  const r = useResource('Blueprint', id);
  const bp = r.full;
  const c = bp?.config as BlueprintConfig | undefined;
  const info: Plan = bp?.info ?? {};
  const state = r.item?.state ?? bp?.state;
  const tab = useTab(TABS);
  const pick = (it: string) => setQuery({ tab: it === 'overview' ? null : it });
  const [exportOpen, setExportOpen] = useState(false);
  const bid = bp?.id ?? r.item?.id ?? id;
  const name = bp?.name ?? r.item?.name ?? id;
  const { runs } = useRuns('Blueprint', bp?.id, ['ApplyBlueprint', 'SaveToBlueprint', 'WriteSyncContents']);
  const pending = pendingOf(info);
  const lacks = useLacksExecute();
  const mayApply = !!bp && !lacks('ApplyBlueprint', { blueprint: bid });

  // the plan is read again whenever the page opens (once per blueprint, by someone who may): variables and groups do
  // not announce their changes
  const planned = useRef<string | null>(null);
  const { refetch } = r;
  useEffect(() => {
    if (!bp?.id || !r.canExecute || planned.current === bp.id) return;
    planned.current = bp.id;
    write('RefreshBlueprintPlan', { blueprint: bp.id }).then(
      () => refetch(),
      () => {},
    );
  }, [bp?.id, r.canExecute, refetch]);

  const check = useWork();
  const checkNow = () =>
    void check
      .run(async () => {
        await write('RefreshBlueprintPlan', { blueprint: bid });
        refetch();
      })
      .then((res) => {
        if (!res.ok)
          toast.error(t('blueprint.checkFailed'), { description: res.error instanceof ApiError ? res.error.message : String(res.error) });
      });

  usePageCommands([
    ...(mayApply && pending
      ? [
          {
            id: 'apply',
            label: t('blueprint.runSync'),
            icon: <SyncIcon aria-hidden="true" />,
            keywords: [name],
            runs: true,
            run: () => void runExecution('ApplyBlueprint', { blueprint: bid }, name),
          },
        ]
      : []),
    ...(bp && r.canExecute
      ? [{ id: 'check', label: t('blueprint.checkNow'), icon: <RefreshIcon aria-hidden="true" />, runs: true, run: checkNow }]
      : []),
  ]);

  // files with errors (read, then refused) or files it cannot read are not "in step"
  const chips = c ? (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      {info.plan_error ? (
        <Badge variant="destructive">
          <AlertCircleIcon aria-hidden="true" />
          {(info.problems ?? []).some((x) => x.level === 'error') ? t('blueprint.itsFilesHaveErrors') : t('blueprint.itsFilesCannotBeRead')}
        </Badge>
      ) : pending ? (
        <Badge variant="warning">
          <HourglassIcon aria-hidden="true" />
          {t('blueprint.pendingOtherChangesWaiting', { pending })}
        </Badge>
      ) : (
        <Badge variant="outline">
          <CheckIcon aria-hidden="true" />
          {t('blueprint.inStep')}
        </Badge>
      )}
      {c.managed ? (
        <Badge variant="outline">
          <CommitIcon aria-hidden="true" />
          {t('blueprint.managed')}
        </Badge>
      ) : null}
    </span>
  ) : null;

  const facts =
    bp && c ? (
      <span className="flex min-w-0 flex-wrap items-baseline gap-x-4 gap-y-1">
        <span className="text-muted-foreground">{t('blueprint.syncSourcewords', { sourceWords: sourceWords(c) })}</span>
        {bp.description ? <span className="text-muted-foreground">{seeded(bp.description)}</span> : null}
        <span className="text-muted-foreground">
          {info.last_synced_at ? t('blueprint.syncedAgo', { ago: ago(info.last_synced_at) }) : t('blueprint.neverRun')}
        </span>
        {info.pending_commit ? (
          <span className="inline-flex items-center gap-1 text-muted-foreground">
            <CommitIcon aria-hidden="true" className="size-3.5" />
            <Mono copy={info.pending_commit}>{short(info.pending_commit)}</Mono>
          </span>
        ) : null}
        <TagChips ids={bp.tags ?? []} />
      </span>
    ) : undefined;

  const actions =
    bp && c ? (
      <>
        {r.canExecute ? (
          <Button variant="outline" working={check.working} seal={check.seal} onClick={checkNow}>
            <RefreshIcon aria-hidden="true" />
            {check.working ? t('work.checking') : check.status === 'done' ? t('blueprint.checked') : t('blueprint.checkNow')}
          </Button>
        ) : null}
        {c.managed ? (
          <ExecButton
            size="default"
            name="SaveToBlueprint"
            params={{ blueprint: bp.id }}
            label={t('blueprint.commit')}
            icon={<CommitIcon aria-hidden="true" />}
          />
        ) : null}
        <ExecButton
          size="default"
          name="ApplyBlueprint"
          params={{ blueprint: bp.id }}
          label={t('blueprint.runSync')}
          variant="default"
          icon={<SyncIcon aria-hidden="true" />}
          disabled={!pending}
          why={t('blueprint.nothingIsWaiting')}
          onStarted={() => pick('runs')}
        />
        <ResourceMoreButton
          type="Blueprint"
          resource={bp}
          items={[{ label: t('blueprint.exportEverything'), icon: DownloadIcon, onSelect: () => setExportOpen(true) }]}
        />
      </>
    ) : undefined;

  const tabs = [
    { id: 'overview', label: t('blueprint.overview'), count: pending || undefined },
    { id: 'files', label: t('blueprint.files') },
    { id: 'runs', label: t('blueprint.runs'), count: runs.length || undefined },
    { id: 'settings', label: t('blueprint.settings') },
  ];

  let body = null;
  if (!bp || !c) body = r.fault ? <FaultNotice of={r} /> : null;
  else if (tab === 'overview') body = <Overview bp={{ id: bp.id, config: c, info }} runs={runs} onTab={pick} />;
  else if (tab === 'files') body = <FilesTab bp={{ id: bp.id, config: c, info }} onSaved={refetch} />;
  else if (tab === 'runs')
    body = (
      <RunsTab
        runs={runs}
        label={t('blueprint.theRunsOfName', { name: bp.name })}
        empty={t('blueprint.itHasNotRunYet')}
        start={
          <ExecButton
            name="ApplyBlueprint"
            params={{ blueprint: bp.id }}
            label={t('blueprint.runSync')}
            icon={<SyncIcon aria-hidden="true" />}
            disabled={!pending}
            why={t('blueprint.nothingIsWaiting')}
          />
        }
        ways={[
          {
            icon: CursorClickIcon,
            what: t('blueprint.byHand'),
            line: pending ? t('blueprint.runSyncTWaiting', { n: pending }) : t('blueprint.runSyncOnceSomethingIs'),
          },
          {
            icon: WebhookIcon,
            what: t('blueprint.onAPush'),
            line: c.webhook_enabled ? t('blueprint.itsGitHostTellsVigil') : t('blueprint.offInSettings'),
            on: !!c.webhook_enabled,
          },
          { icon: CalendarClockIcon, what: t('blueprint.onAScheduleOrIn'), line: t('workflow.aWorkflowStepThatRuns') },
        ]}
      />
    );
  else if (tab === 'settings') body = <SettingsTab id={bp.id} c={c} save={r.save} />;

  if (r.gone) return <NotHere of={r} />;
  return (
    <Page kind="resource">
      {/* the header is drawn at once from the list and never replaced: a row flying into it needs it to stay */}
      <ResourceHeader
        morphKey={r.item?.id ?? id}
        type="Blueprint"
        title={<ResourceTitle type="Blueprint" resource={bp} fallback={r.item?.name ?? id} />}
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
      {bp ? <ExportSheet open={exportOpen} onClose={() => setExportOpen(false)} /> : null}
    </Page>
  );
}
