/**
 * Vigil's MCP server: Streamable HTTP at /mcp on Core's own port (MCP specification 2025-11-25, the official SDK).
 *
 *  - Auth: a Vigil API key on every request, `Authorization: Bearer <key>:<secret>` or `x-api-key` + `x-api-secret`.
 *    No cookie, no session token: an MCP client is never signed in by a browser. Every call acts as the key's user,
 *    re-read on each request (a disabled user or a deleted key stops at once).
 *  - Origin: a request carrying an Origin header (a browser) is answered 403 unless it is the public URL's origin or
 *    one VIGIL_ALLOWED_ORIGINS lists (the spec's DNS-rebinding rule; the host it was sent to does not count).
 *  - Sessions: stateful (progress, elicitation and resource subscriptions need the session's stream). A session is
 *    bound to the key that opened it: another key gets 404 for it. Idle sessions close after 30 minutes; at most 20 a
 *    key, 40 a person and 500 in all (`sessionsToClose`: a person's many keys close only their own sessions).
 *  - Secrets: never shown as typed (markNeverReveal), whatever grant the key holds elsewhere; every answer is masked
 *    once more with every secret Core holds.
 *  - Off: VIGIL_MCP=false, or Settings › AI (kv mcp.enabled false): /mcp answers 404 and open sessions close.
 */
