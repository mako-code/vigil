/**
 * One container: the header, its tabs, and on its Overview its latest lines and what it
 * mounts beside its load and what it is (its image, command, ports, restart policy, health, networks, variables) and
 * what it belongs to. Then its logs as they happen, what Docker says about it, its processes (docker top), and a shell
 * in it (or attached to its main process).
 *
 * The header is where a row or card of the containers list lands (data-morph-key), drawn at once from what the address
 * says: its name, its state, its image and ports as chips, the facts line (where it runs or whose service it is, how
 * long it has been up, when it was created, what it belongs to, its restarts); Stop or Start and Restart, then More
 * (Pause or Unpause, the shell's own page, Attach, Adopt as an app, Save as an image, then Destroy, set apart).
 *
 * Containers have no permission of their own: what a person may do here is their permission on its server (Operate
 * starts and stops; Terminal, Attach, Logs, Inspect and Processes each open their tab; Manage saves an image and,
 * with Inspect and leave to make apps, adopts one).
 */
import { ContainerShell, TerminalBoundary } from '../components/LazyTerminal';
import { useContext, useEffect, useMemo, useState, type MouseEvent, type ReactNode } from 'react';
import { Badge } from '@/etro/ui/badge';
import { buttonVariants } from '@/etro/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/etro/ui/dialog';
import { Button } from '@/etro/ui/button';
import { Label } from '@/etro/ui/label';
import { toast } from '@/etro/ui/toast';
import {
  ActivityIcon,
  AlertCircleIcon,
  ChevronRightIcon,
  ContainerIcon,
  ExternalIcon,
  FolderIcon,
  HardDriveIcon,
  ImageIcon,
  LayersIcon,
  PackageIcon,
  PauseIcon,
  PlayIcon,
  PlugIcon,
  RefreshIcon,
  StopIcon,
  TerminalIcon,
  TrashIcon,
  UnlinkIcon,
} from '@/etro/ui/icons';
import { read, write, ApiError } from '../lib/api';
import { PageAccessContext, useLacksExecute } from '../lib/access';
import { useMediaQuery } from '../lib/media';
import { store, useList, useUser } from '../lib/store';
import { useRead } from '../lib/reads';
import { useValue } from '../lib/signal';
import { A, go, setQuery, useQuery, useTab } from '../lib/router';
import { runExecution } from '../lib/run';
import { ago } from '../lib/format';
import { hrefOf, containerKey } from '../lib/paths';
import { ContainerStatus } from '../lib/uptime';
import { Columns, Facts, Page, ResourceHeader, Section, TabBody } from '../components/page';
import { ExecButton } from '../components/run';
import { useAsk } from '../components/AskFirst';
import { Empty, Mono } from '../components/app-parts';
import { FaultNotice } from '../components/FaultNotice';
import { Lacks } from '../components/Lacks';
import { LiveLogs } from '../components/LiveLogs';
import { LiveFigures, type FigureSample } from '../components/LiveFigures';
import { ContainerInspect, restartWords } from '../components/ContainerInspect';
import { LogTail, portHref, publishedOf } from '../components/SidePanels';
import { MoreButton, type MenuItem } from '../components/ResourceMenu';
import { ImageNameDialog } from '../components/ImageNameDialog';
import { ServerProcesses } from '../components/ServerProcesses';
import { TextField } from '../components/ConfigForm';
import { containerState, publishedPorts } from '../components/ContainerList';
import { execHref, ownerIcon } from './fleet-shared';
import { t, Msg } from '../i18n';

const TABS = ['overview', 'logs', 'inspect', 'processes', 'shell'] as const;
type Tab = (typeof TABS)[number];
type Perm = { level: string; specific: string[] };

