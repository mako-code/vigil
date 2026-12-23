/**
 * The browser's one socket. Core pushes every event the person may see (updates as they stream, state changes,
 * stats, alerts); the browser opens streams over it (follow a container's logs, a terminal, docker events),
 * each with an id, input and close.
 *
 *   browser → { t:'stream', id, kind, params } | { t:'input', id, d } | { t:'close', id } | { t:'ping' }
 *   core    → { t:'event', e } | { t:'data', id, d } | { t:'end', id, error? } | { t:'pong' } | { t:'hello', user }
 */
import type WebSocket from 'ws';
import type { CallHandle, LeanVigilEvent, ResourceType, User } from '@vigil/shared';
import { printed } from '@vigil/shared';
import { alertAudienceAllows, hasAlertAudience } from './alert-audience.ts';
import { bus, type BusEvent } from './bus.ts';
import { agent } from './agents.ts';
import { can } from './permissions.ts';
import { findResource } from './resources.ts';
import { redactDeep } from './secrets.ts';
import { HttpError, sessionIdOf, userForKey, userFromSession } from './users.ts';
import { containersOf, containerSecrets, guardAppContainers, appSecrets, appServerId, swarmServiceOf } from './modules/apps.ts';
import { core } from './core.ts';
import { authorizeSandboxStream } from './modules/sandboxes.ts';

/** A stream's end in error: the English words, and Core's code and params when it gave them, so the web says them in
 * the person's language (as the API's refusals do). */
function endError(e: unknown): { error: string; code?: string; params?: Record<string, unknown> } {
  const err = e as { message: string; code?: string; params?: Record<string, unknown> };
  return { error: err.message, ...(err.code ? { code: err.code } : {}), ...(err.params ? { params: err.params } : {}) };
}

/** What may wait in memory for a browser to take it: past the first its streams end, past the second its socket does. */
const STREAM_HELD_MAX = 4 * 1024 * 1024;
const SOCKET_HELD_MAX = 32 * 1024 * 1024;

/**
 * An event as a socket is sent it: written out once, however many are open. A run goes whole, or without its steps'
 * output to those that asked (Vigil's own pages and CLI: a run that prints much is otherwise sent again at every step).
 */
const frames = { whole: new WeakMap<BusEvent, string>(), lean: new WeakMap<BusEvent, string>() };
function frameOf(e: BusEvent, lean: boolean): string {
  const cache = frames[lean && e.type === 'run' ? 'lean' : 'whole'];
  let frame = cache.get(e);
  if (frame === undefined) {
    frame = JSON.stringify({ t: 'event', e: lean && e.type === 'run' ? withoutOutput(e.run) : e });
    cache.set(e, frame);
  }
  return frame;
}
function withoutOutput({ logs, ...run }: Extract<BusEvent, { type: 'run' }>['run']): LeanVigilEvent {
  const steps = logs.map((l) => {
    const { stdout: _out, stderr: _err, cut: _cut, ...step } = l;
    return { ...step, out: printed(l, 'out'), err: printed(l, 'err') };
  });
  return { type: 'run', run, steps };
}

type StreamKind =
  | 'container_logs'
  | 'service_logs'
  | 'terminal'
  | 'container_exec'
  | 'container_attach'
  | 'docker_events'
  | 'sandbox_logs'
  | 'sandbox_exec';

interface StreamReq {
  t: 'stream';
  id: string;
  kind: StreamKind;
  params: Record<string, any>;
}

/**
 * Which server a stream runs on, after checking the person may open it. The rules: logs need View and
 * Logs, terminals Read and Terminal, attach Read and Attach. An app only opens its own containers; named terminal sessions on a server need Terminal on that server.
 */

