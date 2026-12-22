/**
 * An alert's whole record, as it opens under its row on the Alerts page (open or in the history): what, the details
 * Core gave, where, since when, how it ended, how to resolve it (with a link where the fix has a page), where it was
 * sent, and the earlier alerts on the same thing. Its level's mark and the link to what it is about are drawn the
 * same in both lists.
 */
import { useEffect, useMemo, type ReactNode } from 'react';
import { EVENT_ALERT_TYPES, alertPath, alertRecordPath } from '@vigil/shared';
import { Button } from '@/etro/ui/button';
import { CopyButton } from '@/etro/ui/copy-button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/etro/ui/dialog';
import { alertTargetName, type AlertItem } from '../../lib/alerts';
import { StatusMark, type MarkStatus } from '@/etro/ui/status-mark';
import { CheckIcon, CloseIcon, ExternalIcon } from '@/etro/ui/icons';
import { read } from '../../lib/api';
import { useRead } from '../../lib/reads';
import { onLiveRefresh } from '../../lib/live';
import { FaultNotice } from '../../components/FaultNotice';
import { A, setQuery } from '../../lib/router';
import { hrefOf } from '../../lib/paths';
import { ago, dateTime } from '../../lib/format';
import { TYPE_ICON } from '../../lib/icons';
import { ALERT_WORDS } from '../../lib/alert-words';
import { alertSaid } from '../../lib/alert-said';
import { alertLevelWord, alertStatus, span } from '../../components/AlertRow';
import { Facts } from '../../components/page';
import { t } from '../../i18n';

export const said = (a: AlertItem) => alertSaid(a, (x) => ALERT_WORDS[x]).title;

/** An alert's level as one mark with its word: open by its level, then resolved, dismissed, or (once-only) its level. */
export function LevelMark({ alert: a }: { alert: AlertItem }) {
  const [status, word]: [MarkStatus, string] =
    !a.resolved || EVENT_ALERT_TYPES.has(a.type)
      ? [alertStatus(a.level), alertLevelWord(a.level)]
      : a.data?.closed_by || a.data?.closed_note
        ? ['canceled', t('alerts.dismissed')]
        : ['success', t('alerts.resolved')];
  return <StatusMark status={status} labels={{ [status]: word }} size="sm" title={word} />;
}

