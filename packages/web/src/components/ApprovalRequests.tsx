/** Read-only request rows shared by the dashboard, app overview and approval pages.
 * Keep account verification and policy editors out of the dashboard's initial download. */
import type { ReactNode } from 'react';
import type { ApprovalRequest, ApprovalTargetType } from '@vigil/shared';
import { buttonVariants } from '@/etro/ui/button';
import {
  CheckCircleIcon,
  DiffIcon,
  HourglassIcon,
  RocketIcon,
  SlidersIcon,
  TimerOffIcon,
  TrashIcon,
  UndoIcon,
  UnlockIcon,
  KeyIcon,
  XCircleIcon,
} from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import { approvals } from '../lib/approvals';
import { current } from '../lib/snapshot';
import { ago } from '../lib/format';
import type { Icon } from '../lib/icons';
import { A } from '../lib/router';
import { useValue } from '../lib/signal';
import { SnapshotNotice } from './SnapshotNotice';
import { Section } from './page';
import { t, tk } from '../i18n';

// i18n-dynamic: approvals.status.
const statusWord = (r: Pick<ApprovalRequest, 'status' | 'may_decide'>) =>
  r.status === 'pending' && r.may_decide ? t('approvals.waitsForYou') : tk(`approvals.status.${r.status}`);
const STATUS_ICON: Record<ApprovalRequest['status'], Icon> = {
  pending: HourglassIcon,
  approved: CheckCircleIcon,
  rejected: XCircleIcon,
  withdrawn: UndoIcon,
  expired: TimerOffIcon,
  stale: DiffIcon,
};

/** A request's state: amber when it wants this person, ink once approved, quiet otherwise. */
export function RequestStatus({ request }: { request: Pick<ApprovalRequest, 'status' | 'may_decide'> }) {
  const yours = request.status === 'pending' && request.may_decide;
  const Mark = STATUS_ICON[request.status] ?? HourglassIcon;
  return (
    <span
      data-status={request.status}
      data-yours={yours ? '' : undefined}
      className={cn(
        'inline-flex shrink-0 items-center gap-1 text-meta',
        yours ? 'text-warning-text' : request.status === 'approved' ? 'text-foreground' : 'text-muted-foreground',
      )}
    >
      <Mark aria-hidden="true" className="size-4" />
      <span>{statusWord(request)}</span>
    </span>
  );
}

// i18n-dynamic: approvals.origin.
export const originWord = (origin: string): string => tk(`approvals.origin.${origin}`);
// i18n-dynamic: approvals.what.
const WHAT = new Set([
  'DeployApp',
  'RollbackApp',
  'RunAppService',
  'DestroyApp',
  'DeleteApp',
  'UpdateApp',
  'RenameApp',
  'WriteAppFile',
  'SetApprovalPolicy',
  'DeleteApprovalPolicy',
  'UpdateSecretEnvironment',
  'DeleteSecretEnvironment',
]);

/** What a request is, in a few words: "Deploy shop", "Change secrets in Production". */
export const requestTitle = (r: Pick<ApprovalRequest, 'kind' | 'target_name' | 'operation'>): string =>
  r.kind === 'secret_change'
    ? t('approvals.secretChangeIn', { name: r.target_name })
    : tk(`approvals.what.${WHAT.has(r.operation) ? r.operation : 'DeployApp'}`, { name: r.target_name });
/** A request's icon (a component): a secret change, a protection change, a destroy, a config change, a deploy. */
export const requestIcon = (r: Pick<ApprovalRequest, 'kind'>): Icon =>
  r.kind === 'secret_change'
    ? KeyIcon
    : r.kind === 'protection'
      ? UnlockIcon
      : r.kind === 'destroy'
        ? TrashIcon
        : r.kind === 'config'
          ? SlidersIcon
          : RocketIcon;

/** One request as a row that opens its page: its icon (amber when it is this person's to decide), what, who and when. */
function RequestRow({ r, warn, beside }: { r: ApprovalRequest; warn: boolean; beside?: ReactNode }) {
  const Mark = requestIcon(r);
  return (
    <li>
      <A
        href={`/approvals/${r.id}`}
        morph={false}
        className="flex min-w-0 items-center gap-3 rounded-md px-2 py-2 outline-none hover:bg-accent focus-visible:focus-ring"
      >
        <span
          className={cn(
            'grid size-10 shrink-0 place-items-center rounded-md',
            warn ? 'bg-warning/14 text-warning-text' : 'bg-muted text-muted-foreground',
          )}
        >
          <Mark aria-hidden="true" className="size-5" />
        </span>
        <span className="grid min-w-0 flex-1">
          <span className="truncate text-ui font-medium text-foreground">{requestTitle(r)}</span>
          <span className="truncate text-meta text-muted-foreground">
            {t('approvals.askedByWhen', {
              who: r.requested_by_name || t('approvals.someoneGone'),
              how: originWord(r.origin),
              when: ago(r.requested_at),
            })}
          </span>
        </span>
        {beside}
      </A>
    </li>
  );
}

/** The requests that wait on one target: each a row that opens its page; amber where it is this person's to decide. */
export function WaitingOn({ type, id }: { type: ApprovalTargetType; id: string | undefined }) {
  useValue(approvals.waiting);
  const rows = approvals.on(type, id);
  if (!rows.length) return null;
  return (
    <Section
      title={t('approvals.waitingForApproval')}
      actions={<span className="text-meta text-muted-foreground tabular-nums">{t('approvals.nRequests', { n: rows.length })}</span>}
      flush
    >
      <ul className="grid gap-0.5 p-2">
        {rows.map((r) => (
          <RequestRow key={r.id} r={r} warn={!!r.may_decide} beside={<RequestStatus request={r} />} />
        ))}
      </ul>
    </Section>
  );
}

/** (the dashboard) the requests that wait for this person's decision: each opens its page; nothing when there are none */
export function YoursToDecide() {
  useValue(approvals.waiting);
  const status = useValue(approvals.waitingRead);
  const rows = approvals.mine();
  if (!rows.length && current(status)) return null;
  return (
    <Section
      title={t('approvals.yoursToDecide')}
      description={current(status) ? t('approvals.nRequests', { n: rows.length }) : undefined}
      actions={
        <A href="/approvals" className={cn(buttonVariants({ variant: 'ghost', size: 'xs' }))}>
          {t('approvals.seeTheRequests')}
        </A>
      }
      flush
    >
      <SnapshotNotice status={status} label={t('approvals.requests')} retry={approvals.refresh} />
      <ul className="grid gap-0.5 p-2">
        {rows.slice(0, 5).map((r) => (
          <RequestRow key={r.id} r={r} warn />
        ))}
      </ul>
    </Section>
  );
}
