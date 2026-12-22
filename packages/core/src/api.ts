/**
 * The API: three kinds of named calls. Reads answer at once; writes change config and are
 * recorded; executions start work, answer with the run at once, and stream its logs while they run.
 *
 *   POST /api/v1/<Name>     body = params
 *
 * One route for every call: the kind (read, write, execute) is the call's own, never the path's.
 *
 * Modules register their calls with read(), write() and execute(); OpenAPI is generated from the registry.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { ApprovalHeld, ResourceTarget, ResourceType, Run, User } from '@vigil/shared';
import { ciNoteOf, EXECUTIONS, namesMany, type ExecutionMeta } from '@vigil/shared';
import { bus } from './bus.ts';
import { can, require_, requireAdmin } from './permissions.ts';
import { batchMatches, findResource, stateOf } from './resources.ts';
import { UpdateLog } from './updates.ts';
import { HttpError } from './users.ts';
import { workflowsHint } from './workflows-user.ts';
import { ACCOUNT_WRITES, keyRefusal, limitedKey, WORKFLOW_KEY_PREFIX } from './key-scope.ts';
import { refuseBeyondKeyReach } from './key-reach.ts';
import { audit } from './audit.ts';
import { AUDIT_EXECUTIONS } from './audit-map.ts';
import { endRunValues, withRunValues, type RunValues } from './run-values.ts';
import { checkParams } from './params.ts';

/** the `parent` an auto update's deploy carries (the pollers set it; the AutoUpdated alerts follow it) */
export const AUTO_UPDATE = 'auto-update';
/** the `parent` of Vigil's own runs: a restart of an unhealthy container, a scheduled image scan */
export const AUTOHEAL = 'autoheal';
export const SCHEDULED_SCAN = 'scheduled-scan';
/** the `parent` a CI body's run carries (webhooks.ts sets it; its Deploy runs take the image a CI names, as mayChooseImage allows) */
export const CI_HOOK = 'webhook:custom';
/** The writes that read a secret's value (recorded, so writes): open to a key below Manage that carries reveal paths. */
const KEY_REVEAL_WRITES = new Set(['RevealSecret', 'ExportSecrets']);

/**
 * The calls a CI job's 15-minute credential (ci-trust.ts) may make, and no other: read the apps its rule names, their
 * runs and deploy history, and the approval request a deploy of its own made; with Operate, deploy, roll back, pull,
 * restart, start and stop those apps. Never a write, a secret, a shell, a list of people or anything of Core's own.
 * Each is still checked against the rule's apps where it runs (permissions.ts), and `ciGuard` (ci-trust.ts) checks
 * the two reads that are not about an app the caller names.
 */
const CI_CALLS: Record<string, 'read' | 'execute'> = {
  ListApps: 'read',
  GetApp: 'read',
  GetRun: 'read',
  ListAppDeployHistory: 'read',
  GetApprovalRequest: 'read',
  GetCiCredential: 'read',
  DeployApp: 'execute',
  RollbackApp: 'execute',
  PullApp: 'execute',
  RestartApp: 'execute',
  StartApp: 'execute',
  StopApp: 'execute',
};
type CiGuard = (name: string, params: Record<string, unknown>, ctx: ApiContext) => void;
let ciGuard: CiGuard | undefined;
export const setCiGuard = (g: CiGuard) => void (ciGuard = g);
/**
 * Values handed to one run (a CI job's, sealed to Core's receive key): what ci-trust.ts opens from an execution's
 * params before it starts. Their names are kept on the run; the values only in memory, for the run (run-values.ts).
 */
type RunValuesOpener = (name: string, params: Record<string, unknown>, ctx: ApiContext) => RunValues | undefined;
let openRunValues: RunValuesOpener | undefined;
export const setRunValuesOpener = (f: RunValuesOpener) => void (openRunValues = f);

export interface ApiContext {
  user: User;
  ip?: string;
  /** set for calls made by Core itself (workflows, schedules, webhooks) */
  parent?: string;
  /** the session cookie the call came with (browser calls only): flows that come back through the browser bind to it */
  session?: string;
  /** what the call was signed in with (the session cookie, a bearer token or an API key): a reveal grant binds to it */
  credential?: string;
  /** Set only by the approvals engine, never from a request: the approved request this run carries out (the gate checks it again). */
  approval?: { request_id: string; approved_by: { id: string; username: string }[] };
  /**
   * Set only by `dispatch`, never from a request: the execution its person has just proven themselves for (`proof` in
   * EXECUTIONS). `startExecution` starts such a run for nobody else.
   */
  proven?: string;
}

