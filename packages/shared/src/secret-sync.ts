/**
 * Secret syncs: a folder of an environment in Vigil's secret manager pushed to GitHub Actions secrets, of a
 * repository or of one of its environments, through the GitHub App. GitHub never gives a value back, so what GitHub
 * holds is judged by what Vigil pushed (a keyed digest of each value and when) and by each secret's `updated_at`.
 */
import { z } from 'zod';

/** a name GitHub takes for an Actions secret: letters, digits and underscores, not starting with a digit or GITHUB_ */
export const GITHUB_SECRET_NAME = /^(?!GITHUB_)[A-Z_][A-Z0-9_]{0,254}$/;
export const githubSecretNameOk = (name: string) => GITHUB_SECRET_NAME.test(name);
export const SYNC_NAME = /^[\w .-]{1,64}$/;

export const SecretSyncConfigSchema = z.object({
  description: z.string().max(500).default(''),
  enabled: z.boolean().default(true),
  /** what is pushed: an environment's values of one folder (`recursive`: and the folders under it) */
  source: z.object({
    environment: z.string().trim().min(1).max(64),
    path: z.string().trim().min(1).max(300).default('/'),
    recursive: z.boolean().default(false),
  }),
  /** where to: a repository's Actions secrets, or (with `environment`) the secrets of one of its environments */
  /**
   * `repository_id`: the repository's id on GitHub, kept by Core when the sync is saved (never taken from a caller).
   * A push goes to that repository and no other: one renamed away and made again under the name is another's
   */
  dest: z.object({
    repository: z
      .string()
      .trim()
      .regex(/^[\w.-]+\/[\w.-]+$/),
    repository_id: z.string().trim().max(40).regex(/^\d*$/).default(''),
    environment: z.string().trim().max(255).default(''),
  }),
  /** a prefix before every name; other names for some (`{ DB_URL: DATABASE_URL }`); names left out */
  prefix: z
    .string()
    .trim()
    .max(60)
    .regex(/^[A-Za-z0-9_]*$/)
    .default(''),
  rename: z.record(z.string().max(120), z.string().trim().min(1).max(255)).default({}),
  exclude: z.array(z.string().trim().min(1).max(120)).max(200).default([]),
  /** remove from GitHub the names Vigil pushed before and no longer has (never one it did not push) */
  prune: z.boolean().default(false),
});
export type SecretSyncConfig = z.infer<typeof SecretSyncConfigSchema>;

/**
 * Where one name stands:
 *   new        Vigil has it, it was never pushed
 *   changed    its value in Vigil is another than the one pushed
 *   missing    it was pushed, and GitHub no longer has it
 *   drifted    it was pushed, and someone changed it on GitHub since
 *   in_sync    what was pushed is what Vigil has, and GitHub was not touched since
 *   removed    it was pushed, and Vigil no longer has it (`prune` removes it from GitHub)
 *   unmanaged  GitHub has it, Vigil never pushed it (shown; never changed, never removed)
 *   unusable   Vigil has it, and GitHub takes no secret of that name (rename it in the sync)
 *   clash      another secret in Vigil gives the same name on GitHub (`clashes_with`): none of them is pushed
 *   covered    a secret of the same name in a nearer folder (`clashes_with`) is pushed in its place
 */
export const SYNC_ITEM_STATES = [
  'new',
  'changed',
  'missing',
  'drifted',
  'in_sync',
  'removed',
  'unmanaged',
  'unusable',
  'clash',
  'covered',
] as const;
export type SyncItemState = (typeof SYNC_ITEM_STATES)[number];
export interface SecretSyncItem {
  /** the name on GitHub */
  name: string;
  /** the secret in Vigil, as `/folder/NAME` ('' for an unmanaged one) */
  source: string;
  state: SyncItemState;
  pushed_at: number | null;
  /** when GitHub last saw it change (its `updated_at`), when known */
  remote_updated_at: string;
  /** clash: the other secrets that give the same name, as `/folder/NAME`; covered: the one pushed in its place */
  clashes_with?: string[];
  /** new: a secret of that name is on GitHub already, not from Vigil (a push replaces it) */
  replaces?: boolean;
}
export interface SecretSync extends SecretSyncConfig {
  id: string;
  name: string;
  created_by: string;
  created_at: number;
  updated_at: number;
  last_push_at: number | null;
  last_push_by: string;
  last_run: string;
  last_error: string;
  /** when GitHub was last asked what it holds, and what stopped that */
  checked_at: number | null;
  check_error: string;
  /** names a push would write or remove now */
  pending: number;
  /** names GitHub holds otherwise than Vigil pushed them: missing or drifted */
  drift: number;
  /** who can read these values once pushed: said when the sync is made */
  source_protected: boolean;
}
export interface SecretSyncDetail extends SecretSync {
  items: SecretSyncItem[];
  /**
   * What a push would do now, as one word (a digest of every name that waits, where it stands and which value it
   * would send; never a value). ApplySecretSync with it pushes only if that is still so.
   */
  plan: string;
}
/** What the GitHub App needs for a sync, and whether it has it. */
export interface SecretSyncAccess {
  /** the permissions a sync of this kind asks the app for */
  needed: Record<string, string>;
  /** those the installation that covers the repository has not granted ('' when none covers it: `covered` is false) */
  missing: string[];
  covered: boolean;
  /** where the app's permissions are changed on GitHub */
  settings_url: string;
}

/** The permissions a sync asks the GitHub App for: repository secrets, or (an environment's) Environments. Nothing else, and only while a sync is on. */
export const secretSyncPermissions = (dest: { environment: string }): Record<string, string> =>
  dest.environment ? { environments: 'write' } : { secrets: 'write' };

/** A Vigil name as it is called on GitHub by a sync: renamed or prefixed, in capitals. */
export function githubNameFor(c: Pick<SecretSyncConfig, 'prefix' | 'rename'>, name: string): string {
  return (c.rename[name] ?? `${c.prefix}${name}`).toUpperCase();
}
