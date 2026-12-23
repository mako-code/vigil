/**
 * Workflows (docs/site/automation/workflows.md): steps in order, each a `call` (any execution, on one target or on every
 * resource a name pattern matches), a `script` (TypeScript in its own Node process: script-host.ts), a `checkout` (clone
 * or pull a repository on a server and run commands there) or a `parallel` group of those. A run takes inputs (the
 * workflow's defaults under what it is given) and is started by a person, a schedule, a signed webhook, or an event:
 * a deploy that went well or failed, an alert opened, Core starting.
 *
 * A run's steps run as whoever started it (their permissions apply to every call); the runs Core starts run as whoever
 * last saved the workflow (resources.ts runnerFor). A call's own run points back at the workflow's through `parent`, so
 * the run view lights up step by step and a loop is seen: a workflow that would start itself, directly or through
 * others, is refused when it is saved and again when it runs, naming the workflows in the circle.
 */
import { setTimeout as sleep } from 'node:timers/promises';
import { spawn } from 'node:child_process';
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { Cron } from 'croner';
import type {
  Alert,
  AlertType,
  LeafStep,
  Log,
  Resource,
  ResourceTarget,
  ResourceType,
  Schedule,
  SeverityLevel,
  Run,
  User,
  WorkflowConfig,
  WorkflowStep,
} from '@vigil/shared';
import {
  CRON_READING,
  EXECUTIONS,
  type ExecutionMeta,
  matchesPattern,
  namesMany,
  nextRuns,
  scriptEscape,
  slugify,
  toCron,
  waitMs,
} from '@vigil/shared';
import { busyFor, cancelRunning, execute, read, registry, startExecution, type ApiContext, type ExecuteContext } from '../api.ts';
import { checkParams } from '../params.ts';
import { agent } from '../agents.ts';
import { bus } from '../bus.ts';
import { core } from '../core.ts';
import { json, newId, writeOnStart } from '../db.ts';
import {
  allResources,
  attachStillHolds,
  createResource,
  defineResourceType,
  findResource,
  getResource,
  onSave,
  runnerFor,
  updateInfo,
} from '../resources.ts';
import { can, require_ } from '../permissions.ts';
import { gitSource, Interpolator, withheldNote } from '../secrets.ts';
import { createApiKey, HttpError, SYSTEM_USER } from '../users.ts';
import { WORKFLOW_KEY_PREFIX } from '../key-scope.ts';
import { workflowsUser } from '../workflows-user.ts';
import { triggerOf, workflowRunParams, type WorkflowTrigger } from '../workflow-trigger.ts';
import { listFor } from './resources-api.ts';
import { log } from '../log.ts';
import { getUpdate, interruptedLog } from '../updates.ts';

type Wf = Resource<'Workflow'>;
const META = EXECUTIONS as Record<string, ExecutionMeta>;

// ------------------------------------------------------------------ alerts (the alerts module may not be there)
type AlertsModule = {
  raiseAlert?: (
    target: ResourceTarget,
    type: AlertType,
    level: SeverityLevel,
    data?: Record<string, unknown>,
    opts?: { key?: string; send?: boolean },
  ) => unknown;
  resolveAlert?: (
    target: ResourceTarget,
    type: AlertType,
    key?: string,
    opts?: { send?: boolean; data?: Record<string, unknown> },
  ) => unknown;
};
let alertsMod: Promise<AlertsModule | null> | null = null;
function alerts(): Promise<AlertsModule | null> {
  // without alerts (a test, a slim build) workflows run without raising them
  alertsMod ??= import('./alerts.ts').then((m) => m as AlertsModule).catch(() => null);
  return alertsMod;
}
export function raise(target: ResourceTarget, type: AlertType, level: SeverityLevel, data: Record<string, unknown> = {}) {
  void alerts().then((m) => {
    try {
      m?.raiseAlert?.(target, type, level, data);
    } catch (e) {
      log.error(`alert ${type} failed`, e);
    }
  });
}
export function resolve(target: ResourceTarget, type: AlertType) {
  void alerts().then((m) => {
    try {
      m?.resolveAlert?.(target, type);
    } catch {
      // an alert that cannot be resolved stays open until the next run
    }
  });
}

// ------------------------------------------------------------------ helpers
/** the process groups of the script steps running now; they end with Core */
const scriptGroups = new Set<number>();
function signalGroup(pid: number | undefined, signal: NodeJS.Signals) {
  if (!pid || !scriptGroups.has(pid)) return;
  try {
    process.kill(-pid, signal);
  } catch {
    // it is over already
  }
}
/** the files of those steps, their secrets filled in as plain text: never left behind */
const scriptFiles = new Set<string>();
function removeScript(file: string) {
  try {
    rmSync(file, { force: true });
    scriptFiles.delete(file);
  } catch (e) {
    log.error(`The script file ${file} could not be removed`, e);
  }
}
process.on('exit', () => {
  scriptGroups.forEach((pid) => signalGroup(pid, 'SIGKILL'));
  scriptFiles.forEach(removeScript);
});
const scriptDir = () => join(core.config.data_dir, 'workflows');

const now = () => Date.now();
/** the longest a timer waits (2^31 - 1 ms, about 24.8 days): asked for more, it fires at once */
const TIMER_MAX = 2_147_483_647;
async function pause(ms: number, signal?: AbortSignal) {
  const until = Date.now() + ms;
  for (let left = ms; left > 0 && !signal?.aborted; left = until - Date.now())
    await sleep(Math.min(left, TIMER_MAX), undefined, { signal }).catch(() => {});
}
const fmtMs = (ms: number) =>
  ms < 1000
    ? `${ms} ms`
    : ms < 60_000
      ? `${(ms / 1000).toFixed(1)} s`
      : `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`;
const coded = (code: string, params?: Record<string, unknown>) => ({ code, ...(params ? { params } : {}) });

/** What a Wait step waits (nothing said: not at all); a value that is no time is refused, never taken for none. */
function waitOf(v: unknown): number {
  const ms = waitMs(v ?? 0);
  if (ms === undefined)
    throw new HttpError(400, {
      code: 'err.workflow.badWait',
      params: { value: v && typeof v === 'string' ? v : (JSON.stringify(v) ?? '') },
    });
  return ms;
}

/** A step in words when it has no name: "DeployApp web", "PruneImages on web-*", "Script", "Checkout owner/repo". */
function stepWords(s: WorkflowStep, inputs: Record<string, unknown>): string {
  if (s.name.trim()) return s.name.trim();
  switch (s.kind) {
    case 'script':
      return 'Script';
    case 'checkout':
      return `Checkout ${s.repo || '(no repository)'}`;
    case 'parallel':
      return `${s.steps.length} at once`;
    case 'call': {
      if (s.call === 'Sleep') {
        const v = fillInputs(s.params.duration_ms, inputs) ?? 0;
        const ms = waitMs(v);
        return `Sleep ${ms === undefined ? String(v) : fmtMs(ms)}`.trim();
      }
      if (s.targets) return `${s.call} on ${s.targets}`;
      const meta = META[s.call];
      const ref = meta?.key ? String(s.params[meta.key] ?? '') : '';
      const name = ref && meta && meta.target !== 'System' ? (findResource(meta.target, ref)?.name ?? ref) : ref;
      return `${s.call}${name ? ` ${name}` : ''}`;
    }
  }
}

