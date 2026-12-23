/**
 * What each MCP tool does (its words and schema are in catalog.ts). Every tool is made of Vigil's own API calls
 * (`dispatch`, `startExecution`) with the key's user as the caller, so every permission check, every mask and every
 * recorded Update is the HTTP API's; what comes back passes once more through the mask of every secret Core holds.
 */
import {
  EXECUTIONS,
  RESOURCE_PLURALS,
  readCompose,
  type ExecutionMeta,
  type LogLine,
  type ResourceType,
  type Run,
  resourceKey,
} from '@vigil/shared';
import { ApprovalPending, dispatch, refuseBeyondKey, registry, startExecution, type ApiContext } from '../api.ts';
import { keyLimitWords, limitedKey } from '../key-scope.ts';
import { bus } from '../bus.ts';
import { runVia } from '../call-origin.ts';
import { HttpError } from '../users.ts';
import { asRefusal } from '../faults.ts';
import { everySecretValue } from '../secrets.ts';
import { redactDeep } from '../secrets.ts';
import { whatWentWrong } from '../alert-words.ts';
import { destructiveWrite, mcpRefuses } from './catalog.ts';

export interface ToolHelpers {
  ctx: ApiContext;
  /** stream a line of a run's log to the client (progress notifications), when it asked for progress */
  progress?: (message: string) => void;
  /** ask the client's person to confirm (elicitation): true, false (declined), or undefined when it cannot ask */
  ask?: (message: string) => Promise<boolean | undefined>;
  signal?: AbortSignal;
}
export type ToolResult = { text: string; isError?: boolean };
type Args = Record<string, any>;

// ------------------------------------------------------------------ calling Vigil
const keyOf = (t: ResourceType) => resourceKey(t);
const TYPE_OF: Record<string, ResourceType> = { app: 'App', workflow: 'Workflow', sandbox: 'Sandbox', server: 'Server' };

/** one of Vigil's calls as this key's user, marked as coming through MCP */
export const call = <T = any>(h: ToolHelpers, kind: 'read' | 'write' | 'execute', name: string, params: object = {}): Promise<T> =>
  (runVia('mcp', () => dispatch(kind, name, params, h.ctx)) as Promise<T>).catch((e) => {
    // approvals: nothing was done, a request waits for a person to decide (an AI client asks, it never approves)
    if (e instanceof ApprovalPending) return waits(e) as T;
    throw e;
  });
/** what a tool answers when its call made an approval request instead of running */
const waits = (e: ApprovalPending) => ({
  approval_request: e.request.id,
  status: 'waits for approval',
  message: e.message,
  next: 'a person approves or rejects it in Vigil (Security › Approvals) or with `vigil approvals`; vigil_read GetApprovalRequest with this id says how it stands',
});

/** a resource by name or id, as the caller may read it (404 or 403 otherwise) */
export const getResource = (h: ToolHelpers, type: ResourceType, ref: string) => call<any>(h, 'read', `Get${type}`, { [keyOf(type)]: ref });

/** what goes back to the client: every secret Core holds masked once more, whatever the call already hid */
export function masked<T>(v: T): T {
  return redactDeep(v, everySecretValue());
}

const iso = (ms?: number) => (ms ? new Date(ms).toISOString() : undefined);
const TEXT_MAX = 200_000;
export function asText(v: unknown): string {
  const t = typeof v === 'string' ? v : JSON.stringify(v, null, 2);
  return t.length > TEXT_MAX ? `${t.slice(0, TEXT_MAX)}\n… (cut at ${TEXT_MAX} characters: ask for less, e.g. a smaller tail or limit)` : t;
}

/** "15m", "2h", "7d", "30s" back from now, or an ISO time → ms since epoch */
function sinceMs(s: string | undefined, now = Date.now()): number | undefined {
  if (!s) return undefined;
  const m = s.trim().match(/^(\d+(?:\.\d+)?)\s*(s|sec|m|min|h|hr|d|w)$/i);
  if (m) {
    const n = Number(m[1]);
    const unit = { s: 1e3, sec: 1e3, m: 6e4, min: 6e4, h: 36e5, hr: 36e5, d: 864e5, w: 6048e5 }[m[2].toLowerCase() as 's']!;
    return now - n * unit;
  }
  const t = Date.parse(s);
  if (Number.isNaN(t)) throw new HttpError(400, `since: "${s}" is neither a duration (15m, 2h, 7d) nor a time`);
  return t;
}

