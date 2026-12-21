/**
 * The audit log's contract: every event name, in one place. Core writes only names listed here (`audit()` refuses any
 * other), the UI words them (`audit.action.*`), and the docs list them (security/audit-log.md). Names are stable: SIEM
 * rules are written against them.
 *
 * A name with `reserved: true` belongs to a feature that is not built yet. Whoever builds it takes the flag away here
 * and calls `audit()` with that name; no other name is made up for it.
 */

export type AuditOutcome = 'success' | 'failure' | 'denied';
export type AuditActorType = 'user' | 'api_key' | 'service' | 'system' | 'ci_oidc' | 'scim' | 'anonymous';
export type AuditVia = 'ui' | 'api' | 'cli' | 'mcp' | 'webhook' | '';

/** The groups the UI filters by; an action belongs to the group its name starts with. */
export const AUDIT_GROUPS = [
  'auth',
  'session',
  'api_key',
  'user',
  'group',
  'permission',
  'role',
  'policy',
  'secret',
  'vault',
  'approval',
  'scim',
  'ci',
  'export',
  'backup',
  'integration',
  'import',
  'audit',
] as const;
export type AuditGroup = (typeof AUDIT_GROUPS)[number];

interface ActionMeta {
  group: AuditGroup;
  reserved?: true;
}
const a = (group: AuditGroup): ActionMeta => ({ group });
/** a name kept for a feature that does not exist yet */
const later = (group: AuditGroup): ActionMeta => ({ group, reserved: true });

export const AUDIT_ACTIONS = {
  // signing in and out, and how an account signs in
  'auth.sign_in.succeeded': a('auth'),
  'auth.sign_in.failed': a('auth'),
  'auth.second_factor.failed': a('auth'),
  'auth.locked': a('auth'),
  'auth.unlocked': a('auth'),
  'auth.sign_out': a('auth'),
  'auth.password.changed': a('auth'),
  'auth.password.reset': a('auth'),
  'auth.two_step.enabled': a('auth'),
  'auth.two_step.disabled': a('auth'),
  'auth.two_step.reset': a('auth'),
  'auth.passkey.added': a('auth'),
  'auth.passkey.removed': a('auth'),
  'auth.login.linked': a('auth'),
  'auth.login.unlinked': a('auth'),
  // sign-in providers (Settings › Sign-in) and whether a password still signs in
  'auth.provider.created': a('auth'),
  'auth.provider.updated': a('auth'),
  'auth.provider.deleted': a('auth'),
  'auth.provider.tested': a('auth'),
  'auth.password_sign_in.changed': a('auth'),
  // sessions and API keys
  'session.created': a('session'),
  'session.revoked': a('session'),
  'session.expired_idle': a('session'),
  'api_key.created': a('api_key'),
  'api_key.deleted': a('api_key'),
  'api_key.used_from_new_ip': later('api_key'),
  'api_key.refused_network': a('api_key'),
  'api_key.disabled': a('api_key'),
  'api_key.enabled': a('api_key'),
  'api_key.changed': a('api_key'),
  // people, groups, permissions, roles
  'user.created': a('user'),
  'user.invited': a('user'),
  'user.invitation_accepted': a('user'),
  'user.invitation_revoked': a('user'),
  'user.approved': a('user'),
  'user.denied': a('user'),
  'user.enabled': a('user'),
  'user.disabled': a('user'),
  'user.deleted': a('user'),
  'user.admin_changed': a('user'),
  'user.renamed': a('user'),
  'user.transferred': a('user'),
  'user.super_admin_transferred': a('user'),
  'group.created': a('group'),
  'group.renamed': a('group'),
  'group.deleted': a('group'),
  'group.member_added': a('group'),
  'group.member_removed': a('group'),
  'group.members_set': a('group'),
  'group.everyone_changed': a('group'),
  'group.membership_synced': a('group'),
  'permission.changed': a('permission'),
  'role.created': a('role'),
  'role.updated': a('role'),
  'role.deleted': a('role'),
  'role.bound': a('role'),
  'role.unbound': a('role'),
  'policy.changed': a('policy'),
  // secrets and what guards them
  'secret.revealed': a('secret'),
  'secret.exported': a('secret'),
  'secret.changed': a('secret'),
  'secret.rolled_back': a('secret'),
  'secret.shared': a('secret'),
  'secret.share_viewed': a('secret'),
  'secret.rotated': a('secret'),
  'variable.changed': a('secret'),
  'secrets.unlocked': a('secret'),
  'secrets.unlock_failed': a('secret'),
  'secrets.locked': a('secret'),
  'secrets.password.set': a('secret'),
  'secrets.password.changed': a('secret'),
  'secrets.password.reset': a('secret'),
  'secrets.password.failed': a('secret'),
  'secrets.recovery_key.rotated': a('secret'),
  'vault.rotated': a('vault'),
  // approvals and break-glass (approvals.ts): a request's life, and every action that went through without one
  'approval.requested': a('approval'),
  'approval.approved': a('approval'),
  'approval.rejected': a('approval'),
  'approval.expired': a('approval'),
  'approval.withdrawn': a('approval'),
  'approval.stale': a('approval'),
  'approval.bypassed': a('approval'),
  'break_glass.started': a('approval'),
  'break_glass.ended': a('approval'),
  // SCIM: one name per thing a provider does
  'scim.token.created': a('scim'),
  'scim.token.deleted': a('scim'),
  'scim.user.created': a('scim'),
  'scim.user.updated': a('scim'),
  'scim.user.deactivated': a('scim'),
  'scim.user.deleted': a('scim'),
  'scim.request.denied': a('scim'),
  // a CI job's OIDC token taken for a 15-minute credential, or refused once its signature held (ci-trust.ts)
  'oidc_trust.exchange.succeeded': a('ci'),
  'oidc_trust.exchange.denied': a('ci'),
  // what a CI job's credential did: a deploy it asked for, values it handed over (their names)
  'oidc_trust.used': a('ci'),
  // a secret sync pushed values to GitHub Actions (their names and where to, never a value)
  'secret_sync.pushed': a('secret'),
  // what leaves Vigil
  // the resources as a file (named for what it holds: the sync format is YAML from 1.0)
  'export.resources': a('export'),
  // a file read out of a volume on a server (the volume and the path, never what the file holds)
  'volume.file_read': a('export'),
  'backup.created': a('backup'),
  'backup.downloaded': later('backup'),
  'backup.restore_staged': a('backup'),
  'backup.restore_cancelled': a('backup'),
  'backup_key.rotated': a('backup'),
  'backup_key.added': a('backup'),
  // what Vigil trusts and is trusted by
  'github_app.created': a('integration'),
  'github_app.registered': a('integration'),
  'github_app.installed': a('integration'),
  'github_app.removed': a('integration'),
  'provider_account.created': a('integration'),
  'provider_account.updated': a('integration'),
  'onboarding_key.created': a('integration'),
  'onboarding_key.deleted': a('integration'),
  'agent_key.changed': a('integration'),
  // a setup brought over from another tool (Settings › Import): the run, and the old tool told to stop managing what
  // came over (names and counts; the tool's key is never in an event)
  'import.completed': a('import'),
  'import.handed_over': a('import'),
  // the audit log itself
  'audit.exported': a('audit'),
  'audit.chain.verified': a('audit'),
  'audit.chain.anchored': a('audit'),
  'audit.chain.restored': a('audit'),
  'audit.retention.pruned': a('audit'),
  'audit.settings.changed': a('audit'),
  'audit.sink.created': a('audit'),
  'audit.sink.updated': a('audit'),
  'audit.sink.deleted': a('audit'),
  'audit.sink.tested': a('audit'),
  'audit.sink.failing': a('audit'),
  'audit.sink.recovered': a('audit'),
} as const satisfies Record<string, ActionMeta>;

