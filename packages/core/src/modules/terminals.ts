/**
 * Terminals: named PTY sessions kept on an agent, for a target: a Server (a host shell), a Container
 * on a server, or an App's service (an exec in its container, or an attach to its main process), or a Sandbox.
 *
 * A session's name on the agent carries its target, so a name never reaches across targets: a person with
 * Terminal on one app can neither run in nor delete a server shell that happens to share the name.
 *
 *   Server      <name>
 *   Container   ctr~<container>~<name>
 *   App         app~<app id>~<service>~<name>
 *   Sandbox     sbx~<sandbox id>~<name>     (msb exec -t in its microVM)
 *
 * The `terminals` table mirrors what the agents hold, so ListTerminals answers from SQLite at once; it is
 * reconciled with each agent's own list (briefly awaited) on every list.
 *
 * Writes: CreateTerminal (recreate modes Never / Always / DifferentCommand; exec or attach),
 * DeleteTerminal, DeleteAllTerminals (one server, several, or all). Reads: ListTerminals. Running a command:
 * ExecuteTerminal, ExecuteContainerExec, ExecuteAppExec, ExecuteSandboxExec as writes (output buffered),
 * the same over HTTP streaming newline-delimited JSON (`terminalRoutes()`, POST /terminal/run),
 * and `runInTerminal()` for Core's own callers (Actions).
 */
import { Hono, type Context } from 'hono';
import { clientIp } from '../server.ts';
import type { Resource, TerminalInfo, User } from '@vigil/shared';
import { read, write } from '../api.ts';
import { checkParams } from '../params.ts';
import { agent, isConnected } from '../agents.ts';
import { core } from '../core.ts';
import { json } from '../db.ts';
import { can, require_ } from '../permissions.ts';
import { allResources, findResource } from '../resources.ts';
import { recordWrite } from '../updates.ts';
import { terminalOutput } from './terminal-output.ts';
import { bus } from '../bus.ts';
import { HttpError, sessionIdOf, userForKey, userFromApiKey, userFromSession } from '../users.ts';
import { containersOf, guardAppContainers, appServerId } from './apps.ts';
import { guard as guardSandbox, whereOf as sandboxWhere } from './sandboxes.ts';

export type TerminalTarget =
  | { type: 'Server'; params: { server?: string } }
  | { type: 'Container'; params: { server: string; container: string } }
  | { type: 'App'; params: { app: string; service?: string } }
  | { type: 'Sandbox'; params: { sandbox: string } };

export type RecreateMode = 'Never' | 'Always' | 'DifferentCommand';
export type ContainerMode = 'exec' | 'attach';

interface InitTerminal {
  command?: string;
  recreate?: RecreateMode;
  mode?: ContainerMode;
}

/** A Terminal, plus where it lives and whether it still runs. */
export interface Terminal {
  name: string;
  target: TerminalTarget;
  target_name: string;
  command: string;
  stored_size_kb: number;
  created_at: number;
  server_id: string;
  server_name: string;
  /** the session's name on the agent (what the browser's terminal stream attaches to) */
  agent_name: string;
  alive: boolean;
  mode?: ContainerMode;
  container?: string;
}

interface Row {
  name: string;
  server_id: string;
  data: string;
}

const NAME = /^[^~\u0000-\u001f]{1,100}$/;
const CONTAINER = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,254}$/;

// ---------------------------------------------------------------- names on the agent
function agentNameOf(target: TerminalTarget, name: string): string {
  switch (target.type) {
    case 'Server':
      return name;
    case 'Container':
      return `ctr~${target.params.container}~${name}`;
    case 'App':
      return `app~${target.params.app}~${target.params.service ?? ''}~${name}`;
    case 'Sandbox':
      return `sbx~${target.params.sandbox}~${name}`;
  }
}
/** Read a target back from an agent's session name (ids, as stored). */
function decodeAgentName(server_id: string, agentName: string): { name: string; target: TerminalTarget } {
  const parts = agentName.split('~');
  if (parts[0] === 'ctr' && parts.length === 3)
    return { name: parts[2]!, target: { type: 'Container', params: { server: server_id, container: parts[1]! } } };
  if (parts[0] === 'app' && parts.length === 4)
    return { name: parts[3]!, target: { type: 'App', params: { app: parts[1]!, service: parts[2]! } } };
  if (parts[0] === 'sbx' && parts.length === 3) return { name: parts[2]!, target: { type: 'Sandbox', params: { sandbox: parts[1]! } } };
  return { name: agentName, target: { type: 'Server', params: { server: server_id } } };
}