// ------------------------------------------------------------------ proof: who runs it, proven at that moment
/**
 * An execution marked `proof` in EXECUTIONS (restoring Core's database) is one person's act
 * that undoes what was protected since, so its person proves who they are as they ask for it: the password or a code
 * among the call's params, or a sign-in of the last ten minutes for an account with neither (auth-extra.ts
 * `proveItIsYou`, set here by modules/index.ts). `dispatch` asks before the run starts: a refusal is the call's
 * answer and no run is recorded. The proof's params never reach the run.
 */
type Prover = (name: string, params: Record<string, unknown>, ctx: ApiContext) => Promise<void>;
let prover: Prover | undefined;
export const setExecutionProver = (p: Prover) => void (prover = p);
/** the params that carry a proof: taken out of what the execution is started with */
const PROOF_PARAMS = ['password', 'code', 'assertion'];
const asksProof = (name: string) => !!(EXECUTIONS as Record<string, ExecutionMeta>)[name]?.proof;

// ------------------------------------------------------------------ approvals: the gate (approvals.ts)
/**
 * A call that did nothing: its app is protected, and a request for it now waits for approval. Thrown by
 * `startExecution` and by a held change, so a caller that knows nothing of approvals starts nothing; the HTTP API
 * answers 202 with the request (server.ts), a webhook says so in its answer (webhooks.ts).
 */
export class ApprovalPending extends HttpError {
  readonly request: ApprovalHeld['approval_request'];
  constructor(
    request: ApprovalHeld['approval_request'],
    name: string,
    code: 'err.approvals.waitsForApproval' | 'err.approvals.protectionWaits' = 'err.approvals.waitsForApproval',
  ) {
    super(409, { code, params: { name, id: request.id } });
    this.request = request;
  }
}
/**
 * What the approvals engine says of a run about to start on its target (`gateExecution`): nothing (it runs), `hold`
 * (it makes the request and throws `ApprovalPending`), or what the run carries (`mark`) and what to do once it has
 * its id (`started`).
 */
export interface GateVerdict {
  hold?: () => never;
  mark?: Pick<Run, 'approval_request' | 'approved_by' | 'break_glass'>;
  started?: (run_id: string) => void;
}
let executionGate:
  ((name: string, target: ResourceTarget, params: Record<string, unknown>, ctx: ApiContext) => GateVerdict | undefined) | undefined;
export const setExecutionGate = (g: NonNullable<typeof executionGate>) => void (executionGate = g);
/** the run this turn is inside of (an execution's work), and the address of the request a write came with */
const insideRun = new AsyncLocalStorage<{ run_id: string; operation: string }>();
export const currentRun = () => insideRun.getStore();
const writeFrom = new AsyncLocalStorage<{ ip?: string }>();
export const currentWriteIp = () => writeFrom.getStore()?.ip;

export type ApiHandler = (params: any, ctx: ApiContext) => unknown | Promise<unknown>;
export interface ExecuteContext extends ApiContext {
  update: UpdateLog;
  signal: AbortSignal;
}
export type ExecuteHandler = (params: any, ctx: ExecuteContext) => Promise<void | Partial<Run>> | void | Partial<Run>;

export interface ApiDoc {
  summary?: string;
  /** what each param is, in words, for the API reference */
  params?: Record<string, string>;
  /**
   * The params' TypeScript type, a name (Core's or @vigil/shared's) or written out, for a call whose handler's own
   * type the reference cannot read (one registered in a loop). It is the call's schema (openapi.ts, params.ts).
   */
  type?: string;
}

const reads = new Map<string, { fn: ApiHandler; doc: ApiDoc }>();
const writes = new Map<string, { fn: ApiHandler; doc: ApiDoc }>();
const executes = new Map<
  string,
  {
    fn: ExecuteHandler;
    doc: ApiDoc;
    target?: (p: any) => ResourceTarget;
    check?: (p: any, ctx: ApiContext) => void;
    idle?: (p: any) => boolean;
  }
