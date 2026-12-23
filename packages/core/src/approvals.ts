/**
 * Approvals and break-glass (docs/site/security/approvals.md).
 *
 * An app with an approval policy is protected. What the policy covers starts nothing by itself:
 *   deploy    DeployApp, RollbackApp, RunAppService           held by `gateExecution`, as their run would start
 *   destroy   DestroyApp (the same gate), DeleteApp           held by `gateChange`, as it would be removed
 *   config    UpdateApp, RenameApp (`gateChange`, as they would be stored), WriteAppFile (`holdAppWrite`)
 * A held call makes a request: its params, and a keyed digest of the app's config as it was. People decide it; never
 * whoever asked, nor anyone the asking can be traced to (the owner of a service user, whoever started the workflow,
 * whoever last saved an app a webhook deploys). With enough approvals the call is carried out as whoever asked, with
 * the params that were stored, unless the config is no longer what was asked about.
 *
 * Nothing unattended passes: a workflow, a schedule, a webhook, a CI call, an auto update and a blueprint each make a
 * request like a person does. There is no exemption.
 *
 * A protected secret environment's changes wait the same way: the secret manager keeps the sealed draft, this engine
 * its request, and applies the draft with the digest it was approved on.
 *
 * Break-glass: an admin, proven again, opens a window of at most an hour, with a reason, in which their own actions
 * go through. It raises a Critical alert to every notification channel, and every action that went through is in the
 * audit log with the window's id.
 *
 * The protection is itself protected. Removing a policy, asking for fewer approvals, covering less,
 * letting other people approve, unprotecting (or deleting) a protected secret environment: each is a request of the
 * kind `protection`, decided by someone else under the policy as it stands (`holdProtection`), or made inside a
 * break-glass window. Tightening applies at once, and so does a first policy.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  APPROVAL_CALLS,
  APPROVAL_COVERS,
  APPROVAL_COVERS_DEFAULT,
  APPROVAL_EXPIRES_DEFAULT_HOURS,
  APPROVAL_EXPIRES_MAX_HOURS,
  APPROVAL_REQUIRED_MAX,
  APPROVAL_TARGET_TYPES,
  BREAK_GLASS_MAX_MINUTES,
  BREAK_GLASS_REASON_MAX,
  BREAK_GLASS_REASON_MIN,
  secretKey,
  type PROTECTION_CALLS,
  type ApprovalBar,
  type ApprovalCover,
  type ApprovalDecision,
  type ApprovalKind,
  type ApprovalOrigin,
  type ApprovalPolicy,
  type ApprovalRequest,
  type ApprovalRequestDetail,
  type ApprovalSecretLine,
  type ApprovalStatus,
  type ApprovalTarget,
  type ApprovalTargetType,
  type BreakGlass,
  type Resource,
  type ResourceTarget,
  type ResourceType,
  type User,
} from '@vigil/shared';
import {
  ApprovalPending,
  AUTO_UPDATE,
  CI_HOOK,
  currentRun,
  currentWriteIp,
  dispatch,
  startExecution,
  type ApiContext,
  type GateVerdict,
} from './api.ts';
import { openValue, sealValue, type Reseal } from './at-rest.ts';
import { audit, type AuditInput } from './audit.ts';
import { bus } from './bus.ts';
import { currentVia } from './call-origin.ts';
import { core } from './core.ts';
import { json, newId } from './db.ts';
import { limitedKey, WORKFLOW_KEY_PREFIX } from './key-scope.ts';
import { withoutLeaks } from './leaks.ts';
import { can, isAdmin, maySeeLine } from './permissions.ts';
import { findResource, quietField, resourceName, type ChangeAsked } from './resources.ts';
import { groupIdsOf, hasCapability } from './roles.ts';
import {
  applyPendingChange,
  closePendingChange,
  findEnv,
  getChange,
  pendingChangeMoved,
  summaryOf,
  type ChangeRow,
  type SecretEnv,
} from './secret-store.ts';
import { getUpdate } from './updates.ts';
import { asSeenFrom, CI_KEY_PREFIX, getUser, HttpError, storedData, SYSTEM_USER, userForCiKey, userForKey } from './users.ts';
import { ciRuleMakers } from './ci-trust.ts';
import { isSealedStored, storedOpens } from './vault.ts';
import { log } from './log.ts';

/** An hour and a minute, as this Core counts them: a test may make them shorter, nothing makes them longer. */
const HOUR_MS = Math.min(Math.max(Number(process.env.VIGIL_APPROVAL_HOUR_MS) || 3_600_000, 1), 3_600_000);
const MINUTE_MS = Math.min(Math.max(Number(process.env.VIGIL_BREAK_GLASS_MINUTE_MS) || 60_000, 1), 60_000);

const SECRET_ENV: ApprovalTargetType = 'SecretEnvironment';
/** the kind of a request to weaken a target's protection */
const PROTECTION: ApprovalKind = 'protection';
const isTargetType = (t: unknown): t is ApprovalTargetType => (APPROVAL_TARGET_TYPES as readonly string[]).includes(t as string);
const nudge = (id: string) => bus.emit({ type: 'approval', id });

/**
 * The notification of a request (modules/approvals.ts: an ApprovalRequested alert, open while the request waits). The
 * alert holds names and counts, never a value; who sees it is `mayDecideNow`.
 */
interface RequestNote {
  id: string;
  kind: string;
  target: { type: string; id: string };
  target_name: string;
  operation: string;
  origin: string;
  requested_by: string;
  required: number;
  /** a secret change: how many names it touches */
  names?: number;
}
type RequestAlertHooks = {
  opened: (n: RequestNote) => void;
  closed: (n: { id: string; target: { type: string; id: string } }, status: string) => void;
};
let requestAlerts: RequestAlertHooks | undefined;
export const setRequestAlerts = (a: RequestAlertHooks) => void (requestAlerts = a);
const tellOpened = (r: RequestRow, names?: number) => {
  try {
    requestAlerts?.opened({
      id: r.id,
      kind: r.kind,
      target: { type: r.target_type, id: r.target_id },
      target_name: targetNameOf({ type: r.target_type, id: r.target_id }) || r.target_name,
      operation: r.operation,
      origin: r.origin,
      requested_by: usernameOf(r.requested_by),
      required: policyFor({ type: r.target_type, id: r.target_id })?.required ?? 1,
      ...(names !== undefined ? { names } : {}),
    });
  } catch (e) {
    log.error('the notification of an approval request failed', e);
  }
};
const tellClosed = (r: Pick<RequestRow, 'id' | 'target_type' | 'target_id'>, status: string) => {
  try {
    requestAlerts?.closed({ id: r.id, target: { type: r.target_type, id: r.target_id } }, status);
  } catch (e) {
    log.error('the notification of an approval request failed', e);
  }
};

// ------------------------------------------------------------------ names
function targetNameOf(t: { type: string; id: string }): string {
  if (t.type === SECRET_ENV) return findEnv(t.id)?.name ?? '';
  return resourceName('App', t.id) ?? '';
}
const groupRow = (ident: string) =>
  core.db.get<{ id: string; name: string }>('SELECT id, name FROM user_groups WHERE id = ? OR name = ?', ident, ident);
const usernameOf = (id: string) => (id === 'System' ? 'System' : (getUser(id)?.username ?? ''));

// ------------------------------------------------------------------ policies
interface PolicyRow {
  id: string;
  target_type: string;
  target_id: string;
  approver_groups: string;
  required: number;
  covers: string;
  expires_hours: number;
  updated_at: number;
  updated_by: string;
}
const rowToPolicy = (r: PolicyRow): ApprovalPolicy => ({
  id: r.id,
  target: { type: r.target_type as ApprovalTargetType, id: r.target_id },
  target_name: targetNameOf({ type: r.target_type, id: r.target_id }),
  // a group that was deleted since decides nothing (and with none left, nobody is an approver through a group)
  approver_groups: json<string[]>(r.approver_groups, []).map((id) => ({ id, name: groupRow(id)?.name ?? '' })),
  required: r.required,
  covers:
    r.target_type === SECRET_ENV
      ? []
      : json<string[]>(r.covers, []).filter((c): c is ApprovalCover => (APPROVAL_COVERS as readonly string[]).includes(c)),
  expires_hours: r.expires_hours,
  updated_at: r.updated_at,
  updated_by: usernameOf(r.updated_by),
});

export function policyFor(t: { type: string; id: string }): ApprovalPolicy | undefined {
  const r = core.db.get<PolicyRow>('SELECT * FROM approval_policies WHERE target_type = ? AND target_id = ?', t.type, t.id);
  return r ? rowToPolicy(r) : undefined;
}
/**
 * Refuses to delete a group that is the only one left to approve something: nobody could approve there any more, nor
 * replace the policy, since that needs its approval too. (Nothing waits in a secret environment that is not protected,
 * and one that is gone has no policy.)
 */
export function refuseWhileOnlyApprovers(g: { id: string; name: string }) {
  const only = listPolicies().find((p) => {
    if (p.target.type === SECRET_ENV && !findEnv(p.target.id)?.protected) return false;
    const there = p.approver_groups.filter((x) => groupRow(x.id));
    return there.length === 1 && there[0].id === g.id;
  });
  if (only)
    throw new HttpError(409, {
      code: 'err.approvals.onlyApproverGroup',
      params: { name: g.name, target: only.target_name, kind: only.target.type === 'App' ? 'app' : 'environment' },
    });
}
export const listPolicies = (): ApprovalPolicy[] =>
  core.db.all<PolicyRow>('SELECT * FROM approval_policies ORDER BY target_type, updated_at').map(rowToPolicy);

/** A target as a call names it: an app by id or name, a secret environment by slug or id. */
export function resolveTarget(t: unknown): ApprovalTarget {
  const type = (t as { type?: unknown })?.type;
  const ref = String((t as { id?: unknown })?.id ?? '');
  if (!isTargetType(type)) throw new HttpError(400, { code: 'err.approvals.noSuchTargetType' });
  if (type === SECRET_ENV) {
    const env = findEnv(ref);
    if (!env) throw new HttpError(404, { code: 'err.secrets.noEnvironment', params: { env: ref } });
    return { type, id: env.id };
  }
  const r = findResource('App', ref);
  if (!r) throw new HttpError(404, { code: 'err.noTypeNamed', params: { type, ref: ref || '(none given)' } });
  return { type, id: r.id };
}

