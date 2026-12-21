/**
 * What the swarm says about one of its things (InspectSwarmNode, …Service, …Task, …Stack, …Config, …Secret), in the
 * shared inspect dialog: a summary in plain words, the parts that matter for that kind (a service's placement and
 * update policy, a stack's services and tasks, a config's contents), and the whole answer. A secret shows its metadata
 * only: Docker never gives its value back, and Vigil strips it if anything ever did.
 */
import { focusWhenScrollable } from '../../lib/scroll-focus';
import type { ReactNode } from 'react';
import type { ReadName } from '../../lib/api';
import { read } from '../../lib/api';
import { bytes, num, short } from '../../lib/format';
import { Facts } from '../../components/page';
import { Mono } from '../../components/app-parts';
import { StateMark } from '../../components/StateMark';
import { InspectDialog, KeyChips, whenWords, type InspectView } from '../../components/InspectDialog';
import { taskState, type SwarmKind, type SwarmTarget } from './parts';
import { t } from '../../i18n';
import { KeyRoundIcon } from '@/etro/ui/icons';

const READ: Record<SwarmKind, ReadName> = {
  node: 'InspectSwarmNode',
  service: 'InspectSwarmService',
  task: 'InspectSwarmTask',
  stack: 'InspectSwarmStack',
  config: 'InspectSwarmConfig',
  secret: 'InspectSwarmSecret',
};
/** Docker's own defaults, said as the swarm reports its values (Docker's words beside its raw values, not Vigil's) */
const RESTART_DEFAULT = 'any'; // i18n-ignore
const FAILURE_DEFAULT = 'pause'; // i18n-ignore
const when = (s?: string) => (s && !s.startsWith('0001') ? whenWords(Date.parse(s)) : undefined);
const nano = (n?: number) => (n ? (n / 1e9 >= 1 ? `${num(n / 1e9, { max: 1 })} s` : `${num(n / 1e6)} ms`) : '0 s');

/** a config's base64 contents as text; null when it is not text */
function decode(b64?: string): string | null {
  if (!b64) return '';
  try {
    const bin = atob(b64);
    return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
  } catch {
    return null;
  }
}

/** a secret's answer with any value removed, whatever Docker or a future version sends */
function withoutSecretData(v: any) {
  if (!v || typeof v !== 'object') return v;
  const { Spec, ...rest } = v;
  if (!Spec) return rest;
  const { Data: _d, ...spec } = Spec;
  return { ...rest, Spec: spec };
}

const titleOf = (it: SwarmTarget) =>
  it.kind === 'node'
    ? it.item.hostname
    : it.kind === 'task'
      ? `${it.item.service_name ?? short(it.item.service_id, 10)}${it.item.slot ? `.${it.item.slot}` : ''}`
      : it.item.name;
/** the facts, leaving out those Docker did not give */
const rows = (xs: [ReactNode, ReactNode][]) => <Facts rows={xs.filter(([, v]) => v !== undefined && v !== null && v !== '')} />;

export function SwarmInspect(p: { swarm: { id: string; name: string }; target: SwarmTarget | null; onClose: () => void }) {
  const it = p.target;
  const views: InspectView<any>[] = !it ? [] : viewsOf(it);
  const param = !it ? {} : it.kind === 'stack' ? { stack: it.item.name } : { [it.kind]: it.item.id };
  return (
    <InspectDialog<any>
      open={!!it}
      onClose={p.onClose}
      title={it ? titleOf(it) : ''}
      description={it ? t('swarm.kindWordOnName', { kind: it.kind, name: p.swarm.name }) : undefined}
      reload={it ? `${it.kind}:${it.item.id ?? it.item.name}` : undefined}
      load={() =>
        read(READ[it!.kind], { swarm: p.swarm.id, ...param } as never).then((v) => (it?.kind === 'secret' ? withoutSecretData(v) : v))
      }
      views={views}
      raw={(v) => v}
    />
  );
}

