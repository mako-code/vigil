/**
 * A swarm: how it stands (nodes ready, services at their replica count), its nodes (drain, activate, promote, demote,
 * labels, remove), its services grouped by stack (each stack's actions on its group's head, a service's tasks and logs
 * opening under its row, every task at once with a switch), its configs and secrets (create, rotate in four visible
 * steps, remove), its networks, every run on it and on its stacks, and its settings. Reads go to the first manager that
 * answers; everything is read again when a run on it ends and every 6 s while the page is in view.
 *
 * The header (the morph target, drawn at once from the list's row): the swarm's name and state, its nodes and services
 * as chips, an open maintenance window; its facts (the servers that manage it, as links; its cluster; which one answers;
 * when it was read); Read again, Add a node as the one filled button, then More. A swarm that does not answer says so
 * under it, with Start a swarm (none runs on its manager) or Pick its managers (none picked). Seven tabs: Overview,
 * Nodes, Services (grouped by stack, with each service's tasks), Configs (its configs and secrets), Networks, Runs and
 * Settings.
 */
import { useMemo, useState, type ReactNode } from 'react';
import { Badge } from '@/etro/ui/badge';
import { Button } from '@/etro/ui/button';
import { AlertCircleIcon, AlertIcon, CloudOffIcon, PlayIcon, PlusIcon, RefreshIcon, RowsIcon, BoxIcon, BellOffIcon } from '@/etro/ui/icons';
import { read } from '../lib/api';
import { useResource } from '../lib/resource';
import { useList } from '../lib/store';
import { useValue } from '../lib/signal';
import { A, setQuery, useTab } from '../lib/router';
import { ago, short, tick } from '../lib/format';
import { hrefOf } from '../lib/paths';
import { useLacksExecute } from '../lib/access';
import { Columns, Page, ResourceHeader, Section, TabBody } from '../components/page';
import { ExecButton } from '../components/run';
import { Notice } from '../components/Notice';
import { Mono, Empty } from '../components/app-parts';
import { FaultNotice } from '../components/FaultNotice';
import { ResourceMoreButton, ResourceTitle } from '../components/ResourceMenu';
import { RunBrowser } from '../components/RunBrowser';
import { RunBars, runFacts } from '../components/SidePanels';
import { RunRow } from '../components/AutomateKit';
import { openWindows } from '../components/MaintenanceEditor';
import { Why } from '../components/why';
import { usePageCommands } from '../shell/page-commands';
import { useTargetRuns, useSwarmRuns } from '../lib/target-runs';
import { SwarmOverview } from './swarm/Overview';
import { Nodes } from './swarm/Nodes';
import { Services } from './swarm/Services';
import { Items } from './swarm/Items';
import { Networks } from './swarm/Networks';
import { Settings } from './swarm/Settings';
import { SwarmInspect } from './swarm/Inspect';
import { JoinDialog } from './swarm/Join';
import { useSwarmTick, type OnInspect, type SwarmTarget } from './swarm/parts';
import { Msg, t } from '../i18n';
import { NotHere } from './NotFound';

const TABS = ['overview', 'nodes', 'services', 'configs', 'networks', 'runs', 'settings'] as const;

/** A quiet fact of the header with its label. */
function Fact({ k, children }: { k?: string; children: ReactNode }) {
  return (
    <span className="inline-flex min-w-0 items-baseline gap-1.5">
      {k ? <span className="text-muted-foreground">{k}</span> : null}
      {children}
    </span>
  );
}