// ---------------------------------------------------------------- targets and permission
interface Resolved {
  server: Resource<'Server'>;
  /** the target with ids */
  target: TerminalTarget;
  target_name: string;
  /** the resource a run is recorded on */
  owner: { type: 'Server' | 'App' | 'Sandbox'; id: string };
  container?: string;
}

/** Work out a target, checking the person has View and Terminal on it (and Attach for attach mode). */
function resolveTarget(user: User, t: TerminalTarget | undefined, o: { mode?: ContainerMode; needContainer?: boolean } = {}): Resolved {
  if (!t || typeof t !== 'object' || !t.type) throw new HttpError(400, { code: 'err.terminals.giveATargetTypeServerContainer' });
  const p = (t.params ?? {}) as Record<string, string | undefined>;
  const check = (type: 'Server' | 'App' | 'Sandbox', id: string) => {
    require_(user, { type, id }, 'View', 'Terminal');
    if (o.mode === 'attach') require_(user, { type, id }, 'View', 'Attach');
  };
  const serverOf = (ref: string | undefined, what: string) => {
    if (!ref) throw new HttpError(400, { code: 'err.terminals.mustProvideTargetParamsWhat', params: { what } });
    const s = findResource('Server', ref);
    if (!s) throw new HttpError(404, { code: 'err.upgrades.noServerNamedRef', params: { ref } });
    return s;
  };
  switch (t.type) {
    case 'Server': {
      const s = serverOf(p.server, 'server');
      check('Server', s.id);
      return { server: s, target: { type: 'Server', params: { server: s.id } }, target_name: s.name, owner: { type: 'Server', id: s.id } };
    }
    case 'Container': {
      const s = serverOf(p.server, 'server');
      check('Server', s.id);
      const c = String(p.container ?? '');
      if (!CONTAINER.test(c)) throw new HttpError(400, { code: 'err.terminals.notAContainerNameC', params: { c: c || '(none given)' } });
      return {
        server: s,
        target: { type: 'Container', params: { server: s.id, container: c } },
        target_name: s.name,
        owner: { type: 'Server', id: s.id },
        container: c,
      };
    }
    case 'App': {
      const st = findResource('App', String(p.app ?? ''));
      if (!st) throw new HttpError(404, { code: 'err.terminals.noAppNamedApp', params: { app: p.app ?? '(none given)' } });
      check('App', st.id);
      // its server, or for a swarm app that names none, the manager it runs on now
      const s = findResource('Server', appServerId(st) ?? '');
      if (!s)
        throw new HttpError(
          409,
          st.config.swarm_id
            ? { code: 'err.terminals.noManagerOfNameSSwarm', params: { name: st.name } }
            : { code: 'err.apps.nameHasNoServer', params: { name: st.name } },
        );
      let container: string | undefined;
      if (p.service || o.needContainer) {
        // only the containers of the project this app deployed are its own
        guardAppContainers(st, user, o.mode === 'attach' ? 'Attach' : 'Terminal');
        const service = p.service;
        if (!service) throw new HttpError(400, { code: 'err.terminals.mustProvideTargetParamsService' });
        const c = containersOf(st).find((x) => x.service === service);
        if (!c) throw new HttpError(404, { code: 'err.terminals.nameHasNoRunningContainerFor', params: { name: st.name, service } });
        container = c.name;
      }
      return {
        server: s,
        target: { type: 'App', params: { app: st.id, service: p.service } },
        target_name: st.name,
        owner: { type: 'App', id: st.id },
        container,
      };
    }
    case 'Sandbox': {
      const sb = findResource('Sandbox', String(p.sandbox ?? ''));
      if (!sb) throw new HttpError(404, { code: 'err.sandboxes.noSandboxNamedSandbox', params: { sandbox: p.sandbox ?? '(none given)' } });
      if (o.mode === 'attach') throw new HttpError(400, { code: 'err.terminals.aSandboxHasNoMainProcess' });
      check('Sandbox', sb.id);
      const w = sandboxWhere(sb);
      const s = findResource('Server', w.server_id);
      if (!s) throw new HttpError(409, { code: 'err.apps.nameHasNoServer', params: { name: sb.name } });
      // a sandbox of its name that it did not make is opened with the server's own grant
      guardSandbox(sb, user, { level: 'View', specific: 'Terminal' });
      return {
        server: s,
        target: { type: 'Sandbox', params: { sandbox: sb.id } },
        target_name: sb.name,
        owner: { type: 'Sandbox', id: sb.id },
        container: w.name,
      };
    }
  }
  throw new HttpError(400, { code: 'err.terminals.unknownTargetTypeType', params: { type: (t as { type: string }).type } });
}