/** a confirmation the tool insists on: confirm: true, then the client's person when the client can ask */
async function confirmed(h: ToolHelpers, a: Args, what: string) {
  if (a.confirm !== true)
    throw new HttpError(
      400,
      `${what}: this removes or stops something. Check it is the right target, ask your person, then call again with confirm: true.`,
    );
  const yes = h.ask ? await h.ask(`${what}?`) : undefined;
  if (yes === false) throw new HttpError(400, `${what}: not confirmed. Nothing was done.`);
}

// ------------------------------------------------------------------ runs
const tailLines = (s: string, n: number) => {
  const lines = s.replace(/(?<!\n)\n+$/, '').split('\n');
  return lines.length > n ? [`… (${lines.length - n} earlier lines)`, ...lines.slice(-n)].join('\n') : lines.join('\n');
};

export function presentRun(u: Run, tail = 40) {
  return {
    run_id: u.id,
    operation: u.operation,
    target: { type: u.target.type, name: u.target_name ?? u.target.id },
    status: u.status === 'Complete' ? (u.cancelled ? 'cancelled' : u.success ? 'succeeded' : 'failed') : 'running',
    by: u.operator_name ?? u.operator,
    ...(u.via ? { via: u.via } : {}),
    started: iso(u.start_ts),
    ...(u.end_ts ? { took_s: Math.round((u.end_ts - u.start_ts) / 100) / 10 } : {}),
    stages: u.logs.map((l) => ({
      stage: l.stage,
      ok: l.success,
      ...(l.command ? { command: l.command } : {}),
      ...(l.stdout?.trim() ? { output: tailLines(l.stdout, tail) } : {}),
      ...(l.stderr?.trim() ? { errors: tailLines(l.stderr, tail) } : {}),
    })),
  };
}

const ERRORISH =
  /\b(error|failed|failure|fatal|denied|refused|not found|no such|cannot|can't|unable|invalid|exit(?:ed)? (?:code|status|with)|panic|timed? ?out|unhealthy|already (?:allocated|in use)|conflict)\b/i;

/** why a run failed: its failed stage, the error in plain words, and the log lines around it */
function explainRun(u: Run, context = 25) {
  if (u.status !== 'Complete')
    return { run_id: u.id, operation: u.operation, status: 'running', said: 'It is still running: nothing has failed yet.' };
  if (u.success) return { run_id: u.id, operation: u.operation, status: 'succeeded', said: 'This run went well.' };
  if (u.cancelled)
    return { run_id: u.id, operation: u.operation, status: 'cancelled', said: 'Someone cancelled this run; it did not fail.' };
  const failed = [...u.logs].reverse().find((l) => !l.success) ?? u.logs.at(-1);
  const text = `${failed?.stdout ?? ''}${failed?.stdout && failed?.stderr ? '\n' : ''}${failed?.stderr ?? ''}`;
  const lines = text.split('\n').filter((l, i, xs) => l.trim() || i < xs.length - 1);
  let at = -1;
  for (let i = lines.length - 1; i >= 0; i--)
    if (ERRORISH.test(lines[i])) {
      at = i;
      break;
    }
  if (at < 0) at = lines.length - 1;
  const from = Math.max(0, at - context);
  const to = Math.min(lines.length, at + Math.ceil(context / 3) + 1);
  const errorLine = (lines[at] ?? '').trim();
  const words = whatWentWrong(failed?.stderr?.trim() || errorLine || 'It failed without saying why').words;
  return {
    run_id: u.id,
    operation: u.operation,
    target: { type: u.target.type, name: u.target_name ?? u.target.id },
    status: 'failed',
    when: iso(u.end_ts ?? u.start_ts),
    failed_stage: failed?.stage,
    ...(failed?.command ? { command: failed.command } : {}),
    error: words,
    ...(errorLine && errorLine !== words ? { error_line: errorLine } : {}),
    log_around_error: { from_line: from + 1, to_line: to, lines: lines.slice(from, to) },
    stages: u.logs.map((l) => `${l.success ? 'ok' : 'FAILED'}  ${l.stage}`),
  };
}

/**
 * Start an execution as this key's user; with wait, follow it to its end and stream its log as progress (batched,
 * a few messages a second), or give up waiting after wait_seconds (the run carries on).
 */
async function runExecution(h: ToolHelpers, name: string, params: Record<string, unknown>, a: { wait?: boolean; wait_seconds?: number }) {
  let started: ReturnType<typeof startExecution>;
  try {
    started = runVia('mcp', () => startExecution(name, params, h.ctx));
  } catch (e) {
    if (e instanceof ApprovalPending) return waits(e);
    throw e;
  }
  const id = started.update.id;
  if (a.wait === false) return { run_id: id, operation: name, status: 'running', next: 'vigil_get_run with this run_id says how it went' };
  const secrets = everySecretValue();
  let buf = '';
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flush = () => {
    timer = null;
    if (!buf || !h.progress) return;
    const msg = redactDeep(buf, secrets);
    buf = '';
    h.progress(msg.length > 4000 ? `…${msg.slice(-4000)}` : msg);
  };
  const off = h.progress
    ? bus.on((e) => {
        if (e.type !== 'update_log' || e.id !== id) return;
        if (e.stream === 'stage') {
          flush();
          buf = `▸ ${e.stage}${e.command ? `: ${e.command}` : ''}\n`;
          flush();
        } else if ((e.stream === 'out' || e.stream === 'err') && e.text) {
          buf += e.text;
          timer ??= setTimeout(flush, 250);
        }
      })
    : () => false;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const out = await Promise.race([
      started.done,
      new Promise<null>((res) => (timeout = setTimeout(() => res(null), (a.wait_seconds ?? 600) * 1000))),
      new Promise<null>((res) => h.signal?.addEventListener('abort', () => res(null), { once: true })),
    ]);
    if (timer) clearTimeout(timer);
    flush();
    if (!out)
      return {
        run_id: id,
        operation: name,
        status: 'running',
        said: 'Still running: stopped waiting (it carries on). vigil_get_run with this run_id says how it went.',
      };
    const run = presentRun(out, 30);
    return out.success || out.cancelled ? run : { ...run, why: explainRun(out) };
  } finally {
    off();
    clearTimeout(timeout);
  }
}

