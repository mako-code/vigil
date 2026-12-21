/**
 * One service of an app. The header: the service's name and state, its replicas and ports as chips, its facts with
 * their labels (its app and server as links, its image, its container and how it is). Its Overview is the work beside
 * what it is: its containers when it runs more than one and its latest lines, beside them its load and its container
 * (ports, image, how it restarts); on a swarm its tasks and its latest lines. Then its logs as they happen, and what
 * Docker says about it (read for a person, then the JSON; on a swarm, the service as the swarm has it). Its runs are
 * the app's Runs tab. Its row or card in the app's services grows into this header (data-morph-key); the header is
 * drawn at once from the store's row and never replaced.
 *
 * Actions are the app's executions narrowed to this service (`services: [name]`): Restart and Stop or Start, Run… for
 * a one-off command, and Redeploy as the one filled action, a split button whose menu pulls its image first or
 * redeploys the whole app; destroying its container in the More menu. On a swarm, Core re-rolls a service on restart
 * and refuses the rest (start, stop, pull), deploy is the whole app's (docker stack deploy), and Run cannot join the
 * swarm's overlay network: none of those are offered there.
 */
import { cn } from '@/etro/lib/utils';
import type { ContainerListItem, SpecificPermission } from '@vigil/shared';
import { ContainerShell, TerminalBoundary } from '../components/LazyTerminal';
import { useMemo, useState, type MouseEvent, type ReactNode } from 'react';
import { Badge } from '@/etro/ui/badge';
import { Button, buttonVariants } from '@/etro/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/etro/ui/dropdown-menu';
import { ScrollCue } from '@/components/Table';
import { JsonViewer, type Json } from '@/etro/ui/json-viewer';
import { SplitButton, type SplitAction } from '@/etro/ui/split-button';
import {
  AlertCircleIcon,
  BracesIcon,
  ChevronRightIcon,
  ContainerIcon,
  DownloadIcon,
  ExternalIcon,
  EyeIcon,
  LayersIcon,
  LogsIcon,
  MoreVerticalIcon,
  PlayIcon,
  PlugIcon,
  RefreshIcon,
  RocketIcon,
  StopCircleIcon,
  StopIcon,
  TerminalIcon,
  TimerIcon,
  TrashIcon,
} from '@/etro/ui/icons';
import { composeLogSources, serviceContainers } from './app/service-data';
import { execute, read, write, ApprovalWaits, type ExecParams, type ExecuteName } from '../lib/api';
import { isAppHostOffline } from '../lib/destinations';
import { useResource } from '../lib/resource';
import { store, useList, type ListItem as StoreItem } from '../lib/store';
import { useFaultShown, useRead } from '../lib/reads';
import { approvals } from '../lib/approvals';
import { useValue } from '../lib/signal';
import { useLacksExecute } from '../lib/access';
import { useMediaQuery } from '../lib/media';
import { A, setQuery, useTab } from '../lib/router';
import { runExecution } from '../lib/run';
import { ago, short, tick } from '../lib/format';
import { hrefOf, containerKey, containerHref } from '../lib/paths';
import { kindName } from '../lib/kinds';
import { TYPE_ICON } from '../lib/icons';
import { Roll } from '@/etro/ui/roll';
import { ContainerStatus, useContainerTime } from '../lib/uptime';
import { Columns, Facts, Page, ResourceHeader, Section, TabBody } from '../components/page';
import { ExecButton, runEndToast, runStartToast, runWentWell, waitForRun } from '../components/run';
import { useWork } from '../components/use-work';
import { useAsk } from '../components/AskFirst';
import { StateMark } from '../components/StateMark';
import { Empty, Mono } from '../components/app-parts';
import { FaultNotice } from '../components/FaultNotice';
import { Lacks } from '../components/Lacks';
import { LiveLogs } from '../components/LiveLogs';
import { LiveFigures, type FigureSample } from '../components/LiveFigures';
import { ContainerInspect, restartWords } from '../components/ContainerInspect';
import { RunServiceDialog } from '../components/RunServiceDialog';
import { LogTail, portHref, publishedOf } from '../components/SidePanels';
import { execHref } from './fleet-shared';
import { t, Msg, lower } from '../i18n';
import { NotHere } from './NotFound';

/** the morph key a service's row and its page share */
export const serviceKey = (app: string, service: string) => `svc:${app}:${service}`;
export const serviceHref = (app: string, service: string) => `/apps/${encodeURIComponent(app)}/services/${encodeURIComponent(service)}`;
/** a container's page and the morph key its rows carry */