/** The default names: a server shell is named for its command (or "term"); a container one for its command, mode or container. */
function defaultName(t: TerminalTarget, init: InitTerminal | undefined, container?: string) {
  if (t.type === 'Server') return init?.command?.trim() || 'term';
  return init?.command?.trim() || init?.mode || container || 'exec';
}

// ---------------------------------------------------------------- the table
function rowToTerminal(r: Row): Terminal | null {
  const d = json<Partial<Terminal>>(r.data, {});
  if (!d.target) return null;
  return { ...(d as Terminal), agent_name: r.name, server_id: r.server_id };
}
function saveRow(t: Terminal) {
  const { agent_name, server_id, ...data } = t;
  core.db.run(
    'INSERT INTO terminals (name, server_id, data) VALUES (?, ?, ?) ON CONFLICT(server_id, name) DO UPDATE SET data = excluded.data',
    agent_name,
    server_id,
    JSON.stringify(data),
  );
}
const dropRow = (server_id: string, agent_name: string) =>
  core.db.run('DELETE FROM terminals WHERE server_id = ? AND name = ?', server_id, agent_name);

function targetNameOf(t: TerminalTarget, server: Resource<'Server'>): string {
  if (t.type === 'App') return findResource('App', t.params.app)?.name ?? t.params.app;
  if (t.type === 'Sandbox') return findResource('Sandbox', t.params.sandbox)?.name ?? t.params.sandbox;
  return server.name;
}

function fromAgent(server: Resource<'Server'>, info: TerminalInfo, prev?: Terminal | null): Terminal {
  const { name, target } = prev ? { name: prev.name, target: prev.target } : decodeAgentName(server.id, info.name);
  const attach = info.kind === 'server' && info.command.startsWith('docker attach ');
  return {
    name,
    target,
    target_name: targetNameOf(target, server),
    command: attach ? 'attach' : info.command,
    stored_size_kb: Math.round(info.stored_size_kb * 10) / 10,
    created_at: info.created_at,
    server_id: server.id,
    server_name: server.name,
    agent_name: info.name,
    alive: info.alive,
    mode: prev?.mode ?? (target.type === 'Server' ? undefined : attach ? 'attach' : 'exec'),
    container: prev?.container ?? (info.container || (attach ? info.command.split(' ').pop() : undefined)),
  };
}

const lastSync = new Map<string, number>();
const syncing = new Map<string, Promise<void>>();
/** Make the table match what the agent holds now. */
function reconcile(server: Resource<'Server'>): Promise<void> {
  const cur = syncing.get(server.id);
  if (cur) return cur;
  const p = (async () => {
    if (!isConnected(server.id)) return;
    const live = (await agent(server.id).call('terminal.list', {}, { timeout: 5_000 })) as TerminalInfo[];
    const rows = core.db.all<Row>('SELECT name, server_id, data FROM terminals WHERE server_id = ?', server.id);
    const byName = new Map(rows.map((r) => [r.name, rowToTerminal(r)]));
    core.db.tx(() => {
      for (const info of live) saveRow(fromAgent(server, info, byName.get(info.name)));
      const names = new Set(live.map((x) => x.name));
      for (const r of rows) if (!names.has(r.name)) dropRow(server.id, r.name);
    });
    lastSync.set(server.id, Date.now());
  })()
    // the list is read again at the next sync
    .catch(() => {})
    .finally(() => syncing.delete(server.id));
  syncing.set(server.id, p);
  return p;
}

/** May this person see (and use) a session? Server and container sessions follow the server; app and sandbox ones their resource. */
function visible(user: User, t: Terminal): boolean {
  switch (t.target.type) {
    case 'Server':
    case 'Container':
      return can(user, { type: 'Server', id: t.server_id }, 'View', 'Terminal');
    case 'App':
      return can(user, { type: 'App', id: t.target.params.app }, 'View', 'Terminal');
    case 'Sandbox':
      return can(user, { type: 'Sandbox', id: t.target.params.sandbox }, 'View', 'Terminal');
  }
}

const sameTarget = (a: TerminalTarget, b: TerminalTarget) => {
  if (a.type !== b.type) return false;
  const pa = a.params as Record<string, string | undefined>;
  const pb = b.params as Record<string, string | undefined>;
  return Object.keys(pb).every((k) => pb[k] === undefined || pa[k] === pb[k]);
};