// ------------------------------------------------------------------ inputs
const INPUT_REF = /\$\{\{\s*inputs\.([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g;

/** The run's inputs: the workflow's defaults under what it was given. A name it does not declare is refused. */
function runInputs(wf: Wf, given: unknown): Record<string, unknown> {
  const declared = wf.config.inputs;
  const g = given && typeof given === 'object' && !Array.isArray(given) ? (given as Record<string, unknown>) : {};
  const unknown = Object.keys(g).filter((k) => !declared.some((i) => i.name === k));
  if (unknown.length) {
    throw new HttpError(400, {
      code: 'err.workflow.unknownInputs',
      params: {
        name: wf.name,
        n: unknown.length,
        names: unknown.join(', '),
        inputs: declared.length ? declared.map((i) => i.name).join(', ') : 'none',
      },
    });
  }
  return Object.fromEntries(declared.map((i) => [i.name, g[i.name] ?? i.default]));
}

/** `${{ inputs.NAME }}` filled in, in every string of a value; a string that is only that takes the input as it is. */
function fillInputs<T>(v: T, inputs: Record<string, unknown>): T {
  if (typeof v === 'string') {
    const whole = /^\$\{\{\s*inputs\.([A-Za-z_][A-Za-z0-9_]*)\s*\}\}$/.exec(v);
    if (whole && whole[1] in inputs) return inputs[whole[1]] as T;
    return v.replace(INPUT_REF, (all, k: string) => (k in inputs ? String(inputs[k] ?? '') : all)) as T;
  }
  if (Array.isArray(v)) return v.map((x) => fillInputs(x, inputs)) as T;
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fillInputs(x, inputs)])) as T;
  return v;
}

/**
 * An input filled into commands a shell runs (a checkout's) is one plain word: letters, digits and
 * `_ @ % + = : , . / -`, not starting with a dash. Whoever may run the workflow chooses its inputs, and the commands
 * run as the agent on the server: anything else (a space, a quote, `;`, `$`, a backtick) would be shell of the
 * runner's own there, or a secret reference of their choosing. Refused before anything runs, naming the input.
 */
const PLAIN_WORD = /^(?!-)[A-Za-z0-9_@%+=:,./-]*$/;
function fillCommandInputs(commands: string, inputs: Record<string, unknown>, step: string): string {
  return commands.replace(INPUT_REF, (all, k: string) => {
    if (!(k in inputs)) return all;
    const v = inputs[k];
    const text = v === undefined || v === null ? '' : String(v);
    if (
      (typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'boolean' && v !== undefined && v !== null) ||
      !PLAIN_WORD.test(text)
    )
      throw new HttpError(400, { code: 'err.workflow.inputNotPlain', params: { input: k, step } });
    return text;
  });
}

// ------------------------------------------------------------------ which workflows a workflow starts (the circle)
const leaves = (steps: WorkflowStep[]): LeafStep[] => steps.flatMap((s) => (s.kind === 'parallel' ? s.steps : [s]));

/** The workflows a workflow's steps start (RunWorkflow by name or id, several, or a pattern), among `all`. */
function startsOf(steps: WorkflowStep[], all: { id: string; name: string }[]): string[] {
  const out = new Set<string>();
  const byRef = (ref: string) => all.find((w) => w.id === ref || w.name === ref)?.id;
  for (const s of leaves(steps)) {
    if (s.kind !== 'call' || s.call !== 'RunWorkflow' || !s.enabled) continue;
    const refs = [s.params.workflow, ...(Array.isArray(s.params.workflows) ? s.params.workflows : [])].filter(
      (x): x is string => typeof x === 'string' && !!x && !x.includes('${{'),
    );
    for (const r of refs) {
      const id = byRef(r);
      if (id) out.add(id);
    }
    for (const pat of [s.targets, s.params.pattern]) {
      if (typeof pat !== 'string' || !pat.trim() || pat.includes('${{')) continue;
      for (const w of all) if (matchesPattern(w.name, pat)) out.add(w.id);
    }
  }
  return [...out];
}

/** A circle through `start` (its names, the first again at the end), when its steps would start it again. */
function circleThrough(start: { id: string; name: string; steps: WorkflowStep[] }): string[] | undefined {
  const all = allResources('Workflow').map((w) => (w.id === start.id ? start : { id: w.id, name: w.name, steps: w.config.steps }));
  if (!all.some((w) => w.id === start.id)) all.push(start);
  const byId = new Map(all.map((w) => [w.id, w]));
  const seen = new Set<string>();
  const walk = (id: string, path: string[]): string[] | undefined => {
    const w = byId.get(id);
    if (!w) return undefined;
    for (const next of startsOf(w.steps, all)) {
      if (next === start.id) return [...path, start.name];
      if (seen.has(next)) continue;
      seen.add(next);
      const found = walk(next, [...path, byId.get(next)!.name]);
      if (found) return found;
    }
    return undefined;
  };
  return walk(start.id, [start.name]);
}

/** the workflows each running workflow run descends from (by its run), to refuse a circle that slipped past a save */
const chains = new Map<string, string[]>();

// ------------------------------------------------------------------ the run view
type StepStatus = 'pending' | 'running' | 'ok' | 'failed' | 'skipped' | 'cancelled' | 'notrun';
interface StepView {
  /** its place: "2", or "3.1" inside a group, or "4.web" for one target of a pattern */
  key: string;
  kind: WorkflowStep['kind'];
  label: string;
  status: StepStatus;
  /** failed, and the workflow went on (continue_on_error) */
  continued?: boolean;
  ms?: number;
  run_id?: string;
  error?: string;
  error_said?: { code: string; params?: Record<string, unknown> };
  /** a group's steps, or a pattern's targets */
  children?: StepView[];
}
interface FlowRun {
  wf: Wf;
  ctx: ExecuteContext;
  inputs: Record<string, unknown>;
  trigger: WorkflowTrigger;
  steps: StepView[];
}

function publish(run: FlowRun) {
  const od = json<Record<string, unknown>>(run.ctx.update.update.other_data, {});
  run.ctx.update.update.other_data = JSON.stringify({
    ...od,
    workflow: { steps: run.steps, inputs: Object.keys(run.inputs), trigger: run.trigger.kind },
  });
  run.ctx.update.changed();
}

const viewOf = (s: WorkflowStep, key: string, inputs: Record<string, unknown>): StepView => ({
  key,
  kind: s.kind,
  label: stepWords(s, inputs),
  status: s.enabled ? 'pending' : 'skipped',
  ...(s.kind === 'parallel' ? { children: s.steps.map((c, j) => viewOf(c, `${key}.${j + 1}`, inputs)) } : {}),
});

/** The last of a failed run's lines, in Core's words when it has them. */
function failureOf(u: Run): { error: string; said?: { code: string; params?: Record<string, unknown> } } {
  const bad = u.logs.filter((l) => !l.success);
  const error =
    bad
      .map((l) => (l.stderr || l.stdout).trim().split('\n').pop())
      .filter(Boolean)
      .pop() ?? 'It failed';
  const withCode = bad.filter((l) => l.code).pop();
  if (withCode && withCode === bad[bad.length - 1]) return { error, said: coded(withCode.code!, withCode.params) };
  if (!bad.some((l) => (l.stderr || l.stdout).trim())) return { error, said: coded('err.workflow.itFailed') };
  return { error };
}
function errorOf(e: unknown): { error: string; said?: { code: string; params?: Record<string, unknown> } } {
  const c = (e as HttpError).code;
  return {
    error: (e as Error).message,
    ...(typeof c === 'string' && c.startsWith('err.') ? { said: coded(c, (e as HttpError).params) } : {}),
  };
}

/** One log line of the run, said by Core, for one step. */
function note(
  run: FlowRun,
  key: string,
  stage: string,
  text: string,
  success = true,
  said?: { code: string; params?: Record<string, unknown> },
) {
  const t = now();
  run.ctx.update.push({
    stage,
    command: '',
    stdout: success ? text : '',
    stderr: success ? '' : text,
    success,
    start_ts: t,
    end_ts: t,
    step: key,
    ...(said ?? {}),
  });
}

// ------------------------------------------------------------------ call steps
async function runCall(s: Extract<LeafStep, { kind: 'call' }>, view: StepView, run: FlowRun): Promise<boolean> {
  const params = fillInputs(s.params, run.inputs);
  const targets = fillInputs(s.targets, run.inputs);
  if (s.call === 'Sleep') {
    const ms = waitOf(params.duration_ms);
    await pause(ms, run.ctx.signal);
    if (run.ctx.signal.aborted) throw new HttpError(500, { code: 'err.workflow.cancelled' });
    note(run, view.key, view.label, `Waited ${fmtMs(ms)}`);
    return true;
  }
  if (targets) {
    const meta = META[s.call];
    if (!meta?.key || meta.target === 'System') throw new HttpError(400, { code: 'err.workflow.noTargetKind', params: { call: s.call } });
    const hits = listFor(meta.target, run.ctx.user).filter((r) => matchesPattern(r.name, String(targets)));
    if (!hits.length) {
      note(run, view.key, view.label, `Nothing matches ${targets}`);
      return true;
    }
    view.children = hits.map((r) => ({ key: `${view.key}.${r.name}`, kind: 'call', label: `${s.call} ${r.name}`, status: 'pending' }));
    publish(run);
    const results = await Promise.all(hits.map((r, i) => startCall(s.call, { ...params, [meta.key!]: r.id }, view.children![i], run)));
    const failed = results.filter((x) => !x).length;
    if (failed) {
      const said = coded('err.workflow.groupFailed', { failed, total: hits.length, step: view.label });
      view.error = `${failed} of ${hits.length} in ${view.label} failed`;
      view.error_said = said;
    }
    return !failed;
  }
  return startCall(s.call, params, view, run);
}

/** One execution, started as the run's person and waited for, its outcome on `view`. */
async function startCall(call: string, params: Record<string, unknown>, view: StepView, run: FlowRun): Promise<boolean> {
  const t0 = now();
  view.status = 'running';
  publish(run);
  try {
    // a step's params, as interpolated, are checked as the API checks a call's (params.ts): "5" for a number is 5
    const started = startExecution(call, checkParams(call, params), { user: run.ctx.user, parent: run.ctx.update.id });
    view.run_id = started.update.id;
    publish(run);
    const u = await started.done;
    view.ms = now() - t0;
    if (u.success) {
      view.status = 'ok';
      return true;
    }
    if (u.cancelled || run.ctx.signal.aborted) {
      view.status = 'cancelled';
      return false;
    }
    const f = failureOf(u);
    view.error = f.error;
    if (f.said) view.error_said = f.said;
    view.status = 'failed';
    return false;
  } catch (e) {
    const f = errorOf(e);
    view.error = f.error;
    if (f.said) view.error_said = f.said;
    view.ms = now() - t0;
    view.status = 'failed';
    return false;
  }
}

// ------------------------------------------------------------------ script steps
const KEY_PREFIX = WORKFLOW_KEY_PREFIX;
const HOST = fileURLToPath(new URL('../script-host.ts', import.meta.url));
/** what a script's output may take of a run's log; past it, the rest is left out (and said once) */
const MAX_OUTPUT = 2 * 1024 * 1024;
const ENV_KEEP =
  /^(PATH|HOME|USER|LOGNAME|SHELL|LANG|LC_\w+|TZ|TMPDIR|TEMP|TMP|DOCKER_HOST|NODE_EXTRA_CA_CERTS|SSL_CERT_FILE|HTTPS?_PROXY|NO_PROXY|https?_proxy|no_proxy)$/;

function coreAddress(): { url: string; host: string } {
  const b = core.config.bind;
  const host = !b || b === '0.0.0.0' || b === '::' ? '127.0.0.1' : b;
  return { url: `http://${host.includes(':') ? `[${host}]` : host}:${core.config.port}`, host };
}
/** The run's key works only from where the script calls: Core's own address. */
const keyNetworks = (host: string) =>
  host === '127.0.0.1' || host === '::1' || host === 'localhost'
    ? ['127.0.0.0/8', '::1/128']
    : [`${host}/${host.includes(':') ? 128 : 32}`];

/** Where a step's lines go: streamed into the run's log (a step alone) or kept whole until it ends (in a group). */
function sinkFor(run: FlowRun, key: string, label: string, command: string, quiet: boolean) {
  const t0 = now();
  const buf = { out: '', err: '' };
  let log: Log | undefined;
  if (!quiet) {
    const mark = run.ctx.update.mark();
    run.ctx.update.stage(label, command);
    log = run.ctx.update.update.logs[mark];
    if (log) log.step = key;
  }
  return {
    write(kind: 'out' | 'err', text: string) {
      if (!quiet) run.ctx.update.onStream({ kind, text });
      else buf[kind] += text;
    },
    end(success: boolean, extra: string, said?: { code: string; params?: Record<string, unknown> }) {
      if (!quiet) {
        if (extra) run.ctx.update.err(extra);
        run.ctx.update.end(success);
        if (log && said) Object.assign(log, said);
        return;
      }
      run.ctx.update.push({
        stage: label,
        command,
        stdout: buf.out,
        stderr: buf.err + (extra ? `${extra}\n` : ''),
        success,
        start_ts: t0,
        end_ts: now(),
        step: key,
        ...(said ?? {}),
      });
    },
  };
}

async function runScript(s: Extract<LeafStep, { kind: 'script' }>, view: StepView, run: FlowRun, quiet: boolean): Promise<boolean> {
  const { wf, ctx } = run;
  if (!s.source.trim()) throw new HttpError(400, { code: 'err.workflow.scriptEmpty', params: { step: view.label } });
  // the platform's runs (an admin set it up) call as the Workflows service user, never an admin (workflows-user.ts)
  const caller = ctx.user.id === 'System' || !core.db.get('SELECT 1 FROM users WHERE id = ?', ctx.user.id) ? workflowsUser() : ctx.user;
  if (caller.id !== ctx.user.id)
    note(run, view.key, 'Runs as', `Calls Core as the service user ${caller.username} (Settings › Users says what it may do)`);
  const timeoutMs = s.timeout_s > 0 ? s.timeout_s * 1000 : 0;
  // `${{ secrets.NAME }}` in the source is filled in, Use asked of whoever saved the workflow last
  const interp = new Interpolator(false, [], { runner: runnerFor(wf) });
  // each value is written as text where it stands (in a string, a template, a comment), never as code:
  // whoever may set a secret writes no line of a script that runs on Core's host
  const source = interp.forScript(s.source);
  if (interp.blocked()) throw new HttpError(403, interp.blocked()!.replace('nothing was deployed', 'the script did not run'));
  if (interp.missing.size) note(run, view.key, 'Secrets', `Not defined: ${[...interp.missing].join(', ')}. They were left as written.`);
  const address = coreAddress();
  // a key for this step only, no wider than the caller's own (its access and where), from Core's address only
  const ks = caller.key_scope;
  const { key, secret } = createApiKey(
    caller.id,
    `${KEY_PREFIX}${ctx.update.id}:${view.key}`,
    now() + (timeoutMs || 7 * 86_400_000) + 120_000,
    ks ? { access: ks.access, where: ks.where } : undefined,
    keyNetworks(address.host),
  );
  // what is hidden in its output: the key, every secret filled in, and each as the source holds it (an error's code
  // frame prints the line as written); the longest first, so a form that holds another goes whole
  const hidden = [
    ...new Set([...interp.redactList([key, secret]), ...[...interp.secrets].filter((x) => x.length >= 3).map(scriptEscape)]),
  ].sort((a, b) => b.length - a.length);
  const redact = (t: string) => hidden.reduce((acc, x) => acc.split(x).join(x === key || x === secret ? '<run key>' : '********'), t);
  const dir = scriptDir();
  const file = join(dir, `${ctx.update.id}-${view.key.replace(/[^A-Za-z0-9.-]/g, '_')}.mts`);
  const sink = sinkFor(run, view.key, view.label, 'script', quiet);
  let size = 0;
  let cut = false;
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    scriptFiles.add(file);
    writeFileSync(file, source, { mode: 0o600 });
    const env: Record<string, string> = { NODE_NO_WARNINGS: '1' };
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && ENV_KEEP.test(k)) env[k] = v;
    const { code, by, killed, report } = await new Promise<{
      code: number | null;
      /** the signal that ended it, when nothing here sent one */
      by: NodeJS.Signals | null;
      killed: '' | 'timeout' | 'cancel';
      report: string;
    }>((done) => {
      const child = spawn(process.execPath, ['--no-warnings', '--max-old-space-size=1024', HOST], {
        cwd: dir,
        env,
        stdio: ['pipe', 'pipe', 'pipe', 'pipe'],
        // a group of its own, so a stop reaches what the script started too
        detached: true,
      });
      if (child.pid) scriptGroups.add(child.pid);
      const pending = { out: '', err: '' };
      let reported = '';
      const feed = (kind: 'out' | 'err', chunk: string) => {
        pending[kind] += chunk;
        const at = pending[kind].lastIndexOf('\n');
        if (at < 0 && pending[kind].length < 64 * 1024) return;
        const lines = pending[kind].slice(0, at < 0 ? undefined : at + 1);
        pending[kind] = at < 0 ? '' : pending[kind].slice(at + 1);
        emit(kind, lines);
      };
      const emit = (kind: 'out' | 'err', text: string) => {
        if (cut || !text) return;
        size += text.length;
        if (size > MAX_OUTPUT) {
          cut = true;
          sink.write('err', `The output past ${MAX_OUTPUT / 1024 / 1024} MiB was left out.\n`);
          return;
        }
        sink.write(kind, redact(text));
      };
      child.stdout!.setEncoding('utf8').on('data', (d: string) => feed('out', d));
      child.stderr!.setEncoding('utf8').on('data', (d: string) => feed('err', d));
      (child.stdio[3] as NodeJS.ReadableStream)
        .setEncoding('utf8')
        .on('data', (d: string) => (reported = (reported + d).slice(0, 16 * 1024)));
      child.stdin!.on('error', () => {});
      child.stdin!.end(JSON.stringify({ url: address.url, key, secret, file, inputs: run.inputs, trigger: run.trigger }));
      let killed: '' | 'timeout' | 'cancel' = '';
      const kill = (why: 'timeout' | 'cancel') => {
        if (killed) return;
        killed = why;
        signalGroup(child.pid, 'SIGTERM');
        setTimeout(() => signalGroup(child.pid, 'SIGKILL'), 3000).unref();
      };
      const timer = timeoutMs ? setTimeout(() => kill('timeout'), timeoutMs) : null;
      const onAbort = () => kill('cancel');
      ctx.signal.addEventListener('abort', onAbort, { once: true });
      child.on('error', (e) => emit('err', `${e.message}\n`));
      // close, not exit: every byte of output has arrived
      child.on('close', (c, by) => {
        if (timer) clearTimeout(timer);
        if (child.pid) scriptGroups.delete(child.pid);
        ctx.signal.removeEventListener('abort', onAbort);
        for (const k of ['out', 'err'] as const) if (pending[k]) emit(k, pending[k].endsWith('\n') ? pending[k] : `${pending[k]}\n`);
        done({ code: c, by, killed, report: reported });
      });
    });
    if (code === 0 && !killed) {
      sink.end(true, '');
      return true;
    }
    if (killed === 'cancel') {
      sink.end(false, 'Cancelled.');
      throw new HttpError(500, { code: 'err.workflow.cancelled' });
    }
    // the result channel is the script's to write too (file descriptor 3 is open to it), so what comes back
    // on it is held to its shape and masked like what the script prints: a call's name, a status and a line are a short
    // text and two whole numbers, never a way round the masking
    const told = json<{ kind?: unknown; call?: unknown; status?: unknown; message?: unknown; line?: unknown }>(
      report.split('\n')[0] ?? '',
      {},
    );
    const whole = (n: unknown) => (typeof n === 'number' && Number.isInteger(n) && n > 0 && n < 1e9 ? n : 0);
    const r = {
      kind: told.kind,
      call: redact(String(told.call ?? '')).slice(0, 200),
      status: whole(told.status),
      message: redact(String(told.message ?? '')).slice(0, 2000),
      line: whole(told.line),
    };
    const said =
      killed === 'timeout'
        ? coded('err.workflow.scriptTimedOut', { limit: fmtMs(timeoutMs) })
        : r.kind === 'call'
          ? coded('err.workflow.scriptCallRefused', { call: r.call, status: r.status, message: r.message })
          : r.kind === 'threw'
            ? coded('err.workflow.scriptThrew', { line: r.line ? String(r.line) : 'none', message: r.message })
            : by
              ? coded('err.workflow.scriptKilled', { signal: by })
              : coded('err.workflow.scriptExited', { code: String(code) });
    const words =
      said.code === 'err.workflow.scriptTimedOut'
        ? `The script ran past its limit of ${fmtMs(timeoutMs)} and was stopped`
        : said.code === 'err.workflow.scriptCallRefused'
          ? `The script stopped: ${said.params!.call} answered ${said.params!.status}: ${said.params!.message}`
          : said.code === 'err.workflow.scriptThrew'
            ? `The script stopped${r.line ? ` at line ${r.line}` : ''}: ${said.params!.message}`
            : by
              ? `The script was stopped by the system (${by}): most often it ran out of memory (a script has 1 GB)`
              : `The script ended with exit code ${code}`;
    sink.end(false, words, said);
    view.error = words;
    view.error_said = said;
    return false;
  } finally {
    removeScript(file);
    core.db.run('DELETE FROM api_keys WHERE key = ?', key);
  }
}

