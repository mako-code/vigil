/**
 * Approvals and break-glass: the calls (the engine is ../approvals.ts).
 *
 *   policies       GetApprovalPolicy · ListApprovalPolicies · SetApprovalPolicy · DeleteApprovalPolicy
 *   requests       ListApprovalRequests · GetApprovalRequest · ApproveRequest · RejectRequest · WithdrawApprovalRequest
 *   break-glass    GetBreakGlass · ListBreakGlass · StartBreakGlass · EndBreakGlass
 *
 * A request is made by the call it stands for (a deploy of a protected app answers 202 with `approval_request`; a
 * change in a protected secret environment answers `pending`), never by a call of its own.
 */
import { APPROVAL_COVERS, BREAK_GLASS_MAX_MINUTES, secretKey, type ApprovalTarget, type ResourceTarget, type User } from '@vigil/shared';
import { beforeFailed } from './apps.ts';
import { read, setExecutionGate, write } from '../api.ts';
import {
  activeBreakGlass,
  breakGlassOf,
  ownBreakGlass,
  checkBreakGlass,
  checkPolicy,
  decide,
  deletePolicy,
  endBreakGlass,
  endBreakGlassOf,
  gateChange,
  gateExecution,
  setUndoesTo,
  holdProtection,
  listBreakGlass,
  listPolicies,
  listRequests,
  mayDecideNow,
  mayReadRequest,
  noteBypass,
  policyFor,
  protectionWaiting,
  requestDetail,
  requestForSecretChange,
  resolveTarget,
  setBreakGlassAlerts,
  setDeclarationWriter,
  setPolicy,
  setRequestAlerts,
  standingFrom,
  STANDING_BARE,
  startBreakGlass,
  withdraw,
  withdrawRequestsOf,
} from '../approvals.ts';
import { setAlertAudience } from '../alert-audience.ts';
import { confirmItIsYou, strongProofAsks } from '../auth-extra.ts';
import { currentVia } from '../call-origin.ts';
import { onDeactivated } from '../lifecycle.ts';
import { can, isAdmin, requireAdmin } from '../permissions.ts';
import { setChangeGate } from '../resources.ts';
import { hasCapability } from '../roles.ts';
import { findEnv, noteChangeApproval, onSecretChangePending, setSecretChangeGate } from '../secret-store.ts';
import { recordWrite } from '../updates.ts';
import { getUser, HttpError } from '../users.ts';
import { raiseAlert, resolveAlert } from './alerts.ts';
import { yamlFor } from './resources-api.ts';

const SYS: ResourceTarget = { type: 'System', id: '' };
/** where a write about a target is recorded: on the app itself; a secret environment's with the system's */
const recordOn = (t: ApprovalTarget): ResourceTarget => (t.type === 'App' ? { type: 'App', id: t.id } : SYS);

/** Who sets a target's policy: an admin; for a secret environment also whoever manages environments. */
function requirePolicyAdmin(user: User, t: ApprovalTarget) {
  if (t.type === 'SecretEnvironment' && hasCapability(user, 'secrets.environments.manage')) return;
  requireAdmin(user);
}
const mayReadTarget = (user: User, t: ApprovalTarget) => t.type === 'SecretEnvironment' || can(user, { type: 'App', id: t.id }, 'View');
const maySet = (user: User, t: ApprovalTarget) => {
  try {
    requirePolicyAdmin(user, t);
    return true;
  } catch {
    return false;
  }
};

