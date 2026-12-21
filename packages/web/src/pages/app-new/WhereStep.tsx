/** The compose flow's step 3 (AppNew.tsx): a server or a swarm, and the app's name. */
import { SegmentedControl, SegmentedControlItem } from '@/etro/ui/segmented-control';
import { slugify } from '@vigil/shared';
import { managerOf } from '../../components/AppFields';
import { useList } from '../../lib/store';
import { TYPE_ICON } from '../../lib/icons';
import { Choice, Choices, NameField, ServerChoice, type FlowStep } from '../../components/NewFlow';
import { t } from '../../i18n';
import { type AppDraft } from './draft';

function WhereBody({ d }: { d: AppDraft }) {
  const serverList = useList('Server');
  const { server, setServer, swarms, target, setTarget, swarm, setSwarm } = d.place;
  return (
    <div className="grid gap-5">
      {swarms.length || target === 'swarm' ? (
        <SegmentedControl<'server' | 'swarm'>
          aria-label={t('apps.runsOn')}
          value={target}
          onValueChange={setTarget}
          className="justify-self-start"
        >
          <SegmentedControlItem value="server">{t('apps.aServer')}</SegmentedControlItem>
          <SegmentedControlItem value="swarm">{t('apps.aSwarm')}</SegmentedControlItem>
        </SegmentedControl>
      ) : null}
      {target === 'swarm' && !swarms.length ? (
        <p className="text-ui text-muted-foreground">{t('apps.swarmUnavailable')}</p>
      ) : target === 'swarm' ? (
        <div className="grid gap-2">
          <Choices label={t('apps.swarm')} value={swarm} onChange={setSwarm} min={300}>
            {swarms.map((s) => (
              <Choice
                key={s.id}
                value={s.id}
                icon={TYPE_ICON.Swarm}
                title={s.name}
                why={managerOf(s.id) ? undefined : t('apps.noManagerConnected')}
                line={
                  managerOf(s.id)
                    ? t('apps.nodesReadyOfNodesV', {
                        nodes_ready: s.info.nodes_ready ?? 0,
                        nodes: s.info.nodes ?? 0,
                        services: s.info.services ?? 0,
                        name: serverList.find((x) => x.id === managerOf(s.id))?.name ?? t('apps.itsManager'),
                      })
                    : t('apps.noManagerConnected')
                }
              />
            ))}
          </Choices>
          <p className="text-meta text-muted-foreground">{t('apps.dockerAppDeployPutsIts')}</p>
        </div>
      ) : (
        <ServerChoice allowDraft value={server} onChange={setServer} />
      )}
      <NameField
        n={d.name}
        description={
          target === 'swarm' ? t('apps.alsoTheSwarmAppS') : t('apps.alsoTheComposeProjectSlugify', { slugify: slugify(d.finalName) })
        }
      />
    </div>
  );
}

export const whereStep = (d: AppDraft): FlowStep => ({
  id: 'where',
  title: d.place.target === 'swarm' ? t('apps.swarmAndName') : t('apps.serverAndName'),
  ask: t('apps.whereItRunsAndWhat'),
  done: t('apps.finalnameOnPlacename', { finalName: d.finalName, placeName: d.place.placeName || '—' }),
  body: <WhereBody d={d} />,
  why: d.whys.where,
});
