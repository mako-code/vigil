/**
 * Stored entities and what list views carry: the resource envelope, its live info and state, users and groups,
 * permissions, variables, tags, updates (the activity log), alerts, keys and accounts.
 */
import type { PermissionLevel, ResourceType, SeverityLevel, SpecificPermission, TagColor } from './common.ts';
import type { PermissionLevelAndSpecifics, ResourceTarget, Version } from './common-schema.ts';
import type { CiRunNote } from './ci-trust.ts';
import type { ConfigOf } from './resources.ts';
import type { SandboxState } from './sandbox.ts';

export interface Resource<T extends ResourceType = ResourceType> {
  id: string;
  type: T;
  name: string;
  description: string;
  /** a template is hidden from lists by default and offered when creating */
  template: boolean;
  /** tag ids */
  tags: string[];
  config: ConfigOf[T];
  info: InfoOf[T];
  /** the level every user has on this resource */
  base_permission: PermissionLevelAndSpecifics;
  created_at: number;
  updated_at: number;
}

// ------------------------------------------------------------------ states
export type ServerState = 'Ok' | 'NotOk' | 'Disabled';
export type SwarmState = 'Healthy' | 'Unhealthy' | 'Down' | 'Unknown';
export type AppState =
  'Deploying' | 'Running' | 'Paused' | 'Stopped' | 'Created' | 'Restarting' | 'Dead' | 'Removing' | 'Unhealthy' | 'Down' | 'Unknown';
export type BuildState = 'Building' | 'Ok' | 'Failed' | 'Unknown';
export type WorkflowState = 'Running' | 'Ok' | 'Failed' | 'Cancelled' | 'Unknown';
export type BlueprintState = 'Applying' | 'Pending' | 'Ok' | 'Failed' | 'Unknown';
export type NotificationChannelState = 'Enabled' | 'Disabled';

export type StateOf = {
  Server: ServerState;
  Swarm: SwarmState;
  App: AppState;
  Build: BuildState;
  Workflow: WorkflowState;
  Blueprint: BlueprintState;
  NotificationChannel: NotificationChannelState;
  Sandbox: SandboxState;
};

/**
 * A state in plain words, lower case, for a sentence ("It is not running (not deployed)"): every resource type's
 * states, Docker's container states and a run's. A state Vigil has no words for reads split at its capitals.
 */
const STATE_WORDS: Record<string, string> = {
  NotDeployed: 'not deployed',
  NotOk: 'unreachable',
  Ok: 'ok',
  NotRun: 'not run yet',
  Unknown: 'in an unknown state',
};
export function stateWords(state: unknown): string {
  const s = String(state ?? '').trim();
  if (!s) return 'in an unknown state';
  return (
    STATE_WORDS[s] ??
    s
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .replace(/_/g, ' ')
      .toLowerCase()
  );
}

