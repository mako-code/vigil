/**
 * A tinted line under a page's header (the repo moved, saved but not applied, a read that failed): its icon, its words
 * and one action, on Etro's Alert. A file of its own so any page can show one without loading the app's panels.
 */
import type { ReactNode } from 'react';
import { Alert, AlertAction, AlertDescription } from '@/etro/ui/alert';
import type { Icon } from '../lib/icons';
import { cn } from '@/etro/lib/utils';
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
      className={cn('items-center', className)}
    >
      <AlertDescription className="text-foreground">{children}</AlertDescription>
      {action ? <AlertAction className="mt-1">{action}</AlertAction> : null}
    </Alert>
  );
}
