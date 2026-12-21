/** Shared names and helpers used on every page. */
import type { Version } from './common-schema.ts';

export const RESOURCE_TYPES = ['Server', 'Swarm', 'App', 'Build', 'Workflow', 'Blueprint', 'NotificationChannel', 'Sandbox'] as const;
export type ResourceType = (typeof RESOURCE_TYPES)[number];

/** API suffixes for List and Count, independent of display names and route slugs. */
export const RESOURCE_PLURALS = {
  Server: 'Servers',
  Swarm: 'Swarms',
  App: 'Apps',
  Build: 'Builds',
  Workflow: 'Workflows',
  Blueprint: 'Blueprints',
  NotificationChannel: 'NotificationChannels',
  Sandbox: 'Sandboxes',
} as const satisfies Record<ResourceType, string>;

/** The plural, URL and snake-case names of each resource type (`word`: "build", as messages and logs say it). */
export const RESOURCE_META: Record<ResourceType, { plural: string; slug: string; word: string; icon: string }> = {
  Server: { plural: 'Servers', slug: 'servers', word: 'server', icon: 'server' },
  Swarm: { plural: 'Swarms', slug: 'swarms', word: 'swarm', icon: 'swarm' },
  App: { plural: 'Apps', slug: 'apps', word: 'app', icon: 'app' },
  Build: { plural: 'Builds', slug: 'builds', word: 'build', icon: 'build' },
  Workflow: { plural: 'Workflows', slug: 'workflows', word: 'workflow', icon: 'workflow' },
  Blueprint: { plural: 'Blueprints', slug: 'blueprints', word: 'blueprint', icon: 'sync' },
  NotificationChannel: { plural: 'Notification channels', slug: 'settings/notifications', word: 'notification_channel', icon: 'alerter' },
  Sandbox: { plural: 'Sandboxes', slug: 'sandboxes', word: 'sandbox', icon: 'sandbox' },
};

/** The param every call on one resource names it by (`GetApp { app }`, `UpdateApp { app, config }`): its id or name. */
export const resourceKey = (type: string): string => {
  // a call names a resource by its type's word: the last word of a type of two (NotificationChannel: `channel`)
  const last = /[A-Z][a-z]+$/.exec(type)?.[0] ?? type;
  return last.charAt(0).toLowerCase() + last.slice(1);
};

export const PERMISSION_LEVELS = ['None', 'View', 'Operate', 'Manage'] as const;
export type PermissionLevel = (typeof PERMISSION_LEVELS)[number];
export const SPECIFIC_PERMISSIONS = ['Terminal', 'Attach', 'Inspect', 'Logs', 'Processes'] as const;
export type SpecificPermission = (typeof SPECIFIC_PERMISSIONS)[number];
/** Secrets are not a resource type: a grant on them names an environment and a path pattern (secret-paths.ts). */
export const SECRETS_TYPE = 'Secrets';

export const MAINTENANCE_SCHEDULE_TYPES = ['Daily', 'Weekly', 'OneTime'] as const;

export const SCHEDULE_FORMATS = ['English', 'Cron'] as const;
export type ScheduleFormat = (typeof SCHEDULE_FORMATS)[number];

export const TAG_COLORS = [
  'Slate',
  'Red',
  'Orange',
  'Amber',
  'Yellow',
  'Lime',
  'Green',
  'Emerald',
  'Teal',
  'Cyan',
  'Sky',
  'Blue',
  'Indigo',
  'Violet',
  'Purple',
  'Fuchsia',
  'Pink',
  'Rose',
] as const;
export type TagColor = (typeof TAG_COLORS)[number];

export const SEVERITY_LEVELS = ['Ok', 'Warning', 'Critical'] as const;
export type SeverityLevel = (typeof SEVERITY_LEVELS)[number];

export const compareSeverity = (a: SeverityLevel, b: SeverityLevel) => SEVERITY_LEVELS.indexOf(a) - SEVERITY_LEVELS.indexOf(b);

/** An empty type or severity filter accepts every value, as does a channel with no level filter. */
export function matchesAlertFilters(
  channel: { alert_types: readonly string[]; alert_levels?: readonly SeverityLevel[] },
  type: string,
  level: SeverityLevel,
) {
  return (
    (!channel.alert_types.length || channel.alert_types.includes(type)) &&
    (!channel.alert_levels?.length || channel.alert_levels.includes(level))
  );
}

export const versionString = (v: Version) => `${v.major}.${v.minor}.${v.patch}`;
export const versionIsNone = (v: Version) => v.major === 0 && v.minor === 0 && v.patch === 0;

/**
 * `fn(key)` at most once per key per `ms`: the first call for a key starts its timer, the calls after it
 * until then are dropped, and no more than `max` keys wait at once (a flood of distinct keys is dropped, not queued).
 */
export function coalesce<K>(ms: number, fn: (key: K) => void, max = 1000): (key: K) => void {
  const waiting = new Set<K>();
  return (key) => {
    if (waiting.has(key) || waiting.size >= max) return;
    waiting.add(key);
    const t = setTimeout(() => {
      waiting.delete(key);
      fn(key);
    }, ms);
    (t as { unref?: () => void }).unref?.();
  };
}