// ------------------------------------------------------------------ the tools
const GOOD = new Set(['Running', 'Ok', 'Healthy', 'Deployed', 'Complete']);

async function fleetStatus(_a: Args, h: ToolHelpers) {
  const kinds: ResourceType[] = ['Server', 'App', 'Sandbox'];
  // a list the key may not read is left out of the summary
  const lists = await Promise.all(kinds.map((t) => call<any[]>(h, 'read', `List${RESOURCE_PLURALS[t]}`, {}).catch(() => [])));
  const byKind: Record<string, unknown> = {};
  kinds.forEach((t, i) => {
    const xs = lists[i].filter((r) => !r.template);
    const by_state: Record<string, number> = {};
    for (const r of xs) by_state[r.state] = (by_state[r.state] ?? 0) + 1;
    const attention = xs
      .filter((r) => !GOOD.has(r.state))
      .slice(0, 25)
      .map((r) => `${r.name}: ${r.state}`);
    byKind[RESOURCE_PLURALS[t].toLowerCase()] = {
      total: xs.length,
      by_state,
      ...(attention.length ? { not_running_or_ok: attention } : {}),
    };
  });
  // counts the key may not read are left out of the summary
  const alerts = await call<any>(h, 'read', 'CountAlerts').catch(() => undefined);
  const day = Date.now() - 864e5;
  // runs the key may not read are left out of the summary
  const failed = (await call<Run[]>(h, 'read', 'ListActivity', { outcome: 'failed', limit: 50 }).catch(() => [])).filter(
    (u) => u.start_ts >= day,
  );
  // runs the key may not read are left out of the summary
  const running = await call<Run[]>(h, 'read', 'ListActivity', { outcome: 'running', limit: 20 }).catch(() => []);
  // a key says which key it is and its limit, as its refusals do
  const ks = limitedKey(h.ctx.user);
  return {
    as: ks ? `${h.ctx.user.username} (key ${ks.name}, ${keyLimitWords(ks)})` : h.ctx.user.username,
    at: iso(Date.now()),
    ...byKind,
    open_alerts: alerts,
    running_now: running.map((u) => ({ run_id: u.id, operation: u.operation, target: u.target_name, since: iso(u.start_ts) })),
    failed_last_24h: failed
      .slice(0, 20)
      .map((u) => ({ run_id: u.id, operation: u.operation, target: u.target_name, when: iso(u.end_ts ?? u.start_ts) })),
    ...(failed.length ? { next: 'vigil_explain_failure with an run_id says why one failed' } : {}),
  };
}

async function listResources(a: Args, h: ToolHelpers) {
  const t = a.type as ResourceType;
  const q = String(a.query ?? '').toLowerCase();
  // a tag by its name or its id, as the list itself takes one; the rows carry ids, and are shown with the names
  let xs = await call<any[]>(h, 'read', `List${RESOURCE_PLURALS[t]}`, a.tag ? { query: { tags: [a.tag] } } : {});
  const tags = new Map((await call<any[]>(h, 'read', 'ListTags').catch(() => [])).map((x) => [x.id, x.name]));
  if (q)
    xs = xs.filter(
      (r) =>
        r.name.toLowerCase().includes(q) ||
        String(r.description ?? '')
          .toLowerCase()
          .includes(q),
    );
  if (a.state) xs = xs.filter((r) => String(r.state).toLowerCase() === String(a.state).toLowerCase());
  const total = xs.length;
  return {
    type: t,
    total,
    items: xs.slice(0, a.limit ?? 100).map((r) => ({
      name: r.name,
      id: r.id,
      state: r.state,
      ...(r.template ? { template: true } : {}),
      ...(r.description ? { description: r.description } : {}),
      ...(r.tags?.length ? { tags: r.tags.map((x: string) => tags.get(x) ?? x) } : {}),
      facts: r.info,
    })),
  };
}