>();

/** one route answers every call (POST /api/v1/<Name>), so a name is one kind of call only */
function claim(name: string, kind: 'read' | 'write' | 'execute') {
  const was = callKind(name);
  if (was && was !== kind) throw new Error(`${name} is already a ${was}: a call's name is one kind of call only`);
}
export function read(name: string, fn: ApiHandler, doc: ApiDoc = {}) {
  claim(name, 'read');
  reads.set(name, { fn, doc });
}
export function write(name: string, fn: ApiHandler, doc: ApiDoc = {}) {
  claim(name, 'write');
  writes.set(name, { fn, doc });
}
/**
 * Register an execution. Its target and permission come from EXECUTIONS unless `target` says otherwise. `check` runs
 * after the permission and before the run starts: what it throws is the call's answer (a 409 for a run that may not
 * start), and no run is recorded. `idle`: a call that only starts another run of its target (a deploy past a scan)
 * holds no busy word of its own.
 */
export function execute(
  name: string,
  fn: ExecuteHandler,
  o: ApiDoc & { target?: (p: any) => ResourceTarget; check?: (p: any, ctx: ApiContext) => void; idle?: (p: any) => boolean } = {},
) {
  claim(name, 'execute');
  executes.set(name, { fn, doc: o, target: o.target, check: o.check, idle: o.idle });
}

/**
 * The resources a call for several names (a `many` execution of EXECUTIONS): `<key>s` (names or ids, each one the
 * caller may read) or a name `pattern` (among those the caller reads). A name in the list that is not there, or not
 * theirs to read, is a 404 naming it: nothing runs.
 */
export function manyTargets(name: string, p: Record<string, unknown>, user: User): { id: string; name: string }[] {
  const meta = (EXECUTIONS as Record<string, ExecutionMeta>)[name]!;
  const type = meta.target as ResourceType;
  const list = p[`${meta.key}s`];
  if (Array.isArray(list)) {
    return list.map((ref) => {
      const r = findResource(type, String(ref));
      if (!r || !can(user, { type, id: r.id }, 'View'))
        throw new HttpError(404, { code: 'err.noTypeNamed', params: { type, ref: String(ref) } });
      return r;
    });
  }
  return batchMatches(type, String(p.pattern ?? ''), user);
}

/** Run `name` on each resource a call for several names, one run each under this one, and say how each ended. */
async function fanOut(name: string, p: Record<string, unknown>, ctx: ExecuteContext) {
  const meta = (EXECUTIONS as Record<string, ExecutionMeta>)[name]!;
  const { [`${meta.key}s`]: _list, pattern, ...rest } = p;
  const matched = manyTargets(name, p, ctx.user);
  const line = (stage: string, out: string, err: string, ok: boolean, start = Date.now(), end = Date.now()) => ({
    stage,
    command: name,
    stdout: out,
    stderr: err,
    success: ok,
    start_ts: start,
    end_ts: end,
  });
  if (!matched.length)
    return void ctx.update.push({
      ...line('Match', `Nothing matches ${String(pattern ?? '')}.`, '', true),
      command: String(pattern ?? ''),
    });
  const runs = matched.map((r) => {
    try {
      return startExecution(name, { ...rest, [meta.key!]: r.id }, { user: ctx.user, parent: ctx.update.id });
    } catch (e) {
      ctx.update.push(line(r.name, '', (e as Error).message, false));
      return null;
    }
  });
  for (const [i, r] of runs.entries()) {
    if (!r) continue;
    const u = await r.done;
    ctx.update.push(
      line(
        matched[i]!.name,
        u.success ? `Done (run ${u.id})` : '',
        u.success ? '' : `Failed (run ${u.id})`,
        u.success,
        u.start_ts,
        u.end_ts ?? Date.now(),
      ),
    );
  }
}

/**
 * Register a `many` execution: one target by its key (`build`), or several by `<key>s` or `pattern` (fanOut: a run
 * each, each checked on its own target when it starts). `check` is the one-target call's own.
 */
