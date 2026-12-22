/**
 * A sandbox: a microsandbox microVM on a server, booted from an image, with its own kernel. What runs (its size,
 * network, ports as links when they are bound to every interface, live CPU and memory), its log as it happens, a
 * shell in it (msb exec -t), a one-off command with its output, every run, what msb records of it, and its settings.
 *
 * The header (the morph target, drawn at once from the list's row): its name and state, its size as a chip, its facts
 * with their labels (server, image, its name in msb, when it deployed, no outbound internet); the actions: Start or Stop
 * (Stop asks first), Restart, Deploy as the one filled button, then More (Destroy, which asks first, set apart before the
 * shared rename, copy, tags, export, delete). Under it, what wants doing about the sandbox as a whole (its server cannot
 * run sandboxes; its settings name another server or name than it runs as, with Deploy now), then its seven tabs: the
 * Overview (sandbox/Overview), Logs, Terminal (sandbox/Shell, fetched with xterm when the tab opens), Run
 * (sandbox/RunCommand), Runs, Inspect (for those with Inspect), Settings (sandbox/Settings).
 */
import { cn } from '@/etro/lib/utils';
import { lazyTranslated } from '../i18n/lazy';
import { TerminalBoundary } from '../components/LazyTerminal';
import { Badge } from '@/etro/ui/badge';
import { buttonVariants } from '@/etro/ui/button';
import { ScrollCue } from '@/components/Table';
import { JsonViewer, type Json } from '@/etro/ui/json-viewer';
import {
  AlertIcon,
  BracesIcon,
  LogsIcon,
  MemoryChipIcon,
  PlayIcon,
  RefreshIcon,
  RocketIcon,
  StopIcon,
  TerminalIcon,
  TrashIcon,
} from '@/etro/ui/icons';
import { useResource } from '../lib/resource';
import { read } from '../lib/api';
import { useList } from '../lib/store';
import { useValue } from '../lib/signal';
import { useRead } from '../lib/reads';
import { A, setQuery, useTab } from '../lib/router';
import { runExecution } from '../lib/run';
import { useLacksExecute } from '../lib/access';
import { useMediaQuery } from '../lib/media';
import { saidOr } from '../lib/alert-said';
import { hrefOf } from '../lib/paths';
import { ago, tick } from '../lib/format';
import { Page, ResourceHeader, Section, TabBody } from '../components/page';
import { ExecButton } from '../components/run';
import { useAsk } from '../components/AskFirst';
import { usePageCommands } from '../shell/page-commands';
import { Notice } from '../components/Notice';
import { Empty, Mono } from '../components/app-parts';
import { FaultNotice } from '../components/FaultNotice';
import { LiveLogs } from '../components/LiveLogs';
import { RunBrowser } from '../components/RunBrowser';
import { RunBars, runFacts } from '../components/SidePanels';
import { ResourceMoreButton, ResourceTitle, type OwnItem } from '../components/ResourceMenu';
import { memWords } from '../components/ListCells';
import { useTargetRuns } from '../lib/target-runs';
import { Overview } from './sandbox/Overview';
import { RunCommand } from './sandbox/RunCommand';
import { Settings } from './sandbox/Settings';
import { MOVING, UP, type SandboxRecord } from './sandbox/shape';
import { t } from '../i18n';
import { NotHere } from './NotFound';

/** the shell and its terminal (xterm) come in a chunk of their own, fetched when the Terminal tab opens */
const SandboxShell = lazyTranslated(() => import('./sandbox/Shell').then((m) => ({ default: m.SandboxShell })));

const TABS = ['overview', 'logs', 'terminal', 'run', 'runs', 'inspect', 'settings'] as const;

/** A quiet fact of the header with its label. */
function Fact({ k, children }: { k?: string; children: React.ReactNode }) {
  return (
    <span className="inline-flex min-w-0 items-baseline gap-1.5">
      {k ? <span className="text-muted-foreground">{k}</span> : null}
      {children}
    </span>
  );
}

