/**
 * An open alert, drawn one way wherever it shows (the dashboard's open alerts, the Alerts page, a resource's side
 * card): its type's icon on a tile in its level's tone (Critical red, Warning amber, a notice quiet), what happened,
 * then where and for how long on a quiet line, its actions at the end.
 *
 *   alertIcon      the one map from an alert's type to its icon
 *   alertSummary   "3 critical, 1 warning, 2 notices": what a set of open alerts comes to, said the same everywhere
 *   span, useNow   "4 min" open, following the 15 s clock
 *   Dismiss        ends an open alert by hand (it says so as it works); Core's CloseAlert decides who may
 *
 * A row leads to `href` (the resource's page by default: the row grows into its header), or, with `pick`, opens its
 * record under itself (`children`, while `open`; the Alerts page): then the title is the row's button and the
 * target's name is a link of its own.
 */
import { useState, type MouseEvent, type ReactNode } from 'react';
import type { ResourceType, SeverityLevel } from '@vigil/shared';
import { Button } from '@/etro/ui/button';
import { toast } from '@/etro/ui/toast';
import { cn } from '@/etro/lib/utils';
import {
  AlertCircleIcon,
  ArchiveRestoreIcon,
  BellIcon,
  CalendarClockIcon,
  CloudOffIcon,
  ContainerIcon,
  CpuIcon,
  DatabaseIcon,
  DiffIcon,
  DownloadIcon,
  GaugeIcon,
  HardDriveIcon,
  HeartPulseIcon,
  LayersIcon,
  LockIcon,
  MegaphoneIcon,
  MemoryChipIcon,
  PackageIcon,
  RefreshIcon,
  SendIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  StopCircleIcon,
  SyncIcon,
  UserPlusIcon,
} from '@/etro/ui/icons';
import { write, ApiError } from '../lib/api';
import { A, go } from '../lib/router';
import { hrefOf } from '../lib/paths';
import { tick } from '../lib/format';
import { useValue } from '../lib/signal';
import { TYPE_ICON, type Icon } from '../lib/icons';
import { t } from '../i18n';

/** what an alert of each type is about, as an icon */
const ALERT_ICON: Record<string, Icon> = {
  ServerUnreachable: CloudOffIcon,
  ServerCpu: CpuIcon,
  ServerMem: MemoryChipIcon,
  ServerDisk: HardDriveIcon,
  ServerVersionMismatch: DiffIcon,
  SwarmUnhealthy: LayersIcon,
  ImageVulnerabilities: ShieldAlertIcon,
  ImageUpdateBlocked: ShieldAlertIcon,
  ContainerStateChange: ContainerIcon,
  AppStateChange: PackageIcon,
  AppImageUpdateAvailable: DownloadIcon,
  AppAutoUpdated: RefreshIcon,
  AppDeployFailed: AlertCircleIcon,
  CheckFailing: HeartPulseIcon,
  CertificateExpiring: LockIcon,
  BuildFailed: TYPE_ICON.Build,
  WorkflowFailed: TYPE_ICON.Workflow,
  ScheduleRun: CalendarClockIcon,
  BlueprintChangesPending: SyncIcon,
  BuildMachineLeftRunning: CloudOffIcon,
  SandboxStopped: StopCircleIcon,
  VolumeBackupFailed: DatabaseIcon,
  VolumeRestoreIncomplete: DatabaseIcon,
  SecretsPasswordFailures: LockIcon,
  AccountWaitingForApproval: UserPlusIcon,
  SecretInRepository: LockIcon,
  SecretsChangedSinceDeploy: LockIcon,
  CoreDowngraded: GaugeIcon,
  AuditForwardingFailing: SendIcon,
  AccountLocked: LockIcon,
  SuperAdminTransferred: ShieldCheckIcon,
  CoreDatabaseRestored: ArchiveRestoreIcon,
  BreakGlass: ShieldAlertIcon,
  ApprovalRequested: ShieldCheckIcon,
  Custom: MegaphoneIcon,
};
/** an alert's icon: its type's, else the type of what it is about */
export const alertIcon = (type: string | undefined, target?: string): Icon =>
  (type && ALERT_ICON[type]) || TYPE_ICON[target as ResourceType] || BellIcon;