export function registerApprovals() {
  setDeclarationWriter(yamlFor);
  setExecutionGate(gateExecution);
  setUndoesTo(beforeFailed);
  setChangeGate(gateChange);
  setBreakGlassAlerts({
    raise: (bg, ip) =>
      void raiseAlert(
        SYS,
        'BreakGlass',
        'Critical',
        {
          user: bg.username,
          user_id: bg.user_id,
          reason: bg.reason,
          minutes: Math.max(1, Math.round((bg.expires_at - bg.started_at) / 60_000)),
          until: bg.expires_at,
          ip,
        },
        { key: bg.id },
      ),
    resolve: (bg) => void resolveAlert(SYS, 'BreakGlass', bg.id, { data: { ended_reason: bg.ended_reason, bypassed: bg.bypassed } }),
  });

  // a request that waits tells the people who decide it: an ApprovalRequested alert on the app (so its server's
  // maintenance and a channel's resource filters apply), or on the system for a secret environment. It is open while
  // the request waits; it says who asked and what, never a value (a secret change: how many names, not which).
  const alertOn = (t: { type: string; id: string }): ResourceTarget => (t.type === 'App' ? { type: 'App', id: t.id } : SYS);
  setRequestAlerts({
    opened: (n) =>
      void raiseAlert(
        alertOn(n.target),
        'ApprovalRequested',
        'Warning',
        {
          request_id: n.id,
          kind: n.kind,
          operation: n.operation,
          origin: n.origin,
          user: n.requested_by,
          required: n.required,
          // a system alert carries the environment's name itself (an app's is its target's)
          ...(n.target.type === 'SecretEnvironment'
            ? { name: n.target_name, env: n.target_name, ...(n.names !== undefined ? { names: n.names } : {}) }
            : {}),
        },
        { key: n.id },
      ),
    closed: (n, status) => void resolveAlert(alertOn(n.target), 'ApprovalRequested', n.id, { data: { status } }),
  });
  // while it waits it is for whoever may decide it now (not whoever asked, not someone who decided already); once it
  // is closed, for whoever may read the request
  setAlertAudience('ApprovalRequested', (user, data) => {
    const id = String(data.request_id ?? '');
    return data.status ? mayReadRequest(id, user) : mayDecideNow(id, user);
  });

  // a protected environment's change waits, unless whoever makes it has a break-glass window open
  setSecretChangeGate(({ env, user, items }) => {
    if (!env.protected) return 'apply';
    const bg = ownBreakGlass(user);
    if (!bg) return 'pending';
    noteBypass(bg, user, { type: 'SecretEnvironment', id: env.id, name: env.name }, 'SetSecrets', {
      names: items.map((i) => secretKey(i.path, i.name)),
    });
    return 'apply';
  });
  onSecretChangePending((change, by) => {
    const r = requestForSecretChange(change, by);
    if (r) noteChangeApproval(change.id, r.id);
  });
  // an account turned off: what it asked for no longer waits, and its break-glass window ends
  onDeactivated((u, by) => {
    withdrawRequestsOf(u.id, by);
    endBreakGlassOf(u.id, 'deactivated');
  });

  // ---------------------------------------------------------------- policies
  read(
    'GetApprovalPolicy',
    (p: { target?: unknown }, ctx) => {
      const t = resolveTarget(p.target);
      // (said by the name or id asked for, never the other)
      if (!mayReadTarget(ctx.user, t))
        throw new HttpError(404, { code: 'err.noTypeNamed', params: { type: t.type, ref: String((p.target as { id?: unknown }).id) } });
      const policy = policyFor(t) ?? null;
      // a secret environment is protected by its own switch; an app by having a policy
      return {
        policy,
        protected: t.type === 'SecretEnvironment' ? !!findEnv(t.id)?.protected : !!policy,
        may_set: maySet(ctx.user, t),
        waiting: protectionWaiting(t) ?? null,
      };
    },
    {
      summary:
        "A target's approval policy: who approves, how many, what it covers. `protected` says whether what it covers (for a secret environment: its changes) waits for approval. `waiting`: the request to weaken this protection that waits now, if any.",
      params: { target: '{ type: App | SecretEnvironment, id }' },
    },
  );
  read('ListApprovalPolicies', (_p, ctx) => listPolicies().filter((p) => mayReadTarget(ctx.user, p.target)), {
    summary: 'Every approval policy on something you may read.',
  });
  write(
    'SetApprovalPolicy',
    (p: { target?: unknown; approver_groups?: unknown; required?: unknown; covers?: unknown; expires_hours?: unknown }, ctx) => {
      const t = resolveTarget(p.target);
      requirePolicyAdmin(ctx.user, t);
      // a policy is set by a person who sees it: an AI client asks, it never decides who decides
      if (currentVia() === 'mcp') throw new HttpError(403, { code: 'err.approvals.notOverMcp' });
      const next = checkPolicy(t, p);
      // fewer approvals, less covered, other approvers: someone else decides that, under the policy in force
      const weaker = holdProtection('SetApprovalPolicy', t, { target: { type: t.type, id: t.id }, ...next }, ctx.user, standingFrom(next));
      const { policy, was } = setPolicy(t, next, ctx.user);
      const who = policy.approver_groups.length
        ? policy.approver_groups.map((g) => g.name).join(' or ')
        : t.type === 'App'
          ? 'those who manage it'
          : 'the admins';
      const words = `${policy.required} of ${who} approve${policy.covers.length ? `; covers: ${policy.covers.join(', ')}` : ''}; requests close after ${policy.expires_hours} h`;
      recordWrite(
        'SetApprovalPolicy',
        recordOn(t),
        ctx.user,
        `${was ? 'Changed' : 'Set'} the approval policy of ${policy.target_name}: ${words}`,
        {},
        {
          target: { type: t.type, id: t.id, name: policy.target_name },
          details: {
            policy: 'approval',
            groups: policy.approver_groups.map((g) => g.name),
            required: policy.required,
            changes: policy.covers,
            ...(was ? { was: was.required } : {}),
            ...(weaker.length ? { reason: `weakened: ${weaker.join(', ')}` } : {}),
          },
        },
      );
      return policy;
    },
    {
      summary: `Protect an app (what the policy covers then waits for approval), or say who approves a protected secret environment's changes. \`approver_groups\`: Vigil groups whose members decide (none: whoever holds Manage on the app; for a secret environment the admins). \`required\`: how many must approve (1 to 5). \`covers\` (an app): ${APPROVAL_COVERS.join(', ')}; deploy and destroy when not said. A first policy, and a change that only tightens one, applies at once. A change that weakens the protection in force (fewer approvals, less covered, other approvers) answers 202 with \`approval_request\`: someone else decides it under the policy as it is, or you make it inside a break-glass window. Admins only; for a secret environment also a role that manages secret environments (\`secrets.environments.manage\`).`,
      params: { target: '{ type, id }', approver_groups: 'string[]?', required: 'number?', covers: 'string[]?', expires_hours: 'number?' },
    },
  );
  write(
    'DeleteApprovalPolicy',
    (p: { target?: unknown }, ctx) => {
      const t = resolveTarget(p.target);
      requirePolicyAdmin(ctx.user, t);
      if (currentVia() === 'mcp') throw new HttpError(403, { code: 'err.approvals.notOverMcp' });
      if (!policyFor(t)) throw new HttpError(404, { code: 'err.approvals.noPolicy' });
      // an app without its policy is unprotected; a protected environment without one is the admins' again
      const weaker = holdProtection(
        'DeleteApprovalPolicy',
        t,
        { target: { type: t.type, id: t.id } },
        ctx.user,
        t.type === 'SecretEnvironment' ? STANDING_BARE : undefined,
      );
      const was = deletePolicy(t, ctx.user);
      if (!was) throw new HttpError(404, { code: 'err.approvals.noPolicy' });
      recordWrite(
        'DeleteApprovalPolicy',
        recordOn(t),
        ctx.user,
        `Removed the approval policy of ${was.target_name}${t.type === 'SecretEnvironment' ? '' : ': it is no longer protected'}`,
        {},
        {
          target: { type: t.type, id: t.id, name: was.target_name },
          details: { policy: 'approval', was: was.required, ...(weaker.length ? { reason: `weakened: ${weaker.join(', ')}` } : {}) },
        },
      );
      return { ok: true };
    },
    {
      summary:
        "Remove a target's approval policy. An app is then no longer protected, and requests that waited on it are withdrawn. Where the policy protects something now, removing it answers 202 with `approval_request`: someone else decides it under the policy as it is, or you remove it inside a break-glass window. Admins only; for a secret environment also a role that manages secret environments (\`secrets.environments.manage\`).",
      params: { target: '{ type, id }' },
    },
  );

  // ---------------------------------------------------------------- requests
  read(
    'ListApprovalRequests',
    (p: { status?: string; mine?: boolean; decidable?: boolean; target?: unknown; limit?: number }, ctx) =>
      listRequests(ctx.user, {
        status: p.status,
        mine: !!p.mine,
        decidable: !!p.decidable,
        target: p.target ? resolveTarget(p.target) : undefined,
        limit: p.limit,
      }),
    {
      summary:
        'Approval requests you asked for, may decide, or that are on something you may read; waiting ones first. `decidable`: only those you may decide now.',
      params: {
        status: 'pending | approved | rejected | withdrawn | expired | stale ?',
        mine: 'boolean?',
        decidable: 'boolean?',
        target: '{ type, id }?',
        limit: 'number?',
      },
    },
  );
  read('GetApprovalRequest', (p: { id?: string }, ctx) => requestDetail(String(p.id ?? ''), ctx.user), {
    summary:
      "One request: who asked and when, its decisions, and what it is about. An app's: the call's params and the config before and after, as YAML with secrets masked; a secret change's: its names (never a value).",
    params: { id: 'string' },
  });
  write(
    'ApproveRequest',
    async (p: { id?: string; comment?: string }, ctx) => {
      const r = await decide(String(p.id ?? ''), ctx.user, 'approve', { comment: p.comment });
      const q = r.request;
      const done =
        q.status !== 'approved'
          ? ''
          : r.run_id
            ? `: the run started (run ${r.run_id})`
            : q.kind === 'secret_change'
              ? ': the change is applied'
              : ': the change is made';
      recordWrite(
        'ApproveRequest',
        recordOn(q.target),
        ctx.user,
        `Approved ${q.summary}, asked for by ${q.requested_by_name || 'someone no longer here'} (${q.approvals} of ${q.required})${done}`,
      );
      return r;
    },
    {
      summary:
        "Approve a request. You are one of its approvers, did not ask for it yourself, and hold Operate on its app (a secret change: View on its names). With enough approvals it is carried out as whoever asked: the run starts (`run_id`), or the change is made. Refused, and the request closed as stale, when the config (or the secret change's ground) is no longer what was asked about. Never through MCP.",
      params: { id: 'string', comment: 'string?' },
    },
  );
  write(
    'RejectRequest',
    async (p: { id?: string; comment?: string }, ctx) => {
      const r = await decide(String(p.id ?? ''), ctx.user, 'reject', { comment: p.comment });
      recordWrite(
        'RejectRequest',
        recordOn(r.request.target),
        ctx.user,
        `Rejected ${r.request.summary}, asked for by ${r.request.requested_by_name || 'someone no longer here'}`,
      );
      return r;
    },
    {
      summary: 'Turn a request down: it closes, and nothing runs. The same people who may approve may reject. Never through MCP.',
      params: { id: 'string', comment: 'string?' },
    },
  );
  write(
    'WithdrawApprovalRequest',
    (p: { id?: string }, ctx) => {
      const q = withdraw(String(p.id ?? ''), ctx.user);
      recordWrite('WithdrawApprovalRequest', recordOn(q.target), ctx.user, `Withdrew the request for ${q.summary}`);
      return { request: q };
    },
    { summary: "Take back a request you made (or, as an admin, anyone's) while it waits.", params: { id: 'string' } },
  );

  // ---------------------------------------------------------------- break-glass
  const seesAll = (u: User) => isAdmin(u) || hasCapability(u, 'audit.read');
  const mayStart = (u: User) => isAdmin(u) && !u.key_scope && !u.service_user && currentVia() !== 'mcp';
  read(
    'GetBreakGlass',
    (_p, ctx) => {
      const mine = breakGlassOf(ctx.user) ?? null;
      const fresh = getUser(ctx.user.id);
      return {
        mine,
        active: seesAll(ctx.user) ? activeBreakGlass() : mine ? [mine] : [],
        may_start: mayStart(ctx.user),
        // what starting one asks of this account: everything it has (auth-extra.ts `strongProof`). The dialog shows
        // these fields and no others
        asks: fresh ? strongProofAsks(fresh) : { password: false, code: false, key: false, recent: true },
        max_minutes: BREAK_GLASS_MAX_MINUTES,
      };
    },
    {
      summary:
        'Your open break-glass window, if any (`mine`), and for admins and auditors every open one. `asks` says what starting one asks of your account: `password`, a `code` from your authenticator or a touch of a `key` as the second step, or (`recent`) a sign-in of the last 10 minutes for an account with none of them.',
    },
  );
  read(
    'ListBreakGlass',
    (p: { limit?: number }, ctx) => {
      if (!seesAll(ctx.user)) throw new HttpError(403, { code: 'err.approvals.breakGlassHistoryIsAdmins' });
      return listBreakGlass(Number(p.limit) || 100);
    },
    {
      summary: 'Break-glass windows, newest first: who, why, from when to when, and how many actions went through. Admins and auditors.',
      params: { limit: 'number?' },
    },
  );
  write(
    'StartBreakGlass',
    async (p: { reason?: string; minutes?: number; password?: string; code?: string; assertion?: object }, ctx) => {
      // an admin, themselves: not a key (not even a whole one), not a service user, not an AI client
      if (!isAdmin(ctx.user)) throw new HttpError(403, { code: 'err.approvals.breakGlassIsAdmins' });
      if (!mayStart(ctx.user)) throw new HttpError(403, { code: 'err.approvals.breakGlassSignedIn' });
      // no window without a reason, whoever asks and whatever else they sent
      checkBreakGlass(p);
      // who they are, proven again now with everything the account has (auth-extra.ts `strongProof`): the password and
      // a second step together where it has both, never a recovery code
      await confirmItIsYou(p, ctx, { strong: true });
      const bg = startBreakGlass(ctx.user, p, ctx.ip);
      recordWrite(
        'StartBreakGlass',
        SYS,
        ctx.user,
        `${ctx.user.username} started break-glass for ${Math.max(1, Math.round((bg.expires_at - bg.started_at) / 60_000))} min: ${bg.reason}`,
      );
      return bg;
    },
    {
      summary: `Open a break-glass window of at most ${BREAK_GLASS_MAX_MINUTES} minutes, with a reason: until it ends, what you do yourself to protected apps and in protected secret environments goes through without approval. Admins only, signed in (no API key, not through MCP), and proven with everything the account has (GetBreakGlass says what, in asks): its password, and with a second step also a code from its authenticator or a touch of its passkey or security key (assertion: the answer to /auth/proof/options with strong: true). One of the two alone is refused, and so is a recovery code. An account with no password and no second step: a sign-in of the last 10 minutes. Raises a Critical BreakGlass alert to every notification channel; every action that goes through is in the audit log with the window's id.`,
      params: { reason: 'string', minutes: 'number', password: 'string?', code: 'string?', assertion: 'object?' },
    },
  );
  write(
    'EndBreakGlass',
    (p: { id?: string }, ctx) => {
      const mine = breakGlassOf(ctx.user);
      const id = String(p.id ?? mine?.id ?? '');
      const open = activeBreakGlass().find((b) => b.id === id);
      if (!open) throw new HttpError(404, { code: 'err.approvals.noBreakGlass' });
      // your own, or as an admin anyone's
      if (open.user_id !== ctx.user.id) requireAdmin(ctx.user);
      const bg = endBreakGlass(open.id, { by: ctx.user })!;
      recordWrite(
        'EndBreakGlass',
        SYS,
        ctx.user,
        `Ended the break-glass window of ${bg.username}: ${bg.bypassed} action${bg.bypassed === 1 ? '' : 's'} went through without approval`,
      );
      return bg;
    },
    { summary: "End a break-glass window before its time: your own, or as an admin anyone's.", params: { id: 'string?' } },
  );
}