function viewsOf(x: SwarmTarget): InspectView<any>[] {
  switch (x.kind) {
    case 'node':
      return [{ id: 'summary', label: t('swarm.summary'), render: (v) => <NodeSummary v={v} /> }];
    case 'service':
      return [
        { id: 'summary', label: t('swarm.summary'), render: (v) => <ServiceSummary v={v} /> },
        { id: 'placement', label: t('swarm.placement'), render: (v) => <ServicePlacement v={v} /> },
      ];
    case 'task':
      return [{ id: 'summary', label: t('swarm.summary'), render: (v) => <TaskSummary v={v} item={x.item} /> }];
    case 'stack':
      return [
        { id: 'services', label: t('swarm.services'), render: (v) => <StackServices v={v} /> },
        { id: 'tasks', label: t('swarm.tasks'), render: (v) => <StackTasks v={v} /> },
      ];
    case 'config':
      return [
        { id: 'summary', label: t('swarm.summary'), render: (v) => <ItemSummary v={v} item={x.item} kind="config" /> },
        { id: 'contents', label: t('swarm.contents'), render: (v) => <ConfigContents v={v} /> },
      ];
    case 'secret':
      return [{ id: 'summary', label: t('swarm.summary'), render: (v) => <ItemSummary v={v} item={x.item} kind="secret" /> }];
  }
}

function NodeSummary({ v }: { v: any }) {
  const d = v.Description ?? {};
  return rows([
    [t('swarm.id'), <Mono copy={v.ID}>{short(v.ID, 12)}</Mono>],
    [
      t('swarm.role'),
      `${v.Spec?.Role === 'manager' ? t('swarm.manager2') : t('swarm.worker')}${v.ManagerStatus?.Leader ? ` · ${t('swarm.leaderWord')}` : ''}`,
    ],
    [t('swarm.state'), <span translate="no">{`${v.Status?.State ?? '—'} · ${v.Spec?.Availability ?? '—'}`}</span>],
    [t('swarm.address'), v.Status?.Addr],
    [t('swarm.managerAddress'), v.ManagerStatus?.Addr],
    [t('swarm.reachability'), v.ManagerStatus?.Reachability],
    [t('swarm.platform'), [d.Platform?.OS, d.Platform?.Architecture].filter(Boolean).join(' / ')],
    [
      t('swarm.resources'),
      d.Resources ? t('swarm.nCpuBytes', { n: (d.Resources.NanoCPUs ?? 0) / 1e9, bytes: bytes(d.Resources.MemoryBytes ?? 0) }) : undefined,
    ],
    [t('swarm.engine'), d.Engine?.EngineVersion],
    [t('swarm.joined'), when(v.CreatedAt)],
    [t('swarm.nodeLabels'), <KeyChips map={v.Spec?.Labels} />],
    [t('swarm.engineLabels'), <KeyChips map={d.Engine?.Labels} />],
  ]);
}

function ServiceSummary({ v }: { v: any }) {
  const s = v.Spec ?? {};
  const c = s.TaskTemplate?.ContainerSpec ?? {};
  const mode = s.Mode?.Replicated
    ? t('swarm.replicatedT', { t: t('count.replica', { n: s.Mode.Replicated.Replicas ?? 1 }) })
    : s.Mode?.Global
      ? t('swarm.globalOneOnEveryNode')
      : (Object.keys(s.Mode ?? {})[0] ?? '—');
  const ports = (v.Endpoint?.Ports ?? []) as any[];
  return rows([
    [t('swarm.id'), <Mono copy={v.ID}>{short(v.ID, 12)}</Mono>],
    [t('swarm.image'), <Mono copy={c.Image}>{String(c.Image ?? '').split('@')[0]}</Mono>],
    [t('swarm.mode'), mode],
    [t('swarm.runs'), [...(c.Command ?? []), ...(c.Args ?? [])].join(' ') || t('swarm.theImageSOwnCommand')],
    [t('swarm.variables'), t('count.variable', { n: (c.Env ?? []).length })],
    [t('swarm.mounts'), t('count.mount', { n: (c.Mounts ?? []).length })],
    [t('swarm.secrets'), (c.Secrets ?? []).map((x: any) => x.SecretName).join(', ') || t('swarm.none')],
    [t('swarm.configs'), (c.Configs ?? []).map((x: any) => x.ConfigName).join(', ') || t('swarm.none')],
    [t('swarm.made'), when(v.CreatedAt)],
    [t('swarm.changed'), when(v.UpdatedAt)],
    [
      t('swarm.publishedPorts'),
      ports.length ? (
        <span className="inline-flex flex-wrap gap-1">
          {ports.map((x, i) => (
            <span
              key={i}
              className="rounded-sm bg-muted px-1.5 font-mono text-meta"
            >{`${x.PublishedPort ?? '—'} → ${x.TargetPort}/${x.Protocol} (${x.PublishMode})`}</span>
          ))}
        </span>
      ) : (
        t('swarm.none')
      ),
    ],
    [t('swarm.labels'), <KeyChips map={s.Labels} />],
  ]);
}