function authorizeStream(
  user: User,
  kind: StreamKind,
  p: Record<string, any>,
): { server: string; method: string; params: Record<string, unknown>; redact: string[] } {
  const need = (type: ResourceType, ref: string, specific?: 'Logs' | 'Terminal' | 'Attach') => {
    const r = findResource(type, ref);
    if (!r) throw new HttpError(404, { code: 'err.noTypeNamed', params: { type: type, ref } });
    if (!can(user, { type, id: r.id }, 'View', specific))
      throw new HttpError(403, { code: 'err.ws.youNeedReadVOnName', params: { specific: specific ?? 'none', name: r.name } });
    return r;
  };
  const specificFor: Record<StreamKind, 'Logs' | 'Terminal' | 'Attach' | undefined> = {
    container_logs: 'Logs',
    service_logs: 'Logs',
    terminal: 'Terminal',
    container_exec: 'Terminal',
    container_attach: 'Attach',
    docker_events: undefined,
    sandbox_logs: 'Logs',
    sandbox_exec: 'Terminal',
  };
  // a sandbox's logs (msb logs -f) and a shell in it (msb exec -t)
  if (kind === 'sandbox_logs' || kind === 'sandbox_exec') return authorizeSandboxStream(user, kind, p);
  const specific = specificFor[kind];
  let server: string;
  if (kind === 'service_logs') {
    // a swarm app's service, followed through its manager: every node's tasks (the containers on one server are
    // only the tasks that happen to run there)
    if (!p.app) throw new HttpError(400, { code: 'err.ws.aServiceLogFollowsASwarm' });
    const s = need('App', p.app, 'Logs');
    guardAppContainers(s as never, user, 'Logs');
    const id = swarmServiceOf(s as never, String(p.service ?? ''));
    const manager = appServerId(s as never);
    if (!manager) throw new HttpError(409, { code: 'err.ws.nameHasNoManagerToRead', params: { name: s.name } });
    return {
      server: manager,
      method: 'swarm.service.logs.follow',
      params: { id, tail: Math.min(Number(p.tail ?? 200), 20_000), timestamps: p.timestamps !== false },
      redact: appSecrets(s as never),
    };
  }
  if (p.app) {
    if (kind === 'docker_events') throw new HttpError(403, { code: 'err.ws.openThisFromTheServer' });
    const type = 'App';
    const r = need(type, p.app, specific);
    // a swarm app that names no server streams from the manager it runs on now
    server = appServerId(r as never) ?? '';
    if (kind === 'terminal') {
      // a session made for this app (its owner), never a server shell
      const row = core.db.get<{ data: string }>(
        'SELECT data FROM terminals WHERE server_id = ? AND name = ?',
        server,
        String(p.terminal ?? ''),
      );
      const owner = row ? (JSON.parse(row.data) as { owner?: { type: string; id: string } }).owner : undefined;
      if (!owner || owner.type !== type || owner.id !== r.id)
        throw new HttpError(403, { code: 'err.ws.thatSessionDoesNotBelongTo', params: { name: r.name } });
    } else {
      const mine = containersOf(r as never).map((c) => c.name);
      if (!mine.includes(p.container))
        throw new HttpError(403, { code: 'err.ws.containerDoesNotBelongToName', params: { container: p.container, name: r.name } });
      // a container that only shares the project (a never-deployed app's) is the server's: opened with the server's
      // own grant
      guardAppContainers(r as never, user, specific as 'Logs' | 'Terminal' | 'Attach');
    }
  } else {
    server = need('Server', p.server, specific).id;
  }
  switch (kind) {
    case 'container_logs':
      return {
        server,
        method: 'docker.container.logs.follow',
        params: { name: p.container, tail: Math.min(Number(p.tail ?? 200), 20_000), timestamps: p.timestamps !== false },
        redact: containerSecrets(server, String(p.container ?? '')),
      };
    case 'terminal':
      return { server, method: 'terminal.attach', params: { name: p.terminal, cols: p.cols, rows: p.rows }, redact: [] };
    case 'container_exec':
      return {
        server,
        method: 'container.exec',
        params: { container: p.container, shell: p.shell ?? 'sh', cols: p.cols, rows: p.rows },
        redact: [],
      };
    case 'container_attach':
      return { server, method: 'container.attach', params: { container: p.container, cols: p.cols, rows: p.rows }, redact: [] };
    case 'docker_events':
      return { server, method: 'docker.events', params: { since: p.since }, redact: [] };
  }
}

