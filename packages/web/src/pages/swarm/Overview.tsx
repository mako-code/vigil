/**
 * A swarm at a glance (SwarmPage's first tab): its figures across the top (nodes ready, services at their replica
 * count, tasks running, its capacity); then its open alerts when there are any, its first services at their replicas
 * and its nodes (what each holds, how many tasks it runs) in the main column; what Vigil runs on it and the servers that
 * manage it in the side column.
 */
import { useMemo } from 'react';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/Table';
import { BoxIcon, CpuIcon, PlayCircleIcon, RowsIcon } from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import { read } from '../../lib/api';
import { store, useList } from '../../lib/store';
import { useRead } from '../../lib/reads';
import { useValue } from '../../lib/signal';
import { ago, bytes, tick } from '../../lib/format';
import { hrefOf } from '../../lib/paths';
import { kindName } from '../../lib/kinds';
import { TYPE_ICON } from '../../lib/icons';
import { Columns, Section } from '../../components/page';
import { StateMark } from '../../components/StateMark';
import { Mono } from '../../components/app-parts';
import { FaultNotice } from '../../components/FaultNotice';
import { OpenAlerts, RowTile, SideRow } from '../../components/SidePanels';
import { TabLink } from '../../components/AutomateKit';
import { SWARM_READ, availWords, Figure, Figures, NameCell, NodeTile, Replicas, roleWords, nodeState, serviceState } from './parts';
import { t } from '../../i18n';

/** how many services the Overview lists before "All services" */
const FIRST = 5;
const FLUSH = cn('rounded-none border-0 bg-transparent');
const quiet = (s: string) => <p className="px-5 py-4 text-ui text-muted-foreground">{s}</p>;