async function getResourceTool(a: Args, h: ToolHelpers) {
  const t = a.type as ResourceType;
  const r = await getResource(h, t, a.name);
  const target = { type: t, id: r.id };
  const [runs, alerts, running, services] = await Promise.all([
    // what the key may not read is left out of the summary
    call<Run[]>(h, 'read', 'ListActivity', { target, limit: 5 }).catch(() => []),
    call<any[]>(h, 'read', 'ListAlerts', { query: { resolved: false, target }, limit: 20 }).catch(() => []),
    call<any[]>(h, 'read', 'ListRunning', { target }).catch(() => []),
    t === 'App' ? call<any[]>(h, 'read', 'ListAppServices', { app: r.id }).catch(() => undefined) : Promise.resolve(undefined),
  ]);
  return {
    type: t,
    name: r.name,
    id: r.id,
    state: r.state,
    ...(r.description ? { description: r.description } : {}),
    ...(r.tags?.length ? { tags: r.tags } : {}),
    facts: r.info,
    config: r.config,
    ...(services
      ? {
          services: services.map((s: any) => ({
            service: s.service,
            image: s.image,
            container: s.container
              ? { name: s.container.name, state: s.container.state, status: s.container.status, health: s.container.health }
              : null,
          })),
        }
      : {}),
    running_now: running,
    open_alerts: alerts.map(presentAlert),
    last_runs: runs.map((u) => ({
      run_id: u.id,
      operation: u.operation,
      status: u.status === 'Complete' ? (u.success ? 'succeeded' : u.cancelled ? 'cancelled' : 'failed') : 'running',
      by: u.operator_name,
      when: iso(u.start_ts),
    })),
    your_permission: r.permission,
  };
}

const presentAlert = (x: any) => ({
  id: x.id,
  level: x.level,
  type: x.type,
  about: { type: x.target?.type, name: x.target_name ?? x.target?.id },
  open: !x.resolved,
  since: iso(x.ts),
  ...(x.resolved_ts ? { closed: iso(x.resolved_ts) } : {}),
  ...(x.title ? { title: x.title } : {}),
  ...(x.words ? { said: x.words } : {}),
  ...(x.body ? { said: x.body } : {}),
  data: x.data,
});

async function lifecycle(op: 'deploy' | 'start' | 'restart' | 'stop' | 'destroy', a: Args, h: ToolHelpers) {
  const t = TYPE_OF[a.type];
  const r = await getResource(h, t, a.name);
  const name = { deploy: 'DeployApp', start: 'StartApp', restart: 'RestartApp', stop: 'StopApp', destroy: 'DestroyApp' }[op];
  if (op === 'stop' || op === 'destroy')
    await confirmed(h, a, `${op === 'stop' ? 'Stop' : 'Destroy the containers of'} ${a.type} ${r.name}`);
  return runExecution(h, name, { [keyOf(t)]: r.id }, a);
}

async function runTool(a: Args, h: ToolHelpers) {
  const r = await getResource(h, 'Workflow', a.name);
  return runExecution(h, 'RunWorkflow', { workflow: r.id, ...(a.inputs ? { inputs: a.inputs } : {}) }, a);
}

