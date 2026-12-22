/**
 * A server's page. The header (the morph target, drawn at once from the list's row): its name and state, whether
 * Docker is off, how many of its containers run, its agent's version; the facts (where it is, how Core reaches it, its
 * key, how long it has been up or when it was last seen); Clean up (a menu of prunes, each asked first), Terminal as the
 * one filled button, then More (start, restart or stop every container; rotate its keys; the shared rename, copy, tags,
 * export, delete). Under it, a calm row when Vigil cannot reach it. Then its tabs:
 *
 *   Overview    what is on it, what works hardest, what could run here, its usage and processes; its alerts, details
 *               and last runs beside them (server/Overview)
 *   Containers  every container on it (the Containers place's list, filtered to it), then its compose projects
 *   Images, Networks, Volumes   each a tab of its own
 *   Sandboxes   microsandbox readiness and its sandboxes, including the first setup
 *   Runs, Settings
 *
 * Docker off (the agent runs with VIGIL_DOCKER=off): no containers, compose projects, images, networks or volumes; their
 * tabs and actions are not drawn.
 */
import { useMemo, useState, type ReactNode } from 'react';
import { Badge } from '@/etro/ui/badge';
import { Button } from '@/etro/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/etro/ui/dropdown-menu';
import {
  BellOffIcon,
  BoxIcon,
  ChevronDownIcon,
  ContainerIcon,
  HammerIcon,
  HardDriveIcon,
  KeyRoundIcon,
  LayersIcon,
  PlayIcon,
  PlugIcon,
  RefreshIcon,
  SitemapIcon,
  StopIcon,
  TerminalIcon,
  ToggleOffIcon,
  TrashIcon,
  WandIcon,
} from '@/etro/ui/icons';
import type { Icon } from '../lib/icons';
import { useResource } from '../lib/resource';
import { useList, useUser } from '../lib/store';
import { useValue } from '../lib/signal';
import { A, go, setQuery, useTab } from '../lib/router';
import { useLacksExecute } from '../lib/access';
import { runExecution } from '../lib/run';
import { ago, tick, uptime } from '../lib/format';
import { Page, ResourceHeader, TabBody } from '../components/page';
import { useAsk } from '../components/AskFirst';
import { FaultNotice } from '../components/FaultNotice';
import { Mono } from '../components/app-parts';
import { RunBrowser } from '../components/RunBrowser';
import { useTargetRuns } from '../lib/target-runs';
import { ResourceMoreButton, ResourceTitle, type OwnItem } from '../components/ResourceMenu';
import { usePageCommands } from '../shell/page-commands';
import { serverCan, type ServerRecord } from './server/shared';
import { ServerImages } from './server/Images';
import { ServerNetworks } from './server/Networks';
import { ServerVolumes } from './server/Volumes';
import { ServerOverview } from './server/Overview';
import { ServerCompose } from './server/Compose';
import { ContainerList } from '../components/ContainerList';
import { ServerSandboxes } from './server/Sandboxes';
import { ServerSettings } from './server/Settings';
import { KeysDialog } from './server/Keys';
import { AwayNotice } from './fleet-ui';
import { openWindows } from '../components/MaintenanceEditor';
import { read } from '../lib/api';
import { useRead } from '../lib/reads';
import { Msg, t } from '../i18n';
import { store } from '../lib/store';
import { NotHere } from './NotFound';

const TABS = ['overview', 'containers', 'images', 'networks', 'volumes', 'sandboxes', 'runs', 'settings'] as const;