export function SwarmPage({ id }: { id: string }) {
  useValue(tick);
  const r = useResource('Swarm', id);
  const sw = r.full;
  const info: Record<string, any> = r.item?.info ?? sw?.info ?? {};
  const state = r.item?.state ?? sw?.state;
  const swarmId = sw?.id ?? r.item?.id ?? id;
  const tab = useTab(TABS);
  const pick = (it: string) => setQuery({ tab: it === 'overview' ? null : it });
  // everything on it is read again when a run on it ends, every few seconds while in view, and on Read again
  const [again, setAgain] = useState(0);
  const tickKey = `${useSwarmTick(swarmId)}:${again}`;
  const serverList = useList('Server');
  const servers = useMemo(
    () => ((sw?.config.server_ids ?? []) as string[]).map((sid) => serverList.find((x) => x.id === sid)).filter((x) => !!x),
    [sw?.config.server_ids, serverList],
  );
  const answering = servers.find((x) => x.id === info.manager_server_id);
  const up = state !== 'Unknown' && state !== 'Down' && state !== undefined;
  const specific = sw?.permission?.specific ?? [];
  // inspecting needs Inspect on the swarm (a specific permission): without it no row offers it
  const [inspecting, setInspecting] = useState<SwarmTarget | null>(null);
  const onInspect: OnInspect = specific.includes('Inspect') ? (kind, item) => setInspecting({ kind, item }) : undefined;
  const [joining, setJoining] = useState(false);
  const [reading, setReading] = useState(false);
  const readAgain = () => {
    setReading(true);
    void read('GetSwarmStatus', { swarm: swarmId, fresh: true })
      .catch(() => {})
      .then(() => setAgain((n) => n + 1))
      .finally(() => setReading(false));
  };
  const lacks = useLacksExecute();
  // a worker's join command is for those who may change the swarm (Operate)
  const mayJoin = r.canExecute;
  const inMaintenance = openWindows(sw?.config.maintenance_windows) > 0;
  const apps = useList('App');
  const stacks = useMemo(() => apps.filter((x) => !x.template && x.info.swarm_id === swarmId).map((x) => x.id), [apps, swarmId]);

  usePageCommands(
    sw && mayJoin && up
      ? [
          {
            id: 'add-node',
            label: t('swarm.addANode'),
            icon: <PlusIcon aria-hidden="true" />,
            keywords: ['join', 'node'],
            run: () => setJoining(true),
          },
        ]
      : [],
  );

  const chips =
    up && info.nodes !== undefined ? (
      <span className="inline-flex flex-wrap items-center gap-1.5">
        <Badge variant="outline">
          <RowsIcon aria-hidden="true" />
          {t('swarm.nodesReady', { ready: info.nodes_ready ?? 0, n: info.nodes ?? 0 })}
        </Badge>
        <Badge variant="outline">
          <BoxIcon aria-hidden="true" />
          {t('swarm.servicesAtReplicas', { healthy: info.services_healthy ?? 0, n: info.services ?? 0 })}
        </Badge>
        {inMaintenance ? (
          <Badge variant="warning">
            <BellOffIcon aria-hidden="true" />
            {t('alerter.inAMaintenanceWindow')}
          </Badge>
        ) : null}
      </span>
    ) : inMaintenance ? (
      <Badge variant="warning">
        <BellOffIcon aria-hidden="true" />
        {t('alerter.inAMaintenanceWindow')}
      </Badge>
    ) : undefined;

  const facts = sw ? (
    <span className="flex min-w-0 flex-wrap items-baseline gap-x-4 gap-y-1">
      {servers.length ? (
        <Fact k={t('swarm.swarmManagedFrom')}>
          <span>
            {servers.map((s, i) => (
              <span key={s.id}>
                {i ? ', ' : ''}
                <A href={hrefOf('Server', s.id)} morph={false} className="text-foreground underline-offset-4 hover:underline">
                  {s.name}
                </A>
              </span>
            ))}
          </span>
        </Fact>
      ) : null}
      {info.cluster_id ? (
        <Fact>
          <span>
            <Msg
              k="swarm.clusterShort"
              values={{
                short: short(info.cluster_id, 12),
                mono: (inner) => (
                  <Mono key="mono" copy={info.cluster_id}>
                    {inner}
                  </Mono>
                ),
              }}
            />
          </span>
        </Fact>
      ) : null}
      {/* which manager answers says something only when more than one server manages the swarm */}
      {answering && servers.length > 1 ? <Fact>{t('swarm.nameAnswersAsItsManager', { name: answering.name })}</Fact> : null}
      {info.checked_at ? <Fact>{t('swarm.readAgo', { ago: ago(info.checked_at) })}</Fact> : null}
    </span>
  ) : undefined;

  const actions = sw ? (
    <>
      <Why why={reading ? t('swarm.reading') : undefined}>
        <Button
          variant="ghost"
          size="icon"
          aria-label={t('swarm.readTheSwarmAgain')}
          title={t('swarm.readTheSwarmAgain')}
          working={reading}
          onClick={readAgain}
        >
          <RefreshIcon aria-hidden="true" />
        </Button>
      </Why>
      {mayJoin ? (
        <Why why={up ? undefined : t('swarm.theSwarmDoesNotAnswer')}>
          <Button onClick={() => up && setJoining(true)}>
            <PlusIcon aria-hidden="true" />
            {t('swarm.addANode')}
          </Button>
        </Why>
      ) : null}
      <ResourceMoreButton type="Swarm" resource={sw} />
    </>
  ) : undefined;

  // a swarm that does not answer: why, and the one thing to do about it
  const down = state === 'Down';
  const notes =
    sw && info.err ? (
      <Notice
        icon={down ? AlertIcon : AlertCircleIcon}
        tone={down ? 'warn' : 'fail'}
        action={
          down && servers[0] && !lacks('InitSwarm', { server: servers[0].id }) ? (
            <ExecButton
              name="InitSwarm"
              params={{ server: servers[0].id }}
              label={t('swarm.startASwarmOnName', { name: servers[0].name })}
              icon={<PlayIcon aria-hidden="true" />}
              size="xs"
            />
          ) : !servers.length && r.canWrite ? (
            <Button variant="outline" size="xs" onClick={() => pick('settings')}>
              {t('swarm.pickItsManagers')}
            </Button>
          ) : undefined
        }
      >
        <span className="grid gap-0.5">
          <span className="font-medium">{down ? t('swarm.noSwarmRunsOnIts') : t('swarm.noManagerOfThisSwarm')}</span>
          <span className="text-muted-foreground">{info.err}</span>
        </span>
      </Notice>
    ) : null;

  const tabs = [
    { id: 'overview', label: t('swarm.overview') },
    { id: 'nodes', label: t('swarm.nodes'), count: info.nodes || undefined },
    { id: 'services', label: t('swarm.services'), count: info.services || undefined },
    { id: 'configs', label: t('swarm.configsAndSecrets') },
    { id: 'networks', label: t('swarm.networks') },
    { id: 'runs', label: t('swarm.runs') },
    { id: 'settings', label: t('swarm.settings') },
  ];

  let body: ReactNode = null;
  if (!sw) body = r.fault ? <FaultNotice of={r} /> : null;
  else if (!up && tab !== 'settings' && tab !== 'runs')
    body = <Empty icon={CloudOffIcon} title={t('swarm.notReachable')} line={t('swarm.noManagerOfThisSwarm2')} />;
  else if (tab === 'overview') body = <SwarmOverview swarm={sw} info={info} tick={tickKey} servers={servers} onTab={pick} />;
  else if (tab === 'nodes') body = <Nodes swarm={sw} info={info} tick={tickKey} onInspect={onInspect} />;
  else if (tab === 'services') body = <Services swarm={sw} tick={tickKey} onInspect={onInspect} canLogs={specific.includes('Logs')} />;
  else if (tab === 'configs') body = <Items swarm={sw} tick={tickKey} onInspect={onInspect} />;
  else if (tab === 'networks') body = <Networks swarm={sw} tick={tickKey} />;
  else if (tab === 'runs') body = <Runs id={sw.id} stacks={stacks} />;
  else if (tab === 'settings') body = <Settings swarm={sw} save={r.save} />;

  if (r.gone) return <NotHere of={r} />;
  return (
    <Page kind="resource">
      {/* the header is drawn at once from the list and never replaced: a row flying into it needs it to stay */}
      <ResourceHeader
        morphKey={r.item?.id ?? id}
        type="Swarm"
        title={<ResourceTitle type="Swarm" resource={sw} fallback={r.item?.name ?? id} />}
        titleText={sw?.name ?? r.item?.name ?? id}
        state={state}
        chips={chips}
        facts={facts}
        actions={actions}
        tabs={tabs}
        tab={tab}
        onTabChange={pick}
      />
      {notes ? <div className="grid gap-2 px-5 pt-4">{notes}</div> : null}
      <TabBody tab={tab}>{body}</TabBody>
      {sw ? <JoinDialog open={joining} onClose={() => setJoining(false)} swarm={sw.id} /> : null}
      {sw ? <SwarmInspect swarm={sw} target={inspecting} onClose={() => setInspecting(null)} /> : null}
    </Page>
  );
}