async function getLogs(a: Args, h: ToolHelpers) {
  const since = sinceMs(a.since);
  const tail = a.tail ?? 200;
  const terms: string[] | undefined = a.search?.length ? a.search : undefined;
  const combinator = a.match === 'all' ? 'And' : 'Or';
  // with a since, more is read so the window can still fill the tail
  const want = since ? Math.min(tail * 10, 10_000) : tail;
  let lines: LogLine[];
  let about: Record<string, unknown>;
  if (a.type === 'container') {
    if (!a.server) throw new HttpError(400, 'Name the server the container is on (server)');
    about = { server: a.server, container: a.name };
    lines = terms
      ? await call(h, 'read', 'SearchContainerLog', { server: a.server, container: a.name, terms, combinator })
      : await call(h, 'read', 'GetContainerLog', { server: a.server, container: a.name, tail: want, timestamps: true });
  } else {
    const t = TYPE_OF[a.type];
    const r = await getResource(h, t, a.name);
    const key = keyOf(t);
    about = { [key]: r.name };
    if (t === 'App')
      lines = terms
        ? await call(h, 'read', 'SearchAppLog', { app: r.id, services: a.services, terms, combinator })
        : await call(h, 'read', 'GetAppLog', { app: r.id, services: a.services, tail: want, timestamps: true });
    else
      lines = terms
        ? await call(h, 'read', 'SearchSandboxLog', { sandbox: r.id, terms, combinator })
        : await call(h, 'read', 'GetSandboxLog', { sandbox: r.id, tail: want });
  }
  lines = Array.isArray(lines) ? lines : [];
  // a container log search is the agent's (it matches case as written): the words are matched here again, any case
  if (terms) {
    const ts = terms.map((x) => x.toLowerCase());
    lines = lines.filter((l) => {
      const t = String(l.text ?? '').toLowerCase();
      return combinator === 'And' ? ts.every((x) => t.includes(x)) : ts.some((x) => t.includes(x));
    });
  }
  if (since) lines = lines.filter((l) => !l.ts || l.ts >= since);
  const total = lines.length;
  lines = lines.slice(-tail);
  const text = lines
    .map(
      (l) =>
        `${l.ts ? `${new Date(l.ts).toISOString()} ` : ''}${l.source ? `${l.source} | ` : ''}${l.stream === 'stderr' ? '! ' : ''}${String(l.text ?? '').replace(/\n$/, '')}`,
    )
    .join('\n');
  const head = `${JSON.stringify({ ...about, lines: lines.length, ...(total > lines.length ? { matched: total } : {}), ...(terms ? { search: terms, match: a.match ?? 'any' } : {}), ...(since ? { since: iso(since) } : {}) })}\n(stderr lines start with "! ")\n`;
  return head + (text || '(no lines)');
}

async function targetOf(h: ToolHelpers, a: Args) {
  if (!a.type) return undefined;
  if (!a.name) throw new HttpError(400, 'Name the resource (name) with its type');
  const r = await getResource(h, a.type, a.name);
  return { type: a.type as ResourceType, id: r.id as string };
}

async function listRuns(a: Args, h: ToolHelpers) {
  const target = await targetOf(h, a);
  const since = sinceMs(a.since);
  const limit = a.limit ?? 30;
  let xs = await call<Run[]>(h, 'read', 'ListActivity', {
    ...(target ? { target } : {}),
    ...(a.outcome && a.outcome !== 'any' ? { outcome: a.outcome } : {}),
    limit: since ? Math.min(limit * 5, 500) : limit,
  });
  if (since) xs = xs.filter((u) => u.start_ts >= since);
  return xs.slice(0, limit).map((u) => ({
    run_id: u.id,
    operation: u.operation,
    target: u.target.type === 'System' ? 'System' : `${u.target.type} ${u.target_name ?? u.target.id}`,
    status: u.status === 'Complete' ? (u.cancelled ? 'cancelled' : u.success ? 'succeeded' : 'failed') : 'running',
    by: u.operator_name ?? u.operator,
    ...(u.via ? { via: u.via } : {}),
    when: iso(u.start_ts),
  }));
}

async function getRun(a: Args, h: ToolHelpers) {
  return presentRun(await call<Run>(h, 'read', 'GetRun', { id: a.id }), a.tail ?? 80);
}

async function explainFailure(a: Args, h: ToolHelpers) {
  if (a.id) return explainRun(await call<Run>(h, 'read', 'GetRun', { id: a.id }), a.context);
  const target = await targetOf(h, a);
  if (!target) throw new HttpError(400, 'Give a run id, or a resource (type and name)');
  const [last] = await call<Run[]>(h, 'read', 'ListActivity', { target, outcome: 'failed', limit: 1 });
  if (!last) return { said: `No failed run of ${a.type} ${a.name} on record.` };
  const [latest] = await call<Run[]>(h, 'read', 'ListActivity', { target, limit: 1 });
  const full = await call<Run>(h, 'read', 'GetRun', { id: last.id });
  const out = explainRun(full, a.context);
  return latest && latest.id !== last.id && latest.success
    ? { ...out, since_then: `A later run went well: ${latest.operation} at ${iso(latest.start_ts)} (${latest.id}).` }
    : out;
}

async function listAlerts(a: Args, h: ToolHelpers) {
  const target = await targetOf(h, a);
  const xs = await call<any[]>(h, 'read', 'ListAlerts', {
    query: { ...(a.include_closed ? {} : { resolved: false }), ...(a.level ? { level: a.level } : {}), ...(target ? { target } : {}) },
    limit: a.limit ?? 50,
  });
  return { total: xs.length, alerts: xs.map(presentAlert) };
}