/**
 * `session` is the session cookie a browser's socket was opened with: the socket lives only as long as
 * that session does, so signing out ends it (its events, its log streams, its shells), as does the session running out.
 */
export function handleBrowserSocket(ws: WebSocket, initial: User, session?: string, ip?: string) {
  // a frame that is not WebSocket makes ws emit 'error'; unheard, any signed-in person's two bytes ended Core
  ws.on('error', () => {});
  // the user as they are now: re-read every few seconds; a disabled or signed-out account loses the socket
  let user = initial;
  let readAt = Date.now();
  const fresh = (): User | null => {
    if (Date.now() - readAt < 5000) return user;
    // a socket opened with an API key is read again as that key (its scope; deleted or expired, it closes); one
    // opened with a session as that session (signed out, run out, or ended with every other: it closes)
    const u = initial.key_scope ? userForKey(initial.key_scope.key, ip ?? '') : userFromSession(session, { touch: false, ip });
    readAt = Date.now();
    if (!u || !u.enabled) {
      ws.close(4401, 'signed out');
      return null;
    }
    user = u;
    return user;
  };
  const streams = new Map<string, CallHandle<unknown>>();
  const asked = new Map<string, StreamReq>();
  /** what each stream was opened with (its agent params), to end it when that changes */
  const openedWith = new Map<string, string>();
  /** Ends a stream and forgets it. */
  const drop = (id: string) => {
    const h = streams.get(id);
    streams.delete(id);
    asked.delete(id);
    openedWith.delete(id);
    h?.cancel();
  };
  const send = (m: unknown) => sendFrame(JSON.stringify(m));
  const sendFrame = (frame: string) => {
    if (ws.readyState !== ws.OPEN) return;
    // a browser that no longer reads: what waits for it is held in Core's memory. It connects again and reads anew
    if (ws.bufferedAmount > SOCKET_HELD_MAX) return ws.terminate();
    ws.send(frame);
  };
  /** it asked for runs without output */
  let lean = false;
  const seen = new Map<string, { ok: boolean; at: number }>();
  const visible = (type: string, id: string) => {
    const user = fresh();
    if (!user) return false;
    if (user.admin || user.super_admin) return true;
    if (type === 'System') return false;
    const k = `${type}:${id}`;
    const c = seen.get(k);
    if (c && Date.now() - c.at < 15_000) return c.ok;
    const ok = can(user, { type: type as ResourceType, id }, 'View');
    seen.set(k, { ok, at: Date.now() });
    return ok;
  };
  const filter = (e: BusEvent) => {
    switch (e.type) {
      case 'run':
        return visible(e.run.target.type, e.run.target.id);
      case 'update_log':
        return visible(e.target.type, e.target.id);
      case 'resource':
      case 'action_state':
        return e.type === 'resource' && e.deleted ? !!fresh() : visible(e.target.type, e.target.id);
      case 'server_stats':
      case 'containers':
      case 'docker_event':
        return visible('Server', e.server_id);
      case 'alert':
        // an alert for chosen people (a request that waits: its approvers) reaches only them; its closing reaches
        // everyone it could have reached, so it leaves every list it was on
        if (hasAlertAudience(e.alert.type)) {
          const u = fresh();
          if (!u) return false;
          // a system one (a secret environment's request) is for its people, admins or not
          const reach = e.alert.target.type === 'System' || visible(e.alert.target.type, e.alert.target.id);
          return reach && (e.alert.resolved || alertAudienceAllows(u, e.alert.type, e.alert.data));
        }
        return visible(e.alert.target.type, e.alert.target.id);
      case 'approval':
        // nothing but "read again": what each person may see is decided by the read
        return true;
      default:
        return false;
    }
  };
  const sid = sessionIdOf(session);
  const off = bus.on((e) => {
    // this socket's session ended (signed out, revoked by its owner or an admin, gone idle): it closes now, and with it
    // every stream it opened (logs, shells)
    if (e.type === 'session_revoked') {
      if (sid && e.session_id === sid) ws.close(4401, 'signed out');
      return;
    }
    // its person was deactivated: every socket of theirs closes now, whatever opened it (a session or an API key)
    if (e.type === 'user_deactivated') {
      if (e.user_id === initial.id) ws.close(4401, 'signed out');
      return;
    }
    if (filter(e)) sendFrame(frameOf(e, lean));
  });
  send({ t: 'hello', user: { id: user.id, username: user.username, admin: user.admin }, version: core.config.version });

  // nothing a browser sends may throw out of this handler (`null` is valid JSON and has no `t`: reading it
  // threw, and an exception in a socket's event handler stops Core)
  ws.on('message', (raw) => {
    try {
      onMessage(raw);
    } catch {
      // a frame Core cannot read is dropped
    }
  });
  const onMessage = (raw: unknown) => {
    let m:
      StreamReq | { t: 'input'; id: string; d: unknown } | { t: 'close'; id: string } | { t: 'runs'; output?: unknown } | { t: 'ping' };
    try {
      m = JSON.parse(String(raw));
    } catch {
      return;
    }
    if (m === null || typeof m !== 'object') return;
    if (m.t === 'ping') return send({ t: 'pong' });
    if (m.t === 'input') return streams.get(m.id)?.input(m.d);
    if (m.t === 'close') return drop(m.id);
    if (m.t === 'runs') return void (lean = m.output === false);
    if (m.t !== 'stream') return;
    const req = m;
    // an id is one stream: the one it named before ends, or it would run on in no list, past the re-check below and
    // past this socket's close
    drop(req.id);
    try {
      const now = fresh();
      if (!now) return;
      const { server, method, params, redact } = authorizeStream(now, req.kind, req.params ?? {});
      const peer = agent(server);
      const h = peer.open(method, params, {
        timeout: 0,
        onEvent: (d) => {
          if (streams.get(req.id) !== h) return;
          // faster than this connection takes it: the stream ends and says so, and can be opened again
          if (ws.bufferedAmount > STREAM_HELD_MAX) return end(endError(new HttpError(503, { code: 'err.ws.connectionTooSlow' })));
          send({ t: 'data', id: req.id, d: redact.length ? redactDeep(d, redact) : d });
        },
      });
      streams.set(req.id, h);
      asked.set(req.id, req);
      openedWith.set(req.id, JSON.stringify(params));
      // said only while the id is still this stream's: one closed, or replaced, ended already
      const end = (how: object) => {
        if (streams.get(req.id) !== h) return;
        drop(req.id);
        send({ t: 'end', id: req.id, ...how });
      };
      h.result.then(
        (r) => end({ r }),
        (e) => end(endError(e)),
      );
    } catch (e) {
      send({ t: 'end', id: req.id, ...endError(e) });
    }
  };
  // an open stream (logs, a shell) ends as soon as the permission that opened it is taken away
  const recheck = setInterval(() => {
    // asked first: a socket whose session ended closes here, with or without a stream open
    const now = fresh();
    if (!now || !asked.size) return;
    for (const [id, req] of asked) {
      try {
        const again = authorizeStream(now, req.kind, req.params ?? {});
        // what it was opened with changed (a sandbox's log read with Terminal, whose terminal
        // transcripts the reader may no longer see): it ends, to be opened again as the reader is now
        if (openedWith.has(id) && openedWith.get(id) !== JSON.stringify(again.params))
          throw new HttpError(403, { code: 'err.ws.yourPermissionsOnThisChangedOpen' });
      } catch (e) {
        drop(id);
        send({ t: 'end', id, ...endError(e) });
      }
    }
  }, 5000);
  ws.on('close', () => {
    off();
    clearInterval(recheck);
    for (const h of streams.values()) h.cancel();
    streams.clear();
    asked.clear();
  });
  const ping = setInterval(() => ws.readyState === ws.OPEN && ws.ping(), 25_000);
  ws.on('close', () => clearInterval(ping));
}
