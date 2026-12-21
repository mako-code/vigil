/**
 * Approvals and break-glass: what Core, the browser and the CLI agree on.
 *
 * An app with an approval policy is protected: what the policy covers (a deploy, a destroy, a config change) starts
 * nothing by itself, it makes a request that someone else decides. A protected secret environment's changes wait the
 * same way. An admin in an emergency opens a break-glass window with a reason, proven with their password again, and
 * their own actions go through until it ends: loudly.
 */

export const APPROVAL_TARGET_TYPES = ['App', 'SecretEnvironment'] as const;
export type ApprovalTargetType = (typeof APPROVAL_TARGET_TYPES)[number];
export interface ApprovalTarget {
  type: ApprovalTargetType;
  id: string;
}

/** What a policy on an app can cover. A secret environment's policy covers its changes, always. */
export const APPROVAL_COVERS = ['deploy', 'destroy', 'config'] as const;
export type ApprovalCover = (typeof APPROVAL_COVERS)[number];
export const APPROVAL_COVERS_DEFAULT: ApprovalCover[] = ['deploy', 'destroy'];

/**
 * The calls on an app that need an approval, by what a policy covers. Executions are held as their run would start;
 * the writes as they would be stored. Nothing else puts something new on an app, or takes it away.
 */
export const APPROVAL_CALLS: Record<string, ApprovalCover> = {
  DeployApp: 'deploy',
  RollbackApp: 'deploy',
  // a one-off run of a service runs the files as they are now, deployed or not
  RunAppService: 'deploy',
  DestroyApp: 'destroy',
  DeleteApp: 'destroy',
  UpdateApp: 'config',
  RenameApp: 'config',
  WriteAppFile: 'config',
};

/** Changes that can weaken an existing approval policy. */
export const PROTECTION_CALLS = [
  'SetApprovalPolicy',
  'DeleteApprovalPolicy',
  'UpdateSecretEnvironment',
  'DeleteSecretEnvironment',
] as const;

/** how a request came to be: a person asked, or something that runs unattended did */
export const APPROVAL_ORIGINS = ['manual', 'workflow', 'webhook', 'ci', 'schedule', 'auto_update', 'blueprint'] as const;
export type ApprovalOrigin = (typeof APPROVAL_ORIGINS)[number];

export const APPROVAL_REQUIRED_MAX = 5;
export const APPROVAL_EXPIRES_DEFAULT_HOURS = 24;
export const APPROVAL_EXPIRES_MAX_HOURS = 168;
export const BREAK_GLASS_MAX_MINUTES = 60;
export const BREAK_GLASS_DEFAULT_MINUTES = 30;
export const BREAK_GLASS_REASON_MIN = 10;
export const BREAK_GLASS_REASON_MAX = 500;

export interface ApprovalPolicy {
  id: string;
  target: ApprovalTarget;
  target_name: string;
  /** the Vigil groups whose members decide; none: whoever holds Manage on the app (a secret environment: the admins) */
  approver_groups: { id: string; name: string }[];
  /** how many of them must approve */
  required: number;
  /** an app: what needs an approval */
  covers: ApprovalCover[];
  /** a request nobody decided closes after this long */
  expires_hours: number;
  updated_at: number;
  updated_by: string;
}

/**
 * pending: waits for its approvals. approved: it had them, and its run started (or its change was made).
 * rejected: an approver turned it down. withdrawn: whoever asked took it back, or could no longer ask.
 * expired: nobody decided in time. stale: what it asked about changed under it, so it must be asked for again.
 */
export const APPROVAL_STATUSES = ['pending', 'approved', 'rejected', 'withdrawn', 'expired', 'stale'] as const;
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number];
/**
 * deploy, destroy and config are an app's; secret_change a secret environment's; protection is a change that weakens
 * what protects either (its policy removed or weakened, an environment unprotected): decided under the policy in force
 */
export type ApprovalKind = ApprovalCover | 'secret_change' | 'protection';

export interface ApprovalDecision {
  user_id: string;
  username: string;
  decision: 'approve' | 'reject';
  ts: number;
  comment: string;
}

/** Why this caller may not decide a request (a message key ends with it); '' when they may. */
export type ApprovalBar = '' | 'closed' | 'own' | 'service' | 'not_approver' | 'no_permission' | 'decided' | 'limited_key' | 'changed';

export interface ApprovalRequest {
  id: string;
  kind: ApprovalKind;
  status: ApprovalStatus;
  target: ApprovalTarget;
  target_name: string;
  /** the call it stands for (DeployApp, UpdateApp, SetApprovalPolicy…); '' for a secret change */
  operation: string;
  origin: ApprovalOrigin;
  summary: string;
  comment: string;
  requested_by: string;
  requested_by_name: string;
  requested_at: number;
  expires_at: number;
  required: number;
  approver_groups: { id: string; name: string }[];
  decisions: ApprovalDecision[];
  /** approvals that count now (an approver who left the group or the company no longer does) */
  approvals: number;
  /** what the approval is on: a keyed digest of the app's config and the call's params, or the secret change's draft digest */
  digest: string;
  /** the app's config, or the secret change's ground, is no longer what was asked about */
  changed: boolean;
  /** the run it started, once approved */
  run_id: string | null;
  closed_at: number | null;
  closed_reason: string;
  /** the secret change it stands for */
  change_id: string | null;
  may_decide: boolean;
  why_not: ApprovalBar;
  may_withdraw: boolean;
}

/** One line of a secret change, as an approver sees it: the name and what happens to it, never a value. */
export interface ApprovalSecretLine {
  key: string;
  kind: 'set' | 'remove';
  /** 'new' when the name has no value yet, 'changed' when the value differs */
  change: 'new' | 'changed' | 'removed';
  prev_version: number;
  target_name?: string;
}

export interface ApprovalRequestDetail extends ApprovalRequest {
  /** an app's request: the call's params as they will be run (a config change's are in the two configs instead) */
  params?: Record<string, unknown>;
  /**
   * An app's request, as YAML with secrets masked and never interpolated. A deploy or a destroy: `before` is the config
   * last deployed, `after` the config asked about. A config change: `before` is the config asked about, `after` the
   * config as the change makes it. A change of the protection: the protection in force when it was asked for, and as
   * the request leaves it (`current`: as it is now, when that is another).
   */
  before?: string;
  after?: string;
  /** the config as it is now, when it is no longer what was asked about */
  current?: string;
  last_deployed_at?: number;
  /** a file written into the app's folder or repository: its path and both texts */
  file?: { path: string; before: string; after: string };
  /** a secret change: its lines */
  lines?: ApprovalSecretLine[];
  env?: string;
}

/** What a call answers (HTTP 202) when it started nothing and a request waits instead. */
export interface ApprovalHeld {
  approval_request: { id: string; status: 'pending' };
  message: string;
  code?: string;
  params?: Record<string, unknown>;
}

export interface BreakGlass {
  id: string;
  user_id: string;
  username: string;
  reason: string;
  started_at: number;
  expires_at: number;
  ended_at: number | null;
  /** 'ended' by hand, 'expired' at its time, 'deactivated' with its person, 'demoted' when they stopped being an admin */
  ended_reason: string;
  ended_by: string;
  /** how many actions went through without an approval */
  bypassed: number;
}