async function closeAlert(a: Args, h: ToolHelpers) {
  return presentAlert(await call(h, 'write', 'CloseAlert', { id: a.id }));
}

// ------------------------------------------------------------------ secrets: names, usage, history
async function listSecretNames(a: Args, h: ToolHelpers) {
  const r = await call<{
    secrets: { key: string; is_secret: boolean; description: string; values: Record<string, unknown>; uses: number }[];
  }>(h, 'read', 'ListStoredSecrets', { ...(a.env ? { env: a.env } : {}), ...(a.path ? { path: a.path, recursive: true } : {}) });
  return {
    secrets: r.secrets
      .filter((s) => !a.env || Object.keys(s.values).length)
      .map((s) => ({
        name: s.key,
        kind: s.is_secret ? 'secret' : 'plain',
        ...(s.description ? { description: s.description } : {}),
        environments: Object.keys(s.values),
        used_by: s.uses,
      })),
    note: "Names only. Reference one as ${{ secrets.NAME }} or ${{ secrets['/folder/NAME'] }}; its value is never read here.",
  };
}
const secretUsage = (a: Args, h: ToolHelpers) =>
  call(h, 'read', 'ListSecretUses', { ...(a.path ? { path: a.path } : a.name ? { path: '/' } : {}), ...(a.name ? { name: a.name } : {}) });
async function secretHistory(a: Args, h: ToolHelpers) {
  const versions = await call<Record<string, unknown>[]>(h, 'read', 'ListSecretVersions', {
    path: a.path ?? '/',
    name: a.name,
    ...(a.env ? { env: a.env } : {}),
  });
  // a plain value's text is left out too: this tool is about when and who
  return versions.map(({ value: _value, ...v }) => v);
}
const secretsChanged = (_a: Args, h: ToolHelpers) => call(h, 'read', 'ListResourcesWithChangedSecrets', {});

async function inspectContainer(a: Args, h: ToolHelpers) {
  if (a.app) {
    if (!a.service) throw new HttpError(400, 'Name the app’s service (service)');
    const s = await getResource(h, 'App', a.app);
    return call(h, 'read', 'InspectAppContainer', { app: s.id, service: a.service });
  }
  if (!a.server || !a.container) throw new HttpError(400, 'Give server and container, or app and service');
  return call(h, 'read', 'InspectContainer', { server: a.server, container: a.container });
}

async function createApp(a: Args, h: ToolHelpers) {
  // a Read or View-and-run key is refused with its real limit (it makes no changes), before anything is read
  refuseBeyondKey('write', h.ctx, 'CreateApp');
  if (!a.compose === !a.git) throw new HttpError(400, 'Give the compose text (compose) or a git address (git), one of them');
  const server = await getResource(h, 'Server', a.server);
  const taken = await getResource(h, 'App', a.name).then(
    () => true,
    () => false,
  );
  if (taken) throw new HttpError(409, `An app named ${a.name} is there already (or one you may not see): pick another name`);
  let config: Record<string, unknown>;
  let preview: Record<string, unknown>;
  if (a.compose) {
    const summary = readCompose(a.compose);
    const check = await call<any>(h, 'read', 'ValidateAppCompose', {
      server: server.id,
      contents: a.compose,
      environment: a.environment,
    }).catch((e: Error) => ({ error: e.message }));
    const error = summary.error ?? check?.error;
    preview = {
      compose_reads: !summary.error,
      checked_by_docker_compose_on: server.name,
      ...(error ? { problem: error } : { valid: true }),
      services: summary.services,
      variables_it_needs: summary.variables,
      named_volumes: summary.named_volumes,
      networks: summary.networks,
    };
    config = { source: 'vigil', server_id: server.id, compose: a.compose, ...(a.environment ? { environment: a.environment } : {}) };
  } else {
    const repo = await call<any>(h, 'read', 'InspectGitRepo', {
      repo: a.git,
      ...(a.branch ? { branch: a.branch } : {}),
      ...(a.git_account ? { account: a.git_account } : {}),
    });
    const files: any[] = repo.compose_files ?? [];
    const file = a.compose_path ? files.find((f) => f.path === a.compose_path) : files[0];
    if (!file)
      throw new HttpError(
        400,
        a.compose_path
          ? `${a.compose_path} is not a compose file on ${repo.branch} (it has: ${files.map((f) => f.path).join(', ') || 'none'})`
          : `${repo.repo} has no compose file on ${repo.branch}`,
      );
    preview = {
      repository: `${repo.provider}/${repo.repo}`,
      branch: repo.branch,
      ...(repo.private ? { private: true } : {}),
      compose_file: file.path,
      other_compose_files: files.filter((f) => f !== file).map((f) => f.path),
      ...(file.summary?.error ? { problem: file.summary.error } : {}),
      services: file.summary?.services,
      variables_it_needs: file.summary?.variables,
      named_volumes: file.summary?.named_volumes,
      env_examples: repo.env_examples,
      note: 'Cloned and checked by docker compose on the server at its first deploy.',
    };
    config = {
      source: 'git',
      server_id: server.id,
      git_provider: repo.provider,
      repo: repo.repo,
      branch: repo.branch,
      ...(repo.https === false ? { git_https: false } : {}),
      ...(a.git_account ? { git_account: a.git_account } : {}),
      directory: file.dir ?? '',
      files: [file.file],
      ...(a.environment ? { environment: a.environment } : {}),
    };
  }
  if (a.preview !== false) {
    return {
      preview: true,
      would_create: { type: 'App', name: a.name, server: server.name, from: a.compose ? 'compose text' : 'git' },
      ...preview,
      created: false,
      next: 'Nothing was made. If it looks right, call again with preview: false to create it, then vigil_deploy to start it.',
    };
  }
  if (preview.problem) throw new HttpError(400, `Not created: ${preview.problem}`);
  const s = await call<any>(h, 'write', 'CreateApp', { name: a.name, config });
  return {
    created: true,
    type: 'App',
    name: s.name,
    id: s.id,
    server: server.name,
    ...(s.warnings ? { warnings: s.warnings } : {}),
    next: `vigil_deploy with type app and name ${s.name} starts it`,
  };
}

