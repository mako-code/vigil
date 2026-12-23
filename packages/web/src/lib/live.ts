/**
 * The one socket to Core: events in (updates as they stream, state changes, stats, alerts), streams out
 * (follow a container's logs, a terminal). Reconnects with backoff; `connected` says how it stands, and
 * subscribers can re-read what they show when it comes back.
 */
import { printed, type LeanVigilEvent, type VigilEvent } from '@vigil/shared';
import { signal } from './signal';
import { tk } from '../i18n';

/** how the socket stands (`useValue(connected)` in a component) */
export const connected = signal<'connecting' | 'open' | 'closed'>('connecting');
/**
 * The page load's first connection is on its way and has not taken long yet: nothing worth saying ("Connecting…" for
 * the moment every load takes would flash in the top bar). Over at the first open, or after STARTING_MS without one.
 */
export const starting = signal(true);
const STARTING_MS = 1500;

type Listener = (e: LeanVigilEvent) => void;
const listeners = new Set<Listener>();
const reconnectListeners = new Set<() => void>();
const streams = new Map<string, { onData: (d: any) => void; onEnd: (r: { error?: string; r?: unknown }) => void; req: object }>();
let ws: WebSocket | null = null;
let delay = 500;
let retry: ReturnType<typeof setTimeout> | undefined;
let started = false;
let everOpened = false;

/** Core's code for a socket whose session is over (packages/core/src/ws.ts) */
const SIGNED_OUT = 4401;
/**
 * The session may be over: Core closed the socket saying so, or turned a new one away (a browser is not told why; Core
 * may be down). `App` asks who is signed in then: a page nobody touches makes no call that would find out.
 */
let onRefused = () => {};
export const setRefusedHandler = (f: () => void) => void (onRefused = f);

export function onLive(l: Listener) {
  listeners.add(l);
  return () => void listeners.delete(l);
}
export function onReconnect(l: () => void) {
  reconnectListeners.add(l);
  return () => void reconnectListeners.delete(l);
}

/** Re-read once for a burst of related events and catch up on anything missed during a disconnect. */
export function onLiveRefresh(matches: (event: LeanVigilEvent) => boolean, refresh: () => void, delayMs: number) {
  let pending: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    clearTimeout(pending);
    pending = undefined;
    refresh();
  };
  const off = onLive((e) => {
    if (pending === undefined && matches(e)) pending = setTimeout(flush, delayMs);
  });
  const reconnected = onReconnect(flush);
  return () => {
    off();
    reconnected();
    clearTimeout(pending);
  };
}

/** A run sent whole, before Core read that this page asks for less, as the ones after it. */
function leanEvent(e: VigilEvent | LeanVigilEvent): LeanVigilEvent {
  if (e.type !== 'run' || 'steps' in e) return e as LeanVigilEvent;
  const { logs, ...run } = e.run as Extract<VigilEvent, { type: 'run' }>['run'];
  return {
    type: 'run',
    run,
    steps: logs.map(({ cut, ...l }) => ({ ...l, out: printed({ ...l, cut }, 'out'), err: printed({ ...l, cut }, 'err') })),
  };
}

function connect() {
  const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
  ws = new WebSocket(url);
  connected.set('connecting');
  let opened = false;
  ws.onopen = () => {
    opened = true;
    connected.set('open');
    starting.set(false);
    delay = 500;
    if (everOpened) for (const l of reconnectListeners) l();
    everOpened = true;
    ws!.send(JSON.stringify({ t: 'runs', output: false }));
    // streams that were open start again
    for (const [id, s] of streams) ws!.send(JSON.stringify({ t: 'stream', id, ...s.req }));
  };
  ws.onmessage = (m) => {
    let msg: any;
    try {
      msg = JSON.parse(m.data);
    } catch {
      return;
    }
    if (msg.t === 'event') {
      const e = leanEvent(msg.e);
      for (const l of listeners) l(e);
    } else if (msg.t === 'data') streams.get(msg.id)?.onData(msg.d);
    else if (msg.t === 'end') {
      const s = streams.get(msg.id);
      streams.delete(msg.id);
      // a coded refusal in the person's language, as lib/api.ts does for a call's
      s?.onEnd({ error: msg.error && msg.code ? tk(msg.code, msg.params, msg.error) : msg.error, r: msg.r });
    }
  };
  ws.onclose = (e) => {
    connected.set('closed');
    ws = null;
    if (!opened || e.code === SIGNED_OUT) onRefused();
    retry = setTimeout(connect, delay);
    delay = Math.min(delay * 2, 10_000);
  };
}

/**
 * Connect now rather than after the wait: signed in again, when every try before was refused. A socket that is there
 * belongs to an earlier session (someone else's, maybe) and goes.
 */
export function reconnectNow() {
  if (!started) return;
  hangUp();
  delay = 500;
  connect();
}

/** The person signs out here themselves: the socket Core is about to close has nothing to tell them. */
export function hangUp() {
  clearTimeout(retry);
  retry = undefined;
  if (!ws) return;
  ws.onclose = null;
  ws.close();
  ws = null;
}

export function startLive() {
  // signed in again after hanging up
  if (started) return void (!ws && !retry && connect());
  started = true;
  connect();
  setTimeout(() => starting.set(false), STARTING_MS);
  setInterval(() => ws?.readyState === WebSocket.OPEN && ws.send(JSON.stringify({ t: 'ping' })), 25_000);
}

let nextId = 1;
export interface StreamHandle {
  input(d: unknown): void;
  close(): void;
}

/** Open a stream: container_logs, terminal, container_exec, container_attach, docker_events. */
export function openStream(
  kind: string,
  params: object,
  onData: (d: any) => void,
  onEnd: (r: { error?: string; r?: unknown }) => void = () => {},
): StreamHandle {
  const id = `s${nextId++}`;
  const req = { kind, params };
  streams.set(id, { onData, onEnd, req });
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: 'stream', id, ...req }));
  return {
    input: (d) => ws?.readyState === WebSocket.OPEN && ws.send(JSON.stringify({ t: 'input', id, d })),
    close: () => {
      streams.delete(id);
      if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: 'close', id }));
    },
  };
}