function ServicePlacement({ v }: { v: any }) {
  const s = v.Spec ?? {};
  const it = s.TaskTemplate ?? {};
  const u = s.UpdateConfig ?? {};
  const vips = (v.Endpoint?.VirtualIPs ?? []) as any[];
  const nets = ((it.Networks ?? s.Networks ?? []) as any[]).map((n) => {
    const addr = vips.find((x) => x.NetworkID === n.Target)?.Addr;
    return addr ? `${short(n.Target, 10)} (${addr})` : short(n.Target, 10);
  });
  return rows([
    [t('swarm.constraints'), (it.Placement?.Constraints ?? []).join(', ') || t('swarm.anyNode')],
    [t('swarm.mostPerNode'), it.Placement?.MaxReplicas ? String(it.Placement.MaxReplicas) : t('swarm.noLimit')],
    [t('swarm.networks'), nets.join(', ') || t('swarm.none')],
    [
      t('swarm.restart'),
      it.RestartPolicy ? (
        <span translate="no">{`${it.RestartPolicy.Condition ?? RESTART_DEFAULT}${it.RestartPolicy.MaxAttempts ? t('swarm.atMostMaxattemptsTimes', { MaxAttempts: it.RestartPolicy.MaxAttempts }) : ''}`}</span>
      ) : (
        t('swarm.dockerDefault')
      ),
    ],
    [
      t('swarm.updatePolicy'),
      t('swarm.parallelismAtATimeNano', { Parallelism: u.Parallelism ?? 1, nano: nano(u.Delay), Order: u.Order ?? 'stop-first' }),
    ],
    [t('swarm.whenAnUpdateFails'), <span translate="no">{u.FailureAction ?? FAILURE_DEFAULT}</span>],
    [t('swarm.cpuLimit'), it.Resources?.Limits?.NanoCPUs ? `${num(it.Resources.Limits.NanoCPUs / 1e9)} CPU` : t('swarm.none')],
    [t('swarm.memoryLimit'), it.Resources?.Limits?.MemoryBytes ? bytes(it.Resources.Limits.MemoryBytes) : t('swarm.none')],
  ]);
}

function TaskSummary({ v, item }: { v: any; item: any }) {
  const st = v.Status ?? {};
  const addrs = ((v.NetworksAttachments ?? []) as any[]).flatMap((n) =>
    (n.Addresses ?? []).map((a: string) => `${n.Network?.Spec?.Name ?? short(n.Network?.ID, 8)} ${a}`),
  );
  return rows([
    [t('swarm.id'), <Mono copy={v.ID}>{short(v.ID, 12)}</Mono>],
    [t('swarm.service'), item.service_name ?? short(v.ServiceID, 10)],
    [t('swarm.node'), item.node_name ?? short(v.NodeID, 10)],
    [
      t('swarm.state'),
      <span translate="no">{t('swarm.stateWantedDesiredstate', { State: st.State ?? '—', DesiredState: v.DesiredState ?? '—' })}</span>,
    ],
    [t('swarm.message'), st.Message],
    [t('swarm.error'), st.Err ? <span className="text-destructive-text">{st.Err}</span> : undefined],
    [
      t('container.container'),
      st.ContainerStatus?.ContainerID ? (
        <Mono copy={st.ContainerStatus.ContainerID}>{short(st.ContainerStatus.ContainerID, 12)}</Mono>
      ) : undefined,
    ],
    [
      t('swarm.exitCode'),
      st.ContainerStatus?.ExitCode !== undefined && st.State !== 'running' ? String(st.ContainerStatus.ExitCode) : undefined,
    ],
    [t('swarm.image'), <Mono>{String(v.Spec?.ContainerSpec?.Image ?? '').split('@')[0]}</Mono>],
    [t('swarm.addresses'), addrs.join(', ') || undefined],
    [t('swarm.changed'), when(st.Timestamp)],
  ]);
}

const head = 'text-meta font-medium text-muted-foreground';