async function sandboxCreate(a: Args, h: ToolHelpers) {
  const server = await getResource(h, 'Server', a.server);
  const sb = await call<any>(h, 'write', 'CreateSandbox', {
    name: a.name,
    config: {
      server_id: server.id,
      image: a.image ?? 'alpine',
      cpus: a.cpus ?? 1,
      memory_mib: a.memory_mib ?? 512,
      network: { enabled: a.network !== false, allow: [], deny: [] },
    },
  });
  const run = await runExecution(h, 'DeploySandbox', { sandbox: sb.id }, a);
  return { created: { type: 'Sandbox', name: sb.name, id: sb.id, server: server.name, image: a.image ?? 'alpine' }, boot: run };
}

async function sandboxRun(a: Args, h: ToolHelpers) {
  const sb = await getResource(h, 'Sandbox', a.name);
  return runExecution(
    h,
    'RunSandboxCommand',
    { sandbox: sb.id, command: a.command, ...(a.workdir ? { workdir: a.workdir } : {}), timeout_s: a.timeout_s ?? 120 },
    { wait: true, wait_seconds: (a.timeout_s ?? 120) + 30 },
  );
}

async function sandboxDestroy(a: Args, h: ToolHelpers) {
  const sb = await getResource(h, 'Sandbox', a.name);
  await confirmed(h, a, `Destroy sandbox ${sb.name}${a.delete ? ' and delete it from Vigil' : ''}`);
  const run = await runExecution(h, 'DestroySandbox', { sandbox: sb.id }, a.delete ? { wait: true, wait_seconds: a.wait_seconds } : a);
  if (!a.delete) return run;
  await call(h, 'write', 'DeleteSandbox', { sandbox: sb.id });
  return { ...run, deleted: true };
}

// ---------------------------------------------------------------- any call
function listCalls(a: Args) {
  const { reads, writes, executes } = registry();
  const q = String(a.query ?? '').toLowerCase();
  const pick = (kind: 'read' | 'write' | 'execute', m: Map<string, { doc: { summary?: string; params?: Record<string, string> } }>) =>
    [...m.entries()]
      .filter(([n]) => !mcpRefuses(kind, n))
      .filter(([n]) => !q || n.toLowerCase().includes(q))
      .map(([n, r]) => {
        const meta = kind === 'execute' ? (EXECUTIONS as Record<string, ExecutionMeta>)[n] : undefined;
        return {
          name: n,
          ...(r.doc.summary
            ? { summary: r.doc.summary }
            : meta
              ? { summary: `${meta.label}${meta.target === 'System' ? '' : ` (${meta.target})`}` }
              : {}),
          ...(r.doc.params
            ? { params: r.doc.params }
            : meta?.key
              ? {
                  params: {
                    [meta.key]: `the ${meta.target.toLowerCase()}'s name or id`,
                    ...(meta.container ? { container: 'the container name' } : {}),
                  },
                }
              : {}),
          ...(meta?.destructive || (kind === 'write' && destructiveWrite(n)) ? { needs_confirm: true } : {}),
        };
      })
      .sort((x, y) => x.name.localeCompare(y.name));
  const out: Record<string, unknown> = {};
  if (!a.kind || a.kind === 'read') out.reads = pick('read', reads);
  if (!a.kind || a.kind === 'write') out.writes = pick('write', writes);
  if (!a.kind || a.kind === 'execute') out.executions = pick('execute', executes);
  out.note =
    'Resource calls follow one pattern for every type: List<Plural>, Get<Type> { <type>: name }, Create<Type> { name, config }, Update<Type> { <type>, config }, Rename<Type> { <type>, name }, Copy<Type> { <type>, name }, Delete<Type> { <type> }, where <type> is the key of the type (app, server, sync…): an id or a name. /openapi.json has the same list.';
  return out;
}