/** A swarm task's state as a state the marks know. */
export const taskState = (s: string) =>
  s === 'running'
    ? 'running'
    : s === 'failed' || s === 'rejected'
      ? 'Failed'
      : s === 'shutdown' || s === 'complete'
        ? 'Stopped'
        : s === 'orphaned' || s === 'remove'
          ? 'Removing'
          : 'Deploying';

/** A swarm service's state from its replicas. */
export const replicaState = (run: number, want: number) =>
  want === 0 ? 'Stopped' : run >= want ? 'running' : run === 0 ? 'Down' : 'Unhealthy';

/** start a run and follow it to its end: resolves when it ends well, rejects (and says why) when it does not */
async function runAndWait<N extends ExecuteName>(name: N, params: ExecParams<N>, what: string) {
  let id: string;
  try {
    id = (await execute(name, params)).id;
  } catch (e) {
    // approvals: asked for, not run (the app has said so, with a way to the request)
    if (e instanceof ApprovalWaits) return;
    runStartToast(name, params, e, what);
    throw e;
  }
  try {
    await waitForRun(id);
    runWentWell(name, params);
  } catch (e) {
    runEndToast(name, e, params);
    throw e;
  }
}

const TABS = ['overview', 'logs', 'inspect', 'shell'] as const;
type Tab = (typeof TABS)[number];