export function SandboxPage({ id }: { id: string }) {
  useValue(tick);
  const r = useResource('Sandbox', id);
  const sb = r.full;
  const info = r.item?.info;
  const lastDeployed = info?.last_deployed_at ?? sb?.info.last_deployed_at;
  const state = r.item?.state ?? sb?.state;
  const tab = useTab(TABS);
  const pick = (it: string) => setQuery({ tab: it === 'overview' ? null : it });
  const { ask, Asking } = useAsk();
  const lacks = useLacksExecute();
  // where it runs and what msb lists for it: read again as its state, msb's word for it or its record changes
  const status = useRead(() => read('GetSandboxStatus', { sandbox: sb!.id }), sb?.id ? [sb.id, state, info?.status, sb.updated_at] : null);
  const st = status.value;
  const servers = useList('Server');
  const server = servers.find((x) => x.id === (info?.deployed_server_id || sb?.info.deployed_server_id || sb?.config.server_id));
  const msbName: string = st?.name ?? info?.sandbox_name ?? sb?.info.deployed_name ?? '';
  const running = state === 'Running';
  const moving = MOVING.includes(state ?? '');
  const deployed = !!state && state !== 'NotDeployed' && state !== 'Unknown';
  const specific = new Set<string>(sb?.permission?.specific ?? []);
  const level = sb?.permission?.level ?? '';
  const sid = sb?.id ?? r.item?.id ?? id;
  const name = sb?.name ?? r.item?.name ?? id;
  /** why a run-starting button waits: not on a server yet, or another run under way */
  const busyWhy = !deployed ? t('sandbox.notDeployedYetWhy') : t('sandbox.aRunIsUnderWay');

  const stopAsk = () =>
    ask({
      title: t('sandbox.stopNameQ', { name }),
      body: t('sandbox.stopBody'),
      confirm: t('apppage.stopNameNow', { name }),
      cancel: t('apppage.keepItRunning'),
      danger: true,
    });
  const destroy = async () => {
    const ok = await ask({
      title: t('sandbox.destroyNameSMicrovm', { name }),
      body: t('sandbox.msbStopsNameAndRemoves', { name: msbName || name }),
      confirm: t('sandbox.destroy'),
      cancel: t('sandbox.keepTheMicrovm'),
      danger: true,
    });
    if (ok) void runExecution('DestroySandbox', { sandbox: sid }, name);
  };
  const destroyOff = !deployed || (moving && state !== 'Removing');
  const moreItems: OwnItem[] = lacks('DestroySandbox', { sandbox: sid })
    ? []
    : [
        {
          label: t('sandbox.destroy'),
          icon: TrashIcon,
          danger: true,
          need: 'Operate',
          disabled: destroyOff,
          why: destroyOff ? busyWhy : undefined,
          onSelect: () => void destroy(),
        },
      ];

  const up = UP.includes(state ?? '') || state === 'Stopping';
  // on a phone the quieter actions fold into More, with their words: the header keeps Deploy and More (as a service's)
  const fold = useMediaQuery('(max-width: 39.99rem)') && !lacks('DeploySandbox', { sandbox: sid });
  const stopOff = moving && state !== 'Stopping';
  const startOff = !deployed || moving;
  const restartOff = !deployed || (moving && state !== 'Restarting');
  const folded: OwnItem[] = !fold
    ? []
    : [
        ...(up
          ? lacks('StopSandbox', { sandbox: sid })
            ? []
            : [
                {
                  label: t('sandbox.stop'),
                  icon: StopIcon,
                  disabled: stopOff,
                  why: stopOff ? busyWhy : undefined,
                  onSelect: () =>
                    void stopAsk().then((ok) => {
                      if (ok) void runExecution('StopSandbox', { sandbox: sid }, name);
                    }),
                },
              ]
          : lacks('StartSandbox', { sandbox: sid })
            ? []
            : [
                {
                  label: t('sandbox.start'),
                  icon: PlayIcon,
                  disabled: startOff,
                  why: startOff ? busyWhy : undefined,
                  onSelect: () => void runExecution('StartSandbox', { sandbox: sid }, name),
                },
              ]),
        ...(lacks('RestartSandbox', { sandbox: sid })
          ? []
          : [
              {
                label: t('sandbox.restart'),
                icon: RefreshIcon,
                disabled: restartOff,
                why: restartOff ? busyWhy : undefined,
                onSelect: () => void runExecution('RestartSandbox', { sandbox: sid }, name),
              },
            ]),
        { label: '', separator: true },
      ];
  const actions = sb ? (
    <>
      {fold ? null : up ? (
        // keyed: Start in its place is another button, with no seal of Stop's
        <ExecButton
          size="default"
          key="stop"
          name="StopSandbox"
          params={{ sandbox: sb.id }}
          label={t('sandbox.stop')}
          icon={<StopIcon aria-hidden="true" />}
          disabled={stopOff}
          why={busyWhy}
          confirm={stopAsk}
        />
      ) : (
        <ExecButton
          size="default"
          key="start"
          name="StartSandbox"
          params={{ sandbox: sb.id }}
          label={t('sandbox.start')}
          icon={<PlayIcon aria-hidden="true" />}
          disabled={startOff}
          why={busyWhy}
        />
      )}
      {fold ? null : (
        <ExecButton
          size="default"
          name="RestartSandbox"
          params={{ sandbox: sb.id }}
          label={t('sandbox.restart')}
          icon={<RefreshIcon aria-hidden="true" />}
          disabled={restartOff}
          why={busyWhy}
        />
      )}
      <ExecButton
        size="default"
        name="DeploySandbox"
        params={{ sandbox: sb.id }}
        label={deployed ? t('sandbox.redeploy') : t('sandbox.deploy')}
        icon={<RocketIcon aria-hidden="true" />}
        variant="default"
      />
      <ResourceMoreButton type="Sandbox" resource={sb} items={[...folded, ...moreItems]} deleteBody={t('sandbox.theSandboxGoesAndIts')} />
    </>
  ) : undefined;

  // the header's actions, first in the command bar (⌘K) while the page is open: what the person may do now
  usePageCommands(
    !sb
      ? []
      : [
          ...(lacks('DeploySandbox', { sandbox: sb.id })
            ? []
            : [
                {
                  id: 'deploy',
                  label: t('shell.deployName', { name }),
                  icon: <RocketIcon aria-hidden="true" />,
                  keywords: ['redeploy', 'boot'],
                  runs: true,
                  run: () => void runExecution('DeploySandbox', { sandbox: sb.id }, name),
                },
              ]),
          ...(deployed && !moving && !lacks('RestartSandbox', { sandbox: sb.id })
            ? [
                {
                  id: 'restart',
                  label: t('shell.restartName', { name }),
                  icon: <RefreshIcon aria-hidden="true" />,
                  runs: true,
                  run: () => void runExecution('RestartSandbox', { sandbox: sb.id }, name),
                },
              ]
            : []),
          ...(up && !moving && !lacks('StopSandbox', { sandbox: sb.id })
            ? [
                {
                  id: 'stop',
                  label: t('shell.stopName', { name }),
                  icon: <StopIcon aria-hidden="true" />,
                  // Stop asks first, as the header's button does
                  run: async () => {
                    if (await stopAsk()) void runExecution('StopSandbox', { sandbox: sb.id }, name);
                  },
                },
              ]
            : []),
          ...(!up && deployed && !moving && !lacks('StartSandbox', { sandbox: sb.id })
            ? [
                {
                  id: 'start',
                  label: t('shell.startName', { name }),
                  icon: <PlayIcon aria-hidden="true" />,
                  runs: true,
                  run: () => void runExecution('StartSandbox', { sandbox: sb.id }, name),
                },
              ]
            : []),
        ],
  );

  const chips = sb ? (
    <Badge variant="outline">
      <MemoryChipIcon aria-hidden="true" />
      {t('sandbox.cpusVcpuMemwords', { cpus: sb.config.cpus, memWords: memWords(sb.config.memory_mib) })}
    </Badge>
  ) : undefined;

  const facts = sb ? (
    <span className="flex min-w-0 flex-wrap items-baseline gap-x-4 gap-y-1">
      {server ? (
        <Fact k={t('sandbox.server')}>
          <A href={hrefOf('Server', server.id)} morph={false} className="text-foreground underline-offset-4 hover:underline">
            {server.name}
          </A>
        </Fact>
      ) : null}
      <Fact k={t('sandbox.image')}>
        <Mono copy={sb.config.image}>{sb.config.image}</Mono>
      </Fact>
      {msbName ? (
        <Fact k={t('sandbox.msbName')}>
          <Mono copy={msbName}>{msbName}</Mono>
        </Fact>
      ) : null}
      <Fact k={t('sandbox.deployedLabel')}>
        <span>{lastDeployed ? ago(lastDeployed) : t('sandbox.notDeployedYet')}</span>
      </Fact>
      {sb.config.network?.enabled === false ? <Fact>{t('sandbox.noOutboundInternet')}</Fact> : null}
    </span>
  ) : undefined;

  // what wants doing about the sandbox as a whole, under its header
  const notes =
    sb && st ? (
      <>
        {st.capability && !st.capability.available ? (
          <Notice icon={AlertIcon} tone="warn">
            <span className="grid gap-0.5">
              <span className="font-medium">{t('sandbox.serverCannotRun', { server: server?.name ?? 'none' })}</span>
              <span>{saidOr(st.capability.reason, st.capability.reason_said)}</span>
            </span>
          </Notice>
        ) : null}
        {st.pending_move ? (
          <Notice
            icon={RocketIcon}
            action={
              <ExecButton
                name="DeploySandbox"
                params={{ sandbox: sb.id }}
                label={t('sandbox.deployNow')}
                icon={<RocketIcon aria-hidden="true" />}
                size="xs"
              />
            }
          >
            <span className="grid gap-0.5">
              <span className="font-medium">{t('sandbox.deployToMoveIt')}</span>
              <span>
                {t('sandbox.pendingMove', {
                  name: st.pending_move.name,
                  to: servers.find((x) => x.id === st.pending_move!.server_id)?.name ?? 'none',
                  now: st.name,
                  on: st.server?.name ?? '',
                })}
              </span>
            </span>
          </Notice>
        ) : null}
      </>
    ) : null;

  const tabs = [
    { id: 'overview', label: t('sandbox.overview') },
    { id: 'logs', label: t('sandbox.logs') },
    { id: 'terminal', label: t('sandbox.terminal') },
    { id: 'run', label: t('sandbox.run') },
    { id: 'runs', label: t('sandbox.runs') },
    // what msb records of it, for those with Inspect
    ...(specific.has('Inspect') ? [{ id: 'inspect', label: t('sandbox.inspect') }] : []),
    { id: 'settings', label: t('sandbox.settings') },
  ];

  let body: React.ReactNode = null;
  if (!sb) body = r.fault ? <FaultNotice of={r} /> : null;
  else if (tab === 'overview') body = <Overview sb={sb} state={state} status={status} canWrite={r.canWrite} />;
  else if (tab === 'logs')
    body = !specific.has('Logs') ? (
      <Empty icon={LogsIcon} title={t('sandbox.logsNeedLogs')} line={t('sandbox.askForTheLogsPermission')} />
    ) : !deployed ? (
      <Empty icon={LogsIcon} title={t('sandbox.noLogsYet')} line={t('sandbox.deployAndWhatTheSandbox')} />
    ) : (
      <div className="grid gap-3">
        <p className="text-ui text-muted-foreground">
          {running ? t('sandbox.followingNameLiveNewestAt', { name: msbName }) : t('sandbox.whatNamePrintedItFollows', { name: msbName })}
        </p>
        <LiveLogs
          sources={[{ source: msbName, follow: 'sandbox', scope: { sandbox: sb.id } }]}
          label={t('sandbox.nameLogs', { name: sb.name })}
          fill
        />
      </div>
    );
  else if (tab === 'terminal')
    body = !specific.has('Terminal') ? (
      <Empty icon={TerminalIcon} title={t('sandbox.aShellNeedsTerminal')} line={t('sandbox.askForTheTerminalPermission')} />
    ) : !running ? (
      <Empty
        icon={TerminalIcon}
        title={t('sandbox.notRunning')}
        line={t('sandbox.startTheSandboxToOpen')}
        action={
          deployed && !moving ? (
            <ExecButton name="StartSandbox" params={{ sandbox: sb.id }} label={t('sandbox.start')} icon={<PlayIcon aria-hidden="true" />} />
          ) : undefined
        }
      />
    ) : (
      <TerminalBoundary>
        <SandboxShell sandbox={sb.id} name={msbName || sb.name} />
      </TerminalBoundary>
    );
  else if (tab === 'run')
    body = !(specific.has('Terminal') && (level === 'Manage' || level === 'Operate')) ? (
      <Empty icon={TerminalIcon} title={t('sandbox.commandsNeedExecuteAndTerminal')} line={t('sandbox.askForExecuteAndThe')} />
    ) : !deployed ? (
      <Empty icon={TerminalIcon} title={t('sandbox.notDeployedYet2')} line={t('sandbox.deployTheSandboxThenRun')} />
    ) : (
      <RunCommand sb={sb} />
    );
  else if (tab === 'runs') body = <SandboxRuns id={sb.id} name={sb.name} />;
  else if (tab === 'inspect')
    body = !specific.has('Inspect') ? (
      <Empty icon={BracesIcon} title={t('sandbox.inspectNeedsInspect')} line={t('sandbox.askForTheInspectPermission')} />
    ) : !deployed ? (
      <Empty icon={BracesIcon} title={t('sandbox.nothingToInspect')} line={t('sandbox.deployFirstWhatMsbRecords')} />
    ) : (
      <Inspect sb={sb} state={state} />
    );
  else if (tab === 'settings') body = <Settings sb={sb} save={r.save} />;

  if (r.gone) return <NotHere of={r} />;
  return (
    <Page kind="resource">
      {/* the header is drawn at once from the list and never replaced: a row flying into it needs it to stay */}
      <ResourceHeader
        morphKey={r.item?.id ?? id}
        type="Sandbox"
        title={<ResourceTitle type="Sandbox" resource={sb} fallback={r.item?.name ?? id} />}
        titleText={name}
        state={state}
        chips={chips}
        facts={facts}
        actions={actions}
        tabs={sb ? tabs : undefined}
        tab={tab}
        onTabChange={pick}
      />
      {notes ? <div className="grid gap-2 px-5 pt-4 empty:hidden">{notes}</div> : null}
      <TabBody tab={tab}>{body}</TabBody>
      <Asking />
    </Page>
  );
}

