/**
 * Forwarding the audit log to a SIEM. A sink takes every event in order, at least once: its row holds a cursor (the
 * last seq it took), moved only after the sink took the batch, so a Core that stops mid-way sends from the cursor
 * again when it next starts. Two kinds:
 *
 *   syslog   RFC 5424 messages over TLS with octet counting (RFC 5425): structured data `[vigil@32473 seq=… action=…]`
 *            and the event's JSON as the message. TLS only; never UDP or plain TCP. A CA of your own can be given.
 *   webhook  a POST of up to 500 events as JSON, signed as a Custom alerter signs
 *            (`X-Vigil-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">`) with the sink's own secret,
 *            which is sealed with the vault key and never returned.
 *
 * Both go to the address `guardHost` checked (probe.ts): a private or loopback address is allowed, because a
 * SIEM usually is one; a link-local or cloud-metadata address never is, and the name is resolved once, so the
 * connection goes where the check looked (guarded-request.ts).
 *
 * A sink that fails is tried again after 1 s, doubling to an hour. One that is `audit_forward_alert_s` behind (15
 * minutes) raises the alert AuditForwardingFailing, closed when it takes events again.
 */
import { createHmac } from 'node:crypto';
import net from 'node:net';
import os from 'node:os';
import tls from 'node:tls';
import type { AuditEvent, AuditSink, AuditSinkKind, ResourceTarget } from '@vigil/shared';
import { guardHost } from './probe.ts';
import { audit, auditEventsAfter, auditHead, onAuditAppend } from './audit.ts';
import { core } from './core.ts';
import { json } from './db.ts';
import { guardedRequest, GuardRefused, GuardUnresolved } from './guarded-request.ts';
import { open, seal } from './vault.ts';
import { raiseAlert, resolveAlert } from './modules/alerts.ts';
import { log } from './log.ts';

const SYS: ResourceTarget = { type: 'System', id: '' };
const WEBHOOK_BATCH = 500;
const SYSLOG_BATCH = 200;
const SEND_TIMEOUT_MS = 15_000;
/** How long a syslog receiver that keeps its side open has to refuse what was written. */
const SYSLOG_OBJECTS_MS = 2_000;
const RETRY_MAX_MS = 3_600_000;
/** RFC 5424 structured data id. 32473 is the enterprise number reserved for examples (RFC 5612): Vigil has none of its own. */
export const SD_ID = 'vigil@32473';

export interface SinkRow {
  id: string;
  name: string;
  kind: AuditSinkKind;
  config: string;
  secret: string;
  enabled: number;
  cursor: number;
  last_ok: number | null;
  last_error: string;
  failing_since: number | null;
  created_at: number;
}
export type SinkConfig = AuditSink['config'];
const configOf = (r: SinkRow): SinkConfig => {
  try {
    return JSON.parse(r.config) as SinkConfig;
  } catch {
    return {};
  }
};
const sinkPurpose = (id: string) => `audit-sink:${id}`;
export const sealSinkSecret = (id: string, plain: string) => (plain ? seal(plain, sinkPurpose(id)) : '');
const secretOf = (r: SinkRow) => (r.secret ? open(r.secret, sinkPurpose(r.id)) : '');
/** RotateVaultKey: every sink's secret sealed again under the new key. */
export function resealAuditSinks(re: (sealed: string, purpose: string) => string) {
  for (const r of core.db.all<SinkRow>("SELECT * FROM audit_sinks WHERE secret != ''")) {
    const next = re(r.secret, sinkPurpose(r.id));
    if (next !== r.secret) core.db.run('UPDATE audit_sinks SET secret = ? WHERE id = ?', next, r.id);
  }
}

export const sinkRows = () => core.db.all<SinkRow>('SELECT * FROM audit_sinks ORDER BY created_at');
export const sinkRow = (ident: string) => core.db.get<SinkRow>('SELECT * FROM audit_sinks WHERE id = ? OR name = ?', ident, ident);
export function sinkOut(r: SinkRow): AuditSink {
  const head = auditHead();
  const next =
    r.cursor < head.seq
      ? core.db.get<{ ts: number }>('SELECT ts FROM audit_events WHERE seq > ? ORDER BY seq LIMIT 1', r.cursor)
      : undefined;
  const behind = core.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM audit_events WHERE seq > ?', r.cursor)?.n ?? 0;
  return {
    id: r.id,
    name: r.name,
    kind: r.kind,
    enabled: !!r.enabled,
    config: configOf(r),
    has_secret: !!r.secret,
    cursor: r.cursor,
    behind,
    lag_seconds: next ? Math.max(0, Math.round((Date.now() - next.ts) / 1000)) : 0,
    last_ok: r.last_ok,
    last_error: r.last_error,
    created_at: r.created_at,
  };
}