const notOverMcp = (name: string) => new HttpError(403, `${name} is not offered over MCP: do it in Vigil itself`);
async function anyRead(a: Args, h: ToolHelpers) {
  if (mcpRefuses('read', String(a.call))) throw notOverMcp(a.call);
  return call(h, 'read', a.call, a.params ?? {});
}
async function anyWrite(a: Args, h: ToolHelpers) {
  if (mcpRefuses('write', String(a.call))) throw notOverMcp(a.call);
  if (!registry().writes.has(a.call)) throw new HttpError(404, `Unknown write ${a.call}: vigil_list_calls lists them`);
  if (destructiveWrite(a.call)) await confirmed(h, a, `${a.call} ${JSON.stringify(a.params ?? {})}`);
  return call(h, 'write', a.call, a.params ?? {});
}
async function anyExecute(a: Args, h: ToolHelpers) {
  if (mcpRefuses('execute', String(a.call))) throw notOverMcp(a.call);
  if (!registry().executes.has(a.call)) throw new HttpError(404, `Unknown execution ${a.call}: vigil_list_calls lists them`);
  const meta = (EXECUTIONS as Record<string, ExecutionMeta>)[a.call];
  if (meta?.destructive || /^(Destroy|Prune|Delete|Remove|Stop|Batch(Destroy|Delete|Stop))/.test(a.call))
    await confirmed(h, a, `${a.call} ${JSON.stringify(a.params ?? {})}`);
  return runExecution(h, a.call, a.params ?? {}, a);
}

export const HANDLERS: Record<string, (a: Args, h: ToolHelpers) => unknown> = {
  vigil_fleet_status: fleetStatus,
  vigil_list_resources: listResources,
  vigil_get_resource: getResourceTool,
  vigil_inspect_container: inspectContainer,
  vigil_deploy: (a, h) => lifecycle('deploy', a, h),
  vigil_start: (a, h) => lifecycle('start', a, h),
  vigil_restart: (a, h) => lifecycle('restart', a, h),
  vigil_stop: (a, h) => lifecycle('stop', a, h),
  vigil_destroy: (a, h) => lifecycle('destroy', a, h),
  vigil_run: runTool,
  vigil_get_logs: getLogs,
  vigil_list_runs: listRuns,
  vigil_get_run: getRun,
  vigil_explain_failure: explainFailure,
  vigil_list_alerts: listAlerts,
  vigil_close_alert: closeAlert,
  vigil_list_secret_names: listSecretNames,
  vigil_secret_usage: secretUsage,
  vigil_secret_history: secretHistory,
  vigil_secrets_changed_since_deploy: secretsChanged,
  vigil_create_app: createApp,
  vigil_create_sandbox: sandboxCreate,
  vigil_run_in_sandbox: sandboxRun,
  vigil_destroy_sandbox: sandboxDestroy,
  vigil_list_calls: listCalls,
  vigil_read: anyRead,
  vigil_write: anyWrite,
  vigil_execute: anyExecute,
};

/** run one tool: its answer as text (masked), or its refusal said plainly */
export async function runTool_(name: string, a: Args, h: ToolHelpers): Promise<ToolResult> {
  const fn = HANDLERS[name];
  if (!fn) return { text: `Unknown tool ${name}`, isError: true };
  try {
    return { text: asText(masked(await fn(a, h))) };
  } catch (e) {
    // as the HTTP API says it (faults.ts): a fault in Core is a fixed message and an error id, never its own words
    const err = asRefusal(e, `mcp:${name}`);
    const why = masked(err.message);
    const label =
      err.status === 403
        ? 'Refused'
        : err.status === 404
          ? 'Not found'
          : err.status === 409
            ? 'Busy or taken'
            : err.status === 401
              ? 'Not signed in'
              : err.status === 503
                ? 'The server is not connected'
                : err.status >= 500
                  ? 'Failed'
                  : 'Could not do that';
    return { text: `${label}: ${why}`, isError: true };
  }
}
