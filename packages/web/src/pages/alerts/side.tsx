/**
 * Beside the alerts: the last two weeks (a bar a day, once two days have alerts), where alerts go (the notification
 * channels, each with what it takes; the Channels tab holds them all), and the resources with the most alerts (once
 * one has two or more).
 */
import { useEffect, type ReactNode } from 'react';
import { buttonVariants } from '@/etro/ui/button';
import { cn } from '@/etro/lib/utils';
import { read, type ReadResult } from '../../lib/api';
import { useRead } from '../../lib/reads';
import { onLiveRefresh } from '../../lib/live';
import { FaultNotice } from '../../components/FaultNotice';
import { mayCreate, useList, useUser } from '../../lib/store';
import { seesAll } from '../../lib/may-make';
import { A, setQuery } from '../../lib/router';
import { hrefOf } from '../../lib/paths';
import { TYPE_ICON } from '../../lib/icons';
import { kindName } from '../../lib/kinds';
import { Section } from '../../components/page';
import { RowTile, SideRow } from '../../components/SidePanels';
import { Bars } from '../watch/parts';
import { channelIcon } from '../channel/kinds';
import { fmt, t } from '../../i18n';

type Period = NonNullable<ReadResult<'CountAlerts'>['period']>;

/** Fourteen local calendar days. Adding a fixed 24 hours would miscount around clock changes. */
export function AlertReport({ now, children }: { now: number; children?: ReactNode }) {
  const today = new Date(now);
  const bounds = Array.from({ length: 15 }, (_, i) => new Date(today.getFullYear(), today.getMonth(), today.getDate() - 13 + i).getTime());
  const summary = useRead(() => read('CountAlerts', { day_bounds: bounds }), [bounds[0]], { keepPrevious: false });
  useEffect(() => {
    return onLiveRefresh((e) => e.type === 'alert', summary.refetch, 400);
  }, [summary.refetch]);
  const period = summary.value?.period;
  return (
    <>
      {period ? (
        <TwoWeeks bins={period.days} bounds={bounds} />
      ) : (
        <Section title={t('alerts.theLastTwoWeeks')}>
          {summary.fault ? (
            <FaultNotice of={summary} inline />
          ) : (
            <p role="status" className="text-ui text-muted-foreground">
              {summary.loading ? t('parts.reading') : t('alerts.noPeriod')}
            </p>
          )}
        </Section>
      )}
      {children}
      {period ? <MostAlertsOn top={period.top} /> : null}
    </>
  );
}

function TwoWeeks({ bins, bounds }: { bins: number[]; bounds: number[] }) {
  const total = bins.reduce((a, b) => a + b, 0);
  const peak = Math.max(1, ...bins);
  const line = total ? t('count.alert', { n: total }) : t('alerts.noneInTwoWeeks');
  // one day's bar alone says no more than its number
  if (bins.filter((n) => n).length < 2)
    return (
      <Section title={t('alerts.theLastTwoWeeks')} description={t('alerts.allInPeriod')}>
        <p className="text-ui text-muted-foreground tabular-nums">{line}</p>
      </Section>
    );
  // a day and its month, no year: two weeks back is plain, and the last label fits inside the chart
  const labels = bins.map((_, i) => fmt().dayMonth(bounds[i]!));
  return (
    <Bars
      title={t('alerts.theLastTwoWeeks')}
      description={`${line} · ${t('alerts.allInPeriod')}`}
      values={bins}
      labels={labels}
      series={t('alerts.alerts')}
      axis={t('alerts.axisDay')}
      footer={
        <>
          {t('alerts.aBarADayToday')} <span className="whitespace-nowrap tabular-nums">{t('count.alert', { n: peak })}</span>
        </>
      }
    />
  );
}

/** where alerts go: each channel with what it takes; all of them on the Channels tab */
export function WhereAlertsGo() {
  const channels = useList('NotificationChannel').filter((a) => !a.template);
  const user = useUser();
  const may = mayCreate('NotificationChannel');
  const takes = (a: any) => {
    const it = (a.info.alert_types ?? []) as string[];
    return !it.length ? t('alerts.allAlertTypes') : t('alerts.tOfAlertV', { n: it.length, custom: it.includes('Custom') ? 'yes' : 'no' });
  };
  return (
    <Section
      title={t('alerts.whereAlertsGo')}
      description={
        channels.length
          ? t('count.alerter', { n: channels.length })
          : seesAll(user)
            ? t('alerts.nowhereYet')
            : t('alerts.noChannelYouMaySee')
      }
      actions={
        <A
          href="/alerts?tab=channels"
          morph={false}
          onClick={() => setQuery({ tab: 'channels' })}
          className={cn(buttonVariants({ variant: 'ghost', size: 'xs' }))}
        >
          {t('alerts.allNotificationChannels')}
        </A>
      }
      flush
    >
      {channels.length ? (
        <div className="divide-y divide-border">
          {channels.map((a) => (
            <SideRow
              key={a.id}
              href={`/alerts/channels/${a.id}`}
              lead={<RowTile icon={channelIcon(a.info.endpoint_type)} />}
              title={
                <span className="inline-flex items-center gap-2">
                  {a.name}
                  <span className="text-meta text-muted-foreground">{a.info.enabled === false ? t('alerts.off') : t('alerts.on')}</span>
                </span>
              }
              line={takes(a)}
            />
          ))}
        </div>
      ) : !may ? null : (
        <SideRow
          href="/alerts/channels/new"
          lead={<RowTile icon={TYPE_ICON.NotificationChannel} />}
          title={t('alerts.addAnNotificationChannel')}
          line={t('alerts.toSendAlertsToA')}
        />
      )}
    </Section>
  );
}

/** the resources with the most alerts, two or more each (a ranking of ones says nothing) */
function MostAlertsOn({ top }: Pick<Period, 'top'>) {
  if (!top.length) return null;
  return (
    <Section title={t('alerts.mostAlertsOn')} description={t('alerts.allInPeriod')} flush>
      <div className="divide-y divide-border">
        {top.map((x) => (
          <SideRow
            key={`${x.type}:${x.id}`}
            href={hrefOf(x.type, x.id)}
            lead={<RowTile icon={TYPE_ICON[x.type]} />}
            title={x.name}
            line={`${kindName(x.type)} · ${t('count.alert', { n: x.count })}`}
          />
        ))}
      </div>
    </Section>
  );
}