function StackServices({ v }: { v: { services: any[] } }) {
  if (!v.services?.length) return <p className="text-ui text-muted-foreground">{t('swarm.noServices')}</p>;
  return (
    <div role="table" aria-label={t('swarm.services')} className="grid text-ui">
      <div role="row" className="grid grid-cols-[1.5rem_minmax(0,1fr)_minmax(0,1.4fr)_5rem] gap-3 border-b border-border pb-1.5">
        <span />
        <span role="columnheader" className={head}>
          {t('swarm.service')}
        </span>
        <span role="columnheader" className={head}>
          {t('swarm.image')}
        </span>
        <span role="columnheader" className={`${head} text-right`}>
          {t('swarm.replicas')}
        </span>
      </div>
      {v.services.map((s) => (
        <div
          key={s.id ?? s.name}
          role="row"
          className="grid grid-cols-[1.5rem_minmax(0,1fr)_minmax(0,1.4fr)_5rem] items-center gap-3 border-b border-border py-1.5 last:border-0"
        >
          <StateMark state={s.replicas_running < s.replicas_desired ? 'Unhealthy' : 'Running'} bare />
          <b role="cell" className="truncate font-medium">
            {s.name}
          </b>
          <span role="cell" className="truncate font-mono text-meta">
            {s.image}
          </span>
          <span role="cell" className="text-right tabular-nums">
            {s.replicas_running}/{s.replicas_desired}
          </span>
        </div>
      ))}
    </div>
  );
}

function StackTasks({ v }: { v: { tasks: any[] } }) {
  if (!v.tasks?.length) return <p className="text-ui text-muted-foreground">{t('swarm.noTasks2')}</p>;
  return (
    <div role="table" aria-label={t('swarm.tasks')} className="grid text-ui">
      <div role="row" className="grid grid-cols-[1.5rem_minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1fr)] gap-3 border-b border-border pb-1.5">
        <span />
        <span role="columnheader" className={head}>
          {t('swarm.task')}
        </span>
        <span role="columnheader" className={head}>
          {t('swarm.node')}
        </span>
        <span role="columnheader" className={head}>
          {t('swarm.state')}
        </span>
      </div>
      {v.tasks.map((it) => (
        <div
          key={it.id}
          role="row"
          className="grid grid-cols-[1.5rem_minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1fr)] items-center gap-3 border-b border-border py-1.5 last:border-0"
        >
          <StateMark state={taskState(it)} bare />
          <span role="cell" className="truncate">
            {it.service_name}
            {it.slot ? <span className="text-muted-foreground">.{it.slot}</span> : null}
          </span>
          <span role="cell" className="truncate text-muted-foreground">
            {it.node_name ?? short(it.node_id, 10)}
          </span>
          <span role="cell" translate="no">
            {it.state}
            {it.desired_state !== it.state ? <span className="text-muted-foreground"> → {it.desired_state}</span> : null}
          </span>
        </div>
      ))}
    </div>
  );
}

function ItemSummary({ v, item, kind }: { v: any; item: any; kind: 'config' | 'secret' }) {
  return (
    <>
      {rows([
        [t('swarm.id'), <Mono copy={v.ID}>{short(v.ID, 12)}</Mono>],
        [t('swarm.name'), v.Spec?.Name],
        [t('swarm.usedBy'), item.in_use_by?.length ? item.in_use_by.join(', ') : t('swarm.nothing')],
        [t('swarm.templating'), v.Spec?.Templating?.Name ?? t('swarm.none')],
        [t('swarm.driver'), kind === 'secret' ? (v.Spec?.Driver?.Name ?? t('swarm.theSwarmSOwnStore')) : undefined],
        [t('swarm.size'), kind === 'config' && v.Spec?.Data ? bytes(Math.floor((v.Spec.Data.length * 3) / 4)) : undefined],
        [t('swarm.made'), when(v.CreatedAt)],
        [t('swarm.changed'), when(v.UpdatedAt)],
        [t('swarm.labels'), <KeyChips map={v.Spec?.Labels} />],
      ])}
      {kind === 'secret' ? (
        <p className="flex items-center gap-2 text-ui text-muted-foreground">
          <KeyRoundIcon aria-hidden="true" className="size-4 shrink-0" />
          {t('swarm.theValueIsNotShown')}
        </p>
      ) : null}
    </>
  );
}

function ConfigContents({ v }: { v: any }) {
  const text = decode(v.Spec?.Data);
  if (text === null)
    return (
      <p className="text-ui text-muted-foreground">
        {t('swarm.notTextBytesOfBinary', { bytes: bytes(Math.floor(((v.Spec?.Data ?? '').length * 3) / 4)) })}
      </p>
    );
  if (!text) return <p className="text-ui text-muted-foreground">{t('swarm.nothing')}</p>;
  return (
    <pre
      ref={focusWhenScrollable}
      aria-label={t('swarm.contents')}
      className="focus-visible:focus-ring-inset max-h-[460px] overflow-auto rounded-md border border-border bg-muted p-3 font-mono text-meta whitespace-pre-wrap text-foreground"
    >
      {text}
    </pre>
  );
}