// ------------------------------------------------------------------ checkout steps
/** a checkout's folder: relative to the agent's own, never above it */
const checkoutPathProblem = (p: string) =>
  p.trim() && (p.startsWith('/') || p.startsWith('~') || /(^|[\\/])\.\.([\\/]|$)/.test(p))
    ? "A checkout path is a folder inside the agent's own (no leading /, no ..)"
    : undefined;

async function runCheckout(s: Extract<LeafStep, { kind: 'checkout' }>, view: StepView, run: FlowRun, quiet: boolean): Promise<boolean> {
  const ref = String(fillInputs(s.server, run.inputs) ?? '');
  const server = ref ? findResource('Server', ref) : undefined;
  if (!server) throw new HttpError(400, { code: 'err.workflow.checkoutNeeds', params: { step: view.label, what: 'server' } });
  const repo = String(fillInputs(s.repo, run.inputs) ?? '');
  if (!repo) throw new HttpError(400, { code: 'err.workflow.checkoutNeeds', params: { step: view.label, what: 'repo' } });
  // it runs commands on the server: the run's person may run things there, and whoever saved the workflow may still use it
  require_(run.ctx.user, { type: 'Server', id: server.id }, 'Operate');
  attachStillHolds(run.wf, { type: 'Server', id: server.id }, server.name);
  const held: string[] = [];
  const git = gitSource(
    { ...s, repo, branch: String(fillInputs(s.branch, run.inputs) ?? '') || 'main' },
    { server: server.id, resources: [run.wf], withheld: (a) => held.push(a) },
  );
  if (held.length) note(run, view.key, 'Accounts', withheldNote(held, server.id));
  const ip = new Interpolator(false, [], { runner: runnerFor(run.wf) });
  const commands = s.commands.trim()
    ? { cwd: '', ...ip.forCommand(fillCommandInputs(s.commands, run.inputs, view.label), false) }
    : undefined;
  if (ip.blocked()) throw new HttpError(403, ip.blocked()!.replace('nothing was deployed', 'the checkout did not run'));
  const dir = s.path.trim() || `workflows/${slugify(run.wf.name)}/${slugify(s.name || repo.split('/').pop() || 'checkout')}`;
  const redact = ip.redactList(git.token ? [git.token] : []);
  const mark = run.ctx.update.mark();
  const t0 = now();
  try {
    const g = await agent(server.id).call(
      'git.ensure',
      { dir, git, reclone: false, on_clone: commands, on_pull: commands, redact },
      { timeout: 0, signal: run.ctx.signal, ...(quiet ? {} : { onEvent: run.ctx.update.onStream }) },
    );
    const logs = g.logs.map((l: Log) => ({ ...l, step: view.key }));
    if (quiet) run.ctx.update.pushAll(logs);
    else run.ctx.update.settle(mark, logs);
    const ok = logs.every((l: Log) => l.success);
    if (!ok) {
      const bad = logs.filter((l: Log) => !l.success).pop();
      view.error = (bad?.stderr || bad?.stdout || '').trim().split('\n').pop() || 'It failed';
    }
    return ok;
  } catch (e) {
    if (run.ctx.signal.aborted) throw new HttpError(500, { code: 'err.workflow.cancelled' });
    const error = (e as Error).message;
    note(
      run,
      view.key,
      view.label,
      `The checkout of ${repo} on ${server.name} failed: ${error}`,
      false,
      coded('err.workflow.checkoutFailed', { repo, server: server.name, error }),
    );
    view.error = error;
    view.error_said = coded('err.workflow.checkoutFailed', { repo, server: server.name, error });
    view.ms = now() - t0;
    return false;
  }
}

