/**
 * What calls answer, for the OpenAPI document's 200 responses (openapi.ts). Each entry is a TypeScript type over
 * Vigil's shared types (packages/shared/src: Update, ApiKey, ContainerListItem…) and the result types below, read into
 * JSON Schema by openapi.ts's type reader; every named type becomes a component (`#/components/schemas/<Name>`).
 *
 * Covered without an entry here, in openapi.ts: every execution (it answers the run that tracks its run) and the
 * generic calls of every resource type (List<Plural>, ListFull<Plural>, Get<Type>, Get<Type>ActionState,
 * Get<Plural>Summary, Create/Copy/Update/Rename/Delete<Type>).
 *
 * The remaining handlers have their return types inferred by scripts/api-results.mts. Use this file when a
 * shared type is more precise or a registration is dynamic. The registry tests check every name.
 */
import type { TailscaleStatus } from './tailscale.ts';
import type {
  LinkedIdentity,
  Permission,
  PermissionLevel,
  RegistryAccount,
  ResourceType,
  SystemLoadAverage,
  TwoStepStatusResult,
  UpgradeHow,
  User,
  UserTarget,
} from '@vigil/shared';

/** A user as the user reads answer it (users-admin.ts present()): the stored user, its colours left out, with what an admin's lists show. */
export interface UserResult extends User {
  has_password: boolean;
  /** how they can sign in: Local, Ldap, Oidc, Github, Google, Passkey */
  logins: string[];
  identities: LinkedIdentity[];
  /**
   * where they stand with two-step sign-in, whole: what they have, what a sign-in asks for after the first step today,
   * what the security policy asks of them, and what is missing (the one answer: shared `twoStepStatus`)
   */
  two_step: TwoStepStatusResult;
  /** the second steps they have: totp, passkey, security_key (`two_step.has`) */
  two_factor: string[];
  /** whether they have a second step that counts (the security policy says what does: any, or a stronger kind) */
  two_step_ok: boolean;
  /** the security policy asks them for two-step sign-in and they have none that counts: by when (ms) */
  two_step_due?: number;
  /** the service user CI jobs act as */
  ci_user?: boolean;
  groups: { id: string; name: string; everyone: boolean }[];
  /** the roles bound to the person themselves (their groups have their own) */
  roles: { id: string; name: string }[];
  /** what their roles let them do (audit.read…) */
  capabilities: string[];
  /** wrong sign-ins made the account wait until then (ms) */
  locked_until?: number;
  /** ms since epoch: the last sign-in, API key use, or update made */
  last_seen?: number;
}

/** A permission on a resource (users-admin.ts toPermission), with the resource's name (or the pattern, for a \regex\). */
interface PermissionResult extends Permission {
  resource_target: { type: ResourceType; id: string };
  resource_name?: string;
}

interface SecretPermissionResult {
  id: string;
  user_target: UserTarget;
  resource_target: { type: 'Secrets'; id: string };
  level: PermissionLevel;
  specific: 'Reveal'[];
}

export type DirectGrant = PermissionResult | SecretPermissionResult;

/** Core's facts for the app and API clients (servers.ts, GetCoreInfo). */
export interface CoreInfoResult {
  /** Private access via Tailscale Serve, visible to admins only */
  tailscale?: TailscaleStatus;
  title: string;
  logo_url: string;
  version: string;
  agent_image: string;
  /** Core's Ed25519 public key, which agents trust */
  public_key: string;
  fingerprint: string;
  webhook_base_url: string;
  public_url: string;
  everyone_views: boolean;
  read_only_ui: boolean;
  no_confirm_dialogs: boolean;
  admins_create_only: boolean;
  local_registration: boolean;
  password_min_length: number;
  monitoring_interval_s: number;
  resource_poll_interval_s: number;
  timezone: string;
  uptime_s: number;
  /** the names of the secrets Core's environment gives (VIGIL_SECRET_<NAME>), never their values */
  secrets: string[];
}

/** The existing read API encodes HTTPS as 0 or 1. Writes take a boolean. */
export interface GitAccountResult extends RegistryAccount {
  https: number;
}

/** One stored sample in a server's load history. */
export interface ServerHistoryPoint {
  ts: number;
  cpu_perc: number;
  load_average: SystemLoadAverage;
  mem_used_gb: number;
  mem_total_gb: number;
  mem_buff_cache_gb: number;
  disks: { mount: string; used_gb: number; total_gb: number }[];
  disk_read_bps: number;
  disk_write_bps: number;
  network_ingress_bps: number;
  network_egress_bps: number;
}