export function ContainerPage(p: { server: string; container: string }) {
  const name = p.container;
  const servers = useList('Server');
  const server = servers.find((x) => x.id === p.server || x.name === p.server);
  const sid = server?.id ?? p.server;
  const changed = useValue(store.containersTick);
  const q = useQuery();

  const list = useRead(() => read('ListAllContainers', { servers: [sid] }), [sid, changed]);
  const item = useMemo(() => (list.value ?? []).find((c) => c.name === name || c.id === name), [list.value, name]);
  // a link by id (an older or pasted one) is titled by the container's name once it is found
  const title = item?.name ?? name;
  // what this person may do here comes from their permission on the server (containers have none of their own)
  const srv = useRead(() => read('GetServer', { server: sid }), [sid]);
  const perm: Perm = srv.value?.permission ?? { level: 'None', specific: [] };
  const known = !!srv.value || !!srv.fault;
  const may = (specific: string) => perm.specific.includes(specific);
  // what Docker says about it, read for those with Inspect (the header's created and restarts, the Overview's details)
  const inspect = useRead(
    () => read('InspectContainer', { server: sid, container: name }),
    known && may('Inspect') ? [sid, name, item?.state ?? ''] : null,
  );
  // the page's executions (Stop, Start, Restart) are its server's: a person with View alone finds them hidden
  const access = useContext(PageAccessContext);
  const owner = useMemo(() => ({}), []);
  const level = srv.value?.permission?.level;
  useEffect(() => {
    access?.claim(owner, { type: 'Server', ids: [sid, p.server], level });
  }, [access, owner, sid, p.server, level]);
  const user = useUser();

  const canAttach = may('Attach');
  const canExec = known && (perm.level === 'Operate' || perm.level === 'Manage');
  const canWrite = perm.level === 'Manage';
  const canAdopt =
    !item?.owner && perm.level === 'Manage' && may('Inspect') && ((user?.may_create as string[] | undefined)?.includes('App') ?? false);
  const mode: 'exec' | 'attach' = q.get('mode') === 'attach' ? 'attach' : 'exec';
  const pickMode = (m: 'exec' | 'attach') => setQuery({ mode: m === 'attach' ? m : null });
  const asked = useTab(TABS);
  const tab: Tab = asked === 'processes' && known && !may('Processes') ? 'overview' : asked;
  const pick = (x: string) => setQuery({ tab: x === 'overview' ? null : x });
  const state = item ? containerState(item) : undefined;
  const running = item?.state === 'running';
  const ports = publishedPorts(item?.ports);
  const [adopting, setAdopting] = useState(false);
  const [committing, setCommitting] = useState(false);
  const { ask, Asking } = useAsk();
  const params = { server: sid, container: name };
  const act = (n: 'PauseContainer' | 'UnpauseContainer' | 'DestroyContainer') => void runExecution(n, params, name);

  const destroy = async () => {
    const ok = await ask({
      title: t('container.destroyName', { name }),
      body: item?.owner ? t('container.itBelongsToNameIts', { name: item.owner.name }) : t('container.theContainerGoesForGood'),
      confirm: t('container.destroyContainer'),
      cancel: t('container.keepName', { name }),
      danger: true,
    });
    if (!ok) return;
    act('DestroyContainer');
    go('/containers');
  };

  // only what the person may do: pause and destroy need Operate on its server, the shell its Terminal, attaching its
  // Attach; nothing left, no More. Destroy goes last, set apart.
  const menu: MenuItem[] = [
    ...(canExec
      ? [
          item?.state === 'paused'
            ? { label: t('container.unpause'), icon: PlayIcon, onSelect: () => act('UnpauseContainer') }
            : {
                label: t('container.pause'),
                icon: PauseIcon,
                disabled: !running,
                why: running ? undefined : t('container.itIsNotRunning'),
                onSelect: () => act('PauseContainer'),
              },
        ]
      : []),
    ...(may('Terminal')
      ? [{ label: t('container.openTheShellInIts'), icon: TerminalIcon, onSelect: () => go(execHref({ server: sid }, name)) }]
      : []),
    ...(canAttach && running
      ? [
          {
            label: t('container.attachToItsMainProcess'),
            icon: PlugIcon,
            onSelect: () => setQuery({ tab: 'shell', mode: 'attach' }),
          },
        ]
      : []),
    { label: '', separator: true },
    ...(canAdopt ? [{ label: t('container.makeADeployment'), icon: PackageIcon, onSelect: () => setAdopting(true) }] : []),
    ...(canWrite ? [{ label: t('container.saveAsAnImage'), icon: ImageIcon, onSelect: () => setCommitting(true) }] : []),
    { label: '', separator: true },
    ...(canExec ? [{ label: t('container.destroyContainer'), icon: TrashIcon, danger: true, onSelect: () => void destroy() }] : []),
  ];

  const askStop = () =>
    ask({
      title: t('container.stopName', { name }),
      body: t('container.dockerStopsNameOnNameof', { name, nameOf: server?.name ?? 'none' }),
      confirm: t('container.stop'),
      cancel: t('apppage.keepItRunning'),
      danger: true,
    });
  // on a phone Stop or Start and Restart fold into More, with their words, as an app's, a sandbox's and a service's
  const fold = useMediaQuery('(max-width: 39.99rem)');
  const lacks = useLacksExecute();
  const folded: MenuItem[] = fold
    ? [
        ...(running
          ? lacks('StopContainer', params)
            ? []
            : [
                {
                  label: t('container.stop'),
                  icon: StopIcon,
                  onSelect: () =>
                    void askStop().then((ok) => {
                      if (ok) void runExecution('StopContainer', params, name);
                    }),
                },
              ]
          : lacks('StartContainer', params)
            ? []
            : [{ label: t('container.start'), icon: PlayIcon, onSelect: () => void runExecution('StartContainer', params, name) }]),
        ...(lacks('RestartContainer', params)
          ? []
          : [
              {
                label: t('container.restart'),
                icon: RefreshIcon,
                disabled: !running,
                why: t('container.itIsNotRunning'),
                onSelect: () => void runExecution('RestartContainer', params, name),
              },
            ]),
        { label: '', separator: true },
      ]
    : [];

  const actions = item ? (
    <div role="group" aria-label={t('container.containerActions')} className="flex flex-wrap items-center gap-2">
      {fold ? null : running ? (
        <ExecButton
          name="StopContainer"
          params={params}
          size="default"
          label={t('container.stop')}
          icon={<StopIcon aria-hidden="true" />}
          confirm={askStop}
        />
      ) : (
        <ExecButton
          name="StartContainer"
          params={params}
          size="default"
          label={t('container.start')}
          icon={<PlayIcon aria-hidden="true" />}
        />
      )}
      {fold ? null : (
        <ExecButton
          name="RestartContainer"
          params={params}
          size="default"
          label={t('container.restart')}
          icon={<RefreshIcon aria-hidden="true" />}
          disabled={!running}
          why={t('container.itIsNotRunning')}
        />
      )}
      <MoreButton size="icon" items={[...folded, ...menu]} />
    </div>
  ) : undefined;

  const serviceOwner = item?.owner;
  const where =
    serviceOwner && item.service ? (
      <Msg
        k="container.serviceOfOwnerOn"
        values={{
          service: item.service,
          owner: serviceOwner.name,
          server: server?.name ?? 'none',
          link: (inner: ReactNode) => (
            <A
              href={hrefOf(serviceOwner.type, serviceOwner.id)}
              morph={false}
              className="text-foreground underline underline-offset-4 hover:text-mark"
            >
              {inner}
            </A>
          ),
        }}
      />
    ) : (
      <Msg
        k="container.containerOnServer"
        values={{
          server: server?.name ?? 'none',
          link: (inner: ReactNode) =>
            server ? (
              <A href={hrefOf('Server', server.id)} morph={false} className="text-foreground underline underline-offset-4 hover:text-mark">
                {inner}
              </A>
            ) : (
              inner
            ),
        }}
      />
    );
  // the facts stand apart by their gap, as every header's do: no separator to hang at a line's end or start the next
  const facts = (
    <span className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 text-ui text-muted-foreground">
      <span>{where}</span>
      {item ? (
        <>
          <span>
            <ContainerStatus container={item} startedAt={inspect.value?.State?.StartedAt} />
          </span>
          {inspect.value?.Created ? <span>{t('container.madeAgo', { ago: ago(Date.parse(inspect.value.Created)) })}</span> : null}
          {/* the owner once: the where sentence links it when the container is one of its services */}
          {serviceOwner && item.service ? null : serviceOwner ? (
            <A
              href={hrefOf(serviceOwner.type, serviceOwner.id)}
              data-morph-key={serviceOwner.id}
              className="inline-flex items-center gap-1 text-foreground underline underline-offset-4 hover:text-mark"
            >
              <OwnerIcon type={serviceOwner.type} />
              {serviceOwner.name}
            </A>
          ) : (
            <span>
              {item.project ? t('container.projectComposeNotManaged', { project: item.project }) : t('container.notManagedByVigil')}
            </span>
          )}
          {inspect.value ? <span>{t('count.restart', { n: inspect.value.RestartCount ?? 0 })}</span> : null}
        </>
      ) : null}
    </span>
  );
  const chips = item ? (
    <>
      <Badge variant="outline" title={item.image}>
        <LayersIcon aria-hidden="true" />
        {String(item.image ?? '').split('@')[0]}
      </Badge>
      {ports.length ? (
        <Badge variant="outline" title={ports.join(', ')}>
          <PlugIcon aria-hidden="true" />
          {ports.length > 2 ? t('count.port', { n: ports.length }) : ports.join(', ')}
        </Badge>
      ) : null}
    </>
  ) : undefined;
  const tabs = [
    { id: 'overview', label: t('container.overview') },
    { id: 'logs', label: t('container.logs') },
    { id: 'inspect', label: t('container.inspect') },
    ...(may('Processes') ? [{ id: 'processes', label: t('container.processes') }] : []),
    { id: 'shell', label: mode === 'attach' ? t('container.attached') : t('container.shell') },
  ];

  return (
    <Page kind="resource">
      {/* the morph target: drawn from the address at once, never replaced */}
      <ResourceHeader
        morphKey={containerKey(sid, name)}
        title={
          <span className="inline-flex max-w-full min-w-0 items-center gap-2.5">
            <ContainerIcon aria-hidden="true" className="size-6 shrink-0 text-muted-foreground" />
            <span className="min-w-0 truncate">{title}</span>
          </span>
        }
        titleText={title}
        state={state}
        chips={chips}
        facts={facts}
        actions={actions}
        tabs={item ? tabs : undefined}
        tab={tab}
        onTabChange={pick}
      />
      <div className="grid gap-3 px-5 pt-4 empty:hidden">
        <FaultNotice of={list} />
        {srv.fault ? <FaultNotice of={srv} /> : null}
      </div>
      {list.value && !item && !list.fault ? (
        <div className="px-5 pt-5" data-page-part="1">
          <Empty
            icon={ContainerIcon}
            title={t('container.notOnThisServer')}
            line={t('container.noContainerNamedNameRuns', { name, name2: server?.name ?? t('container.thisServer') })}
            action={
              <A href="/containers" className={buttonVariants({ variant: 'outline', size: 'sm' })}>
                {t('container.allContainers')}
              </A>
            }
          />
        </div>
      ) : item ? (
        <TabBody tab={tab}>
          {tab === 'overview' ? (
            <Overview server={sid} item={item} inspect={inspect.value} running={running} canLogs={!known || may('Logs')} onTab={pick} />
          ) : tab === 'logs' ? (
            known && !may('Logs') ? (
              <Lacks what="Logs" on={t('container.itsServer')} doing={t('parts.toReadAContainerSLogs')} />
            ) : (
              <LiveLogs
                sources={[{ source: item.service ?? name, container: name, scope: { server: sid } }]}
                label={t('container.nameLogs', { name })}
                fill
                height={420}
              />
            )
          ) : tab === 'inspect' ? (
            known && !may('Inspect') ? (
              <Lacks what="Inspect" on={t('container.itsServer')} doing={t('parts.toSeeWhatDockerSaysAboutA')} />
            ) : (
              <ContainerInspect
                value={inspect.value}
                server={sid}
                loading={inspect.loading}
                onReload={inspect.refetch}
                note={t('container.dockerInspectName', { name })}
              />
            )
          ) : tab === 'processes' ? (
            running ? (
              <ServerProcesses server={{ id: sid, name: server?.name ?? '' }} container={name} />
            ) : (
              <Empty icon={ActivityIcon} title={t('container.notRunning2')} line={t('container.aStoppedContainerHasNo')} />
            )
          ) : known && !may('Terminal') && !canAttach ? (
            <Lacks what="Terminal" on={t('container.itsServer')} doing={t('parts.toOpenAShellInA')} />
          ) : known ? (
            <TerminalBoundary>
              <ContainerShell
                scope={{ server: sid }}
                container={name}
                running={running}
                mode={canAttach ? (may('Terminal') ? mode : 'attach') : 'exec'}
                onMode={canAttach && may('Terminal') ? pickMode : undefined}
                fullHref={(shell) => execHref({ server: sid }, name, shell)}
                fullKey={`exec:${sid}:${name}`}
              />
            </TerminalBoundary>
          ) : null}
        </TabBody>
      ) : null}
      <AdoptDialog open={adopting} onClose={() => setAdopting(false)} server={sid} serverName={server?.name ?? ''} container={name} />
      <ImageNameDialog
        open={committing}
        onClose={() => setCommitting(false)}
        title={t('container.saveAsAnImage2')}
        description={t('container.nameSFilesAsThey', { name, name2: server?.name ?? t('container.itsServer') })}
        exec="CommitContainer"
        params={params}
        initial={`${
          name
            .toLowerCase()
            .replace(/[^a-z0-9._-]+/g, '-')
            .replace(/^[^a-z0-9]+/, '') || 'saved'
        }:snapshot`}
        label={t('container.saveImage')}
        working={t('work.saving')}
        done={t('work.saved')}
      />
      <Asking />
    </Page>
  );
}