export function manyOrOne(
  name: string,
  fn: ExecuteHandler,
  o: { check?: (p: any, ctx: ApiContext) => void; idle?: (p: any) => boolean } = {},
) {
  execute(name, (p: Record<string, unknown>, ctx) => (namesMany(name, p) ? fanOut(name, p, ctx) : fn(p, ctx)), {
    check: (p: Record<string, unknown>, ctx) => {
      if (namesMany(name, p)) manyTargets(name, p, ctx.user);
      else o.check?.(p, ctx);
    },
    idle: o.idle,
  });
}

export const registry = () => ({ reads, writes, executes });
/** What kind of call a name is (one route, POST /api/v1/<Name>: the kind belongs to the call, not to the path) */
export function callKind(name: string): 'read' | 'write' | 'execute' | undefined {
  if (reads.has(name)) return 'read';
  if (writes.has(name)) return 'write';
  if (executes.has(name)) return 'execute';
  return undefined;
}

// ------------------------------------------------------------------ running executions
const running = new Map<string, { abort: AbortController; target: ResourceTarget; operation: string; run_id: string }>();
/** busy flags per resource, e.g. { deploying: true } */
/** per target, how many hold each busy word now: two runs of one workflow are both running */
const busy = new Map<string, Map<string, number>>();

const BUSY_WORD: Record<string, string> = {
  DeployApp: 'deploying',
  RollbackApp: 'deploying',
  PullApp: 'pulling',
  StartApp: 'starting',
  RestartApp: 'restarting',
  StopApp: 'stopping',
  DestroyApp: 'destroying',
  RunBuild: 'building',
  RunWorkflow: 'running',
  ApplyBlueprint: 'applying',
  SaveToBlueprint: 'committing',
  RunAppService: 'running',
  TestNotificationChannel: 'testing',
  // one image scan per server at a time (a second one is refused with 409)
  ScanImage: 'scanning',
  // sandboxes (a one-off command is not one: several may run at once)
  DeploySandbox: 'deploying',
  StartSandbox: 'starting',
  StopSandbox: 'stopping',
  RestartSandbox: 'restarting',
  DestroySandbox: 'destroying',
};

/** what changes an app's or a sandbox's containers: one of these at a time on one resource (a Stop during a Deploy
 * left the app Exited under a Deploy that said it was running) */
export const LIFECYCLE = new Set(['deploying', 'pulling', 'starting', 'restarting', 'stopping', 'destroying']);
const ONE_AT_A_TIME = new Set(['App', 'Sandbox']);

/** the busy word that stops an execution doing `word` on this target now, if any */
function conflictingWork(target: { type: string; id: string }, word: string): string | undefined {
  const cur = busyFor(target);
  if (cur[word]) return word;
  if (!ONE_AT_A_TIME.has(target.type) || !LIFECYCLE.has(word)) return undefined;
  return Object.keys(cur).find((w) => cur[w] && LIFECYCLE.has(w));
}

export function busyFor(target: { type: string; id: string }) {
  return Object.fromEntries([...(busy.get(`${target.type}:${target.id}`)?.keys() ?? [])].map((w) => [w, true])) as Record<string, boolean>;
}
/** Hold (or let go of) a busy word on a target for work that runs inside another execution (a deploy's scan). */
export function markBusy(target: ResourceTarget, word: string, on: boolean) {
  setBusy(target, word, on);
}
function setBusy(target: ResourceTarget, word: string, on: boolean) {
  if (target.type === 'System') return;
  const key = `${target.type}:${target.id}`;
  const held = busy.get(key) ?? new Map<string, number>();
  const n = (held.get(word) ?? 0) + (on ? 1 : -1);
  if (n > 0) held.set(word, n);
  else held.delete(word);
  if (held.size) busy.set(key, held);
  else busy.delete(key);
  const cur = busyFor(target);
  bus.emit({ type: 'action_state', target: target as { type: ResourceType; id: string }, busy: cur });
  // a resource's state reads its busy flags (Deploying, Building…): say the new one now, not at its next container
  // change (an app deployed by the wizard read "Deploying" until something else moved)
  const r = findResource(target.type as ResourceType, target.id);
  if (r) bus.emit({ type: 'resource', target: { type: r.type, id: r.id }, state: stateOf(r), info: undefined });
}

