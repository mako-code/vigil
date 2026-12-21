/**
 * A list whose last read failed says how old what it shows is, and offers to read again: its rows stay (better old
 * rows than none), the note says when they were read and that Core did not answer.
 *
 *   <StaleNote what={t('fleet.apps')} at={stale} onRetry={retry} />     at: when they were last read (0: never), null: current
 */
import { Alert, AlertAction, AlertDescription } from '@/etro/ui/alert';
import { Button } from '@/etro/ui/button';
import { RefreshIcon } from '@/etro/ui/icons';
import { clock } from '../lib/format';
import { t } from '../i18n';

export function StaleNote({ what, at, onRetry }: { what: string; at: number | null; onRetry: () => void }) {
  if (at === null) return null;
  return (
    <Alert variant="warning" statusLabel={t('parts.notUpToDate')} className="items-center" data-stale-note="">
      <AlertDescription className="text-foreground">
        {at ? t('parts.whatAreAsReadAt', { what, clock: clock(at) }) : t('parts.whatCouldNotBeRead', { what })}
      </AlertDescription>
      <AlertAction className="mt-1">
        <Button variant="outline" size="sm" onClick={onRetry}>
          <RefreshIcon aria-hidden="true" />
          {t('parts.tryAgain')}
        </Button>
      </AlertAction>
    </Alert>
  );
}