/** what an alert is about: a link to its page (Core's own alerts say who sent them, or Core) */
export function TargetLink({ alert: a }: { alert: AlertItem }) {
  const it = a.target;
  if (it.type === 'System')
    return (
      <span className="text-muted-foreground">
        {typeof a.data.sent_by === 'string' ? t('alerts.sentBySentBy', { sent_by: a.data.sent_by }) : t('alerts.core')}
      </span>
    );
  const Icon = TYPE_ICON[it.type];
  return (
    <A href={hrefOf(it.type, it.id)} data-morph-key={it.id} className="inline-flex min-h-6 min-w-0 items-center gap-1.5 hover:underline">
      {Icon ? <Icon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" /> : null}
      <span className="truncate">{alertTargetName(a) ?? it.id}</span>
    </A>
  );
}

/** how an alert of each kind is usually resolved */
const RESOLVE: Record<string, () => string> = {
  ServerUnreachable: () => t('alerts.checkThatItsAgentRuns'),
  ServerCpu: () => t('alerts.seeWhatUsesTheCpu'),
  ServerMem: () => t('alerts.seeWhatUsesTheMemory'),
  ServerDisk: () => t('alerts.pruneImagesVolumesOrLogs'),
  ServerVersionMismatch: () => t('alerts.updateTheAgentOnThat'),
  SwarmUnhealthy: () => t('alerts.openTheSwarmAndLook'),
  ImageVulnerabilities: () => t('alerts.rebuildOrRedeployWithA'),
  ImageUpdateBlocked: () => t('alerts.openItDeployItAnyway'),
  SecretInRepository: () => t('alerts.renewItAndTakeItOut'),
  SecretsChangedSinceDeploy: () => t('alerts.deployItAgainForTheNewValues'),
  ContainerStateChange: () => t('alerts.openItAndStartOr'),
  AppStateChange: () => t('alerts.openTheAppAndDeploy'),
  AppDeployFailed: () => t('alerts.openTheAppSLast'),
  CheckFailing: () => t('alerts.openTheCheckSResource'),
  CertificateExpiring: () => t('alerts.renewTheCertificateBeforeIt'),
  BuildFailed: () => t('alerts.openTheBuildSLast'),
  WorkflowFailed: () => t('workflow.alertOpenLastRun'),
  BlueprintChangesPending: () => t('alerts.openTheSyncAndApply'),
  VolumeBackupFailed: () => t('alerts.openTheVolumeSBackups'),
  VolumeRestoreIncomplete: () => t('alerts.restoreTheVolumeAgain'),
};

/** where an alert's fix is, when it has a page of its own: a volume's backups (a failed backup of one volume, or half a restore), the
 *  server's backup rules (a rule that could not run) */
function fixLink(a: AlertItem): { href: string; label: string } | undefined {
  if (
    !['VolumeBackupFailed', 'VolumeRestoreIncomplete'].includes(a.type) ||
    a.target?.type !== 'Server' ||
    typeof a.data.volume !== 'string' ||
    !a.data.volume
  )
    return undefined;
  if (a.data.key === a.data.volume)
    return {
      href: `/volumes/${a.target.id}/${encodeURIComponent(a.data.volume)}?tab=backups`,
      label: t('alerts.volumeSBackups', { volume: a.data.volume }),
    };
  return { href: `/servers/${a.target.id}?tab=settings`, label: t('alerts.theBackupRules') };
}

function DeliveryList({ id, event }: { id: string; event: boolean }) {
  const deliveries = useRead(() => read('ListAlertDeliveries', { id }), [id]);
  const { value, fault, refetch } = deliveries;
  useEffect(() => {
    return onLiveRefresh(
      (e) => e.type === 'resource' && e.target.type === 'NotificationChannel' && !!(e.deleted || e.meta?.name || e.info?.last_delivery_ts),
      refetch,
      400,
    );
  }, [refetch]);
  if (fault) return <FaultNotice of={deliveries} inline />;
  if (!value) return <span className="text-muted-foreground">{t('alerts.readingWhereItWent')}</span>;
  if (!value.length) return t('alerts.noDeliveries');
  return (
    <ul className="grid gap-1.5 [overflow-wrap:anywhere]" aria-label={t('alerts.deliveries')}>
      {value.map((d) => (
        <li key={d.id} className="flex min-w-0 flex-wrap items-baseline gap-x-2">
          <A href={`/alerts/channels/${d.channel_id}`} className="inline-flex min-w-0 items-center gap-1 hover:underline">
            {d.ok ? (
              <CheckIcon aria-hidden="true" className="size-3 shrink-0 text-success-text" />
            ) : (
              <CloseIcon aria-hidden="true" className="size-3 shrink-0 text-destructive-text" />
            )}
            <span className="min-w-0">{d.channel_name}</span>
          </A>
          <span className={d.ok ? 'text-meta text-muted-foreground' : 'text-meta text-destructive-text'} title={dateTime(d.ts)}>
            {!event && d.resolved != null ? (d.resolved ? t('alerts.resolution') : t('alerts.original')) + ' · ' : null}
            {d.ok ? t('alerts.sentAgo', { ago: ago(d.ts) }) : t('alerts.failedAgoV', { ago: ago(d.ts), v: d.error ? `: ${d.error}` : '' })}
          </span>
        </li>
      ))}
    </ul>
  );
}

function RecordActions({ alert: a }: { alert: AlertItem }) {
  const record = alertRecordPath(a);
  const target = alertPath(a);
  const label =
    a.type === 'ApprovalRequested'
      ? t('alerts.reviewRequest')
      : a.type === 'AccountWaitingForApproval'
        ? t('alerts.reviewAccounts')
        : a.type === 'BreakGlass'
          ? t('alerts.openWindows')
          : t('alerts.openTarget', { name: alertTargetName(a) ?? a.target.id });
  return (
    <div className="flex min-w-0 flex-wrap gap-2">
      {target !== record ? (
        <Button className="min-w-0 max-w-full" variant="outline" size="sm" nativeButton={false} render={<A href={target} />}>
          <ExternalIcon aria-hidden="true" />
          <span className="truncate">{label}</span>
        </Button>
      ) : null}
      <CopyButton variant="outline" size="sm" value={new URL(record, window.location.origin).href} aria-label={t('alerts.copyLink')}>
        {t('alerts.copyLink')}
      </CopyButton>
    </div>
  );
}

/** A saved record stays addressable when it leaves the first page or its state changes. */
export function AlertDialog({ id, others }: { id: string; others: AlertItem[] }) {
  const item = useRead(() => read('GetAlert', { id }), [id]);
  const { value, refetch } = item;
  useEffect(() => {
    return onLiveRefresh((e) => e.type === 'alert' && e.alert.id === id, refetch, 200);
  }, [id, refetch]);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) setQuery({ alert: null });
      }}
    >
      <DialogContent className="min-w-0 max-w-xl grid-cols-[minmax(0,1fr)] [overflow-wrap:anywhere]">
        <DialogHeader>
          <DialogTitle className="pr-6">{value ? said(value) : t('alerts.alertRecord')}</DialogTitle>
          <DialogDescription>
            {value ? alertLevelWord(value.level) : item.fault ? t('alerts.alerts') : t('parts.reading')}
          </DialogDescription>
        </DialogHeader>
        {item.fault ? <FaultNotice of={item} /> : null}
        {value ? <AlertFacts alert={value} others={others} /> : null}
      </DialogContent>
    </Dialog>
  );
}