/**
 * Every run on the swarm, a run's log opening under its row (RunBrowser); beside it, how runs here and on its stacks
 * go (bars: height how long, red when one failed) and the latest of them, each a link to its run.
 */
function Runs({ id, stacks }: { id: string; stacks: string[] }) {
  const history = useTargetRuns('Swarm', id);
  const all = useSwarmRuns(history, stacks);
  return (
    <Columns
      main={<RunBrowser history={history} title={t('swarm.everyRun')} empty={t('swarm.everyChangeMadeOnThis')} />}
      side={
        <Section
          title={t('swarm.runsHereAndOnItsStacks')}
          description={all.runs.length ? runFacts(all.runs) : undefined}
          actions={
            <A
              href={`/activity?target=${id}`}
              morph={false}
              className="text-ui text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
            >
              {t('parts.allRuns')}
            </A>
          }
          flush
        >
          {all.runs.length ? (
            <>
              <div className="px-5 pt-3 pb-2">
                <RunBars runs={all.runs} label={t('swarm.runsHereAndOnItsStacks')} />
              </div>
              <div className="divide-y divide-border border-t border-border">
                {all.runs.slice(0, 6).map((u) => (
                  <RunRow key={u.id} u={u} on={u.target.id !== id ? u.target_name : undefined} />
                ))}
              </div>
            </>
          ) : (
            <p className="px-4 py-3 text-ui text-muted-foreground">
              {all.read ? t('parts.nothingHasRunHereYet') : t('parts.readingItsRuns')}
            </p>
          )}
        </Section>
      }
    />
  );
}
