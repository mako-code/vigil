/**
 * A Browser notification channel's browsers (lib/pwa.ts, Core's browser-push.ts): this browser first, with Turn on or
 * Turn off; then the others it sends to (yours, or everyone's for an admin) with who turned each on and how its last
 * notification went. Where this browser can't take notifications (http that is not localhost, notifications blocked,
 * a browser without the Push API), its row says why instead of offering the button.
 */
import { useEffect, useState } from 'react';
import { Button } from '@/etro/ui/button';
import { toast } from '@/etro/ui/toast';
import { BellOffIcon, BellRingIcon, LaptopIcon, MonitorIcon } from '@/etro/ui/icons';
import { read, ApiError } from '../lib/api';
import { ago } from '../lib/format';
import { useRead } from '../lib/reads';
import { browserLabel, currentSubscription, pushBlocked, pushBlockedShort, subscriptionIdOf, turnOffHere, turnOnHere } from '../lib/pwa';
import { Section } from './page';
import { FaultNotice } from './FaultNotice';
import { t } from '../i18n';

interface Browser {
  id: string;
  label: string;
  host: string;
  username: string;
  mine: boolean;
  ts: number;
  last_ok_ts?: number;
  last_error?: string;
}

export function BrowserPush({ alerter, saved }: { alerter: string; saved: boolean }) {
  const list = useRead(() => read('ListPushSubscriptions', { channel: alerter }), saved ? [alerter] : null, { fallback: [] });
  // best-effort: the browser's own push subscription (not Core's); a browser that will not say has none here
  const [hereId, setHereId] = useState<string>();
  const [again, setAgain] = useState(0);
  useEffect(() => {
    let live = true;
    void currentSubscription()
      .catch(() => null)
      .then(subscriptionIdOf)
      .then((id) => live && setHereId(id));
    return () => {
      live = false;
    };
  }, [again]);
  const [busy, setBusy] = useState(false);
  const blocked = pushBlocked();
  const short = pushBlockedShort();
  const browsers = list.value ?? [];
  const here = browsers.find((b) => b.id === hereId && b.mine);
  const others = browsers.filter((b) => b !== here);
  const fail = (title: string, e: unknown) => toast.error(title, { description: e instanceof ApiError ? e.message : (e as Error).message });

  const on = async () => {
    setBusy(true);
    try {
      await turnOnHere(alerter);
      setAgain((n) => n + 1);
      list.refetch();
      toast.success(t('parts.notificationsAreOnInThis'), { description: t('parts.sendATestToSee') });
    } catch (e) {
      fail(t('parts.couldNotTurnThemOn'), e);
    } finally {
      setBusy(false);
    }
  };
  const off = async (b: Browser) => {
    setBusy(true);
    try {
      await turnOffHere(alerter, b.id);
      list.refetch();
    } catch (e) {
      fail(t('parts.couldNotTurnItOff'), e);
    } finally {
      setBusy(false);
    }
  };
  const sent = (b: Browser) =>
    b.last_error
      ? t('parts.lastNotificationFailedLastError', { last_error: b.last_error })
      : b.last_ok_ts
        ? t('parts.lastNotifiedAgo', { ago: ago(b.last_ok_ts) })
        : t('parts.nothingSentYet');
  const facts = list.loading
    ? undefined
    : browsers.length
      ? t('parts.tTurnedOn', { t: t('count.browser', { n: browsers.length }) })
      : t('parts.noneTurnedOnYet');

  return (
    <Section title={t('parts.browsers')} description={facts} flush>
      <FaultNotice of={list} />
      <ul aria-label={t('parts.browsersItSendsTo')} className="divide-y divide-border">
        <li data-push-here="" className="flex min-w-0 items-center gap-3 px-4 py-3 text-ui" title={blocked}>
          <span className="grid size-9 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
            <LaptopIcon aria-hidden="true" className="size-4.5" />
          </span>
          <span className="grid min-w-0 flex-1 gap-0.5">
            <span className="flex items-center gap-2 font-medium">
              {t('parts.thisBrowser')}
              {here ? <span className="text-meta font-normal text-muted-foreground">{t('parts.on')}</span> : null}
            </span>
            <span className="text-meta break-words text-muted-foreground">
              {!saved
                ? t('parts.saveTheNotificationChannelFirstThen')
                : (short ??
                  (here
                    ? `${here.label} · ${sent(here)}`
                    : t('parts.browserlabelNotificationsAreOffHere', { browserLabel: browserLabel() })))}
            </span>
          </span>
          {saved && !blocked ? (
            here ? (
              <Button variant="ghost" size="sm" disabled={busy} data-push-off="" onClick={() => void off(here)}>
                <BellOffIcon aria-hidden="true" />
                {t('parts.turnOff')}
              </Button>
            ) : (
              <Button variant="outline" size="sm" disabled={busy} data-push-on="" onClick={() => void on()}>
                <BellRingIcon aria-hidden="true" />
                {t('parts.turnOn')}
              </Button>
            )
          ) : null}
        </li>
        {others.map((b) => (
          <li key={b.id} className="flex min-w-0 items-center gap-3 px-4 py-3 text-ui">
            <span className="grid size-9 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
              <MonitorIcon aria-hidden="true" className="size-4.5" />
            </span>
            <span className="grid min-w-0 flex-1 gap-0.5">
              <span className="font-medium">{b.label || t('parts.aBrowser')}</span>
              <span className="text-meta break-words text-muted-foreground">
                {t('parts.vSinceAgoSent', { v: b.mine ? t('parts.yours') : b.username, ago: ago(b.ts), sent: sent(b) })}
              </span>
            </span>
            <Button
              variant="ghost"
              size="icon-sm"
              disabled={busy}
              aria-label={t('parts.turnOffLabel', { label: b.label || t('parts.thisBrowser2') })}
              title={t('parts.turnOffLabel', { label: b.label || t('parts.thisBrowser2') })}
              onClick={() => void off(b)}
            >
              <BellOffIcon aria-hidden="true" />
            </Button>
          </li>
        ))}
      </ul>
    </Section>
  );
}