// ------------------------------------------------------------------ a step, a group, a run
async function runLeaf(s: LeafStep, view: StepView, run: FlowRun, quiet: boolean): Promise<boolean> {
  const t0 = now();
  view.status = 'running';
  publish(run);
  let ok = false;
  try {
    ok =
      s.kind === 'call'
        ? await runCall(s, view, run)
        : s.kind === 'script'
          ? await runScript(s, view, run, quiet)
          : await runCheckout(s, view, run, quiet);
  } catch (e) {
    const f = errorOf(e);
    view.error ??= f.error;
    if (f.said) view.error_said ??= f.said;
    if (!run.ctx.signal.aborted) note(run, view.key, view.label, f.error, false, f.said);
  }
  view.ms = now() - t0;
  view.status = ok ? 'ok' : run.ctx.signal.aborted ? 'cancelled' : 'failed';
  if (!ok && s.continue_on_error && !run.ctx.signal.aborted) view.continued = true;
  publish(run);
  return ok;
}

async function runGroup(s: Extract<WorkflowStep, { kind: 'parallel' }>, view: StepView, run: FlowRun): Promise<boolean> {
  const t0 = now();
  view.status = 'running';
  publish(run);
  const kids = view.children ?? [];
  const results = await Promise.all(
    s.steps.map(async (c, j) => {
      if (!c.enabled) return true;
      const ok = await runLeaf(c, kids[j], run, true);
      return ok || c.continue_on_error;
    }),
  );
  const failed = results.filter((x) => !x).length;
  view.ms = now() - t0;
  view.status = failed ? (run.ctx.signal.aborted ? 'cancelled' : 'failed') : 'ok';
  if (failed) {
    view.error = `${failed} of ${s.steps.filter((c) => c.enabled).length} in ${view.label} failed`;
    view.error_said = coded('err.workflow.groupFailed', { failed, total: s.steps.filter((c) => c.enabled).length, step: view.label });
    if (s.continue_on_error && !run.ctx.signal.aborted) view.continued = true;
  }
  publish(run);
  return !failed;
}