function OwnerIcon({ type }: { type: string }) {
  const I = ownerIcon(type);
  return <I aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />;
}

/** the log tail's length: longer on a tall window (a large display) */
const tailLines = typeof window !== 'undefined' && window.innerHeight >= 1300 ? 16 : 10;

/**
 * The container at a glance, the work beside what it is (as a service's page has it):
 *   main   Latest lines (the last lines it printed, live), Mounts (what it keeps outside itself; a named volume opens
 *          its page)
 *   side   its load (CPU, memory, network, disk), Container (its image, command, ports, when it was created, its
 *          restart policy, its health, networks, variables, id), Belongs to (its app: the row grows into its page)
 */
function Overview(p: { server: string; item: any; inspect: any; running: boolean; canLogs: boolean; onTab: (x: string) => void }) {
  const it = p.item;
  const ins = p.inspect;
  const env = ((ins?.Config?.Env ?? []) as string[]).length;
  const cmd = [...((ins?.Config?.Entrypoint ?? []) as string[]), ...((ins?.Config?.Cmd ?? []) as string[])].join(' ');
  const srv = useList('Server').find((x) => x.id === p.server);
  const host = srv?.info?.public_address || location.hostname;
  const ports = publishedOf(it.ports);
  const mounts = ((ins?.Mounts ?? []) as any[]).map((m) => ({
    type: m.Type as string,
    name: (m.Type === 'volume' ? m.Name : m.Source) as string,
    at: m.Destination as string,
    rw: m.RW !== false,
  }));
  const owner = it.owner as { type: string; id: string; name: string } | undefined;
  const hostNet = ins?.HostConfig?.NetworkMode === 'host';
  const nets = Object.keys(ins?.NetworkSettings?.Networks ?? {});
  const toLogs = (e: MouseEvent) => {
    e.preventDefault();
    p.onTab('logs');
  };
  const rows: [string, ReactNode][] = [
    [t('container.image'), <Mono copy={it.image}>{String(it.image).split('@')[0]}</Mono>],
    [t('container.command'), cmd ? <code className="font-mono text-meta break-words">{cmd}</code> : undefined],
    [
      ports.length > 1 ? t('container.ports') : t('container.port'),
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
      ) : hostNet ? (
        t('container.onTheHostNetworkIts')
      ) : (
        t('container.nonePublished')
      ),
    ],
    [t('container.made'), ins?.Created ? ago(Date.parse(ins.Created)) : undefined],
    [t('container.restartPolicy'), ins ? restartWords(ins.HostConfig?.RestartPolicy?.Name) : undefined],
    [
      t('container.health'),
      it.health && it.health !== 'none' ? t('container.healthState', { health: it.health }) : t('container.noHealthCheck'),
    ],
    [nets.length > 1 ? t('container.networks') : t('container.network'), nets.join(', ') || undefined],
    [t('container.variables'), env ? t('container.tInInspect', { t: t('count.variable', { n: env }) }) : undefined],
    [t('container.id'), <Mono copy={it.id}>{String(it.id).slice(0, 12)}</Mono>],
  ];
  return (
    <Columns
      main={
        <>
          {p.canLogs ? (
            <LogTail
              sources={[{ source: it.service ?? it.name, container: it.name, scope: { server: p.server } }]}
              label={t('container.nameTheLatestLogLines', { name: it.name })}
              href="?tab=logs"
              onOpen={toLogs}
              lines={tailLines}
              empty={t('container.nothingPrintedYet')}
            />
          ) : null}
          {mounts.length ? (
            <Section title={t('container.mounts')} description={t('count.mount', { n: mounts.length })} flush>
              <div className="grid divide-y divide-border">
                {mounts.map((m) => {
                  const I = m.type === 'volume' ? HardDriveIcon : FolderIcon;
                  const body = (
                    <>
                      <I aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                      <span className="grid min-w-0 flex-1 gap-0.5">
                        <span className="truncate font-mono text-ui text-foreground">{m.name}</span>
                        <span className="truncate text-meta text-muted-foreground">
                          {t('container.atAtVV2', {
                            at: m.at,
                            v: m.rw ? '' : t('container.readOnly'),
                            v2:
                              m.type === 'volume'
                                ? t('container.aNamedVolume')
                                : m.type === 'bind'
                                  ? t('container.aHostFolder')
                                  : `, ${m.type}`,
                          })}
                        </span>
                      </span>
                      {m.type === 'volume' ? (
                        <ChevronRightIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                      ) : null}
                    </>
                  );
                  return m.type === 'volume' ? (
                    <A
                      key={`${m.name}:${m.at}`}
                      href={`/volumes/${p.server}/${encodeURIComponent(m.name)}`}
                      data-morph-key={`vol:${p.server}:${m.name}`}
                      className="flex min-w-0 items-center gap-3 px-5 py-2.5 hover:bg-accent focus-visible:focus-ring"
                    >
                      {body}
                    </A>
                  ) : (
                    <div key={`${m.name}:${m.at}`} className="flex min-w-0 items-center gap-3 px-5 py-2.5">
                      {body}
                    </div>
                  );
                })}
              </div>
            </Section>
          ) : null}
        </>
      }
      side={
        <>
          <Stats server={p.server} container={it.name} running={p.running} state={ins?.State} />
          <Section title={t('container.container')}>
            <Facts rows={rows.filter(([, v]) => v !== undefined)} />
          </Section>
          <Section title={t('container.whatItBelongsTo')} flush>
            {owner ? (
              <A
                href={hrefOf(owner.type, owner.id)}
                data-morph-key={owner.id}
                className="flex min-w-0 items-center gap-3 px-5 py-3 hover:bg-accent focus-visible:focus-ring"
              >
                <span className="grid size-9 shrink-0 place-items-center rounded-md border border-border bg-muted text-muted-foreground">
                  <OwnerIcon type={owner.type} />
                </span>
                <span className="grid min-w-0 flex-1 gap-0.5">
                  <span className="truncate text-ui font-medium text-foreground">{owner.name}</span>
                  <span className="truncate text-meta text-muted-foreground">
                    {it.service
                      ? t('container.serviceServiceOfTheTolowercase', { service: it.service, type: owner.type })
                      : t('container.itsTolowercase', { type: owner.type })}
                  </span>
                </span>
                <ChevronRightIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
              </A>
            ) : (
              <div className="flex min-w-0 items-start gap-3 px-5 py-3">
                <UnlinkIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                <span className="grid min-w-0 gap-0.5">
                  <span className="text-ui font-medium text-foreground">
                    {it.project ? t('container.projectAComposeProject', { project: it.project }) : t('container.nothingInVigil')}
                  </span>
                  <span className="text-meta text-muted-foreground">
                    {it.project ? t('container.notOneOfVigilS') : t('container.notManagedByVigilMake')}
                  </span>
                </span>
              </div>
            )}
          </Section>
        </>
      }
    />
  );
}

