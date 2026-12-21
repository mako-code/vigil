/**
 * The Networks tab's Map view: which host ports reach which containers, and which networks each container sits on
 * (ListPorts + ListNetworkTopology, read together). Ports on the left, containers in the middle (grouped under their
 * busiest network, so links run mostly straight), networks on the right. Pointing at a node, or focusing it, lights it
 * and its links and lets the rest recede; a lit link says the container's address on that network, or the port it
 * reaches. A container opens its page, a network what Docker says about it. When what is drawn changes, the nodes that
 * stay glide to their new places on Etro's glide spring and the new ones come in (Reduce motion: they are just there).
 *
 * The drawing is as wide as its card, and never narrower than MIN_W: on a phone it scrolls sideways in its card.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { animate, motion, motionValue, useTransform, type MotionValue } from 'motion/react';
import { ContainerIcon, PlugIcon, SitemapIcon } from '@/etro/ui/icons';
import { useMeasure } from '@/etro/hooks/use-measure';
import { useSpring } from '@/etro/lib/motion';
import { cn } from '@/etro/lib/utils';
import { read } from '../../lib/api';
import { useRead } from '../../lib/reads';
import { A } from '../../lib/router';
import { Section } from '../../components/page';
import { Empty } from '../../components/app-parts';
import { FaultNotice } from '../../components/FaultNotice';
import { TableNote } from '../fleet-ui';
import type { ServerRecord } from './shared';
import type { ReadResult } from '../../lib/api';
import { t } from '../../i18n';

/** a network on the server with the containers on it (ListNetworkTopology) */
type Topo = ReadResult<'ListNetworkTopology'>[number];

/** a published port (ListPorts): host port to container port, its owner, and what else claims it */
export type PortRow = ReadResult<'ListPorts'>[number];

/**
 * Docker's own plumbing on a network's member list (swarm's load balancers, sandboxes, the gateway bridge, service
 * endpoints): not containers anyone made.
 */
export const isInfra = (name: string) => /^lb-|^gateway_[0-9a-f]+$|-sbox$|-endpoint$/.test(name);
/** a swarm task's container is named service.slot.taskid */
const swarmService = (name: string) => /^(.+)\.\d+\.[a-z0-9]{25}$/.exec(name)?.[1];

const SIZE = { port: { w: 132, h: 32 }, ctr: { w: 240, h: 44 }, net: { w: 220, h: 40 } } as const;
type Kind = keyof typeof SIZE;
const ROW = 58;
/** room above the first row (the column heads) and below the last */
const TOP = 40;
const PAD = 24;
/** the narrowest the drawing gets; under it, it scrolls sideways */
const MIN_W = 880;
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

type Ctr = { id: string; name: string; state?: string; service?: string; owner?: PortRow['owner']; nets: string[] };
type Port = PortRow & { id: string };
interface Layout {
  ctrs: Ctr[];
  nets: Topo[];
  ports: Port[];
  /** each node's centre's height */
  y: Map<string, number>;
  h: number;
}
const netId = (name: string) => `n:${name}`;
const ctrId = (name: string) => `c:${name}`;

/** each item of a column at the mean height of what it links to, then pushed apart to a row's spacing */
function spread(items: { id: string; want: number }[], top: number, gap: number) {
  const sorted = [...items].sort((a, b) => a.want - b.want);
  const ys: number[] = [];
  for (let i = 0; i < sorted.length; i++) ys.push(Math.max(sorted[i]!.want, i ? ys[i - 1]! + gap : top));
  // pull the block back up if it ran past where it should end
  const over = sorted.length ? ys[ys.length - 1]! - Math.max(sorted[sorted.length - 1]!.want, top + (sorted.length - 1) * gap) : 0;
  return new Map(sorted.map((x, i) => [x.id, Math.max(top + i * gap, ys[i]! - over)]));
}

