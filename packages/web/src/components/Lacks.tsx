/**
 * A tab whose reading needs a specific permission the person does not hold (Logs, Terminal, Inspect, Processes): said
 * in place, once, instead of a view that waits for what Core will never send.
 */
import { EmptyState, EmptyStateDescription, EmptyStateHeader, EmptyStateMedia, EmptyStateTitle } from '@/etro/ui/empty-state';
import { BracesIcon, LockIcon, LogsIcon, TerminalIcon, ActivityIcon } from '@/etro/ui/icons';
import type { Icon } from '../lib/icons';
import { t } from '../i18n';

type What = 'Logs' | 'Terminal' | 'Attach' | 'Inspect' | 'Processes';
const ICON: Record<What, Icon> = {
  Logs: LogsIcon,
  Terminal: TerminalIcon,
  Attach: TerminalIcon,
  Inspect: BracesIcon,
  Processes: ActivityIcon,
};

export function Lacks({ what, on, doing, from }: { what: What; on: string; doing: string; from?: string }) {
  const I = ICON[what] ?? LockIcon;
  return (
    <EmptyState data-lacks={what}>
      <EmptyStateHeader>
        <EmptyStateMedia>
          <I aria-hidden="true" />
        </EmptyStateMedia>
        <EmptyStateTitle>{t('parts.youNeedWhatOnOn', { what, on, to: doing })}</EmptyStateTitle>
        <EmptyStateDescription>
          {t('parts.someoneWhoManagesVigilS', { on, v: from ? ' ' + t('parts.orOnFrom', { from }) : '' })}
        </EmptyStateDescription>
      </EmptyStateHeader>
    </EmptyState>
  );
}