/**
 * Its load as the key figures: CPU, memory, network and disk, each over a short live line. A non-zero exit leads the
 * figures with its code (and whether it ran out of memory). Not running: the figures say its load shows while it runs.
 */
function Stats(p: { server: string; container: string; running: boolean; state?: any }) {
  const pull = async (): Promise<FigureSample | null> => {
    const [s] = await read('ListContainerStats', { server: p.server, containers: [p.container] });
    if (!s) return null;
    return {
      cpu: s.cpu_perc,
      mem_mb: s.mem_used_mb,
      mem_limit_mb: s.mem_limit_mb,
      rx: s.net_rx_bps,
      tx: s.net_tx_bps,
      pids: s.pids,
      block_read: s.block_read_bps,
      block_write: s.block_write_bps,
    };
  };
  const finished = p.state?.FinishedAt && !String(p.state.FinishedAt).startsWith('0001') ? Date.parse(p.state.FinishedAt) : undefined;
  const code = p.state && !p.state.Running ? (p.state.ExitCode as number | undefined) : undefined;
  const lead =
    !p.running && code !== undefined && code !== 0
      ? {
          icon: AlertCircleIcon,
          label: t('container.exited'),
          figure: t('parts.codeN', { code }),
          line: `${finished ? ago(finished) : ''}${p.state?.OOMKilled ? ' ' + t('container.outOfMemory') : ''}`,
          state: 'fail' as const,
        }
      : undefined;
  return (
    <LiveFigures
      label={p.container}
      active={p.running}
      read={pull}
      every={2500}
      chart={40}
      disk
      lead={lead}
      idle={p.running ? undefined : code ? t('container.exitedWithCodeCode', { code }) : t('container.notRunning2')}
    />
  );
}

