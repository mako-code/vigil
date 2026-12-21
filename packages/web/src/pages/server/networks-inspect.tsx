/**
 * What Docker says about a network on a server (InspectNetwork, with the Inspect specific), in the inspect dialog: its
 * Summary (driver and scope, subnet, gateway, flags, when it was made, labels), its Containers (each with its address
 * and MAC; a container opens its page, Docker's own plumbing on it is listed quietly) and Everything (the JSON). Opened
 * from a row of the Networks view and from a network on the Map.
 */
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/Table';
import type { NetworkInspection } from '@vigil/shared';
import { read } from '../../lib/api';
import { A } from '../../lib/router';
import { short } from '../../lib/format';
import { InspectDialog, KeyChips, whenWords } from '../../components/InspectDialog';
import { Mono } from '../../components/app-parts';
import { FactList } from '../fleet-ui';
import { isInfra } from './networks-map';
import type { ServerRecord } from './shared';
import { t } from '../../i18n';

function Summary({ v }: { v: NetworkInspection }) {
  const cfg = v.IPAM?.Config ?? [];
  const list = (k: 'Subnet' | 'Gateway') =>
    cfg
      .map((c) => c[k])
      .filter(Boolean)
      .join(', ') || '—';
  return (
    <FactList
      rows={[
        [t('server.id'), <Mono copy={v.Id}>{short(v.Id, 12)}</Mono>],
        [t('server.driver'), `${v.Driver} · ${v.Scope}`],
        [t('server.subnet'), list('Subnet')],
        [t('server.gateway'), list('Gateway')],
        [t('server.internal2'), v.Internal ? t('server.yesNoWayOutTo') : t('server.no')],
        [t('server.attachable2'), v.Attachable ? t('server.yesContainersMayJoinBy') : t('server.no')],
        ['IPv6', v.EnableIPv6 ? t('server.on') : t('server.off')],
        [t('server.made'), whenWords(v.Created ? Date.parse(v.Created) : undefined)],
        [
          t('server.labels'),
          <span className="flex min-w-0">
            {/* a long label truncates in the dialog, never widens it */}
            <KeyChips map={v.Labels} />
          </span>,
        ],
      ]}
    />
  );
}

function Members({ v, server }: { v: NetworkInspection; server: string }) {
  const members = Object.entries(v.Containers ?? {}).sort((a, b) => String(a[1].Name).localeCompare(String(b[1].Name)));
  if (!members.length) return <p className="text-ui text-muted-foreground">{t('server.noContainerIsOnThis')}</p>;
  return (
    <Table caption={t('server.containersOnThisNetwork')} containerClassName="max-h-[460px]">
      <TableHeader>
        <TableRow>
          <TableHead>{t('server.container')}</TableHead>
          <TableHead>{t('server.ipv4')}</TableHead>
          <TableHead>MAC</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {members.map(([id, c]) => (
          <TableRow key={id}>
            <TableCell className="max-w-[18rem]">
              {/* Docker's own plumbing (a load balancer, a sandbox) is on the list, but has no page */}
              {isInfra(String(c.Name)) ? (
                <span className="block truncate text-muted-foreground">{c.Name}</span>
              ) : (
                <A
                  href={`/containers/${server}/${encodeURIComponent(c.Name)}`}
                  morph={false}
                  className="block truncate font-medium text-foreground hover:text-mark"
                >
                  {c.Name}
                </A>
              )}
            </TableCell>
            <TableCell className="font-mono text-meta">{String(c.IPv4Address ?? '').split('/')[0] || '—'}</TableCell>
            <TableCell className="font-mono text-meta text-muted-foreground">{c.MacAddress || '—'}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

export function NetworkInspect(p: {
  server: ServerRecord;
  /** the network shown (null: closed) */
  net: { id?: string; name: string; driver: string } | null;
  onClose: () => void;
}) {
  return (
    <InspectDialog<NetworkInspection>
      open={!!p.net}
      onClose={p.onClose}
      title={p.net?.name ?? ''}
      description={p.net ? t('server.driverNetworkOnName', { driver: p.net.driver, name: p.server.name }) : undefined}
      reload={p.net?.name}
      load={() => read('InspectNetwork', { server: p.server.id, network: p.net?.id ?? p.net?.name ?? '' })}
      views={[
        { id: 'summary', label: t('server.summary'), render: (v) => <Summary v={v} /> },
        { id: 'members', label: t('server.containers'), render: (v) => <Members v={v} server={p.server.id} /> },
      ]}
      raw={(v) => v}
    />
  );
}
