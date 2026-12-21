/** Config building blocks. Keep runtime validation out of consumers that only need names, colors or permissions. */
import { z } from 'zod';
import { MAINTENANCE_SCHEDULE_TYPES, PERMISSION_LEVELS, RESOURCE_TYPES, SPECIFIC_PERMISSIONS } from './common.ts';

export const ResourceTypeSchema = z.enum(RESOURCE_TYPES);

export const TargetTypeSchema = z.enum([...RESOURCE_TYPES, 'System']);
export type TargetType = z.infer<typeof TargetTypeSchema>;
export const ResourceTargetSchema = z.object({ type: TargetTypeSchema, id: z.string() });
export type ResourceTarget = z.infer<typeof ResourceTargetSchema>;

export const PermissionLevelSchema = z.enum(PERMISSION_LEVELS);

export const SpecificPermissionSchema = z.enum(SPECIFIC_PERMISSIONS);

export const PermissionLevelAndSpecificsSchema = z.object({
  level: PermissionLevelSchema.default('None'),
  specific: z.array(SpecificPermissionSchema).default([]),
});
export type PermissionLevelAndSpecifics = z.infer<typeof PermissionLevelAndSpecificsSchema>;

export const SystemCommandSchema = z.object({
  /** working directory, relative to the run directory or absolute */
  path: z.string().default(''),
  /** multi-line; comment lines (#) are dropped and the rest joined with && unless shell_mode */
  command: z.string().default(''),
  /** run the whole text as one shell script instead of joining lines with && */
  shell_mode: z.boolean().default(false),
});
export type SystemCommand = z.infer<typeof SystemCommandSchema>;

export const MaintenanceWindowSchema = z.object({
  name: z.string().default(''),
  description: z.string().default(''),
  schedule_type: z.enum(MAINTENANCE_SCHEDULE_TYPES).default('Daily'),
  /** for Weekly: Monday..Sunday */
  day_of_week: z.string().default('Monday'),
  /** for OneTime: YYYY-MM-DD */
  date: z.string().default(''),
  hour: z.number().int().min(0).max(23).default(0),
  minute: z.number().int().min(0).max(59).default(0),
  duration_minutes: z.number().int().min(1).default(60),
  /** IANA zone; empty is Core's own */
  timezone: z.string().default(''),
  enabled: z.boolean().default(true),
});
export type MaintenanceWindow = z.infer<typeof MaintenanceWindowSchema>;

/** semver-ish build version */
export const VersionSchema = z.object({
  major: z.number().int().min(0).default(0),
  minor: z.number().int().min(0).default(0),
  patch: z.number().int().min(0).default(0),
});
export type Version = z.infer<typeof VersionSchema>;

/** a git source, part of what uses it: apps, builds, blueprints (and a workflow's checkout step) */
export const gitFields = {
  git_provider: z.string().default('github.com'),
  git_https: z.boolean().default(true),
  /** username of a git provider account, for private repos */
  git_account: z.string().default(''),
  /** owner/name */
  repo: z.string().default(''),
  branch: z.string().default('main'),
  /** pin a commit hash; empty follows the branch */
  commit: z.string().default(''),
  webhook_enabled: z.boolean().default(true),
  /** overrides the core webhook secret when set */
  webhook_secret: z.string().default(''),
};
