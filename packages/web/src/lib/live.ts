/**
 * The one socket to Core: events in (updates as they stream, state changes, stats, alerts), streams out
 * (follow a container's logs, a terminal). Reconnects with backoff; `connected` says how it stands, and
 * subscribers can re-read what they show when it comes back.
 */
import type { VigilEvent } from '@vigil/shared';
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

type Listener = (e: VigilEvent) => void;
const listeners = new Set<Listener>();
const reconnectListeners = new Set<() => void>();
const streams = new Map<string, { onData: (d: any) => void; onEnd: (r: { error?: string; r?: unknown }) => void; req: object }>();
let ws: WebSocket | null = null;
let delay = 500;
let started = false;
let everOpened = false;

export function onLive(l: Listener) {
  listeners.add(l);
  return () => void listeners.delete(l);
}
export function onReconnect(l: () => void) {
  reconnectListeners.add(l);
  return () => void reconnectListeners.delete(l);
}

/** Re-read once for a burst of related events and catch up on anything missed during a disconnect. */
export function onLiveRefresh(matches: (event: VigilEvent) => boolean, refresh: () => void, delayMs: number) {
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

function connect() {
  const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
  ws = new WebSocket(url);
  connected.set('connecting');
  ws.onopen = () => {
    connected.set('open');
    starting.set(false);
    delay = 500;
    if (everOpened) for (const l of reconnectListeners) l();
    everOpened = true;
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
    if (msg.t === 'event') for (const l of listeners) l(msg.e);
    else if (msg.t === 'data') streams.get(msg.id)?.onData(msg.d);
    else if (msg.t === 'end') {
      const s = streams.get(msg.id);
      streams.delete(msg.id);
      // a coded refusal in the person's language, as lib/api.ts does for a call's
      s?.onEnd({ error: msg.error && msg.code ? tk(msg.code, msg.params, msg.error) : msg.error, r: msg.r });
    }
  };
  ws.onclose = () => {
    connected.set('closed');
    ws = null;
    setTimeout(connect, delay);
    delay = Math.min(delay * 2, 10_000);
  };
}

export function startLive() {
  if (started) return;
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