// ------------------------------------------------------------------ info (written by Core, never by a person)
export interface FileContents {
  path: string;
  contents: string;
}
export interface AppServiceNames {
  service_name: string;
  container_name: string;
  image: string;
}
/** Core records the runner separately from the last editor. Key references are identifiers. */
export interface ResourceSaveInfo {
  created_by_admin?: boolean;
  saved_by?: string;
  saved_key?: string | null;
  last_saved_by?: string;
  last_saved_key?: string | null;
}
/** An app service's tag update, as the app's info keeps it. */
export interface AppTagUpdate {
  service: string;
  image: string;
  from: string;
  to: string;
  /** the rule it was found under (Vigil sets it only while that is still the service's rule) */
  rule?: string;
  /** where Vigil changes it: the app's compose text, or the variable that carries the tag */
  apply?: 'compose' | 'env';
  variable?: string;
  /** why Vigil cannot apply it (the person changes the tag where it is written) */
  why?: string;
  notes?: string;
}
/** What a moved app left where it was deployed before: on a server, or as a stack on a swarm (whose files are on a server). */
export interface AppLeftCopy {
  server_id?: string;
  swarm_id?: string;
  /** its compose project there; none once it was taken down */
  project?: string;
  /** the folder Vigil made for it there */
  dir?: string;
  /** the env file Vigil wrote in a folder that is not its own */
  env?: { dir: string; path: string };
}
export interface AppInfo extends ResourceSaveInfo {
  adopted_container?: string;
  deployed_version?: string;
  update_available?: boolean;
  update_waits_for_window?: boolean;
  update_held?: string;
  /** when the oldest update still open was first seen */
  first_seen_update?: number;
  /** when each service's newer image was first seen, and which one it is (its digest, tag or version) */
  update_seen?: Record<string, { at: number; what?: string }>;
  /** the image (or version) each service was rolled back from last: an auto update does not bring that one again */
  rolled_back_from?: Record<string, string>;
  /** every image, tag and version of each service an auto update does not bring again, that one with them */
  held_back?: Record<string, string[]>;
  next_window_at?: number;
  services_with_update?: string[];
  digest_services?: string[];
  tag_updates?: AppTagUpdate[];
  tag_errors?: Record<string, string>;
  check_errors?: Record<string, string>;
  release_notes?: Record<string, string>;
  scan_hold?: { key: string; until: number; run_id?: string };
  missing_files?: string[];
  deployed_project_name?: string;
  /** the folder its first deploy used on the server (apps/<slug>): a rename keeps it, so nothing is left behind */
  deployed_dir?: string;
  /** what it left on the servers and swarms it ran on before it was moved */
  left_on?: AppLeftCopy[];
  /** when what it runs was last changed (its config, or a file of it), and the change its last deploy ran (-1: another) */
  changed_at?: number;
  deployed_change?: number;
  /** a digest of the settings its last deploy applied (kept since 1.1.4) */
  deployed_settings?: string;
  deployed_commit?: string;
  deployed_commit_message?: string;
  deployed_files?: FileContents[];
  deployed_services?: AppServiceNames[];
  deployed_config?: string;
  latest_services?: AppServiceNames[];
  repo_files?: FileContents[];
  repo_errors?: FileContents[];
  latest_commit?: string;
  latest_commit_message?: string;
  last_deployed_at?: number;
  /**
   * Tracked additional env files and config files (config_files) at the last deploy and as they are now: path →
   * sha256 of the contents, null when the file was not there. Digests only, so a config file's credentials never
   * land in Core. A deploy with only_if_changed compares them (the watched files).
   */
  deployed_file_digests?: Record<string, string | null>;
  latest_file_digests?: Record<string, string | null>;
}
export interface BuildInfo extends ResourceSaveInfo {
  checkout_key?: string;
  built_tags?: string[];
  built_version?: Version;
  refreshed_at?: number;
  last_built_at?: number;
  built_commit?: string;
  built_commit_message?: string;
  built_files?: string;
  remote_path?: string;
  repo_files?: string;
  repo_error?: string;
  latest_commit?: string;
  latest_commit_message?: string;
}
export interface BlueprintInfo extends ResourceSaveInfo {
  walked?: string[];
  last_synced_at?: number;
  last_applied_commit?: string;
  last_applied_message?: string;
  repo_files?: FileContents[];
  repo_errors?: FileContents[];
  pending_commit?: string;
  pending_commit_message?: string;
  pending_deploy?: { to_deploy: number; log: string };
  plan_error?: string;
  /** the plan: what ApplyBlueprint would do */
  resource_changes?: SyncDiff[];
  secret_changes?: SyncDiff[];
  group_changes?: SyncDiff[];
  /** what the files declare of kinds the sync does not manage (include_* off): never applied, said on its Pending */
  unmanaged?: { resources?: number; secrets?: number; user_groups?: number };
  /** what is wrong in the files or set aside, at file:line:col (coded messages, `err.sync.*`) */
  problems?: { level: 'error' | 'warning'; file: string; line?: number; col?: number; code: string; params: Record<string, unknown> }[];
}
export interface SyncDiff {
  target: ResourceTarget | { type: 'Secret' | 'UserGroup' | 'Role'; id: string };
  name: string;
  kind: 'Create' | 'Update' | 'Delete';
  /** a readable diff (unified, of the YAML documents) */
  log: string;
  /** Vigil: the document as it stands now (Update, Delete) and as declared (Create, Update), for a side-by-side diff */
  current?: string;
  proposed?: string;
  /** Vigil: what changes, in words ("description", "config.environment") */
  changes?: string[];
  /** where a file declares it (Create, Update) */
  file?: string;
  line?: number;
  col?: number;
}
export interface ServerInfo extends ResourceSaveInfo {
  docker?: boolean;
  images_scanned_at?: number;
  address_by_admin?: boolean;
  key_bound_by_admin?: boolean;
  public_key_previous?: string | null;
  /** agent version as last seen */
  version?: string;
  /** how the agent is connected */
  connection?: 'inbound' | 'outbound' | 'local';
  last_seen?: number;
  public_key_seen?: string;
  /** the ID of its Docker engine, and of the swarm it manages: two records with the same one are one machine (one swarm) */
  engine_id?: string;
  cluster_id?: string;
}
export type EmptyInfo = ResourceSaveInfo;
/** What Core keeps of a sandbox's last deploy: the name and server it was made with, until it is made again. */
export interface SandboxInfo extends ResourceSaveInfo {
  deployed_name?: string;
  deployed_server_id?: string;
  deployed_image?: string;
  last_deployed_at?: number;
  /** a stop Vigil asked for (Stop, Destroy, a redeploy), so the alert stays quiet */
  stop_expected_at?: number;
}