function layout(nets: Topo[], ports: PortRow[]): Layout {
  // containers: the ones on a network or behind a port; host-network and stopped ones too, so nothing hides
  const ctrs = new Map<string, Ctr>();
  for (const n of nets)
    for (const c of n.containers) {
      if (isInfra(c.name)) continue;
      const x = ctrs.get(c.name) ?? {
        id: ctrId(c.name),
        name: c.name,
        state: c.state,
        service: c.service ?? swarmService(c.name),
        owner: c.owner,
        nets: [],
      };
      x.nets.push(n.name);
      ctrs.set(c.name, x);
    }
  for (const r of ports)
    if (r.container && !ctrs.has(r.container))
      ctrs.set(r.container, { id: ctrId(r.container), name: r.container, state: r.container_state, owner: r.owner, nets: [] });
  const members = (n: Topo) => n.containers.filter((c) => !isInfra(c.name)).length;
  // networks with members first (busiest first), the empty ones after
  const netOrder = [...nets].sort((a, b) => members(b) - members(a) || a.name.localeCompare(b.name));
  const rank = new Map(netOrder.map((n, i) => [n.name, i]));
  // containers grouped under their first (busiest) network, so links run mostly straight
  const ctrOrder = [...ctrs.values()].sort((a, b) => {
    const ra = Math.min(...a.nets.map((n) => rank.get(n) ?? 99), 99);
    const rb = Math.min(...b.nets.map((n) => rank.get(n) ?? 99), 99);
    return ra - rb || (a.owner?.name ?? '~').localeCompare(b.owner?.name ?? '~') || a.name.localeCompare(b.name);
  });
  const top = TOP + SIZE.ctr.h / 2;
  const y = new Map<string, number>(ctrOrder.map((c, i) => [c.id, top + i * ROW]));
  const mean = (xs: number[], fallback: number) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : fallback);
  const netY = spread(
    netOrder.map((n, i) => ({
      id: netId(n.name),
      want: mean(
        n.containers.filter((c) => !isInfra(c.name)).flatMap((c) => y.get(ctrId(c.name)) ?? []),
        top + (ctrOrder.length + i) * ROW,
      ),
    })),
    top,
    ROW * 0.82,
  );
  const portRows = ports.map((r) => ({ ...r, id: `p:${r.host_port}/${r.protocol}/${r.container ?? r.service ?? ''}` }));
  const portY = spread(
    portRows.map((r) => ({ id: r.id, want: y.get(ctrId(r.container ?? '')) ?? top })),
    top,
    ROW * 0.72,
  );
  for (const [k, v] of [...netY, ...portY]) y.set(k, v);
  const h = (y.size ? Math.max(...y.values()) : top) + SIZE.ctr.h / 2 + PAD;
  return { ctrs: ctrOrder, nets: netOrder, ports: portRows, y, h };
}

/** where each column's centre sits in a drawing `w` wide */
const columns = (w: number) => ({
  port: PAD + SIZE.port.w / 2,
  ctr: w / 2,
  net: w - PAD - SIZE.net.w / 2,
});
const kindOf = (id: string): Kind => (id.startsWith('p:') ? 'port' : id.startsWith('c:') ? 'ctr' : 'net');

/** a node's centre as it moves: one pair of motion values per node, made where it first appears */
type Pos = { x: MotionValue<number>; y: MotionValue<number> };

/**
 * Every node's place, kept across reads: a new node starts where it belongs, the ones already drawn glide to their new
 * places (Etro's glide spring, which lands at once under Reduce motion). `fresh` holds the nodes new since the first
 * drawing (they come in).
 */
function usePositions(at: Map<string, { x: number; y: number }>) {
  const spring = useSpring('glide');
  const store = useRef(new Map<string, Pos>());
  const first = useRef(true);
  const fresh = useMemo(() => {
    const born = new Set<string>();
    for (const [id, p] of at)
      if (!store.current.has(id)) {
        store.current.set(id, { x: motionValue(p.x), y: motionValue(p.y) });
        if (!first.current) born.add(id);
      }
    first.current = false;
    return born;
  }, [at]);
  useEffect(() => {
    const runs = [...at].flatMap(([id, p]) => {
      const m = store.current.get(id)!;
      return [animate(m.x, p.x, spring), animate(m.y, p.y, spring)];
    });
    return () => runs.forEach((r) => r.stop());
  }, [at, spring]);
  return { pos: (id: string) => store.current.get(id)!, fresh };
}

export const NETWORK_READ = { pollMs: 8000 };

export function NetworkMap({
  server,
  tick,
  onInspect,
}: {
  server: ServerRecord;
  /** read again after a change made on this tab */
  tick: number;
  /** a network node pressed: what Docker says about it, in a dialog grown from `el` */
  onInspect: (net: { id: string; name: string; driver: string }, el: Element) => void;
}) {
  const data = useRead(
    async () => {
      const [nets, ports] = await Promise.all([
        read('ListNetworkTopology', { server: server.id }),
        read('ListPorts', { servers: [server.id] }),
      ]);
      // ListPorts adds every swarm's published ports too: only this server's own rows belong on its map
      return { nets, ports: ports.filter((r) => r.server_id === server.id && r.container) };
    },
    [server.id, tick],
    NETWORK_READ,
  );
  const lay = useMemo(() => (data.value ? layout(data.value.nets, data.value.ports) : undefined), [data.value]);
  return (
    <Section flush>
      <FaultNotice of={data} />
      {!lay ? (
        data.fault ? null : (
          <TableNote>
            <span role="status">{t('server.readingTheNetworksAndPorts')}</span>
          </TableNote>
        )
      ) : lay.ctrs.length || lay.nets.length ? (
        <Drawing lay={lay} server={server} onInspect={onInspect} />
      ) : (
        <Empty icon={SitemapIcon} title={t('server.nothingToDraw')} line={t('server.noContainersOrNetworksOn')} />
      )}
    </Section>
  );
}

