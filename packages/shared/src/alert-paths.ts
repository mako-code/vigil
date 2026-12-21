import type { ResourceType } from './common.ts';
import type { Alert } from './entities.ts';

/** Browser routes are independent of the directory names in a sync repository. */
export const RESOURCE_ROUTES: Record<ResourceType, string> = {
  Server: 'servers',
  Swarm: 'swarms',
  App: 'apps',
  Build: 'builds',
  Workflow: 'workflows',
  Blueprint: 'blueprints',
  NotificationChannel: 'alerts/channels',
  Sandbox: 'sandboxes',
};

export function alertRecordPath(a: Pick<Alert, 'resolved' | 'id'>) {
  return `/alerts?${a.resolved ? 'tab=history&' : ''}alert=${encodeURIComponent(a.id)}`;
}

/** Where the reader can act on the alert. A copied record link always goes to the record itself. */
export function alertPath(a: Pick<Alert, 'id' | 'type' | 'target' | 'data' | 'resolved'>) {
  if (a.type === 'AccountWaitingForApproval') return '/settings/users?show=waiting';
  if (a.type === 'BreakGlass') return '/approvals?show=break-glass';
  if (a.type === 'CoreDatabaseRestored') return '/settings/backups';
  if (a.type === 'ApprovalRequested' && typeof a.data.request_id === 'string' && a.data.request_id)
    return `/approvals/${encodeURIComponent(a.data.request_id)}`;
  const target = a.target;
  const slug = target.type !== 'System' && RESOURCE_ROUTES[target.type];
  return slug && target.id ? `/${slug}/${encodeURIComponent(target.id)}` : alertRecordPath(a);
}