// ---------------------------------------------------------------- create, delete, run
async function createTerminal(
  user: User,
  req: {
    name?: string;
    target: TerminalTarget;
    command?: string;
    mode?: ContainerMode;
    recreate?: RecreateMode;
    cols?: number;
    rows?: number;
  },
  record = true,
): Promise<Terminal> {
  const mode: ContainerMode | undefined = req.target?.type === 'Server' ? undefined : req.mode === 'attach' ? 'attach' : 'exec';
  const r = resolveTarget(user, req.target, { mode, needContainer: req.target?.type === 'App' });
  const command = req.command?.trim() || undefined;
  const name = (req.name?.trim() || defaultName(r.target, { command, mode }, r.container)).trim();
  if (!NAME.test(name)) throw new HttpError(400, { code: 'err.terminals.aTerminalNameHas1To' });
  if (!isConnected(r.server.id)) throw new HttpError(503, { code: 'err.upgrades.nameIsNotConnected', params: { name: r.server.name } });
  const agentName = agentNameOf(r.target, name);
  const recreate: RecreateMode = req.recreate ?? 'Never';
  const peer = agent(r.server.id);
  const existing = ((await peer.call('terminal.list', {}, { timeout: 10_000 })) as TerminalInfo[]).find((x) => x.name === agentName);
  // Never keeps a session, but refuses one asked for with a different command
  if (existing?.alive && recreate === 'Never' && command) {
    const was = existing.command.startsWith('docker attach ') ? 'attach' : existing.command;
    const want = mode === 'attach' ? 'attach' : command;
    if (was !== want) throw new HttpError(409, { code: 'err.terminals.aTerminalNamedNameAlreadyRuns', params: { name, was } });
  }
  let info: TerminalInfo;
  if (mode === 'attach') {
    info = await peer.call(
      'fleet.terminal.attach',
      { name: agentName, container: r.container!, recreate, cols: req.cols, rows: req.rows },
      { timeout: 30_000 },
    );
  } else if (r.target.type === 'Server') {
    info = await peer.call(
      'terminal.create',
      { name: agentName, kind: 'server', command, recreate, cols: req.cols, rows: req.rows },
      { timeout: 30_000 },
    );
  } else {
    if (!r.container) throw new HttpError(400, { code: 'err.terminals.nameTheContainer' });
    // a sandbox's shell is msb's interactive exec in its microVM; a container's, docker exec
    info = await peer.call(
      'terminal.create',
      {
        name: agentName,
        kind: r.target.type === 'Sandbox' ? 'sandbox' : 'container',
        container: r.container,
        command: command ?? 'sh',
        recreate,
        cols: req.cols,
        rows: req.rows,
      },
      { timeout: 30_000 },
    );
  }
  const t: Terminal = {
    ...fromAgent(r.server, { ...info, stored_size_kb: info.stored_size_kb ?? 0, alive: info.alive ?? true }, null),
    name,
    target: r.target,
    target_name: r.target_name,
    mode,
    container: r.container,
  };
  saveRow(t);
  if (record && (!existing || existing.created_at !== info.created_at)) {
    recordWrite(
      'CreateTerminal',
      r.owner,
      user,
      `Opened terminal ${name}${r.container ? ` in ${r.container}` : ''} on ${r.server.name} (${t.command})`,
    );
  }
  return t;
}

async function deleteTerminal(user: User, req: { target: TerminalTarget; terminal: string }) {
  const r = resolveTarget(user, req.target);
  const name = String(req.terminal ?? '').trim();
  if (!NAME.test(name)) throw new HttpError(400, { code: 'err.terminals.nameTheTerminal1To100' });
  let agentName = agentNameOf(r.target, name);
  // an app session made without a service is found by its name among the app's sessions
  if (r.target.type === 'App' && !(r.target.params as { service?: string }).service) {
    const row = core.db
      .all<Row>('SELECT name, server_id, data FROM terminals WHERE server_id = ?', r.server.id)
      .map(rowToTerminal)
      .find((t) => t && t.name === name && sameTarget(t.target, r.target));
    if (row) agentName = row.agent_name;
  }
  if (isConnected(r.server.id)) await agent(r.server.id).call('terminal.delete', { name: agentName }, { timeout: 15_000 });
  dropRow(r.server.id, agentName);
  recordWrite('DeleteTerminal', r.owner, user, `Closed terminal ${name} on ${r.server.name}`);
  return {};
}

/**
 * Run one command in a session (made first when `init` is given), streaming its output; resolves with the
 * exit code. Actions call this.
 */