function Drawing({ lay, server, onInspect }: { lay: Layout; server: ServerRecord; onInspect: (net: Topo, el: Element) => void }) {
  const [measure, size] = useMeasure<HTMLDivElement>();
  const scroller = useRef<HTMLDivElement | null>(null);
  const box = useCallback(
    (el: HTMLDivElement | null) => {
      scroller.current = el;
      return measure(el);
    },
    [measure],
  );
  const w = Math.max(MIN_W, Math.floor(size.width));
  const col = columns(w);
  // narrower than the drawing (a phone): it opens on the containers, the middle column, once
  const centred = useRef(false);
  useEffect(() => {
    const el = scroller.current;
    if (!el || centred.current || !size.width) return;
    centred.current = true;
    if (w > size.width) el.scrollLeft = (w - size.width) / 2;
  }, [w, size.width]);
  // every node's centre in this drawing
  const at = useMemo(() => {
    const m = new Map<string, { x: number; y: number }>();
    for (const [id, y] of lay.y) m.set(id, { x: col[kindOf(id)], y });
    return m;
  }, [lay, col.port, col.ctr, col.net]);
  const { pos, fresh } = usePositions(at);
  const [focus, setFocus] = useState<string | null>(null);

  const netEdges = lay.ctrs.flatMap((c) => c.nets.map((n) => [c.id, netId(n)] as const));
  const portEdges = lay.ports.filter((r) => r.container).map((r) => [r.id, ctrId(r.container!)] as const);
  // which nodes each node links to (lit with it)
  const links = useMemo(() => {
    const m = new Map<string, Set<string>>();
    const link = (a: string, b: string) => {
      (m.get(a) ?? m.set(a, new Set()).get(a)!).add(b);
      (m.get(b) ?? m.set(b, new Set()).get(b)!).add(a);
    };
    for (const c of lay.ctrs) for (const n of c.nets) link(c.id, netId(n));
    for (const r of lay.ports) if (r.container) link(r.id, ctrId(r.container));
    return m;
  }, [lay]);
  const lit = (id: string) => !focus || focus === id || !!links.get(focus)?.has(id);
  const edgeLit = (a: string, b: string) => !focus || focus === a || focus === b;
  const point = (id: string) => ({
    onPointerEnter: () => setFocus(id),
    onPointerLeave: () => setFocus((f) => (f === id ? null : f)),
    onFocus: () => setFocus(id),
    onBlur: () => setFocus((f) => (f === id ? null : f)),
  });
  const ipOn = (ctr: string, net: string) => lay.nets.find((n) => n.name === net)?.containers.find((c) => c.name === ctr)?.ipv4;
  const portsN = lay.ports.length;
  const label = t('server.networkMapOfNamePortidscount', {
    name: server.name,
    portIdsCount: portsN,
    ctrIdsCount: lay.ctrs.length,
    netIdsCount: lay.nets.length,
  });

  return (
    <div ref={box} className="min-w-0 overflow-x-auto">
      <div role="group" aria-label={label} className="relative" style={{ width: w, height: lay.h }}>
        {/* the columns' heads */}
        <div aria-hidden="true" className="text-meta text-muted-foreground">
          {(
            [
              ['port', t('server.hostPortsPortidscount', { portIdsCount: portsN })],
              ['ctr', t('server.containersCtridscount', { ctrIdsCount: lay.ctrs.length })],
              ['net', t('server.networksNetidscount', { netIdsCount: lay.nets.length })],
            ] as const
          ).map(([k, words]) => (
            <span key={k} className="absolute top-3 -translate-x-1/2 whitespace-nowrap" style={{ left: col[k] }}>
              {words}
            </span>
          ))}
        </div>
        <svg aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-visible" width={w} height={lay.h}>
          <defs>
            <marker id="srv-map-head" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="8" markerHeight="8" orient="auto-start-reverse">
              <path d="M1 1 L7 4 L1 7" fill="none" stroke="context-stroke" strokeWidth="1.5" />
            </marker>
          </defs>
          {netEdges.map(([c, n]) => (
            <Edge key={`${c}|${n}`} from={pos(c)} to={pos(n)} a="ctr" b="net" on={!!focus && edgeLit(c, n)} dim={!edgeLit(c, n)} />
          ))}
          {portEdges.map(([p, c]) => (
            <Edge
              key={`${p}|${c}`}
              from={pos(p)}
              to={pos(c)}
              a="port"
              b="ctr"
              head
              warn={!!lay.ports.find((r) => r.id === p)?.conflicts_with.length}
              on={!!focus && edgeLit(p, c)}
              dim={!edgeLit(p, c)}
            />
          ))}
        </svg>
        {/* what a lit link says: the container's address on that network, or the port it reaches */}
        {focus
          ? netEdges
              .filter(([c, n]) => edgeLit(c, n))
              .flatMap(([c, n]) => {
                const ip = ipOn(c.slice(2), n.slice(2));
                return ip ? [<EdgeWords key={`${c}|${n}`} from={pos(c)} to={pos(n)} a="ctr" b="net" words={ip} />] : [];
              })
          : null}
        {focus
          ? portEdges
              .filter(([p, c]) => edgeLit(p, c))
              .map(([p, c]) => (
                <EdgeWords
                  key={`${p}|${c}`}
                  from={pos(p)}
                  to={pos(c)}
                  a="port"
                  b="ctr"
                  words={`→ ${lay.ports.find((r) => r.id === p)?.container_port ?? ''}`}
                />
              ))
          : null}

        {lay.ports.map((r) => {
          const clash = r.conflicts_with.length > 0;
          return (
            <Node key={r.id} kind="port" pos={pos(r.id)} fresh={fresh.has(r.id)}>
              <div
                {...point(r.id)}
                title={t('server.hostPortHostPortProtocol', {
                  host_port: r.host_port,
                  protocol: r.protocol,
                  container: r.container,
                  container_port: r.container_port,
                  v: clash ? t('server.alsoClaimedByJoin2', { join: r.conflicts_with.join(', ') }) : '',
                })}
                className={cn(
                  PILL,
                  clash ? 'border-warning/60 bg-warning/14' : 'border-border bg-card',
                  focus === r.id && LIT,
                  !lit(r.id) && 'opacity-35',
                )}
              >
                <PlugIcon aria-hidden="true" className={cn('size-3.5 shrink-0', clash ? 'text-warning-text' : 'text-muted-foreground')} />
                <span className="truncate font-mono tabular-nums">
                  :{r.host_port}
                  {r.protocol === 'tcp' ? '' : `/${r.protocol}`}
                </span>
              </div>
            </Node>
          );
        })}

        {lay.ctrs.map((c) => {
          const state = c.state ?? t('server.unknown');
          const stopped = c.state !== undefined && c.state !== 'running';
          return (
            <Node key={c.id} kind="ctr" pos={pos(c.id)} fresh={fresh.has(c.id)}>
              <A
                href={`/containers/${server.id}/${encodeURIComponent(c.name)}`}
                morph={false}
                {...point(c.id)}
                title={t('server.nameStateVOpensThe', {
                  name: c.name,
                  state,
                  v: c.owner ? t('server.partOfName', { name: c.owner.name }) : '',
                })}
                className={cn(
                  CARD,
                  'hover:border-border-strong focus-visible:focus-ring',
                  focus === c.id && LIT,
                  (!lit(c.id) || stopped) && 'opacity-45',
                )}
              >
                <ContainerIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                <span className="flex min-w-0 flex-col leading-tight">
                  <span className="truncate font-medium text-foreground">{cut(c.name, 26)}</span>
                  <span className="truncate text-meta text-muted-foreground">
                    {c.owner
                      ? cut(c.owner.name, 30)
                      : c.service
                        ? cut(t('swarm.serviceService', { service: c.service }), 30)
                        : c.state === 'running'
                          ? t('server.standalone')
                          : state}
                  </span>
                </span>
              </A>
            </Node>
          );
        })}

        {lay.nets.map((n) => {
          const members = n.containers.filter((c) => !isInfra(c.name)).length;
          return (
            <Node key={n.id} kind="net" pos={pos(netId(n.name))} fresh={fresh.has(netId(n.name))}>
              <button
                type="button"
                {...point(netId(n.name))}
                onClick={(e) => onInspect(n, e.currentTarget)}
                title={t('server.nameDriverVTOpens', {
                  name: n.name,
                  driver: n.driver,
                  v: n.internal ? t('server.internal3') : '',
                  t: t('count.container', { n: members }),
                })}
                className={cn(
                  PILL,
                  'w-full border-border bg-card text-left hover:border-border-strong focus-visible:focus-ring',
                  focus === netId(n.name) && LIT,
                  (!lit(netId(n.name)) || !members) && 'opacity-45',
                )}
              >
                <SitemapIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="flex min-w-0 flex-col leading-tight">
                  <span className="truncate font-medium text-foreground">{cut(n.name, 24)}</span>
                  <span className={cn('truncate text-meta text-muted-foreground', n.subnets[0] && 'font-mono')}>
                    {n.subnets[0] ?? (n.driver === 'null' ? t('server.noDriver') : n.driver)}
                  </span>
                </span>
              </button>
            </Node>
          );
        })}
      </div>
    </div>
  );
}