async function runWorkflow(
  p: { workflow?: string; workflows?: string[]; pattern?: string; inputs?: Record<string, unknown> },
  ctx: ExecuteContext,
) {
  // several at once: one run each, as children of this one
  if (!p.workflow) return runMany(p, ctx);
  const wf = getResource('Workflow', p.workflow);
  const chain = ctx.parent ? (chains.get(ctx.parent) ?? []) : [];
  if (chain.includes(wf.id)) {
    const names = [...chain.slice(chain.indexOf(wf.id)), wf.id].map((id) => findResource('Workflow', id)?.name ?? id);
    throw new HttpError(409, { code: 'err.workflow.cycle', params: { names: names.join(' → ') } });
  }
  chains.set(ctx.update.id, [...chain, wf.id]);
  updateInfo('Workflow', wf.id, { last_run_at: now() });
  const inputs = runInputs(wf, p.inputs);
  const trigger: WorkflowTrigger =
    triggerOf(p) ?? (ctx.parent && chains.has(ctx.parent) ? { kind: 'workflow', run: ctx.parent } : { kind: 'manual' });
  const run: FlowRun = { wf, ctx, inputs, trigger, steps: wf.config.steps.map((s, i) => viewOf(s, String(i + 1), inputs)) };
  publish(run);
  const on = wf.config.steps.filter((s) => s.enabled).length;
  note(
    run,
    '',
    'Start',
    `Running ${wf.name}: ${on} of ${wf.config.steps.length} steps on${Object.keys(inputs).length ? `, inputs ${Object.keys(inputs).join(', ')}` : ''}; started ${trigger.kind === 'manual' ? 'by hand' : trigger.kind === 'event' ? `by an event (${trigger.on})` : `by ${trigger.kind === 'workflow' ? 'another workflow' : `its ${trigger.kind}`}`}.`,
  );

  // a cancel stops what is running (the calls end with this run, api.ts; scripts and checkouts on the signal) and the
  // steps after
  try {
    for (const [i, s] of wf.config.steps.entries()) {
      const view = run.steps[i];
      if (!s.enabled) continue;
      if (ctx.signal.aborted) {
        for (const v of run.steps.slice(i)) if (v.status === 'pending') v.status = 'notrun';
        publish(run);
        throw new HttpError(500, { code: 'err.workflow.cancelledAt', params: { n: i + 1, step: view.label } });
      }
      const ok = s.kind === 'parallel' ? await runGroup(s, view, run) : await runLeaf(s, view, run, false);
      if (ok || (s.continue_on_error && !ctx.signal.aborted)) continue;
      for (const v of run.steps.slice(i + 1)) if (v.status === 'pending') v.status = 'notrun';
      publish(run);
      throw ctx.signal.aborted
        ? new HttpError(500, { code: 'err.workflow.cancelledAt', params: { n: i + 1, step: view.label } })
        : new HttpError(500, {
            code: 'err.workflow.stepFailed',
            params: { n: i + 1, step: view.label, error: (view.error ?? 'it failed').replace(/(?<![.\s])[.\s]+$/, '') },
          });
    }
    const went = run.steps.filter((v) => v.continued).length;
    note(
      run,
      '',
      'Done',
      went ? `Finished; ${went} step${went === 1 ? '' : 's'} failed and the workflow went on.` : 'Finished: every step went well.',
    );
    // it went well, also when a step that may fail left a failed log behind (a script's, a checkout's)
    ctx.update.finish(true);
  } finally {
    chains.delete(ctx.update.id);
    // the state follows the finished update; tell the lists after it is written
    setTimeout(() => {
      try {
        updateInfo('Workflow', wf.id, {});
      } catch {
        // its list facts are written again at its next run
      }
    }, 50);
  }
}

/** `workflows: [...]` or `pattern`: each one the person may read, run at once, a line each. */
async function runMany(p: { workflows?: string[]; pattern?: string; inputs?: Record<string, unknown> }, ctx: ExecuteContext) {
  const all = listFor('Workflow', ctx.user);
  const picked = Array.isArray(p.workflows)
    ? p.workflows.map((ref) => all.find((w) => w.id === ref || w.name === ref) ?? getResource('Workflow', String(ref)))
    : all.filter((w) => matchesPattern(w.name, String(p.pattern ?? '')));
  if (!picked.length)
    throw new HttpError(404, { code: 'err.workflow.noneMatch', params: { pattern: String(p.pattern ?? (p.workflows ?? []).join(', ')) } });
  chains.set(ctx.update.id, ctx.parent ? (chains.get(ctx.parent) ?? []) : []);
  try {
    const runs = picked.map((w) => {
      try {
        return {
          w,
          r: startExecution(
            'RunWorkflow',
            { workflow: w.id, ...(p.inputs ? { inputs: p.inputs } : {}) },
            { user: ctx.user, parent: ctx.update.id },
          ),
        };
      } catch (e) {
        return { w, err: (e as Error).message };
      }
    });
    for (const x of runs) {
      if (!x.r) {
        ctx.update.push({
          stage: x.w.name,
          command: 'RunWorkflow',
          stdout: '',
          stderr: x.err ?? 'Did not start',
          success: false,
          start_ts: now(),
          end_ts: now(),
        });
        continue;
      }
      const u = await x.r.done;
      ctx.update.push({
        stage: x.w.name,
        command: 'RunWorkflow',
        stdout: u.success ? `Went well (run ${u.id})` : '',
        stderr: u.success ? '' : `Failed (run ${u.id})`,
        success: u.success,
        start_ts: u.start_ts,
        end_ts: u.end_ts ?? now(),
      });
    }
  } finally {
    chains.delete(ctx.update.id);
  }
}

// ------------------------------------------------------------------ who may save what
/**
 * A workflow's steps are checked when it is saved: every call is one Core has; a script makes it an admin's to save (it
 * runs on Core's host); each call's target is one the person may run things on (only admins configure Core-wide calls
 * and calls on several by their own params); a checkout's server is one the person may use (Attach); no circle.
 */
