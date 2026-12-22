/**
 * An app: what runs (services, their containers, ports and images; on a swarm, its services and their tasks), what it is
 * (the compose files, written here, on the host or in git, editable in place and compared with what is deployed), its
 * environment, its logs as they happen, every deploy with a way back, and its settings.
 *
 * The header (the morph target, drawn at once from the list's row): the app's name with its state, how many of its
 * services run, its newer images, Protected, the secrets changed since its deploy; its facts (server or swarm, source
 * and files, the commit deployed, when it deployed or that its last deploy failed or was held up); the actions: Restart
 * and Start or Stop (outlined; Stop asks first), Deploy as the one filled button with the other ways to deploy beside it
 * (deploy if changed, pull images only), then More (check for newer images, destroy its containers, and the shared
 * rename, copy, tags, export, delete). Under it, what wants doing about the app as a whole (newer images, the repo moved,
 * files missing, a save that waits for a deploy), then its tabs: the Overview (app/Overview), each service in full
 * (app/Services), its file (app/Compose, or the image's form), its environment, its logs, its runs and its settings.
 *
 * A service's row flies into its own page (/apps/:id/services/:service, ServicePage).
 */
import type { ReactNode } from 'react';
import {
  AlertCircleIcon,
  AlertIcon,
  BoxIcon,
  BranchIcon,
  DiffIcon,
  DownloadIcon,
  PlayIcon,
  RefreshIcon,
  RocketIcon,
  SearchIcon,
  ShieldCheckIcon,
  StopIcon,
  TrashIcon,
  UndoIcon,
} from '@/etro/ui/icons';
import { Badge } from '@/etro/ui/badge';
import { buttonVariants } from '@/etro/ui/button';
import { SplitButton, type SplitAction } from '@/etro/ui/split-button';
import { toast } from '@/etro/ui/toast';
import { useResource } from '../lib/resource';
import { saveMarking, savedSinceDeploy } from '../lib/redeploy';
import { execute, write, errorText, ApprovalWaits, type ExecParams, type ExecuteName } from '../lib/api';
import { isAppHostOffline } from '../lib/destinations';
import { useList, type UpdateItem } from '../lib/store';
import { useValue } from '../lib/signal';
import { useTargetRuns } from '../lib/target-runs';
import { A, setQuery, useTab } from '../lib/router';
import { runExecution } from '../lib/run';
import { useLacksExecute } from '../lib/access';
import { useMediaQuery } from '../lib/media';
import { ago, short, tick } from '../lib/format';
import { approvals } from '../lib/approvals';
import { hrefOf } from '../lib/paths';
import { kindName } from '../lib/kinds';
import { runFailed } from '../lib/runs';
import { Columns, Page, ResourceHeader, TabBody } from '../components/page';
import { ExecButton, isCancelled, runEndToast, runStartToast, runWentWell, waitForRun } from '../components/run';
import { useAsk } from '../components/AskFirst';
import { usePageCommands } from '../shell/page-commands';
import { deployCommand, restartCommand } from '../shell/app-commands';
import { Notice } from '../components/Notice';
import { Mono } from '../components/app-parts';
import { FaultNotice } from '../components/FaultNotice';
import { Lacks } from '../components/Lacks';
import { ProtectedChip, Protection } from '../components/Approvals';
import { ImageCompose, imageWords } from '../components/AppImage';
import { heldUpOf } from '../components/ScanHold';
import { LeaksNotice } from '../components/LeakFindings';
import { ResourceMoreButton, ResourceTitle, type OwnItem } from '../components/ResourceMenu';
import { ChecksSection } from '../components/Checks';
import { ReleaseNotes } from '../components/ReleaseNotes';
import { SecretsChangedChip, SecretsChangedNotice } from '../components/SecretsSection';
import { ServicePage } from './ServicePage';
import { AppOverview } from './app/Overview';
import { ServiceBoard, ServicesPanel, useServices } from './app/Services';
import { Compose } from './app/Compose';
import { Environment } from './app/Environment';
import { Logs } from './app/Logs';
import { Deploys } from './app/Deploys';
import { Settings } from './app/Settings';
import { putBackBy, savedFileDiffers, startBlocked } from './app/release';
import { servicesUp } from './app/services-count';
import { NotHere } from './NotFound';
import { Msg, t } from '../i18n';