/** how a node eases between lit and receded */
const EASE = cn('transition-[opacity,border-color,box-shadow] duration-(--etro-dur-fast) ease-(--etro-spring-settle)');
const PILL = cn('flex h-full items-center gap-2 rounded-full border px-3 text-ui', EASE);
const CARD = cn('flex h-full items-center gap-2.5 rounded-lg border border-border bg-card px-3 text-ui shadow-xs', EASE);
/** the node pointed at or focused */
const LIT = cn('border-mark ring-2 ring-mark/25');

/** A node of the drawing, at its moving centre; one new since the first drawing comes in. */
function Node({ kind, pos, fresh, children }: { kind: Kind; pos: Pos; fresh: boolean; children: ReactNode }) {
  const s = SIZE[kind];
  const x = useTransform(pos.x, (v) => v - s.w / 2);
  const y = useTransform(pos.y, (v) => v - s.h / 2);
  const present = useSpring('present');
  return (
    <motion.div
      className="absolute top-0 left-0"
      style={{ x, y, width: s.w, height: s.h }}
      initial={fresh ? { opacity: 0, scale: 0.92 } : false}
      animate={{ opacity: 1, scale: 1 }}
      transition={present}
    >
      {children}
    </motion.div>
  );
}

/** the two ends of a link: the right side of the one on the left, the left side of the one on the right */
function useEnds(from: Pos, to: Pos, a: Kind, b: Kind) {
  return useTransform(() => {
    const x1 = from.x.get() + SIZE[a].w / 2;
    const y1 = from.y.get();
    const x2 = to.x.get() - SIZE[b].w / 2;
    const y2 = to.y.get();
    return { x1, y1, x2, y2 };
  });
}