export interface PolicyInput {
  approver_groups?: unknown;
  required?: unknown;
  covers?: unknown;
  expires_hours?: unknown;
}
/** A policy as it may be stored: the groups by id, the count, what it covers, how long a request waits. */
export interface PolicyChecked {
  approver_groups: string[];
  required: number;
  covers: ApprovalCover[];
  expires_hours: number;
}
/** What a call asks a policy to be, checked whole; what it does not say stays as it is (or is the default). */
export function checkPolicy(target: ApprovalTarget, p: PolicyInput): PolicyChecked {
  const was = policyFor(target);
  const named = p.approver_groups === undefined ? (was?.approver_groups.map((g) => g.id) ?? []) : p.approver_groups;
  if (!Array.isArray(named)) throw new HttpError(400, { code: 'err.approvals.groupsAreAList' });
  const groups = named.map((ident) => {
    const g = groupRow(String(ident));
    if (!g) throw new HttpError(400, { code: 'err.approvals.noSuchGroup', params: { group: String(ident).slice(0, 80) } });
    return g.id;
  });
  const required = p.required === undefined ? (was?.required ?? 1) : Number(p.required);
  if (!Number.isInteger(required) || required < 1 || required > APPROVAL_REQUIRED_MAX)
    throw new HttpError(400, { code: 'err.approvals.requiredRange', params: { max: APPROVAL_REQUIRED_MAX } });
  const hours = p.expires_hours === undefined ? (was?.expires_hours ?? APPROVAL_EXPIRES_DEFAULT_HOURS) : Number(p.expires_hours);
  if (!Number.isInteger(hours) || hours < 1 || hours > APPROVAL_EXPIRES_MAX_HOURS)
    throw new HttpError(400, { code: 'err.approvals.expiresRange', params: { max: APPROVAL_EXPIRES_MAX_HOURS } });
  const given = p.covers === undefined ? (was?.covers.length ? was.covers : APPROVAL_COVERS_DEFAULT) : p.covers;
  // a secret environment's policy covers its changes, always; an app's must cover something
  if (target.type !== SECRET_ENV && (!Array.isArray(given) || given.some((c) => !(APPROVAL_COVERS as readonly string[]).includes(c))))
    throw new HttpError(400, { code: 'err.approvals.unknownCover', params: { covers: APPROVAL_COVERS.join(', ') } });
  const covers = target.type === SECRET_ENV ? [] : APPROVAL_COVERS.filter((c) => (given as string[]).includes(c));
  if (target.type !== SECRET_ENV && !covers.length)
    throw new HttpError(400, { code: 'err.approvals.coverSomething', params: { covers: APPROVAL_COVERS.join(', ') } });
  return { approver_groups: [...new Set(groups)], required, covers, expires_hours: hours };
}
/** Store a checked policy. Whether it may be stored now is asked before (`holdProtection`). */
export function setPolicy(target: ApprovalTarget, c: PolicyChecked, by: User): { policy: ApprovalPolicy; was?: ApprovalPolicy } {
  const was = policyFor(target);
  const now = Date.now();
  core.db.run(
    `INSERT INTO approval_policies (id, target_type, target_id, approver_groups, required, covers, expires_hours, created_at, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(target_type, target_id) DO UPDATE SET approver_groups = excluded.approver_groups, required = excluded.required, covers = excluded.covers, expires_hours = excluded.expires_hours, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
    newId(),
    target.type,
    target.id,
    JSON.stringify(c.approver_groups),
    c.required,
    JSON.stringify(c.covers),
    c.expires_hours,
    now,
    now,
    by.id,
  );
  // what waits for something the policy no longer covers is withdrawn: asked for again, it now runs
  if (target.type !== SECRET_ENV)
    for (const r of pendingOn(target))
      if (r.kind !== PROTECTION && !c.covers.includes(r.kind as ApprovalCover)) close(r, 'withdrawn', 'policy_changed', by);
  nudge('');
  return { policy: policyFor(target)!, was };
}

/**
 * A policy removed: the app is no longer protected. What waited on it is withdrawn (asked for again, it now runs); a
 * secret environment's requests stay, since its changes wait while it is protected, policy or not.
 */
export function deletePolicy(target: ApprovalTarget, by: AuditInput['actor']): ApprovalPolicy | undefined {
  const was = policyFor(target);
  if (!was) return undefined;
  core.db.run('DELETE FROM approval_policies WHERE id = ?', was.id);
  if (target.type !== SECRET_ENV) for (const r of pendingOn(target)) close(r, 'withdrawn', 'policy_removed', by);
  // a protected environment keeps waiting for its admins; what asked to change the policy that is gone asks again
  else for (const r of pendingOn(target)) if (r.kind === PROTECTION) close(r, 'stale', 'config_changed', by);
  nudge('');
  return was;
}

// ------------------------------------------------------------------ what an approval is on
/** Sorted at every depth, so two equal configs are one text. */
const canonical = (v: unknown): string => {
  const sorted = (x: unknown): unknown => {
    if (Array.isArray(x)) return x.map(sorted);
    if (x && typeof x === 'object')
      return Object.fromEntries(
        Object.keys(x as object)
          .sort()
          .map((k) => [k, sorted((x as Record<string, unknown>)[k])]),
      );
    return x;
  };
  return JSON.stringify(sorted(v));
};
/**
 * A digest of the app's config. Keyed with a salt only this request's row holds: a config carries what a person may
 * not read (a webhook secret), and a plain hash of it would let them test guesses.
 */
const configDigest = (salt: string, r: Resource) =>
  createHmac('sha256', salt)
    .update(canonical({ type: r.type, id: r.id, name: r.name, config: r.config }))
    .digest('hex');
const paramsDigest = (salt: string, operation: string, params: unknown) =>
  createHmac('sha256', salt)
    .update(`${operation}\n${canonical(params)}`)
    .digest('hex');
const sameHex = (a: string, b: string) => {
  const x = Buffer.from(a, 'hex');
  const y = Buffer.from(b, 'hex');
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
};

/** The app's declaration, secrets masked and nothing interpolated, as Activity shows a config (modules/sync.ts gives the writer). */
let declarationOf: (r: Resource) => string = () => '';
export const setDeclarationWriter = (f: (r: Resource) => string) => void (declarationOf = f);
const declaration = (r: Resource | undefined, ...also: (Resource | undefined)[]): string => {
  try {
    // without the credentials the leak scan finds in it: a request is read by everyone with View on the app
    return r ? withoutLeaks(declarationOf(r), r, ...also) : '';
  } catch {
    return '';
  }
};

// what each app was last deployed with, kept for the diff a request's page shows
const startedWith = new Map<string, { id: string; config: string }>();
function noteDeployStarted(run_id: string, app_id: string) {
  const r = findResource('App', app_id);
  if (r) startedWith.set(run_id, { id: app_id, config: declaration(r) });
}
function noteDeployEnded(run_id: string, success: boolean) {
  const s = startedWith.get(run_id);
  if (!s) return;
  startedWith.delete(run_id);
  if (!success || !s.config) return;
  core.db.run(
    'INSERT INTO approval_deployed (target_id, config, at) VALUES (?, ?, ?) ON CONFLICT(target_id) DO UPDATE SET config = excluded.config, at = excluded.at',
    s.id,
    s.config,
    Date.now(),
  );
}

// ------------------------------------------------------------------ requests
interface RequestRow {
  id: string;
  kind: string;
  status: string;
  target_type: string;
  target_id: string;
  target_name: string;
  operation: string;
  origin: string;
  summary: string;
  comment: string;
  requested_by: string;
  requesters: string;
  requested_at: number;
  expires_at: number;
  payload: string;
  payload_digest: string;
  salt: string;
  digest: string;
  preview: string;
  decisions: string;
  run_id: string | null;
  change_id: string | null;
  closed_at: number | null;
  closed_reason: string;
}
/** What an app's request holds to be carried out: the params, what started it, and who it runs as. */
interface Payload {
  params: Record<string, unknown>;
  parent?: string;
  run_as: { user_id: string; key?: string; ip?: string };
  /** the CI job that asked (its rule, its repository, its run), and a digest of what it asked for without the sealed boxes */
  ci?: { rule_id: string; repository_id: string; run_id: string; digest: string };
}
interface Preview {
  before?: string;
  after?: string;
  file?: { path: string; before: string; after: string };
}
const NO_PAYLOAD: Payload = { params: {}, run_as: { user_id: '' } };
/**
 * A payload is kept sealed with the vault key, as the config it would change is: a config change's params hold what
 * was typed (a webhook secret). It goes when its request ends; only a run's stays, sealed, since the request's page
 * goes on showing what was asked to run.
 */
const payloadPurpose = (id: string) => `approval:${id}:payload`;
const sealPayload = (id: string, p: Payload) => sealValue(JSON.stringify(p), payloadPurpose(id));
function payloadOf(r: Pick<RequestRow, 'id' | 'payload'>): Payload {
  if (r.payload === '{}') return NO_PAYLOAD;
  try {
    return json<Payload>(openValue(r.payload, payloadPurpose(r.id)), NO_PAYLOAD);
  } catch {
    // sealed with a key this Core does not have (`payloadLost`)
    return NO_PAYLOAD;
  }
}
/** Whether what a request asked for was sealed with a vault key this Core does not have: it cannot be carried out any more. */
const payloadLost = (r: Pick<RequestRow, 'id' | 'payload'>) => r.payload !== '{}' && !storedOpens(r.payload, payloadPurpose(r.id));
const dropPayload = (id: string) => void core.db.run("UPDATE approval_requests SET payload = '{}' WHERE id = ?", id);
/** Rotating the vault key (modules/vault-rotate.ts): every payload sealed again, in the caller's transaction. */
export function resealApprovals(re: Reseal) {
  for (const r of core.db.all<{ id: string; payload: string }>("SELECT id, payload FROM approval_requests WHERE payload != '{}'")) {
    const next = re(r.payload, payloadPurpose(r.id));
    if (next !== r.payload) core.db.run('UPDATE approval_requests SET payload = ? WHERE id = ?', next, r.id);
  }
}
/** At start: payloads Vigil 1.1.4 and older kept as typed are sealed, or go where the request has ended. */
function sealOldPayloads() {
  const rows = core.db
    .all<RequestRow>("SELECT * FROM approval_requests WHERE payload != '{}'")
    .filter((r) => !isSealedStored(r.payload) || (r.status !== 'pending' && !isExecution(r.operation)));
  if (!rows.length) return;
  core.db.tx(() => {
    for (const r of rows)
      if (r.status !== 'pending' && !isExecution(r.operation)) dropPayload(r.id);
      else core.db.run('UPDATE approval_requests SET payload = ? WHERE id = ?', sealValue(r.payload, payloadPurpose(r.id)), r.id);
  });
  core.db.checkpoint();
}

const rowOf = (id: string) => core.db.get<RequestRow>('SELECT * FROM approval_requests WHERE id = ?', id);
const pendingOn = (t: { type: string; id: string }) =>
  core.db.all<RequestRow>("SELECT * FROM approval_requests WHERE status = 'pending' AND target_type = ? AND target_id = ?", t.type, t.id);
const decisionsOf = (r: RequestRow) => json<ApprovalDecision[]>(r.decisions, []);
const requestersOf = (r: RequestRow) => new Set([r.requested_by, ...json<string[]>(r.requesters, [])]);
const expiresAt = (hours: number, from = Date.now()) => from + hours * HOUR_MS;
const isExecution = (operation: string) => ['DeployApp', 'RollbackApp', 'RunAppService', 'DestroyApp'].includes(operation);

/** The lines of the secret change a request stands for (names only), for whoever may read each name. */
function secretLines(change: ChangeRow | undefined, env: SecretEnv | undefined, user: User): ApprovalSecretLine[] {
  if (!change || !env) return [];
  return change.items
    .filter((i) => maySeeLine(user, env, i))
    .map((i) => ({
      key: secretKey(i.path, i.name),
      kind: i.kind,
      change: i.kind === 'remove' ? 'removed' : i.prev_version ? 'changed' : 'new',
      prev_version: i.prev_version,
      ...(i.target_type ? { target_name: resourceName(i.target_type as ResourceType, i.target_id) ?? i.target_id } : {}),
    }));
}

/**
 * Whether this caller holds what an approver of the request needs, whatever they did with it so far.
 *   a person          a service user decides nothing (it is someone's tool)
 *   someone else      not whoever asked, nor anyone the asking is traced to; an API key is its person
 *   a whole key       an API key below Manage decides nothing; one that reaches only some resources decides only
 *                     there (its reach is in `can`), and never a secret change
 *   an approver       in one of the policy's groups; with none, whoever holds Manage on the app (a secret
 *                     environment: an admin)
 *   may act on it     Operate on the app; for a secret change, View on every name it touches and on the server a
 *                     value is for (nobody approves what they cannot see)
 */
function eligible(r: RequestRow, user: User): ApprovalBar {
  if (user.service_user || user.id === 'System') return 'service';
  if (requestersOf(r).has(user.id)) return 'own';
  if (user.key_scope && user.key_scope.access !== 'Manage') return 'limited_key';
  const policy = policyFor({ type: r.target_type, id: r.target_id });
  const groups = policy?.approver_groups.map((g) => g.id) ?? [];
  if (r.target_type === SECRET_ENV) {
    if (limitedKey(user)) return 'limited_key';
    if (groups.length ? !groupIdsOf(user.id).some((g) => groups.includes(g)) : !isAdmin(user)) return 'not_approver';
    // a change of the protection itself touches no name: its approvers under the policy as it stands decide it
    if (r.kind === PROTECTION) return '';
    const env = findEnv(r.target_id);
    const change = r.change_id ? getChange(r.change_id) : undefined;
    if (!env || !change || change.items.some((i) => !maySeeLine(user, env, i))) return 'no_permission';
    return '';
  }
  const target = { type: 'App' as const, id: r.target_id };
  if (groups.length ? !groupIdsOf(user.id).some((g) => groups.includes(g)) : !can(user, target, 'Manage')) return 'not_approver';
  if (!can(user, target, 'Operate')) return 'no_permission';
  return '';
}

/** A person as they are now, for counting an approval they gave earlier (gone, disabled or out of the group: it no longer counts). */
function approverNow(id: string): User | undefined {
  const u = getUser(id);
  return u?.enabled ? u : undefined;
}
function approvalsThatCount(r: RequestRow): ApprovalDecision[] {
  const seen = new Set<string>();
  return decisionsOf(r).filter((d) => {
    if (d.decision !== 'approve' || seen.has(d.user_id)) return false;
    const u = approverNow(d.user_id);
    if (!u || eligible(r, u) !== '') return false;
    seen.add(d.user_id);
    return true;
  });
}

/** The target is no longer what the request asked about. */
function movedSince(r: RequestRow): boolean {
  if (r.kind === 'secret_change') return !r.change_id || pendingChangeMoved(r.change_id);
  // the protection it asked to weaken is no longer the one in force (tightened, weakened by another request, gone)
  if (r.kind === PROTECTION) return !sameHex(standingDigest(r.salt, standingOf({ type: r.target_type, id: r.target_id })), r.digest);
  const res = findResource('App', r.target_id);
  return !res || !sameHex(configDigest(r.salt, res), r.digest);
}

function barFor(r: RequestRow, user: User): ApprovalBar {
  if (r.status !== 'pending') return 'closed';
  const e = eligible(r, user);
  if (e) return e;
  if (decisionsOf(r).some((d) => d.user_id === user.id)) return 'decided';
  return movedSince(r) ? 'changed' : '';
}

/** Whether this person may decide the request now: it waits, they are one of its approvers, and they have not decided it yet. */
export function mayDecideNow(id: string, user: User): boolean {
  const r = rowOf(id);
  return !!r && r.status === 'pending' && eligible(r, user) === '' && !decisionsOf(r).some((d) => d.user_id === user.id);
}

/** Whether this person may read the request (by its id): `mayRead`. */
export function mayReadRequest(id: string, user: User): boolean {
  const r = rowOf(id);
  return !!r && mayRead(r, user);
}

/** Theirs, whatever it is about: a person's own, or a CI job's (which waits for it); not what a limited key's person asked. */
const askedFor = (r: RequestRow, user: User) => (!limitedKey(user) || !!user.key_scope?.ci) && requestersOf(r).has(user.id);

/**
 * Whether this caller may see a request at all: theirs, on something they may read, or as an admin or an auditor. A
 * limited API key sees what its person asked for only where it reaches, as it does their runs (GetRun).
 */
function mayRead(r: RequestRow, user: User): boolean {
  if (isAdmin(user) || hasCapability(user, 'audit.read') || askedFor(r, user)) return true;
  if (r.target_type === SECRET_ENV) {
    // a change of an environment's protection: whoever manages environments, and its approvers
    if (r.kind === PROTECTION) return hasCapability(user, 'secrets.environments.manage') || eligible(r, user) === '';
    const env = findEnv(r.target_id);
    const change = r.change_id ? getChange(r.change_id) : undefined;
    return !!env && !!change && change.items.some((i) => maySeeLine(user, env, i));
  }
  return can(user, { type: 'App', id: r.target_id }, 'View');
}

/** A request in a line; a secret change's names only the names the reader may see (an auditor and whoever asked: all). */
function summaryFor(r: RequestRow, user: User): string {
  if (r.kind !== 'secret_change' || isAdmin(user) || hasCapability(user, 'audit.read')) return r.summary;
  if (askedFor(r, user)) return r.summary;
  const change = r.change_id ? getChange(r.change_id) : undefined;
  const env = findEnv(r.target_id);
  const seen = change && env ? change.items.filter((i) => maySeeLine(user, env, i)) : [];
  return change && env && seen.length < change.items.length ? summaryOf(env, seen, change.source) : r.summary;
}

function requestOut(r: RequestRow, user: User): ApprovalRequest {
  const policy = policyFor({ type: r.target_type, id: r.target_id });
  const why_not = barFor(r, user);
  const pending = r.status === 'pending';
  return {
    id: r.id,
    kind: r.kind as ApprovalKind,
    status: r.status as ApprovalStatus,
    target: { type: r.target_type as ApprovalTargetType, id: r.target_id },
    target_name: targetNameOf({ type: r.target_type, id: r.target_id }) || r.target_name,
    operation: r.operation,
    origin: r.origin as ApprovalOrigin,
    summary: summaryFor(r, user),
    comment: r.comment,
    requested_by: r.requested_by,
    requested_by_name: usernameOf(r.requested_by),
    requested_at: r.requested_at,
    expires_at: r.expires_at,
    required: policy?.required ?? 1,
    approver_groups: policy?.approver_groups ?? [],
    decisions: decisionsOf(r),
    approvals: pending ? approvalsThatCount(r).length : decisionsOf(r).filter((d) => d.decision === 'approve').length,
    // nothing a person without View on the config learns from: the digest is keyed (configDigest)
    digest: r.digest,
    changed: pending && movedSince(r),
    run_id: r.run_id,
    closed_at: r.closed_at,
    closed_reason: r.closed_reason,
    change_id: r.change_id,
    may_decide: why_not === '',
    why_not,
    may_withdraw: pending && (requestersOf(r).has(user.id) || isAdmin(user)),
  };
}

/** A call's params as a reader sees them: values a CI job sealed for the deploy are named, their boxes left out. */
const shownParams = (p: Record<string, unknown>): Record<string, unknown> =>
  p.values && typeof p.values === 'object' && !Array.isArray(p.values)
    ? { ...p, values: Object.fromEntries(Object.keys(p.values as object).map((k) => [k, '(sealed)'])) }
    : p;

export function requestDetail(id: string, user: User): ApprovalRequestDetail {
  const r = rowOf(id);
  if (!r || !mayRead(r, user)) throw new HttpError(404, { code: 'err.approvals.noRequest' });
  const out: ApprovalRequestDetail = requestOut(r, user);
  if (r.kind === 'secret_change') {
    const env = findEnv(r.target_id);
    return { ...out, env: env?.slug ?? '', lines: secretLines(r.change_id ? getChange(r.change_id) : undefined, env, user) };
  }
  // the config and the params are the app's: for whoever may read it (an auditor, or a requester who lost View, sees the rest)
  if (r.target_type === 'App' && !can(user, { type: 'App', id: r.target_id }, 'View')) return out;
  const pre = json<Preview>(r.preview, {});
  if (r.kind === PROTECTION) {
    // the protection as it was asked about and as the request makes it; and as it is now, when that is another
    const now = r.status === 'pending' && out.changed ? standingText(standingOf({ type: r.target_type, id: r.target_id })) : '';
    return { ...out, before: pre.before ?? '', after: pre.after ?? '', ...(now && now !== pre.before ? { current: now } : {}) };
  }
  const now = r.status === 'pending' && out.changed ? declaration(findResource('App', r.target_id)) : '';
  // a deploy or a destroy is read against the config last deployed; a config change against the config it changes
  const against =
    r.kind === 'config'
      ? undefined
      : core.db.get<{ config: string; at: number }>('SELECT config, at FROM approval_deployed WHERE target_id = ?', r.target_id);
  const asked = pre.after ?? '';
  return {
    ...out,
    // a config change's params are its config, shown as the two declarations (secrets masked) and never raw
    ...(isExecution(r.operation) ? { params: shownParams(payloadOf(r).params) } : {}),
    before: r.kind === 'config' ? (pre.before ?? '') : (against?.config ?? ''),
    after: asked,
    ...(now && now !== (r.kind === 'config' ? pre.before : asked) ? { current: now } : {}),
    ...(against ? { last_deployed_at: against.at } : {}),
    ...(pre.file ? { file: pre.file } : {}),
  };
}

export function listRequests(
  user: User,
  o: { status?: string; mine?: boolean; decidable?: boolean; target?: { type: string; id: string }; limit?: number } = {},
): ApprovalRequest[] {
  const where: string[] = [];
  const args: unknown[] = [];
  if (o.status) {
    where.push('status = ?');
    args.push(o.status);
  }
  if (o.target) {
    where.push('target_type = ? AND target_id = ?');
    args.push(o.target.type, o.target.id);
  }
  const limit = Math.min(Math.max(Number(o.limit) || 200, 1), 500);
  const rows = core.db.all<RequestRow>(
    `SELECT * FROM approval_requests ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY (status = 'pending') DESC, requested_at DESC LIMIT 2000`,
    ...args,
  );
  const out: ApprovalRequest[] = [];
  for (const r of rows) {
    if (o.mine && !requestersOf(r).has(user.id)) continue;
    if (!mayRead(r, user)) continue;
    const x = requestOut(r, user);
    if (o.decidable && !x.may_decide) continue;
    out.push(x);
    if (out.length >= limit) break;
  }
  return out;
}

const targetForAudit = (r: Pick<RequestRow, 'target_type' | 'target_id' | 'target_name'>) => ({
  type: r.target_type,
  id: r.target_id,
  name: targetNameOf({ type: r.target_type, id: r.target_id }) || r.target_name,
});

/** A request ends without being carried out: the status, why, the audit event; a secret change's sealed draft goes with it. */
function close(r: RequestRow, status: Exclude<ApprovalStatus, 'pending' | 'approved'>, reason: string, actor: AuditInput['actor']) {
  const done = core.db.run(
    "UPDATE approval_requests SET status = ?, closed_at = ?, closed_reason = ? WHERE id = ? AND status = 'pending'",
    status,
    Date.now(),
    reason,
    r.id,
  ).changes as number;
  if (!done) return;
  if (!isExecution(r.operation)) dropPayload(r.id);
  if (r.change_id) {
    try {
      // the secret manager knows two ways a waiting change ends: turned down, or taken back
      if (getChange(r.change_id)?.status === 'pending') closePendingChange(r.change_id, status === 'rejected' ? 'rejected' : 'withdrawn');
    } catch (e) {
      log.error(`The waiting secret change of request ${r.id} was not closed`, e);
    }
  }
  audit({
    action: `approval.${status}`,
    actor,
    target: targetForAudit(r),
    details: { request_id: r.id, kind: r.kind, status, reason, ...(r.operation ? { operation: r.operation } : {}) },
  });
  nudge(r.id);
  tellClosed(r, status);
}

// ------------------------------------------------------------------ who asked
/**
 * What started a run, read from its `parent`: a label Core's own callers set, or the run that started it (a workflow's
 * step, a blueprint's deploy, a call for several apps), followed up to where the chain began. Everyone who started a
 * run on the way is one of those who asked.
 */
function originOf(parent: string | undefined): { origin: ApprovalOrigin; people: string[] } {
  const people: string[] = [];
  // whoever saved what ran on the way (a workflow, a blueprint, a build). A run nobody pressed runs as
  // the platform when an admin saved it, so its operator names nobody: the asking is theirs who wrote it.
  const savers: string[] = [];
  const unattended = (origin: ApprovalOrigin) => ({ origin, people: [...people, ...savers] });
  let inside: ApprovalOrigin = 'manual';
  let p = parent;
  for (let i = 0; i < 16 && p; i++) {
    if (p === CI_HOOK) return unattended('ci');
    if (p.startsWith('webhook:') || p === 'github-app') return unattended('webhook');
    if (p === 'schedule') return unattended('schedule');
    if (p === AUTO_UPDATE || p === 'secret-change') return unattended('auto_update');
    const u = getUpdate(p);
    if (!u) {
      // a label this engine does not know is nobody's own click
      return unattended(inside === 'manual' ? 'workflow' : inside);
    }
    if (u.operator && u.operator !== 'System') people.push(u.operator);
    savers.push(...saversOf(u.target));
    if (u.operation === 'RunWorkflow') inside = 'workflow';
    else if (u.operation === 'ApplyBlueprint' && inside === 'manual') inside = 'blueprint';
    else if (u.operation === 'RunBuild' && inside === 'manual') inside = 'auto_update';
    p = json<{ parent?: string }>(u.other_data, {}).parent;
  }
  return { origin: inside, people };
}

/** Whoever saved a resource: the one it runs as, and the last to change it. */
function saversOf(t: { type: string; id: string } | undefined): string[] {
  if (!t?.id || t.type === 'System') return [];
  const info = (findResource(t.type as ResourceType, t.id)?.info ?? {}) as { last_saved_by?: string; saved_by?: string };
  return [info.last_saved_by, info.saved_by].filter((id): id is string => !!id && id !== 'System');
}

/**
 * The run a call was made from, when it came with a script step's own key (a workflow's script calls Core
 * over HTTP, so nothing else says where the call came from). Only a key Core made for a step of a run still under way.
 */
function scriptRunOf(user: User): string | undefined {
  const name = user.key_scope?.name ?? '';
  if (!name.startsWith(WORKFLOW_KEY_PREFIX)) return undefined;
  const id = name.slice(WORKFLOW_KEY_PREFIX.length).split(':')[0] ?? '';
  const u = id ? getUpdate(id) : undefined;
  return u && u.operation === 'RunWorkflow' && u.status !== 'Complete' ? u.id : undefined;
}

/**
 * Everyone a request is traced to, beside whoever it runs as: nobody here decides it. A service user's maker (its
 * owner asks through it); everyone who started a run above this one; for what runs unattended, whoever last saved the
 * app (their push, their schedule, their blueprint).
 */
function tracedTo(user: User, app: Resource, origin: ApprovalOrigin, people: string[]): string[] {
  const out = new Set<string>(people);
  if (origin !== 'manual') {
    const info = app.info as { last_saved_by?: string; saved_by?: string };
    for (const id of [info.last_saved_by, info.saved_by]) if (id) out.add(id);
  }
  for (const id of [user.id, ...out]) {
    const u = id === 'System' ? undefined : getUser(id);
    const maker = u?.service_user ? storedData(id).created_by : undefined;
    if (maker) out.add(maker);
  }
  out.delete('System');
  out.delete(user.id);
  return [...out];
}

interface Asked {
  operation: string;
  app: Resource;
  params: Record<string, unknown>;
  user: User;
  ip?: string;
  parent?: string;
  origin: ApprovalOrigin;
  people: string[];
  policy: ApprovalPolicy;
  preview: Preview;
}
function createAppRequest(a: Asked): RequestRow {
  const { operation: name, app: r, user } = a;
  const comment = typeof a.params.approval_comment === 'string' ? a.params.approval_comment.slice(0, 1000) : '';
  const { approval_comment: _c, ...run } = a.params;
  // the same thing asked again while it waits is the request there is (a second push, a second click, the next poll)
  const ci = user.key_scope?.ci;
  for (const p of pendingOn({ type: 'App', id: r.id })) {
    if (p.operation !== name || p.requested_by !== user.id || p.origin !== a.origin || movedSince(p)) continue;
    if (payloadLost(p)) {
      close(p, 'stale', 'payload_lost', undefined);
      continue;
    }
    if (sameHex(paramsDigest(p.salt, name, run), p.payload_digest)) return p;
    // a CI job that asks again (a retry, a re-run of the job, the next poll) is the same run asking for the
    // same thing: its sealed boxes differ every time they are made, so they are left out of what is compared. The
    // request there is keeps the boxes it was made with.
    const was = ci?.run_id ? payloadOf(p).ci : undefined;
    if (
      was &&
      was.run_id === ci!.run_id &&
      was.repository_id === ci!.repository_id &&
      was.rule_id === ci!.rule_id &&
      sameHex(paramsDigest(p.salt, name, shownParams(run)), was.digest)
    )
      return p;
  }
  const salt = randomBytes(32).toString('hex');
  // a script step's key lives as long as its step: what the step asked for is carried out as whoever the step called
  // as (a call step's run is theirs too). A step of a run a limited key started keeps its key, and ends with it.
  const stepKey = !!scriptRunOf(user) && !limitedKey(user);
  const payload: Payload = {
    params: run,
    ...(a.parent ? { parent: a.parent } : {}),
    run_as: {
      user_id: user.id,
      ...(user.key_scope && !stepKey ? { key: user.key_scope.key } : {}),
      ...(a.ip && !stepKey ? { ip: a.ip } : {}),
    },
    ...(ci?.run_id
      ? {
          ci: {
            rule_id: ci.rule_id,
            repository_id: ci.repository_id,
            run_id: ci.run_id,
            digest: paramsDigest(salt, name, shownParams(run)),
          },
        }
      : {}),
  };
  const id = newId();
  const now = Date.now();
  const kind = APPROVAL_CALLS[name]!;
  core.db.run(
    `INSERT INTO approval_requests (id, kind, status, target_type, target_id, target_name, operation, origin, summary, comment, requested_by, requesters, requested_at, expires_at, payload, payload_digest, salt, digest, preview)
     VALUES (?, ?, 'pending', 'App', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    kind,
    r.id,
    r.name,
    name,
    a.origin,
    `${name} on ${r.name}`,
    comment,
    user.id,
    JSON.stringify(tracedTo(user, r, a.origin, a.people)),
    now,
    expiresAt(a.policy.expires_hours, now),
    sealPayload(id, payload),
    paramsDigest(salt, name, run),
    salt,
    configDigest(salt, r),
    JSON.stringify(a.preview),
  );
  const row = rowOf(id)!;
  audit({
    action: 'approval.requested',
    actor: user,
    target: targetForAudit(row),
    details: { request_id: id, kind, operation: name, trigger: a.origin, required: a.policy.required },
  });
  nudge(id);
  tellOpened(row);
  return row;
}

/** A change that waits in a protected environment gets its request (the secret manager calls this as it stores the draft). */
export function requestForSecretChange(change: ChangeRow, by: User): RequestRow | undefined {
  const env = findEnv(change.env_id);
  if (!env) return undefined;
  const policy = policyFor({ type: SECRET_ENV, id: env.id });
  const id = newId();
  const now = Date.now();
  // a change a run made (a blueprint applying, a workflow's script) is also theirs who started the run,
  // and theirs who saved what ran when nobody pressed anything
  const { origin, people } = changeOrigin(by);
  const traced = new Set(people);
  for (const pid of [by.id, ...people]) {
    const maker = pid !== 'System' && getUser(pid)?.service_user ? storedData(pid).created_by : undefined;
    if (maker) traced.add(maker);
  }
  traced.delete('System');
  traced.delete(by.id);
  core.db.run(
    `INSERT INTO approval_requests (id, kind, status, target_type, target_id, target_name, operation, origin, summary, comment, requested_by, requesters, requested_at, expires_at, digest, change_id)
     VALUES (?, 'secret_change', 'pending', ?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    SECRET_ENV,
    env.id,
    env.name,
    origin,
    change.summary,
    change.comment,
    by.id,
    JSON.stringify([...traced]),
    now,
    expiresAt(policy?.expires_hours ?? APPROVAL_EXPIRES_DEFAULT_HOURS, now),
    change.draft_digest,
    change.id,
  );
  const row = rowOf(id)!;
  audit({
    action: 'approval.requested',
    actor: by,
    target: targetForAudit(row),
    details: {
      request_id: id,
      kind: 'secret_change',
      trigger: origin,
      change_id: change.id,
      env: env.slug,
      required: policy?.required ?? 1,
      names: change.items.map((i) => secretKey(i.path, i.name)).slice(0, 50),
    },
  });
  nudge(id);
  tellOpened(row, change.items.length);
  return row;
}

/** Who a request is carried out as: whoever asked, as they are now (gone, disabled, or their key revoked: nobody). */
function runnerOf(p: Payload): User | null {
  if (p.run_as.user_id === 'System') return SYSTEM_USER;
  // a CI job's credential: its rule's grant as the rule stands now, also once its 15 minutes are over (the job asked
  // in time); a rule changed, turned off or deleted since carries out nothing
  if (p.run_as.key?.startsWith(CI_KEY_PREFIX)) {
    const k = userForCiKey(p.run_as.key, { ended: true });
    return k && k.id === p.run_as.user_id ? k : null;
  }
  if (p.run_as.key) {
    const k = userForKey(p.run_as.key, p.run_as.ip);
    return k && k.id === p.run_as.user_id ? k : null;
  }
  const u = getUser(p.run_as.user_id);
  // seen from where they asked: an admin outside the policy's admin networks is no admin in the run either
  return u?.enabled ? asSeenFrom(u, p.run_as.ip) : null;
}

/** approved requests this engine is carrying out right now: the only ones the gates let through */
const starting = new Set<string>();
/** the request whose approved call this turn is inside of */
const carrying = new AsyncLocalStorage<string>();

/** The approved request this call carries out, when it is exactly that: this app, this call, these params, still this config. */
function carried(
  name: string,
  app_id: string,
  params: Record<string, unknown>,
  o: { moved?: boolean; type?: ApprovalTargetType } = {},
): RequestRow | undefined {
  const id = carrying.getStore();
  if (!id || !starting.has(id)) return undefined;
  const r = rowOf(id);
  if (!r || r.status !== 'approved' || r.run_id || r.target_type !== (o.type ?? 'App') || r.target_id !== app_id || r.operation !== name)
    return undefined;
  if (!sameHex(paramsDigest(r.salt, name, params), r.payload_digest)) return undefined;
  if (o.moved !== false && movedSince(r)) return undefined;
  return r;
}

export interface Decided {
  request: ApprovalRequest;
  run_id?: string;
}

/**
 * One approver's decision. A rejection closes the request. An approval is counted; with enough of them the call is
 * carried out before this returns (the run started, the change made), and when it cannot be, this approval is not kept
 * either. A request about something that changed since is closed as stale: nobody approves the config that took its
 * place without seeing it.
 */
export async function decide(id: string, user: User, decision: 'approve' | 'reject', o: { comment?: unknown } = {}): Promise<Decided> {
  // a decision is a person's, made where they see what they decide: never an AI client's
  if (currentVia() === 'mcp') throw new HttpError(403, { code: 'err.approvals.notOverMcp' });
  let r = rowOf(id);
  if (!r || !mayRead(r, user)) throw new HttpError(404, { code: 'err.approvals.noRequest' });
  if (r.status === 'pending' && (requesterGone(r) || r.expires_at <= Date.now())) {
    if (requesterGone(r)) close(r, 'withdrawn', 'requester_deactivated', undefined);
    else close(r, 'expired', 'timeout', undefined);
    r = rowOf(id)!;
  }
  if (r.status !== 'pending') throw new HttpError(409, { code: 'err.approvals.notWaiting', params: { status: r.status } });
  const bar = eligible(r, user);
  // i18n-dynamic: err.approvals.bar.
  if (bar) throw new HttpError(403, { code: `err.approvals.bar.${bar}` });
  if (decisionsOf(r).some((d) => d.user_id === user.id)) throw new HttpError(409, { code: 'err.approvals.bar.decided' });
  const comment = String(o.comment ?? '').slice(0, 1000);
  const mine: ApprovalDecision = { user_id: user.id, username: user.username, decision, ts: Date.now(), comment };

  if (decision === 'reject') {
    core.db.run('UPDATE approval_requests SET decisions = ? WHERE id = ?', JSON.stringify([...decisionsOf(r), mine]), r.id);
    close(r, 'rejected', 'rejected', user);
    return { request: requestOut(rowOf(id)!, user) };
  }

  if (movedSince(r)) {
    close(r, 'stale', 'config_changed', undefined);
    throw new HttpError(409, { code: 'err.approvals.changedSinceRequest' });
  }

  if (payloadLost(r)) {
    close(r, 'stale', 'payload_lost', undefined);
    throw new HttpError(409, { code: 'err.approvals.payloadLost' });
  }

  const before = r.decisions;
  const required = policyFor({ type: r.target_type, id: r.target_id })?.required ?? 1;
  // one transaction: the request read again, still waiting and still about this config, then the decision and, with
  // enough of them, the approval itself. Nothing else writes between the check and the mark.
  const enough = core.db.tx(() => {
    const cur = rowOf(id)!;
    if (cur.status !== 'pending') throw new HttpError(409, { code: 'err.approvals.notWaiting', params: { status: cur.status } });
    if (movedSince(cur)) throw new HttpError(409, { code: 'err.approvals.changedSinceRequest' });
    if (decisionsOf(cur).some((d) => d.user_id === user.id)) throw new HttpError(409, { code: 'err.approvals.bar.decided' });
    core.db.run('UPDATE approval_requests SET decisions = ? WHERE id = ?', JSON.stringify([...decisionsOf(cur), mine]), id);
    const counted = approvalsThatCount(rowOf(id)!);
    if (counted.length < required) return undefined;
    core.db.run("UPDATE approval_requests SET status = 'approved', closed_at = ?, closed_reason = 'approved' WHERE id = ?", Date.now(), id);
    return counted;
  });
  if (!enough) {
    audit({
      action: 'approval.approved',
      actor: user,
      target: targetForAudit(r),
      details: { request_id: id, kind: r.kind, approvals: approvalsThatCount(rowOf(id)!).length, required, status: 'pending' },
    });
    nudge(id);
    return { request: requestOut(rowOf(id)!, user) };
  }

  // it has its approvals: carried out now. Until that is done the request is `approved` and nobody else decides it;
  // when it cannot be done it waits again, without this approval.
  const undo = () =>
    core.db.run(
      "UPDATE approval_requests SET status = 'pending', closed_at = NULL, closed_reason = '', decisions = ? WHERE id = ? AND run_id IS NULL",
      before,
      id,
    );
  let run_id: string | undefined;
  try {
    if (r.kind === 'secret_change') applyPendingChange(r.change_id!, user, { expect_digest: r.digest });
    else if (isExecution(r.operation)) run_id = startApproved(r, enough);
    else await writeApproved(r);
  } catch (e) {
    undo();
    // the values it would write were sealed with a key this Core does not have
    if (r.kind === 'secret_change' && e instanceof HttpError && e.code === 'err.secrets.draftKeyIsGone') {
      close(rowOf(id)!, 'stale', 'payload_lost', undefined);
      throw new HttpError(409, { code: 'err.approvals.payloadLost' });
    }
    // the ground moved under it (a value a secret change replaces changed, the config was saved in the same breath)
    const moved = e instanceof HttpError && (r.kind === 'secret_change' ? e.status === 409 : e.code === 'err.approvals.noSuchApproval');
    if (moved) {
      close(rowOf(id)!, 'stale', 'config_changed', undefined);
      throw new HttpError(409, { code: 'err.approvals.changedSinceRequest' });
    }
    throw e;
  }
  if (!isExecution(r.operation)) dropPayload(id);
  audit({
    action: 'approval.approved',
    actor: user,
    target: targetForAudit(r),
    details: {
      request_id: id,
      kind: r.kind,
      approvals: enough.length,
      required,
      status: 'approved',
      ...(r.operation ? { operation: r.operation } : {}),
      ...(r.change_id ? { change_id: r.change_id } : {}),
    },
    run_id,
  });
  nudge(id);
  tellClosed(r, 'approved');
  return { request: requestOut(rowOf(id)!, user), run_id };
}

/** Start an approved run as whoever asked. Throws (and the approval is undone) when it cannot start now. */
function startApproved(r: RequestRow, by: ApprovalDecision[]): string {
  const p = payloadOf(r);
  const runner = runnerOf(p);
  if (!runner) throw new HttpError(409, { code: 'err.approvals.requesterGone' });
  starting.add(r.id);
  try {
    const run = carrying.run(r.id, () =>
      startExecution(r.operation, p.params, {
        user: runner,
        ...(p.parent ? { parent: p.parent } : {}),
        ...(p.run_as.ip ? { ip: p.run_as.ip } : {}),
        approval: { request_id: r.id, approved_by: by.map((d) => ({ id: d.user_id, username: d.username })) },
      }),
    );
    lockTarget(r, run.done);
    // the run records how it ended
    run.done.catch(() => {});
    return run.update.id;
  } finally {
    starting.delete(r.id);
  }
}

/** Make an approved change (a config save, a rename, a file, a delete) as whoever asked, through the call it stands for. */
async function writeApproved(r: RequestRow) {
  const p = payloadOf(r);
  const runner = runnerOf(p);
  if (!runner) throw new HttpError(409, { code: 'err.approvals.requesterGone' });
  starting.add(r.id);
  try {
    let passed = false;
    await carrying.run(r.id, async () => {
      await dispatch('write', r.operation, p.params, { user: runner, ...(p.run_as.ip ? { ip: p.run_as.ip } : {}) });
      passed = passedGate.delete(r.id);
    });
    // the call ended without ever reaching the gate (nothing changed any more): nothing was made, so nothing is approved
    if (!passed) throw new HttpError(403, { code: 'err.approvals.noSuchApproval' });
  } finally {
    starting.delete(r.id);
    passedGate.delete(r.id);
  }
}
/** approved changes that passed their gate in this turn */
const passedGate = new Set<string>();

export function withdraw(id: string, user: User): ApprovalRequest {
  const r = rowOf(id);
  if (!r || !mayRead(r, user)) throw new HttpError(404, { code: 'err.approvals.noRequest' });
  if (r.status !== 'pending') throw new HttpError(409, { code: 'err.approvals.notWaiting', params: { status: r.status } });
  const own = requestersOf(r).has(user.id);
  if (!own && !isAdmin(user)) throw new HttpError(403, { code: 'err.approvals.notYours' });
  close(r, 'withdrawn', own ? 'withdrawn' : 'withdrawn_by_admin', user);
  return requestOut(rowOf(id)!, user);
}

/** Everything a person asked for and that still waits is withdrawn (their account was turned off). */
export function withdrawRequestsOf(user_id: string, actor: AuditInput['actor']): number {
  // a secret change's request stores no payload ('{}'): only a run's request names who it runs as
  const runsAs = (r: RequestRow) => payloadOf(r).run_as?.user_id;
  const rows = core.db
    .all<RequestRow>("SELECT * FROM approval_requests WHERE status = 'pending'")
    .filter((r) => r.requested_by === user_id || runsAs(r) === user_id);
  for (const r of rows) close(r, 'withdrawn', 'requester_deactivated', actor);
  return rows.length;
}

/**
 * Whether nobody stands behind a request any more: the account that asked is gone or turned off. (Turning one off
 * withdraws what it asked for; Vigil 1.1.3 and older deleted accounts without that.)
 */
const requesterGone = (r: RequestRow) => r.requested_by !== 'System' && !getUser(r.requested_by)?.enabled;

/** Requests past their time expire; one whose secret change is no longer waiting, or whose app is gone, closes. */
function sweepApprovals(now = Date.now()) {
  for (const r of core.db.all<RequestRow>("SELECT * FROM approval_requests WHERE status = 'pending'")) {
    if (requesterGone(r)) {
      close(r, 'withdrawn', 'requester_deactivated', undefined);
      continue;
    }
    if (r.expires_at <= now) close(r, 'expired', 'timeout', undefined);
    else if (r.kind === 'secret_change' && getChange(r.change_id ?? '')?.status !== 'pending')
      close(r, 'withdrawn', 'change_closed', undefined);
    else if (r.target_type === 'App' && !findResource('App', r.target_id)) close(r, 'withdrawn', 'target_deleted', undefined);
    else if (r.target_type === SECRET_ENV && r.kind === PROTECTION && !findEnv(r.target_id))
      close(r, 'withdrawn', 'target_deleted', undefined);
  }
  // a secret environment that is gone has no policy
  for (const p of core.db.all<PolicyRow>('SELECT * FROM approval_policies WHERE target_type = ?', SECRET_ENV))
    if (!findEnv(p.target_id)) core.db.run('DELETE FROM approval_policies WHERE id = ?', p.id);
  sweepBreakGlass(now);
}

// ------------------------------------------------------------------ the gate every execution passes
/**
 * A deploy that names images, or tags to follow, writes them into the app's config before it deploys. Where
 * config changes wait, such a deploy waits too, also when deploys themselves do not.
 */
function savesConfig(name: string, params: Record<string, unknown>, policy: ApprovalPolicy): boolean {
  if (name !== 'DeployApp' || !policy.covers.includes('config')) return false;
  const given = (v: unknown) =>
    Array.isArray(v) ? v.length > 0 : v && typeof v === 'object' ? Object.keys(v).length > 0 : v !== undefined && v !== null && v !== '';
  return given(params.images) || given(params.image) || given(params.follow);
}
/** the deploy a roll back that names none goes back to (modules/apps.ts gives it: this file is below it) */
let undoesTo: (app: Resource) => string | undefined = () => undefined;
export const setUndoesTo = (f: typeof undoesTo) => void (undoesTo = f);
export function gateExecution(
  name: string,
  target: ResourceTarget,
  params: Record<string, unknown>,
  ctx: ApiContext,
): GateVerdict | undefined {
  const cover = APPROVAL_CALLS[name];
  if (!cover || target.type !== 'App') return undefined;
  // every deploy: what it started with is kept, for the diff the next request shows
  const noted = name === 'DeployApp' || name === 'RollbackApp' ? (run_id: string) => noteDeployStarted(run_id, target.id) : () => {};
  const policy = policyFor(target);
  if (!policy || !(policy.covers.includes(cover) || savesConfig(name, params, policy))) return { started: noted };
  if (ctx.approval) {
    // only a request this engine approved and is starting in this very turn, for this run and no other
    const r = carried(name, target.id, params);
    if (!r || r.id !== ctx.approval.request_id) throw new HttpError(403, { code: 'err.approvals.noSuchApproval' });
    return {
      mark: { approval_request: r.id, approved_by: ctx.approval.approved_by },
      started: (run_id) => {
        core.db.run('UPDATE approval_requests SET run_id = ? WHERE id = ?', run_id, r.id);
        noted(run_id);
      },
    };
  }
  // a CI job's own identity (a CI trust rule's credential) is CI asking, never a person's own click: it is traced to
  // whoever made or last changed the rule, and to whoever last saved the app, like every unattended deploy
  const ci = ctx.user.key_scope?.ci;
  // a call that comes with a script step's key is its run's
  const parent = ctx.parent ?? scriptRunOf(ctx.user);
  const { origin, people } = ci
    ? { origin: 'ci' as const, people: [...originOf(parent).people, ...ciRuleMakers(ci.rule_id)] }
    : originOf(parent);
  // break-glass is a person's own click: never what a workflow, a schedule, a webhook or a CI job starts
  const bg = origin === 'manual' ? breakGlassOf(ctx.user) : undefined;
  if (bg) {
    return {
      mark: { break_glass: bg.id },
      started: (run_id) => {
        noteBypass(bg, ctx.user, { type: 'App', id: target.id, name: targetNameOf(target) }, name, { run_id });
        noted(run_id);
      },
    };
  }
  return {
    hold: () => {
      const app = findResource('App', target.id)!;
      // a roll back that names no deploy is asked for with the one it means now, whatever is deployed before the decision
      if (name === 'RollbackApp' && params.history_id === undefined) params = { ...params, history_id: undoesTo(app) };
      const r = createAppRequest({
        operation: name,
        app,
        params,
        user: ctx.user,
        ip: ctx.ip,
        parent,
        origin,
        people,
        policy,
        preview: { after: declaration(app) },
      });
      throw new ApprovalPending({ id: r.id, status: 'pending' }, app.name);
    },
  };
}

// ------------------------------------------------------------------ the gate every change of an app passes
/** Where a change comes from, when it is made inside a run (a blueprint applying, a workflow's script). */
function changeOrigin(user: User): { origin: ApprovalOrigin; people: string[]; parent?: string } {
  const run_id = currentRun()?.run_id ?? scriptRunOf(user);
  // a change a CI job's credential makes (the values it asks to keep, the images its deploy writes into
  // the app) is CI asking, never a person's own click, and is traced to whoever made or last changed its rule, as its
  // deploys are (gateExecution): the rule's author never approves what their own job asks for
  const ci = user.key_scope?.ci;
  if (ci)
    return {
      origin: 'ci',
      people: [...new Set([...(run_id ? originOf(run_id).people : []), ...ciRuleMakers(ci.rule_id)])],
      ...(run_id ? { parent: run_id } : {}),
    };
  if (!run_id) return { origin: 'manual', people: [] };
  const above = originOf(run_id);
  return { ...above, origin: above.origin === 'manual' ? 'workflow' : above.origin, parent: run_id };
}

/**
 * A change of a protected app, as it would be stored (resources.ts calls this for a config save, a rename and a
 * delete, whoever makes them: the API, a blueprint, a leak made a secret) or as its file would be written
 * (`holdAppWrite`). It passes when nothing covers it, when it is an approved request being carried out, or inside its
 * maker's break-glass window. Otherwise it makes the request and throws `ApprovalPending`.
 */
function holdChange(name: string, app: Resource, params: Record<string, unknown>, user: User, preview: Preview) {
  const cover = APPROVAL_CALLS[name]!;
  // an approved run reads its config again part-way: a save in between would be deployed unseen
  const holder = locked.get(app.id);
  if (holder && carrying.getStore() !== holder)
    throw new HttpError(409, { code: 'err.approvals.approvedRunHoldsConfig', params: { name: app.name } });
  const policy = policyFor({ type: 'App', id: app.id });
  if (!policy || !policy.covers.includes(cover)) return;
  const mine = carrying.getStore();
  const run = mine ? rowOf(mine) : undefined;
  const approvedRun = run && isExecution(run.operation) && run.target_id === app.id && run.run_id ? run.run_id : undefined;
  // inside an approved run of this app: what the run itself saves is part of it. What it sets off (a workflow on its
  // event) was approved by nobody, and asks as any other change does
  if (approvedRun && currentRun()?.run_id === approvedRun) return;
  if (mine && !approvedRun) {
    const r = carried(name, app.id, params);
    if (!r) throw new HttpError(403, { code: 'err.approvals.noSuchApproval' });
    passedGate.add(r.id);
    return;
  }
  const { origin, people, parent } = changeOrigin(user);
  const bg = origin === 'manual' ? breakGlassOf(user) : undefined;
  if (bg) return void noteBypass(bg, user, { type: 'App', id: app.id, name: app.name }, name);
  const r = createAppRequest({ operation: name, app, params, user, ip: currentWriteIp(), parent, origin, people, policy, preview });
  throw new ApprovalPending({ id: r.id, status: 'pending' }, app.name);
}

/** The person's open break-glass window, for a change they make themselves: never one a workflow or a blueprint's run makes. */
export const ownBreakGlass = (user: User) => (changeOrigin(user).origin === 'manual' ? breakGlassOf(user) : undefined);

export function gateChange(c: ChangeAsked) {
  if (c.prev.type !== 'App') return;
  const app = c.prev as Resource;
  if (c.kind === 'delete') return holdChange('DeleteApp', app, { app: app.id }, c.user, { before: declaration(app), after: '' });
  if (c.kind === 'rename') {
    const next = { ...app, name: c.name } as Resource;
    return holdChange('RenameApp', app, { app: app.id, name: c.name }, c.user, {
      before: declaration(app, next),
      after: declaration(next, app),
    });
  }
  // links and alert settings decide nothing about what runs
  if (!c.changed.length || c.changed.every(quietField)) return;
  const next = { ...app, config: c.config } as Resource;
  holdChange('UpdateApp', app, { app: app.id, config: c.partial }, c.user, {
    before: declaration(app, next),
    after: declaration(next, app),
  });
}

const FILE_PREVIEW_MAX = 256 * 1024;
/** A file written into a protected app's folder or repository (modules/apps.ts WriteAppFile calls this before it writes). */
export function holdAppWrite(app: Resource, p: { file_path?: unknown; contents?: unknown; message?: unknown }, user: User) {
  const params = {
    app: app.id,
    file_path: String(p.file_path ?? ''),
    contents: String(p.contents ?? ''),
    ...(p.message ? { message: String(p.message) } : {}),
  };
  const text = params.contents.length > FILE_PREVIEW_MAX ? params.contents.slice(0, FILE_PREVIEW_MAX) : params.contents;
  holdChange('WriteAppFile', app, params, user, {
    after: declaration(app),
    file: { path: params.file_path, before: '', after: withoutLeaks(text, app) },
  });
}

// an approved run holds its app's config until it ends (the run's own writes pass: a CI's image, a followed tag)
const locked = new Map<string, string>();
function lockTarget(r: RequestRow, done: Promise<unknown>) {
  locked.set(r.target_id, r.id);
  const free = () => {
    if (locked.get(r.target_id) === r.id) locked.delete(r.target_id);
  };
  done.then(free, free);
}

// ------------------------------------------------------------------ the gate every change of a protection passes
/** The protection in force on a target: an app's policy; a protected secret environment's (the admins, one of them, when it has none of its own). */
export interface Standing {
  required: number;
  /** approver groups by id; none: whoever holds Manage on the app (a secret environment: the admins) */
  groups: string[];
  covers: ApprovalCover[];
  expires_hours: number;
}
function standingOf(t: { type: string; id: string }): Standing | undefined {
  const pol = policyFor(t);
  if (t.type === SECRET_ENV) {
    if (!findEnv(t.id)?.protected) return undefined;
    return {
      required: pol?.required ?? 1,
      groups: pol?.approver_groups.map((g) => g.id) ?? [],
      covers: [],
      expires_hours: pol?.expires_hours ?? APPROVAL_EXPIRES_DEFAULT_HOURS,
    };
  }
  return pol
    ? { required: pol.required, groups: pol.approver_groups.map((g) => g.id), covers: pol.covers, expires_hours: pol.expires_hours }
    : undefined;
}
/** What a checked policy would be once stored, as a protection. */
export const standingFrom = (c: PolicyChecked): Standing => ({
  required: c.required,
  groups: c.approver_groups,
  covers: c.covers,
  expires_hours: c.expires_hours,
});
/** A protected environment with no policy of its own: one admin approves. */
export const STANDING_BARE: Standing = { required: 1, groups: [], covers: [], expires_hours: APPROVAL_EXPIRES_DEFAULT_HOURS };

/**
 * In what a protection would be weaker than the one in force: `removed` (nothing protects it any more), `required`
 * (fewer approvals), `covers` (something it covered no longer waits), `approvers` (someone may approve who could not).
 * Nothing in force is weakened by nothing: a first policy, and any policy of an unprotected environment, is free.
 *
 * Approvers are narrowed only by naming fewer of the groups already named. Every other change of who approves counts
 * as widening, also the one that looks stricter (from "whoever manages the app" to a group): a group holds whoever its
 * maker put in it. How long a request waits is no protection, and changes freely.
 */
function weakenings(was: Standing | undefined, next: Standing | undefined): string[] {
  if (!was) return [];
  if (!next) return ['removed'];
  const out: string[] = [];
  if (next.required < was.required) out.push('required');
  if (was.covers.some((c) => !next.covers.includes(c))) out.push('covers');
  const a = new Set(was.groups);
  const b = new Set(next.groups);
  const same = a.size === b.size && [...a].every((g) => b.has(g));
  const narrowed = a.size > 0 && b.size > 0 && [...b].every((g) => a.has(g));
  if (!same && !narrowed) out.push('approvers');
  return out;
}
const standingShape = (s: Standing | undefined) =>
  s ? { required: s.required, groups: [...new Set(s.groups)].sort(), covers: [...s.covers].sort(), expires_hours: s.expires_hours } : null;
const standingDigest = (salt: string, s: Standing | undefined) =>
  createHmac('sha256', salt)
    .update(`protection\n${canonical(standingShape(s))}`)
    .digest('hex');
/** A protection as a request's page shows it, before and after: the API's own field names, groups by name. */
function standingText(s: Standing | undefined, o: { deleted?: boolean } = {}): string {
  if (!s) return `protected: false\n${o.deleted ? 'deleted: true\n' : ''}`;
  const groups = s.groups.map((id) => groupRow(id)?.name || '(a deleted group)');
  return `protected: true\nrequired: ${s.required}\napprover_groups: [${groups.join(', ')}]\n${s.covers.length ? `covers: [${s.covers.join(', ')}]\n` : ''}expires_hours: ${s.expires_hours}\n`;
}
const PROTECTION_WORDS: Record<string, (name: string) => string> = {
  SetApprovalPolicy: (n) => `Weaken the approval policy of ${n}`,
  DeleteApprovalPolicy: (n) => `Remove the approval policy of ${n}`,
  UpdateSecretEnvironment: (n) => `Unprotect the secret environment ${n}`,
  DeleteSecretEnvironment: (n) => `Delete the protected secret environment ${n}`,
};

/**
 * A change of a target's protection, as it would be stored (SetApprovalPolicy, DeleteApprovalPolicy, and
 * UpdateSecretEnvironment and DeleteSecretEnvironment where they take a protected environment's protection away).
 * `next` is the protection the change leaves (none: unprotected). It passes when it weakens nothing, when it is an
 * approved request being carried out, or inside its maker's break-glass window (audited there). Otherwise it makes
 * the request, which someone else decides under the policy in force, and throws `ApprovalPending`. Returns in what
 * the change that passed is weaker (for the audit event of the write).
 */
export function holdProtection(
  operation: (typeof PROTECTION_CALLS)[number],
  target: ApprovalTarget,
  params: Record<string, unknown>,
  user: User,
  next: Standing | undefined,
  o: { deleted?: boolean } = {},
): string[] {
  const was = standingOf(target);
  const weaker = weakenings(was, next);
  if (!was || !weaker.length) return [];
  const name = targetNameOf(target);
  if (carrying.getStore()) {
    const r = carried(operation, target.id, params, { type: target.type });
    if (!r) throw new HttpError(403, { code: 'err.approvals.noSuchApproval' });
    passedGate.add(r.id);
    return weaker;
  }
  const { origin, people, parent } = changeOrigin(user);
  const bg = origin === 'manual' ? breakGlassOf(user) : undefined;
  if (bg) {
    noteBypass(bg, user, { type: target.type, id: target.id, name }, operation, { changes: weaker });
    return weaker;
  }
  // the same thing asked again while it waits is the request there is
  for (const p of pendingOn(target)) {
    if (
      p.kind === PROTECTION &&
      p.operation === operation &&
      p.requested_by === user.id &&
      sameHex(paramsDigest(p.salt, operation, params), p.payload_digest) &&
      !movedSince(p)
    ) {
      if (!payloadLost(p)) throw new ApprovalPending({ id: p.id, status: 'pending' }, name, 'err.approvals.protectionWaits');
      close(p, 'stale', 'payload_lost', undefined);
    }
  }
  const salt = randomBytes(32).toString('hex');
  const ip = currentWriteIp();
  const stepKey = !!scriptRunOf(user) && !limitedKey(user);
  const payload: Payload = {
    params,
    ...(parent ? { parent } : {}),
    run_as: { user_id: user.id, ...(user.key_scope && !stepKey ? { key: user.key_scope.key } : {}), ...(ip && !stepKey ? { ip } : {}) },
  };
  const traced = new Set(people);
  for (const pid of [user.id, ...people]) {
    const maker = pid !== 'System' && getUser(pid)?.service_user ? storedData(pid).created_by : undefined;
    if (maker) traced.add(maker);
  }
  traced.delete('System');
  traced.delete(user.id);
  const id = newId();
  const now = Date.now();
  const preview: Preview = { before: standingText(was), after: standingText(next, o) };
  core.db.run(
    `INSERT INTO approval_requests (id, kind, status, target_type, target_id, target_name, operation, origin, summary, comment, requested_by, requesters, requested_at, expires_at, payload, payload_digest, salt, digest, preview)
     VALUES (?, ?, 'pending', ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    PROTECTION,
    target.type,
    target.id,
    name,
    operation,
    origin,
    (PROTECTION_WORDS[operation] ?? ((n: string) => `${operation} on ${n}`))(name),
    user.id,
    JSON.stringify([...traced]),
    now,
    expiresAt(was.expires_hours, now),
    sealPayload(id, payload),
    paramsDigest(salt, operation, params),
    salt,
    standingDigest(salt, was),
    JSON.stringify(preview),
  );
  const row = rowOf(id)!;
  audit({
    action: 'approval.requested',
    actor: user,
    target: targetForAudit(row),
    details: { request_id: id, kind: PROTECTION, operation, trigger: origin, required: was.required, changes: weaker },
  });
  nudge(id);
  tellOpened(row);
  throw new ApprovalPending({ id, status: 'pending' }, name, 'err.approvals.protectionWaits');
}
/** The request to weaken a target's protection that waits now, if any (its page says so). */
export const protectionWaiting = (t: { type: string; id: string }): string | undefined =>
  pendingOn(t).find((r) => r.kind === PROTECTION)?.id;

// ------------------------------------------------------------------ break-glass
interface BreakGlassRow {
  id: string;
  user_id: string;
  reason: string;
  started_at: number;
  expires_at: number;
  ended_at: number | null;
  ended_reason: string;
  ended_by: string;
  bypassed: number;
}
const rowToBreakGlass = (r: BreakGlassRow): BreakGlass => ({
  ...r,
  username: usernameOf(r.user_id),
  ended_by: r.ended_by ? usernameOf(r.ended_by) || r.ended_by : '',
});
type AlertHooks = { raise: (bg: BreakGlass, ip: string) => void; resolve: (bg: BreakGlass) => void };
let alerts: AlertHooks = { raise: () => {}, resolve: () => {} };
/** modules/approvals.ts gives the alert (alerts.ts is a module; this file is below it) */
export const setBreakGlassAlerts = (a: AlertHooks) => void (alerts = a);

const openRows = () => core.db.all<BreakGlassRow>('SELECT * FROM break_glass WHERE ended_at IS NULL ORDER BY started_at');

/** The window this caller has open now, if they are (still) an admin acting as themselves. */
export function breakGlassOf(user: User, now = Date.now()): BreakGlass | undefined {
  // an API key (a limited one is no admin; a whole one is not the person at their desk), a service user and an AI
  // client bypass nothing
  if (!isAdmin(user) || user.service_user || user.key_scope || currentVia() === 'mcp') return undefined;
  const r = core.db.get<BreakGlassRow>('SELECT * FROM break_glass WHERE user_id = ? AND ended_at IS NULL', user.id);
  if (!r) return undefined;
  if (r.expires_at <= now) {
    endBreakGlass(r.id, { reason: 'expired' });
    return undefined;
  }
  return rowToBreakGlass(r);
}
export const activeBreakGlass = (now = Date.now()): BreakGlass[] => {
  sweepBreakGlass(now);
  return openRows().map(rowToBreakGlass);
};
export const listBreakGlass = (limit = 100): BreakGlass[] =>
  core.db
    .all<BreakGlassRow>('SELECT * FROM break_glass ORDER BY started_at DESC LIMIT ?', Math.min(Math.max(limit, 1), 500))
    .map(rowToBreakGlass);

/** The reason and the length a window is asked with: checked before anything else is (who they are, their password). */
export function checkBreakGlass(p: { reason?: unknown; minutes?: unknown }): { reason: string; minutes: number } {
  const reason = String(p.reason ?? '').trim();
  if (reason.length < BREAK_GLASS_REASON_MIN || reason.length > BREAK_GLASS_REASON_MAX)
    throw new HttpError(400, {
      code: 'err.approvals.breakGlassReason',
      params: { min: BREAK_GLASS_REASON_MIN, max: BREAK_GLASS_REASON_MAX },
    });
  const minutes = Number(p.minutes);
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > BREAK_GLASS_MAX_MINUTES)
    throw new HttpError(400, { code: 'err.approvals.breakGlassMinutes', params: { max: BREAK_GLASS_MAX_MINUTES } });
  return { reason, minutes };
}

/** Checked by the caller already: an admin, signed in themselves, proven again. */
export function startBreakGlass(user: User, p: { reason?: unknown; minutes?: unknown }, ip: string | undefined): BreakGlass {
  const { reason, minutes } = checkBreakGlass(p);
  if (breakGlassOf(user)) throw new HttpError(409, { code: 'err.approvals.breakGlassAlreadyOpen' });
  const id = newId();
  const now = Date.now();
  core.db.run(
    'INSERT INTO break_glass (id, user_id, reason, started_at, expires_at) VALUES (?, ?, ?, ?, ?)',
    id,
    user.id,
    reason,
    now,
    now + minutes * MINUTE_MS,
  );
  const bg = rowToBreakGlass(core.db.get<BreakGlassRow>('SELECT * FROM break_glass WHERE id = ?', id)!);
  audit({
    action: 'break_glass.started',
    actor: user,
    target: { type: 'User', id: user.id, name: user.username },
    details: { break_glass_id: id, reason, minutes },
  });
  alerts.raise(bg, ip ?? '');
  nudge('');
  return bg;
}

export function endBreakGlass(id: string, o: { by?: User; reason?: string } = {}): BreakGlass | undefined {
  const reason = o.reason ?? 'ended';
  const done = core.db.run(
    'UPDATE break_glass SET ended_at = ?, ended_reason = ?, ended_by = ? WHERE id = ? AND ended_at IS NULL',
    Date.now(),
    reason,
    o.by?.id ?? '',
    id,
  ).changes as number;
  if (!done) return undefined;
  const bg = rowToBreakGlass(core.db.get<BreakGlassRow>('SELECT * FROM break_glass WHERE id = ?', id)!);
  audit({
    action: 'break_glass.ended',
    actor: o.by,
    target: { type: 'User', id: bg.user_id, name: bg.username },
    details: { break_glass_id: id, reason, count: bg.bypassed },
  });
  alerts.resolve(bg);
  nudge('');
  return bg;
}

function sweepBreakGlass(now = Date.now()) {
  for (const r of openRows()) {
    const u = getUser(r.user_id);
    if (r.expires_at <= now) endBreakGlass(r.id, { reason: 'expired' });
    else if (!u || !u.enabled) endBreakGlass(r.id, { reason: 'deactivated' });
    else if (!isAdmin(u)) endBreakGlass(r.id, { reason: 'demoted' });
  }
}
/** A person's window ends with their account (lifecycle.ts onDeactivated). */
export function endBreakGlassOf(user_id: string, reason: string) {
  for (const r of openRows()) if (r.user_id === user_id) endBreakGlass(r.id, { reason });
}

/** An action that went through without an approval: counted on the window, written to the audit log with its id. */
export function noteBypass(
  bg: BreakGlass,
  user: User,
  target: { type: string; id: string; name?: string },
  operation: string,
  o: { run_id?: string; names?: string[]; changes?: string[] } = {},
) {
  core.db.run('UPDATE break_glass SET bypassed = bypassed + 1 WHERE id = ?', bg.id);
  audit({
    action: 'approval.bypassed',
    actor: user,
    target,
    details: {
      break_glass_id: bg.id,
      operation,
      reason: bg.reason,
      ...(o.names ? { names: o.names.slice(0, 50) } : {}),
      ...(o.changes ? { changes: o.changes } : {}),
    },
    run_id: o.run_id,
  });
  nudge('');
}

// ------------------------------------------------------------------ wiring
let timer: ReturnType<typeof setInterval> | undefined;
/** Start listeners and expiry checks once at boot. */
export function startApprovals() {
  sealOldPayloads();
  bus.on((e) => {
    if (e.type === 'run' && e.run.status === 'Complete') noteDeployEnded(e.run.id, e.run.success);
    // a deleted app takes its policy, its requests and its last deploy's record with it
    if (e.type === 'resource' && e.deleted && e.target.type === 'App') {
      for (const r of pendingOn(e.target)) close(r, 'withdrawn', 'target_deleted', undefined);
      core.db.run("DELETE FROM approval_policies WHERE target_type = 'App' AND target_id = ?", e.target.id);
      core.db.run('DELETE FROM approval_deployed WHERE target_id = ?', e.target.id);
      nudge('');
    }
  });
  // an expiry is seen within a few seconds whatever the hour is set to (a decision checks the time itself)
  timer = setInterval(
    () => {
      try {
        sweepApprovals();
      } catch (e) {
        log.error('The approvals sweep failed', e);
      }
    },
    Math.min(15_000, Math.max(250, Math.min(HOUR_MS, MINUTE_MS) / 4)),
  );
  timer.unref();
}