const TABS = ['overview', 'services', 'compose', 'environment', 'logs', 'deploys', 'settings'] as const;

/** The app's page, or one of its services' (/apps/:id/services/:service). */
export function AppPage({ id, service }: { id: string; service?: string }) {
  if (service) return <ServicePage app={id} service={service} />;
  return <AppView id={id} />;
}

/**
 * Run an execution and follow it to its end, for the split button (which draws the work and its outcome): a refusal to
 * start is said in Core's words, a failure in the failing step's, a cancel quietly; one that waits for approval is no
 * failure (the app said so with a way to the request).
 */
async function runToEnd<N extends ExecuteName>(name: N, params: ExecParams<N>) {
  let u: UpdateItem;
  try {
    u = await execute(name, params);
  } catch (e) {
    if (e instanceof ApprovalWaits) return;
    runStartToast(name, params, e);
    throw e;
  }
  try {
    await waitForRun(u.id);
    runWentWell(name, params);
  } catch (e) {
    runEndToast(name, e, params);
    if (!isCancelled(e)) throw e;
  }
}

/** A quiet fact of the header with its label. */
function Fact({ k, children, className }: { k?: string; children: ReactNode; className?: string }) {
  return (
    <span className={className ?? 'inline-flex min-w-0 items-baseline gap-1.5'}>
      {k ? <span className="text-muted-foreground">{k}</span> : null}
      {children}
    </span>
  );
}

