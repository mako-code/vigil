/**
 * A build: an image made from a Dockerfile (written here, in its repo, or on the host it builds on), a version each
 * time, ready to deploy.
 *
 * The header (the morph target, drawn at once from the list's row): its name and state, its image and the version the
 * next build tags, how many apps run it; where it runs, its source, when it last built and from which commit (press to
 * copy), its tags; Cancel while it builds, Deploy (the latest version, to an app that runs it or a new one) once it has
 * built, Build as the one filled button, then More with Reload the Dockerfile first. When its repo moved past the
 * commit it built, a note says so under the header, with Build it.
 *
 * The tabs: the Overview (build/Overview: what is wrong, its last versions and its last build beside how it builds and
 * where it runs), Dockerfile (build/Dockerfile: the file, editable, beside its context and arguments), Versions
 * (build/Versions: every version, each with Deploy), Runs (how its builds go, then every build with its log) and
 * Settings (build/Settings).
 */
import type { ReactNode } from 'react';
import { Badge } from '@/etro/ui/badge';
import { toast } from '@/etro/ui/toast';
import { BranchIcon, CalendarClockIcon, CloseIcon, CursorClickIcon, HammerIcon, RefreshIcon, TagIcon, WebhookIcon } from '@/etro/ui/icons';
import { ApiError, write } from '../lib/api';
import { useResource } from '../lib/resource';
import { A, setQuery, useTab } from '../lib/router';
import { useLacksExecute } from '../lib/access';
import { runExecution } from '../lib/run';
import { ago, short, tick } from '../lib/format';
import { useList } from '../lib/store';
import { useValue } from '../lib/signal';
import { Page, ResourceHeader, TabBody } from '../components/page';
import { ExecButton } from '../components/run';
import { ResourceMoreButton, ResourceTitle, type OwnItem } from '../components/ResourceMenu';
import { FaultNotice } from '../components/FaultNotice';
import { TagChips } from '../components/ListCells';
import { Notice } from '../components/Notice';
import { RunsTab } from '../components/AutomateKit';
import { useRuns } from '../components/RunParts';
import { Mono } from '../components/app-parts';
import { runsOnWords } from '../components/RunsOn';
import { usePageCommands } from '../shell/page-commands';
import { deploymentsOf, sourceOf, verText, type Build } from './build/model';
import { Overview } from './build/Overview';
import { DockerfileTab } from './build/Dockerfile';
import { VersionsTab } from './build/Versions';
import { SettingsTab } from './build/Settings';
import { DeployMenu } from './build/Deploy';
import { Msg, t } from '../i18n';
import { NotHere } from './NotFound';

const TABS = ['overview', 'dockerfile', 'versions', 'runs', 'settings'] as const;

/** a header fact with its label: "Runs on local" */
function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <span className="inline-flex min-w-0 items-baseline gap-1.5">
      <span className="text-muted-foreground">{label}</span>
      <span className="min-w-0 text-foreground">{children}</span>
    </span>
  );
}

