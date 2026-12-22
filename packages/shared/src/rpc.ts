/**
 * The RPC both ends speak once a connection is authenticated (see protocol.ts). Transport-agnostic: give it
 * anything with send(text) and feed it frames with receive(). Calls can stream events, be cancelled, and take
 * input while they run (terminals). An in-process pair (`loopback`) serves the embedded local agent.
 */
import type { AgentMethod, AgentMethods, Frame } from './protocol.ts';

export interface HandlerContext {
  /** stream an event back to the caller */
  emit(d: unknown): void;
  /** fires when the caller cancels or the connection drops */
  signal: AbortSignal;
  /** input the caller sends while the call runs */
  onInput(cb: (d: unknown) => void): void;
}
export type Handler = (p: any, ctx: HandlerContext) => Promise<unknown> | unknown;
export type Handlers = Partial<Record<string, Handler>>;

export interface CallOptions {
  onEvent?: (d: any) => void;
  signal?: AbortSignal;
  /** ms; 0 waits for ever (streams, terminals) */
  timeout?: number;
}
export interface CallHandle<R> {
  result: Promise<R>;
  /** send input to the running call */
  input(d: unknown): void;
  cancel(): void;
}

export class RpcError extends Error {
  code?: string;
  constructor(message: string, code?: string) {
    super(message);
    this.code = code;
  }
}

/**
 * The most a connected agent's answer to one call may weigh (its JSON text), by call. An agent is less
 * trusted than Core: before this, any answer or event could be 64 MiB, parsed and kept whole. Most calls answer in
 * kilobytes; the ones below return a run's logs (each step's output is kept to its last 4 MiB by the agent), a tail of
 * log lines, or files. Nothing larger is ever returned in one answer: archives, single files out of a backup and
 * followed logs stream as events, each held to EVENT_MAX.
 */
export const ANSWER_MAX = 8 * 1024 * 1024;
const MiB = 1024 * 1024;
const LARGE_ANSWERS: [RegExp, number][] = [
  // runs: an array of Logs
  [
    /^(compose\.(deploy|run|run_service)|build\.run|docker\.container\.run|git\.(ensure|commit)|command\.run|image\.scan|volume\.(backup|restore|outcome)|volume\.backup\.extract|msb\.)/,
    32 * MiB,
  ],
  // log tails (a search is made in Core, after secrets are hidden)
  [/^(docker\.container\.logs|compose\.logs|swarm\.service\.logs)$/, 32 * MiB],
  // files read whole (compose files, env files, a Dockerfile), and a compose project's resolved config
  [/^(files\.read|files\.compose_folders|compose\.files|compose\.config)$/, 16 * MiB],
];
export const EVENT_MAX = 2 * MiB;
/** What one answer to this call may weigh. */
export function answerMax(m: string): number {
  for (const [re, n] of LARGE_ANSWERS) if (re.test(m)) return n;
  return ANSWER_MAX;
}

interface Pending {
  m: string;
  resolve: (r: unknown) => void;
  reject: (e: Error) => void;
  onEvent?: (d: unknown) => void;
  timer?: ReturnType<typeof setTimeout>;
}
interface Running {
  abort: AbortController;
  inputs: ((d: unknown) => void)[];
}

export class RpcPeer {
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private running = new Map<number, Running>();
  private closed = false;
  private send: (text: string) => void;
  private handlers: Handlers;
  readonly defaultTimeout: number;
  /** set by capAnswers: told the largest frame the calls now waiting may be answered with */
  private capped: ((bytes: number) => void) | null = null;
  /** the socket's owner lifted an enrolment's limit (handshake.ts) */
  onLift?: () => void;

  /**
   * Hold this peer's answers to what each call may return (answerMax) and its events to EVENT_MAX: a larger one is
   * dropped and its call fails with `too_large`. `onCap` is told, whenever the calls waiting change, the largest frame
   * any of them may still be answered with, so the transport can refuse more before it buffers it.
   */
  capAnswers(onCap?: (bytes: number) => void) {
    this.capped = onCap ?? (() => {});
    this.recap();
  }
  recap() {
    if (!this.capped) return;
    let max = EVENT_MAX;
    for (const [, e] of this.pending) max = Math.max(max, answerMax(e.m));
    this.capped(this.pending.size ? max : ANSWER_MAX);
  }
  private forget(id: number) {
    this.pending.delete(id);
    this.recap();
  }

