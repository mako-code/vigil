/**
 * @vigil/client: Vigil Core's API from TypeScript (Node 22+, Bun, Deno, browsers).
 *
 *   import { VigilClient } from '@vigil/client';
 *   const vigil = new VigilClient({ url: 'https://vigil.example.com', key: 'K-…', secret: 'S-…' });
 *   const apps = await vigil.read('ListApps', {});
 *   const update = await vigil.executeAndWait('DeployApp', { app: 'web' });
 *   const sub = vigil.subscribe((e) => e.type === 'run' && console.log(e.run.operation, e.run.status));
 *   sub.close();
 *
 * Every call is a POST to /api/v1/<Name> with the params as JSON. Reads and
 * writes answer with their result; an execution answers at once with the run that tracks it (follow it with
 * waitForRun, or watch it on the socket). A pending approval raises VigilApprovalRequired. For raw approval
 * responses use call(). Registered calls get their types from @vigil/shared. Extensions can supply a result
 * with `vigil.read<MyType>('GetSomething', {...})`.
 *
 * Authenticate with an API key and its secret (made in Vigil under Settings › Your account › API keys). In a browser on Core's own
 * origin a signed-in session works without them.
 */
import type { ApprovalHeld, Resource, ResourceTarget, ResourceType, Run, VigilEvent, User } from '@vigil/shared';
import type { Executions as ApiExecutions, Reads as ApiReads, Writes as ApiWrites } from '@vigil/shared/api-calls';

export type { Resource, ResourceTarget, ResourceType, Run as Update, VigilEvent };

export type ResourceListItem<T extends ResourceType = ResourceType> = ApiReads['ListAllResources']['result'][T][number];

// ------------------------------------------------------------------ the typed calls
export type ListQuery = ApiReads['ListApps']['params'];
export type StoredSecret = ApiReads['ListStoredSecrets']['result']['secrets'][number];
export type SecretChange = ApiWrites['SetSecrets']['params']['changes'][number];
export type SecretChangeResult = ApiWrites['SetSecrets']['result'];

type Operation = { params: object; result: unknown };
type RegistryCalls<Registry extends Record<keyof Registry, Operation>> = {
  [K in keyof Registry]: { p: Registry[K]['params']; r: Registry[K]['result'] };
};

export type Reads = RegistryCalls<ApiReads>;
export type Writes = RegistryCalls<ApiWrites>;
export type Executions = RegistryCalls<ApiExecutions>;
export type ExecutionName = keyof Executions;
type Registered = keyof Reads | keyof Writes | ExecutionName;
type Extension<N extends string> = N & Exclude<N, Registered>;
type Args<P, O = AbortSignal> = [params: P, options?: O] | ({} extends P ? [params?: undefined, options?: O] : never);

// ------------------------------------------------------------------ live events (/ws)
export interface Subscription {
  /** resolves once the socket is open and Core said hello (who you are) */
  ready: Promise<{ user: Pick<User, 'id' | 'username' | 'admin'>; version: string }>;
  close(): void;
}

export interface SubscribeOptions {
  /** reconnect after a dropped connection (with backoff); default true. A revoked key ends it either way. */
  reconnect?: boolean;
  onOpen?: (hello: { user: Pick<User, 'id' | 'username' | 'admin'>; version: string }) => void;
  onClose?: (info: { code: number; reason: string; final: boolean }) => void;
}

// ------------------------------------------------------------------ the client
export interface VigilClientOptions {
  /** Core's address, e.g. https://vigil.example.com */
  url: string;
  /** an API key and its secret */
  key?: string;
  secret?: string;
  /** more headers on every call (a reverse proxy's own, for one) */
  headers?: Record<string, string>;
  /** a fetch to use instead of the global one */
  fetch?: typeof fetch;
  /** a WebSocket class to use instead of the global one (it must take { headers } as Node's does, for API keys) */
  WebSocket?: new (url: string, init?: { headers: Record<string, string> }) => WebSocket;
}

type CoreError = { code?: string; params?: Record<string, unknown> };
type ApiReply = { ok: true; data: unknown; approval?: ApprovalHeld } | (CoreError & { ok: false; error: string; invalidJson?: boolean });

/** Core returns JSON even for errors. A reverse proxy's HTML page is neither a result nor a useful error message. */
export async function decodeApiResponse(response: Response): Promise<ApiReply> {
  const text = await response.text();
  const status = `HTTP ${response.status}`;
  let data: unknown;
  try {
    data = response.status === 204 || response.status === 205 ? null : JSON.parse(text);
  } catch {
    return { ok: false, error: response.ok ? `${status} response did not contain valid JSON` : status, invalidJson: true };
  }
  if (!response.ok) {
    const body = data as (CoreError & { error?: string }) | null;
    return {
      ok: false,
      error: typeof body?.error === 'string' && body.error ? body.error : status,
      code: typeof body?.code === 'string' ? body.code : undefined,
      params: body?.params && typeof body.params === 'object' ? body.params : undefined,
    };
  }
  if (response.status !== 202) return { ok: true, data };
  const held = data as ApprovalHeld | null;
  const request = held?.approval_request;
  if (typeof request?.id !== 'string' || !request.id || request.status !== 'pending' || typeof held?.message !== 'string')
    return { ok: false, error: 'HTTP 202 response did not contain a pending approval' };
  return { ok: true, data, approval: held };
}