export type InfoOf = {
  Server: ServerInfo;
  Swarm: EmptyInfo;
  App: AppInfo;
  Build: BuildInfo;
  Workflow: ResourceSaveInfo & { last_run_at?: number; next_run?: number; schedule_error?: string };
  Blueprint: BlueprintInfo;
  NotificationChannel: ResourceSaveInfo & {
    last_delivery_ts?: number;
    last_delivery_ok?: boolean;
    last_delivery_error?: string | null;
  };
  Sandbox: SandboxInfo;
};

/** A row in a resource list: the envelope without the full config, with the live state and a few facts. */
export interface ResourceListItem<T extends ResourceType = ResourceType> {
  id: string;
  type: T;
  name: string;
  description: string;
  template: boolean;
  tags: string[];
  /** The reader's level on this resource in list responses. */
  permission_level?: PermissionLevel;
  /** Server lists only. Whether this reader may open a terminal. */
  can_terminal?: boolean;
  /** Server and Swarm lists only. Whether this reader may attach a workload here. */
  can_attach?: boolean;
  state: StateOf[T];
  /** type-specific facts for tables and cards (server name, image, repo, last run…) */
  info: Record<string, unknown>;
  updated_at: number;
}

// ------------------------------------------------------------------ users
/** How a WebAuthn credential was added: a passkey (signs in on its own) or a security key (a second step). */
export type CredentialKind = 'passkey' | 'security_key';
/** Whether a credential stays on the device that made it, as the authenticator reported at registration. */
export type CredentialBinding = 'singleDevice' | 'multiDevice';

export interface User {
  id: string;
  username: string;
  email?: string;
  avatar?: string;
  display_name?: string;
  ldap_dn?: string;
  /** when the directory last refused them (ms), and why */
  directory_refused?: number;
  directory_refused_why?: string;
  enabled: boolean;
  super_admin: boolean;
  admin: boolean;
  may_create_servers: boolean;
  may_create_builds: boolean;
  /**
   * Vigil: what the roles bound to this person and their groups let them do beside permissions (`audit.read`,
   * `secrets.environments.manage`). Worked out when the person is read, never stored on them; admins have every one.
   */
  capabilities?: string[];
  /** Vigil: when and why the account was deactivated (DeactivateUser); unset on an account that is in use */
  deactivated_at?: number;
  deactivated_reason?: string;
  /** Vigil: `scim:<connection id>` on an account a provisioning connection manages */
  managed_by?: string;
  /** "Local" | "Ldap" | "Service" | "sso:<provider id>" (made by a first sign-in through that provider) */
  primary_login: string;
  linked_logins: Record<string, { id: string; linked_at: number }>;
  service_user: boolean;
  service_description?: string;
  /** Vigil: the service user CI jobs act as with their own identity (Settings › CI trust); ListUsers marks it */
  ci_user?: boolean;
  /** Vigil: made by a first sign-in through a provider and waiting for an admin to approve it (sign-in.ts) */
  pending_approval?: { provider: string; at: number };
  /** Vigil: a password Core made (the first admin's, on a fresh install): the next sign-in chooses a new one first */
  must_change_password?: boolean;
  totp_enabled: boolean;
  /**
   * The account's WebAuthn credentials: its passkeys and its security keys. `kind` is how it was added (a row from
   * before kinds were kept has none: a passkey). `device_type` says whether the credential is bound to the one device
   * that made it (`singleDevice`: a hardware key, a platform key that does not sync) or may be copied to others
   * (`multiDevice`: a synced passkey), as the authenticator said when it was added; unknown for a row from before.
   */
  passkeys: { id: string; name: string; created_at: number; kind?: CredentialKind; device_type?: CredentialBinding; backed_up?: boolean }[];
  last_activity_view: number;
  recents: Partial<Record<ResourceType, string[]>>;
  /** Vigil: every type's recently viewed, newest first, with when each was opened (ts 0: opened before times were kept) */
  recently_viewed?: { type: ResourceType; id: string; ts: number }[];
  /** base permissions per resource type */
  all: Partial<Record<ResourceType, PermissionLevelAndSpecifics>>;
  /** Vigil: the colours this person wears, kept by SetUserAppearance so they follow the person to any browser */
  appearance?: UserAppearance;
  /** Vigil: the language this person chose for the UI ('en' | 'de', SetUserLanguage); none follows the browser */
  language?: 'en' | 'de';
  created_at: number;
  updated_at: number;
  /** set only on a request signed in with an API key (never stored) */
  key_scope?: KeyScope;
  /**
   * set only on a request (never stored): this admin's request came from outside the policy's admin networks, so it
   * is no admin's for this request (`admin` and `super_admin` are false on it)
   */
  admin_outside_network?: boolean;
  /** set only on a request (never stored): the session may only enrol a second factor ('enroll_two_step') */
  restricted?: string;
}
/**
 * The colours a person wears (Your account › Appearance): `scheme` is the colour pair's id ("current", "jade"), and
 * `at` when it last changed (the newer of a browser's copy and Core's wins).
 */