export function BuildPage({ id }: { id: string }) {
  useValue(tick);
  const r = useResource('Build', id);
  const b = r.full as (Build & { state: string }) | undefined;
  // the list row carries what Core works out for it (the image, last built, the commits); the full record the rest
  const info: Record<string, any> = { ...b?.info, ...r.item?.info };
  const state = r.item?.state ?? b?.state;
  const building = state === 'Building' || !!r.busy.building;
  const tab = useTab(TABS);
  const pick = (it: string) => setQuery({ tab: it === 'overview' ? null : it });
  const bid = b?.id ?? r.item?.id ?? id;
  const name = b?.name ?? r.item?.name ?? id;
  const source = b ? sourceOf(b.config) : 'ui';
  const { runs } = useRuns('Build', b?.id, ['RunBuild']);
  const apps = deploymentsOf(useList('App'), bid);
  const workflows = useList('Workflow');
  const lacks = useLacksExecute();

  usePageCommands([
    ...(b && !lacks('RunBuild', { build: bid })
      ? [
          {
            id: 'build',
            label: t('build.buildName', { name }),
            icon: <HammerIcon aria-hidden="true" />,
            keywords: [name],
            runs: true,
            run: () => void runExecution('RunBuild', { build: bid }, name),
          },
        ]
      : []),
    ...(b && building && !lacks('CancelBuild', { build: bid })
      ? [
          {
            id: 'cancel',
            label: t('build.cancel'),
            icon: <CloseIcon aria-hidden="true" />,
            keywords: [name],
            runs: true,
            run: () => void runExecution('CancelBuild', { build: bid }, name),
          },
        ]
      : []),
  ]);

  const reload = () =>
    void write('ReadBuildSource', { build: bid }).then(
      () => r.refetch(),
      (e) => toast.error(t('build.couldNotReadIt'), { description: e instanceof ApiError ? e.message : String(e) }),
    );
  const moreItems: OwnItem[] = [
    {
      label: t('build.readTheDockerfileAgain'),
      icon: RefreshIcon,
      disabled: source === 'ui',
      why: source === 'ui' ? t('build.writtenHere') : undefined,
      onSelect: reload,
    },
  ];

  const where = runsOnWords(b?.config);
  const chips = b ? (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <Badge variant="outline" title={t('build.theImageAndTheVersion')} className="font-mono">
        <TagIcon aria-hidden="true" />
        {info.image}:{verText(b.config.version)}
      </Badge>
      {apps.length ? <Badge variant="outline">{t('count.app', { n: apps.length })}</Badge> : null}
    </span>
  ) : null;

  const facts = b ? (
    <span className="flex min-w-0 flex-wrap items-baseline gap-x-4 gap-y-1">
      <Fact label={t('build.runsOn')}>
        {where.href ? (
          <A href={where.href} morph={false} className="underline underline-offset-4 hover:text-mark">
            {where.label}
          </A>
        ) : (
          where.label
        )}
      </Fact>
      <Fact label={t('build.source')}>
        {source === 'git' ? (
          <Mono>{`${b.config.repo}@${b.config.branch}`}</Mono>
        ) : source === 'ui' ? (
          t('build.dockerfileWrittenHere')
        ) : (
          <Mono>{b.config.build_path}</Mono>
        )}
      </Fact>
      <Fact label={t('build.built')}>{info.last_built_at ? ago(info.last_built_at) : t('build.notBuiltYet')}</Fact>
      {info.built_commit ? (
        <Fact label={t('build.commit')}>
          <Mono copy={info.built_commit}>{short(info.built_commit, 7)}</Mono>
        </Fact>
      ) : null}
      <TagChips ids={b.tags ?? []} />
    </span>
  ) : undefined;

  const actions = b ? (
    <>
      {building ? (
        <ExecButton
          size="default"
          name="CancelBuild"
          params={{ build: b.id }}
          label={t('build.cancel')}
          icon={<CloseIcon aria-hidden="true" />}
        />
      ) : null}
      {info.last_built_at ? (
        <DeployMenu
          size="default"
          build={b.id}
          version={b.config.version}
          title={t('build.deployVertextTheLatestVersion', { verText: verText(b.config.version) })}
        />
      ) : null}
      <ExecButton
        size="default"
        name="RunBuild"
        params={{ build: b.id }}
        label={t('build.build')}
        variant="default"
        icon={<HammerIcon aria-hidden="true" />}
        busy={building}
      />
      <ResourceMoreButton type="Build" resource={b} items={moreItems} />
    </>
  ) : undefined;

  const moved = source === 'git' && info.latest_commit && info.built_commit && info.latest_commit !== info.built_commit;

  const tabs = [
    { id: 'overview', label: t('build.overview') },
    { id: 'dockerfile', label: t('build.dockerfile') },
    { id: 'versions', label: t('build.versions') },
    { id: 'runs', label: t('build.runs'), count: runs.length || undefined },
    { id: 'settings', label: t('build.settings') },
  ];

  let body = null;
  if (!b) body = r.fault ? <FaultNotice of={r} /> : null;
  else if (tab === 'overview') body = <Overview b={b} source={source} runs={runs} onTab={pick} />;
  else if (tab === 'dockerfile') body = <DockerfileTab b={b} source={source} save={r.save} refetch={r.refetch} onTab={pick} />;
  else if (tab === 'versions') body = <VersionsTab b={b} runs={runs} />;
  else if (tab === 'runs')
    body = (
      <RunsTab
        runs={runs}
        label={t('build.theBuildsOfName', { name: b.name })}
        title={t('build.everyBuild')}
        bars={t('build.howItsBuildsGo')}
        words={(u) => (u.version ? t('build.buildVertext', { verText: verText(u.version) }) : t('build.build'))}
        empty={t('build.thisBuildHasNotRun', { button: t('build.build') })}
        start={<ExecButton name="RunBuild" params={{ build: b.id }} label={t('build.build')} icon={<HammerIcon aria-hidden="true" />} />}
        ways={[
          { icon: CursorClickIcon, what: t('build.byHand'), line: t('build.buildOnThisPageOr', { button: t('build.build') }) },
          {
            icon: WebhookIcon,
            what: t('build.onAPush'),
            line:
              source !== 'git'
                ? t('build.itsDockerfileIsNotIn')
                : b.config.webhook_enabled
                  ? t('build.itsGitHostTellsVigil')
                  : t('build.offBuildOnPushIn'),
            on: source === 'git' && !!b.config.webhook_enabled,
          },
          {
            icon: CalendarClockIcon,
            what: t('build.onAScheduleOrIn'),
            line: t('workflow.aWorkflowStepThatBuilds'),
            on: workflows.some((x) => x.info.steps),
          },
        ]}
      />
    );
  else if (tab === 'settings') body = <SettingsTab b={b} save={r.save} />;

  if (r.gone) return <NotHere of={r} />;
  return (
    <Page kind="resource">
      {/* the header is drawn at once from the list and never replaced: a row flying into it needs it to stay */}
      <ResourceHeader
        morphKey={r.item?.id ?? id}
        type="Build"
        title={<ResourceTitle type="Build" resource={b} fallback={r.item?.name ?? id} />}
        titleText={name}
        state={state}
        chips={chips}
        facts={facts}
        actions={actions}
        tabs={tabs}
        tab={tab}
        onTabChange={pick}
      />
      {b && moved ? (
        <div className="px-5 pt-4">
          <Notice
            icon={BranchIcon}
            action={
              <ExecButton
                name="RunBuild"
                params={{ build: b.id }}
                label={t('build.buildIt')}
                size="xs"
                icon={<HammerIcon aria-hidden="true" />}
              />
            }
          >
            <Msg
              k="build.theRepoMovedToShort"
              values={{
                short: short(info.latest_commit, 7),
                short2: short(info.built_commit, 7),
                mono: (inner) => <Mono>{inner}</Mono>,
                mono2: (inner) => <Mono>{inner}</Mono>,
              }}
            />
          </Notice>
        </div>
      ) : null}
      <TabBody tab={tab}>{body}</TabBody>
    </Page>
  );
}