async function runInTerminal(
  user: User,
  body: { target: TerminalTarget; terminal?: string; command: string; init?: InitTerminal; tty?: boolean },
  onData: (text: string, stderr?: boolean) => void,
  signal?: AbortSignal,
): Promise<{ exit_code: number; terminal: string }> {
  const command = String(body.command ?? '');
  if (!command.trim()) throw new HttpError(400, { code: 'err.sandboxes.giveACommand' });
  // `tty: false`, a server's command run whole by its shell with no terminal (no session kept, no prompt, no
  // echo), its stdout and stderr apart, and its exit status as it is
  if (body.tty === false) {
    if (body.target?.type !== 'Server') throw new HttpError(400, { code: 'err.terminals.aCommandWithoutATerminalRuns' });
    if (body.terminal || body.init) throw new HttpError(400, { code: 'err.terminals.aCommandWithoutATerminalRuns2' });
    const r = resolveTarget(user, body.target);
    if (!isConnected(r.server.id)) throw new HttpError(503, { code: 'err.upgrades.nameIsNotConnected', params: { name: r.server.name } });
    const h = agent(r.server.id).open(
      'terminal.run',
      { command },
      { timeout: 0, onEvent: (d: { data?: string; stderr?: boolean }) => d?.data && onData(d.data, d.stderr) },
    );
    const stop = () => h.cancel();
    signal?.addEventListener('abort', stop);
    try {
      const res = await h.result;
      return { exit_code: res.exit_code, terminal: '' };
    } finally {
      signal?.removeEventListener('abort', stop);
    }
  }
  const mode = body.init?.mode === 'attach' ? 'attach' : undefined;
  if (mode) throw new HttpError(400, { code: 'err.terminals.commandsRunInExecTerminalsNot' });
  const r = resolveTarget(user, body.target, { needContainer: body.target?.type === 'App' && !!body.init });
  const name = (body.terminal?.trim() || defaultName(r.target, body.init, r.container)).trim();
  if (!NAME.test(name)) throw new HttpError(400, { code: 'err.terminals.aTerminalNameHas1To' });
  if (body.init)
    await createTerminal(
      user,
      { name, target: body.target, command: body.init.command, recreate: body.init.recreate ?? 'Never', mode: 'exec' },
      false,
    );
  if (!isConnected(r.server.id)) throw new HttpError(503, { code: 'err.upgrades.nameIsNotConnected', params: { name: r.server.name } });
  const agentName = agentNameOf(r.target, name);
  const h = agent(r.server.id).open(
    'terminal.execute',
    { name: agentName, command },
    { timeout: 0, onEvent: (d: { data?: string }) => d?.data && onData(d.data) },
  );
  const stop = () => h.cancel();
  signal?.addEventListener('abort', stop);
  try {
    const res = await h.result.catch((e: Error) => {
      if (/No terminal named/.test(e.message))
        throw new HttpError(404, { code: 'err.terminals.noTerminalNamedNamePassInit', params: { name } });
      throw e;
    });
    return { exit_code: res.exit_code, terminal: name };
  } finally {
    signal?.removeEventListener('abort', stop);
  }
}

/**
 * A command that ran, in Activity: who ran it, where, in which terminal and how it ended, never the command itself.
 * The API's calls and the routes of the same names both say so here (`operation` is one of execBodies' names:
 * audit-map.ts lists each as no security event).
 */
function ranCommand(operation: string, where: Resolved, user: User, r: { exit_code: number; terminal: string }) {
  recordWrite(
    operation,
    where.owner,
    user,
    `Ran a command ${r.terminal ? `in terminal ${r.terminal}` : 'without a terminal'} on ${where.server.name}: exit ${r.exit_code}`,
  );
}

// ---------------------------------------------------------------- the older exec calls, as terminal targets
type ExecBody = { target: TerminalTarget; terminal?: string; command: string; init?: InitTerminal; tty?: boolean };
type ContainerExecParams = { server: string; container: string; shell?: string; command: string; recreate?: RecreateMode };
type AppExecParams = { app: string; service: string; shell?: string; command: string; recreate?: RecreateMode };
type SandboxExecParams = { sandbox: string; shell?: string; command: string; recreate?: RecreateMode };
/** what each run-a-command call takes, for the API reference and the dispatcher's check (its handler is made in a loop, so openapi.ts cannot read it) */
const EXEC_TYPES: Record<string, string> = {
  ExecuteTerminal: 'ExecBody',
  ExecuteContainerExec: 'ContainerExecParams',
  ExecuteAppExec: 'AppExecParams',
  ExecuteSandboxExec: 'SandboxExecParams',
};
const SHELL = {
  shell: 'the shell the terminal runs (default sh)',
  command: 'the command to run',
  recreate: 'Never, Always or DifferentCommand (default): when the terminal is made again',
};
const EXEC_PARAMS: Record<string, Record<string, string>> = {
  ExecuteTerminal: {
    target: '{ type, params }: Server { server }, Container { server, container }, App { app, service } or Sandbox { sandbox }',
    terminal: 'the terminal to run it in (made when it is not there)',
    command: 'the command to run',
    init: '{ command, recreate, mode }: how the terminal is made',
  },
  ExecuteContainerExec: { server: 'the server: id or name', container: 'the container', ...SHELL },
  ExecuteAppExec: { app: 'the app: id or name', service: 'the service', ...SHELL },
  ExecuteSandboxExec: { sandbox: 'the sandbox: id or name', ...SHELL },
};
const execBodies: Record<string, (p: any) => ExecBody> = {
  ExecuteTerminal: (p: ExecBody) => p,
  ExecuteContainerExec: (p: ContainerExecParams) => ({
    target: { type: 'Container', params: { server: p.server, container: p.container } },
    terminal: p.shell || 'sh',
    command: p.command,
    init: { command: p.shell || 'sh', recreate: p.recreate ?? 'DifferentCommand' },
  }),
  ExecuteAppExec: (p: AppExecParams) => ({
    target: { type: 'App', params: { app: p.app, service: p.service } },
    terminal: p.shell || 'sh',
    command: p.command,
    init: { command: p.shell || 'sh', recreate: p.recreate ?? 'DifferentCommand' },
  }),
  ExecuteSandboxExec: (p: SandboxExecParams) => ({
    target: { type: 'Sandbox', params: { sandbox: p.sandbox } },
    terminal: p.shell || 'sh',
    command: p.command,
    init: { command: p.shell || 'sh', recreate: p.recreate ?? 'DifferentCommand' },
  }),
};

