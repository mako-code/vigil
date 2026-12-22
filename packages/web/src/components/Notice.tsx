/**
 * A tinted line under a page's header (the repo moved, saved but not applied, a read that failed): its icon, its words
 * and one action, on Etro's Alert. A file of its own so any page can show one without loading the app's panels.
 */
import type { ReactNode } from 'react';
import { Alert, AlertAction, AlertDescription } from '@/etro/ui/alert';
import type { Icon } from '../lib/icons';
import { t } from '../i18n';

const VARIANT = { info: 'info', warn: 'warning', fail: 'destructive' } as const;

/** A tinted banner: what changed and the one thing to do about it. */
export function Notice({
  icon: Glyph,
  children,
  action,
  tone = 'info',
  className,
}: {
  icon?: Icon;
  children: ReactNode;
  action?: ReactNode;
  tone?: 'info' | 'warn' | 'fail';
  className?: string;
}) {
  return (
    <Alert
      variant={VARIANT[tone]}
      icon={Glyph ? <Glyph aria-hidden="true" /> : undefined}
      statusLabel={tone === 'fail' ? t('apppage.statusError') : tone === 'warn' ? t('apppage.statusWarning') : t('apppage.statusInfo')}
      // Etro's alert: the icon on the first line of the words, however many lines they run to
      className={className}
    >
      <AlertDescription className="text-foreground">
        <div className="min-w-0 [&>*+*]:mt-1">{children}</div>
      </AlertDescription>
      {action ? <AlertAction className="mt-1">{action}</AlertAction> : null}
    </Alert>
  );
}
