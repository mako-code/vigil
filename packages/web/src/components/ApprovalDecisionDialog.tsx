/** The same decision from a request, a secret or an environment. Only the names and scope of secret changes belong here. */
import { useState } from 'react';
import type { ApprovalRequest, ApprovalSecretLine } from '@vigil/shared';
import { Button } from '@/etro/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/etro/ui/dialog';
import { Field, FieldLabel } from '@/etro/ui/field';
import { Input } from '@/etro/ui/input';
import { toast } from '@/etro/ui/toast';
import { t, tk } from '../i18n';
import { write, errorText } from '../lib/api';
import { approvals } from '../lib/approvals';
import { go } from '../lib/router';
import { focusWhenScrollable } from '../lib/scroll-focus';
import { Why } from './why';

type SecretLine = Pick<ApprovalSecretLine, 'key' | 'kind' | 'prev_version' | 'target_name'>;

export function ApprovalDecisionDialog(p: {
  request?: ApprovalRequest;
  lines?: SecretLine[];
  decision: 'approve' | 'reject' | null;
  onClose: () => void;
  onRefresh: (decided?: ApprovalRequest) => void;
}) {
  const { request: r, decision, lines } = p;
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const reject = decision === 'reject';
  const secret = r?.kind === 'secret_change';
  const applies = secret && !reject && r.approvals + 1 >= r.required;
  // The full page can open from a list row before its detail arrives. Never approve unseen names.
  const blocked =
    !r || r.status !== 'pending'
      ? t('approvals.whyNot.closed')
      : !r.may_decide && !(reject && r.why_not === 'changed')
        ? tk(`approvals.whyNot.${r.why_not}`)
        : secret && !lines?.length
          ? lines
            ? t('approvals.youMayNotReadItsNames')
            : t('approvals.loadingNames')
          : undefined;
  const close = () => {
    setComment('');
    setErr('');
    p.onClose();
  };
  const decide = async () => {
    if (!decision || !r || busy || blocked) return;
    setErr('');
    setBusy(true);
    try {
      const done = await write(reject ? 'RejectRequest' : 'ApproveRequest', { id: r.id, comment: comment.trim() });
      close();
      p.onRefresh(done.request);
      if (reject) toast(t('approvals.rejected'));
      else if (done.request.status !== 'approved')
        toast.success(t('approvals.approvedNOfM', { n: done.request.approvals, m: done.request.required }));
      else if (done.run_id) {
        const run = done.run_id;
        toast.success(t('approvals.approvedTheRunStarted'), {
          action: { label: t('approvals.openTheRun'), onClick: () => go(`/activity/${run}`) },
        });
      } else
        toast.success(
          done.request.kind === 'secret_change' ? t('approvals.approvedTheChangeIsApplied') : t('approvals.approvedTheChangeIsMade'),
        );
    } catch (e) {
      setErr(errorText(e));
      // Another decision or a config change may have closed the request.
      p.onRefresh();
    } finally {
      approvals.refresh();
      setBusy(false);
    }
  };
  return (
    <Dialog open={!!decision} onOpenChange={(open) => !open && !busy && close()}>
      <DialogContent className="min-w-0 max-w-md" showCloseButton={!busy}>
        <form
          className="grid min-w-0 gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void decide();
          }}
        >
          <DialogHeader>
            <DialogTitle>{reject ? t('approvals.rejectThisRequest') : t('approvals.approveThisRequest')}</DialogTitle>
            <DialogDescription aria-live="polite">
              {blocked ??
                (reject
                  ? t('approvals.itClosesNothingRuns')
                  : secret
                    ? applies
                      ? t('approvals.finalSecretApproval')
                      : t('approvals.moreSecretApprovals', { n: r.required - r.approvals - 1 })
                    : r?.kind === 'config' || r?.kind === 'protection' || r?.operation === 'DeleteApp'
                      ? t('approvals.withEnoughTheChangeIsMade', { who: r.requested_by_name })
                      : t('approvals.withEnoughTheRunStarts', { who: r?.requested_by_name ?? '' }))}
            </DialogDescription>
          </DialogHeader>
          {secret && lines?.length ? (
            <div className="grid min-w-0 gap-2">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                <p className="font-medium [overflow-wrap:anywhere]">
                  {t('approvals.secretChangesIn', { n: lines.length, name: r.target_name })}
                </p>
                <span className="text-meta text-muted-foreground tabular-nums">
                  {t('approvals.nOfMApprovals', { n: r.approvals, m: r.required })}
                </span>
              </div>
              <ul
                ref={focusWhenScrollable}
                aria-label={t('approvals.changes')}
                className="focus-visible:focus-ring-inset max-h-48 min-w-0 divide-y divide-border overflow-y-auto rounded-md border border-border px-3"
              >
                {lines.map((l, i) => (
                  <li key={i} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 py-2">
                    <span className="grid min-w-0 [overflow-wrap:anywhere]">
                      <code translate="no" className="font-mono">
                        {l.key}
                      </code>
                      {l.target_name ? (
                        <span className="text-meta text-muted-foreground">{t('secrets.onTarget', { name: l.target_name })}</span>
                      ) : null}
                    </span>
                    <span className={l.kind === 'remove' ? 'text-destructive-text' : 'text-muted-foreground'}>
                      {l.kind === 'remove'
                        ? t('approvals.lineChange.removed')
                        : l.prev_version
                          ? t('approvals.lineChange.changed')
                          : t('approvals.lineChange.new')}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <Field>
            <FieldLabel>{t('approvals.commentOptional')}</FieldLabel>
            <Input value={comment} onChange={(e) => setComment(e.currentTarget.value)} data-decision-comment="" />
          </Field>
          {err ? (
            <p role="alert" className="text-ui text-destructive-text">
              {err}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="ghost" disabled={busy} onClick={close}>
              {t('approvals.cancel')}
            </Button>
            <Why why={blocked}>
              <Button type="submit" data-decide="" loading={busy}>
                {reject ? t('approvals.reject') : applies ? t('approvals.approveAndApply') : t('approvals.approve')}
              </Button>
            </Why>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