/** An alert's whole record: what, where, since when, how to resolve it, where it was sent, what came before. */
export function AlertFacts({ alert: a, others }: { alert: AlertItem; others: AlertItem[] }) {
  const earlier = useMemo(
    () =>
      others
        .filter((x) => x.id !== a.id && x.ts < a.ts && x.target.type === a.target.type && x.target.id === a.target.id)
        .sort((x, y) => y.ts - x.ts),
    [others, a.id, a.ts, a.target.type, a.target.id],
  );
  const words = alertSaid(a, (x) => ALERT_WORDS[x]);
  const fix = fixLink(a);
  const rows: [ReactNode, ReactNode][] = [
    [
      t('alerts.what'),
      t('alerts.typeAndHow', {
        type: ALERT_WORDS[a.type] ?? a.type,
        how: a.resolved ? (EVENT_ALERT_TYPES.has(a.type) ? 'event' : 'resolved') : a.level,
      }),
    ],
  ];
  if (words.body) rows.push([t('alerts.details'), <span className="whitespace-pre-wrap">{words.body}</span>]);
  // Core says the cause in plain words; what the dialer said is kept for whoever needs it
  if (words.detail) rows.push([t('alerts.technicalDetail'), <code className="font-mono text-meta break-all">{words.detail}</code>]);
  rows.push([t('alerts.where'), <TargetLink alert={a} />]);
  rows.push([t('alerts.since'), <span className="tabular-nums">{`${dateTime(a.ts)}, ${ago(a.ts)}`}</span>]);
  if (a.resolved && !EVENT_ALERT_TYPES.has(a.type))
    rows.push([
      t('alerts.resolved'),
      a.resolved_ts
        ? t('alerts.datetimeAfterSpan', { dateTime: dateTime(a.resolved_ts), span: span(a.resolved_ts - a.ts) })
        : t('alerts.yes'),
    ]);
  if (typeof a.data.closed_by === 'string' && a.data.closed_by) rows.push([t('alerts.closedBy'), a.data.closed_by]);
  if (typeof a.data.closed_note === 'string' && a.data.closed_note) rows.push([t('alerts.why'), a.data.closed_note]);
  if (a.target.type !== 'System' && typeof a.data.sent_by === 'string' && a.data.sent_by) rows.push([t('alerts.sentBy'), a.data.sent_by]);
  if (!a.resolved)
    rows.push([
      t('alerts.toResolveIt'),
      <span>
        {RESOLVE[a.type]?.() ?? t('alerts.itClosesItselfWhenWhat')}
        {fix ? (
          <>
            {' '}
            <A href={fix.href} className="text-mark hover:underline">
              {fix.label}
            </A>
          </>
        ) : null}
      </span>,
    ]);
  rows.push([t('alerts.deliveries'), <DeliveryList key={a.id} id={a.id} event={EVENT_ALERT_TYPES.has(a.type)} />]);
  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3 [overflow-wrap:anywhere]">
      <Facts rows={rows} />
      {earlier.length ? (
        <div className="grid min-w-0 gap-1">
          <span className="text-meta text-muted-foreground">{t('alerts.beforeIt')}</span>
          <ul className="grid gap-1.5">
            {earlier.slice(0, 5).map((x) => (
              <li key={x.id} className="min-w-0">
                <A href={alertRecordPath(x)} morph={false} className="flex items-start gap-2 text-ui hover:underline">
                  <LevelMark alert={x} />
                  <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3">
                    <span className="line-clamp-2 min-w-0 flex-1 basis-48">{said(x)}</span>
                    <span className="text-meta text-muted-foreground tabular-nums">{dateTime(x.ts)}</span>
                  </span>
                </A>
              </li>
            ))}
            {earlier.length > 5 ? <li className="text-muted-foreground">{t('alerts.andNMore', { n: earlier.length - 5 })}</li> : null}
          </ul>
        </div>
      ) : null}
      <RecordActions alert={a} />
    </div>
  );
}