export interface UserAppearance {
  scheme: string;
  at: number;
}
export interface UserGroup {
  id: string;
  name: string;
  everyone: boolean;
  users: string[];
  all: Partial<Record<ResourceType, PermissionLevelAndSpecifics>>;
  updated_at: number;
}
export type UserTarget = { type: 'User' | 'UserGroup'; id: string };
export interface Permission {
  id: string;
  user_target: UserTarget;
  resource_target: ResourceTarget;
  level: PermissionLevel;
  specific: SpecificPermission[];
}
/**
 * What an API key may do, chosen when it is made and never widened. Its access caps the
 * person's level on every target (the lower of the two wins); below Manage it makes no changes, calls nothing that is
 * an admin's, and never sees a secret as typed.
 */
export const KEY_ACCESS = ['View', 'Operate', 'Manage'] as const;
export type KeyAccess = (typeof KEY_ACCESS)[number];
export const KEY_ACCESS_WORD: Record<KeyAccess, string> = { View: 'View only', Operate: 'View and operate', Manage: 'Manage' };
/** Where a key reaches: everywhere (no lists), or only these resources and whatever wears one of these tags (tag ids). */
export interface KeyWhere {
  resources?: { type: ResourceType; id: string }[];
  tags?: string[];
}
export interface ApiKey {
  key: string;
  user_id: string;
  name: string;
  created_at: number;
  /** 0 never */
  expires: number;
  /** The list returns null before the first use. */
  last_used_at?: number | null;
  /** Manage when left out */
  access: KeyAccess;
  /** empty: every resource its person reaches */
  where: KeyWhere;
  /** `environment:path` patterns whose values it may read as typed (none: it reveals nothing) */
  reveal_paths?: string[];
  /** Vigil: the networks a request with this key may come from (CIDR ranges); empty: anywhere */
  allowed_cidrs: string[];
  /** Vigil: when the key was turned off (its account was deactivated, or it went unused past the policy's limit) and why */
  disabled_at?: number;
  disabled_reason?: string;
}
/**
 * The key a request was signed in with, on the User object Core makes for it (`userFromApiKey`): permissions.ts caps
 * and filters by it, api.ts refuses calls beyond its access, the run it makes names it. `person_admin` is the
 * person's own admin flag (the object's own `admin` is false below Manage, so every admin-only check refuses it).
 */
