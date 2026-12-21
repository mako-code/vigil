/**
 * Core can't be reached: the app opened (from the installed app's cache, or a page that stayed open) but Core does not
 * answer. Nothing from before is shown: the window says so, with Core's address, and tries again by itself when the
 * device is back online and every 15 seconds; "Try again" asks at once. The same calm composition as Not found.
 */
import { useEffect, useRef } from 'react';
import { Button } from '@/etro/ui/button';
import { RefreshIcon } from '@/etro/ui/icons';
import { t } from '../i18n';
import { Lost } from './NotFound';

/** how often it asks again by itself */
const AGAIN_MS = 15_000;

export function Unreachable({ busy, onRetry }: { busy: boolean; onRetry: () => void }) {
  const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
  const retry = useRef(onRetry);
  retry.current = onRetry;
  useEffect(() => {
    const again = () => retry.current();
    window.addEventListener('online', again);
    const it = setInterval(again, AGAIN_MS);
    return () => {
      window.removeEventListener('online', again);
      clearInterval(it);
    };
  }, []);
  const host = window.location.host;
  return (
    <main className="grid min-h-dvh place-items-center bg-background text-foreground" aria-live="polite" data-unreachable="">
      <Lost
        className="pt-8"
        eyebrow={offline ? t('app.thisDeviceIsOffline') : t('app.noAnswer')}
        title={t('app.coreCanTBeReached')}
        line={offline ? t('app.thisDeviceHasNoNetwork', { host }) : t('app.coreAtHostDoesNot', { host })}
        actions={
          <Button variant="outline" onClick={onRetry} working={busy} disabled={busy}>
            <RefreshIcon aria-hidden="true" />
            {busy ? t('app.trying') : t('app.tryAgain')}
          </Button>
        }
      />
    </main>
  );
}