export type AuditAction = keyof typeof AUDIT_ACTIONS;
export const isAuditAction = (s: string): s is AuditAction => Object.hasOwn(AUDIT_ACTIONS, s);
/** The names Core can write today (the reserved ones left out). */
export const AUDIT_ACTIONS_IN_USE = (Object.keys(AUDIT_ACTIONS) as AuditAction[]).filter((k) => !(AUDIT_ACTIONS[k] as ActionMeta).reserved);
export const AUDIT_ACTIONS_RESERVED = (Object.keys(AUDIT_ACTIONS) as AuditAction[]).filter(
  (k) => !!(AUDIT_ACTIONS[k] as ActionMeta).reserved,
);

/**
 * The only fields an event's `details` may hold. Names, counts and words Vigil chose: never a value someone typed as a
 * secret, a password, a code or a token. A field that is not here is dropped before the event is written.
 */
export const AUDIT_DETAIL_FIELDS = [
  'operation',
  'summary',
  'method',
  'second_factor',
  'provider',
  'reason',
  'scope',
  'seconds',
  'count',
  'names',
  'username',
  'username_hash',
  'session_id',
  'sessions',
  'by',
  'key_name',
  'access',
  'expires',
  'is_secret',
  'with_secrets',
  'format',
  'from',
  'to',
  'rows',
  'file',
  'policy',
  // secrets: an environment's slug, a folder, a version number, a change's and a share link's id, how a change was made
  'env',
  'path',
  'version',
  'change_id',
  'share_id',
  'source',
  // the security policy, roles, the account lifecycle, SCIM: what changed, a role's name and capabilities, counts
  'changes',
  'role',
  'capabilities',
  'groups',
  'resource',
  'connection',
  'external_id',
  'minutes',
  'transferred',
  'left',
  'keys',
  'sink',
  'kind',
  'address',
  'error',
  'lag_seconds',
  'keep_days',
  'was',
  // approvals: a request's id and what asked for it, how many approvals of how many, the break-glass window's id
  'request_id',
  'trigger',
  'required',
  'approvals',
  'break_glass_id',
  'status',
  'seq',
  'hash',
  'signature',
  'key',
  'through_seq',
  'checked',
  'broken_at',
  'ok',
  'anchors',
  'restored_file',
  // when the backup a restore brought back was made (ISO 8601)
  'backup_made_at',
  // CI trust and secret syncs: the rule, the job as its token names it, where a sync pushes, what it removed
  'rule',
  'issuer',
  'repository',
  'ref',
  'workflow',
  'run',
  'environment',
  'event',
  'dest',
  'sync',
  'removed',
] as const;
export type AuditDetailField = (typeof AUDIT_DETAIL_FIELDS)[number];
export type AuditDetails = Partial<Record<AuditDetailField, string | number | boolean | string[]>>;