function Edge(p: { from: Pos; to: Pos; a: Kind; b: Kind; head?: boolean; warn?: boolean; on: boolean; dim: boolean }) {
  const ends = useEnds(p.from, p.to, p.a, p.b);
  // a gentle S from one side to the other (the arrow's head sits just off the container's edge)
  const d = useTransform(ends, ({ x1, y1, x2, y2 }) => {
    const end = p.head ? x2 - 4 : x2;
    const dx = (end - x1) / 2;
    return `M${x1} ${y1} C${x1 + dx} ${y1} ${end - dx} ${y2} ${end} ${y2}`;
  });
  return (
    <motion.path
      d={d}
      fill="none"
      markerEnd={p.head ? 'url(#srv-map-head)' : undefined}
      className={cn(
        'transition-[opacity,stroke] duration-(--etro-dur-fast) ease-(--etro-spring-settle)',
        p.warn ? 'stroke-warning' : p.on ? 'stroke-mark' : 'stroke-border-strong',
        p.dim && 'opacity-20',
      )}
      strokeWidth={p.on ? 1.75 : 1.25}
    />
  );
}

function EdgeWords(p: { from: Pos; to: Pos; a: Kind; b: Kind; words: string }) {
  const ends = useEnds(p.from, p.to, p.a, p.b);
  const x = useTransform(ends, (e) => (e.x1 + e.x2) / 2);
  const y = useTransform(ends, (e) => (e.y1 + e.y2) / 2);
  return (
    <motion.span
      aria-hidden="true"
      className="pointer-events-none absolute top-0 left-0 z-[1] -translate-x-1/2 -translate-y-1/2 rounded-sm border border-border bg-popover px-1.5 font-mono text-meta whitespace-nowrap text-foreground shadow-xs"
      style={{ x, y }}
    >
      {p.words}
    </motion.span>
  );
}