function AppView({ id }: { id: string }) {
  useValue(tick);
  const r = useResource('App', id);
  const s = r.full;
  const info: Record<string, any> = r.item?.info ?? s?.info ?? {};
  const { ask, Asking } = useAsk();
  const state = r.item?.state ?? s?.state;
  // the tab is the address's: back, forward and links to a tab (a service's Logs) all land on it
  const tab = useTab(TABS);
  const pick = (it: string) => setQuery({ tab: it === 'overview' ? null : it });
  const appId = s?.id ?? r.item?.id ?? id;
  const serverId: string | undefined = s?.config.server_id ?? info.server_id;
  const server = useList('Server').find((x) => x.id === serverId);
  const swarmId: string = info.swarm_id || s?.config.swarm_id || '';
  const swarm = useList('Swarm').find((x) => x.id === swarmId);
  const source: string | undefined = s?.config.source ?? info.source;
  const isUi = source === 'vigil' || source === 'image';
  const isImage = source === 'image';
  const running = state === 'Running' || state === 'Unhealthy' || state === 'Restarting';
  const canExec = r.canExecute;
  // its services and their containers, read once for the page: the header counts them, the Overview and the Services
  // tab list them (read again when its containers, its row or a run on it change; the row says it before they are read)
  const services = useServices(appId, !!(r.item ?? s));
  const count = servicesUp(services.value, info);
  const withUpdate = (info.services_with_update ?? []) as string[];
  /** services with a newer image under the same tag (follow_tags' newer tags are shown one by one) */
  const sameTag = withUpdate.filter((x) => !(info.tag_updates ?? []).some((it: { service: string }) => it.service === x));
  const history = useTargetRuns('App', s?.id, tab === 'deploys' ? 60 : 10);
  const lastBy = history.runs.find(
    (u) => (/^Deploy/.test(u.operation) || u.operation === 'RollbackApp') && u.status === 'Complete' && u.success,
  )?.operator_name;
  const lastDeploy = history.runs.find((u) => u.operation === 'DeployApp' && u.status === 'Complete');
  /** its last deploy failed (after any that went well): the header says so rather than when it last deployed */
  const lastFailed =
    lastDeploy && runFailed(lastDeploy) && (!info.last_deployed_at || lastDeploy.start_ts >= info.last_deployed_at)
      ? lastDeploy
      : undefined;
  const heldUp = heldUpOf(lastFailed);
  /** an earlier release was put back and is what runs: by the deploy that failed, or by someone's Roll back */
  const putBack = putBackBy(history.runs, info.last_deployed_at);
  // the compose file saved in Vigil against the one deployed, the same for everyone; taken down, nothing runs to differ
  const fileDiffers = !!s && state !== 'Down' && savedFileDiffers(s);
  // a save of what only a deploy applies (compose file, environment, settings) says so until the next deploy
  const saveMarked = saveMarking(
    () => appId,
    () => info.last_deployed_at,
    r.save,
  );
  const lacks = useLacksExecute();
  useValue(approvals.policies);
  useValue(approvals.glass);
  /** approvals: protected, and no break-glass window of this person's open: Deploy asks for approval instead of running */
  const guarded = approvals.asksFirst(s?.id, 'deploy');
  const lacksDeploy = !s || lacks('DeployApp', { app: s.id });
  const secretsChanged = (info.secrets_changed ?? []) as string[];

  // the page's own items, then the shared ones (rename, copy, tags, export, delete)
  const destroy = async () => {
    if (!s) return;
    const ok = await ask({
      title: swarmId ? t('apps.removeNameFromTheSwarm', { name: s.name }) : t('apps.destroyNameSContainers', { name: s.name }),
      body: swarmId ? t('apps.dockerAppRmItsServices') : t('apps.dockerComposeDownTheContainers'),
      confirm: swarmId ? t('apps.removeFromTheSwarm') : t('apps.destroyContainers'),
      cancel: swarmId ? t('apppage.keepItOnTheSwarm') : t('apppage.keepTheContainers'),
      danger: true,
    });
    if (ok) void runExecution('DestroyApp', { app: s.id, remove_orphans: true }, s.name);
  };
  const moreItems: OwnItem[] = [
    {
      label: t('apps.checkForNewerImages'),
      icon: SearchIcon,
      onSelect: () =>
        void write('CheckAppForUpdate', { app: appId })
          .then((x: any) =>
            x.held
              ? toast(t('apps.notChecked'), { description: t('apps.heldSomeoneWithAttachOn', { held: x.held }) })
              : toast(x.update_available ? t('apps.newerImagesForJoin', { join: x.services.join(', ') }) : t('apps.everyImageIsUpTo')),
          )
          .catch((e) => toast.error(t('apps.checkForNewerImages'), { description: errorText(e) })),
    },
    { label: '', separator: true },
    {
      label: swarmId ? t('apps.removeFromTheSwarm') : t('apps.destroyContainers'),
      icon: TrashIcon,
      danger: true,
      need: 'Operate',
      onSelect: () => void destroy(),
    },
  ];
  const deleteBody = swarmId ? t('apps.theAppGoesAndIts') : t('apps.theAppGoesAndIts2');

  // Deploy, and the other ways to deploy beside it: each its own execution, followed to its end on the button
  const deployWhy = !swarmId && server && isAppHostOffline(server) ? t('apps.offlineApp', { name: server.name }) : undefined;
  // A protected request only asks for approval. Direct deployment requires the host now.
  const deployBlocked = !guarded && !!deployWhy;
  const notStartable = startBlocked(state, info);
  const startWhy =
    deployWhy ??
    (notStartable === 'deploy' ? t('apps.deployBeforeStart') : notStartable === 'running' ? t('apps.startWhenStopped') : undefined);
  const deployLabel = guarded ? t('approvals.requestDeploy') : info.last_deployed_at ? t('apps.redeploy') : t('apps.deploy');
  const deployAction: SplitAction = {
    id: 'deploy',
    label: deployLabel,
    working: guarded ? t('approvals.requesting') : t('work.deploying'),
    done: guarded ? t('approvals.requested') : t('work.deployed'),
    failed: t('parts.failed2'),
    icon: guarded ? <ShieldCheckIcon aria-hidden="true" /> : <RocketIcon aria-hidden="true" />,
    description: s?.config.pull ? t('apps.pullThenUp') : t('apps.composeUp'),
    run: () => runToEnd('DeployApp', { app: appId }),
  };
  const deployWays: SplitAction[] = [
    {
      id: 'if-changed',
      label: t('apps.deployIfChanged'),
      working: guarded ? t('approvals.requesting') : t('work.deploying'),
      done: guarded ? t('approvals.requested') : t('work.deployed'),
      failed: t('parts.failed2'),
      icon: <DiffIcon aria-hidden="true" />,
      description: t('apps.onlyWhatDiffers'),
      run: () => runToEnd('DeployApp', { app: appId, only_if_changed: true }),
    },
    // a swarm app's images are pulled by its nodes as it rolls: nothing to pull here
    ...(swarmId
      ? []
      : [
          {
            id: 'pull',
            label: t('apps.pullImagesOnly'),
            working: t('work.pulling'),
            done: t('work.pulled'),
            failed: t('parts.failed2'),
            icon: <DownloadIcon aria-hidden="true" />,
            description: t('apps.leavesItRunning'),
            run: () => runToEnd('PullApp', { app: appId }),
          },
        ]),
  ];

  const sourceWords: ReactNode = !s ? null : isImage ? (
    <Mono>{imageWords(s.config.service)}</Mono>
  ) : source === 'git' ? (
    <Mono>{`${s.config.repo ?? ''}${s.config.branch ? `@${s.config.branch}` : ''}`}</Mono>
  ) : source === 'host' ? (
    <span>{t('apps.hostFolderRunDirectory', { directory: s.config.directory })}</span>
  ) : (
    <span>{t('apps.writtenHere')}</span>
  );
  const where = swarm ?? server;
  const facts = s ? (
    <span className="flex min-w-0 flex-wrap items-baseline gap-x-4 gap-y-1">
      {where ? (
        <Fact k={swarm ? kindName('Swarm') : t('apps.server')}>
          <A
            href={hrefOf(swarm ? 'Swarm' : 'Server', where.id)}
            morph={false}
            className="text-foreground underline-offset-4 hover:underline"
          >
            {where.name}
          </A>
        </Fact>
      ) : null}
      <Fact k={t('apps.source')}>
        {sourceWords}
        {/* a compose file in Vigil is named by its source's word alone */}
        {!isImage && !isUi ? (
          <>
            <span aria-hidden="true">·</span>
            <Mono>{s.config.files?.length ? s.config.files.join(', ') : 'compose.yaml'}</Mono>
          </>
        ) : null}
      </Fact>
      {info.deployed_commit ? (
        <Fact k={t('apps.commitLabel')}>
          <Mono copy={info.deployed_commit}>{short(info.deployed_commit)}</Mono>
        </Fact>
      ) : null}
      {putBack?.how === 'auto' ? (
        <Fact className="text-warning-text">{t('apps.lastDeployRolledBackAgo', { ago: ago(putBack.run.start_ts) })}</Fact>
      ) : lastFailed ? (
        // a run a scan held up did not fail to deploy: nothing was deployed (its card on the Overview says why)
        heldUp ? (
          <Fact className="text-warning-text">{t('apps.lastHeldUp', { kind: heldUp.kind, ago: ago(lastFailed.start_ts) })}</Fact>
        ) : (
          <Fact className="text-destructive-text">{t('apps.lastDeployFailedAgo', { ago: ago(lastFailed.start_ts) })}</Fact>
        )
      ) : (
        <Fact k={putBack ? t('apps.rolledBackLabel') : t('apps.deployedLabel')}>
          <span>
            {info.last_deployed_at
              ? `${ago(info.last_deployed_at)}${lastBy ? ` ${t('apps.byLastby', { lastBy })}` : ''}`
              : t('apps.notDeployedYet')}
          </span>
        </Fact>
      )}
    </span>
  ) : undefined;

  const chips = (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      {count.of ? (
        <Badge variant="outline" data-services-up={count.up}>
          <BoxIcon aria-hidden="true" />
          {t('apps.upOfServices', { up: count.up, n: count.of })}
        </Badge>
      ) : null}
      {info.update_available && withUpdate.length ? <Badge variant="info">{t('apps.imageUpdates', { n: withUpdate.length })}</Badge> : null}
      <ProtectedChip id={r.item?.id ?? s?.id} />
      {secretsChanged.length ? <SecretsChangedChip type="App" id={appId} names={secretsChanged} /> : null}
    </span>
  );

  // Stop asks first: nothing it serves answers until it is started again
  const askStop = () =>
    s
      ? ask({
          title: t('apps.stopName', { name: s.name }),
          body: t('apps.itsVOnNameWhat', { n: count.of, name: server?.name ?? 'none' }),
          confirm: t('apppage.stopNameNow', { name: s.name }),
          cancel: t('apppage.keepItRunning'),
          danger: true,
        })
      : Promise.resolve(false);
  // on a phone the quieter actions fold into More, with their words: the header keeps Deploy and More (as a service's)
  const fold = useMediaQuery('(max-width: 39.99rem)') && !lacksDeploy;
  const folded: OwnItem[] =
    fold && s
      ? [
          ...(lacks('RestartApp', { app: s.id })
            ? []
            : [
                {
                  label: t('apps.restart'),
                  icon: RefreshIcon,
                  disabled: !running || !!deployWhy,
                  why: deployWhy ?? t('apps.itIsNotRunning'),
                  onSelect: () => void runExecution('RestartApp', { app: s.id }, s.name),
                },
              ]),
          // a swarm app is never started or stopped by hand (Core refuses): only re-rolled and deployed
          ...(swarmId
            ? []
            : running
              ? lacks('StopApp', { app: s.id })
                ? []
                : [
                    {
                      label: t('apps.stop'),
                      icon: StopIcon,
                      disabled: !!deployWhy,
                      why: deployWhy,
                      onSelect: () =>
                        void askStop().then((ok) => {
                          if (ok) void runExecution('StopApp', { app: s.id }, s.name);
                        }),
                    },
                  ]
              : lacks('StartApp', { app: s.id })
                ? []
                : [
                    {
                      label: t('apps.start'),
                      icon: PlayIcon,
                      disabled: !!startWhy,
                      why: startWhy,
                      onSelect: () => void runExecution('StartApp', { app: s.id }, s.name),
                    },
                  ]),
          { label: '', separator: true },
        ]
      : [];

  const actions = s ? (
    <>
      {/* the header's buttons are Etro's default height, the split button's (it has no other) */}
      {fold ? null : (
        <ExecButton
          name="RestartApp"
          params={{ app: s.id }}
          size="default"
          label={t('apps.restart')}
          icon={<RefreshIcon aria-hidden="true" />}
          disabled={!running || !!deployWhy}
          why={deployWhy ?? t('apps.itIsNotRunning')}
        />
      )}
      {/* a swarm app is never started or stopped by hand (Core refuses): only re-rolled and deployed */}
      {swarmId || fold ? null : running ? (
        // keyed: Start in its place is another button, with no seal of Stop's
        <ExecButton
          key="stop"
          name="StopApp"
          params={{ app: s.id }}
          size="default"
          label={t('apps.stop')}
          icon={<StopIcon aria-hidden="true" />}
          disabled={!!deployWhy}
          why={deployWhy}
          confirm={askStop}
        />
      ) : (
        <ExecButton
          key="start"
          name="StartApp"
          disabled={!!startWhy}
          why={startWhy}
          params={{ app: s.id }}
          size="default"
          label={t('apps.start')}
          icon={<PlayIcon aria-hidden="true" />}
        />
      )}
      {lacksDeploy ? null : deployBlocked ? (
        <ExecButton
          name="DeployApp"
          params={{ app: s.id }}
          variant="default"
          size="default"
          disabled
          why={deployWhy}
          label={deployLabel}
          icon={deployAction.icon}
        />
      ) : (
        <SplitButton label={t('apps.appActions')} moreLabel={t('apps.moreWaysToDeploy')} action={deployAction} variants={deployWays} />
      )}
      <ResourceMoreButton type="App" resource={s} items={[...folded, ...moreItems]} deleteBody={deleteBody} />
    </>
  ) : undefined;
  // the header's actions, first in the command bar (⌘K) while the page is open: what the person may do now
  usePageCommands(
    !s
      ? []
      : [
          ...(lacksDeploy || deployBlocked ? [] : [deployCommand(s, guarded)]),
          ...(running && !deployWhy && !lacks('RestartApp', { app: s.id }) ? [restartCommand(s)] : []),
          ...(swarmId || deployWhy
            ? []
            : running
              ? lacks('StopApp', { app: s.id })
                ? []
                : [
                    {
                      id: 'stop',
                      label: t('shell.stopName', { name: s.name }),
                      icon: <StopIcon aria-hidden="true" />,
                      // Stop asks first, as the header's button does
                      run: async () => {
                        if (await askStop()) void runExecution('StopApp', { app: s.id }, s.name);
                      },
                    },
                  ]
              : startWhy || lacks('StartApp', { app: s.id })
                ? []
                : [
                    {
                      id: 'start',
                      label: t('shell.startName', { name: s.name }),
                      icon: <PlayIcon aria-hidden="true" />,
                      runs: true,
                      run: () => void runExecution('StartApp', { app: s.id }, s.name),
                    },
                  ]),
        ],
  );

  const tabs = [
    { id: 'overview', label: t('apps.overview') },
    { id: 'services', label: t('apps.services'), count: count.of || undefined },
    { id: 'compose', label: isImage ? t('apps.image') : t('apps.compose') },
    { id: 'environment', label: t('apps.environment') },
    { id: 'logs', label: t('apps.logs') },
    { id: 'deploys', label: t('apps.runs') },
    { id: 'settings', label: t('apps.settings') },
  ];

  const redeploy = (
    <ExecButton
      name="DeployApp"
      params={{ app: appId }}
      disabled={deployBlocked}
      why={deployWhy}
      label={deployLabel}
      size="xs"
      icon={<RocketIcon aria-hidden="true" />}
    />
  );

  // what wants doing about the app as a whole, under its header
  const notes = s ? (
    <>
      {deployWhy && server ? (
        <Notice icon={AlertIcon} tone="warn">
          {guarded ? t('apps.requestWhenOffline', { name: server.name }) : deployWhy}{' '}
          <A className="inline-block underline underline-offset-2" href={`/servers/${server.id}?tab=settings`}>
            {t('apps.checkServer')}
          </A>
        </Notice>
      ) : null}
      {/* the check asks a registry and the server only while its last saver could still deploy it */}
      {info.update_held ? (
        <Notice icon={AlertIcon} tone="warn">
          {t('apps.notCheckedHeld', { held: info.update_held })}
        </Notice>
      ) : null}
      {info.update_available && sameTag.length ? (
        <Notice
          icon={DownloadIcon}
          tone="warn"
          action={
            <>
              {sameTag.map((svc) => (
                <ReleaseNotes
                  key={svc}
                  href={info.release_notes?.[svc]}
                  label={sameTag.length > 1 ? t('apps.svcReleaseNotes', { svc }) : undefined}
                />
              ))}
              {canExec ? (
                <ExecButton name="DeployApp" params={{ app: s.id, services: sameTag }} label={t('apps.updateThem')} size="xs" />
              ) : null}
            </>
          }
        >
          {t('apps.newerImagesOutFor', { names: sameTag.join(', ') })}
        </Notice>
      ) : null}
      {/* follow_tags: each service's newer tag, set by Vigil where it holds the tag, else for the person to change */}
      {(info.update_available
        ? ((info.tag_updates ?? []) as { service: string; from: string; to: string; apply?: string; why?: string }[])
        : []
      ).map((it) => (
        <Notice
          key={it.service}
          icon={DownloadIcon}
          tone="warn"
          action={
            <>
              <ReleaseNotes href={info.release_notes?.[it.service]} />
              {it.apply ? (
                canExec ? (
                  <ExecButton
                    name="DeployApp"
                    params={{ app: s.id, services: [it.service], follow: [it.service] }}
                    label={t('apps.updateToTo', { to: it.to })}
                    size="xs"
                  />
                ) : null
              ) : (
                <span className="text-ui text-muted-foreground">{t('apps.notSetByVigilWhy', { why: it.why })}</span>
              )}
            </>
          }
        >
          {t('apps.tagIsOut', { service: it.service, from: it.from, to: it.to })}
        </Notice>
      ))}
      {info.changed ? (
        <Notice
          icon={BranchIcon}
          action={canExec ? <ExecButton name="DeployApp" params={{ app: s.id }} label={t('apps.deployIt')} size="xs" /> : undefined}
        >
          <Msg
            k="apps.repoMoved"
            values={{ latest: short(info.latest_commit), deployed: short(info.deployed_commit), mono: (inner) => <Mono>{inner}</Mono> }}
          />
        </Notice>
      ) : null}
      {(info.missing_files ?? []).length ? (
        <Notice icon={AlertCircleIcon} tone="fail">
          {t('apps.missingFiles', { files: (info.missing_files ?? []).join(', ') })}
        </Notice>
      ) : null}
      {putBack && (putBack.how === 'auto' || fileDiffers) ? (
        <Notice
          icon={UndoIcon}
          tone="warn"
          action={
            <>
              {canExec ? redeploy : null}
              <A className={buttonVariants({ variant: 'ghost', size: 'xs' })} href={`/activity/${putBack.run.id}`} morph={false}>
                {t('parts.openTheRun')}
              </A>
            </>
          }
        >
          {putBack.how === 'auto'
            ? t('apps.putBackAuto', { differs: fileDiffers ? 'yes' : 'no' })
            : t('apps.putBackByHand', { who: putBack.run.operator_name ?? putBack.run.operator, ago: ago(putBack.run.start_ts) })}
        </Notice>
      ) : fileDiffers ? (
        // a deploy that failed with no way back may have started some of the saved file: then it is not said not to run
        <Notice icon={RocketIcon} tone={lastFailed && !heldUp ? 'warn' : 'info'} action={canExec ? redeploy : undefined}>
          {lastFailed && !heldUp ? t('apps.savedFileNotApplied') : t('apps.savedFileNotRunning')}
        </Notice>
      ) : savedSinceDeploy(s.id, info.last_deployed_at) ? (
        <Notice icon={RocketIcon} action={canExec ? redeploy : undefined}>
          {t('apps.savedRedeployToApply')}
        </Notice>
      ) : null}
    </>
  ) : null;

  let body: ReactNode = null;
  if (!s) body = r.fault ? <FaultNotice of={r} /> : null;
  else if (tab === 'overview')
    body = (
      <div className="grid gap-5">
        <SecretsChangedNotice type="App" id={s.id} names={secretsChanged} action={canExec && !lacksDeploy ? redeploy : undefined} />
        <LeaksNotice findings={s.leaks} onShow={(f) => setQuery({ tab: f === 'environment' ? 'environment' : 'compose' })} />
        <AppOverview
          app={s}
          info={info}
          swarmId={swarmId}
          isUi={isUi}
          canExec={canExec}
          canWrite={r.canWrite}
          where={where}
          state={state}
          lastDeploy={lastDeploy}
          services={services}
        />
      </div>
    );
  else if (tab === 'services')
    // each service in full: its container, ports and load (a swarm app: its services and their tasks); then the
    // checks that watch them after a deploy
    body = (
      <div className="grid gap-5">
        {swarmId ? (
          <ServicesPanel app={s} info={info} swarmId={swarmId} canExec={canExec} />
        ) : (
          <ServiceBoard app={s} info={info} canExec={canExec} services={services} />
        )}
        {s.config.checks?.length ? <ChecksSection id={s.id} canExec={canExec} count={s.config.checks.length} /> : null}
      </div>
    );
  else if (tab === 'compose')
    body = isImage ? (
      <ImageCompose app={s} canWrite={r.canWrite} save={saveMarked} />
    ) : (
      <Compose app={s} isUi={isUi} canWrite={r.canWrite} canExec={canExec} onSaved={() => r.refetch()} save={saveMarked} />
    );
  else if (tab === 'environment') body = <Environment app={s} save={saveMarked} onSaved={() => r.refetch()} />;
  else if (tab === 'logs')
    body = (s.permission?.specific ?? []).includes('Logs') ? (
      <Logs app={s} swarm={!!swarmId} services={services} />
    ) : (
      <Lacks
        what="Logs"
        on={t('apps.thisApp')}
        doing={t('parts.toReadItsLogs')}
        from={swarmId ? t('apps.itsSwarm') : t('apps.itsServer')}
      />
    );
  else if (tab === 'deploys') body = <Deploys app={s} state={state} history={history} canWrite={r.canWrite} />;
  else if (tab === 'settings')
    body = (
      <Columns
        main={
          <>
            <Settings app={s} save={saveMarked} />
            {/* approvals: who approves what on this app (everyone reads it; an admin sets it) */}
            <Protection type="App" id={s.id} name={s.name} />
          </>
        }
      />
    );

  // Core answered that it is not there (or not theirs), and no list has it: its page has nothing to be about
  if (r.gone) return <NotHere of={r} />;
  return (
    <Page kind="resource">
      {/* the header is drawn at once from the list and never replaced: a row flying into it needs it to stay */}
      <ResourceHeader
        morphKey={r.item?.id ?? id}
        type="App"
        title={<ResourceTitle type="App" resource={s} fallback={r.item?.name ?? id} />}
        titleText={s?.name ?? r.item?.name ?? id}
        state={state}
        chips={chips}
        facts={facts}
        actions={actions}
        tabs={tabs}
        tab={tab}
        onTabChange={pick}
      />
      {notes ? <div className="grid gap-2 px-5 pt-4 empty:hidden">{notes}</div> : null}
      <TabBody tab={tab}>{body}</TabBody>
      <Asking />
    </Page>
  );
}