  constructor(send: (text: string) => void, handlers: Handlers = {}, defaultTimeout = 60_000) {
    this.send = send;
    this.handlers = handlers;
    this.defaultTimeout = defaultTimeout;
  }

  setHandlers(h: Handlers) {
    this.handlers = h;
  }

  get isClosed() {
    return this.closed;
  }

  private write(f: Frame) {
    if (this.closed) return;
    try {
      this.send(JSON.stringify(f));
    } catch {
      /* the transport is closing; close() will settle everything */
    }
  }

  /** Start a call; the handle lets a long-lived call take input or be cancelled. */
  open<M extends AgentMethod>(m: M, p: AgentMethods[M]['p'], o?: CallOptions): CallHandle<AgentMethods[M]['r']>;
  open(m: string, p: unknown, o?: CallOptions): CallHandle<unknown>;
  open(m: string, p: unknown, o: CallOptions = {}): CallHandle<unknown> {
    const id = this.nextId++;
    // a run cancelled between two steps: its signal has fired already and will not fire again, so the call never leaves
    if (o.signal?.aborted) return { result: Promise.reject(new RpcError('Cancelled', 'cancelled')), input: () => {}, cancel: () => {} };
    let settled = false;
    const result = new Promise<unknown>((resolve, reject) => {
      if (this.closed) return reject(new RpcError('Not connected', 'disconnected'));
      const entry: Pending = {
        m,
        resolve: (r) => {
          settled = true;
          resolve(r);
        },
        reject: (e) => {
          settled = true;
          reject(e);
        },
        onEvent: o.onEvent,
      };
      const timeout = o.timeout ?? this.defaultTimeout;
      if (timeout > 0) {
        entry.timer = setTimeout(() => {
          this.forget(id);
          this.write({ t: 'cancel', id });
          entry.reject(new RpcError(`${m} timed out after ${Math.round(timeout / 1000)} s`, 'timeout'));
        }, timeout);
      }
      this.pending.set(id, entry);
      this.recap();
      this.write({ t: 'req', id, m, p });
    });
    const cancel = () => {
      if (settled) return;
      this.write({ t: 'cancel', id });
      const e = this.pending.get(id);
      if (e) {
        if (e.timer) clearTimeout(e.timer);
        this.forget(id);
        e.reject(new RpcError('Cancelled', 'cancelled'));
      }
    };
    if (o.signal) {
      // a run's signal outlives each of its calls: a finished one lets go of it
      const { signal } = o;
      signal.addEventListener('abort', cancel, { once: true });
      const release = () => signal.removeEventListener('abort', cancel);
      result.then(release, release);
    }
    return { result, input: (d) => !settled && this.write({ t: 'in', id, d }), cancel };
  }

  call<M extends AgentMethod>(m: M, p: AgentMethods[M]['p'], o?: CallOptions): Promise<AgentMethods[M]['r']>;
  call(m: string, p: unknown, o?: CallOptions): Promise<unknown>;
  call(m: string, p: unknown, o: CallOptions = {}): Promise<unknown> {
    const ready = RpcPeer.prepare?.(m, p, this);
    if (ready) return ready.then((q) => this.open(m, q, o).result);
    return this.open(m, p, o).result;
  }

  /**
   * Set by Core: given a call's params and the peer it leaves on, a promise of the params to send instead, or null
   * when they go as they are. Fills in what may only be made at the last moment (a GitHub App installation token),
   * for that peer only when it may hold it.
   */
  static prepare: ((method: string, params: unknown, peer: RpcPeer) => Promise<unknown> | null) | null = null;