/** Cancel running executions of an operation on a target (CancelBuild etc.), or only the one of `updateId`. */
export function cancelRunning(target: ResourceTarget, operations: string[], updateId?: string) {
  let n = 0;
  for (const r of running.values()) {
    if (
      r.target.type === target.type &&
      r.target.id === target.id &&
      operations.includes(r.operation) &&
      (!updateId || r.run_id === updateId)
    ) {
      r.abort.abort();
      n++;
    }
  }
  return n;
}

export function runningFor(target: ResourceTarget) {
  return [...running.values()]
    .filter((r) => r.target.type === target.type && r.target.id === target.id)
    .map((r) => ({ operation: r.operation, run_id: r.run_id }));
}

/** Work out what an execution acts on, and check the caller may. */
function resolveExecutionTarget(name: string, params: Record<string, unknown>, user: User): ResourceTarget {
  const reg = executes.get(name);
  if (reg?.target) return reg.target(params);
  const meta = (EXECUTIONS as Record<string, ExecutionMeta>)[name];
  if (!meta) throw new HttpError(404, { code: 'err.api.unknownExecutionName', params: { name } });
  // a batch, or a call for several (`apps`, `pattern`): each run it starts checks its own target
  if (meta.target === 'System' || namesMany(name, params)) {
    if (meta.admin) requireAdmin(user);
    return { type: 'System', id: '' };
  }
  const key = meta.key!;
  const ref = String(params[key] ?? params.server ?? '');
  const r = findResource(meta.target, ref);
  if (!r) throw new HttpError(404, { code: 'err.noTypeNamed', params: { type: meta.target, ref: ref || '(none given)' } });
  return { type: meta.target, id: r.id };
}

/** Told of every run a CI job's credential started (ci-trust.ts writes the audit event, with the run's id). */
type RunStarted = (name: string, target: ResourceTarget, ctx: ApiContext, run_id: string, value_names: string[]) => void;
let runStarted: RunStarted | undefined;
export const setRunStartedHook = (f: RunStarted) => void (runStarted = f);

export interface StartedExecution {
  update: Run;
  done: Promise<Run>;
}

/**
 * Checks every execution passes before its run starts, once its target is known and the caller may run it (a
 * server whose agent runs with Docker off refuses the executions that need Docker, modules/servers.ts).
 */
const startGuards: ((name: string, target: ResourceTarget, params: Record<string, unknown>) => void)[] = [];
export const onExecutionStart = (g: (name: string, target: ResourceTarget, params: Record<string, unknown>) => void) =>
  void startGuards.push(g);

/** The workflow run a call comes from, when it was made with the key of a script step of a run still under way. */
function runOfScript(user: User): string | undefined {
  const name = user.key_scope?.name ?? '';
  if (!name.startsWith(WORKFLOW_KEY_PREFIX)) return undefined;
  const id = name.slice(WORKFLOW_KEY_PREFIX.length).split(':')[0]!;
  return running.has(id) ? id : undefined;
}

/**
 * Start an execution: permission, a run, the work in the background. One started by another run (`ctx.parent`, or a
 * workflow's script) ends when that one is cancelled, and a run already cancelled starts nothing more.
 */
