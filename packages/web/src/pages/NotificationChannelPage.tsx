/**
 * A notification channel (/alerts/channels/:id): where alerts go. Its header (the kind, its state, how the last
 * delivery went, what it takes) with "Send a test" as the one filled button: it saves what you changed first, then
 * carries itself through the send and lands on done or the endpoint's own error. Its Overview: where it sends (the kind
 * and the address, never a secret) and its last sends, beside what it takes and when it holds alerts. Then a tab each
 * to change them: Endpoint, Filters, Maintenance; Deliveries (their figures and every one) and Runs. One save bar
 * holds every tab's changes: under the form on the three tabs that change them, elsewhere only while a change waits.
 */
import type { MaintenanceWindow } from '@vigil/shared';
import { SendIcon } from '@/etro/ui/icons';
import { read } from '../lib/api';
import { useTargetRuns } from '../lib/target-runs';
import { useResource } from '../lib/resource';
import { useRead } from '../lib/reads';
import { setQuery, useTab } from '../lib/router';
import { ago } from '../lib/format';
import { kindOf } from '../lib/alerter-kinds';
import { Page, ResourceHeader, TabBody } from '../components/page';
import { ExecButton } from '../components/run';
import { FormSection, SaveBar, useDraft } from '../components/ConfigForm';
import { RunBrowser } from '../components/RunBrowser';
import { ResourceMoreButton, ResourceTitle } from '../components/ResourceMenu';
import { TagChips } from '../components/ListCells';
import { MaintenanceEditor } from '../components/MaintenanceEditor';
import { OverviewTab, takesWords } from './channel/overview';
import { EndpointTab } from './channel/endpoint';
import { FiltersTab } from './channel/filters';
import { DeliveriesTab } from './channel/deliveries';
import { channelIcon } from './channel/kinds';
import { t } from '../i18n';
import { NotHere } from './NotFound';

const TABS = ['overview', 'endpoint', 'filters', 'maintenance', 'deliveries', 'runs'] as const;

export function NotificationChannelPage({ id }: { id: string }) {
  const r = useResource('NotificationChannel', id);
  const a = r.full;
  const info = r.item?.info ?? a?.info ?? {};
  const inMaintenance = !!r.item?.info.in_maintenance;
  const tab = useTab(TABS);
  const pick = (it: string) => setQuery({ tab: it === 'overview' ? null : it });
  const d = useDraft<Record<string, any>>(a?.config);
  const deliveries = useRead(
    () => read('ListNotificationDeliveries', { channel: a!.id, limit: 100 }),
    a?.id ? [a.id, info.last_delivery_ts ?? 0] : null,
    { fallback: [] },
  );
  const list = deliveries.value ?? [];
  const c = d.draft;
  const type = (c.endpoint?.type ?? a?.config?.endpoint?.type) as string | undefined;
  const K = channelIcon(type);
  const filters =
    (c.alert_types?.length || 0) + (c.alert_levels?.length || 0) + (c.resources?.length || 0) + (c.skip_resources?.length || 0);
  const history = useTargetRuns('NotificationChannel', a?.id);
  const tabs = [
    { id: 'overview', label: t('alerter.overview') },
    { id: 'endpoint', label: t('alerter.endpoint') },
    { id: 'filters', label: t('alerter.filters'), count: filters || undefined },
    {
      id: 'maintenance',
      label: t('alerter.maintenance'),
      count: (c.maintenance_windows as MaintenanceWindow[] | undefined)?.length || undefined,
    },
    { id: 'deliveries', label: t('alerter.deliveries') },
    { id: 'runs', label: t('alerter.runs'), count: history.runs.length || undefined },
  ];
  const save = () => r.save(d.changes);
  // the save bar follows the forms it saves; on another tab it shows only while a change waits (it floats then)
  const formTab = tab === 'endpoint' || tab === 'filters' || tab === 'maintenance';

  if (r.gone) return <NotHere of={r} />;
  return (
    <Page kind="resource">
      {/* the morph target: drawn at once from the list item, never replaced when the full record arrives */}
      <ResourceHeader
        morphKey={r.item?.id ?? id}
        type="NotificationChannel"
        title={<ResourceTitle type="NotificationChannel" resource={a} fallback={r.item?.name ?? id} />}
        titleText={a?.name ?? r.item?.name ?? id}
        state={r.item?.state ?? a?.state}
        chips={
          type ? (
            <>
              <span className="inline-flex h-6 items-center gap-1.5 rounded-full border border-border px-2 text-meta">
                <K aria-hidden="true" className="size-3.5" />
                {kindOf(type).title}
              </span>
              {inMaintenance ? (
                <span className="inline-flex h-6 items-center rounded-full bg-warning/15 px-2 text-meta text-warning-text">
                  {t('alerter.inAMaintenanceWindow')}
                </span>
              ) : null}
            </>
          ) : undefined
        }
        facts={
          a ? (
            <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1 text-ui text-muted-foreground">
              {info.last_delivery_ts ? (
                <span className={info.last_delivery_ok ? undefined : 'text-destructive-text'}>
                  {info.last_delivery_ok
                    ? t('alerter.lastSentAgo', { ago: ago(info.last_delivery_ts) })
                    : t('alerter.lastDeliveryFailedAgo', { ago: ago(info.last_delivery_ts) })}
                </span>
              ) : (
                <span>{t('alerter.nothingSentYet')}</span>
              )}
              <span>{takesWords(a.config)}</span>
              <TagChips ids={a.tags} />
            </span>
          ) : undefined
        }
        actions={
          a ? (
            <>
              <ExecButton
                name="TestNotificationChannel"
                params={{ channel: a.id }}
                label={t('alerter.sendATest')}
                variant="default"
                size="default"
                icon={<SendIcon aria-hidden="true" />}
                // what you changed is saved first: the test goes out as the page says
                confirm={async () => {
                  if (d.dirty) await save();
                  return true;
                }}
              />
              <ResourceMoreButton type="NotificationChannel" resource={a} deleteBody={t('alerter.alertsStopGoingThereThe')} />
            </>
          ) : undefined
        }
        tabs={tabs}
        tab={tab}
        onTabChange={pick}
      />
      {a ? (
        <TabBody tab={tab}>
          <div className="grid min-w-0 gap-5">
            {tab === 'overview' ? (
              <OverviewTab c={c} deliveries={list} onTab={pick} inMaintenance={inMaintenance} />
            ) : tab === 'endpoint' ? (
              <EndpointTab d={d} id={a.id} savedType={a.config?.endpoint?.type} />
            ) : tab === 'filters' ? (
              <FiltersTab d={d} />
            ) : tab === 'maintenance' ? (
              <FormSection title={t('alerter.maintenanceWindows')} description={t('alerter.whileAWindowIsOpen')}>
                <div className="px-5 py-3">
                  <MaintenanceEditor
                    value={c.maintenance_windows ?? []}
                    onChange={(ws) => d.set('maintenance_windows', ws)}
                    what={t('parts.thisNotificationChannelSubject')}
                  />
                </div>
              </FormSection>
            ) : tab === 'deliveries' ? (
              <DeliveriesTab list={list} loading={deliveries.loading} />
            ) : (
              <RunBrowser history={history} title={t('alerter.theRunsOfName', { name: a.name })} empty={t('alerter.nothingHasRunOnThis')} />
            )}
            {formTab || d.dirty ? (
              <SaveBar dirty={d.dirty} count={Object.keys(d.changes).length} onReset={d.reset} conflict={d.conflictBar} onSave={save} />
            ) : null}
          </div>
        </TabBody>
      ) : null}
    </Page>
  );
}