export interface KeyScope {
  key: string;
  name: string;
  access: KeyAccess;
  where: KeyWhere;
  person_admin: boolean;
  /** `environment:path` patterns whose values this key may read as typed, with no secrets password (RevealSecret) */
  reveal_paths?: string[];
  /**
   * Set when this is no stored key but a CI job's 15-minute credential (`key` is `ci:<session id>`): the job and the
   * rule it was given under. Such a credential is the rule's grant and nothing of a person's: only the apps in `where`,
   * at `access`, and only the calls a CI job makes (core api.ts `CI_CALLS`).
   */
  ci?: CiRunNote & { rule_id: string; value_names: string[]; store: { environment: string; path: string } | null };
}
export interface Tag {
  id: string;
  name: string;
  owner: string;
  color: TagColor;
}
export interface GitAccount {
  id: string;
  domain: string;
  https: boolean;
  username: string;
  /** never sent to the browser; "********" when set */
  token: string;
}
export interface RegistryAccount {
  id: string;
  domain: string;
  username: string;
  token: string;
}
export interface OnboardingKey {
  /** the key's public id, shown in lists */
  id: string;
  name: string;
  enabled: boolean;
  /** 0 never */
  expires: number;
  onboarded: string[];
  created_at: number;
  tags: string[];
  /** may replace an existing server's expected public key */
  privileged: boolean;
  /** new servers copy this server's config */
  copy_settings_of: string;
}

// ------------------------------------------------------------------ updates (the activity log)
export type RunStatus = 'Queued' | 'InProgress' | 'Complete';
export interface Log {
  stage: string;
  command: string;
  stdout: string;
  stderr: string;
  success: boolean;
  start_ts: number;
  end_ts: number;
  /** a failed step whose words are Core's own: their code and values (`@vigil/shared/i18n/core`), so the UI says them in the reader's language */
  code?: string;
  params?: Record<string, unknown>;
  /** a workflow run's log: the step it belongs to ("2", or "3.1" in a parallel group) */
  step?: string;
  /** how much of its start was left out of stdout and stderr (characters): only the last few MB of each are kept */
  cut?: { out?: number; err?: number };
}
export interface Run {
  id: string;
  /** the execution or write that made it: "DeployApp", "UpdateServer"… */
  operation: string;
  start_ts: number;
  end_ts?: number;
  success: boolean;
  status: RunStatus;
  /** someone cancelled it: a run of its own kind, not a failure (success is false; nothing alerts) */
  cancelled?: boolean;
  /** user id, or "System" for schedules, webhooks, polls */
  operator: string;
  operator_name?: string;
  /** how it was asked for, when not the UI or the HTTP API: 'mcp' (an AI client through Core's MCP server, as its key's user) */
  via?: 'mcp';
  /** the API key it was made with, by name, when one was */
  key_name?: string;
  target: ResourceTarget;
  target_name?: string;
  logs: Log[];
  version?: Version;
  commit_hash?: string;
  /** a build's image, in bytes, as the builder had it once it was built */
  image_size?: number;
  other_data?: string;
  /** the approval request this run carries out, and who approved it (a protected app) */
  approval_request?: string;
  approved_by?: { id: string; username: string }[];
  /** the break-glass window it went through without an approval in */
  break_glass?: string;
  /** the CI job that asked for it with its own identity (a CI trust rule): the repository, the workflow, the run */
  ci?: CiRunNote;
  prev_yaml?: string;
  current_yaml?: string;
}

// ------------------------------------------------------------------ alerts
/**
 * An alert's words in each language Vigil speaks (ListAlerts, GetAlert): Core keeps an alert as its type and data and
 * words it on every read, so a reader sees it in their own language, whatever language Core or its alerters speak.
 */
export type AlertWords = Record<'en' | 'de', { title: string; body?: string; detail?: string }>;
export interface Alert {
  id: string;
  ts: number;
  resolved: boolean;
  resolved_ts?: number;
  level: SeverityLevel;
  target: ResourceTarget;
  target_name?: string;
  /** the alert type: ServerCpu, ContainerStateChange… */
  type: AlertType;
  data: Record<string, unknown>;
}
/** Alerts returned by Core and live updates to open alerts include a translation in each supported language. */
export interface AlertResult extends Alert {
  title: string;
  body?: string;
  detail?: string;
  link?: string;
  words: AlertWords;
}