export const alertStatus = (level: SeverityLevel) => (level === 'Critical' ? 'failed' : level === 'Warning' ? 'unhealthy' : 'idle');
/** a level's tile tone: failed red, wants the person amber, a notice quiet */
const alertTone = (level: string): 'fail' | 'warn' | undefined =>
  level === 'Critical' ? 'fail' : level === 'Warning' ? 'warn' : undefined;
/** a level's word (said to a screen reader on the tile: the tone alone is not enough) */
export const alertLevelWord = (level: SeverityLevel) =>
  level === 'Critical' ? t('alerts.critical') : level === 'Warning' ? t('alerts.warning') : t('alerts.notice');

/** "3 critical, 1 warning, 2 notices" ('' for none) */
export function alertSummary(levels: SeverityLevel[]): string {
  const counts = { Critical: 0, Warning: 0, Ok: 0 };
  for (const level of levels) counts[level]++;
  return [
    counts.Critical && t('count.critical', { n: counts.Critical }),
    counts.Warning && t('count.warning', { n: counts.Warning }),
    counts.Ok && t('count.notice', { n: counts.Ok }),
  ]
    .filter(Boolean)
    .join(', ');
}

/** "4 min", "2 h 10 min", "3 d 4 h" */
export function span(ms: number) {
  const m = Math.floor(Math.max(0, ms) / 60_000);
  if (m < 1) return t('alerts.underAMinute');
  if (m < 60) return `${m} ${t('when.m')}`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 ? t('alerts.hHMMin', { h, m: m % 60 }) : t('alerts.hH', { h });
  const d = Math.floor(h / 24);
  return h % 24 ? `${d} ${t('when.d')} ${h % 24} ${t('when.h')}` : `${d} ${t('when.d')}`;
}

/** now, following the app's 15 s clock (for "open for …") */
export function useNow(): number {
  return useValue(tick);
}

/** End an open alert by hand: it leaves every list (an alert also resolves itself when what it is about recovers). */
export function Dismiss({ id, title }: { id: string; title: string }) {
  const [phase, setPhase] = useState<{ working: boolean; seal: 'done' | 'failed' | null }>({ working: false, seal: null });
  const dismiss = async () => {
    if (phase.working) return;
    setPhase({ working: true, seal: null });
    try {
      await write('CloseAlert', { id });
      setPhase({ working: false, seal: 'done' });
    } catch (e) {
      setPhase({ working: false, seal: 'failed' });
      toast.error(t('alerts.couldNotDismiss'), { description: e instanceof ApiError ? e.message : String(e) });
    }
  };
  return (
    <Button
      variant="ghost"
      size="xs"
      working={phase.working}
      seal={phase.seal}
      aria-busy={phase.working || undefined}
      aria-label={t('alerts.dismissTitle', { title })}
      onClick={(e) => {
        e.stopPropagation();
        void dismiss();
      }}
    >
      {phase.working ? t('work.dismissing') : phase.seal === 'done' ? t('alerts.dismissed') : t('alerts.dismiss')}
    </Button>
  );
}

/** The rows' list. */
export function AlertRows({ children, label, className }: { children: ReactNode; label?: string; className?: string }) {
  return (
    <ul aria-label={label} className={cn('grid divide-y divide-border', className)}>
      {children}
    </ul>
  );
}

/** A level's tile: the alert's icon on its tone, the level's word for a screen reader. */
function Tile({ icon: I, level }: { icon: Icon; level: SeverityLevel }) {
  const tone = alertTone(level);
  return (
    <span
      role="img"
      aria-label={alertLevelWord(level)}
      className={cn(
        'grid size-8 shrink-0 place-items-center rounded-md',
        tone === 'fail'
          ? 'bg-destructive/12 text-destructive-text'
          : tone === 'warn'
            ? 'bg-warning/15 text-warning-text'
            : 'bg-muted text-muted-foreground',
      )}
    >
      <I aria-hidden="true" className="size-4" />
    </span>
  );
}

export interface AlertRowProps {
  level: SeverityLevel;
  icon: Icon;
  title: string;
  /** what it is about: its page and its name */
  target?: { type: string; id: string; name: string };
  /** the cause in a few words, on the quiet line */
  line?: string;
  /** when it opened (the quiet line says for how long) */
  ts?: number;
  now: number;
  /** where a press leads (default: the target's page, or the Alerts page) */
  href?: string;
  /** after a press has gone to `href` (a popover closes behind the page it opened) */
  onGo?: () => void;
  /** a press opens the record under the row instead (`children`, while `open`) */
  pick?: boolean;
  open?: boolean;
  onToggle?: () => void;
  actions?: ReactNode;
  children?: ReactNode;
}

