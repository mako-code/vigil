import { Button } from '@/etro/ui/button';
import { RefreshIcon } from '@/etro/ui/icons';
import { t } from '../i18n';
import { ViewLoadError } from '../i18n/lazy';
import { reloadApp } from '../lib/pwa';

export function ReloadNotice({ error, message }: { error: unknown; message?: string }) {
  return (
    <div role="alert" className="mx-auto flex max-w-sm flex-col items-start gap-3 p-4 text-sm">
      <p>{message ?? (error instanceof ViewLoadError ? t('app.reloadForThisPage') : t('app.thisPageCouldNotBe'))}</p>
      <Button onClick={reloadApp}>
        <RefreshIcon aria-hidden="true" />
        {t('app.reload')}
      </Button>
    </div>
  );
}
