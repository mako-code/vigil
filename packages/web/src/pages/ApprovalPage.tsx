/**
 * One approval request, on a resource's page: the header (what is asked, its state and
 * approvals so far, who asked, when and until when, the decision: Withdraw, Reject, Approve), then what exactly will
 * happen beside the request's facts. What will happen: for a deploy or a destroy, the config since the last deploy as a
 * diff and the params it will run with; for a config change, the config before and after; for a written file, its text;
 * for a change of a protection, the protection before and after; for a secret change, the names it touches (never a
 * value). The facts: who asked, how, until when, who approves, and each decision. Approve and Reject ask for a comment
 * first; Withdraw asks first. Whoever asked never sees Approve: they cannot decide their own request.
 */
import { focusWhenScrollable } from '../lib/scroll-focus';
import { useMemo, useState, type ReactNode } from 'react';
import type { ApprovalRequest, ApprovalRequestDetail } from '@vigil/shared';
import { Badge } from '@/etro/ui/badge';
import { Button } from '@/etro/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/Table';
import { toast } from '@/etro/ui/toast';
import { CheckCircleIcon, CheckIcon, CloseIcon, DiffIcon, InfoIcon, UndoIcon } from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import { read, write, errorText } from '../lib/api';
import { approvals } from '../lib/approvals';
import { ago, dateTime, duration, list, opWords, tick } from '../lib/format';
import { hrefOf } from '../lib/paths';
import { useRead } from '../lib/reads';
import { A } from '../lib/router';
import { useValue } from '../lib/signal';
import { usePageCommands } from '../shell/page-commands';
import { originWord, RequestStatus, requestIcon, requestTitle } from '../components/ApprovalRequests';
import { approversWord } from '../components/Approvals';
import { ApprovalDecisionDialog } from '../components/ApprovalDecisionDialog';
import { useAsk } from '../components/AskFirst';
import { CodeDiff, CodeEditor } from '../components/CodeEditor';
import { FaultNotice } from '../components/FaultNotice';
import { Notice } from '../components/Notice';
import { Columns, Facts, Page, ResourceHeader, Section } from '../components/page';
import { Why } from '../components/why';
import { MoreButton } from '../components/ResourceMenu';
import { useMediaQuery } from '../lib/media';
import { t, tk } from '../i18n';

// i18n-dynamic: approvals.whyNot.
const whyNot = (bar: string) => tk(`approvals.whyNot.${bar}`);
// i18n-dynamic: approvals.lineChange.
const lineChange = (c: string) => tk(`approvals.lineChange.${c}`);
// i18n-dynamic: approvals.closedReason.
const closedReason = (r: string) => tk(`approvals.closedReason.${r}`);
const REASONS = new Set([
  'approved',
  'rejected',
  'withdrawn',
  'withdrawn_by_admin',
  'timeout',
  'config_changed',
  'payload_lost',
  'policy_removed',
  'policy_changed',
  'requester_deactivated',
  'target_deleted',
  'change_closed',
]);
/** why this person may not decide, said in a notice under the header (the others are said on the buttons) */
const BARS = ['own', 'service', 'not_approver', 'no_permission', 'limited_key'];

/** a param's value as text: a list joined, a map as its pairs, a ref as what it names */
const valueText = (v: unknown): string => {
  if (Array.isArray(v)) return list(v.map(valueText));
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    if (typeof o.value === 'string' && typeof o.kind === 'string') return o.value;
    return list(Object.entries(o).map(([k, x]) => `${k}: ${valueText(x)}`));
  }
  return String(v);
};
/** the params a call of a protected app takes, in words; a param it does not know stays as its own name */
const PARAM_LABELS: Record<string, () => string> = {
  services: () => t('approvals.param.services'),
  service: () => t('approvals.param.service'),
  command: () => t('approvals.param.command'),
  detach: () => t('approvals.param.detach'),
  only_if_changed: () => t('approvals.param.onlyIfChanged'),
  anyway: () => t('approvals.param.anyway'),
  ref: () => t('approvals.param.ref'),
  images: () => t('approvals.param.images'),
  follow: () => t('approvals.param.follow'),
  values: () => t('approvals.param.values'),
  history_id: () => t('approvals.param.historyId'),
};
const MONO = new Set(['command', 'ref', 'images', 'values', 'services', 'service', 'follow']);