/** The session token a request carries (a bearer token, or the cookie). */
function sessionOf(c: Context): string | undefined {
  const bearer = c.req.header('authorization')?.match(/^Bearer (.+)$/)?.[1];
  if (bearer) return bearer;
  const cookie = (c.req.header('cookie') ?? '')
    .split(';')
    .map((x) => x.trim().split('='))
    .find(([k]) => k === 'vigil_session')?.[1];
  try {
    return cookie ? decodeURIComponent(cookie) : undefined;
  } catch {
    return undefined;
  }
}
/** The person behind an HTTP request (session cookie, bearer token or API key). */
function requestUser(c: Context): User | null {
  const key = c.req.header('x-api-key');
  const ip = clientIp(c);
  if (key) return userFromApiKey(key, c.req.header('x-api-secret'), ip);
  const bearer = c.req.header('authorization')?.match(/^Bearer (.+)$/)?.[1];
  if (bearer) return userFromSession(bearer, { ip });
  // a request the cookie carries must come from Vigil's own pages
  if (!sameOrigin(c.req.header('origin'), c.req.header('host'))) return null;
  return userFromSession(sessionOf(c), { ip });
}
function sameOrigin(origin: string | undefined, host: string | undefined): boolean {
  if (!origin) return true;
  try {
    const o = new URL(origin);
    return o.host === host || o.host === new URL(core.config.public_url).host;
  } catch {
    return false;
  }
}

/**
 * POST /terminal/run and /terminal/run/{container,app,sandbox}: the command's output
 * as it comes, one JSON object a line: {"data": "..."} … then {"exit_code": n} (or {"error": "..."}).
 * Mount with `app.route('/terminal', terminalRoutes())`.
 */
