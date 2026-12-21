/**
 * A swarm's services, grouped by stack (SwarmPage's Services tab, with each service's tasks). Each
 * stack is a group whose head names it, says whether Vigil manages it (a link to its app, with the app's state) or it
 * was deployed outside Vigil, counts its services, and holds the stack's own actions (Inspect, Remove: asks first).
 * Services in no stack come last. A service's row says its state, replicas, image, published ports and when it changed,
 * with Inspect and Remove (asks first); a press on its name opens its tasks under it, and its logs (read through the
 * manager, searchable) under them. "Every task" opens every service's tasks at once; "Wanted now" or "With history" says
 * which tasks show (those Docker wants running, or every task it still keeps).
 */
import { Fragment, useMemo, useState } from 'react';
import { Button } from '@/etro/ui/button';
import { Label } from '@/etro/ui/label';
import { SegmentedControl, SegmentedControlItem } from '@/etro/ui/segmented-control';
import { Switch } from '@/etro/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/Table';
import { ChevronRightIcon, LayersIcon, TrashIcon } from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import { read } from '../../lib/api';
import { useList } from '../../lib/store';
import { useRead } from '../../lib/reads';
import { useValue } from '../../lib/signal';
import { useLacksExecute } from '../../lib/access';
import { A } from '../../lib/router';
import { ago, tick } from '../../lib/format';
import { hrefOf } from '../../lib/paths';
import { Section } from '../../components/page';
import { StateMark } from '../../components/StateMark';
import { Mono } from '../../components/app-parts';
import { FaultNotice } from '../../components/FaultNotice';
import { Lacks } from '../../components/Lacks';
import { LiveLogs } from '../../components/LiveLogs';
import { useAsk } from '../../components/AskFirst';
import { SWARM_READ, InspectButton, Replicas, runOn, serviceState, TaskRow, taskState, type OnInspect } from './parts';
import { t } from '../../i18n';

const FLUSH = cn('rounded-none border-0 bg-transparent');
/** the table's columns: service, state, replicas, image, ports, updated, actions */
const COLS = 7;
/** how many of an open service's tasks show (the newest first, as Docker lists them) */
const TASKS = 12;

interface Group {
  /** the stack's name; '' for the services in no stack */
  stack: string;
  services: any[];
  /** the stack as ListSwarmStacks has it (its service count) */
  row?: { name: string; services: number };
}

