/**
 * A swarm's nodes (SwarmPage's Nodes tab): its figures (nodes ready, managers and the quorum they keep, its CPU and
 * memory, its stacks), then a row per node (its role and address, state, availability, capacity, the tasks it runs,
 * its labels) with its actions in a menu at the row's end: Inspect, Activate / Pause / Drain, Promote or Demote, Edit
 * labels, Remove from the swarm (asks first). An action the person may never take is not offered (Core's EXECUTIONS
 * level, `useLacksExecute`); the menu is not drawn when nothing is left in it.
 */
import { useState } from 'react';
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
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/etro/ui/dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/Table';
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CpuIcon,
  EyeIcon,
  LayersIcon,
  MoreVerticalIcon,
  PauseIcon,
  PlayIcon,
  RowsIcon,
  ServerIcon,
  StopIcon,
  TagIcon,
  TrashIcon,
} from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import { read } from '../../lib/api';
import { useRead } from '../../lib/reads';
import { useLacksExecute } from '../../lib/access';
import { bytes } from '../../lib/format';
import { Section } from '../../components/page';
import { StateMark } from '../../components/StateMark';
import { FaultNotice } from '../../components/FaultNotice';
import { useAsk } from '../../components/AskFirst';
import { KeyValueEditor, kvId, type KVPair } from '../../components/KeyValueEditor';
import { SWARM_READ, availWords, Figure, Figures, NameCell, NodeTile, nodeState, roleWords, runOn, type OnInspect } from './parts';
import { t } from '../../i18n';

const FLUSH = cn('rounded-none border-0 bg-transparent');
type Availability = 'active' | 'pause' | 'drain';
const AVAIL: { a: Availability; label: () => string; icon: typeof PlayIcon }[] = [
  { a: 'active', label: () => t('swarm.activate'), icon: PlayIcon },
  { a: 'pause', label: () => t('swarm.pause'), icon: PauseIcon },
  { a: 'drain', label: () => t('swarm.drain'), icon: StopIcon },
];