const linkClass = cn('text-foreground underline underline-offset-4 hover:text-mark');
const quiet = (words: ReactNode) => <p className="text-ui text-muted-foreground">{words}</p>;

/** A diff in a section's body, at the card's edges. */
function Diff({ a, b, aLabel, bLabel }: { a: string; b: string; aLabel: string; bLabel: string }) {
  return (
    <div className="p-2">
      <CodeDiff a={a} b={b} lang="yaml" aLabel={aLabel} bLabel={bLabel} />
    </div>
  );
}

export function ApprovalPage({ id }: { id: string }) {
  useValue(tick);
  const waiting = useValue(approvals.waiting);
  const changes = useValue(approvals.tick);
  // the list's row while the page reads (the header is never swapped for a loading one)
  const item = waiting.find((r) => r.id === id);
  // read again at every change of any request (Core's nudge): decided, withdrawn, closed elsewhere
  const full = useRead(() => read('GetApprovalRequest', { id }), [id, changes]);
  const r: (ApprovalRequest & Partial<ApprovalRequestDetail>) | undefined = full.fault ? undefined : (full.value ?? item);
  const loaded = !!full.value;
  const [deciding, setDeciding] = useState<'approve' | 'reject' | null>(null);
  const { ask, Asking } = useAsk();
  // on a phone the quieter action folds into More, with its words, while the decision stays in the header
  const narrow = useMediaQuery('(max-width: 39.99rem)');

  const again = () => {
    approvals.refresh();
    full.refetch();
  };
  const withdraw = async () => {
    if (!r) return;
    const ok = await ask({
      title: t('approvals.withdrawThisRequest'),
      body: t('approvals.nothingRunsAskAgain'),
      confirm: t('approvals.withdraw'),
      cancel: t('approvals.keepItWaiting'),
    });
    if (!ok) return;
    try {
      await write('WithdrawApprovalRequest', { id: r.id });
      again();
    } catch (e) {
      toast.error(t('approvals.notWithdrawn'), { description: errorText(e) });
    }
  };

  const pending = r?.status === 'pending';
  // who may decide sees the buttons; one that cannot be pressed just now (the config changed, already decided) stays,
  // with its reason. Whoever asked does not see them.
  const showsDecision = !!r && pending && (r.may_decide || r.why_not === 'changed' || r.why_not === 'decided');
  const isApp = r?.target.type === 'App';
  const who = r ? approversWord(r, r.target.type) : '';
  const asker = r ? r.requested_by_name || t('approvals.someoneGone') : '';
  // an app's page, or the secret environment's (named by its slug)
  const targetHref = !r
    ? undefined
    : r.target.type !== 'SecretEnvironment'
      ? hrefOf(r.target.type, r.target.id)
      : r.env
        ? `/secrets/e/${r.env}`
        : undefined;
  const target = !r ? null : targetHref ? (
    <A href={targetHref} morph={false} className={linkClass}>
      {r.target_name}
    </A>
  ) : (
    r.target_name
  );
  const title = r ? requestTitle(r) : t('approvals.request');
  const Mark = r ? requestIcon(r) : null;

  // the header's actions, first in the command bar (⌘K) while the page is open: what the person may do now
  usePageCommands(
    !r
      ? []
      : [
          ...(showsDecision && r.may_decide
            ? [
                {
                  id: 'approve',
                  label: t('approvals.approve'),
                  icon: <CheckIcon aria-hidden="true" />,
                  run: () => setDeciding('approve'),
                },
              ]
            : []),
          ...(showsDecision && r.why_not !== 'decided'
            ? [{ id: 'reject', label: t('approvals.reject'), icon: <CloseIcon aria-hidden="true" />, run: () => setDeciding('reject') }]
            : []),
          ...(r.may_withdraw
            ? [{ id: 'withdraw', label: t('approvals.withdraw'), icon: <UndoIcon aria-hidden="true" />, run: () => void withdraw() }]
            : []),
        ],
  );

  const actions =
    r && (showsDecision || r.may_withdraw) ? (
      <span role="group" aria-label={t('approvals.decision')} className="inline-flex flex-wrap items-center gap-2">
        {r.may_withdraw && !(narrow && showsDecision) ? (
          <Button variant="ghost" data-withdraw="" onClick={() => void withdraw()}>
            <UndoIcon aria-hidden="true" />
            {t('approvals.withdraw')}
          </Button>
        ) : null}
        {showsDecision ? (
          <>
            <Why why={r.why_not === 'decided' ? whyNot('decided') : undefined}>
              <Button variant="outline" data-reject="" onClick={() => setDeciding('reject')}>
                <CloseIcon aria-hidden="true" />
                {t('approvals.reject')}
              </Button>
            </Why>
            <Why why={r.may_decide ? undefined : whyNot(r.why_not)}>
              <Button data-approve="" onClick={() => setDeciding('approve')}>
                <CheckIcon aria-hidden="true" />
                {t('approvals.approve')}
              </Button>
            </Why>
          </>
        ) : null}
        {r.may_withdraw && narrow && showsDecision ? (
          <MoreButton size="icon" items={[{ label: t('approvals.withdraw'), icon: UndoIcon, onSelect: () => void withdraw() }]} />
        ) : null}
      </span>
    ) : undefined;

  const facts = r ? (
    <span className="flex min-w-0 flex-wrap items-baseline gap-x-4 gap-y-1">
      <span className="inline-flex items-baseline gap-1.5">
        <span className="text-muted-foreground">{t('approvals.askedBy')}</span>
        <span>{asker}</span>
      </span>
      <span className="inline-flex items-baseline gap-1.5" title={dateTime(r.requested_at)}>
        <span className="text-muted-foreground">{t('approvals.asked')}</span>
        <span>{ago(r.requested_at)}</span>
      </span>
      {pending ? (
        <span className="inline-flex items-baseline gap-1.5" title={dateTime(r.expires_at)}>
          <span className="text-muted-foreground">{t('approvals.closes')}</span>
          <span>{t('approvals.inTime', { time: duration(Math.max(0, r.expires_at - Date.now())) })}</span>
        </span>
      ) : null}
    </span>
  ) : undefined;

  const chips = r ? (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <RequestStatus request={r} />
      <Badge variant="outline" className="tabular-nums">
        {t('approvals.nOfMApprovals', { n: r.approvals, m: r.required })}
      </Badge>
    </span>
  ) : undefined;

  // what the call does, in Vigil's words: on which app, as whom, then each param it was asked with
  const runRows = useMemo<[ReactNode, ReactNode][]>(() => {
    if (!r?.params) return [];
    const rows: [ReactNode, ReactNode][] = [
      [t('approvals.target'), target],
      [t('approvals.runsAs'), asker],
    ];
    for (const [k, v] of Object.entries(r.params)) {
      // the app itself is named above; a call for several apps names them in its own run
      if (k === 'app' || k === 'apps' || k === 'pattern' || v === undefined || v === null || v === '') continue;
      const label = PARAM_LABELS[k];
      const name = label ? label() : <span className="font-mono">{k}</span>;
      if (typeof v === 'boolean') {
        if (v) rows.push([name, t('approvals.yes')]);
        continue;
      }
      const text = k === 'values' && typeof v === 'object' ? list(Object.keys(v as object)) : valueText(v);
      rows.push([
        name,
        k === 'history_id' ? (
          <A href={`/activity/${String(v)}`} morph={false} className={linkClass}>
            {t('approvals.theEarlierDeploy')}
          </A>
        ) : (
          <span className={cn('break-words', (MONO.has(k) || !label) && 'font-mono')}>{text}</span>
        ),
      ]);
    }
    return rows;
    // the words follow the language worn
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [r?.params, targetHref, r?.target_name, asker, t('approvals.target')]);

  // what wants saying about the request as a whole, under its header
  const notes = r ? (
    <>
      {pending && r.changed ? (
        <Notice icon={DiffIcon} tone="warn">
          {r.kind === 'protection'
            ? t('approvals.theProtectionChangedSince')
            : isApp
              ? t('approvals.theConfigChangedSince')
              : t('approvals.aValueChangedSince')}
        </Notice>
      ) : null}
      {pending && !r.may_decide && !r.changed && BARS.includes(r.why_not) ? (
        <Notice icon={InfoIcon}>
          {whyNot(r.why_not)} {t('approvals.whoDecides', { who })}
        </Notice>
      ) : null}
      {!pending && r.closed_reason && REASONS.has(r.closed_reason) ? (
        <Notice icon={r.status === 'approved' ? CheckCircleIcon : InfoIcon}>
          {closedReason(r.closed_reason)}
          {r.run_id ? (
            <>
              {' '}
              <A href={`/activity/${r.run_id}`} morph={false} className={linkClass}>
                {t('approvals.openTheRun')}
              </A>
            </>
          ) : null}
        </Notice>
      ) : null}
    </>
  ) : null;

  const main = !r ? null : (
    <>
      {r.kind === 'protection' ? (
        <>
          <Section title={t('approvals.theProtection')} description={t('approvals.weakensProtection')} flush>
            <Diff a={r.before ?? ''} b={r.after ?? ''} aLabel={t('approvals.asItIs')} bLabel={t('approvals.asItWillBe')} />
          </Section>
          {r.current ? (
            <Section title={t('approvals.changedSinceTheRequest')} description={t('approvals.notWhatWasAsked')} flush>
              <Diff a={r.before ?? ''} b={r.current} aLabel={t('approvals.thisRequest')} bLabel={t('approvals.now')} />
            </Section>
          ) : null}
        </>
      ) : null}
      {isApp && r.kind !== 'protection' ? (
        r.after === undefined ? (
          loaded ? (
            <Section title={t('approvals.config')}>{quiet(t('approvals.youMayNotReadItsConfig'))}</Section>
          ) : null
        ) : (
          <>
            {r.file ? (
              <Section title={t('approvals.theFile')} description={<span className="font-mono">{r.file.path}</span>} flush>
                <pre
                  ref={focusWhenScrollable}
                  translate="no"
                  className="focus-visible:focus-ring-inset m-0 max-h-[60vh] overflow-auto px-5 py-4 font-mono text-meta leading-5 whitespace-pre text-foreground"
                >
                  {r.file.after}
                </pre>
              </Section>
            ) : null}
            {r.kind === 'config' && !r.file ? (
              <Section title={t('approvals.theChange')} description={opWords(r.operation)} flush={!!r.after}>
                {r.after ? (
                  <Diff a={r.before ?? ''} b={r.after} aLabel={t('approvals.asItIs')} bLabel={t('approvals.asItWillBe')} />
                ) : (
                  quiet(t('approvals.theAppIsDeleted'))
                )}
              </Section>
            ) : null}
            {r.kind !== 'config' ? (
              r.before || !r.after ? (
                <Section
                  title={t('approvals.configSinceTheLastDeploy')}
                  description={
                    r.last_deployed_at ? t('approvals.lastDeployed', { when: ago(r.last_deployed_at) }) : t('approvals.notDeployedYet')
                  }
                  flush={!!r.after && r.before !== r.after}
                >
                  {r.after && r.before !== r.after ? (
                    <Diff a={r.before ?? ''} b={r.after} aLabel={t('approvals.lastDeploy')} bLabel={t('approvals.thisRequest')} />
                  ) : (
                    quiet(r.after ? t('approvals.sameConfigAsDeployed') : t('approvals.theAppIsDeleted'))
                  )}
                </Section>
              ) : (
                // never deployed: the config it will deploy, as it is (a diff against nothing marks every word)
                // its own frame sits in the card's padding, as a read-only file does elsewhere: one frame, at the
                // card's inset, never a well inside a flush card
                <Section title={t('approvals.configItWillDeploy')} description={t('approvals.notDeployedYet')}>
                  <CodeEditor label={t('approvals.configItWillDeploy')} lang="yaml" value={r.after ?? ''} readOnly minHeight={80} />
                </Section>
              )
            ) : null}
            {r.current ? (
              <Section title={t('approvals.changedSinceTheRequest')} description={t('approvals.notWhatWasAsked')} flush>
                <Diff
                  a={(r.kind === 'config' ? r.before : r.after) ?? ''}
                  b={r.current}
                  aLabel={t('approvals.thisRequest')}
                  bLabel={t('approvals.now')}
                />
              </Section>
            ) : null}
            {runRows.length ? (
              <Section title={t('approvals.whatWillRun')} description={opWords(r.operation)}>
                <Facts rows={runRows} />
              </Section>
            ) : null}
          </>
        )
      ) : null}
      {r.kind === 'secret_change' ? (
        <Section title={t('approvals.changes')} description={t('approvals.namesOnlyNeverAValue')} flush={!!r.lines?.length}>
          {r.lines?.length ? (
            <Table caption={t('approvals.changes')} containerClassName="rounded-none border-0">
              <TableHeader>
                <TableRow>
                  <TableHead>{t('approvals.secret')}</TableHead>
                  <TableHead>{t('approvals.whatChanges')}</TableHead>
                  <TableHead>{t('approvals.onlyOn')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {r.lines.map((l) => (
                  <TableRow key={l.key + (l.target_name ?? '')}>
                    <TableCell className="font-mono" translate="no">
                      {l.key}
                    </TableCell>
                    <TableCell
                      data-change={l.change}
                      className={cn(l.change === 'new' && 'text-success-text', l.change === 'removed' && 'text-destructive-text')}
                    >
                      {lineChange(l.change)}
                    </TableCell>
                    <TableCell className="text-muted-foreground">{l.target_name ?? t('approvals.everywhere')}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : loaded ? (
            quiet(t('approvals.youMayNotReadItsNames'))
          ) : null}
        </Section>
      ) : null}
    </>
  );

  const side = !r ? null : (
    <>
      <Section title={t('approvals.request')}>
        <Facts
          rows={[
            [t('approvals.target'), target],
            [t('approvals.askedBy'), asker],
            [t('approvals.how'), originWord(r.origin)],
            [t('approvals.asked'), dateTime(r.requested_at)],
            [pending ? t('approvals.closes') : t('approvals.closed'), dateTime(pending ? r.expires_at : (r.closed_at ?? r.expires_at))],
            [t('approvals.approvers'), who],
            [t('approvals.approvalsNeeded'), String(r.required)],
            // the asker's own words, in whatever language they wrote them
            ...(r.comment ? ([[t('approvals.comment'), <span translate="no">{r.comment}</span>]] as [ReactNode, ReactNode][]) : []),
          ]}
        />
      </Section>
      <Section
        title={t('approvals.decisions')}
        actions={
          <span className="text-meta text-muted-foreground tabular-nums">{t('approvals.nOfM', { n: r.approvals, m: r.required })}</span>
        }
        flush
      >
        {r.decisions.length ? (
          <ul className="grid gap-0.5 p-2" data-decisions="">
            {r.decisions.map((d) => {
              const yes = d.decision === 'approve';
              const DMark = yes ? CheckIcon : CloseIcon;
              return (
                <li key={`${d.user_id}-${d.ts}`} className="flex min-w-0 items-center gap-3 px-2 py-2" data-decision={d.decision}>
                  <span
                    className={cn(
                      'grid size-10 shrink-0 place-items-center rounded-md',
                      yes ? 'bg-success/10 text-success-text' : 'bg-muted text-muted-foreground',
                    )}
                  >
                    <DMark aria-hidden="true" className="size-5" />
                  </span>
                  <span className="grid min-w-0 flex-1">
                    <span className="truncate text-ui font-medium text-foreground">{d.username}</span>
                    <span className="text-meta break-words text-muted-foreground">
                      {d.comment ? (
                        <span translate="no">{d.comment}</span>
                      ) : yes ? (
                        t('approvals.approvedWord')
                      ) : (
                        t('approvals.rejectedWord')
                      )}
                    </span>
                  </span>
                  <span className="shrink-0 text-meta text-muted-foreground" title={dateTime(d.ts)}>
                    {ago(d.ts)}
                  </span>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="px-5 py-4 text-ui text-muted-foreground">{t('approvals.nobodyDecidedYet')}</p>
        )}
      </Section>
    </>
  );

  return (
    <Page kind="resource">
      {/* the header is drawn at once from the list's row and never replaced: a row flying into it needs it to stay */}
      <ResourceHeader
        morphKey={`approval-${id}`}
        title={
          <span className="flex min-w-0 items-center gap-2.5">
            {Mark ? <Mark aria-hidden="true" className="size-6 shrink-0 text-muted-foreground" /> : null}
            <span className="min-w-0 truncate">{title}</span>
          </span>
        }
        titleText={title}
        chips={chips}
        facts={facts}
        actions={actions}
      />
      <div className="grid gap-2 px-5 pt-4 empty:hidden">
        <FaultNotice of={full} />
        {notes}
      </div>
      {r ? (
        <div className="min-w-0 px-5 pt-5" data-page-part="1">
          <Columns main={main} side={side} />
        </div>
      ) : null}
      <ApprovalDecisionDialog request={r} lines={r?.lines} decision={deciding} onClose={() => setDeciding(null)} onRefresh={full.refetch} />
      <Asking />
    </Page>
  );
}
