/**
 * A swarm's networks (ListSwarmNetworks, SwarmPage's Networks tab): the overlay networks its services share across every
 * node, the ingress one (the routing mesh) marked, each with its driver, whether it is internal or attachable, its
 * subnets and when it was made.
 */
import { Badge } from '@/etro/ui/badge';
import { RouteIcon, SitemapIcon } from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import { read } from '../../lib/api';
import { SWARM_READ } from './parts';
import { useRead } from '../../lib/reads';
import { useValue } from '../../lib/signal';
import { ago, dateTime, tick } from '../../lib/format';
import { Section } from '../../components/page';
import { FaultNotice } from '../../components/FaultNotice';
import { t } from '../../i18n';

export function Networks(p: { swarm: any; tick: string }) {
  useValue(tick);
  const r = useRead(() => read('ListSwarmNetworks', { swarm: p.swarm.id }), [p.swarm.id, p.tick], SWARM_READ);
  const nets = r.value;
  return (
    <Section
      title={t('swarm.swarmNetworks')}
      description={
        <>
          {nets ? `${t('count.network', { n: nets.length })} · ` : ''}
          {t('swarm.overlayNetworksReachAcrossEvery')}
        </>
      }
      flush
    >
      {r.fault && !nets?.length ? (
        <div className="p-3">
          <FaultNotice of={r} />
        </div>
      ) : !nets ? (
        <p className="px-5 py-4 text-ui text-muted-foreground">{t('swarm.readingTheNetworks')}</p>
      ) : !nets.length ? (
        <p className="px-5 py-4 text-ui text-muted-foreground">{t('swarm.noSwarmNetworksDeployA')}</p>
      ) : (
        <ul className="divide-y divide-border" aria-label={t('swarm.swarmNetworks')}>
          {nets.map((n) => {
            const ingress = n.name === 'ingress';
            return (
              <li key={n.id} data-network={n.name} className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3 text-ui">
                <span
                  className={cn(
                    'grid size-9 shrink-0 place-items-center rounded-md',
                    ingress ? 'bg-mark-wash text-mark' : 'bg-muted text-muted-foreground',
                  )}
                >
                  <SitemapIcon aria-hidden="true" className="size-4.5" />
                </span>
                <span className="grid min-w-[12rem] flex-1 gap-0.5">
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="truncate font-medium text-foreground">{n.name}</span>
                    {ingress ? (
                      <Badge variant="outline">
                        <RouteIcon aria-hidden="true" />
                        {t('swarm.routingMesh')}
                      </Badge>
                    ) : null}
                  </span>
                  <span className="truncate text-meta text-muted-foreground">
                    {t('swarm.driverDriverJoin', {
                      driver: n.driver,
                      join:
                        [n.internal ? t('swarm.internal') : null, n.attachable ? t('swarm.attachable') : null]
                          .filter(Boolean)
                          .join(' · ') || t('swarm.notAttachable'),
                    })}
                  </span>
                </span>
                <span className="w-52 min-w-0 truncate font-mono text-meta text-foreground">
                  {(n.ipam_subnets ?? []).join(', ') || <span className="font-sans text-muted-foreground">{t('swarm.noSubnet')}</span>}
                </span>
                <span
                  className="w-36 shrink-0 text-meta text-muted-foreground tabular-nums"
                  title={n.created ? dateTime(n.created) : undefined}
                >
                  {n.created ? t('swarm.madeAgo', { ago: ago(n.created) }) : ''}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </Section>
  );
}