type Prune = 'PruneContainers' | 'PruneImages' | 'PruneNetworks' | 'PruneVolumes' | 'PruneBuildCache' | 'PruneSystem';
const PRUNES: Record<Prune, { title: () => string; body: () => string; icon: Icon }> = {
  PruneContainers: {
    title: () => t('server.pruneStoppedContainers'),
    body: () => t('server.everyStoppedContainerGoesWith'),
    icon: ContainerIcon,
  },
  PruneImages: { title: () => t('server.pruneImages'), body: () => t('server.imagesWithNoTagThat'), icon: LayersIcon },
  PruneNetworks: { title: () => t('server.pruneUnusedNetworks'), body: () => t('server.networksNoContainerIsOn'), icon: SitemapIcon },
  PruneVolumes: {
    title: () => t('server.removeUnusedAnonymousVolumes'),
    body: () => t('server.volumesWithNoNameThat'),
    icon: HardDriveIcon,
  },
  PruneBuildCache: { title: () => t('server.pruneBuildCache'), body: () => t('server.dockerBuilderPruneTheCache'), icon: HammerIcon },
  PruneSystem: {
    title: () => t('server.pruneEverythingUnused'),
    body: () => t('server.stoppedContainersUnusedNetworksDangling'),
    icon: TrashIcon,
  },
};
const UNUSED: Prune[] = ['PruneContainers', 'PruneImages', 'PruneNetworks', 'PruneVolumes'];