export function Services(p: { swarm: any; tick: string; onInspect: OnInspect; canLogs: boolean }) {
  useValue(tick);
  const id = p.swarm.id;
  const services = useRead(() => read('ListSwarmServices', { swarm: id }), [id, p.tick], SWARM_READ);
  const stacks = useRead(() => read('ListSwarmStacks', { swarm: id }), [id, p.tick], SWARM_READ);
  const tasks = useRead(() => read('ListSwarmTasks', { swarm: id }), [id, p.tick], SWARM_READ);
  const apps = useList('App');
  const lacks = useLacksExecute();
  const mayRemoveService = !lacks('RemoveSwarmServices', { swarm: id, services: [] });
  const mayRemoveStack = !lacks('RemoveSwarmStacks', { swarm: id, stacks: [] });
  const { ask, Asking } = useAsk();
  /** the services opened one by one (their tasks and logs show) */
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [every, setEvery] = useState(false);
  const [history, setHistory] = useState(false);
  const list = services.value;
  const managed = (name: string) => apps.find((a) => !a.template && (a.name === name || a.info?.project_name === name));

  const groups = useMemo<Group[]>(() => {
    const by = new Map<string, Group>();
    for (const s of stacks.value ?? []) by.set(s.name, { stack: s.name, services: [], row: s });
    const loose: Group = { stack: '', services: [] };
    for (const s of list ?? []) {
      if (!s.stack) loose.services.push(s);
      else {
        const g: Group = by.get(s.stack) ?? { stack: s.stack, services: [] };
        g.services.push(s);
        by.set(s.stack, g);
      }
    }
    const named = [...by.values()].sort((a, b) => a.stack.localeCompare(b.stack));
    return loose.services.length ? [...named, loose] : named;
  }, [list, stacks.value]);

  const wanted = (it: any) => history || it.desired_state === 'running' || it.state === 'running';
  const allTasks = (tasks.value ?? []).filter(wanted);
  const tasksOf = (service: string) =>
    allTasks.filter((it) => it.service_id === service).sort((a, b) => (a.slot ?? 0) - (b.slot ?? 0) || b.updated - a.updated);
  const running = allTasks.filter((it) => taskState(it) === 'Running').length;
  const failed = allTasks.filter((it) => taskState(it) === 'Failed').length;
  const isShort = (list ?? []).filter((s) => serviceState(s) === 'Unhealthy').length;

  const toggle = (sid: string) =>
    setOpen((was) => {
      const next = new Set(was);
      if (next.has(sid)) next.delete(sid);
      else next.add(sid);
      return next;
    });
  const removeService = async (s: any) => {
    const ok = await ask({
      title: t('swarm.removeName2', { name: s.name }),
      body: t('swarm.itsTasksStopOnEvery'),
      confirm: t('swarm.removeService'),
      danger: true,
    });
    if (!ok) return;
    await runOn(
      'RemoveSwarmServices',
      { swarm: id, services: [s.id] },
      t('swarm.removeName', { name: s.name }),
      t('swarm.removedName', { name: s.name }),
    );
    services.refetch();
  };
  const removeStack = async (name: string) => {
    const ok = await ask({
      title: t('swarm.removeTheStackRemoving', { removing: name }),
      body: t('swarm.dockerStackRmItsServices'),
      confirm: t('swarm.removeStack'),
      danger: true,
    });
    if (!ok) return;
    await runOn('RemoveSwarmStacks', { swarm: id, stacks: [name] }, t('swarm.removeN', { n: name }), t('swarm.removedN', { n: name }));
    services.refetch();
    stacks.refetch();
  };

  const facts = list
    ? [
        t('count.service', { n: list.length }) +
          (isShort
            ? ' ' + t('swarm.shortShortOfTheirReplicas2', { short_: isShort })
            : list.length
              ? t('swarm.everyOneAtItsReplicas2')
              : ''),
        tasks.value
          ? `${t('count.task', { n: allTasks.length })}${running ? ' ' + t('swarm.countRunning', { count: running }) : ''}${failed ? ' ' + t('swarm.countFailed', { count: failed }) : ''}`
          : '',
      ]
        .filter(Boolean)
        .join(' · ')
    : undefined;

  const toolbar = (
    <>
      <span className="inline-flex items-center gap-2">
        <Switch id="swarm-every-task" checked={every} onCheckedChange={setEvery} />
        <Label htmlFor="swarm-every-task" className="text-ui font-normal">
          {t('swarm.everyTask')}
        </Label>
      </span>
      <SegmentedControl<string>
        aria-label={t('swarm.whichTasks')}
        size="sm"
        value={history ? 'all' : 'now'}
        onValueChange={(v) => setHistory(v === 'all')}
      >
        <SegmentedControlItem value="now">{t('swarm.wantedNow')}</SegmentedControlItem>
        <SegmentedControlItem value="all">{t('swarm.withHistory')}</SegmentedControlItem>
      </SegmentedControl>
    </>
  );

  return (
    <Section title={t('swarm.services')} description={facts} flush>
      {list?.length ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border px-5 py-2.5">{toolbar}</div>
      ) : null}
      {services.fault && !list?.length ? (
        <div className="p-3">
          <FaultNotice of={services} />
        </div>
      ) : !list ? (
        <p className="px-5 py-4 text-ui text-muted-foreground">{t('swarm.readingTheServices')}</p>
      ) : !list.length && !groups.length ? (
        <p className="px-5 py-4 text-ui text-muted-foreground">{t('swarm.noServicesRunOnThis')}</p>
      ) : (
        <Table caption={t('swarm.services')} containerClassName={FLUSH}>
          <TableHeader>
            <TableRow>
              <TableHead className="first:pl-5">{t('swarm.service')}</TableHead>
              <TableHead>{t('fleet.state')}</TableHead>
              <TableHead>{t('swarm.replicas')}</TableHead>
              <TableHead>{t('swarm.image')}</TableHead>
              <TableHead>{t('server.ports')}</TableHead>
              <TableHead className="text-right">{t('swarm.updated')}</TableHead>
              <TableHead className="last:pr-5">
                <span className="sr-only">{t('swarm.serviceActions')}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          {groups.map((g) => {
            const app = g.stack ? managed(g.stack) : undefined;
            return (
              <TableBody
                key={g.stack || ':loose'}
                data-stack={g.stack || undefined}
                aria-label={g.stack ? t('swarm.stackName', { name: g.stack }) : t('swarm.notInAStack')}
              >
                <TableRow className="bg-muted/40 hover:bg-muted/40">
                  <TableCell colSpan={COLS - 1} className="first:pl-5">
                    <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                      <LayersIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                      {g.stack ? (
                        app ? (
                          <A
                            href={hrefOf('App', app.id)}
                            data-morph-key={app.id}
                            className="font-medium text-foreground underline-offset-4 hover:underline"
                          >
                            {g.stack}
                          </A>
                        ) : (
                          <span className="font-medium text-foreground">{g.stack}</span>
                        )
                      ) : (
                        <span className="font-medium text-muted-foreground">{t('swarm.notInAStack')}</span>
                      )}
                      {app ? <StateMark state={app.state} type="App" /> : null}
                      <span className="text-meta text-muted-foreground">
                        {t('count.service', { n: g.services.length || (g.row?.services ?? 0) })}
                        {g.stack ? ` · ${app ? t('swarm.managedByVigil') : t('swarm.deployedOutsideVigil')}` : ''}
                      </span>
                    </span>
                  </TableCell>
                  <TableCell className="last:pr-5 text-right whitespace-nowrap">
                    {g.stack && p.onInspect ? (
                      <Button
                        variant="ghost"
                        size="xs"
                        onClick={() => p.onInspect!('stack', g.row ?? { name: g.stack, services: g.services.length })}
                      >
                        {t('swarm.inspect')}
                      </Button>
                    ) : null}
                    {g.stack && mayRemoveStack ? (
                      <Button variant="ghost" size="xs" onClick={() => void removeStack(g.stack)}>
                        {t('swarm.remove')}
                      </Button>
                    ) : null}
                  </TableCell>
                </TableRow>
                {g.services.map((s) => {
                  const isOpen = open.has(s.id);
                  const shown = isOpen || every;
                  const mine = shown ? tasksOf(s.id).slice(0, isOpen ? TASKS : undefined) : [];
                  // a stack's service is named stack_service: its group says the stack, its row the service
                  const short = g.stack && s.name.startsWith(`${g.stack}_`) ? s.name.slice(g.stack.length + 1) : s.name;
                  return (
                    <Fragment key={s.id}>
                      <TableRow data-service={s.name} data-state={isOpen ? 'selected' : undefined}>
                        <TableCell className="max-w-[20rem] min-w-[9rem] first:pl-5">
                          <button
                            type="button"
                            aria-expanded={isOpen}
                            aria-label={t('swarm.nameItsTasksAndLogs', { name: s.name })}
                            onClick={() => toggle(s.id)}
                            className="flex min-w-0 items-center gap-2 rounded-sm text-left focus-visible:focus-ring"
                          >
                            <ChevronRightIcon
                              aria-hidden="true"
                              className={cn(
                                'size-4 shrink-0 text-muted-foreground transition-transform duration-(--etro-dur-fade)',
                                isOpen && 'rotate-90',
                              )}
                            />
                            <span className="grid min-w-0 gap-0.5">
                              <span className="truncate font-medium text-foreground" title={s.name}>
                                {short}
                              </span>
                              <span className="truncate text-meta text-muted-foreground">{String(s.mode).replace('-', ' ')}</span>
                            </span>
                          </button>
                        </TableCell>
                        <TableCell>
                          <StateMark state={serviceState(s)} />
                        </TableCell>
                        <TableCell>
                          <Replicas x={s} />
                        </TableCell>
                        <TableCell className="max-w-[16rem] truncate">
                          <Mono>{String(s.image).split('@')[0]}</Mono>
                        </TableCell>
                        <TableCell className="tabular-nums">
                          {(s.ports ?? []).filter((x: any) => x.public_port).length ? (
                            <span className="inline-flex flex-wrap gap-x-3">
                              {(s.ports ?? [])
                                .filter((x: any) => x.public_port)
                                .map((x: any) => (
                                  <span
                                    key={`${x.public_port}/${x.type}`}
                                  >{`${x.public_port}→${x.private_port}${x.type === 'tcp' ? '' : `/${x.type}`}`}</span>
                                ))}
                            </span>
                          ) : (
                            <span className="text-muted-foreground">—</span>
                          )}
                        </TableCell>
                        <TableCell className="text-right whitespace-nowrap text-muted-foreground tabular-nums">{ago(s.updated)}</TableCell>
                        <TableCell className="last:pr-5 text-right whitespace-nowrap">
                          {p.onInspect ? (
                            <InspectButton label={t('swarm.inspectName', { name: s.name })} onClick={() => p.onInspect!('service', s)} />
                          ) : null}
                          {mayRemoveService ? (
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              aria-label={t('swarm.removeName', { name: s.name })}
                              title={t('swarm.removeName', { name: s.name })}
                              onClick={() => void removeService(s)}
                            >
                              <TrashIcon aria-hidden="true" />
                            </Button>
                          ) : null}
                        </TableCell>
                      </TableRow>
                      {shown && !mine.length ? (
                        <TableRow className="text-meta">
                          <TableCell colSpan={COLS} className="text-muted-foreground first:pl-14">
                            {tasks.value ? t('swarm.noTasks2') : t('swarm.readingTheTasks')}
                          </TableCell>
                        </TableRow>
                      ) : null}
                      {mine.map((it) => (
                        <TaskRow key={it.id} it={it} cols={COLS} onInspect={p.onInspect} indent />
                      ))}
                      {isOpen ? (
                        <TableRow className="hover:bg-transparent">
                          <TableCell colSpan={COLS} className="pb-4 whitespace-normal first:pl-14">
                            <ServiceLogs swarm={id} service={s} canLogs={p.canLogs} />
                          </TableCell>
                        </TableRow>
                      ) : null}
                    </Fragment>
                  );
                })}
              </TableBody>
            );
          })}
        </Table>
      )}
      <Asking />
    </Section>
  );
}

/** An open service's logs, read through the manager (no socket follows a service): the last lines, Reload, the search. */
function ServiceLogs({ swarm, service, canLogs }: { swarm: string; service: any; canLogs: boolean }) {
  if (!canLogs) return <Lacks what="Logs" on={t('swarm.thisSwarm')} doing={t('parts.toReadItsLogs')} />;
  // a stack's service is named stack_service: the lines say the service
  const source =
    service.stack && service.name.startsWith(`${service.stack}_`) ? service.name.slice(service.stack.length + 1) : service.name;
  return (
    <LiveLogs
      sources={[{ source, container: '', scope: {} }]}
      label={t('swarm.nameLogs', { name: service.name })}
      height={320}
      tailUnit={t('swarm.linesOfEachTask')}
      read={(tail) => read('GetSwarmServiceLog', { swarm, service: service.id, tail })}
      find={(s) =>
        read('SearchSwarmServiceLog', { swarm, service: service.id, terms: s.terms, combinator: s.combinator, invert: s.invert })
      }
    />
  );
}