export class VigilError extends Error {
  readonly status: number;
  readonly call: string;
  readonly code?: string;
  readonly params?: Record<string, unknown>;
  constructor(call: string, status: number, message: string, details?: CoreError) {
    super(`${call}: ${message}`);
    this.name = 'VigilError';
    this.call = call;
    this.status = status;
    this.code = details?.code;
    this.params = details?.params;
  }
}

/** Core accepted an approval request. The operation has not started. */
export class VigilApprovalRequired extends VigilError {
  readonly request: ApprovalHeld['approval_request'];
  constructor(call: string, held: ApprovalHeld) {
    super(call, 202, held.message || 'Waiting for approval', held);
    this.name = 'VigilApprovalRequired';
    this.request = held.approval_request;
  }
}

interface WaitOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
  onProgress?: (run: Run) => void;
}

async function withDeadline(call: string, { timeoutMs = 600_000, signal }: WaitOptions, work: (signal: AbortSignal) => Promise<Run>) {
  signal?.throwIfAborted();
  const timeout = () => new VigilError(call, 408, 'The operation did not finish in time');
  if (timeoutMs <= 0) throw timeout();
  if (!Number.isFinite(timeoutMs) || timeoutMs > 2_147_483_647) throw new RangeError('timeoutMs exceeds the timer range');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(timeout()), timeoutMs);
  const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  try {
    return await work(combined);
  } catch (error) {
    combined.throwIfAborted();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function pause(ms: number, signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', stop);
      resolve();
    }, ms);
    signal.addEventListener('abort', stop, { once: true });
  });
}

export class VigilClient {
  readonly url: string;
  private key?: string;
  private secret?: string;
  private extra: Record<string, string>;
  private fetchImpl: typeof fetch;
  private wsImpl?: VigilClientOptions['WebSocket'];

  constructor(o: VigilClientOptions) {
    let end = o.url.length;
    while (end && o.url[end - 1] === '/') end--;
    this.url = o.url.slice(0, end);
    this.key = o.key;
    this.secret = o.secret;
    this.extra = o.headers ?? {};
    this.fetchImpl = o.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
    this.wsImpl = o.WebSocket;
    if (!!o.key !== !!o.secret) throw new Error('An API key needs its secret (and the other way round)');
  }

  private headers(): Record<string, string> {
    return {
      'content-type': 'application/json',
      ...this.extra,
      ...(this.key ? { 'x-api-key': this.key, 'x-api-secret': this.secret! } : {}),
    };
  }

  /** A low-level call, including the original approval response on HTTP 202. */
  call<R = unknown>(_kind: 'read' | 'write' | 'execute', name: string, params: object = {}, signal?: AbortSignal): Promise<R> {
    return this.send(name, params, signal, 'return');
  }

