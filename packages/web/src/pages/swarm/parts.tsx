/**
 * What the swarm page's tabs share (SwarmPage.tsx): Docker's states in Vigil's words, a service's replicas as a meter, a
 * node's tile, a figure card, the clock that reads everything again, how a run on the swarm is started and followed,
 * and a task's rows.
 *
 *   const tick = useSwarmTick(swarm.id)     changes when a run on the swarm ends or the socket reconnects
 *   void runOn('RemoveSwarmServices', { swarm, services: [id] }, t('…'), t('…'))    start, follow, say how it ended
 */
import { useEffect, useState, type ReactNode } from 'react';
import { Progress } from '@/etro/ui/progress';
import { Stat, StatLabel, StatValue } from '@/etro/ui/stat';
import { TableCell, TableRow } from '@/etro/ui/table';
import { Button } from '@/etro/ui/button';
import { toast } from '@/etro/ui/toast';
import { EyeIcon, ServerIcon, RowsIcon } from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import type { ExecParams, ExecuteName } from '../../lib/api';
import { runExecution } from '../../lib/run';
import { onLiveRefresh } from '../../lib/live';
import type { UpdateItem } from '../../lib/store';
import { useValue } from '../../lib/signal';
import { ago, short, tick } from '../../lib/format';
import type { Icon } from '../../lib/icons';
import { runEndToast, runWentWell, waitForRun } from '../../components/run';
import { StateMark } from '../../components/StateMark';
import { t, locale } from '../../i18n';

/** what an inspect dialog opens on: the kind of thing and its list row */
export type SwarmKind = 'node' | 'service' | 'task' | 'stack' | 'config' | 'secret';
export interface SwarmTarget {
  kind: SwarmKind;
  item: any;
}
/** open the inspect dialog on a row; undefined for someone without Inspect on the swarm (no row offers it) */
export type OnInspect = ((kind: SwarmKind, item: any) => void) | undefined;

// ---------------------------------------------------------------- Docker's states in Vigil's words
export const nodeState = (n: any) =>
  n.state === 'ready' ? (n.availability === 'active' ? 'Running' : 'Paused') : n.state === 'down' ? 'Down_' : 'Unknown';
export const serviceState = (s: any) =>
  s.update_status === 'updating'
    ? 'Deploying'
    : !String(s.mode).endsWith('job') && s.replicas_running < s.replicas_desired
      ? 'Unhealthy'
      : 'Running';
export const taskState = (it: any) =>
  it.state === 'running'
    ? 'Running'
    : it.state === 'complete'
      ? 'Exited'
      : ['failed', 'rejected', 'orphaned'].includes(it.state)
        ? 'Failed'
        : ['shutdown', 'remove'].includes(it.state)
          ? 'Stopped'
          : 'Deploying';
/** a node's availability (or that it is down) in words; a state Docker gives that Vigil has no word for, as Docker says it */
export const availWords = (n: any) =>
  n.state !== 'ready'
    ? n.state === 'down'
      ? t('state.Down')
      : n.state
    : n.availability === 'active'
      ? t('swarm.nodeActive')
      : n.availability === 'drain'
        ? t('swarm.nodeDrained')
        : t('swarm.nodePaused');
const replicaWords = (x: any) =>
  x.mode === 'global'
    ? t('swarm.replicasRunningOfT', { replicas_running: x.replicas_running, t: t('count.node', { n: x.replicas_desired }) })
    : t('swarm.replicasRunningOfReplicasDesired2', { replicas_running: x.replicas_running, replicas_desired: x.replicas_desired });
/** a task's name as Docker gives it: its service and slot ("fleet-stack_api.2") */
const taskName = (it: any) => `${it.service_name ?? short(it.service_id, 10)}${it.slot ? `.${it.slot}` : ''}`;
/** a role in words */
export const roleWords = (n: any) => (n.role === 'manager' ? t('swarm.manager2') : t('swarm.worker'));

// ---------------------------------------------------------------- reading again, running
export const SWARM_READ = { pollMs: 6000, fallback: [] };

export function useSwarmTick(id: string | undefined) {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!id) return;
    return onLiveRefresh(
      (e) => e.type === 'run' && e.run.target?.type === 'Swarm' && e.run.target.id === id && e.run.status === 'Complete',
      () => setTick((n) => n + 1),
      0,
    );
  }, [id]);
  return tick;
}

/** Start a run on the swarm and follow it to its end: `done` said when it went well, a failure in its own words. */
export async function runOn<N extends ExecuteName>(
  name: N,
  params: ExecParams<N>,
  what: string,
  done?: string,
): Promise<UpdateItem | null> {
  const u = await runExecution(name, params, what);
  if (!u) return null;
  try {
    const r = await waitForRun(u.id);
    runWentWell(name, params);
    if (done) toast.success(done);
    return r;
  } catch (e) {
    runEndToast(name, e, params);
    return null;
  }
}

// ---------------------------------------------------------------- small parts
/** a service's replicas: the share running as a line, the figure beside it (amber when short) */
export function Replicas({ x }: { x: any }) {
  const isShort = !String(x.mode).endsWith('job') && x.replicas_running < x.replicas_desired;
  const words = replicaWords(x);
  return (
    <span className="grid min-w-[7rem] gap-1" data-short={isShort ? '' : undefined}>
      <span className={cn('text-ui tabular-nums', isShort ? 'text-warning-text' : 'text-foreground')}>{words}</span>
      <Progress
        value={x.replicas_desired ? (x.replicas_running / x.replicas_desired) * 100 : 100}
        aria-label={t('swarm.nameReplicawordsRunning', { name: x.name, replicaWords: words, running: x.replicas_running })}
        className={cn(isShort && '[--mark:var(--warning)]')}
      />
    </span>
  );
}