/** The Runs tab: how its runs go (their numbers and bars), then every run on the sandbox, the latest open on its log. */
function SandboxRuns({ id, name }: { id: string; name: string }) {
  const history = useTargetRuns('Sandbox', id);
  const { runs } = history;
  const linkCls = cn(buttonVariants({ variant: 'ghost', size: 'xs' }));
  return (
    <div className="grid min-w-0 gap-5">
      {runs.length ? (
        <Section
          title={t('fleet.howItsRunsGo')}
          description={runFacts(runs)}
          actions={
            <A href={`/activity?target=${id}`} morph={false} className={linkCls}>
              {t('parts.allRuns')}
            </A>
          }
        >
          <RunBars runs={runs} label={t('fleet.theLastRunsOnName', { name })} count={24} />
        </Section>
      ) : null}
      <RunBrowser history={history} strip={/Sandbox$/} title={t('sandbox.everyRun')} empty={t('sandbox.deploysStartsAndStopsAnd')} />
    </div>
  );
}

/** What msb records of the microVM (msb inspect), secret values replaced; read again when its state changes. */
function Inspect({ sb, state }: { sb: SandboxRecord; state?: string }) {
  const data = useRead(() => read('InspectSandbox', { sandbox: sb.id }), [sb.id, state]);
  return (
    <Section
      title={t('sandbox.whatMsbSays')}
      description={t('sandbox.msbInspectSandboxNameSecret', { sandbox_name: sb.config.sandbox_name || sb.name })}
    >
      {data.fault ? (
        <FaultNotice of={data} />
      ) : data.value === undefined ? (
        <p role="status" className="text-ui text-muted-foreground">
          {t('sandbox.readingWhatMsbSays')}
        </p>
      ) : (
        <ScrollCue box="[data-slot=json-viewer]" lines>
          <JsonViewer value={data.value as Json} label={t('sandbox.inspect')} depth={1} className="max-h-[720px] overflow-auto" />
        </ScrollCue>
      )}
    </Section>
  );
}
