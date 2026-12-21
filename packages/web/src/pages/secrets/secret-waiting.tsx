/**
 * The changes that wait, on a secret's page and on an environment's: who asked, where, when, their comment, and the
 * names each touches (digests, never a value). Each is an approval request: Approve and Reject for whoever may decide
 * it (never whoever asked), Withdraw for whoever asked, and its request's page for everyone. What is answered here stays
 * in its new state until the page is left (the list that waits no longer has it). All three ask first.
 */
import { useEffect, useState, type ReactNode } from 'react';
import { Badge } from '@/etro/ui/badge';
import { Button } from '@/etro/ui/button';
import { CheckCircleIcon, CheckIcon, CloseIcon, HourglassIcon } from '@/etro/ui/icons';
import { approvals } from '../../lib/approvals';
import { rejectChange, withdrawChange, type Change } from '../../lib/secret-api';
import { ago } from '../../lib/format';
import { A } from '../../lib/router';
import { useValue } from '../../lib/signal';
import { ApprovalDecisionDialog } from '../../components/ApprovalDecisionDialog';
import { useAsk } from '../../components/AskFirst';
import { Section } from '../../components/page';
import { act, ChangeLines, envNameOf } from './kit';
import { t } from '../../i18n';

type Closed = 'applied' | 'rejected' | 'withdrawn';

/** a change's state as a mark and its word */
export function ChangeState({ status }: { status: Change['status'] }) {
  if (status === 'pending')
    return (
      <Badge variant="warning" data-state={status}>
        <HourglassIcon aria-hidden="true" />
        {t('secrets.statePending')}
      </Badge>
    );
  if (status === 'applied')
    return (
      <Badge variant="success" data-state={status}>
        <CheckCircleIcon aria-hidden="true" />
        {t('secrets.stateApplied')}
      </Badge>
    );
  return (
    <Badge variant="outline" data-state={status}>
      <CloseIcon aria-hidden="true" />
      {status === 'rejected' ? t('secrets.stateRejected') : t('secrets.stateWithdrawn')}
    </Badge>
  );
}

/** `env`: the environment the page is about, which its changes then do not name again */
export function Waiting(p: { changes: Change[]; onDone: () => void; empty?: ReactNode; env?: string }) {
  const waiting = useValue(approvals.waiting);
  /** the change's approval request, as this person may act on it */
  const req = (c: Change) => waiting.find((r) => r.id === c.approval_id);
  // a change asked for a moment ago may be here before Core's nudge reads the requests again: read them now
  const unknown = p.changes
    .filter((c) => c.approval_id && !waiting.some((r) => r.id === c.approval_id))
    .map((c) => c.approval_id)
    .join();
  useEffect(() => {
    if (unknown) approvals.refresh();
  }, [unknown]);
  const [kept, setKept] = useState<Change[]>([]);
  const [done, setDone] = useState<Record<string, Closed>>({});
  const { ask, Asking } = useAsk();
  const rows = [...p.changes, ...kept.filter((k) => !p.changes.some((c) => c.id === k.id))];
  const close = (c: Change, as: Closed) => {
    setKept((k) => [...k, c]);
    setDone((d) => ({ ...d, [c.id]: as }));
    p.onDone();
  };
  const [approving, setApproving] = useState<Change>();
  const end = async (c: Change, what: 'reject' | 'withdraw') => {
    const ok = await ask({
      title: what === 'reject' ? t('secrets.rejectTitle') : t('secrets.withdrawTitle'),
      body: t('secrets.closeLine'),
      confirm: what === 'reject' ? t('secrets.reject') : t('secrets.withdraw'),
      danger: true,
    });
    if (!ok) return;
    const r = await act(
      () => (what === 'reject' ? rejectChange(c) : withdrawChange(c)),
      what === 'reject' ? t('secrets.rejected') : t('secrets.withdrawn'),
    );
    approvals.refresh();
    if (r) close(c, what === 'reject' ? 'rejected' : 'withdrawn');
  };
  if (!rows.length) return <>{p.empty ?? null}</>;
  return (
    <Section
      title={t('secrets.waitingChanges')}
      actions={<span className="text-meta text-muted-foreground tabular-nums">{t('secrets.countChange', { n: p.changes.length })}</span>}
      flush
    >
      <ul role="list" aria-label={t('secrets.waitingChanges')} className="grid divide-y divide-border" data-waiting="">
        {rows.map((c) => {
          const r = req(c);
          const closed = done[c.id];
          return (
            <li key={c.id} data-key={c.id} data-status={closed ?? c.status} className="grid min-w-0 gap-2 px-5 py-3">
              <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
                <ChangeState status={closed ?? 'pending'} />
                <span className="min-w-48 flex-1 text-ui text-muted-foreground">
                  {p.env && c.env === p.env
                    ? t('secrets.askedByHere', { by: c.by, ago: ago(c.ts) })
                    : t('secrets.askedBy', { by: c.by, env: envNameOf(c), ago: ago(c.ts) })}
                </span>
                {closed ? null : (
                  <span className="flex flex-wrap items-center gap-1.5">
                    {r?.may_decide ? (
                      <>
                        <Button variant="outline" size="sm" data-apply="" onClick={() => setApproving(c)}>
                          <CheckIcon aria-hidden="true" />
                          {t('approvals.approve')}
                        </Button>
                        <Button variant="ghost" size="sm" data-reject="" onClick={() => void end(c, 'reject')}>
                          {t('secrets.reject')}
                        </Button>
                      </>
                    ) : null}
                    {r?.may_withdraw ? (
                      <Button variant="ghost" size="sm" data-withdraw="" onClick={() => void end(c, 'withdraw')}>
                        {t('secrets.withdraw')}
                      </Button>
                    ) : null}
                    {c.approval_id ? (
                      <Button
                        variant="link"
                        size="sm"
                        render={<A href={`/approvals/${c.approval_id}`} morph={false} />}
                        nativeButton={false}
                      >
                        {t('approvals.openRequest')}
                      </Button>
                    ) : null}
                  </span>
                )}
              </div>
              {c.comment ? (
                <p className="text-ui text-foreground" translate="no">
                  {c.comment}
                </p>
              ) : null}
              {/* who decides it, where this person does not (the asker never does) */}
              {!closed && r && !r.may_decide ? (
                <p className="text-meta text-muted-foreground">
                  {r.why_not === 'own'
                    ? t('approvals.someoneElseApproves')
                    : t('approvals.nOfMApprovals', { n: r.approvals, m: r.required })}
                </p>
              ) : null}
              <ChangeLines items={c.items} pending />
            </li>
          );
        })}
      </ul>
      <ApprovalDecisionDialog
        request={approving && req(approving)}
        lines={approving?.items}
        decision={approving ? 'approve' : null}
        onClose={() => setApproving(undefined)}
        onRefresh={(request) => {
          if (approving && request?.status === 'approved') close(approving, 'applied');
          else p.onDone();
        }}
      />
      <Asking />
    </Section>
  );
}