export function terminalRoutes() {
  const app = new Hono();
  const handle = (kind: keyof typeof execBodies) => async (c: Context) => {
    const refused = (e: HttpError) =>
      c.json({ error: e.message, code: e.code, ...(e.params ? { params: e.params } : {}) }, e.status as 400);
    const user = requestUser(c);
    if (!user) return refused(new HttpError(401, { code: 'err.authRoutes.signInFirst' }));
    if (core.config.read_only_ui && !c.req.header('x-api-key') && !user.admin)
      return refused(new HttpError(403, { code: 'err.api.readOnlyUi' }));
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return refused(new HttpError(400, { code: 'err.api.bodyNotJson' }));
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return refused(new HttpError(400, { code: 'err.api.bodyNotObject' }));
    let body: ExecBody;
    try {
      // the same check as the API's call of this name (params.ts)
      body = execBodies[kind]!(checkParams(kind, raw as Record<string, unknown>));
    } catch (e) {
      if (e instanceof HttpError) return refused(e);
      throw e;
    }
    // a refusal (no permission, no such target, no command) is the response's own status, before the stream
    // starts: scripts and `curl -f` read a 200 as success
    let where: Resolved;
    try {
      if (!String(body.command ?? '').trim()) throw new HttpError(400, { code: 'err.sandboxes.giveACommand' });
      if (body.init?.mode === 'attach') throw new HttpError(400, { code: 'err.terminals.commandsRunInExecTerminalsNot' });
      where = resolveTarget(user, body.target, { needContainer: body.target?.type === 'App' && !!body.init });
    } catch (e) {
      if (e instanceof HttpError) return refused(e);
      throw e;
    }
    const enc = new TextEncoder();
    const abort = new AbortController();
    c.req.raw.signal?.addEventListener('abort', () => abort.abort());
    const stream = new ReadableStream<Uint8Array>({
      start(ctl) {
        const line = (o: object) => {
          try {
            ctl.enqueue(enc.encode(`${JSON.stringify(o)}\n`));
          } catch {
            // the stream is closed: the person left
          }
        };
        // as the /ws streams, a running command ends once the person may no longer run it there
        let ended = '';
        // its session ended (signed out, revoked): the command ends now, not at the next check
        const sid = user.key_scope ? undefined : sessionIdOf(sessionOf(c));
        const offSession = bus.on((e) => {
          // the session ended, or (whatever started it, a session or an API key) its person was deactivated
          if (!((e.type === 'session_revoked' && sid && e.session_id === sid) || (e.type === 'user_deactivated' && e.user_id === user.id)))
            return;
          ended = new HttpError(401, { code: 'err.terminals.signedOut' }).message;
          abort.abort();
        });
        const recheck = setInterval(() => {
          // a command started with an API key is checked again as that key (revoked, narrowed: it ends)
          // a session's command ends with the session (signed out, revoked, refused by the directory), as /ws does
          const now = user.key_scope
            ? userForKey(user.key_scope.key, clientIp(c))
            : userFromSession(sessionOf(c), { touch: false, ip: clientIp(c) });
          try {
            if (!now?.enabled) throw new HttpError(401, { code: 'err.terminals.signedOut' });
            resolveTarget(now, body.target);
          } catch (e) {
            ended = (e as Error).message;
            abort.abort();
          }
        }, 5000);
        runInTerminal(user, body, (data, stderr) => line(stderr ? { data, stderr: true } : { data }), abort.signal)
          .then((r) => {
            // every command run through the route is recorded, as the API's call of the same name records
            // it: in a terminal made for it (`init`), in one that was there, or with none. Never the command itself
            ranCommand(kind, where, user, r);
            line({ exit_code: r.exit_code });
          })
          .catch((e) => line({ error: ended || (e as Error).message, status: ended ? 403 : (e as HttpError).status }))
          .finally(() => {
            clearInterval(recheck);
            offSession();
            try {
              ctl.close();
            } catch {
              // already closed
            }
          });
      },
      cancel() {
        abort.abort();
      },
    });
    return new Response(stream, {
      headers: { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
    });
  };
  app.post('/run', handle('ExecuteTerminal'));
  app.post('/run/container', handle('ExecuteContainerExec'));
  app.post('/run/app', handle('ExecuteAppExec'));
  app.post('/run/sandbox', handle('ExecuteSandboxExec'));
  return app;
}

// ---------------------------------------------------------------- list
type SortBy = 'Name' | 'Target' | 'Command' | 'Size' | 'Created';
async function listTerminals(
  user: User,
  p: {
    target?: TerminalTarget;
    terms?: string[];
    sort_by?: SortBy;
    sort_desc?: boolean;
    use_names?: boolean;
    limit?: number;
    page?: number;
  } = {},
): Promise<Terminal[]> {
  let servers: Resource<'Server'>[];
  let only: Resolved | undefined;
  if (p.target) {
    only = resolveTarget(user, p.target);
    servers = [only.server];
  } else {
    const ids = new Set(core.db.all<{ server_id: string }>('SELECT DISTINCT server_id FROM terminals').map((r) => r.server_id));
    servers = allResources('Server').filter(
      (s) => ids.has(s.id) || (isConnected(s.id) && can(user, { type: 'Server', id: s.id }, 'View', 'Terminal')),
    );
  }
  // reconcile with the agents, but never keep the list waiting long
  await Promise.race([
    Promise.all(servers.filter((s) => Date.now() - (lastSync.get(s.id) ?? 0) > 1500).map(reconcile)),
    new Promise((r) => setTimeout(r, 900)),
  ]);
  const known = new Map(allResources('Server').map((s) => [s.id, s]));
  let out: Terminal[] = [];
  for (const s of servers) {
    for (const r of core.db.all<Row>('SELECT name, server_id, data FROM terminals WHERE server_id = ?', s.id)) {
      const t = rowToTerminal(r);
      if (!t || !known.has(t.server_id)) continue;
      if (only ? !sameTarget(t.target, only.target) : !visible(user, t)) continue;
      out.push({ ...t, server_name: known.get(t.server_id)!.name, target_name: targetNameOf(t.target, known.get(t.server_id)!) });
    }
  }
  if (p.use_names) {
    out = out.map((t) => {
      const tg = structuredClone(t.target) as TerminalTarget;
      const prm = tg.params as Record<string, string | undefined>;
      if ('server' in prm && prm.server) prm.server = t.server_name;
      if (tg.type === 'App' || tg.type === 'Sandbox') prm[tg.type === 'App' ? 'app' : 'sandbox'] = t.target_name;
      return { ...t, target: tg };
    });
  }
  const terms = (p.terms ?? []).map((x) => x.toLowerCase()).filter(Boolean);
  if (terms.length) out = out.filter((t) => terms.every((x) => t.name.toLowerCase().includes(x)));
  const key = (t: Terminal): string | number => {
    switch (p.sort_by) {
      case 'Target':
        return `${t.target.type}:${t.target_name}`;
      case 'Command':
        return t.command;
      case 'Size':
        return t.stored_size_kb;
      case 'Created':
        return t.created_at;
      default:
        return t.name;
    }
  };
  out.sort((a, b) => {
    const ka = key(a);
    const kb = key(b);
    const c = typeof ka === 'number' ? ka - (kb as number) : String(ka).localeCompare(String(kb));
    return c || a.name.localeCompare(b.name);
  });
  if (p.sort_desc) out.reverse();
  const limit = Math.max(0, Number(p.limit ?? 0));
  if (limit) out = out.slice(limit * Number(p.page ?? 0), limit * Number(p.page ?? 0) + limit);
  return out;
}

export function registerTerminals() {
  read(
    'ListTerminals',
    (
      p: {
        target?: TerminalTarget;
        terms?: string[];
        sort_by?: SortBy;
        sort_desc?: boolean;
        use_names?: boolean;
        limit?: number;
        page?: number;
      },
      ctx,
    ) => listTerminals(ctx.user, p),
  );
  write(
    'CreateTerminal',
    (
      p: {
        name?: string;
        target: TerminalTarget;
        command?: string;
        mode?: ContainerMode;
        recreate?: RecreateMode;
        cols?: number;
        rows?: number;
      },
      ctx,
    ) => createTerminal(ctx.user, p),
  );
  write('DeleteTerminal', (p: { target: TerminalTarget; terminal: string }, ctx) => deleteTerminal(ctx.user, p));
  // one server's terminals (`server`), several servers' (`servers`: names or ids), or, with neither, every server's
  // the caller may open terminals on
  write('DeleteAllTerminals', async (p: { server?: string; servers?: string[] }, ctx) => {
    const one = p.server !== undefined && p.server !== '';
    const refs = one ? [String(p.server)] : Array.isArray(p.servers) ? p.servers.map(String) : undefined;
    const servers = refs
      ? refs.map((ref) => {
          const s = findResource('Server', ref);
          if (!s) throw new HttpError(404, { code: 'err.apps.noServerNamedServer', params: { server: ref || '(none given)' } });
          require_(ctx.user, { type: 'Server', id: s.id }, 'View', 'Terminal');
          return s;
        })
      : allResources('Server').filter((s) => can(ctx.user, { type: 'Server', id: s.id }, 'View', 'Terminal'));
    const results = await Promise.all(
      servers.map(async (s) => {
        try {
          const { deleted } = isConnected(s.id) ? await agent(s.id).call('terminal.delete_all', {}, { timeout: 30_000 }) : { deleted: 0 };
          core.db.run('DELETE FROM terminals WHERE server_id = ?', s.id);
          return { server: s.name, deleted };
        } catch (e) {
          if (one) throw e;
          return { server: s.name, deleted: 0, error: (e as Error).message };
        }
      }),
    );
    const total = results.reduce((n, r) => n + r.deleted, 0);
    const target = one ? { type: 'Server' as const, id: servers[0]!.id } : { type: 'System' as const, id: '' };
    recordWrite(
      'DeleteAllTerminals',
      target,
      ctx.user,
      one
        ? `Closed ${total} terminal${total === 1 ? '' : 's'} on ${servers[0]!.name}`
        : `Closed ${total} terminal${total === 1 ? '' : 's'} on ${results.length} server${results.length === 1 ? '' : 's'}`,
    );
    return one ? { deleted: total } : { servers: results, deleted: total };
  });
  // running a command and waiting for its end (Actions, the CLI); the HTTP route streams the same
  for (const name of Object.keys(execBodies)) {
    write(
      name,
      async (p: Record<string, unknown>, ctx) => {
        const output = terminalOutput();
        const body = execBodies[name]!(p);
        const r = await runInTerminal(ctx.user, body, output.append);
        ranCommand(name, resolveTarget(ctx.user, body.target), ctx.user, r);
        return { exit_code: r.exit_code, ...output.result(), terminal: r.terminal };
      },
      { params: EXEC_PARAMS[name], type: EXEC_TYPES[name] },
    );
  }
}