// ------------------------------------------------------------------ syslog (RFC 5424 over TLS, RFC 5425)
const ascii = (s: string, max: number) => s.replace(/[^\x21-\x7e]/g, '').slice(0, max) || '-';
const sdValue = (s: string) =>
  s
    .replace(/[\\"\]]/g, (c) => `\\${c}`)
    .replace(/[\r\n]/g, ' ')
    .slice(0, 255);
/** facility 13 (log audit); severity 6 (informational) for a success, 5 (notice) for a denial, 4 (warning) for a failure */
const priority = (outcome: string) => 13 * 8 + (outcome === 'failure' ? 4 : outcome === 'denied' ? 5 : 6);

/** One event as an RFC 5424 message (no frame). */
export function syslogMessage(e: AuditEvent, hostname = os.hostname()): string {
  const sd: [string, string][] = [
    ['seq', String(e.seq)],
    ['action', e.action],
    ['outcome', e.outcome],
    ['actor_type', e.actor_type],
    ['actor', e.actor_name || e.actor_id],
    ['ip', e.ip],
    ['target_type', e.target_type],
    ['target', e.target_name || e.target_id],
    ['hash', e.hash],
  ];
  const data = `[${SD_ID} ${sd
    .filter(([, v]) => v !== '')
    .map(([k, v]) => `${k}="${sdValue(v)}"`)
    .join(' ')}]`;
  return `<${priority(e.outcome)}>1 ${new Date(e.ts).toISOString()} ${ascii(hostname, 255)} vigil ${process.pid} ${ascii(e.action, 32)} ${data} ${JSON.stringify(e)}`;
}
/** RFC 5425 octet counting: each message goes as `<its length in bytes> <message>`. */
export const syslogFrame = (msg: string) => `${Buffer.byteLength(msg, 'utf8')} ${msg}`;

async function sendSyslog(cfg: SinkConfig, events: AuditEvent[]): Promise<void> {
  const host = String(cfg.host ?? '');
  const port = Number(cfg.port) || 6514;
  // the address the guard checked is the one connected to (no second lookup)
  const target = await guardHost(host);
  const bare = host.replace(/^\[|\]$/g, '');
  await new Promise<void>((resolve, reject) => {
    let done = false;
    const finish = (e?: Error) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (e) {
        socket.destroy();
        reject(e);
      } else resolve();
    };
    const socket = tls.connect({
      host: target.address,
      port,
      // the certificate is checked against the name the sink was given (an address is checked as one)
      servername: net.isIP(bare) ? undefined : bare,
      ...(cfg.ca ? { ca: [cfg.ca] } : {}),
      minVersion: 'TLSv1.2',
    });
    const timer = setTimeout(() => finish(new Error(`no answer in ${SEND_TIMEOUT_MS / 1000} s`)), SEND_TIMEOUT_MS);
    socket.on('error', (e) => finish(e));
    socket.on('secureConnect', () => {
      const payload = events.map((e) => syslogFrame(syslogMessage(e))).join('');
      // written whole, then the connection is closed our side. That it was written is not that it was taken: with TLS 1.3
      // a receiver that refuses the connection (it asks for a client certificate, say) says so only after this side
      // thinks it is connected. So the batch counts once the receiver closes too, with no error before that; one that
      // never closes its side is given a moment to object
      socket.on('end', () => finish());
      socket.on('close', () => finish());
      socket.end(payload, () => setTimeout(() => finish(), SYSLOG_OBJECTS_MS));
      socket.resume();
    });
  });
}

// ------------------------------------------------------------------ webhook
async function sendWebhook(r: SinkRow, cfg: SinkConfig, events: AuditEvent[], test = false): Promise<void> {
  const first = events[0]?.seq ?? 0;
  const last = events[events.length - 1]?.seq ?? 0;
  const delivery = `${r.id}:${first}-${last}`;
  const body = JSON.stringify({ sink: r.name, delivery, ...(test ? { test: true } : {}), events });
  const headers: Record<string, string> = { 'content-type': 'application/json', 'user-agent': 'Vigil audit', 'x-vigil-delivery': delivery };
  const secret = secretOf(r);
  if (secret) {
    const t = Math.floor(Date.now() / 1000);
    headers['x-vigil-timestamp'] = String(t);
    headers['x-vigil-signature'] = `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`, 'utf8').digest('hex')}`;
  }
  const a = await guardedRequest(String(cfg.url ?? ''), { method: 'POST', headers, body, timeoutMs: SEND_TIMEOUT_MS });
  if (a.status < 200 || a.status >= 300) throw new Error(`HTTP ${a.status}${a.statusText ? ` ${a.statusText}` : ''}`);
}

/** Why a send failed, in plain words (never the body, never a secret). */
export function sendErrorWords(e: unknown): string {
  if (e instanceof GuardRefused) return `Not sent: the address is ${e.message}`;
  if (e instanceof GuardUnresolved) return `Not sent: ${e.message}`;
  const code = (e as NodeJS.ErrnoException)?.code ?? '';
  const msg = (e as Error)?.message ?? String(e);
  if (code === 'ECONNREFUSED') return 'Connection refused';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'The name is not in DNS';
  if (code === 'ERR_SSL_TLSV13_ALERT_CERTIFICATE_REQUIRED')
    return 'The receiver asks for a client certificate, and Vigil sends none: let it take connections without one';
  if (code === 'ECONNRESET' || code === 'EPIPE') return 'The connection was closed before the events were taken';
  // guardHost's own refusal (a link-local or metadata address) when it is called directly
  if ((e as Error)?.constructor?.name === 'Refused') return `Not sent: the address is ${msg}`;
  return msg.slice(0, 300);
}

/** Check a sink's address as a send would, without sending: throws what the guard says. */
export async function checkSinkAddress(kind: AuditSinkKind, cfg: SinkConfig): Promise<void> {
  const host = kind === 'syslog' ? String(cfg.host ?? '') : new URL(String(cfg.url ?? '')).hostname;
  await guardHost(host);
}

const send = (r: SinkRow, events: AuditEvent[], test = false) =>
  r.kind === 'syslog' ? sendSyslog(configOf(r), events) : sendWebhook(r, configOf(r), events, test);

/** A test message to a sink, apart from the queue: a made-up event that is in no chain (seq 0). */
export async function testSink(r: SinkRow): Promise<void> {
  const e: AuditEvent = {
    seq: 0,
    id: 'test',
    ts: Date.now(),
    action: 'audit.sink.tested',
    outcome: 'success',
    actor_type: 'system',
    actor_id: 'System',
    actor_name: 'System',
    credential: '',
    ip: '',
    user_agent: '',
    via: '',
    target_type: 'AuditSink',
    target_id: r.id,
    target_name: r.name,
    reason_code: '',
    details: { sink: r.name, kind: r.kind },
    run_id: null,
    prev_hash: '',
    hash: '',
  };
  await send(r, [e], true);
}

// ------------------------------------------------------------------ the outbox
const state = new Map<string, { busy: boolean; fails: number; retry_at: number; alerted: boolean }>();
const stateOf = (id: string) => {
  let s = state.get(id);
  if (!s) state.set(id, (s = { busy: false, fails: 0, retry_at: 0, alerted: false }));
  return s;
};
/**
 * A sink changed (its address, its secret, turned on): tried again at once. A send under way keeps its mark: a second
 * one beside it would hand the sink the same events twice and out of order.
 */
export function resetSink(id: string) {
  const s = state.get(id);
  if (!s) return;
  s.fails = 0;
  s.retry_at = 0;
}
/**
 * A sink that sends no more (turned off, or removed) fails no more: its alert closes, since nothing else ever would
 * close it. Turned on again it starts afresh.
 */
export function sinkStopped(id: string) {
  const s = state.get(id);
  if (s) s.alerted = false;
  core.db.run("UPDATE audit_sinks SET failing_since = NULL, last_error = '' WHERE id = ?", id);
  resolveAlert(SYS, 'AuditForwardingFailing', id);
}
/** Alerts of sinks that are off or gone (left open by Vigil 1.1.3 and older) close at start. */
function closeStoppedAlerts() {
  for (const a of core.db.all<{ data: string }>("SELECT data FROM alerts WHERE resolved = 0 AND type = 'AuditForwardingFailing'")) {
    const id = json<{ sink_id?: string }>(a.data, {}).sink_id;
    if (id && !core.db.get('SELECT 1 FROM audit_sinks WHERE id = ? AND enabled = 1', id)) sinkStopped(id);
  }
}

async function pump(id: string) {
  const s = stateOf(id);
  if (s.busy || s.retry_at > Date.now()) return;
  s.busy = true;
  try {
    for (;;) {
      const r = core.db.get<SinkRow>('SELECT * FROM audit_sinks WHERE id = ?', id);
      if (!r || !r.enabled) return;
      const batch = auditEventsAfter(r.cursor, r.kind === 'webhook' ? WEBHOOK_BATCH : SYSLOG_BATCH);
      if (!batch.length) return;
      try {
        await send(r, batch);
      } catch (e) {
        // turned off or removed while it was sending: it is nobody's failure any more
        if (core.db.get('SELECT 1 FROM audit_sinks WHERE id = ? AND enabled = 1', id)) failed(r, s, sendErrorWords(e), batch[0].ts);
        return;
      }
      // taken: the cursor moves, only now (a Core that stops before this line sends the batch again)
      const now = Date.now();
      core.db.run(
        "UPDATE audit_sinks SET cursor = ?, last_ok = ?, last_error = '', failing_since = NULL WHERE id = ?",
        batch[batch.length - 1].seq,
        now,
        id,
      );
      s.fails = 0;
      s.retry_at = 0;
      if (s.alerted || r.failing_since) recovered(r, s);
    }
  } finally {
    s.busy = false;
  }
}

function failed(r: SinkRow, s: ReturnType<typeof stateOf>, why: string, oldest_ts: number) {
  const now = Date.now();
  s.fails++;
  s.retry_at = now + Math.min(1000 * 2 ** (s.fails - 1), RETRY_MAX_MS);
  core.db.run('UPDATE audit_sinks SET last_error = ?, failing_since = COALESCE(failing_since, ?) WHERE id = ?', why, now, r.id);
  const lag = Math.round((now - oldest_ts) / 1000);
  if (lag < core.config.audit_forward_alert_s) return;
  const behind = core.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM audit_events WHERE seq > ?', r.cursor)?.n ?? 0;
  raiseAlert(
    SYS,
    'AuditForwardingFailing',
    'Warning',
    { sink: r.name, sink_id: r.id, kind: r.kind, lag_seconds: lag, behind, error: why },
    { key: r.id },
  );
  if (!s.alerted) {
    s.alerted = true;
    audit({
      action: 'audit.sink.failing',
      outcome: 'failure',
      target: { type: 'AuditSink', id: r.id, name: r.name },
      details: { sink: r.name, kind: r.kind, lag_seconds: lag, count: behind, error: why },
    });
  }
}
function recovered(r: SinkRow, s: ReturnType<typeof stateOf>) {
  const closed = resolveAlert(SYS, 'AuditForwardingFailing', r.id);
  if (s.alerted || closed.length)
    audit({
      action: 'audit.sink.recovered',
      target: { type: 'AuditSink', id: r.id, name: r.name },
      details: { sink: r.name, kind: r.kind },
    });
  s.alerted = false;
}

let queued = false;
/** Send what is waiting, to every sink that is on and not waiting out a failure. */
export function kickForwarding() {
  if (queued) return;
  queued = true;
  setImmediate(() => {
    queued = false;
    let ids: string[] = [];
    try {
      ids = core.db.all<{ id: string }>('SELECT id FROM audit_sinks WHERE enabled = 1').map((x) => x.id);
    } catch {
      return;
    }
    for (const id of ids) void pump(id).catch((e) => log.error('audit forwarding failed', e));
  });
}

let timer: ReturnType<typeof setInterval> | null = null;
/** Start forwarding: on every new event, and every few seconds for sinks waiting to be tried again. */
export function startAuditForwarding() {
  onAuditAppend(() => kickForwarding());
  if (!timer) timer = setInterval(kickForwarding, 5000);
  timer.unref();
  closeStoppedAlerts();
  kickForwarding();
}
