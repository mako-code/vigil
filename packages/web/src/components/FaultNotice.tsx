/**
 * A read that failed, said where it was read (lib/reads.ts): not found, not theirs, could not be loaded, or Core not
 * answering, in Core's words, with Try again where trying again can help. While it is shown, the page's own notice
 * leaves it out.
 *
 *   <FaultNotice of={r} />          a notice in place of what could not be read
 *   <FaultNotice of={r} inline />   the same as a line (inside a form row's description)
 */
import { useState } from 'react';
import { AlertCircleIcon, LockIcon, RefreshIcon, SearchIcon, WifiOffIcon } from '@/etro/ui/icons';
import { Button } from '@/etro/ui/button';
import { usePageReads, useFaultShown, type FaultKind, type PageReads, type Read, type ReadFault } from '../lib/reads';
import { useValue } from '../lib/signal';
import type { Icon } from '../lib/icons';
import { Notice } from './Notice';
import { t } from '../i18n';

const ICON: Record<FaultKind, Icon> = { notFound: SearchIcon, forbidden: LockIcon, failed: AlertCircleIcon, unreachable: WifiOffIcon };
const title = (f: ReadFault) =>
  f.kind === 'notFound'
    ? t('parts.readNotFound')
    : f.kind === 'forbidden'
      ? t('parts.readForbidden')
      : f.kind === 'unreachable'
        ? t('parts.readUnreachable')
        : t('parts.readFailed');
/** what was said beyond the title ("Core is unreachable" is all there is to say of no answer) */
const detailOf = (f: ReadFault) => (f.message === title(f) ? '' : f.message);
/** trying again helps a failure, not a thing that is not there or not theirs */
const retryable = (f: ReadFault) => f.kind === 'failed' || f.kind === 'unreachable';

export function FaultNotice({ of, inline }: { of: Pick<Read<unknown>, 'fault' | 'refetch'>; inline?: boolean }) {
  const f = of.fault;
  useFaultShown(f);
  if (!f) return null;
  const again = retryable(f) ? (
    <Button variant="ghost" size="xs" onClick={() => of.refetch()}>
      <RefreshIcon aria-hidden="true" />
      {t('app.tryAgain')}
    </Button>
  ) : undefined;
  if (inline)
    return (
      <span role="alert" className="inline-flex flex-wrap items-center gap-x-1.5 text-destructive-text">
        <span className="font-medium">{title(f)}</span>
        <span>{detailOf(f)}</span>
        {again}
      </span>
    );
  return (
    <Notice icon={ICON[f.kind]} tone={f.kind === 'notFound' ? 'info' : 'fail'} action={again}>
      <span className="font-medium">{title(f)}</span> <span className="text-muted-foreground">{detailOf(f)}</span>
    </Notice>
  );
}

export function PageReadNotice() {
  const page = usePageReads();
  return page ? <MissingReads page={page} /> : null;
}

function MissingReads({ page }: { page: PageReads }) {
  useValue(page.changed);
  const [attempt, setAttempt] = useState<ReadFault[]>([]);
  const missing = page.unshown();
  if (!missing.length) return null;
  const again = missing.filter(({ fault }) => retryable(fault));
  const messages = [...new Set(missing.map(({ fault }) => detailOf(fault)).filter(Boolean))];
  const detail = (
    <div className="max-h-40 space-y-1 overflow-y-auto text-muted-foreground [overflow-wrap:anywhere]">
      {messages.map((message) => (
        <p key={message}>{message}</p>
      ))}
    </div>
  );
  const retry = () => {
    setAttempt(again.map(({ fault }) => fault));
    for (const entry of again) entry.retry();
  };
  const action = again.length ? (
    <Button variant="ghost" size="xs" working={again.some(({ fault }) => attempt.includes(fault))} onClick={retry}>
      <RefreshIcon aria-hidden="true" />
      {t('app.tryAgain')}
    </Button>
  ) : undefined;
  return (
    <div data-page-read-error="" className="min-w-0 px-5 pt-4">
      <Notice tone="fail" icon={missing.length === 1 ? ICON[missing[0].fault.kind] : AlertCircleIcon} action={action}>
        <span className="font-medium">
          {missing.length === 1 ? title(missing[0].fault) : t('parts.readFailures', { n: missing.length })}
        </span>
        {messages.length > 1 ? (
          <details>
            <summary className="w-fit cursor-pointer rounded-sm text-muted-foreground hover:text-foreground focus-visible:focus-ring">
              {t('parts.readDetails')}
            </summary>
            {detail}
          </details>
        ) : messages.length ? (
          detail
        ) : null}
      </Notice>
    </div>
  );
}