export function SwarmOverview(p: {
  swarm: any;
  info: any;
  tick: string;
  servers: { id: string; name: string; state: string }[];
  onTab: (it: string) => void;
}) {
  useValue(tick);
  const id = p.swarm.id;
  const nodes = useRead(() => read('ListSwarmNodes', { swarm: id }), [id, p.tick], SWARM_READ);
  const services = useRead(() => read('ListSwarmServices', { swarm: id }), [id, p.tick], SWARM_READ);
  const tasks = useRead(() => read('ListSwarmTasks', { swarm: id }), [id, p.tick], SWARM_READ);
  const nodeList = nodes.value;
  const svcList = services.value;
  const taskList = tasks.value;
  const runningOn = (node: string) => (taskList ?? []).filter((it) => it.node_id === node && it.state === 'running').length;
  const apps = useList('App');
  const stacks = useMemo(() => apps.filter((x) => !x.template && x.info.swarm_id === id), [apps, id]);
  const alerts = useValue(store.alerts);
  const alertIds = [id, ...stacks.map((x) => x.id)];
  const anyAlert = alerts.some((a) => alertIds.includes(a.target?.id));
  const cpus = (nodeList ?? []).reduce((n, x) => n + (x.cpus ?? 0), 0);
  const memory = (nodeList ?? []).reduce((n, x) => n + (x.memory_bytes ?? 0), 0);
  const tasksUp = (taskList ?? []).filter((it) => it.state === 'running').length;
  const isShort = (svcList ?? []).filter((s) => serviceState(s) === 'Unhealthy').length;
  const answering = p.info.manager_server_id as string | undefined;
  const i = p.info;

  const servicesCard = (
    <Section
      title={t('swarm.services')}
      description={
        svcList
          ? svcList.length
            ? t('swarm.servicesHealthyOfTAt', { services_healthy: i.services_healthy ?? 0, t: t('count.service', { n: svcList.length }) })
            : t('swarm.noneYetDeployAStack')
          : undefined
      }
      actions={
        svcList?.length ? (
          <TabLink tab="services" onTab={p.onTab}>
            {t('swarm.allServices')}
          </TabLink>
        ) : undefined
      }
      flush
    >
      {services.fault && !svcList?.length ? (
        <div className="p-3">
          <FaultNotice of={services} />
        </div>
      ) : !svcList ? (
        quiet(t('swarm.readingTheServices'))
      ) : svcList.length ? (
        <Table caption={t('swarm.services')} containerClassName={FLUSH}>
          <TableHeader>
            <TableRow>
              <TableHead className="first:pl-5">{t('swarm.service')}</TableHead>
              <TableHead>{t('fleet.state')}</TableHead>
              <TableHead>{t('swarm.replicas')}</TableHead>
              <TableHead>{t('swarm.image')}</TableHead>
              <TableHead className="last:pr-5 text-right">{t('swarm.updated')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {svcList.slice(0, FIRST).map((x) => (
              <TableRow key={x.id}>
                <TableCell className="max-w-[16rem] min-w-[11rem] first:pl-5">
                  <NameCell
                    name={x.name}
                    line={[String(x.mode).replace('-', ' '), x.stack ? t('swarm.stackName', { name: x.stack }) : '']
                      .filter(Boolean)
                      .join(' · ')}
                  />
                </TableCell>
                <TableCell>
                  <StateMark state={serviceState(x)} />
                </TableCell>
                <TableCell>
                  <Replicas x={x} />
                </TableCell>
                <TableCell className="max-w-[16rem] truncate">
                  <Mono>{String(x.image).split('@')[0]}</Mono>
                </TableCell>
                <TableCell className="last:pr-5 text-right whitespace-nowrap text-muted-foreground tabular-nums">
                  {ago(x.updated)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : null}
    </Section>
  );

  const nodesCard = (
    <Section
      title={t('swarm.nodes')}
      description={
        nodeList
          ? nodeList.length
            ? t('swarm.nodesReadyOfTReady', { nodes_ready: i.nodes_ready ?? 0, t: t('count.node', { n: nodeList.length }) })
            : t('swarm.noneAnswered')
          : undefined
      }
      actions={
        <TabLink tab="nodes" onTab={p.onTab}>
          {t('swarm.manageNodes')}
        </TabLink>
      }
      flush
    >
      {nodes.fault && !nodeList?.length ? (
        <div className="p-3">
          <FaultNotice of={nodes} />
        </div>
      ) : !nodeList ? (
        quiet(t('swarm.readingTheNodes'))
      ) : nodeList.length ? (
        <Table caption={t('swarm.nodes')} containerClassName={FLUSH}>
          <TableHeader>
            <TableRow>
              <TableHead className="first:pl-5">{t('swarm.node')}</TableHead>
              <TableHead>{t('fleet.state')}</TableHead>
              <TableHead>{t('swarm.role')}</TableHead>
              <TableHead>{t('swarm.capacity')}</TableHead>
              <TableHead className="last:pr-5 text-right">{t('swarm.tasks')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {nodeList.map((n) => (
              <TableRow key={n.id}>
                <TableCell className="max-w-[18rem] min-w-[12rem] first:pl-5">
                  <NameCell
                    lead={<NodeTile n={n} />}
                    name={n.hostname}
                    line={`${n.addr} · ${n.platform}`}
                    title={t('swarm.availwordsEngineEngineVersion', { availWords: availWords(n), engine_version: n.engine_version })}
                  />
                </TableCell>
                <TableCell>
                  <StateMark state={nodeState(n)} />
                </TableCell>
                <TableCell className="whitespace-nowrap">
                  {roleWords(n)}
                  {n.leader ? ` · ${t('swarm.leader')}` : ''}
                </TableCell>
                <TableCell className="whitespace-nowrap tabular-nums">
                  {t('swarm.cpusCpuBytes', { cpus: n.cpus, bytes: bytes(n.memory_bytes) })}
                </TableCell>
                <TableCell className="last:pr-5 text-right tabular-nums">{taskList ? runningOn(n.id) : '—'}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : null}
    </Section>
  );

  const vigilCard = (
    <Section
      title={t('swarm.vigilRunsHere')}
      description={stacks.length ? undefined : t('swarm.nothingYetPickThisSwarm')}
      flush={!!stacks.length}
    >
      {stacks.length ? (
        <div className="divide-y divide-border" aria-label={t('swarm.whatVigilRunsHere')}>
          {stacks.map((x) => (
            <SideRow
              key={x.id}
              href={hrefOf('App', x.id)}
              lead={<RowTile icon={TYPE_ICON.App} />}
              title={
                <span className="inline-flex min-w-0 items-center gap-2">
                  <span className="truncate">{x.name}</span>
                  <StateMark state={x.state} type="App" />
                </span>
              }
              line={`${kindName('App')} · ${t('swarm.runningOfTRunning', {
                running: x.info.running ?? 0,
                t: t('count.replica', { n: x.info.containers ?? 0 }),
              })}${x.info.last_deployed_at ? ' ' + t('swarm.deployedAgo', { ago: ago(x.info.last_deployed_at) }) : ''}`}
            />
          ))}
        </div>
      ) : null}
    </Section>
  );

  const managersCard = (
    <Section
      title={t('swarm.itsManagers')}
      description={
        p.servers.length
          ? p.servers.some((s) => s.id === answering)
            ? t('swarm.nameAnswers', { name: p.servers.find((s) => s.id === answering)!.name })
            : t('swarm.noneAnswers')
          : t('swarm.nonePickedSettingsPicksThem')
      }
      flush={!!p.servers.length}
    >
      {p.servers.length ? (
        <div className="divide-y divide-border" aria-label={t('swarm.itsManagers')}>
          {p.servers.map((s, n) => (
            <SideRow
              key={s.id}
              href={hrefOf('Server', s.id)}
              lead={<RowTile icon={TYPE_ICON.Server} />}
              title={
                <span className="inline-flex min-w-0 items-center gap-2">
                  <span className="truncate">{s.name}</span>
                  <StateMark state={s.state} type="Server" />
                </span>
              }
              line={
                s.id === answering
                  ? t('swarm.answersAsItsManagerThe')
                  : n === 0
                    ? t('swarm.triedFirst')
                    : t('swarm.triedAfterName', { name: p.servers[n - 1]!.name })
              }
            />
          ))}
        </div>
      ) : null}
    </Section>
  );

  return (
    <div className="grid min-w-0 gap-5">
      <Figures label={t('swarm.nameNow', { name: p.swarm.name })}>
        <Figure
          icon={RowsIcon}
          label={t('swarm.nodesReadyLabel')}
          value={i.nodes_ready ?? 0}
          unit={t('swarm.ofNodes', { nodes: i.nodes ?? 0 })}
          meter={i.nodes ? (i.nodes_ready ?? 0) / i.nodes : undefined}
          warn={(i.nodes_ready ?? 0) < (i.nodes ?? 0)}
          line={`${t('count.manager', { n: i.managers ?? 0 })}, ${t('swarm.nWorkers', { n: (i.nodes ?? 0) - (i.managers ?? 0) })}`}
        />
        <Figure
          icon={BoxIcon}
          label={t('swarm.servicesAtTheirReplicas')}
          value={i.services_healthy ?? 0}
          unit={t('swarm.ofServices', { services: i.services ?? 0 })}
          meter={i.services ? (i.services_healthy ?? 0) / i.services : undefined}
          warn={isShort > 0}
          line={
            isShort
              ? t('swarm.shortShortOfTheirReplicas', { short_: isShort })
              : i.services
                ? t('swarm.everyOneAtItsReplicas')
                : t('swarm.noneDeployedYet')
          }
        />
        <Figure
          icon={PlayCircleIcon}
          label={t('swarm.tasksRunning')}
          value={taskList ? tasksUp : undefined}
          unit={taskList ? t('swarm.onNodelistcountOtherNodes', { nodeListCount: (nodeList ?? []).length }) : undefined}
          line={t('swarm.tDeployedToIt', { t: t('count.stack', { n: i.stacks ?? 0 }) })}
        />
        <Figure
          icon={CpuIcon}
          label={t('swarm.itsCapacity')}
          value={cpus}
          unit="CPU"
          line={t('swarm.bytesOfMemoryTogether', { bytes: bytes(memory) })}
        />
      </Figures>
      <Columns
        main={
          <>
            {anyAlert ? <OpenAlerts ids={alertIds} title={t('swarm.openAlerts')} /> : null}
            {servicesCard}
            {nodesCard}
          </>
        }
        side={
          <>
            {vigilCard}
            {managersCard}
          </>
        }
      />
    </div>
  );
}