/** Adopt this container as an app: Vigil keeps only what differs from its image, then manages it. */
function AdoptDialog(p: { open: boolean; onClose: () => void; server: string; serverName: string; container: string }) {
  const [name, setName] = useState(p.container);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  // each time it opens it starts from the container's own name; emptying the field stays empty
  useEffect(() => {
    if (!p.open) return;
    setName(p.container);
    setErr('');
  }, [p.open, p.container]);
  const submit = async () => {
    if (!name.trim() || busy) return;
    setErr('');
    setBusy(true);
    try {
      const d = await write('AdoptApp', { name: name.trim(), server: p.server, container: p.container });
      p.onClose();
      toast.success(t('container.madeName', { name: d.name }), {
        description: t('container.fromTheContainerContainerIt', { container: p.container }),
      });
      go(`/apps/${d.id}`);
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={p.open} onOpenChange={(o) => !o && p.onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('container.makeADeployment2')}</DialogTitle>
          <DialogDescription>
            {t('container.fromContainerOnServernameIts', { container: p.container, serverName: p.serverName })}
          </DialogDescription>
        </DialogHeader>
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor="adopt-name">{t('container.deploymentName')}</Label>
          <TextField id="adopt-name" value={name} onInput={setName} mono autoFocus onEnter={() => void submit()} />
          <p className="text-meta text-muted-foreground">{t('container.ifItDiffersFromThe')}</p>
          {err ? (
            <p role="alert" className="text-meta text-destructive-text">
              {err}
            </p>
          ) : null}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={p.onClose}>
            {t('container.cancel')}
          </Button>
          <Button disabled={!name.trim()} working={busy} onClick={() => void submit()}>
            {busy ? t('container.making') : t('container.makeDeployment')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