export function Nodes(p: { swarm: any; info: any; tick: string; onInspect: OnInspect }) {
  const id = p.swarm.id;
  const nodes = useRead(() => read('ListSwarmNodes', { swarm: id }), [id, p.tick], SWARM_READ);
  const tasks = useRead(() => read('ListSwarmTasks', { swarm: id }), [id, p.tick], SWARM_READ);
  const list = nodes.value;
  const runningOn = (node: string) => (tasks.value ?? []).filter((it) => it.node_id === node && it.state === 'running').length;
  const [labelsFor, setLabelsFor] = useState<any>(null);
  const { ask, Asking } = useAsk();
  const lacks = useLacksExecute();
  const mayUpdate = !lacks('UpdateSwarmNode', { swarm: id, node: '' });
  const mayRemove = !lacks('RemoveSwarmNodes', { swarm: id, nodes: [] });
  const i = p.info;
  const held = (list ?? []).filter((n) => n.availability !== 'active').length;

  const update = (n: any, change: { availability?: Availability; role?: 'manager' | 'worker' }) =>
    void runOn('UpdateSwarmNode', { swarm: id, node: n.id, ...change }, n.hostname).then(() => nodes.refetch());
  const remove = async (n: any) => {
    const ok = await ask({
      title: t('swarm.removeHostnameFromTheSwarm', { hostname: n.hostname }),
      body: n.state === 'ready' ? t('swarm.dockerRefusesANodeThat') : t('swarm.itIsDownItIs'),
      confirm: t('swarm.removeNode'),
      cancel: t('swarm.cancel'),
      danger: true,
    });
    if (!ok) return;
    await runOn(
      'RemoveSwarmNodes',
      { swarm: id, nodes: [n.id], force: n.state !== 'ready' },
      t('swarm.removeHostname', { hostname: n.hostname }),
      t('swarm.hostnameLeftTheSwarm', { hostname: n.hostname }),
    );
    nodes.refetch();
  };

  return (
    <div className="grid min-w-0 gap-5">
      <Figures label={t('swarm.nodes')}>
        <Figure
          icon={RowsIcon}
          label={t('swarm.nodesReadyLabel')}
          value={i.nodes_ready ?? 0}
          unit={t('swarm.ofNodes', { nodes: i.nodes ?? 0 })}
          meter={i.nodes ? (i.nodes_ready ?? 0) / i.nodes : undefined}
          warn={(i.nodes_ready ?? 0) < (i.nodes ?? 0)}
          line={held ? t('swarm.filtercountPausedOrDrained', { filterCount: held }) : t('swarm.everyNodeTakesTasks')}
        />
        <Figure
          icon={ServerIcon}
          label={t('swarm.managers')}
          value={i.managers ?? 0}
          unit={(i.managers ?? 0) === 1 ? t('swarm.manager') : t('swarm.managers2')}
          line={(i.managers ?? 0) < 3 ? t('swarm.threeKeepAQuorumThrough') : t('swarm.aQuorumThroughOneLoss')}
        />
        <Figure
          icon={CpuIcon}
          label={t('swarm.cpuTogether')}
          value={(list ?? []).reduce((n, x) => n + (x.cpus ?? 0), 0)}
          unit="CPU"
          line={t('swarm.bytesOfMemory', { bytes: bytes((list ?? []).reduce((n, x) => n + (x.memory_bytes ?? 0), 0)) })}
        />
        <Figure
          icon={LayersIcon}
          label={t('swarm.stacks')}
          value={i.stacks ?? 0}
          unit={(i.stacks ?? 0) === 1 ? t('swarm.stack') : t('swarm.stacks2')}
          line={t('swarm.tOnIt', { t: t('count.service', { n: i.services ?? 0 }) })}
        />
      </Figures>
      <Section title={t('swarm.nodes')} description={list?.length ? t('count.node', { n: list.length }) : undefined} flush>
        {nodes.fault && !list?.length ? (
          <div className="p-3">
            <FaultNotice of={nodes} />
          </div>
        ) : !list ? (
          <p className="px-5 py-4 text-ui text-muted-foreground">{t('swarm.readingTheNodes')}</p>
        ) : !list.length ? (
          <p className="px-5 py-4 text-ui text-muted-foreground">{t('swarm.noNodesAnswered')}</p>
        ) : (
          <Table caption={t('swarm.nodes')} containerClassName={FLUSH}>
            <TableHeader>
              <TableRow>
                <TableHead className="first:pl-5">{t('swarm.node')}</TableHead>
                <TableHead>{t('fleet.state')}</TableHead>
                <TableHead>{t('swarm.availability')}</TableHead>
                <TableHead>{t('swarm.capacity')}</TableHead>
                <TableHead className="text-right">{t('swarm.tasks')}</TableHead>
                <TableHead>{t('swarm.labels')}</TableHead>
                <TableHead className="last:pr-5">
                  <span className="sr-only">{t('swarm.more')}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {list.map((n) => (
                <TableRow key={n.id} data-node={n.hostname}>
                  <TableCell className="max-w-[22rem] min-w-[13rem] first:pl-5">
                    <NameCell
                      lead={<NodeTile n={n} />}
                      title={n.id}
                      name={n.leader ? `${n.hostname} · ${t('swarm.leader')}` : n.hostname}
                      line={t('swarm.vAddrPlatformEngineEngine', {
                        v: roleWords(n),
                        addr: n.addr,
                        platform: n.platform,
                        engine_version: n.engine_version,
                      })}
                    />
                  </TableCell>
                  <TableCell>
                    <StateMark state={nodeState(n)} />
                  </TableCell>
                  <TableCell className={cn(n.availability === 'active' && n.state === 'ready' ? '' : 'text-warning-text')}>
                    {availWords(n)}
                  </TableCell>
                  <TableCell className="whitespace-nowrap tabular-nums">
                    {t('swarm.cpusCpuBytes', { cpus: n.cpus, bytes: bytes(n.memory_bytes) })}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{tasks.value ? runningOn(n.id) : '—'}</TableCell>
                  <TableCell className="max-w-[16rem]">
                    <Labels labels={n.labels} />
                  </TableCell>
                  <TableCell className="last:pr-5 text-right">
                    <NodeMenu
                      n={n}
                      onInspect={p.onInspect}
                      mayUpdate={mayUpdate}
                      mayRemove={mayRemove}
                      onUpdate={(change) => update(n, change)}
                      onLabels={() => setLabelsFor(n)}
                      onRemove={() => void remove(n)}
                    />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Section>
      <LabelsDialog node={labelsFor} swarm={id} onClose={() => setLabelsFor(null)} onSaved={() => nodes.refetch()} />
      <Asking />
    </div>
  );
}

/** a node's first labels as chips ("no labels" when it has none) */
function Labels({ labels }: { labels?: Record<string, string> }) {
  const all = Object.entries(labels ?? {});
  if (!all.length) return <span className="text-muted-foreground">{t('swarm.noLabels')}</span>;
  return (
    <span className="flex min-w-0 flex-wrap gap-1">
      {all.slice(0, 3).map(([k, v]) => (
        <span key={k} title={v ? `${k}=${v}` : k} className="max-w-full truncate rounded-sm bg-muted px-1.5 font-mono text-meta">
          {v ? `${k}=${v}` : k}
        </span>
      ))}
      {all.length > 3 ? <span className="text-meta text-muted-foreground">+{all.length - 3}</span> : null}
    </span>
  );
}

/** a node's actions: only those the person may take; not drawn when none is left */
function NodeMenu(p: {
  n: any;
  onInspect: OnInspect;
  mayUpdate: boolean;
  mayRemove: boolean;
  onUpdate: (change: { availability?: Availability; role?: 'manager' | 'worker' }) => void;
  onLabels: () => void;
  onRemove: () => void;
}) {
  const n = p.n;
  if (!p.onInspect && !p.mayUpdate && !p.mayRemove) return null;
  const label = t('swarm.actOnHostname', { hostname: n.hostname });
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label={label} title={label} />}>
        <MoreVerticalIcon aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-56">
        {p.onInspect ? (
          <DropdownMenuItem onClick={() => p.onInspect!('node', n)}>
            <EyeIcon aria-hidden="true" />
            {t('swarm.inspect2')}
          </DropdownMenuItem>
        ) : null}
        {p.mayUpdate ? (
          <>
            {p.onInspect ? <DropdownMenuSeparator /> : null}
            <DropdownMenuGroup>
              <DropdownMenuLabel>{t('swarm.availability')}</DropdownMenuLabel>
              {AVAIL.filter((x) => x.a !== n.availability).map((x) => (
                <DropdownMenuItem key={x.a} onClick={() => p.onUpdate({ availability: x.a })}>
                  <x.icon aria-hidden="true" />
                  {x.label()}
                </DropdownMenuItem>
              ))}
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuLabel>{t('swarm.role')}</DropdownMenuLabel>
              {n.role === 'manager' ? (
                <DropdownMenuItem onClick={() => p.onUpdate({ role: 'worker' })}>
                  <ArrowDownIcon aria-hidden="true" />
                  {t('swarm.demoteToWorker')}
                </DropdownMenuItem>
              ) : (
                <DropdownMenuItem onClick={() => p.onUpdate({ role: 'manager' })}>
                  <ArrowUpIcon aria-hidden="true" />
                  {t('swarm.promoteToManager')}
                </DropdownMenuItem>
              )}
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={p.onLabels}>
              <TagIcon aria-hidden="true" />
              {t('swarm.editLabels')}
            </DropdownMenuItem>
          </>
        ) : null}
        {p.mayRemove ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onClick={p.onRemove}>
              <TrashIcon aria-hidden="true" />
              {t('swarm.removeFromTheSwarm')}
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** A node's labels, edited as key and value rows; only what changed is sent (label_add, label_rm). */
function LabelsDialog(p: { node: any; swarm: string; onClose: () => void; onSaved: () => void }) {
  const [pairs, setPairs] = useState<KVPair[]>([]);
  const [valid, setValid] = useState(true);
  // each node it opens on starts from that node's labels (kept while it closes)
  const [shown, setShown] = useState<any>(null);
  if (p.node && p.node !== shown) {
    setShown(p.node);
    setPairs(Object.entries(p.node.labels ?? {}).map(([key, value]) => ({ id: kvId(), key, value: String(value) })));
    setValid(true);
  }
  const n = shown;
  const save = async () => {
    if (!n) return;
    const before: Record<string, string> = n.labels ?? {};
    const after = Object.fromEntries(pairs.filter((x) => x.key.trim()).map((x) => [x.key.trim(), x.value]));
    const label_add = Object.entries(after)
      .filter(([k, v]) => before[k] !== v)
      .map(([k, v]) => `${k}=${v}`);
    const label_rm = Object.keys(before).filter((k) => !(k in after));
    p.onClose();
    if (!label_add.length && !label_rm.length) return;
    await runOn(
      'UpdateSwarmNode',
      { swarm: p.swarm, node: n.id, label_add, label_rm },
      t('swarm.labelsOnHostname', { hostname: n.hostname }),
      t('swarm.labelsSavedOnHostname', { hostname: n.hostname }),
    );
    p.onSaved();
  };
  return (
    <Dialog open={!!p.node} onOpenChange={(o) => !o && p.onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t('swarm.labelsOnHostname', { hostname: n?.hostname ?? '' })}</DialogTitle>
          <DialogDescription>{t('swarm.placementConstraintsReadTheseNode')}</DialogDescription>
        </DialogHeader>
        <KeyValueEditor
          kind="label"
          label={t('swarm.nodeLabels')}
          value={pairs}
          reorder={false}
          onChange={(x, ok) => {
            setPairs(x);
            setValid(ok);
          }}
        />
        <DialogFooter>
          <Button variant="ghost" onClick={p.onClose}>
            {t('swarm.cancel')}
          </Button>
          <Button data-dialog-main="" disabled={!valid} onClick={() => void save()}>
            {t('swarm.saveLabels')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