/** One event, as the API returns it and as a sink receives it. */
export interface AuditEvent {
  seq: number;
  id: string;
  ts: number;
  action: string;
  outcome: AuditOutcome;
  actor_type: AuditActorType;
  actor_id: string;
  actor_name: string;
  /** the session's id or the API key's public id (K-…): never a token or a secret */
  credential: string;
  ip: string;
  user_agent: string;
  via: AuditVia;
  target_type: string;
  target_id: string;
  target_name: string;
  /** the refusal's code (err.*) when it failed or was denied */
  reason_code: string;
  details: AuditDetails;
  /** the run that records the same change, when there is one */
  run_id: string | null;
  prev_hash: string;
  hash: string;
}

export type AuditAnchorKind = 'checkpoint' | 'pruned' | 'restored';
export interface AuditAnchor {
  seq: number;
  ts: number;
  hash: string;
  kind: AuditAnchorKind;
  /** Ed25519 over `auditAnchorText`, base64 */
  signature: string;
  /** the public key that signed it (SPKI DER, base64): Core's identity when it was made */
  key: string;
}
/** What an anchor's signature is over. */
export const auditAnchorText = (x: Pick<AuditAnchor, 'kind' | 'seq' | 'ts' | 'hash'>) =>
  `vigil-audit-anchor:v1\n${x.kind}\n${x.seq}\n${x.ts}\n${x.hash}`;

/**
 * An event's canonical form: what its hash is made over. Every field but `hash`, keys sorted at every depth, UTF-8.
 * `hash = SHA-256(prev_hash ‖ canonical)` (hex).
 */
export function auditCanonical(e: Omit<AuditEvent, 'hash'> & { hash?: string }): string {
  const { hash: _h, ...rest } = e;
  const sorted = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sorted);
    if (v && typeof v === 'object')
      return Object.fromEntries(
        Object.keys(v as object)
          .sort()
          .map((k) => [k, sorted((v as Record<string, unknown>)[k])]),
      );
    return v;
  };
  return JSON.stringify(sorted(rest));
}

export type AuditSinkKind = 'syslog' | 'webhook';
export interface AuditSink {
  id: string;
  name: string;
  kind: AuditSinkKind;
  enabled: boolean;
  /** syslog: host and port (RFC 5425, TLS), an optional CA to trust; webhook: the address */
  config: { host?: string; port?: number; ca?: string; url?: string };
  /** webhook: whether a signing secret is set (the secret itself is never returned) */
  has_secret: boolean;
  /** the last event's seq this sink has taken */
  cursor: number;
  /** events waiting, and how long the oldest has waited */
  behind: number;
  lag_seconds: number;
  last_ok: number | null;
  last_error: string;
  created_at: number;
}

/** A sign-in session, as its owner or an admin sees it (never its token). */
export interface SessionInfo {
  id: string;
  user_id: string;
  created_at: number;
  last_seen_at: number;
  idle_expires_at: number;
  expires_at: number;
  /** password | ldap | passkey | oidc:<provider> | oauth2:<provider> */
  method: string;
  /** '' | totp | recovery_code | passkey */
  second_factor: string;
  ip: string;
  user_agent: string;
  /** 'enroll_two_step' while the session may only set up a second factor (the policy asks for one); '' otherwise */
  restricted: string;
  /** the session this request came with */
  current?: boolean;
  /** a CI job's 15-minute credential (method `ci_oidc`): the rule it was given under, the job, and what it may do */
  ci?: { rule: string; who: string; access: 'View' | 'Operate' };
}