/** a node's tile: the server's icon, amber when paused or drained, red when down; a manager's is raised */
export function NodeTile({ n }: { n: any }) {
  const tone =
    n.state === 'down'
      ? 'bg-destructive/12 text-destructive-text'
      : n.state !== 'ready' || n.availability !== 'active'
        ? 'bg-warning/15 text-warning-text'
        : n.role === 'manager'
          ? 'bg-mark-wash text-mark'
          : 'bg-muted text-muted-foreground';
  const I = n.role === 'manager' ? ServerIcon : RowsIcon;
  return (
    <span className={cn('grid size-8 shrink-0 place-items-center rounded-md', tone)}>
      <I aria-hidden="true" className="size-4" />
    </span>
  );
}

/** a name over a quiet line (a node's address, a service's mode), in a table's first cell */
export function NameCell({
  lead,
  name,
  line,
  title,
  mono,
}: {
  lead?: ReactNode;
  name: ReactNode;
  line?: ReactNode;
  title?: string;
  mono?: boolean;
}) {
  return (
    <span className="flex min-w-0 items-center gap-2.5" title={title}>
      {lead}
      <span className="grid min-w-0 gap-0.5">
        <span className={cn('truncate font-medium text-foreground', mono && 'font-mono')}>{name}</span>
        {line ? <span className="truncate text-meta text-muted-foreground">{line}</span> : null}
      </span>
    </span>
  );
}

/**
 * One key figure: its label with an icon, the number (rolling), what it is of, a line under it, and a meter. Its four
 * rows share their heights with the figures beside it (subgrid), so a label that wraps (German's are longer) moves every
 * number in the row down with it, never one alone.
 */
export function Figure(p: {
  icon: Icon;
  label: string;
  value: number | undefined;
  unit?: string;
  line?: ReactNode;
  /** 0 to 1: how much of the whole it is */
  meter?: number;
  warn?: boolean;
}) {
  return (
    <Stat className="row-span-4 grid-rows-subgrid gap-y-1.5 p-4">
      <StatLabel className="inline-flex items-center gap-1.5">
        <p.icon aria-hidden="true" className="size-4" />
        {p.label}
      </StatLabel>
      <span className="flex items-baseline gap-1.5">
        {p.value === undefined ? (
          <span className="text-display text-2xl text-muted-foreground">—</span>
        ) : (
          <StatValue value={p.value} locale={locale()} className={cn('text-2xl', p.warn && 'text-warning-text')} />
        )}
        {p.unit ? <span className="text-ui text-muted-foreground">{p.unit}</span> : null}
      </span>
      {p.line ? <span className="text-meta text-muted-foreground">{p.line}</span> : <span aria-hidden="true" />}
      {p.meter !== undefined ? (
        <Progress value={p.meter * 100} aria-hidden="true" className={cn('mt-1', p.warn && '[--mark:var(--warning)]')} />
      ) : (
        <span aria-hidden="true" />
      )}
    </Stat>
  );
}

/** a row of figure cards: two across on a narrow window, four on a wide one */
export function Figures({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section aria-label={label} className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      {children}
    </section>
  );
}

/** a row's Inspect button (shown only to someone with Inspect on the swarm) */
export function InspectButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <Button variant="ghost" size="icon-sm" aria-label={label} title={label} onClick={onClick}>
      <EyeIcon aria-hidden="true" />
    </Button>
  );
}

/**
 * A task as a row under its service: its replica (or Docker's name for it), its state, the node it runs on, what Docker
 * says of it (its error in red), when it last changed, and Inspect. `cols` is how many cells the table has: the message
 * takes what the others leave.
 */
export function TaskRow({ it, cols, onInspect, indent }: { it: any; cols: number; onInspect: OnInspect; indent?: boolean }) {
  useValue(tick);
  const said: string = it.error ?? (it.message || it.state);
  const moving = it.desired_state && it.desired_state !== it.state;
  return (
    <TableRow data-task={it.id} className="text-meta">
      <TableCell className={cn(indent && 'first:pl-14')}>
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate font-mono text-foreground" title={it.id}>
            {taskName(it)}
          </span>
          {moving ? (
            <span translate="no" className="shrink-0 text-muted-foreground">
              {`${it.state} → ${it.desired_state}`}
            </span>
          ) : null}
        </span>
      </TableCell>
      <TableCell>
        <StateMark state={taskState(it)} />
      </TableCell>
      <TableCell className="max-w-[12rem] truncate text-muted-foreground">{it.node_name ?? short(it.node_id, 10)}</TableCell>
      {/* Docker's own words (its task message or its error), as it says them */}
      <TableCell colSpan={Math.max(1, cols - 5)} className="max-w-[28rem]">
        <span translate="no" title={said} className={cn('block truncate', it.error ? 'text-destructive-text' : 'text-muted-foreground')}>
          {said}
        </span>
      </TableCell>
      <TableCell className="text-right whitespace-nowrap text-muted-foreground tabular-nums">{ago(it.updated)}</TableCell>
      <TableCell className="last:pr-5 text-right">
        {onInspect ? (
          <InspectButton
            label={t('swarm.inspectTaskServiceNameSlot', { service_name: it.service_name ?? '', slot: it.slot ?? '' })}
            onClick={() => onInspect('task', it)}
          />
        ) : null}
      </TableCell>
    </TableRow>
  );
}
