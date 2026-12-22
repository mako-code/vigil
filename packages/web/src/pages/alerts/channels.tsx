/**
 * Alerts › Channels: the notification channels, where alerts go (a chat, email, a
 * phone, a webhook), as a table in a card. A row: the channel's kind on its tile, its name and where it sends, its
 * state, its sends of the last 24 hours an hour a bar, the alerts it takes, its last send (red when it failed; why, in
 * Core's own words, is in the latest sends under the list). A row opens the channel's page and grows into its header.
 * After the list: its latest sends, which kinds of alert go where (and the kinds nothing takes), the latest changes.
 */
import { useMemo } from 'react';
import { Button } from '@/etro/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/Table';
import {
  EmptyState,
  EmptyStateActions,
  EmptyStateDescription,
  EmptyStateHeader,
  EmptyStateMedia,
  EmptyStateTitle,
} from '@/etro/ui/empty-state';
import { PlusIcon } from '@/etro/ui/icons';
import { seesAll } from '../../lib/may-make';
import { mayCreate, useList, useUser } from '../../lib/store';
import { A, go } from '../../lib/router';
import { ago } from '../../lib/format';
import { kindOf } from '../../lib/alerter-kinds';
import { useActivity } from '../../lib/list-data';
import { StateMark } from '../../components/StateMark';
import { RowTile } from '../../components/SidePanels';
import { LatestSends } from '../../components/ListBelow';
import { SendStrip } from '../../components/ListCells';
import { NotificationChannelCoverage } from '../notification-list';
import { LatestChanges } from '../settings/kit';
import { channelIcon } from '../channel/kinds';
import { t } from '../../i18n';
import { Scene } from '../../components/Scene';

/** "New notification channel", for those who may make one */
export function NewChannelButton({ variant = 'default' }: { variant?: 'default' | 'outline' }) {
  useUser();
  if (!mayCreate('NotificationChannel')) return null;
  return (
    <Button variant={variant} nativeButton={false} render={<A href="/alerts/channels/new" />}>
      <PlusIcon aria-hidden="true" />
      {t('settings.newNotificationChannel')}
    </Button>
  );
}

const CHANGES = { has: ['NotificationChannel'] };

export function ChannelsTab() {
  const all = useList('NotificationChannel');
  const channels = useMemo(() => all.filter((r) => !r.template).sort((a, b) => a.name.localeCompare(b.name)), [all]);
  const ids = channels.map((r) => r.id);
  const activity = useActivity('NotificationChannel', ids);
  // someone who is not an admin may simply not see the channels there are
  const sees = seesAll(useUser());
  const may = mayCreate('NotificationChannel');
  if (!channels.length)
    return (
      <div className="grid gap-5">
        <EmptyState className="w-full border border-dashed border-border bg-card">
          <EmptyStateHeader>
            <EmptyStateMedia>
              <Scene name="channels" />
            </EmptyStateMedia>
            <EmptyStateTitle>{sees ? t('settings.ncNoneYet') : t('alerts.noChannelYouMaySee')}</EmptyStateTitle>
            <EmptyStateDescription>{may ? t('settings.ncNoneYetLine') : t('alerts.noChannelYouMaySeeLine')}</EmptyStateDescription>
          </EmptyStateHeader>
          {may ? (
            <EmptyStateActions>
              <NewChannelButton />
            </EmptyStateActions>
          ) : null}
        </EmptyState>
        <LatestChanges title={t('settings.latestChanges')} match={CHANGES} empty={t('settings.ncNoChangesYet')} />
      </div>
    );
  const on = channels.filter((r) => r.info.enabled !== false).length;
  return (
    <div className="grid gap-5">
      <p className="text-ui text-muted-foreground">
        {t('settings.notificationsLine')}{' '}
        <span className="tabular-nums text-foreground">{t('settings.ncOnOfAll', { on, n: channels.length })}</span>
      </p>
      <div className="min-w-0 overflow-hidden rounded-xl border border-border bg-card">
        <Table caption={t('settings.notificationChannels')}>
          <TableHeader>
            <TableRow>
              <TableHead>{t('settings.colChannel')}</TableHead>
              <TableHead>{t('settings.colState')}</TableHead>
              <TableHead className="max-lg:hidden">{t('settings.colLast24Hours')}</TableHead>
              <TableHead className="max-md:hidden">{t('settings.colAlerts')}</TableHead>
              <TableHead className="max-sm:hidden">{t('settings.colLastSend')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {channels.map((r) => {
              const href = `/alerts/channels/${r.id}`;
              const kind = r.info.endpoint_type ? kindOf(r.info.endpoint_type) : undefined;
              return (
                <TableRow
                  key={r.id}
                  data-key={r.id}
                  data-morph-key={r.id}
                  className="cursor-pointer"
                  onClick={(e) => {
                    if ((e.target as Element).closest('a')) return;
                    if (e.metaKey || e.ctrlKey) return void window.open(href, '_blank');
                    go(href, { from: e.currentTarget });
                  }}
                >
                  <TableCell>
                    <span className="flex min-w-0 items-center gap-3">
                      <RowTile icon={channelIcon(r.info.endpoint_type)} />
                      <span className="grid min-w-0 gap-0.5">
                        <A
                          href={href}
                          className="truncate font-medium text-foreground hover:underline"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {r.name}
                        </A>
                        {kind ? <span className="truncate text-meta text-muted-foreground">{kind.title}</span> : null}
                      </span>
                    </span>
                  </TableCell>
                  <TableCell>
                    <StateMark state={r.state} type="NotificationChannel" />
                  </TableCell>
                  <TableCell className="max-lg:hidden">
                    <SendStrip r={r} d={{ activity }} />
                  </TableCell>
                  <TableCell className="tabular-nums max-md:hidden">
                    {r.info.alert_types?.length ? t('count.kind', { n: r.info.alert_types.length }) : t('settings.ncEveryKind')}
                  </TableCell>
                  <TableCell className="whitespace-nowrap max-sm:hidden">
                    {r.info.last_delivery_ts ? (
                      r.info.last_delivery_ok === false ? (
                        <span className="text-destructive-text">{t('settings.ncFailedAgo', { ago: ago(r.info.last_delivery_ts) })}</span>
                      ) : (
                        ago(r.info.last_delivery_ts)
                      )
                    ) : (
                      <span className="text-muted-foreground">{t('settings.ncNever')}</span>
                    )}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
      <LatestSends data={{ activity }} />
      <NotificationChannelCoverage items={channels} />
      <LatestChanges title={t('settings.latestChanges')} match={CHANGES} empty={t('settings.ncNoChangesYet')} />
    </div>
  );
}