/** A quiet fact of the header with its label. */
function Fact({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={className ?? 'inline-flex min-w-0 items-baseline gap-1.5'}>{children}</span>;
}

export function ServerPage({ id }: { id: string }) {
  useValue(tick);
  const r = useResource('Server', id);
  const s = r.full as ServerRecord | undefined;
  const item = r.item;
  const info: Record<string, any> = item?.info ?? s?.info ?? {};
  const up = item?.state === 'Ok';
  const noDocker = info.docker === false;
  const serverId = s?.id ?? item?.id ?? id;
  const name = s?.name ?? item?.name ?? id;
  const allSandboxes = useList('Sandbox');
  const sandboxes = useMemo(
    () => allSandboxes.filter((x) => (x.info.deployed_server_id || x.info.server_id) === serverId),
    [allSandboxes, serverId],
  );
  const tabIds = noDocker ? (['overview', 'sandboxes', 'runs', 'settings'] as const) : TABS;
  const tab = useTab(tabIds);
  const pick = (it: string) => setQuery({ tab: it === 'overview' ? null : it, at: null, state: null, view: null });
  const can = serverCan(s);
  const lacks = useLacksExecute();
  const { ask, Asking } = useAsk();
  const [keys, setKeys] = useState(false);
  const latest = useValue(store.stats)[serverId]?.latest;
  useUser();
  // what the host is (its system, CPU, Docker): asked of the agent while it answers
  const sys = useRead(() => read('GetServerSystem', { server: serverId }), up && s ? [serverId] : null);

  const prune = async (what: Prune) => {
    const ok = await ask({
      title: t('server.titleOnName', { title: PRUNES[what].title(), name }),
      body: PRUNES[what].body(),
      confirm: t('server.prune'),
      danger: true,
    });
    if (ok) void runExecution(what, { server: serverId }, name);
  };
  const pruneItem = (what: Prune) =>
    lacks(what, { server: serverId }) ? null : (
      <DropdownMenuItem key={what} variant={what === 'PruneSystem' ? 'destructive' : 'default'} onClick={() => void prune(what)}>
        {(() => {
          const I = PRUNES[what].icon;
          return <I aria-hidden="true" />;
        })()}
        {PRUNES[what].title()}
      </DropdownMenuItem>
    );
  const unusedItems = UNUSED.map(pruneItem).filter(Boolean);
  const cacheItem = pruneItem('PruneBuildCache');
  const systemItem = pruneItem('PruneSystem');
  const cleanUp =
    !s || noDocker || (!unusedItems.length && !cacheItem && !systemItem) ? null : (
      <DropdownMenu>
        <DropdownMenuTrigger
          render={<Button variant="outline" disabled={!up} focusableWhenDisabled title={up ? undefined : t('server.unreachableNow')} />}
        >
          <WandIcon aria-hidden="true" />
          {t('server.cleanUp')}
          <ChevronDownIcon aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-64">
          {unusedItems.length ? (
            <DropdownMenuGroup>
              <DropdownMenuLabel>{t('server.whatNothingUses')}</DropdownMenuLabel>
              {unusedItems}
            </DropdownMenuGroup>
          ) : null}
          {cacheItem ? (
            <>
              {unusedItems.length ? <DropdownMenuSeparator /> : null}
              <DropdownMenuGroup>
                <DropdownMenuLabel>{t('server.buildCaches')}</DropdownMenuLabel>
                {cacheItem}
              </DropdownMenuGroup>
            </>
          ) : null}
          {systemItem ? (
            <>
              <DropdownMenuSeparator />
              {systemItem}
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
    );

  // the page's own items, then the shared ones (rename, copy, tags, export, delete); Core never deletes `local`
  const everyContainer: OwnItem[] =
    s && !noDocker
      ? [
          ...(lacks('StartAllContainers', { server: serverId })
            ? []
            : [
                {
                  label: t('server.startAllContainers'),
                  icon: PlayIcon,
                  onSelect: () => void runExecution('StartAllContainers', { server: serverId }, name),
                },
              ]),
          ...(lacks('RestartAllContainers', { server: serverId })
            ? []
            : [
                {
                  label: t('server.restartAllContainers'),
                  icon: RefreshIcon,
                  onSelect: () => void runExecution('RestartAllContainers', { server: serverId }, name),
                },
              ]),
          ...(lacks('StopAllContainers', { server: serverId })
            ? []
            : [
                {
                  label: t('server.stopAllContainers'),
                  icon: StopIcon,
                  danger: true,
                  onSelect: () => void runExecution('StopAllContainers', { server: serverId }, name),
                },
              ]),
        ]
      : [];
  const moreItems: OwnItem[] = [
    ...everyContainer,
    { label: '', separator: true },
    { label: t('server.rotateKeys'), icon: KeyRoundIcon, need: 'Manage', onSelect: () => setKeys(true) },
  ];

  const terminalHref = `/terminals/server?server=${serverId}`;
  const actions = s ? (
    <>
      {cleanUp}
      {/* a shell only where one can open: the server answers, and the person may use its terminal */}
      {up && can.terminal ? (
        <Button variant="default" nativeButton={false} render={<A href={terminalHref} morph={false} />}>
          <TerminalIcon aria-hidden="true" />
          {t('server.terminal')}
        </Button>
      ) : null}
      <ResourceMoreButton type="Server" resource={s} items={moreItems} omit={s.config.local ? ['delete'] : []} />
    </>
  ) : undefined;
  usePageCommands(
    s && up && can.terminal
      ? [
          {
            id: 'terminal',
            label: t('server.openATerminalOnName', { name }),
            icon: <TerminalIcon aria-hidden="true" />,
            run: () => go(terminalHref),
          },
        ]
      : [],
  );

  const chips = (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      {noDocker ? (
        <Badge variant="outline">
          <ToggleOffIcon aria-hidden="true" />
          {t('server.dockerOff')}
        </Badge>
      ) : null}
      {/* a maintenance window open now: its alerts are kept, not sent (its windows are in Settings) */}
      {openWindows(s?.config.maintenance_windows) > 0 ? (
        <Badge variant="warning">
          <BellOffIcon aria-hidden="true" />
          {t('server.inAMaintenanceWindow')}
        </Badge>
      ) : null}
      {up && !noDocker && info.containers !== undefined ? (
        <Badge variant="outline">
          <BoxIcon aria-hidden="true" />
          {t('server.nOfContainers', { running: info.containers_running ?? 0, n: info.containers ?? 0 })}
        </Badge>
      ) : null}
      {info.version ? (
        <Badge variant={info.version_newer ? 'info' : 'outline'}>
          <PlugIcon aria-hidden="true" />
          {t('server.agentVersionHow', { version: info.version, connection: info.local ? 'none' : (info.connection ?? 'none') })}
          {info.version_newer ? ` ${t('server.versionNewerOut', { version_newer: info.version_newer })}` : ''}
        </Badge>
      ) : null}
    </span>
  );
  const facts = s ? (
    <span className="flex min-w-0 flex-wrap items-baseline gap-x-4 gap-y-1">
      <Fact>
        {info.local ? t('server.serverOnCoreSOwn') : info.region ? t('server.serverInRegion', { region: info.region }) : t('server.server')}
      </Fact>
      {/* Core's own host: the line before already says where it is */}
      {!s.config.local ? <Fact>{s.config.address ? <Mono>{s.config.address}</Mono> : t('server.itsAgentDialsCore')}</Fact> : null}
      {info.fingerprint ? (
        <Fact>
          <Msg
            k="server.keyFingerprint"
            values={{ fingerprint: info.fingerprint, mono: (inner) => <Mono copy={s.config.public_key}>{inner}</Mono> }}
          />
        </Fact>
      ) : null}
      {up && latest?.uptime ? <Fact>{t('server.upUptime', { uptime: uptime(latest.uptime) })}</Fact> : null}
      {!up && info.last_seen ? <Fact>{t('server.lastSeenAgo', { ago: ago(info.last_seen) })}</Fact> : null}
    </span>
  ) : undefined;

  const tabs = [
    { id: 'overview', label: t('server.overview') },
    ...(noDocker
      ? []
      : [
          { id: 'containers', label: t('server.containers') },
          { id: 'images', label: t('server.images') },
          { id: 'networks', label: t('server.networks') },
          { id: 'volumes', label: t('server.volumes') },
        ]),
    { id: 'sandboxes', label: t('server.sandboxes'), count: sandboxes.length || undefined },
    { id: 'runs', label: t('server.runs') },
    { id: 'settings', label: t('server.settings') },
  ];

  let body: ReactNode = null;
  if (!s) body = r.fault ? <FaultNotice of={r} /> : null;
  else if (tab === 'overview') body = <ServerOverview server={s} sys={sys.value} can={can} />;
  else if (tab === 'containers')
    // every container on it (the Containers place's list, filtered to it), then its compose projects
    body = (
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-5">
        <ContainerList server={s.id} />
        <ServerCompose server={s} can={can} />
      </div>
    );
  else if (tab === 'sandboxes') body = <ServerSandboxes server={s} canAttach={can.attach} up={up} sandboxes={sandboxes} />;
  else if (tab === 'settings') body = <ServerSettings server={s} save={r.save} />;
  else if (tab === 'images') body = <ServerImages server={s} can={can} />;
  else if (tab === 'networks') body = <ServerNetworks server={s} can={can} />;
  else if (tab === 'volumes') body = <ServerVolumes server={s} can={can} />;
  else if (tab === 'runs')
    // every run on the server itself (a prune, a key rotated, every container started); what runs on it keeps its own
    // runs on its page
    body = <ServerRuns id={s.id} name={s.name} />;

  if (r.gone) return <NotHere of={r} />;
  return (
    <Page kind="resource">
      {/* the header is drawn at once from the list and never replaced: a row flying into it needs it to stay */}
      <ResourceHeader
        morphKey={item?.id ?? id}
        type="Server"
        title={<ResourceTitle type="Server" resource={s} fallback={item?.name ?? id} />}
        titleText={name}
        state={item?.state ?? s?.state}
        chips={chips}
        facts={facts}
        actions={actions}
        tabs={tabs}
        tab={tab}
        onTabChange={pick}
      />
      {s && !up && item ? (
        <div className="px-5 pt-4">
          <AwayNotice server={item} />
        </div>
      ) : null}
      <TabBody tab={tab}>{body}</TabBody>
      <Asking />
      {s ? <KeysDialog open={keys} onClose={() => setKeys(false)} server={s} onRotated={() => void r.refetch()} /> : null}
    </Page>
  );
}

function ServerRuns({ id, name }: { id: string; name: string }) {
  const history = useTargetRuns('Server', id);
  return <RunBrowser history={history} title={t('server.everyRun')} empty={t('server.nothingHasRunOnName', { name })} />;
}