function workflowProblems(c: WorkflowConfig, user: User): string[] {
  const out: string[] = [];
  const admin = user.admin;
  for (const s of leaves(c.steps)) {
    if (s.kind === 'checkout') {
      const bad = checkoutPathProblem(s.path);
      if (bad) out.push(bad);
      if (admin || !s.server || s.server.includes('${{')) continue;
      const server = findResource('Server', s.server);
      if (!server) out.push(`Checkout: no server named ${s.server}`);
      else if (!can(user, { type: 'Server', id: server.id }, 'View', 'Attach'))
        out.push(`Checkout: you need Attach on ${server.name} to use it here`);
      continue;
    }
    if (s.kind !== 'call' || admin) continue;
    const meta = META[s.call];
    if (!meta) continue;
    // a call for several by its own params (DeployApp { apps } or { pattern }) is for admins, as `targets` is not
    if (namesMany(s.call, s.params)) out.push(`Only admins can run ${s.call} on several at once`);
    else if (meta.admin) out.push(`Only admins can configure ${s.call}`);
    else if (meta.target !== 'System' && meta.key && !s.targets) {
      const ref = String(s.params[meta.key] ?? '');
      if (ref.includes('${{')) continue;
      const target = findResource(meta.target, ref);
      if (!target) out.push(`${s.call}: no ${meta.target.toLowerCase()} named ${ref || '(none)'}`);
      else if (!can(user, { type: meta.target, id: target.id }, 'Operate')) out.push(`${s.call}: you cannot run it on ${target.name}`);
    }
  }
  return out;
}

const hasScript = (c: WorkflowConfig | undefined) => !!c && leaves(c.steps).some((s) => s.kind === 'script');

// ------------------------------------------------------------------ schedules
interface Sched {
  sig: string;
  job?: Cron;
  cron?: string;
  error?: string;
}
const scheds = new Map<string, Sched[]>();
const zoneOf = (tz: string) => tz || core.config.timezone || undefined;

function fire(id: string, index: number) {
  const w = findResource('Workflow', id);
  const s = w?.config.schedules[index];
  if (!w || !s || !w.config.schedules_enabled || !s.enabled) return;
  if (w.config.alert_on_schedule) raise({ type: 'Workflow', id }, 'ScheduleRun', 'Ok', { resource_type: 'Workflow', id, name: w.name });
  // as whoever last saved it, with what they may do now
  const runner = runnerFor(w);
  if (!runner) return log.error(`The scheduled run of ${w.name} did not start: whoever last saved it is gone or disabled`);
  try {
    // the run records how it ended
    startExecution('RunWorkflow', workflowRunParams(id, { kind: 'schedule', index, schedule: s.schedule }), {
      user: runner,
      parent: 'schedule',
    }).done.catch(() => {});
  } catch (e) {
    log.error(`The scheduled run of ${w.name} did not start`, (e as Error).message);
  }
}

/** (Re)build a workflow's jobs when its schedules changed. */
function reschedule(w: Wf | undefined, id?: string) {
  const k = w?.id ?? id ?? '';
  const cur = scheds.get(k) ?? [];
  const sig = (i: number) =>
    w ? JSON.stringify([w.template, w.config.schedules_enabled, w.config.schedules[i], core.config.timezone]) : '';
  if (w && cur.length === w.config.schedules.length && cur.every((s, i) => s.sig === sig(i))) return;
  for (const s of cur) s.job?.stop();
  if (!w) return void scheds.delete(k);
  scheds.set(
    k,
    w.config.schedules.map((s, i) => {
      const out: Sched = { sig: sig(i) };
      // templates are patterns to copy, never run
      if (!s.schedule.trim() || w.template) return out;
      try {
        out.cron = toCron(s.format, s.schedule);
        const on = w.config.schedules_enabled && s.enabled;
        const job = new Cron(
          out.cron,
          { timezone: zoneOf(s.timezone), ...CRON_READING, paused: !on, protect: true, catch: (e) => log.error('schedule', e) },
          () => fire(w.id, i),
        );
        if (on) out.job = job;
        else job.stop();
      } catch (e) {
        out.error = (e as Error).message;
      }
      return out;
    }),
  );
}

/** A workflow's next run of all its schedules, and the first schedule that does not read. */
function nextOf(id: string): { next?: number; error?: string } {
  const ss = scheds.get(id) ?? [];
  const next = ss
    .map((s) => s.job?.nextRun()?.getTime())
    .filter((x): x is number => !!x)
    .sort((a, b) => a - b)[0];
  return { next, error: ss.find((s) => s.error)?.error };
}

function scheduleList(user: User, q: { workflow?: string; tags?: string[]; tag_behavior?: 'All' | 'Any' } = {}): Schedule[] {
  const out: Schedule[] = [];
  let ws = listFor('Workflow', user, { query: { tags: q.tags, tag_behavior: q.tag_behavior } });
  if (q.workflow) {
    const w = getResource('Workflow', q.workflow);
    require_(user, { type: 'Workflow', id: w.id }, 'View');
    ws = [w];
  }
  for (const w of ws) {
    const ss = scheds.get(w.id) ?? [];
    w.config.schedules.forEach((s, i) => {
      if (!s.schedule.trim()) return;
      const on = w.config.schedules_enabled && s.enabled;
      out.push({
        target: { type: 'Workflow', id: w.id },
        name: w.name,
        description: w.description,
        index: i,
        format: s.format,
        schedule: s.schedule,
        enabled: on,
        timezone: zoneOf(s.timezone) ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
        cron: ss[i]?.cron,
        last_run_at: (w.info as { last_run_at?: number }).last_run_at,
        next_run: on ? ss[i]?.job?.nextRun()?.getTime() : undefined,
        schedule_error: ss[i]?.error,
        tags: w.tags,
      });
    });
  }
  return out.sort((a, b) => (a.next_run ?? Infinity) - (b.next_run ?? Infinity));
}

// ------------------------------------------------------------------ events
/** ids already acted on (a run's end and an alert are said more than once on the bus) */
const heard = new Map<string, number>();
function once(id: string): boolean {
  if (heard.has(id)) return false;
  heard.set(id, now());
  if (heard.size > 4000) for (const k of [...heard.keys()].slice(0, 1000)) heard.delete(k);
  return true;
}

/** The workflows a run descends from (its `parent` chain, as far as it goes): a workflow never starts itself again by an event its own run caused. */
function workflowsAbove(parent: string | undefined): Set<string> {
  const out = new Set<string>();
  let id = parent;
  for (let depth = 0; id && depth < 24; depth++) {
    const row = core.db.get<{ operation: string; target_type: string; target_id: string; data: string }>(
      'SELECT operation, target_type, target_id, data FROM runs WHERE id = ?',
      id,
    );
    if (!row) break;
    if (row.operation === 'RunWorkflow' && row.target_type === 'Workflow') out.add(row.target_id);
    id = json<{ parent?: string }>(json<{ other_data?: string }>(row.data, {}).other_data ?? '', {}).parent;
  }
  return out;
}

const isDeploy = (op: string, type: string) => /^Deploy/.test(op) && META[op]?.target === type;

/** Whether one of a workflow's events is switched on for what happened. */
const listensFor = (w: Wf, t: WorkflowTrigger) =>
  t.kind === 'event' &&
  t.on !== 'core_started' &&
  w.config.events.some(
    (e) =>
      e.enabled &&
      e.on === t.on &&
      (!e.type || e.type === t.target.type) &&
      (!e.names || matchesPattern(t.target.name, e.names)) &&
      (t.on !== 'alert_opened' || !e.alert_types.length || e.alert_types.includes(t.alert.type as AlertType)),
  );

/** A workflow that waits to react to a run a stop of Core cut off. */
interface Waiting {
  workflow: string;
  trigger: WorkflowTrigger;
  target?: ResourceTarget;
  /** the run that was cut off */
  run: string;
}
/** those that wait, oldest first (kv): each is struck out as its turn comes, so another restart loses and repeats none */
const WAITING = 'waiting_reactions';
/** how long the next one waits for the one before it */
const REACTION_MS = 60_000;
let reacting = false;