export function startExecution(name: string, params: Record<string, unknown>, ctx: ApiContext): StartedExecution {
  const reg = executes.get(name);
  if (!reg) throw new HttpError(404, { code: 'err.api.unknownExecutionName', params: { name } });
  const parent = ctx.parent ?? runOfScript(ctx.user);
  if (parent !== ctx.parent) ctx = { ...ctx, parent };
  const above = parent === undefined ? undefined : running.get(parent)?.abort.signal;
  if (above?.aborted) throw new HttpError(409, { code: 'err.workflow.cancelled' });
  refuseBeyondKey('execute', ctx, name, params);
  const target = resolveExecutionTarget(name, params, ctx.user);
  // an execution that asks for proof starts only for the person who has just given it (`dispatch`): a workflow's step,
  // a schedule, a webhook and an AI client's call come here without one
  if (asksProof(name) && ctx.proven !== name) throw new HttpError(403, { code: 'err.api.proofOnlyDirect', params: { name } });
  // a sync, a workflow or a batch started with a limited key: all it would touch is inside the key
  refuseBeyondKeyReach(name, params, ctx.user);
  if (target.type !== 'System') {
    const meta = (EXECUTIONS as Record<string, ExecutionMeta>)[name];
    require_(ctx.user, target as { type: ResourceType; id: string }, meta?.level ?? 'Operate');
  }
  for (const g of startGuards) g(name, target, params);
  const word = reg.idle?.(params) ? undefined : BUSY_WORD[name];
  const conflict = word ? conflictingWork(target, word) : undefined;
  if (conflict && name !== 'RunWorkflow') {
    const r = target.type === 'System' ? undefined : findResource(target.type as ResourceType, target.id);
    throw new HttpError(
      409,
      r
        ? { code: 'err.api.typeNameIsConflict', params: { type: target.type, name: r.name, conflict } }
        : { code: 'err.api.alreadyConflict', params: { conflict } },
    );
  }
  // values a CI job handed this run, opened now: a box that does not open, a name its rule does not allow or one
  // sealed for another run is the call's refusal, before anything starts or waits
  const run_values = openRunValues?.(name, params, ctx);
  // approvals: a protected app's run needs an approval, unless it carries one or its person's break-glass window is
  // open. A request is made only for a run that could start (its own check passes first).
  const verdict = executionGate?.(name, target, params, ctx);
  if (verdict?.hold) {
    reg.check?.(params, ctx);
    verdict.hold();
  }
  reg.check?.(params, ctx);
  const ci = ctx.user.key_scope?.ci;
  const update = new UpdateLog(name, target, ctx.user, {
    ...(ctx.parent ? { other_data: JSON.stringify({ parent: ctx.parent }) } : {}),
    ...verdict?.mark,
    ...(ci && run_values?.size ? { ci: { ...ciNoteOf(ci), values: [...run_values.keys()] } } : {}),
  });
  // who asked, when it was a CI job: the repository, the workflow, the run and its environment, and which values it
  // handed this run (their names only)
  if (ci) {
    const names = [...(run_values?.keys() ?? [])];
    const words = `Asked for by ${ci.issuer === 'gitlab' ? 'GitLab CI' : 'GitHub Actions'}: ${ci.repository}, ${ci.issuer === 'gitlab' ? 'job' : 'run'} ${ci.run_id || '?'}${ci.workflow ? `, ${ci.workflow}` : ''}${ci.ref ? `, ${ci.ref}` : ''}${ci.environment ? `, environment ${ci.environment}` : ''} (the CI trust rule ${ci.rule}).${names.length ? ` ${names.length} value${names.length === 1 ? '' : 's'} for this deploy only: ${names.join(', ')}.` : ''}`;
    update.push({ stage: 'CI', command: '', stdout: words, stderr: '', success: true, start_ts: Date.now(), end_ts: Date.now() });
  }
  runStarted?.(name, target, ctx, update.id, run_values ? [...run_values.keys()] : []);
  verdict?.started?.(update.id);
  const abort = new AbortController();
  running.set(update.id, { abort, target, operation: name, run_id: update.id });
  const stop = () => abort.abort();
  above?.addEventListener('abort', stop, { once: true });
  if (word) setBusy(target, word, true);
  const done = (async () => {
    try {
      const extra = await insideRun.run({ run_id: update.id, operation: name }, () =>
        withRunValues(run_values, target, () => reg.fn(params, { ...ctx, update, signal: abort.signal })),
      );
      if (update.update.status !== 'Complete') {
        if (abort.signal.aborted) update.cancel();
        else update.finish(undefined, extra || {});
      }
    } catch (e) {
      if (update.update.status !== 'Complete') {
        if (abort.signal.aborted) update.cancel();
        else update.fail(e);
      }
    } finally {
      // what a CI job handed this run is gone with it
      endRunValues(run_values);
      running.delete(update.id);
      above?.removeEventListener('abort', stop);
      if (word) setBusy(target, word, false);
      // an execution that is a security event (a backup made, a restore staged) says how it ended
      const action = AUDIT_EXECUTIONS[name];
      if (action)
        audit({
          action,
          outcome: update.update.success ? 'success' : 'failure',
          actor: ctx.user,
          details: { operation: name },
          run_id: update.id,
        });
    }
    return update.update;
  })();
  return { update: update.update, done };
}