export const ALERT_TYPES = [
  'Test',
  'SwarmUnhealthy',
  'ServerUnreachable',
  'ServerCpu',
  'ServerMem',
  'ServerDisk',
  'ServerVersionMismatch',
  'ContainerStateChange',
  'AppStateChange',
  // deploy safety: a failed deploy (open until the next good one), a failing check, a certificate near its end
  'AppDeployFailed',
  'CheckFailing',
  'CertificateExpiring',
  'AppImageUpdateAvailable',
  'AppAutoUpdated',
  'BuildMachineLeftRunning',
  'BlueprintChangesPending',
  'BuildFailed',
  'WorkflowFailed',
  'ScheduleRun',
  'Custom',
  // a sandbox stopped or crashed without being asked to
  'SandboxStopped',
  // a scheduled (or any) scan of an image a server runs found fixable vulnerabilities at or above its severity
  'ImageVulnerabilities',
  // an update (or, by the policy, any deploy) was not applied: a scan of the new image broke the vulnerability policy
  'ImageUpdateBlocked',
  // a volume backup failed (open until the next good backup of that volume)
  'VolumeBackupFailed',
  // a restore cleared a volume and did not fill it (open until a restore of that volume is through)
  'VolumeRestoreIncomplete',
  // the secrets password was given wrong several times (an unlock, a change, a recovery key)
  'SecretsPasswordFailures',
  // a first sign-in through a provider made an account that waits for an admin (open until approved or denied)
  'AccountWaitingForApproval',
  // a deploy's scan of an app's repo found secrets written out in it (open until a later scan finds none)
  'SecretInRepository',
  // an audit log sink has not taken events for a while (open until it takes them again)
  'AuditForwardingFailing',
  // a secret an app was deployed with has another value now (open until its next deploy)
  'SecretsChangedSinceDeploy',
  // Core runs an older version than the newest it was upgraded to from the app (an old image started again, often by
  // `docker compose up` with a file that still names it); open until it runs that version again
  'CoreDowngraded',
  // an account waits after too many wrong sign-ins (the security policy's lockout, when it tells admins)
  'AccountLocked',
  // the super admin handed the role to someone else
  'SuperAdminTransferred',
  // Core started on a restored database: who restored it, and from when the backup is
  'CoreDatabaseRestored',
  // approvals: an admin opened a break-glass window, so their actions go through without approval (open until it ends)
  'BreakGlass',
  // approvals: a request waits for a decision (open until it is decided, withdrawn or closes); only the people who may
  // decide it see it in Vigil, and it goes to notification channels like any alert (names and counts, never a value)
  'ApprovalRequested',
] as const;
export type AlertType = (typeof ALERT_TYPES)[number];

/** Recorded already resolved: they happen, they do not stay open. */
export const EVENT_ALERT_TYPES: ReadonlySet<AlertType> = new Set([
  'Test',
  'ContainerStateChange',
  'AppStateChange',
  'AppImageUpdateAvailable',
  'AppAutoUpdated',
  'BuildFailed',
  'WorkflowFailed',
  'ScheduleRun',
  'Custom',
  'SandboxStopped',
  'SecretsPasswordFailures',
  'AccountLocked',
  'SuperAdminTransferred',
  'CoreDatabaseRestored',
]);

// ------------------------------------------------------------------ terminals
export type TerminalTargetType = 'Server' | 'Container' | 'App' | 'Sandbox';

/** One schedule of a workflow (its place in the workflow's `schedules`), as the Schedules view lists it. */
export interface Schedule {
  target: { type: 'Workflow'; id: string };
  /** the workflow's name */
  name: string;
  description?: string;
  /** its place in the workflow's schedules */
  index: number;
  format: 'English' | 'Cron';
  schedule: string;
  /** the schedule and the workflow's schedules are both on */
  enabled: boolean;
  timezone: string;
  cron?: string;
  last_run_at?: number;
  next_run?: number;
  schedule_error?: string;
  tags: string[];
}

export interface CoreInfo {
  title: string;
  version: string;
  /** Core's Ed25519 public key, given to agents that should trust it */
  public_key: string;
  webhook_base_url: string;
  everyone_views: boolean;
  read_only_ui: boolean;
  no_confirm_dialogs: boolean;
  admins_create_only: boolean;
  github_webhook_base_url: string;
  monitoring_interval_s: number;
  resource_poll_interval_s: number;
  auth: { local: boolean; registration: boolean };
  timezone: string;
  uptime_s: number;
}