/** Many runs cut off at once are one event, not many failures: what they start never starts all at once. */
function startOnEvent(w: Wf, trigger: WorkflowTrigger, target: ResourceTarget | undefined, parent: string) {
  const cause = getUpdate(parent);
  if (!cause || !interruptedLog(cause)) return void startReaction(w, trigger, target, parent);
  core.db.kvSet(WAITING, [
    ...(core.db.kvGet<Waiting[]>(WAITING) ?? []),
    { workflow: w.id, trigger, target, run: parent } satisfies Waiting,
  ]);
  void nextReactions();
}

/** Starts what waits, one after another, each after a look at whether it is still wanted. */
async function nextReactions() {
  if (reacting) return;
  reacting = true;
  try {
    for (;;) {
      const [next, ...rest] = core.db.kvGet<Waiting[]>(WAITING) ?? [];
      if (!next) return;
      core.db.kvSet(WAITING, rest);
      const w = findResource('Workflow', next.workflow);
      const over = reactionOver(w, next);
      if (over) {
        log.info(
          `${w?.name ?? 'A workflow'} was not started for ${next.target ? nameOf(next.trigger) : 'a run'} that a restart of Core cut off: ${over}`,
        );
        continue;
      }
      await Promise.race([startReaction(w!, next.trigger, next.target, next.run), sleep(REACTION_MS, undefined, { ref: false })]);
    }
  } catch (e) {
    log.error('The workflows that wait to react to a run that was cut off did not start; trying again', e);
    setTimeout(() => void nextReactions(), 5000).unref();
  } finally {
    reacting = false;
  }
}
const nameOf = (t: WorkflowTrigger) => (t.kind === 'event' && t.on !== 'core_started' ? t.target.name : '');

/** Why a workflow that waited is not started any more, or nothing: minutes may have passed since the run was cut off. */
function reactionOver(w: Wf | undefined, x: Waiting): string | undefined {
  if (!w) return 'the workflow was deleted';
  if (w.template || !listensFor(w, x.trigger)) return 'the workflow is switched off for it';
  const cause = getUpdate(x.run);
  if (!cause) return 'that run is gone';
  if (!x.target || x.target.type === 'System') return;
  if (!findResource(x.target.type as ResourceType, x.target.id)) return 'it was deleted';
  // by hand or by anything else: what this workflow would do now, it would do to another release
  const since = core.db.get<{ operation: string }>(
    `SELECT operation FROM runs WHERE target_type = ? AND target_id = ? AND (start_ts > ? OR (start_ts = ? AND rowid > (SELECT rowid FROM runs WHERE id = ?)))
       AND (operation LIKE 'Deploy%' OR operation LIKE 'Rollback%') LIMIT 1`,
    x.target.type,
    x.target.id,
    cause.start_ts,
    cause.start_ts,
    x.run,
  );
  if (since) return `it was ${since.operation.startsWith('Rollback') ? 'rolled back' : 'deployed'} since`;
}
function startReaction(w: Wf, trigger: WorkflowTrigger, target: ResourceTarget | undefined, parent: string) {
  const runner = runnerFor(w);
  if (!runner) return;
  // what its saver may not see does not start it (its run would say it)
  if (target && target.type !== 'System' && !can(runner, target as { type: ResourceType; id: string }, 'View')) return;
  if (target?.type === 'System' && runner.id !== 'System' && !runner.admin) return;
  try {
    // the run records how it ended
    return startExecution('RunWorkflow', workflowRunParams(w.id, trigger), { user: runner, parent }).done.catch(() => {});
  } catch (e) {
    log.error(`${w.name} did not start on ${trigger.kind === 'event' ? trigger.on : trigger.kind}`, (e as Error).message);
  }
}

function onRunDone(u: Run) {
  if (u.status !== 'Complete' || u.cancelled || !isDeploy(u.operation, u.target.type) || !once(`u:${u.id}`)) return;
  const on = u.success ? 'deployed' : 'deploy_failed';
  const target = findResource(u.target.type as ResourceType, u.target.id);
  if (!target) return;
  const above = workflowsAbove(u.id);
  const trigger: WorkflowTrigger = {
    kind: 'event',
    on,
    target: { type: target.type, id: target.id, name: target.name },
    run: u.id,
    operation: u.operation,
  };
  for (const w of allResources('Workflow')) {
    if (w.template || above.has(w.id) || !listensFor(w, trigger)) continue;
    startOnEvent(w, trigger, { type: target.type, id: target.id }, u.id);
  }
}

function onAlert(a: Alert) {
  // opened now: an open alert, or an event alert (recorded resolved at once); never a resolution
  const fresh = !a.resolved || a.resolved_ts === a.ts;
  if (!fresh || !once(`a:${a.id}`)) return;
  const name = (a as Alert & { target_name?: string }).target_name ?? '';
  const parent = typeof a.data?.run_id === 'string' ? a.data.run_id : `event:alert`;
  const above = typeof a.data?.run_id === 'string' ? workflowsAbove(a.data.run_id) : new Set<string>();
  const trigger: WorkflowTrigger = {
    kind: 'event',
    on: 'alert_opened',
    target: { type: a.target.type, id: a.target.id, name },
    alert: { id: a.id, type: a.type, level: a.level },
  };
  for (const w of allResources('Workflow')) {
    // a workflow's own alerts (it failed, its schedule ran) never start it
    if (w.template || above.has(w.id) || (a.target.type === 'Workflow' && a.target.id === w.id) || !listensFor(w, trigger)) continue;
    startOnEvent(w, trigger, a.target, parent);
  }
}

/** Let local agents connect before scripts use them. The HTTP listener is already accepting requests. */
export async function onCoreStarted() {
  await pause(1500);
  // what another restart left waiting (in a restored backup, that is long over)
  if (core.db.restored) core.db.run('DELETE FROM kv WHERE key = ?', WAITING);
  else setTimeout(() => void nextReactions(), 3500).unref();
  for (const w of allResources('Workflow')) {
    if (!w.template && w.config.events.some((e) => e.enabled && e.on === 'core_started'))
      startOnEvent(w, { kind: 'event', on: 'core_started' }, undefined, 'event:core_started');
  }
}

// ------------------------------------------------------------------ first boot
/** Seed only on a fresh install. Deleting a default workflow is permanent, including across upgrades. */
export async function seedWorkflows() {
  if (core.db.kvGet<boolean>('automate.seeded')) return;
  const defaults = [
    {
      name: 'Global auto update',
      description: 'Pulls and auto updates the apps that check for updates or update automatically.',
      step: 'Pull and redeploy',
      call: 'RunAutoUpdates',
      schedule: 'Every day at 03:00',
    },
    {
      name: 'Rotate server keys',
      description: 'Rotates the keys of every connected server that has key rotation on.',
      step: 'Rotate keys',
      call: 'RotateAllServerKeys',
      schedule: 'Every day at 06:00',
    },
  ] as const;
  let missed = false;
  for (const { name, description, step, call, schedule } of defaults) {
    if (call === 'RotateAllServerKeys' && core.db.kvGet<boolean>('servers.rotation_seeded')) continue;
    if (findResource('Workflow', name)) continue;
    let tag = core.db.get<{ id: string }>("SELECT id FROM tags WHERE name = 'system'")?.id;
    if (!tag) {
      tag = newId();
      core.db.run("INSERT INTO tags (id, name, owner, color) VALUES (?, 'system', 'System', 'Slate')", tag);
    }
    const made = await createResource(
      'Workflow',
      {
        name,
        description,
        tags: [tag],
        config: {
          steps: [{ kind: 'call', name: step, call, params: {} }],
          schedules: [{ format: 'English', schedule }],
        },
      },
      SYSTEM_USER,
    ).catch((e) => log.error(`Could not create the ${name} workflow; Core tries again at its next start`, e));
    if (!made) missed = true;
  }
  if (missed) return;
  core.db.kvSet('servers.rotation_seeded', true);
  core.db.kvSet('automate.seeded', true);
}

// ------------------------------------------------------------------ register
const lastRunState = (id: string): 'Ok' | 'Failed' | 'Cancelled' | 'Unknown' => {
  const r = core.db.get<{ success: number; cancelled: number | null }>(
    "SELECT success, json_extract(data, '$.cancelled') AS cancelled FROM runs WHERE target_type = 'Workflow' AND target_id = ? AND operation = 'RunWorkflow' AND status = 'Complete' ORDER BY start_ts DESC LIMIT 1",
    id,
  );
  return !r ? 'Unknown' : r.success ? 'Ok' : r.cancelled ? 'Cancelled' : 'Failed';
};

