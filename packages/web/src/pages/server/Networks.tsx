/**
 * A server's networks, three ways, chosen in the tab's own bar and kept in the address (`?view=`; the page clears it
 * when the tab changes):
 *
 *   Networks   every network as a table in a card (ListNetworks): its driver and scope, subnet, flags, how many
 *              containers are on it; Delete under the pointer (not Docker's own three, not while containers are on it);
 *              with the Inspect specific its name opens what Docker says about it (networks-inspect)
 *   Map        which host ports reach which containers, and which networks each container sits on (networks-map;
 *              Inspect specific: it reads the topology); a network opens what Docker says about it
 *   Ports      every port a container publishes here (ListPorts): host port, the container and its port, the
 *              addresses it listens on, its owner and state, and any port claimed twice
 *
 * New network (Manage) sits at the bar's end. Every view reads again every 8 s while the window is in view, and at
 * once after a change made here.
 */
import { useMemo, useState } from 'react';
import type { NetworkListItem } from '@vigil/shared';
import { Button } from '@/etro/ui/button';
import { SegmentedControl, SegmentedControlItem } from '@/etro/ui/segmented-control';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/Table';
import { AlertIcon, ListTreeIcon, PlugIcon, PlusIcon, SitemapIcon, TrashIcon } from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import { read } from '../../lib/api';
import { useRead } from '../../lib/reads';
import { A, setQuery, useQuery } from '../../lib/router';
import { hrefOf } from '../../lib/paths';
import { TYPE_ICON } from '../../lib/icons';
import type { ResourceType } from '@vigil/shared';
import { Section } from '../../components/page';
import { waitForRun } from '../../components/run';
import { FaultNotice } from '../../components/FaultNotice';
import { StateMark } from '../../components/StateMark';
import { ActIcon, ListNote, MonoCell, NameCell, RowActs, TableNote } from '../fleet-ui';
import { stableList } from '../stable';
import type { ServerCan, ServerRecord } from './shared';
import { NetworkMap, NETWORK_READ, type PortRow } from './networks-map';
import { NewNetwork } from './networks-new';
import { NetworkInspect } from './networks-inspect';
import { t } from '../../i18n';

type View = 'list' | 'map' | 'ports';
/** Docker's own three: never deleted from here, listed after the rest */
const BUILT_IN = ['bridge', 'host', 'none'];
/** a table that runs to its section's edges (the section is its card) */
const FLUSH = cn('rounded-none border-0 bg-transparent');

export function ServerNetworks({ server, can }: { server: ServerRecord; can: ServerCan }) {
  const asked = useQuery().get('view');
  // the map reads the topology, which takes the Inspect specific: without it the list shows
  const view: View = asked === 'map' && can.inspect ? 'map' : asked === 'ports' ? 'ports' : 'list';
  const pick = (v: View) => setQuery({ view: v === 'list' ? null : v });
  const [tick, setTick] = useState(0);
  const bump = () => setTick((n) => n + 1);
  const [creating, setCreating] = useState(false);
  const [inspecting, setInspecting] = useState<{ id?: string; name: string; driver: string } | null>(null);
  const line =
    view === 'map'
      ? t('server.hostPortsOnTheLeft')
      : view === 'ports'
        ? t('server.everyHostPortAContainer')
        : t('server.theNetworksDockerKeepsOn');
  return (
    <div className="grid min-w-0 gap-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <SegmentedControl size="sm" aria-label={t('server.view')} value={view} onValueChange={(v) => pick(v as View)}>
          <SegmentedControlItem value="list">
            <SitemapIcon aria-hidden="true" />
            {t('server.networks')}
          </SegmentedControlItem>
          {can.inspect ? (
            <SegmentedControlItem value="map">
              <ListTreeIcon aria-hidden="true" />
              {t('server.map')}
            </SegmentedControlItem>
          ) : null}
          <SegmentedControlItem value="ports">
            <PlugIcon aria-hidden="true" />
            {t('server.ports')}
          </SegmentedControlItem>
        </SegmentedControl>
        <p className="min-w-0 flex-1 basis-64 text-ui text-muted-foreground">{line}</p>
        {can.write ? (
          <Button variant="outline" size="sm" onClick={() => setCreating(true)}>
            <PlusIcon aria-hidden="true" />
            {t('server.newNetwork')}
          </Button>
        ) : null}
      </div>
      {view === 'map' ? (
        <NetworkMap server={server} tick={tick} onInspect={(n) => setInspecting(n)} />
      ) : view === 'ports' ? (
        <PortRows server={server} tick={tick} />
      ) : (
        <NetworkList server={server} tick={tick} onChanged={bump} onInspect={can.inspect ? setInspecting : undefined} />
      )}
      <NewNetwork open={creating} onClose={() => setCreating(false)} server={server} onDone={bump} />
      <NetworkInspect server={server} net={inspecting} onClose={() => setInspecting(null)} />
    </div>
  );
}