import { randomUUID, createHash } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { McpServer, ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import {
  isInitializeRequest,
  SubscribeRequestSchema,
  UnsubscribeRequestSchema,
  ElicitResultSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { RESOURCE_PLURALS, type ResourceType, type User } from '@vigil/shared';
import { core } from '../core.ts';
import { mcpIdleS } from '../config.ts';
import { bus } from '../bus.ts';
import { userForKey, userFromApiKey } from '../users.ts';
import { can } from '../permissions.ts';
import { markNeverReveal } from '../secrets-lock.ts';
import { clientIp, readBodyText } from '../server.ts';
import type { ApiContext } from '../api.ts';
import { MCP_PROMPTS, MCP_RESOURCES, toolsFor } from './catalog.ts';
import { asText, call, getResource, HANDLERS, masked, presentRun, runTool_, type ToolHelpers } from './tools.ts';

export const MCP_KV = 'mcp.enabled';
/** on unless VIGIL_MCP=false or an admin turned it off in Settings › AI */
export const mcpEnabled = () => core.config.mcp_enabled && core.db.kvGet<boolean>(MCP_KV) !== false;

/** how many sessions stay open: a key's, a person's (whatever keys they use), and Core's in all */
const LIMITS = { perKey: 20, perPerson: 40, max: 500 };

interface Session {
  id: string;
  transport: WebStandardStreamableHTTPServerTransport;
  server: McpServer;
  /** sha256 of the API key that opened it */
  key: string;
  user_id: string;
  last: number;
  off: () => void;
}
const sessions = new Map<string, Session>();
const keyHash = (k: string) => createHash('sha256').update(k).digest('hex');

export const mcpSessions = () => [...sessions.values()].map((s) => ({ user_id: s.user_id, last: s.last }));

/**
 * The sessions that give way before `key` of `user_id` opens one more, oldest first: past the key's limit its own
 * oldest; past the person's limit (all their keys) their own oldest; then, while Core holds its most, the oldest of
 * whoever holds the most sessions, this person first on a tie. before, the oldest of all gave
 * way, so one person with many keys could keep closing everyone else's sessions; now they close only their own.
 */
export function sessionsToClose(
  open: readonly { id: string; key: string; user_id: string; last: number }[],
  key: string,
  user_id: string,
  limits = LIMITS,
): string[] {
  const left = [...open].sort((a, b) => a.last - b.last);
  const out: string[] = [];
  const drop = (s: (typeof left)[number]) => {
    left.splice(left.indexOf(s), 1);
    out.push(s.id);
  };
  for (let mine = left.filter((s) => s.key === key); mine.length >= limits.perKey;) drop(mine.shift()!);
  for (let theirs = left.filter((s) => s.user_id === user_id); theirs.length >= limits.perPerson;) drop(theirs.shift()!);
  while (left.length && left.length >= limits.max) {
    const held = new Map<string, number>();
    for (const s of left) held.set(s.user_id, (held.get(s.user_id) ?? 0) + 1);
    // the new session counts as this person's, so a tie goes against whoever asks for one more
    let heaviest = user_id;
    let most = (held.get(user_id) ?? 0) + 1;
    for (const [u, n] of held) if (n > most) [heaviest, most] = [u, n];
    drop(left.find((s) => s.user_id === heaviest) ?? left[0]);
  }
  return out;
}
export function closeAllMcpSessions() {
  for (const s of [...sessions.values()]) void closeSession(s);
}
async function closeSession(s: Session) {
  if (!sessions.delete(s.id)) return;
  s.off();
  try {
    await s.transport.close();
  } catch {
    // already closed
  }
  try {
    await s.server.close();
  } catch {
    // already closed
  }
}

export function startMcpCleanup() {
  const idle = mcpIdleS() * 1000;
  setInterval(() => {
    const now = Date.now();
    for (const s of [...sessions.values()]) if (now - s.last > idle) void closeSession(s);
  }, 60_000).unref();
}

/** the origins a browser may call /mcp from: the public URL's and VIGIL_ALLOWED_ORIGINS (never "the host it was sent to") */
function mcpOriginAllowed(origin: string | undefined): boolean {
  if (!origin) return true;
  try {
    const o = new URL(origin).origin;
    const allowed = (process.env.VIGIL_ALLOWED_ORIGINS ?? '')
      .split(',')
      .map((x) => x.trim().replace(/(?<!\/)\/+$/, ''))
      .filter(Boolean);
    return o === new URL(core.config.public_url).origin || allowed.includes(o);
  } catch {
    return false;
  }
}

/** the API key and secret a request carries: Bearer key:secret, or the x-api-key / x-api-secret pair */
function mcpCredentials(c: Context): { key: string; secret: string } | null {
  const key = c.req.header('x-api-key');
  if (key) return { key, secret: c.req.header('x-api-secret') ?? '' };
  const bearer = c.req.header('authorization')?.match(/^Bearer\s+(\S+)$/i)?.[1];
  if (!bearer) return null;
  const at = bearer.indexOf(':');
  if (at <= 0) return null;
  return { key: bearer.slice(0, at), secret: bearer.slice(at + 1) };
}

const rpcError = (c: Context, status: number, code: number, message: string, headers: Record<string, string> = {}) => {
  for (const [k, v] of Object.entries(headers)) c.header(k, v);
  return c.json({ jsonrpc: '2.0', error: { code, message }, id: null }, status as 400);
};

/** the user a tool call acts as: read again now (disabled or deleted stops it), never shown a secret as typed */
function callerFor(extra: { authInfo?: { extra?: Record<string, unknown> } }): ApiContext {
  // the key read again now, with its scope (deleted, expired or its person disabled: the call is refused)
  const u = userForKey(String(extra.authInfo?.extra?.key ?? ''), String(extra.authInfo?.extra?.ip ?? ''));
  if (!u || !u.enabled) throw new Error('The API key is gone or expired, or its user is disabled');
  const user: User = { ...u };
  markNeverReveal(user, { mcp: true });
  return { user, ip: String(extra.authInfo?.extra?.ip ?? ''), credential: `mcp:${extra.authInfo?.extra?.key ?? ''}` };
}

const URI_TYPE: Record<string, ResourceType> = { app: 'App', server: 'Server' };

function buildServer(sessionRef: { id?: string; key: string }): { server: McpServer; off: () => void } {
  const server = new McpServer(
    { name: 'vigil', title: 'Vigil', version: core.config.version },
    {
      capabilities: { logging: {}, resources: { subscribe: true, listChanged: true } },
      instructions:
        'Vigil runs Docker across a fleet of servers: apps (a compose project, or one image), builds, workflows, sandboxes. Start with vigil_fleet_status. Find things with vigil_list_resources and read one with vigil_get_resource. Deploy, start, restart, stop and destroy with the lifecycle tools; after a failed run, vigil_explain_failure says why. Anything else the API does: vigil_list_calls, then vigil_read / vigil_write / vigil_execute. You act as the API key’s user, with their permissions; secrets are always masked. Ask your person before stopping or removing anything.',
    },
  );

  // ---- tools: the ones the session's key can use
  for (const t of toolsFor(userForKey(sessionRef.key)?.key_scope?.access)) {
    server.registerTool(
      t.name,
      {
        title: t.title,
        description: t.description,
        inputSchema: z.object(t.input).strict(),
        annotations: { title: t.title, ...t.annotations },
      },
      async (args: Record<string, unknown>, extra) => {
        const ctx = callerFor(extra);
        const token = extra._meta?.progressToken;
        let n = 0;
        const h: ToolHelpers = {
          ctx,
          signal: extra.signal,
          progress:
            token !== undefined
              ? // a client that takes no progress notes still gets the answer
                (message) =>
                  void extra
                    .sendNotification({ method: 'notifications/progress', params: { progressToken: token, progress: ++n, message } })
                    .catch(() => {})
              : undefined,
          ask: server.server.getClientCapabilities()?.elicitation
            ? async (message) => {
                try {
                  const r = await extra.sendRequest(
                    {
                      method: 'elicitation/create',
                      params: {
                        mode: 'form',
                        message,
                        requestedSchema: {
                          type: 'object',
                          properties: { confirm: { type: 'boolean', title: 'Yes, go ahead', description: message } },
                          required: ['confirm'],
                        },
                      },
                    },
                    ElicitResultSchema,
                    { timeout: 300_000 },
                  );
                  return r.action === 'accept' && (r.content as { confirm?: unknown } | undefined)?.confirm === true;
                } catch {
                  return false;
                }
              }
            : undefined,
        };
        const r = await runTool_(t.name, args, h);
        return { content: [{ type: 'text' as const, text: r.text }], ...(r.isError ? { isError: true } : {}) };
      },
    );
  }

  // ---- resources
  const json = (uri: string, v: unknown) => ({ contents: [{ uri, mimeType: 'application/json', text: asText(masked(v)) }] });
  const helpers = (extra: Parameters<typeof callerFor>[0]): ToolHelpers => ({ ctx: callerFor(extra) });
  const fleet = MCP_RESOURCES.find((r) => r.name === 'fleet')!;
  server.registerResource(
    'fleet',
    fleet.uri,
    { title: fleet.title, description: fleet.description, mimeType: 'application/json' },
    async (uri, extra) => json(uri.href, await HANDLERS.vigil_fleet_status({}, helpers(extra))),
  );
  for (const [slug, type] of Object.entries(URI_TYPE)) {
    const spec = MCP_RESOURCES.find((r) => r.name === slug)!;
    server.registerResource(
      slug,
      new ResourceTemplate(spec.uri, {
        list: async (extra) => {
          // a list the key may not read lists nothing
          const xs = await call<any[]>(helpers(extra), 'read', `List${RESOURCE_PLURALS[type]}`, {}).catch(() => []);
          return {
            resources: xs
              .filter((r) => !r.template)
              .map((r) => ({
                uri: `vigil://${slug}/${encodeURIComponent(r.name)}`,
                name: r.name,
                title: `${type} ${r.name}`,
                description: `${type} ${r.name}: ${r.state}`,
                mimeType: 'application/json',
              })),
          };
        },
      }),
      { title: spec.title, description: spec.description, mimeType: 'application/json' },
      async (uri, vars, extra) =>
        json(uri.href, await HANDLERS.vigil_get_resource({ type, name: decodeURIComponent(String(vars.name)) }, helpers(extra))),
    );
  }
  const runLog = MCP_RESOURCES.find((r) => r.name === 'run-log')!;
  server.registerResource(
    'run-log',
    new ResourceTemplate(runLog.uri, { list: undefined }),
    { title: runLog.title, description: runLog.description, mimeType: 'text/plain' },
    async (uri, vars, extra) => {
      const u = await call<any>(helpers(extra), 'read', 'GetRun', { id: String(vars.id) });
      const run = presentRun(u, 100_000);
      const text = [
        `${run.operation} on ${run.target.type} ${run.target.name}: ${run.status} (by ${run.by}${run.via ? ` via ${run.via}` : ''}, ${run.started})`,
        ...run.stages.map((s) =>
          [`\n▸ ${s.stage}${s.ok ? '' : ' (failed)'}`, s.command ? `$ ${s.command}` : '', s.output ?? '', s.errors ?? '']
            .filter(Boolean)
            .join('\n'),
        ),
      ].join('\n');
      return { contents: [{ uri: uri.href, mimeType: 'text/plain', text: masked(text) }] };
    },
  );

  // ---- subscriptions: a resource's state changes are said as notifications/resources/updated
  const subs = new Map<string, { id?: string; type?: ResourceType }>();
  let fleetTimer: ReturnType<typeof setTimeout> | null = null;
  server.server.setRequestHandler(SubscribeRequestSchema, async (req, extra) => {
    const uri = req.params.uri;
    const m = uri.match(/^vigil:\/\/(app|server)\/(.+)$/);
    if (m) {
      // only what this key may read can be followed
      const r = await getResource(helpers(extra), URI_TYPE[m[1]], decodeURIComponent(m[2]));
      subs.set(uri, { id: r.id, type: URI_TYPE[m[1]] });
    } else if (uri === 'vigil://fleet') subs.set(uri, {});
    else throw new Error(`Only vigil://fleet, vigil://app|server/<name> can be followed`);
    return {};
  });
  server.server.setRequestHandler(UnsubscribeRequestSchema, async (req) => {
    subs.delete(req.params.uri);
    return {};
  });
  const off = bus.on((e) => {
    if (!subs.size || e.type !== 'resource' || !sessionRef.id) return;
    // the key as it is now (revoked, expired or narrowed: nothing more is said of what it no longer reads)
    const now = userForKey(sessionRef.key);
    if (!now?.enabled) return;
    for (const [uri, s] of subs) {
      // a client gone since is no one to tell
      if (s.id && s.id === e.target.id && s.type === e.target.type && can(now, { type: s.type!, id: s.id }, 'View'))
        void server.server.sendResourceUpdated({ uri }).catch(() => {});
    }
    if (subs.has('vigil://fleet') && !fleetTimer) {
      fleetTimer = setTimeout(() => {
        fleetTimer = null;
        void server.server.sendResourceUpdated({ uri: 'vigil://fleet' }).catch(() => {});
      }, 2000);
    }
  });

  // ---- prompts
  const P = Object.fromEntries(MCP_PROMPTS.map((p) => [p.name, p]));
  const arg = (d: string, required: boolean) => (required ? z.string().describe(d) : z.string().optional().describe(d));
  const user = (text: string) => ({ messages: [{ role: 'user' as const, content: { type: 'text' as const, text } }] });
  server.registerPrompt(
    'diagnose_app',
    {
      title: P.diagnose_app.title,
      description: P.diagnose_app.description,
      argsSchema: { app: arg(P.diagnose_app.args.app.description, true) },
    },
    ({ app }) =>
      user(
        `Diagnose the Vigil app "${app}". Steps: 1) vigil_get_resource (type App) for its state, services, open alerts and last runs. 2) If a run failed, vigil_explain_failure for it. 3) vigil_get_logs for the app (tail 200, and search for error words) — focus on services that are not running or are unhealthy. 4) vigil_inspect_container on a failing service if its state, health check, mounts or ports may be the cause. Then say in plain words what is wrong, the evidence (quote the log lines), and the fix you propose. Change nothing (no deploy, restart, stop or write) until I agree.`,
      ),
  );
  server.registerPrompt(
    'deploy_compose_safely',
    {
      title: P.deploy_compose_safely.title,
      description: P.deploy_compose_safely.description,
      argsSchema: {
        name: arg(P.deploy_compose_safely.args.name.description, true),
        server: arg(P.deploy_compose_safely.args.server.description, true),
        compose: arg(P.deploy_compose_safely.args.compose.description, false),
      },
    },
    ({ name, server, compose }) =>
      user(
        `Deploy a compose file to Vigil as a new app named "${name}" on server "${server}", safely.\n1) ${compose ? 'Use this compose file:\n```yaml\n' + compose + '\n```' : 'Ask me for the compose file.'}\n2) vigil_create_app with preview: true. Show me the services, images, ports, volumes and the variables it needs, and any problem. Point out risks: privileged containers, host paths, ports clashing with what runs on the server (vigil_list_resources, vigil_get_resource on the server), images without a tag.\n3) Only after I agree: vigil_create_app with preview: false, then vigil_deploy.\n4) Check it came up: vigil_get_resource for its services' state and health, vigil_get_logs for errors. If the deploy failed, vigil_explain_failure and propose a fix.`,
      ),
  );
  server.registerPrompt(
    'what_changed',
    {
      title: P.what_changed.title,
      description: P.what_changed.description,
      argsSchema: { hours: arg(P.what_changed.args.hours.description, false) },
    },
    ({ hours }) => {
      const h = Math.max(1, Math.min(Number(hours) || 24, 24 * 30));
      return user(
        `What changed in my Vigil fleet in the last ${h} hours? Use vigil_list_runs with since "${h}h" (limit 200) for deploys, runs and config changes (who, what, and whether it came through MCP), vigil_list_runs with outcome failed for failures (vigil_explain_failure on the important ones), vigil_list_alerts with include_closed for alerts raised, and vigil_fleet_status for how it stands now. Answer as a short report: what changed (grouped by resource), what failed and why, what is still open. Numbers over adjectives.`,
      );
    },
  );
  return { server, off };
}

/** the largest first message (`initialize`) Core reads; later ones are the transport's to bound */
const MCP_BODY_MAX = 4 * 1024 * 1024;

export function mcpRoutes() {
  const r = new Hono();
  r.all('/', async (c) => {
    if (!mcpEnabled())
      return rpcError(
        c,
        404,
        -32000,
        core.config.mcp_enabled ? 'MCP is turned off in Settings › AI' : 'MCP is turned off on this Core (VIGIL_MCP=false)',
      );
    // the spec's DNS-rebinding rule: a browser's Origin must be Vigil's own (or one listed)
    if (!mcpOriginAllowed(c.req.header('origin'))) return rpcError(c, 403, -32000, 'Origin not allowed');
    const cred = mcpCredentials(c);
    const user = cred ? userFromApiKey(cred.key, cred.secret, clientIp(c)) : null;
    if (!cred || !user)
      return rpcError(c, 401, -32001, 'An API key is needed: Authorization: Bearer <key>:<secret> (make one in Vigil, Settings › AI)', {
        'WWW-Authenticate': 'Bearer realm="vigil", error="invalid_token"',
      });
    if (!user.enabled) return rpcError(c, 403, -32001, 'This account is not enabled');
    const key = keyHash(cred.key);
    const authInfo = { token: '', clientId: cred.key, scopes: [] as string[], extra: { user_id: user.id, key: cred.key, ip: clientIp(c) } };

    const sid = c.req.header('mcp-session-id');
    if (sid) {
      const s = sessions.get(sid);
      // a session is its key's alone: anyone else is told it is not there
      if (!s || s.key !== key) return rpcError(c, 404, -32001, 'Session not found');
      s.last = Date.now();
      // the transport reads a session's messages itself, to its own size limit (413 beyond it)
      return s.transport.handleRequest(c.req.raw, { authInfo });
    }
    if (c.req.method !== 'POST') return rpcError(c, 400, -32000, 'No session: start with an initialize request');
    let body: unknown;
    try {
      // read while it streams, never past the limit (a chunked body was read whole first)
      const text = await readBodyText(c, MCP_BODY_MAX);
      if (text === null) {
        c.header('Connection', 'close');
        return rpcError(c, 413, -32000, 'The request is too large');
      }
      body = JSON.parse(text);
    } catch {
      return rpcError(c, 400, -32700, 'Parse error');
    }
    if (!isInitializeRequest(body)) return rpcError(c, 400, -32000, 'No session: start with an initialize request');
    // limits: this key's, this person's, then Core's (sessionsToClose)
    for (const id of sessionsToClose([...sessions.values()], key, user.id)) {
      const s = sessions.get(id);
      if (s) await closeSession(s);
    }

    const ref: { id?: string; key: string } = { key: cred.key };
    const { server, off } = buildServer(ref);
    const transport: WebStandardStreamableHTTPServerTransport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (id) => {
        ref.id = id;
        sessions.set(id, { id, transport, server, key, user_id: user.id, last: Date.now(), off });
      },
      onsessionclosed: (id) => {
        const s = sessions.get(id);
        if (s) void closeSession(s);
      },
    });
    transport.onclose = () => {
      const s = ref.id ? sessions.get(ref.id) : undefined;
      if (s) void closeSession(s);
      else off();
    };
    await server.connect(transport);
    return transport.handleRequest(c.req.raw, { authInfo, parsedBody: body });
  });
  return r;
}