function sweepScripts() {
  let names: string[];
  try {
    names = readdirSync(scriptDir());
  } catch {
    return; // no script has run here
  }
  for (const f of names) if (/^[0-9a-f]{24}-.*\.mts$/.test(f)) removeScript(join(scriptDir(), f));
}

export function registerWorkflows() {
  // a Core that stopped mid-run left keys and script files behind: they die with it
  const started = now();
  writeOnStart('The keys of workflow runs that were cut off', () =>
    core.db.run('DELETE FROM api_keys WHERE name LIKE ? AND created_at <= ?', `${KEY_PREFIX}%`, started),
  );
  sweepScripts();

  // checked before anything is stored (nothing to undo)
  onSave('Workflow', (next, prev, user) => {
    // a script runs on Core's host: an admin's to add, change or remove (Manage on one is not a way in)
    if ((hasScript(next.config) || hasScript(prev?.config)) && !user.admin)
      throw new HttpError(403, { code: 'err.workflow.scriptsForAdmins' });
    const names = next.config.inputs.map((i) => i.name);
    const twice = names.find((n, i) => names.indexOf(n) !== i);
    if (twice) throw new HttpError(400, { code: 'err.workflow.duplicateInput', params: { input: twice } });
    // a name Core does not know (a typo, a call from another version) is refused by name, not saved to fail at its first run
    const unknown = [
      ...new Set(
        leaves(next.config.steps)
          .filter((s) => s.kind === 'call')
          .map((s) => (s as { call: string }).call)
          .filter((c) => !registry().executes.has(c)),
      ),
    ];
    if (unknown.length)
      throw new HttpError(400, { code: 'err.workflow.unknownCalls', params: { n: unknown.length, names: unknown.join(', ') } });
    // a schedule that does not read, or that no date matches, is refused here rather than saved to never run
    for (const s of next.config.schedules) {
      if (!s.schedule.trim()) continue;
      const error = nextRuns(s.format, s.schedule, zoneOf(s.timezone), 1).error;
      if (error) throw new HttpError(400, { code: 'err.workflow.scheduleUnread', params: { schedule: s.schedule, error } });
    }
    const circle = circleThrough({ id: prev?.id ?? `new:${next.name}`, name: next.name, steps: next.config.steps });
    if (circle) throw new HttpError(400, { code: 'err.workflow.cycle', params: { names: circle.join(' → ') } });
    const bad = workflowProblems(next.config, user);
    if (bad.length) throw new HttpError(403, bad.join('; '));
  });
  defineResourceType('Workflow', {
    state: (r) => (busyFor(r).running ? 'Running' : lastRunState(r.id)),
    listInfo: (r) => {
      const n = nextOf(r.id);
      const c = r.config;
      return {
        last_run_at: (r.info as { last_run_at?: number }).last_run_at,
        next_run: c.schedules_enabled ? n.next : undefined,
        schedule_error: n.error,
        steps: c.steps.length,
        scripts: leaves(c.steps).filter((s) => s.kind === 'script').length,
        schedules: c.schedules.filter((s) => s.schedule.trim()).length,
        schedule: c.schedules.find((s) => s.schedule.trim())?.schedule,
        schedule_format: c.schedules.find((s) => s.schedule.trim())?.format,
        schedule_timezone: c.schedules.find((s) => s.schedule.trim())?.timezone,
        events: c.events.filter((e) => e.enabled).length,
        inputs: c.inputs.length,
      };
    },
  });

  // ---------------------------------------------------------------- executions
  execute('RunWorkflow', runWorkflow, {
    type: '{ workflow?: string; workflows?: string[]; pattern?: string; inputs?: Record<string, unknown> }',
    // one workflow: its own run; several: a run on Core that starts one each
    target: (p: { workflow?: string }) =>
      p.workflow ? { type: 'Workflow', id: getResource('Workflow', String(p.workflow)).id } : { type: 'System', id: '' },
    check: (p: { workflow?: string; workflows?: unknown; pattern?: unknown; inputs?: unknown }) => {
      if (!p.workflow && !Array.isArray(p.workflows) && !(typeof p.pattern === 'string' && p.pattern.trim()))
        throw new HttpError(400, { code: 'err.workflow.nameOne' });
      // inputs it does not declare are refused before a run is recorded
      if (p.workflow) runInputs(getResource('Workflow', String(p.workflow)), p.inputs);
    },
    summary: 'Run a workflow (`workflow`), or several (`workflows: [...]` or a name `pattern`), with `inputs` over its defaults',
  });
  execute(
    'CancelWorkflowRun',
    (p: { workflow: string; run?: string }, ctx) => {
      const w = getResource('Workflow', p.workflow);
      let n = 0;
      if (p.run) {
        const it = core.db.get<{ status: string }>(
          "SELECT status FROM runs WHERE id = ? AND target_type = 'Workflow' AND target_id = ?",
          p.run,
          w.id,
        );
        if (!it || it.status === 'Complete')
          throw new HttpError(409, { code: 'err.workflow.runNotFound', params: { run: p.run, name: w.name } });
        n = cancelRunning({ type: 'Workflow', id: w.id }, ['RunWorkflow'], p.run);
      } else n = cancelRunning({ type: 'Workflow', id: w.id }, ['RunWorkflow']);
      if (!n) throw new HttpError(409, { code: 'err.workflow.notRunning', params: { name: w.name } });
      ctx.update.push({
        stage: 'Cancel',
        command: '',
        stdout: `Stopping ${n === 1 ? 'the run' : `${n} runs`}: the steps running are stopped, the steps after them do not run.`,
        stderr: '',
        success: true,
        start_ts: now(),
        end_ts: now(),
      });
    },
    { summary: 'Cancel the runs of a workflow (`workflow`), or one of them (`run`, its id)' },
  );
  execute('Sleep', async (p: { duration_ms?: number | string }, ctx) => {
    const ms = waitOf(p.duration_ms);
    const t0 = now();
    await pause(ms, ctx.signal);
    if (ctx.signal.aborted) throw new HttpError(500, { code: 'err.workflow.cancelled' });
    ctx.update.push({
      stage: 'Sleep',
      command: '',
      stdout: `Waited ${fmtMs(now() - t0)}`,
      stderr: '',
      success: true,
      start_ts: t0,
      end_ts: now(),
    });
  });

  // ---------------------------------------------------------------- reads
  read(
    'ListSchedules',
    (p: { workflow?: string; tags?: string[]; tag_behavior?: 'All' | 'Any' }, ctx: ApiContext) => scheduleList(ctx.user, p),
    {
      summary: "Every workflow schedule you can read (or one workflow's, `workflow`), soonest first",
    },
  );
  /** the next runs of a schedule as typed, in its zone (the UI reads its own nextRuns too) */
  read('PreviewSchedule', (p: { format?: 'English' | 'Cron'; schedule: string; timezone?: string; n?: number }) => {
    const timezone = zoneOf(p.timezone ?? '') ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    const preview = nextRuns(p.format ?? 'English', p.schedule ?? '', timezone, Math.min(10, p.n ?? 5));
    if (preview.error !== undefined) return { error: preview.error, runs: [] };
    return { cron: preview.cron, runs: preview.runs.map((d) => d.getTime()), timezone };
  });
  /** what a script's `vigil` client can call, for the editor's reference */
  read('GetScriptReference', () => {
    const r = registry();
    const names = (m: Map<string, unknown>) => [...m.keys()].sort();
    return { reads: names(r.reads), writes: names(r.writes), executes: names(r.executes) };
  });
}

export function startWorkflowScheduler() {
  // ---------------------------------------------------------------- the scheduler and the events
  for (const w of allResources('Workflow')) reschedule(w);
  bus.on((e) => {
    if (e.type === 'run') return onRunDone(e.run);
    if (e.type === 'alert') return onAlert(e.alert);
    if (e.type !== 'resource' || e.target.type !== 'Workflow') return;
    if (e.deleted) return reschedule(undefined, e.target.id);
    if (e.info) return; // info changes never move a schedule
    reschedule(findResource('Workflow', e.target.id));
  });
}