// ---------------------------------------------------------------- the list

function NetworkList({
  server,
  tick,
  onChanged,
  onInspect,
}: {
  server: ServerRecord;
  tick: number;
  onChanged: () => void;
  /** with the Inspect specific: a row's name opens what Docker says about the network */
  onInspect?: (net: NetworkListItem) => void;
}) {
  const list = useRead(() => read('ListNetworks', { server: server.id }), [server.id, tick], NETWORK_READ);
  const keep = useMemo(() => stableList((n: NetworkListItem) => n.id ?? n.name), []);
  // the busiest first, Docker's own three after the rest
  const nets = useMemo(() => {
    const xs = keep(list.value);
    return xs
      ? [...xs].sort(
          (a, b) =>
            (BUILT_IN.includes(a.name) ? 1 : 0) - (BUILT_IN.includes(b.name) ? 1 : 0) ||
            (b.containers ?? 0) - (a.containers ?? 0) ||
            a.name.localeCompare(b.name),
        )
      : undefined;
  }, [keep, list.value]);
  const used = (nets ?? []).filter((n) => n.containers).length;
  return (
    <Section title={t('server.networks')} description={nets ? t('server.networksUsed', { n: nets.length, used }) : undefined} flush>
      <FaultNotice of={list} />
      {nets ? (
        <Table caption={t('server.networks')} containerClassName={FLUSH}>
          <TableHeader>
            <TableRow>
              <TableHead className="ps-4">{t('server.name')}</TableHead>
              <TableHead>{t('server.subnet')}</TableHead>
              <TableHead>{t('server.flags')}</TableHead>
              <TableHead>{t('server.containers')}</TableHead>
              <TableHead className="pe-4">
                <span className="sr-only">{t('server.networkActions')}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {nets.map((n) => {
              const builtIn = BUILT_IN.includes(n.name);
              const flags = [n.internal ? t('server.internal') : '', n.attachable ? t('server.attachable') : '']
                .filter(Boolean)
                .join(' · ');
              return (
                <TableRow key={n.id ?? n.name} className="relative">
                  <TableCell className="max-w-[24rem] ps-4">
                    <NameCell
                      lead={
                        <span
                          className={cn(
                            'grid size-7 place-items-center rounded-md',
                            n.containers ? 'bg-muted text-foreground' : 'bg-muted/50 text-muted-foreground',
                          )}
                        >
                          <SitemapIcon aria-hidden="true" className="size-3.5" />
                        </span>
                      }
                      name={n.name}
                      onOpen={onInspect ? () => onInspect(n) : undefined}
                      openLabel={t('server.inspectName', { name: n.name })}
                      sub={[
                        n.driver === 'null' ? t('server.noDriver') : t('server.driverName', { driver: n.driver }),
                        n.scope,
                        builtIn ? t('server.dockerSOwn') : '',
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    />
                  </TableCell>
                  <TableCell className="max-w-[16rem]">
                    {/* none: a quiet dash, as an absent value reads in every column here */}
                    {n.ipam_subnets.length ? (
                      <MonoCell>{n.ipam_subnets.join(', ')}</MonoCell>
                    ) : (
                      <span className="text-muted-foreground" title={t('server.noSubnet')}>
                        —
                      </span>
                    )}
                  </TableCell>
                  <TableCell className="text-muted-foreground">{flags || '—'}</TableCell>
                  <TableCell className={cn('whitespace-nowrap tabular-nums', !n.containers && 'text-muted-foreground')}>
                    {n.containers ? t('count.container', { n: n.containers }) : t('server.empty')}
                  </TableCell>
                  <TableCell className="pe-4">
                    <RowActs>
                      {builtIn ? null : (
                        <ActIcon
                          name="DeleteNetwork"
                          params={{ server: server.id, network: n.name }}
                          label={t('server.deleteName', { name: n.name })}
                          icon={TrashIcon}
                          size="xs"
                          disabled={n.in_use}
                          why={t('server.nameHasContainersOnIt', { name: n.name })}
                          onStarted={(u) => void waitForRun(u.id).then(onChanged, () => {})}
                        />
                      )}
                    </RowActs>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      ) : list.fault ? null : (
        <TableNote>
          <span role="status">{t('server.readingTheNetworks')}</span>
        </TableNote>
      )}
    </Section>
  );
}

// ---------------------------------------------------------------- the ports

/** the addresses a port listens on, in words: Docker's "0.0.0.0" and "::" together are every address */
const listensOn = (ips: string[]) =>
  ips
    .map((x) => x || t('server.everyAddress'))
    .join(', ')
    .replace('0.0.0.0, ::', t('server.everyAddress'));

function PortRows({ server, tick }: { server: ServerRecord; tick: number }) {
  const list = useRead(
    // ListPorts adds every swarm's published ports too: only this server's own rows are its ports
    () => read('ListPorts', { servers: [server.id] }).then((xs) => xs.filter((r) => r.server_id === server.id)),
    [server.id, tick],
    NETWORK_READ,
  );
  const keep = useMemo(() => stableList((r: PortRow) => `${r.host_port}/${r.protocol}/${r.container}`), []);
  const rows = useMemo(() => keep(list.value), [keep, list.value]);
  const clashes = (rows ?? []).filter((r) => r.conflicts_with.length).length;
  return (
    <Section
      title={t('server.publishedPorts')}
      description={
        rows ? `${t('count.port', { n: rows.length })}${clashes ? ` ${t('server.clashesClaimedTwice', { clashes })}` : ''}` : undefined
      }
      flush
    >
      <FaultNotice of={list} />
      {clashes ? (
        <ListNote tone="warn" icon={AlertIcon}>
          {t('server.portsClaimedTwice', { n: clashes })}
        </ListNote>
      ) : null}
      {!rows ? (
        list.fault ? null : (
          <TableNote>
            <span role="status">{t('server.readingThePorts')}</span>
          </TableNote>
        )
      ) : rows.length ? (
        <Table caption={t('server.publishedPorts')} containerClassName={FLUSH}>
          <TableHeader>
            <TableRow>
              <TableHead className="ps-4">{t('server.hostPort')}</TableHead>
              <TableHead>{t('server.container')}</TableHead>
              <TableHead>{t('server.listensOn')}</TableHead>
              <TableHead>{t('container.owner')}</TableHead>
              <TableHead className="pe-4">{t('parts.state')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => {
              const clash = r.conflicts_with.length > 0;
              const OwnerIcon = r.owner ? TYPE_ICON[r.owner.type as ResourceType] : undefined;
              return (
                <TableRow key={`${r.host_port}/${r.protocol}/${r.container}`} className={cn('relative', clash && 'bg-warning/8')}>
                  <TableCell className="ps-4 whitespace-nowrap tabular-nums">
                    <span className="font-medium">{r.host_port}</span>
                    <span className="text-muted-foreground">/{r.protocol}</span>
                  </TableCell>
                  <TableCell className="max-w-[22rem]">
                    <NameCell
                      href={`/containers/${server.id}/${encodeURIComponent(r.container ?? '')}`}
                      lead={
                        <span
                          className={cn(
                            'grid size-7 place-items-center rounded-md',
                            clash
                              ? 'bg-warning/14 text-warning-text'
                              : r.container_state === 'running'
                                ? 'bg-muted text-foreground'
                                : 'bg-muted/50 text-muted-foreground',
                          )}
                        >
                          <PlugIcon aria-hidden="true" className="size-3.5" />
                        </span>
                      }
                      name={
                        <span className="font-mono">
                          {r.container}:{r.container_port}
                        </span>
                      }
                      sub={
                        clash ? (
                          <span className="text-warning-text">{t('server.alsoClaimedByJoin', { join: r.conflicts_with.join(', ') })}</span>
                        ) : undefined
                      }
                    />
                  </TableCell>
                  <TableCell className="max-w-[14rem]">
                    <MonoCell>{listensOn(r.host_ips)}</MonoCell>
                  </TableCell>
                  <TableCell className="max-w-[14rem]">
                    {r.owner ? (
                      <A
                        href={hrefOf(r.owner.type as ResourceType, r.owner.id)}
                        data-morph-key={r.owner.id}
                        className="relative z-[1] inline-flex max-w-full items-center gap-2 text-foreground hover:text-mark"
                      >
                        {OwnerIcon ? <OwnerIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" /> : null}
                        <span className="truncate">{r.owner.name}</span>
                      </A>
                    ) : (
                      <span className="text-muted-foreground">{t('server.onItsOwn')}</span>
                    )}
                  </TableCell>
                  <TableCell className="pe-4">
                    <StateMark state={r.container_state ?? 'unknown'} type="Container" />
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      ) : (
        <TableNote icon={PlugIcon}>{t('server.noContainerPublishesAPort')}</TableNote>
      )}
    </Section>
  );
}
