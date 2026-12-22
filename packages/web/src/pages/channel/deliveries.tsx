/**
 * A channel's sends: one delivery as a row (its mark, the alert, what it was about, what the endpoint said, how long it
 * took), its last few on the Overview, and the Deliveries tab (their figures, then every one kept, newest first).
 */
import type { ReadResult } from '../../lib/api';
import { AlertCircleIcon, CheckCircleIcon, SendIcon, TimerIcon } from '@/etro/ui/icons';
import { StatusMark } from '@/etro/ui/status-mark';
import { A } from '../../lib/router';
import { hrefOf } from '../../lib/paths';
import { ago, dateTime, duration } from '../../lib/format';
import { saidOr } from '../../lib/alert-said';
import { ALERT_WORDS } from '../../lib/alert-words';
import { Section } from '../../components/page';
import { Figure, Figures } from '../../components/Figures';
import { TabLink } from '../../components/AutomateKit';
import { t } from '../../i18n';

export type Delivery = ReadResult<'ListNotificationDeliveries'>[number];

/** one delivery: its mark, the alert's title, what it was about and what the endpoint said, how long it took */
function DeliveryRow({ x }: { x: Delivery }) {
  const status = x.ok ? 'success' : 'failed';
  const target = x.target?.type === 'System' ? undefined : x.target;
  const kind = x.type ? (ALERT_WORDS[x.type] ?? x.type) : t('parts.alert');
  const label = x.resolved && x.level === 'Ok' && x.type !== 'Test' ? `${kind} ${t('alerter.resolution')}` : kind;
  const detail = x.title && x.type ? label : null;
  return (
    <li data-key={x.id} className="flex min-w-0 flex-wrap items-start gap-x-3 gap-y-0.5 px-4 py-2.5 text-ui sm:flex-nowrap">
      <StatusMark status={status} labels={{ [status]: x.ok ? t('alerter.delivered') : t('alerter.failed') }} className="mt-0.5" />
      <span className="grid min-w-0 flex-1 gap-0.5">
        <span className="break-words text-foreground">{x.title || label}</span>
        {target || detail || x.error ? (
          <span className="text-meta break-words text-muted-foreground">
            {target ? (
              <A href={hrefOf(target.type, target.id)} className="hover:text-foreground hover:underline">
                {x.target_name ?? target.id}
              </A>
            ) : null}
            {target && detail ? ' · ' : null}
            {detail}
            {x.error && (detail || target) ? ' · ' : null}
            {x.error ? (
              <span className="text-destructive-text" lang={x.error_said ? undefined : 'en'}>
                {saidOr(x.error, x.error_said)}
              </span>
            ) : null}
          </span>
        ) : null}
      </span>
      <span className="shrink-0 text-meta text-muted-foreground tabular-nums max-sm:basis-full max-sm:ps-8" title={dateTime(x.ts)}>
        {[ago(x.ts), x.ms !== undefined ? duration(x.ms) : '', x.status ?? ''].filter(Boolean).join(' · ')}
      </span>
    </li>
  );
}

/** its last few sends, after the endpoint (the Deliveries tab has every one) */
export function LastSends({ list, onTab }: { list: Delivery[]; onTab: (it: string) => void }) {
  const failed = list.filter((x) => !x.ok).length;
  return (
    <Section
      title={t('alerter.lastSends')}
      description={
        list.length
          ? `${list.length >= 100 ? t('alerter.ofTheLast100') : t('count.send', { n: list.length })}, ${failed ? t('alerter.failedFailed', { failed }) : t('alerter.noneFailed')}`
          : t('alerter.noneYetSendATest')
      }
      actions={
        list.length ? (
          <TabLink tab="deliveries" onTab={onTab}>
            {t('alerter.all')}
          </TabLink>
        ) : undefined
      }
      flush
    >
      {list.length ? (
        <ul className="divide-y divide-border">
          {list.slice(0, 5).map((x) => (
            <DeliveryRow key={x.id} x={x} />
          ))}
        </ul>
      ) : null}
    </Section>
  );
}

export function DeliveriesTab({ list, loading }: { list: Delivery[]; loading: boolean }) {
  const ok = list.filter((x) => x.ok).length;
  const ms = list
    .map((x) => x.ms)
    .filter((n): n is number => typeof n === 'number')
    .sort((a, b) => a - b);
  const median = ms.length ? ms[Math.floor(ms.length / 2)] : undefined;
  return (
    <div className="grid gap-5">
      {list.length ? (
        <Figures label={t('alerter.itsDeliveries')}>
          <Figure
            label={t('alerter.sent')}
            value={list.length}
            sub={list.length >= 100 ? t('alerter.theLast100') : t('alerter.everyOneKept')}
            icon={SendIcon}
          />
          <Figure
            label={t('alerter.delivered')}
            value={ok}
            sub={t('alerter.roundOfThem', { round: Math.round((ok / list.length) * 100) })}
            icon={CheckCircleIcon}
          />
          <Figure
            label={t('alerter.failed')}
            tone={list.length - ok ? 'fail' : 'plain'}
            value={list.length - ok}
            sub={list.length - ok ? t('alerter.theEndpointSOwnWords') : t('alerter.noneFailed')}
            icon={AlertCircleIcon}
          />
          <Figure
            label={t('alerter.usuallyAnswersIn')}
            value={median !== undefined ? duration(median) : '—'}
            sub={t('alerter.lastAgo', { ago: ago(list[0]!.ts) })}
            icon={TimerIcon}
          />
        </Figures>
      ) : null}
      <Section
        title={t('alerter.everyDelivery')}
        description={list.length ? t('alerter.newestFirstWithHowLong') : loading ? t('alerter.reading') : t('alerter.noneYetSendATest')}
        flush
      >
        {list.length ? (
          <ul className="divide-y divide-border">
            {list.map((x) => (
              <DeliveryRow key={x.id} x={x} />
            ))}
          </ul>
        ) : null}
      </Section>
    </div>
  );
}