  /** Feed one received text frame (already authenticated). */
  receive(text: string) {
    let f: Frame;
    try {
      f = JSON.parse(text);
    } catch {
      return;
    }
    if (!f || typeof f !== 'object') return;
    switch (f.t) {
      case 'req':
        void this.serve(f.id, f.m, f.p);
        return;
      case 'evt': {
        const e = this.pending.get(f.id);
        if (!e) return;
        if (this.capped && text.length > EVENT_MAX) return this.tooLarge(f.id, e, text.length, EVENT_MAX, 'One event of');
        e.onEvent?.(f.d);
        return;
      }
      case 'res': {
        const e = this.pending.get(f.id);
        if (!e) return;
        if (this.capped && text.length > answerMax(e.m))
          return this.tooLarge(f.id, e, text.length, answerMax(e.m), "The agent's answer to");
        this.forget(f.id);
        if (e.timer) clearTimeout(e.timer);
        if (f.ok) e.resolve(f.r);
        else
          e.reject(
            new RpcError(
              typeof f.e?.message === 'string' ? f.e.message : 'The call failed',
              typeof f.e?.code === 'string' ? f.e.code : undefined,
            ),
          );
        return;
      }
      case 'cancel':
        this.running.get(f.id)?.abort.abort();
        return;
      case 'in':
        for (const cb of this.running.get(f.id)?.inputs ?? []) cb(f.d);
        return;
      case 'ping':
        this.write({ t: 'pong' });
        return;
      default:
        return;
    }
  }

  /** an answer or event over its call's limit: dropped, the call fails, and the callee is told to stop */
  private tooLarge(id: number, e: Pending, got: number, max: number, what: string) {
    if (e.timer) clearTimeout(e.timer);
    this.forget(id);
    this.write({ t: 'cancel', id });
    const mb = (n: number) => `${(n / MiB).toFixed(1)} MiB`;
    e.reject(new RpcError(`${what} ${e.m} is ${mb(got)}, more than the ${mb(max)} that call may take: dropped`, 'too_large'));
  }

  private async serve(id: number, m: string, p: unknown) {
    // a handler is one the owner listed, never something every object has (`constructor`, `toString`), and
    // a method that is no string is no method (as a property key it threw outside the try: an unhandled rejection,
    // which ends the process: one frame from a connected agent ended Core)
    const h = typeof m === 'string' && Object.hasOwn(this.handlers, m) ? this.handlers[m] : undefined;
    if (typeof h !== 'function') {
      this.write({
        t: 'res',
        id,
        ok: false,
        e: { message: `Unknown method ${typeof m === 'string' ? m.slice(0, 80) : ''}`, code: 'unknown_method' },
      });
      return;
    }
    const run: Running = { abort: new AbortController(), inputs: [] };
    this.running.set(id, run);
    const ctx: HandlerContext = {
      emit: (d) => this.write({ t: 'evt', id, d }),
      signal: run.abort.signal,
      onInput: (cb) => run.inputs.push(cb),
    };
    try {
      const r = await h(p ?? {}, ctx);
      this.write({ t: 'res', id, ok: true, r: r ?? null });
    } catch (err) {
      const e = err as Error & { code?: string; statusCode?: number };
      // Docker's "no such container / volume / image" (HTTP 404 from the engine) travels as not_found: Core answers 404
      this.write({
        t: 'res',
        id,
        ok: false,
        e: { message: e?.message ?? String(err), code: e?.code ?? (e?.statusCode === 404 ? 'not_found' : undefined) },
      });
    } finally {
      this.running.delete(id);
    }
  }

  /** The transport went away: fail every call, abort every handler. */
  close(reason = 'Connection closed') {
    if (this.closed) return;
    this.closed = true;
    for (const [, e] of this.pending) {
      if (e.timer) clearTimeout(e.timer);
      e.reject(new RpcError(reason, 'disconnected'));
    }
    this.pending.clear();
    for (const [, r] of this.running) r.abort.abort();
    this.running.clear();
  }
}

/** Two peers wired to each other in memory: [coreSide, agentSide]. */
export function loopback(agentHandlers: Handlers): [RpcPeer, RpcPeer] {
  let a!: RpcPeer;
  let b!: RpcPeer;
  a = new RpcPeer((t) => queueMicrotask(() => b.receive(t)));
  b = new RpcPeer((t) => queueMicrotask(() => a.receive(t)), agentHandlers);
  return [a, b];
}