export function ServicePage({ app, service }: { app: string; service: string }) {
  const r = useResource('App', app);
  const s = r.full;
  const item = r.item;
  const appId = s?.id ?? item?.id ?? app;
  const swarm = !!(item?.info?.swarm_id || s?.config.swarm_id);
  const project = (item?.info?.project_name as string | undefined) ?? s?.name ?? '';
  const perm = s?.permission;
  const may = (specific: SpecificPermission) => (perm?.specific ?? []).includes(specific);
  const tab: Tab = useTab(TABS);
  const pick = (it: string) => setQuery({ tab: it === 'overview' ? null : it });
  const serverId = (s?.config.server_id ?? item?.info?.server_id) as string | undefined;
  const server = useList('Server').find((x) => x.id === serverId);
  const changed = useValue(store.containersTick);
  useValue(tick);

  const declared = useRead(
    () => read('ListAppServices', { app: appId }),
    r.gone ? null : [appId, serverId, server?.state, server?.info.docker, item?.info?.services],
    { refreshTick: changed, fallback: [] },
  );
  const svc = (declared.value ?? []).find((x) => x.service === service);
  const containers = useMemo(() => serviceContainers(svc), [svc]);
  const container = svc?.container ?? null;

  // a swarm app: the service and its tasks as the swarm sees them, read again every 5 s
  const swarmInfo = useRead(() => read('InspectAppSwarm', { app: appId }), swarm && s ? [appId] : null, {
    refreshTick: changed,
    pollMs: 5000,
    fallback: { services: [], tasks: [] },
  });
  const swarmService = swarmInfo.value?.services.find((x) => x.name === `${project}_${service}`);
  // the tasks that should run first (by replica), then the ones they replaced, newest first
  const current = (it: any) => (it.desired_state === 'running' ? 0 : 1);
  const tasks = (swarmInfo.value?.tasks ?? [])
    .filter((x) => x.service_id === swarmService?.id)
    .sort((a, b) => current(a) - current(b) || (current(a) ? b.updated - a.updated : (a.slot ?? 0) - (b.slot ?? 0)));

  // Core learns the declarations from the agent. A disconnected draft can have no inventory at all.
  const offline = !swarm && isAppHostOffline(server);
  const absent = !swarm && !!s && !!declared.value && !declared.fault && !svc;
  const unverified = absent && (offline || (!declared.value?.length && !s.info.latest_services && !s.info.deployed_services?.length));
  const refresh = useWork();
  const retry = async () => {
    // Reconnecting alone may leave the original draft's cache empty. Ask the agent to read the files again.
    if (!offline) {
      const result = await refresh.run(() => write('RefreshApp', { app: appId }));
      if (!result.ok) return runEndToast('RefreshApp', result.error);
    }
    declared.refetch();
  };
  const unknown = swarm
    ? !!swarmInfo.value && !swarmInfo.fault && !swarmService && !((item?.info?.services ?? []) as string[]).includes(service)
    : absent && !unverified;
  const showService = swarm ? !unknown : !!svc;
  const state = (() => {
    if (!showService) return undefined;
    if (swarm)
      return swarmService
        ? replicaState(swarmService.replicas_running, swarmService.replicas_desired)
        : swarmInfo.value
          ? 'Down'
          : undefined;
    if (!declared.value) return undefined;
    return container ? (container.health === 'unhealthy' ? 'unhealthy' : container.state) : 'Down';
  })();
  const running = ['running', 'restarting', 'unhealthy'].includes(state ?? '');
  const params = { app: appId, services: [service] };
  const image = String(svc?.image || swarmService?.image || '').split('@')[0]!;
  const ports = ((container?.ports ?? []) as any[])
    .filter((x) => x.public_port)
    .map((x) => `${x.public_port}→${x.private_port}`)
    .filter((x, i, a) => a.indexOf(x) === i);

  const [runOpen, setRunOpen] = useState(false);
  const { ask, Asking } = useAsk();
  const lacks = useLacksExecute();
  const known = !!(svc || swarmService);
  const deploy = (): Promise<void> => runAndWait('DeployApp', params, service);
  const deployLabel = container ? t('swarm.redeployThisService') : t('swarm.deployThisService');
  useValue(approvals.policies);
  useValue(approvals.glass);
  const guarded = approvals.asksFirst(s?.id, 'deploy');
  const words = {
    working: guarded ? t('approvals.requesting') : t('work.deploying'),
    done: guarded ? t('approvals.requested') : t('work.deployed'),
    failed: t('parts.failed2'),
  };
  const splitMain: SplitAction = {
    id: 'deploy',
    label: guarded ? t('approvals.requestDeploy') : container ? t('swarm.redeploy') : t('swarm.deploy'),
    ...words,
    icon: <RocketIcon aria-hidden="true" />,
    run: deploy,
  };
  /** the other ways to redeploy it, in the split button's menu */
  const deployWays: SplitAction[] = [
    {
      id: 'service',
      label: deployLabel,
      description: t('swarm.composeUp'),
      ...words,
      icon: <RocketIcon aria-hidden="true" />,
      run: deploy,
    },
    {
      id: 'pull',
      label: t('swarm.pullItsImageOnly'),
      description: t('swarm.leavesItRunning'),
      working: t('work.pulling'),
      done: t('work.pulled'),
      failed: t('parts.failed2'),
      icon: <DownloadIcon aria-hidden="true" />,
      run: () => runAndWait('PullApp', params, service),
    },
    {
      id: 'app',
      label: t('swarm.redeployTheWholeApp'),
      description: s?.name,
      ...words,
      icon: <LayersIcon aria-hidden="true" />,
      run: () => runAndWait('DeployApp', { app: appId }, s?.name ?? ''),
    },
  ];
  const destroy = async () => {
    const ok = await ask({
      title: t('swarm.destroyServiceSContainer', { service }),
      body: t('swarm.dockerComposeDownForThis'),
      confirm: t('swarm.destroyContainer'),
      danger: true,
    });
    if (ok) void runExecution('DestroyApp', params, service);
  };

  // on a phone the quieter actions fold into More, with their words: the header keeps Redeploy and More
  const fold = useMediaQuery('(max-width: 39.99rem)') && !lacks('DeployApp', params);
  const stop = () =>
    ask({
      title: t('apps.stopName', { name: service }),
      body: t('apppage.svcStopBody'),
      confirm: t('swarm.stop'),
      danger: true,
    });
  const folded =
    fold && !swarm ? (
      <>
        {lacks('RestartApp', params) ? null : (
          <DropdownMenuItem disabled={!container} onClick={() => void runExecution('RestartApp', params, service)}>
            <RefreshIcon aria-hidden="true" />
            {t('swarm.restart')}
          </DropdownMenuItem>
        )}
        {running ? (
          lacks('StopApp', params) ? null : (
            <DropdownMenuItem
              onClick={async () => {
                if (await stop()) void runExecution('StopApp', params, service);
              }}
            >
              <StopIcon aria-hidden="true" />
              {t('swarm.stop')}
            </DropdownMenuItem>
          )
        ) : lacks('StartApp', params) ? null : (
          <DropdownMenuItem disabled={!container} onClick={() => void runExecution('StartApp', params, service)}>
            <PlayIcon aria-hidden="true" />
            {t('swarm.start')}
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onClick={() => setRunOpen(true)}>
          <TerminalIcon aria-hidden="true" />
          {t('swarm.run')}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
      </>
    ) : null;

  // the header's buttons are Etro's default height, the split button's (it has no other)
  const actions =
    s && r.canExecute && showService ? (
      <div role="group" aria-label={t('swarm.serviceActions')} className="flex flex-wrap items-center gap-2">
        {fold && !swarm ? null : (
          <ExecButton
            name="RestartApp"
            params={params}
            size="default"
            label={t('swarm.restart')}
            icon={<RefreshIcon aria-hidden="true" />}
            disabled={swarm ? !swarmService : !container}
          />
        )}
        {!swarm ? (
          <>
            {fold ? null : running ? (
              <ExecButton
                name="StopApp"
                params={params}
                size="default"
                label={t('swarm.stop')}
                icon={<StopIcon aria-hidden="true" />}
                confirm={stop}
              />
            ) : (
              <ExecButton
                name="StartApp"
                params={params}
                size="default"
                label={t('swarm.start')}
                icon={<PlayIcon aria-hidden="true" />}
                disabled={!container}
              />
            )}
            {/* docker compose run cannot join a swarm app's overlay network: Run is compose only */}
            {fold ? null : (
              <Button variant="outline" onClick={() => setRunOpen(true)}>
                <TerminalIcon aria-hidden="true" />
                {t('swarm.run')}
              </Button>
            )}
            {!lacks('DeployApp', params) ? (
              <SplitButton label={splitMain.label} moreLabel={t('swarm.otherWaysToDeployIt')} action={splitMain} variants={deployWays} />
            ) : null}
            <DropdownMenu>
              <DropdownMenuTrigger render={<Button variant="ghost" size="icon" aria-label={t('swarm.more')} title={t('swarm.more')} />}>
                <MoreVerticalIcon aria-hidden="true" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-56">
                {folded}
                <DropdownMenuItem variant="destructive" disabled={!container} onClick={() => void destroy()}>
                  <TrashIcon aria-hidden="true" />
                  {t('swarm.destroyItsContainer')}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        ) : (
          <ExecButton
            name="DeployApp"
            params={{ app: appId }}
            size="default"
            label={t('swarm.redeployTheApp')}
            variant="default"
            icon={<RocketIcon aria-hidden="true" />}
          />
        )}
      </div>
    ) : undefined;

  const chips = known ? (
    <>
      {swarm ? (
        <Badge variant="outline">
          <LayersIcon aria-hidden="true" />
          {swarmService
            ? t('swarm.replicasRunningOfReplicasDesired', {
                replicas_running: swarmService.replicas_running,
                replicas_desired: swarmService.replicas_desired,
              })
            : t('swarm.notOnTheSwarm')}
        </Badge>
      ) : null}
      {ports.length ? (
        <Badge variant="outline">
          <PlugIcon aria-hidden="true" />
          {ports.slice(0, 2).join(', ')}
        </Badge>
      ) : null}
      {svc?.update_available ? <Badge variant="info">{t('swarm.newerImage')}</Badge> : null}
    </>
  ) : undefined;

  // its facts, each with its label: its app and server, its image, its container and how it is
  const fact = (k: string, v: ReactNode) => (
    <span className="inline-flex min-w-0 items-baseline gap-1.5">
      <span className="text-muted-foreground">{k}</span>
      {v}
    </span>
  );
  const link = 'text-foreground hover:text-mark';
  const facts = (
    <span className="flex min-w-0 flex-wrap gap-x-5 gap-y-1 text-ui">
      {fact(
        kindName('App'),
        <A href={`/apps/${encodeURIComponent(appId)}`} morph={false} className={link}>
          {s?.name ?? item?.name ?? ''}
        </A>,
      )}
      {server && !swarm
        ? fact(
            t('apps.server'),
            <A href={hrefOf('Server', server.id)} morph={false} className={link}>
              {server.name}
            </A>,
          )
        : null}
      {known && image ? fact(t('apps.image'), <Mono copy={image}>{image}</Mono>) : null}
      {known && !swarm && container
        ? fact(
            t('apps.containerLabel'),
            <>
              <Mono copy={container.name}>{container.name}</Mono>
              <span className="text-muted-foreground">
                · <ContainerStatus container={container} />
              </span>
            </>,
          )
        : null}
      {known && swarm && swarmService ? (
        // its replicas are the chip's; a global service says so
        <span className="text-muted-foreground">
          {t('swarm.globalUpdated', { global: /^global$/i.test(swarmService.mode ?? '') ? 'yes' : 'no', ago: ago(swarmService.updated) })}
        </span>
      ) : null}
    </span>
  );

  if (r.gone) return <NotHere of={r} />;
  return (
    <Page kind="resource">
      {/* the morph target: the service's row grows into it; drawn from the store's row at once, never replaced */}
      <ResourceHeader
        morphKey={serviceKey(appId, service)}
        title={
          <span className="inline-flex max-w-full min-w-0 items-center gap-2.5">
            <ContainerIcon aria-hidden="true" className="size-6 shrink-0 text-muted-foreground" />
            <span className="min-w-0 truncate">{service}</span>
          </span>
        }
        titleText={service}
        state={state}
        chips={chips}
        facts={facts}
        actions={actions}
        tabs={
          s && showService
            ? [
                { id: 'overview', label: t('swarm.overview') },
                { id: 'logs', label: t('swarm.logs') },
                // a shell in its container, for those with Terminal (on a swarm, while a task runs on this server)
                ...(may('Terminal') && (!swarm || container) ? [{ id: 'shell', label: t('swarm.shell') }] : []),
                { id: 'inspect', label: t('swarm.inspect') },
              ]
            : undefined
        }
        tab={tab}
        onTabChange={pick}
      />
      <div className="grid gap-3 px-5 pt-4 empty:hidden">
        <FaultNotice of={declared} />
        {swarm ? <FaultNotice of={swarmInfo} /> : null}
      </div>
      {unverified ? (
        <div className="px-5 pt-5" data-page-part="1" role="status">
          <Empty
            icon={PlugIcon}
            title={t('swarm.serviceUnverified')}
            line={offline && server ? t('swarm.checkServiceHost', { name: server.name }) : t('swarm.serviceListPending')}
            action={
              <div className="flex flex-wrap justify-center gap-2">
                {offline && server ? (
                  <A href={`/servers/${server.id}?tab=settings`} className={buttonVariants({ variant: 'outline', size: 'sm' })}>
                    {t('apps.checkServer')}
                  </A>
                ) : null}
                <Button variant="outline" size="sm" working={refresh.working || declared.loading} onClick={() => void retry()}>
                  {t('app.tryAgain')}
                </Button>
              </div>
            }
          />
        </div>
      ) : unknown ? (
        <div className="px-5 pt-5" data-page-part="1">
          <Empty
            icon={LayersIcon}
            title={t('swarm.nameHasNoServiceNamed', { name: s?.name ?? t('swarm.thisApp'), service })}
            line={t('swarm.itsComposeFileDeclaresNo')}
            action={
              <A href={`/apps/${encodeURIComponent(appId)}?tab=services`} className={buttonVariants({ variant: 'outline', size: 'sm' })}>
                {t('swarm.itsServices')}
              </A>
            }
          />
        </div>
      ) : s && showService ? (
        <TabBody tab={tab}>
          {tab === 'overview' ? (
            <Overview
              app={appId}
              service={service}
              container={container}
              containers={containers}
              canInspect={may('Inspect')}
              canLogs={may('Logs')}
              server={server}
              swarm={swarm}
              tasks={tasks}
              tasksLoading={!swarmInfo.value}
              onTab={pick}
            />
          ) : tab === 'logs' ? (
            perm && !may('Logs') ? (
              <Lacks
                what="Logs"
                on={t('swarm.thisApp2')}
                doing={t('parts.toReadItsLogs')}
                from={swarm ? t('swarm.itsSwarm') : t('swarm.itsServer')}
              />
            ) : swarm || containers.length ? (
              // a swarm service: followed through the manager, every node's tasks together
              <LiveLogs
                sources={
                  swarm
                    ? [{ source: service, service, follow: 'service' as const, scope: { app: appId } }]
                    : composeLogSources(appId, service, containers)
                }
                label={t('swarm.serviceLogs', { service })}
                fill
                height={420}
              />
            ) : (
              <Empty icon={LogsIcon} title={t('swarm.noLogsYet')} line={t('swarm.deployTheServiceAndIts')} />
            )
          ) : tab === 'shell' ? (
            perm && !may('Terminal') ? (
              <Lacks what="Terminal" on={t('swarm.thisApp2')} doing={t('parts.toOpenAShellInA')} from={t('swarm.itsServer')} />
            ) : (
              <TerminalBoundary>
                <ContainerShell
                  scope={{ app: appId }}
                  container={container?.name ?? ''}
                  running={!!container && container.state === 'running'}
                  fullHref={(sh) => execHref({ app: appId }, container?.name ?? '', sh)}
                  fullKey={`exec::${container?.name ?? ''}`}
                  notRunning={t('swarm.startTheServiceAndA')}
                />
              </TerminalBoundary>
            )
          ) : swarm ? (
            <SwarmInspect app={appId} service={service} canInspect={may('Inspect')} />
          ) : (
            <ContainerFacts app={appId} service={service} container={container} canInspect={may('Inspect')} server={serverId} />
          )}
        </TabBody>
      ) : null}
      {s ? (
        <RunServiceDialog
          open={runOpen}
          onClose={() => setRunOpen(false)}
          app={{ id: appId, name: s.name }}
          services={[service]}
          service={service}
          canType={may('Terminal')}
        />
      ) : null}
      <Asking />
    </Page>
  );
}

// ---------------------------------------------------------------- overview
/** the log tail's length: longer on a tall window (a large display) */
const tailLines = typeof window !== 'undefined' && window.innerHeight >= 1300 ? 16 : 10;

function UptimeFigure({ container, startedAt }: { container: ContainerListItem; startedAt?: string }) {
  const { span } = useContainerTime(container, startedAt);
  return span ? (
    <Roll k={span} nowrap>
      {span}
    </Roll>
  ) : (
    <>—</>
  );
}

/**
 * A service at a glance: the work in the main column, what it is in the side column.
 *   its load         the key figures: where it stands (up for how long, or how it ended), CPU, memory, network
 *   Its containers   when it runs more than one (each opens its container's page)
 *   Latest lines     the last lines it printed, live
 *   Its container    its ports (a web port a link), its image, how it restarts, its health, its networks and volumes,
 *                    when the app last deployed (its runs are the app's Deploys tab, a link)
 * On a swarm: its tasks (each replica on its node), then its latest lines.
 */
function Overview(p: {
  app: string;
  service: string;
  container: any;
  containers: ContainerListItem[];
  canInspect: boolean;
  canLogs: boolean;
  server?: StoreItem;
  swarm: boolean;
  tasks: any[];
  tasksLoading: boolean;
  onTab: (it: string) => void;
}) {
  const c = p.container;
  const item = useList('App').find((x) => x.id === p.app);
  // how it restarts is Docker's (docker inspect), read when this person may inspect it
  const inspect = useRead(
    () => read('InspectAppContainer', { app: p.app, service: p.service }),
    p.canInspect && c && !p.swarm ? [p.app, p.service, c.id] : null,
  );
  const toLogs = (e: MouseEvent) => {
    e.preventDefault();
    p.onTab('logs');
  };
  if (p.swarm)
    return (
      <div className="grid min-w-0 gap-5">
        <Tasks tasks={p.tasks} loading={p.tasksLoading} />
        {p.canLogs ? (
          <LogTail
            sources={[{ source: p.service, service: p.service, follow: 'service' as const, scope: { app: p.app } }]}
            label={t('swarm.serviceTheLatestLogLines', { service: p.service })}
            href="?tab=logs"
            onOpen={toLogs}
            lines={tailLines}
            empty={t('swarm.nothingPrintedYet')}
          />
        ) : null}
      </div>
    );
  if (!c) return <Empty icon={ContainerIcon} title={t('swarm.noContainerYet')} line={t('swarm.deployTheServiceAndIts2')} />;
  const isRunning = c.state === 'running';
  const exited = /^Exited \((\d+)\)/.exec(c.status ?? '');
  const host = p.server?.info?.public_address || location.hostname;
  const ports = publishedOf(c.ports);
  const policy = inspect.value?.HostConfig?.RestartPolicy?.Name;
  const load = async (): Promise<FigureSample | null> => {
    const xs = await read('GetAppStats', { app: p.app });
    const x = xs.find((y) => y.service === p.service || y.name === c.name);
    return x
      ? { cpu: x.cpu_perc, mem_mb: x.mem_used_mb, mem_limit_mb: x.mem_limit_mb, rx: x.net_rx_bps, tx: x.net_tx_bps, pids: x.pids }
      : null;
  };
  const rows: [string, ReactNode][] = [
    [
      t('apps.ports'),
      ports.length ? (
        <span className="inline-flex flex-wrap gap-x-3 gap-y-0.5 tabular-nums">
          {ports.map((x) => {
            const href = portHref(host, x);
            return href ? (
              <a
                key={`${x.public}/${x.type}`}
                href={href}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-foreground hover:text-mark"
              >
                {href.replace(/^https?:\/\//, '')} → {x.private}
                <ExternalIcon aria-hidden="true" className="size-3.5" />
              </a>
            ) : (
              <span key={`${x.public}/${x.type}`}>{`${x.public} → ${x.private}/${x.type}`}</span>
            );
          })}
        </span>
      ) : (
        t('swarm.nonePublished')
      ),
    ],
    [t('apps.image'), <Mono copy={c.image}>{String(c.image).split('@')[0]}</Mono>],
    [t('swarm.restarts'), policy === undefined ? undefined : restartWords(policy)],
    [t('swarm.health'), c.health && c.health !== 'none' ? t('swarm.healthState', { health: c.health }) : t('swarm.noHealthCheck')],
    [(c.networks ?? []).length > 1 ? t('parts.networks') : t('parts.network'), (c.networks ?? []).join(', ') || undefined],
    [t('swarm.volumes'), (c.volumes ?? []).length ? (c.volumes ?? []).join(', ') : undefined],
    [
      t('swarm.deployed'),
      item?.info?.last_deployed_at ? (
        <Msg
          k="swarm.agoWithItsAppThe"
          values={{
            ago: ago(item.info.last_deployed_at),
            link: (inner) => (
              <A
                href={`/apps/${encodeURIComponent(p.app)}?tab=deploys`}
                morph={false}
                className="text-foreground underline-offset-4 hover:text-mark hover:underline"
              >
                {inner}
              </A>
            ),
          }}
        />
      ) : undefined,
    ],
  ];
  return (
    <Columns
      main={
        <>
          {/* more than one container (it is scaled): each opens its own page */}
          {p.containers.length > 1 ? (
            <Section
              title={t('swarm.itsContainers')}
              description={t('swarm.filtercountOfContainerscountRunning', {
                filterCount: p.containers.filter((x) => x.state === 'running').length,
                containersCount: p.containers.length,
              })}
              flush
            >
              <div className="grid divide-y divide-border">
                {p.containers.map((x) => {
                  const body = (
                    <>
                      <StateMark state={x.health === 'unhealthy' ? 'unhealthy' : x.state} bare />
                      <span className="grid min-w-0 flex-1 gap-0.5">
                        <span className="truncate text-ui font-medium text-foreground">{x.name}</span>
                        <span className="truncate text-meta text-muted-foreground">
                          <ContainerStatus container={x} />
                        </span>
                      </span>
                      {p.server ? <ChevronRightIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" /> : null}
                    </>
                  );
                  return p.server ? (
                    <A
                      key={x.name}
                      href={containerHref(p.server.id, x.name)}
                      data-morph-key={containerKey(p.server.id, x.name)}
                      className="flex min-w-0 items-center gap-3 px-5 py-2.5 hover:bg-accent focus-visible:focus-ring"
                    >
                      {body}
                    </A>
                  ) : (
                    <div key={x.name} className="flex min-w-0 items-center gap-3 px-5 py-2.5">
                      {body}
                    </div>
                  );
                })}
              </div>
            </Section>
          ) : null}
          {p.canLogs ? (
            <LogTail
              sources={composeLogSources(p.app, p.service, p.containers)}
              label={t('swarm.serviceTheLatestLogLines', { service: p.service })}
              href="?tab=logs"
              onOpen={toLogs}
              lines={tailLines}
              empty={t('swarm.nothingPrintedYet')}
            />
          ) : null}
        </>
      }
      side={
        <>
          <LiveFigures
            label={p.service}
            chart={40}
            active={isRunning}
            read={load}
            idle={exited ? t('swarm.exitedWithCodeExited', { exited: exited[1] }) : t('swarm.notRunning')}
            lead={
              isRunning
                ? {
                    icon: TimerIcon,
                    label: t('swarm.upFor'),
                    figure: <UptimeFigure container={c} startedAt={inspect.value?.State?.StartedAt} />,
                    line:
                      c.health && c.health !== 'none'
                        ? t('swarm.healthHealth', { health: lower(t('swarm.healthState', { health: c.health })) })
                        : t('swarm.noHealthCheck2'),
                  }
                : {
                    icon: exited ? AlertCircleIcon : StopCircleIcon,
                    label: exited ? t('swarm.exited') : t('swarm.stopped'),
                    figure: exited ? t('parts.codeN', { code: exited[1] }) : '—',
                    line: (c.status ?? '').replace(/^Exited \(\d+\) /, ''),
                    state: exited && exited[1] !== '0' ? 'fail' : 'quiet',
                  }
            }
          />
          <Section
            title={t('swarm.itsContainer')}
            actions={
              p.server ? (
                <A
                  href={containerHref(p.server.id, c.name)}
                  data-morph-key={containerKey(p.server.id, c.name)}
                  className={cn(buttonVariants({ variant: 'ghost', size: 'xs' }))}
                >
                  {t('swarm.openTheContainer')}
                </A>
              ) : undefined
            }
          >
            <Facts rows={rows.filter(([, v]) => v !== undefined)} />
          </Section>
        </>
      }
    />
  );
}

// ---------------------------------------------------------------- inspect
/** What Docker says about its container (read for a person, then the JSON); the Inspect permission is the app's. */
function ContainerFacts(p: { app: string; service: string; container: any; canInspect: boolean; server?: string }) {
  const inspect = useRead(
    () => read('InspectAppContainer', { app: p.app, service: p.service }),
    p.canInspect && p.container ? [p.app, p.service, p.container.id] : null,
  );
  useFaultShown(inspect.fault);
  const c = p.container;
  if (!c) return <Empty icon={ContainerIcon} title={t('swarm.noContainer')} line={t('swarm.thisServiceHasNoContainer')} />;
  if (!p.canInspect)
    return <Empty icon={EyeIcon} title={t('swarm.inspectNeedsTheInspectPermission')} line={t('swarm.askForInspectOnThis')} />;
  if (inspect.fault) return <Empty icon={BracesIcon} title={t('swarm.dockerSaidNothing')} line={inspect.fault.message} />;
  if (inspect.value === undefined)
    return (
      <p role="status" className="text-ui text-muted-foreground">
        {t('swarm.readingWhatDockerSaysAbout')}
      </p>
    );
  return (
    <ContainerInspect
      value={inspect.value}
      server={p.server}
      loading={inspect.loading}
      onReload={inspect.refetch}
      note={t('swarm.dockerInspectNameSecretValues', { name: c.name })}
    />
  );
}

// ---------------------------------------------------------------- swarm
/** A swarm service's tasks: each replica's mark and node, its state and message, when it changed. */
function Tasks(p: { tasks: any[]; loading?: boolean }) {
  if (!p.tasks.length)
    return (
      <Empty
        icon={TYPE_ICON.Swarm}
        title={p.loading ? t('swarm.readingTheSwarm') : t('swarm.noTasks')}
        line={t('swarm.aTaskIsOneReplica')}
      />
    );
  const live = p.tasks.filter((x) => x.desired_state === 'running').length;
  return (
    <Section title={t('swarm.tasks')} description={t('swarm.liveWantedRunningNReplaced', { live, n: p.tasks.length - live })} flush>
      <ul aria-label={t('swarm.tasks')} className="grid divide-y divide-border">
        {p.tasks.map((x) => (
          <li key={x.id} className={`flex min-w-0 items-start gap-3 px-5 py-3 ${x.desired_state !== 'running' ? 'opacity-70' : ''}`}>
            <ContainerIcon aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
            {/* its state beside its name, when it changed in its line: nothing waits at the row's far end */}
            <span className="grid min-w-0 flex-1 gap-0.5">
              <span className="inline-flex min-w-0 items-center gap-2 text-ui font-medium">
                {t('swarm.replicaSlot', { slot: x.slot ?? '·' })}
                <StateMark state={taskState(x.state)} />
              </span>
              <span className={`min-w-0 text-meta ${x.error ? 'text-destructive-text' : 'text-muted-foreground'}`}>
                {x.node_name ?? short(x.node_id)} · {x.state}
                {x.desired_state !== x.state ? ` → ${x.desired_state}` : ''}
                {x.error || x.message ? ` · ${x.error || x.message}` : ''} · <span className="tabular-nums">{ago(x.updated)}</span>
              </span>
            </span>
          </li>
        ))}
      </ul>
    </Section>
  );
}

function SwarmInspect(p: { app: string; service: string; canInspect: boolean }) {
  const data = useRead(() => read('InspectAppSwarmService', { app: p.app, service: p.service }), p.canInspect ? [p.app, p.service] : null);
  useFaultShown(data.fault);
  if (!p.canInspect)
    return <Empty icon={EyeIcon} title={t('swarm.inspectNeedsTheInspectPermission')} line={t('swarm.askForInspectOnThis2')} />;
  if (data.fault) return <Empty icon={BracesIcon} title={t('swarm.theSwarmSaidNothing')} line={data.fault.message} />;
  if (data.value === undefined)
    return (
      <p role="status" className="text-ui text-muted-foreground">
        {t('swarm.readingTheServiceFromThe')}
      </p>
    );
  return (
    <Section title={t('swarm.theServiceAsTheSwarm')} description={t('swarm.dockerServiceInspect')}>
      <ScrollCue box="[data-slot=json-viewer]" lines>
        <JsonViewer value={data.value as Json} label={t('swarm.service')} depth={1} className="max-h-[720px] overflow-auto" />
      </ScrollCue>
    </Section>
  );
}