export interface AgentInformationResult {
  connected: boolean;
  kind?: 'local' | 'inbound' | 'outbound';
  since?: number;
  version?: string;
  public_key: string;
  fingerprint?: string;
  error?: string;
  lost_at?: number;
}

export interface AgentUpgradeResult {
  server: string;
  version?: string;
  newer?: string;
  crosses_major: boolean;
  how: UpgradeHow;
  by_hand?: string;
  windows: number;
  in_window?: boolean;
  may: boolean;
}

const terminalResult = '{ exit_code: number; output: string; truncated: boolean; terminal: string }';

/** Call name to the TypeScript type it answers. */
export const RESULTS: Record<string, string> = {
  // updates
  GetRun: 'Run',
  ListActivity: 'Run[]',
  ListRunning: '{ operation: string; run_id: string }[]',
  SetLastSeenActivity: '{ ok: true; last_activity_view: number }',
  // you, users, groups, permissions, API keys
  GetUser: 'UserResult',
  FindUser: 'UserResult',
  ListUsers: 'UserResult[]',
  CreateLocalUser: 'UserResult',
  ListUserGroups: 'UserGroup[]',
  GetUserGroup: 'UserGroup',
  ListRolesOfUserTarget: '{ id: string; name: string; description: string; capabilities: Capability[] }[]',
  ListPermissions: 'DirectGrant[]',
  ListGrantsOf: 'DirectGrant[]',
  GetPermission: 'PermissionLevelAndSpecifics',
  ListApiKeys: 'ApiKey[]',
  ListApiKeysForServiceUser: 'ApiKey[]',
  DeleteApiKey: '{ ok: true }',
  // provider accounts
  ListGitAccounts: 'GitAccountResult[]',
  GetGitAccount: 'GitAccountResult',
  ListRegistryAccounts: 'RegistryAccount[]',
  GetRegistryAccount: 'RegistryAccount',
  CreateGitAccount: '{ id: string }',
  CreateRegistryAccount: '{ id: string }',
  UpdateGitAccount: '{ ok: true }',
  UpdateRegistryAccount: '{ ok: true }',
  DeleteGitAccount: '{ ok: true }',
  DeleteRegistryAccount: '{ ok: true }',
  // Core
  GetVersion: '{ version: string }',
  GetCoreInfo: 'CoreInfoResult',
  GetAgentInformation: 'AgentInformationResult',
  GetAgentUpgrade: 'AgentUpgradeResult',
  // app and workflow editors
  ReadGitFile: '{ contents: string }',
  ResolveCiRepository: "{ repository: string; repository_id: string; owner_id: string; via: 'github_app' | 'api' }",
  ParseCompose: 'ComposeSummary',
  GetAppCompose: 'ComposeConfigResult',
  GetScriptReference: '{ reads: string[]; writes: string[]; executes: string[] }',
  PreviewSchedule: '{ cron: string; timezone: string; runs: number[] } | { error: string; runs: number[] }',
  // tags
  ListTags: 'Tag[]',
  GetTag: 'Tag | null',
  CreateTag: 'Tag',
  RenameTag: 'Tag',
  UpdateTagColor: 'Tag',
  DeleteTag: 'Tag',
  // alerts
  ListAlerts: 'AlertResult[]',
  GetAlert: 'AlertResult',
  ListAlertTypes: 'AlertType[]',
  // a server's Docker and system, as its agent reports them (protocol.ts AgentMethods)
  FindContainerOwner: '{ type: ResourceType; id: string; name: string } | null',
  CreateNetwork: 'Log',
  CreateVolume: 'Log',
  CountContainers: '{ total: number; running: number; stopped: number; unknown: number; unhealthy: number }',
  ListContainers: 'ContainerListItem[]',
  ListAllContainers: 'FleetContainer[]',
  ListAllContainerStats: 'FleetContainerStats[]',
  ListImages: 'ImageListItem[]',
  ListImageHistory: 'ImageHistoryItem[]',
  ListNetworks: 'NetworkListItem[]',
  ListVolumes: 'VolumeListItem[]',
  GetContainerStats: 'ContainerStats[]',
  GetServerStats: 'SystemStats',
  GetServerStatsHistory: 'ServerHistoryPoint[]',
  GetServerSystem: 'SystemInformation',
  ListServerProcesses: 'SystemProcess[]',
  GetDockerDiskUsage: 'Record<string, unknown>',
  // The agent passes through the installed microsandbox version's JSON. A null result is a failed inspect.
  InspectSandbox: 'Record<string, unknown> | unknown[] | string | number | boolean',
  ExecuteTerminal: terminalResult,
  ExecuteContainerExec: terminalResult,
  ExecuteAppExec: terminalResult,
  ExecuteSandboxExec: terminalResult,
};