// ------------------------------------------------------------------ dispatch
export async function dispatch(kind: 'read' | 'write' | 'execute', name: string, params: unknown, ctx: ApiContext): Promise<unknown> {
  try {
    return await dispatchAs(kind, name, params, ctx);
  } catch (e) {
    // the Workflows service user's refusals say who the workflow ran as, and where to give it more (workflows-user.ts)
    throw e instanceof HttpError ? workflowsHint(e, ctx.user) : e;
  }
}
/**
 * An API key's access, by kind of call: View only reads, View and operate reads and runs, Manage does what its
 * person does. Where it reaches, and the level on each target, permissions.ts holds (`effectivePermission`).
 */
export function refuseBeyondKey(kind: 'read' | 'write' | 'execute', ctx: ApiContext, name = '', p: Record<string, unknown> = {}) {
  const ks = ctx.user.key_scope;
  // a CI job's credential: only a CI job's calls (an allow-list, whatever else Core registers later), reads included
  if (ks?.ci) {
    if (CI_CALLS[name] !== kind)
      throw new HttpError(403, { code: 'err.ciTrust.notACiCall', params: { name: name || kind, rule: ks.ci.rule } });
    if (kind === 'execute' && ks.access === 'View')
      throw new HttpError(403, { code: 'err.ciTrust.viewOnly', params: { rule: ks.ci.rule } });
    ciGuard?.(name, p, ctx);
    return;
  }
  if (!ks || kind === 'read') return;
  // a key that reaches only some resources makes no key (none wider than itself) and changes no account
  const lk = limitedKey(ctx.user);
  if (lk && kind === 'write' && ACCOUNT_WRITES.has(name) && !(name === 'DeleteApiKey' && p.key === lk.key))
    throw keyRefusal(lk, "it makes no API keys and changes nothing of its person's account");
  if (ks.access === 'Manage') return;
  // reading a value is recorded, so it is a write: a key that carries reveal paths may make these two, and nothing else
  if (kind === 'write' && KEY_REVEAL_WRITES.has(name) && ks.reveal_paths?.length) return;
  if (kind === 'write') throw keyRefusal(ks, 'it makes no changes (writes)');
  if (ks.access === 'View') throw keyRefusal(ks, 'it runs nothing (executions)');
}

async function dispatchAs(kind: 'read' | 'write' | 'execute', name: string, params: unknown, ctx: ApiContext): Promise<unknown> {
  if (params !== undefined && params !== null && (typeof params !== 'object' || Array.isArray(params)))
    throw new HttpError(400, { code: 'err.api.bodyNotObject' });
  const given = (params ?? {}) as Record<string, unknown>;
  refuseBeyondKey(kind, ctx, name, given);
  if (kind === 'read') {
    const h = reads.get(name);
    if (!h) throw new HttpError(404, { code: 'err.api.unknownReadName', params: { name } });
    return h.fn(checkParams(name, given), ctx);
  }
  if (kind === 'write') {
    const h = writes.get(name);
    if (!h) throw new HttpError(404, { code: 'err.api.unknownWriteName', params: { name } });
    const p = checkParams(name, given);
    return writeFrom.run({ ip: ctx.ip }, () => h.fn(p, ctx));
  }
  if (!executes.has(name)) throw new HttpError(404, { code: 'err.api.unknownExecutionName', params: { name } });
  if (asksProof(name)) {
    const checked = checkParams(name, given);
    // who may run it at all is asked first: nobody else's password is looked at, and no try of theirs is counted
    resolveExecutionTarget(name, checked, ctx.user);
    try {
      if (!prover) throw new HttpError(503, { code: 'err.api.proofOnlyDirect', params: { name } });
      await prover(name, checked, ctx);
    } catch (e) {
      // a refused proof for an execution that is a security event is in the audit log, with why (never what was typed)
      const action = AUDIT_EXECUTIONS[name];
      const status = (e as { status?: number }).status;
      if (action && status !== 429) audit({ action, outcome: 'denied', actor: ctx.user, reason: e, details: { operation: name } });
      throw e;
    }
    const rest = Object.fromEntries(Object.entries(checked).filter(([k]) => !PROOF_PARAMS.includes(k)));
    return startExecution(name, rest, { ...ctx, proven: name }).update;
  }
  // batch executions answer with one update per matched resource
  return startExecution(name, checkParams(name, given), ctx).update;
}