export function AlertRow(p: AlertRowProps) {
  const targetHref = p.target && p.target.type !== 'System' ? hrefOf(p.target.type, p.target.id) : '/alerts';
  const href = p.href ?? targetHref;
  const name = p.target?.name;
  const nameSaid = !!name && !p.title.includes(name);
  const TargetIcon = p.target ? TYPE_ICON[p.target.type as ResourceType] : undefined;
  const meta: ReactNode[] = [];
  if (nameSaid)
    meta.push(
      p.pick && p.target && p.target.type !== 'System' ? (
        <A
          key="target"
          href={targetHref}
          data-morph-key={p.target.id}
          className="inline-flex min-w-0 items-center gap-1 hover:text-foreground hover:underline"
        >
          {TargetIcon ? <TargetIcon aria-hidden="true" className="size-3 shrink-0" /> : null}
          <span className="truncate">{name}</span>
        </A>
      ) : (
        <span key="target" className="truncate">
          {name}
        </span>
      ),
    );
  if (p.line && p.line !== p.title)
    meta.push(
      <span key="line" className="min-w-0 truncate" title={p.line}>
        {p.line}
      </span>,
    );
  if (p.ts !== undefined)
    meta.push(
      <span key="age" className="shrink-0 tabular-nums">
        {span(p.now - p.ts)}
      </span>,
    );
  const words = (title: ReactNode) => (
    <span className="grid min-w-0 flex-1 gap-0.5">
      {title}
      {meta.length ? (
        // one line: the cause gives way (it truncates, its whole words on hover), so a separator never starts a line
        <span className="flex min-w-0 items-center gap-x-2 text-meta text-muted-foreground">
          {meta.flatMap((m, i) =>
            i
              ? [
                  <span key={`dot${i}`} aria-hidden="true" className="shrink-0">
                    ·
                  </span>,
                  m,
                ]
              : [m],
          )}
        </span>
      ) : null}
    </span>
  );
  // a press anywhere on a picking row opens its record, but not one on its links or its actions
  const onRow = (e: MouseEvent<HTMLDivElement>) => {
    if (!p.pick || (e.target as Element).closest('a, button:not([data-alert-pick]), [role="button"]')) return;
    p.onToggle?.();
  };
  return (
    <li data-key={p.title} data-level={p.level} data-open={p.open ? '' : undefined} className="min-w-0">
      <div
        onClick={onRow}
        className={cn(
          // on a phone the actions take their own row under the words, so the cause keeps the width
          'flex min-w-0 items-center gap-3 px-5 py-2.5 max-sm:flex-wrap max-sm:gap-y-1',
          p.pick && 'cursor-pointer hover:bg-accent/50',
          p.open && 'bg-accent/40',
        )}
      >
        {p.pick ? (
          <div className="flex min-w-0 flex-1 items-start gap-3">
            <Tile icon={p.icon} level={p.level} />
            {words(
              <button
                type="button"
                data-alert-pick=""
                aria-expanded={!!p.open}
                className="min-w-0 rounded-sm text-left text-ui font-medium text-foreground outline-none focus-visible:focus-ring"
              >
                {p.title}
              </button>,
            )}
          </div>
        ) : (
          <a
            href={href}
            data-morph-key={p.target?.id}
            className="flex min-w-0 flex-1 items-start gap-3 rounded-md text-ui outline-none focus-visible:focus-ring"
            onClick={(e) => {
              if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
              e.preventDefault();
              go(href, { from: e.currentTarget });
              if (p.onGo) queueMicrotask(p.onGo);
            }}
          >
            <Tile icon={p.icon} level={p.level} />
            {words(<span className="min-w-0 font-medium text-foreground">{p.title}</span>)}
          </a>
        )}
        {p.actions ? <span className="flex shrink-0 items-center gap-1 max-sm:basis-full max-sm:ps-11">{p.actions}</span> : null}
      </div>
      {p.open && p.children ? <div className="min-w-0 px-5 pt-1 pb-4 sm:pl-15">{p.children}</div> : null}
    </li>
  );
}