  private async send<R>(name: string, params: object, signal?: AbortSignal, approval: 'throw' | 'return' = 'throw'): Promise<R> {
    signal?.throwIfAborted();
    const response = await this.fetchImpl(`${this.url}/api/v1/${encodeURIComponent(name)}`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify(params ?? {}),
      credentials: this.key ? 'omit' : 'include',
      signal,
    });
    const reply = await decodeApiResponse(response);
    if (!reply.ok) throw new VigilError(name, response.status, reply.error, reply);
    if (reply.approval && approval === 'throw') throw new VigilApprovalRequired(name, reply.approval);
    return reply.data as R;
  }

  read<N extends keyof Reads>(name: N, ...args: Args<Reads[N]['p']>): Promise<Reads[N]['r']>;
  read<R = unknown, N extends string = string>(name: Extension<N>, params?: object, signal?: AbortSignal): Promise<R>;
  read(name: string, params: object = {}, signal?: AbortSignal) {
    return this.send(name, params, signal);
  }

  write<N extends keyof Writes>(name: N, ...args: Args<Writes[N]['p']>): Promise<Writes[N]['r']>;
  write<R = unknown, N extends string = string>(name: Extension<N>, params?: object, signal?: AbortSignal): Promise<R>;
  write(name: string, params: object = {}, signal?: AbortSignal) {
    return this.send(name, params, signal);
  }

  /** Start an execution and return its run. A pending approval raises VigilApprovalRequired. */
  execute<N extends ExecutionName>(name: N, ...args: Args<Executions[N]['p']>): Promise<Run>;
  execute<N extends string>(name: Extension<N>, params?: object, signal?: AbortSignal): Promise<Run>;
  async execute(name: string, params: object = {}, signal?: AbortSignal): Promise<Run> {
    const run = await this.send<Run>(name, params, signal);
    if (!run?.id) throw new VigilError(name, 200, 'Core did not return a run ID');
    return run;
  }

  private async follow(id: string, signal: AbortSignal, onProgress?: WaitOptions['onProgress']): Promise<Run> {
    let wait = 250;
    for (;;) {
      const run = await this.read('GetRun', { id }, signal);
      if (run?.status !== 'Queued' && run?.status !== 'InProgress' && run?.status !== 'Complete') {
        throw new VigilError('GetRun', 200, 'Core did not return a run status');
      }
      onProgress?.(run);
      if (run.status === 'Complete') return run;
      await pause(wait, signal);
      wait = Math.min(wait * 1.5, 2000);
    }
  }

  /** Follow an existing run. A failed run is a completed result. Check its success field. */
  waitForRun(id: string, options: WaitOptions = {}): Promise<Run> {
    return withDeadline('GetRun', options, (signal) => this.follow(id, signal, options.onProgress));
  }

  /** The deadline covers submission, reads and time between polls. A run already started continues on Core after an abort. */
  executeAndWait<N extends ExecutionName>(name: N, ...args: Args<Executions[N]['p'], WaitOptions>): Promise<Run>;
  executeAndWait<N extends string>(name: Extension<N>, params?: object, options?: WaitOptions): Promise<Run>;
  executeAndWait(name: string, params: object = {}, options: WaitOptions = {}): Promise<Run> {
    return withDeadline(name, options, async (signal) => {
      const started = await this.execute(name, params, signal);
      return this.follow(started.id, signal, options.onProgress);
    });
  }

  /** The text every log of a run says, stage by stage (for printing). */
  static logsOf(u: Run): string {
    return u.logs
      .map((l) => `[${l.success ? 'ok' : 'failed'}] ${l.stage}${l.command ? `: ${l.command}` : ''}\n${l.stdout}${l.stderr}`)
      .join('\n');
  }

  /**
   * Live events over /ws: runs as they start, stream their logs and finish; resources changing state; server
   * stats; alerts. Only what you may see is sent. Reconnects with backoff unless told not to.
   */
  subscribe(onEvent: (e: VigilEvent) => void, o: SubscribeOptions = {}): Subscription {
    const WS = this.wsImpl ?? (globalThis as { WebSocket?: VigilClientOptions['WebSocket'] }).WebSocket;
    if (!WS) throw new Error('No WebSocket here: pass one in the options (Node 22+ has one built in)');
    const url = `${this.url.replace(/^http/, 'ws')}/ws`;
    let ws: WebSocket | null = null;
    let closed = false;
    let tries = 0;
    let ping: ReturnType<typeof setInterval> | undefined;
    let reconnect: ReturnType<typeof setTimeout> | undefined;
    let resolveReady!: Subscription['ready'] extends Promise<infer H> ? (h: H) => void : never;
    let rejectReady!: (e: Error) => void;
    let settled = false;
    const ready: Subscription['ready'] = new Promise((res, rej) => {
      resolveReady = res;
      rejectReady = rej;
    });
    ready.catch(() => {});
    const open = () => {
      // Node's WebSocket (undici) sends headers on the upgrade; Core reads the key there
      ws = this.key ? new WS(url, { headers: { ...this.extra, 'x-api-key': this.key, 'x-api-secret': this.secret! } }) : new WS(url);
      ws.onmessage = (m: MessageEvent) => {
        if (closed) return;
        let d: { t: string; e?: VigilEvent; user?: Pick<User, 'id' | 'username' | 'admin'>; version?: string };
        try {
          d = JSON.parse(String(m.data));
        } catch {
          return;
        }
        if (d.t === 'event' && d.e) onEvent(d.e);
        else if (d.t === 'hello') {
          tries = 0;
          const hello = { user: d.user!, version: d.version ?? '' };
          if (!settled) {
            settled = true;
            resolveReady(hello);
          }
          o.onOpen?.(hello);
        }
      };
      ws.onopen = () => {
        if (closed) return;
        clearInterval(ping);
        // Core answers pings with pongs: keeps proxies from closing an idle socket
        ping = setInterval(() => ws?.readyState === 1 && ws.send(JSON.stringify({ t: 'ping' })), 25_000);
      };
      ws.onerror = () => {};
      ws.onclose = (ev: CloseEvent) => {
        clearInterval(ping);
        // 4401: signed out, disabled or the key was revoked; never retried. A first connection that never opened
        // (a wrong key is refused at the upgrade) is an answer too: `ready` rejects and nothing retries.
        const final = closed || o.reconnect === false || ev.code === 4401 || !settled;
        o.onClose?.({ code: ev.code, reason: ev.reason, final });
        if (!settled && final) {
          settled = true;
          rejectReady(new VigilError('subscribe', ev.code === 4401 ? 401 : 0, ev.reason || 'The socket closed'));
        }
        if (final || closed) return;
        const delay = Math.min(30_000, 500 * 2 ** tries++);
        reconnect = setTimeout(() => !closed && open(), delay);
      };
    };
    open();
    return {
      ready,
      close() {
        if (closed) return;
        closed = true;
        clearTimeout(reconnect);
        clearInterval(ping);
        ws?.close();
      },
    };
  }
}

export default VigilClient;
