/**
 * Alerts and NotificationChannels.
 *
 * The engine keeps open alerts in the `alerts` table: one open alert per target + type + key (the key tells a
 * server's disks apart). A level change updates the open alert; a resolution closes it. Event-like types (a
 * container changed state, a build failed, a scheduled run started, a custom alert…) are recorded already
 * resolved. Every new or changed alert goes to the bus and to every NotificationChannel whose filters match;
 * a maintenance window on the alert's server or swarm, or on the alerter, suppresses sending (never recording).
 *
 * Sources: servers (unreachable, version, cpu, memory, each disk; checked every monitoring interval), containers
 * (app state, each app service), runs that end badly (builds, repo builds, workflows), image
 * updates and auto updates. Other modules raise the rest through `raiseAlert`.
 *
 * Endpoints: Custom (POST JSON: the alert as the API returns it), Slack (blocks), Discord (embeds), ntfy, Pushover,
 * Telegram, Gotify, Microsoft Teams (adaptive card), Email (SMTP), Matrix, Google Chat (an incoming webhook's text) and
 * Browser (Web Push to the browsers people turn it on in: browser-push.ts).
 * A Custom alerter may carry a body template: JSON with {{field}} placeholders (renderAlertTemplate), checked on save.
 */
import { trimTrailing } from '@vigil/shared/trim';
import { alertAudienceAllows, hasAlertAudience } from '../alert-audience.ts';
import { activeBreakGlass } from '../approvals.ts';
import type {
  Alert,
  AlertResult,
  AlertTemplateField,
  AlertWords,
  AlertType,
  ContainerListItem,
  MaintenanceWindow,
  Resource,
  ResourceTarget,
  ResourceType,
  SeverityLevel,
  AppInfo,
  Run,
  User,
} from '@vigil/shared';
import {
  ALERT_TYPES,
  NotificationChannelConfigSchema,
  NotificationChannelEndpointSchema,
  alertPath,
  EVENT_ALERT_TYPES,
  compareSeverity,
  SEVERITY_LEVELS,
  matchesAlertFilters,
  anyInMaintenance,
  clipWords,
  reachWords,
  redact,
  renderAlertTemplate,
  slugify,
  stateWords,
  errorLine,
  updateWaitsForWindow,
} from '@vigil/shared';
import { coreText, hasCoreText } from '@vigil/shared/i18n/core';
import { probeSaid } from '@vigil/shared/i18n/said';
import { formatters } from '@vigil/shared/i18n/format';
import { isLocale, LOCALES, type Locale } from '@vigil/shared/i18n/locales';
import { coreLanguage } from './language.ts';
import { isIP } from 'node:net';
import nodemailer from 'nodemailer';
import { createHmac } from 'node:crypto';
import { AUTO_UPDATE, execute, read, write, busyFor } from '../api.ts';
import { guardHost } from '../probe.ts';
import { GuardRefused, GuardUnresolved, guardedRequest } from '../guarded-request.ts';
import { bus } from '../bus.ts';
import { core } from '../core.ts';
import { whatWentWrong } from '../alert-words.ts';
import { json, newId } from '../db.ts';
import { connection, connectionError, isConnected } from '../agents.ts';
import { onContainersChanged, onPoll, type ServerSnapshot } from '../monitor.ts';
import { can, isAdmin, require_ } from '../permissions.ts';
import {
  allResources,
  defineResourceType,
  findResource,
  getResource,
  onSave,
  resourceName,
  runnerFor,
  stateOf,
  updateInfo,
} from '../resources.ts';
import { Interpolator } from '../secrets.ts';
import { interruptedLog, recordWrite } from '../updates.ts';
import { HttpError } from '../users.ts';
import { registerWebhookReads } from '../webhooks.ts';
import { projectName, appServerId } from './apps.ts';
import { browserCount, pushToNotificationChannel } from './browser-push.ts';
import { log } from '../log.ts';
import { PassedOn } from '../passed-on.ts';

type Target = ResourceTarget;
type NotificationChannel = Resource<'NotificationChannel'>;
type Data = Record<string, unknown>;
type DeliveryDetails = Pick<Alert, 'type' | 'level' | 'resolved' | 'target' | 'target_name'> & {
  title: string;
  /** Vigil's own words for `error`, as a code; none when the endpoint said it */
  error_said?: { code: string; params?: Record<string, unknown> };
};
interface DeliveryRow {
  id: string;
  ts: number;
  ok: number;
  status: number | null;
  error: string | null;
  ms: number;
  data: string;
}

function deliverySummary(r: DeliveryRow) {
  return { id: r.id, ts: r.ts, ok: !!r.ok, status: r.status ?? undefined, error: r.error ?? undefined, ms: r.ms };
}

interface AlertRow {
  id: string;
  ts: number;
  resolved: number;
  resolved_ts: number | null;
  level: SeverityLevel;
  target_type: string;
  target_id: string;
  type: string;
  data: string;
}

/**
 * Approvals' break-glass, and a restore of Core's database: sent to every notification channel that
 * is on, whatever it filters by, and never held or dropped by a maintenance window. One admin's act that sets aside
 * what protects the rest is something the others hear of.
 */
const TO_EVERY_CHANNEL = new Set<AlertType>(['BreakGlass', 'CoreDatabaseRestored']);
const FAILURE_TYPES = new Set<AlertType>(['BuildFailed', 'WorkflowFailed']);

const rowToAlert = (r: AlertRow): Alert => ({
  id: r.id,
  ts: r.ts,
  resolved: !!r.resolved,
  resolved_ts: r.resolved_ts ?? undefined,
  level: r.level,
  target: { type: r.target_type, id: r.target_id } as Target,
  target_name: r.target_type === 'System' ? undefined : resourceName(r.target_type as ResourceType, r.target_id),
  type: r.type as AlertType,
  data: json<Data>(r.data, {}),
});

const keyOf = (data: Data, key?: string) => String(key ?? data.key ?? data.path ?? '');

function openRows(target: Target, type: string, key?: string): AlertRow[] {
  const rows = core.db.all<AlertRow>(
    'SELECT * FROM alerts WHERE resolved = 0 AND target_type = ? AND target_id = ? AND type = ?',
    target.type,
    target.id,
    type,
  );
  return key === undefined ? rows : rows.filter((r) => keyOf(json<Data>(r.data, {})) === key);
}

/** The open alert for a target, type and key, if there is one. */
export function openAlert(target: Target, type: AlertType, key = ''): Alert | undefined {
  const r = openRows(target, type, key)[0];
  return r ? rowToAlert(r) : undefined;
}

function enrich(target: Target, data: Data): Data {
  const out: Data = { ...data };
  if (target.type !== 'System') {
    out.id ??= target.id;
    out.name ??= resourceName(target.type as ResourceType, target.id) ?? target.id;
  }
  return out;
}

function announce(alert: Alert) {
  // A resolution removes an item. Opening or updating one supplies the text clients would otherwise read again.
  bus.emit({ type: 'alert', alert: alert.resolved ? alert : present(alert) });
}

/**
 * Raise an alert. Stateful types (ServerCpu, ServerUnreachable, SwarmUnhealthy, BlueprintChangesPending,
 * BuildMachineLeftRunning…) open once per target + type + key and stay open until `resolveAlert`; calling
 * again with the same level only refreshes the data quietly, a different level updates it (and sends when it
 * escalates). Event types (ContainerStateChange, BuildFailed, ScheduleRun, Custom…) are recorded resolved and
 * always sent. The key is `opts.key`, else `data.key`, else `data.path` (ServerDisk's mount), else ''.
 * Never throws; returns the alert as stored (undefined when nothing could be recorded).
 */
export function raiseAlert(
  target: Target,
  type: AlertType,
  level: SeverityLevel,
  data: Data = {},
  opts: { key?: string; send?: boolean } = {},
): Alert | undefined {
  try {
    if (!SEVERITY_LEVELS.includes(level)) level = 'Warning';
    const d = enrich(target, data);
    const key = keyOf(d, opts.key);
    if (key && d.key === undefined && d.path === undefined) d.key = key;
    const now = Date.now();
    if (EVENT_ALERT_TYPES.has(type)) {
      // a failure reported twice (by the module that ran it and by its run ending) is one alert
      if (FAILURE_TYPES.has(type)) {
        const twin = core.db
          .all<AlertRow>(
            'SELECT * FROM alerts WHERE target_type = ? AND target_id = ? AND type = ? AND ts > ? ORDER BY ts DESC LIMIT 3',
            target.type,
            target.id,
            type,
            now - 15_000,
          )
          .map(rowToAlert)
          .find((x) => !x.data.run_id || !d.run_id || x.data.run_id === d.run_id);
        if (twin) {
          const merged = { ...d, ...twin.data };
          for (const [k, val] of Object.entries(d)) if (merged[k] === undefined || merged[k] === null || merged[k] === '') merged[k] = val;
          core.db.run('UPDATE alerts SET data = ? WHERE id = ?', JSON.stringify(merged), twin.id);
          return { ...twin, data: merged };
        }
      }
      const a: Alert = { id: newId(), ts: now, resolved: true, resolved_ts: now, level, target, type, data: d };
      insert(a);
      const full = withName(a);
      announce(full);
      if (opts.send !== false) void deliver(full);
      return full;
    }
    const open = openRows(target, type, key)[0];
    if (!open) {
      const a: Alert = { id: newId(), ts: now, resolved: false, level, target, type, data: d };
      insert(a);
      const full = withName(a);
      announce(full);
      if (opts.send !== false) void deliver(full);
      return full;
    }
    const cur = rowToAlert(open);
    const merged = { ...cur.data, ...d };
    if (cur.level !== level) {
      core.db.run('UPDATE alerts SET level = ?, data = ? WHERE id = ?', level, JSON.stringify(merged), cur.id);
      const next: Alert = { ...cur, level, data: merged };
      announce(next);
      if (opts.send !== false && compareSeverity(level, cur.level) > 0) void deliver(next);
      return next;
    }
    if (JSON.stringify(merged) !== JSON.stringify(cur.data))
      core.db.run('UPDATE alerts SET data = ? WHERE id = ?', JSON.stringify(merged), cur.id);
    return { ...cur, data: merged };
  } catch (e) {
    log.error('raiseAlert failed', e);
    return undefined;
  }
}

/**
 * Resolve the open alert(s) of a target and type (only the one with `key` when given). The resolution is sent
 * with level Ok unless `opts.send` is false. Never throws; returns what it closed.
 */
export function resolveAlert(target: Target, type: AlertType, key?: string, opts: { send?: boolean; data?: Data } = {}): Alert[] {
  try {
    const rows = openRows(target, type, key);
    const now = Date.now();
    const out: Alert[] = [];
    for (const r of rows) {
      const a = rowToAlert(r);
      const data = { ...a.data, ...(opts.data ?? {}) };
      core.db.run('UPDATE alerts SET resolved = 1, resolved_ts = ?, data = ? WHERE id = ?', now, JSON.stringify(data), a.id);
      const closed: Alert = { ...a, resolved: true, resolved_ts: now, data };
      announce(closed);
      if (opts.send !== false) deliverResolution(closed);
      else core.db.run('DELETE FROM alert_held WHERE alert_id = ?', closed.id);
      out.push(closed);
    }
    return out;
  } catch (e) {
    log.error('resolveAlert failed', e);
    return [];
  }
}

/**
 * Add to the data of the newest alert of a target (of these types, raised since `since`) that `match` picks, so it
 * says what Vigil did about it (autoheal's restarts). Returns whether there was one.
 */
export function noteOnRecentAlert(target: Target, types: AlertType[], since: number, match: (data: Data) => boolean, patch: Data): boolean {
  try {
    const marks = types.map(() => '?').join(',');
    const rows = core.db.all<AlertRow>(
      `SELECT * FROM alerts WHERE target_type = ? AND target_id = ? AND type IN (${marks}) AND ts >= ? ORDER BY ts DESC LIMIT 20`,
      target.type,
      target.id,
      ...types,
      since,
    );
    const a = rows.map(rowToAlert).find((x) => match(x.data));
    if (!a) return false;
    const data = { ...a.data, ...patch };
    core.db.run('UPDATE alerts SET data = ? WHERE id = ?', JSON.stringify(data), a.id);
    announce(withName({ ...a, data }));
    return true;
  } catch (e) {
    log.error('noteOnRecentAlert failed', e);
    return false;
  }
}

function insert(a: Alert) {
  core.db.run(
    'INSERT INTO alerts (id, ts, resolved, resolved_ts, level, target_type, target_id, type, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    a.id,
    a.ts,
    a.resolved ? 1 : 0,
    a.resolved_ts ?? null,
    a.level,
    a.target.type,
    a.target.id,
    a.type,
    JSON.stringify(a.data),
  );
}
const withName = (a: Alert): Alert => ({
  ...a,
  target_name: a.target.type === 'System' ? undefined : resourceName(a.target.type as ResourceType, a.target.id),
});

// ------------------------------------------------------------------ maintenance
/** The windows that hold an alert's sending: its server's and its swarm's. */
function targetWindows(target: Target) {
  const ws: MaintenanceWindow[] = [];
  const add = (type: 'Server' | 'Swarm', id?: unknown) => {
    if (!id || typeof id !== 'string') return;
    const r = findResource(type, id);
    if (r) ws.push(...r.config.maintenance_windows);
  };
  if (target.type === 'Server' || target.type === 'Swarm') add(target.type, target.id);
  else if (target.type === 'App') {
    const r = findResource(target.type, target.id);
    if (r) {
      add('Server', r.config.server_id);
      add('Swarm', r.config.swarm_id);
    }
  } else if (target.type === 'Sandbox') {
    const r = findResource('Sandbox', target.id);
    if (r) add('Server', (r.info as { deployed_server_id?: string }).deployed_server_id || r.config.server_id);
  } else if (target.type === 'Build') {
    const r = findResource('Build', target.id);
    if (r) add('Server', r.config.server_id);
  }
  return ws;
}
const targetInMaintenance = (target: Target, at = new Date()) => anyInMaintenance(targetWindows(target), at, core.config.timezone);
const alerterInMaintenance = (a: NotificationChannel, at = new Date()) =>
  anyInMaintenance(a.config.maintenance_windows, at, core.config.timezone);

// ------------------------------------------------------------------ sending
const sameTarget = (a: { type: string; id: string }, b: { type: string; id: string }) => a.type === b.type && a.id === b.id;

/**
 * Would this alerter send this alert? (Its filters; a test skips the type, level and resource filters, and so does an end:
 * it goes to who heard the opening, and its level is Ok whatever the alert's was.)
 */
function alerterWants(a: NotificationChannel, alert: Alert, ends = false): boolean {
  if (!a.config.enabled) return false;
  if (ends) return true;
  if (alert.type === 'Test' || TO_EVERY_CHANNEL.has(alert.type)) return true;
  if (!matchesAlertFilters(a.config, alert.type, alert.level)) return false;
  if (a.config.skip_resources.some((t) => sameTarget(t, alert.target))) return false;
  if (a.config.resources.length && !a.config.resources.some((t) => sameTarget(t, alert.target))) return false;
  return true;
}

/**
 * Send to every alerter that wants it (or only to `only`). A maintenance window, the target's or an alerter's,
 * holds an open alert until the window ends (then it is sent, if still open); a one-off alert in a window is
 * dropped. Never throws.
 */
async function deliver(alert: Alert, only?: Set<string>) {
  try {
    // a resolution (`only`: who was told it opened) is held too: dropped, a pager would stay open for good
    const holdable = (!alert.resolved || !!only) && !EVENT_ALERT_TYPES.has(alert.type);
    const always = TO_EVERY_CHANNEL.has(alert.type);
    if (alert.type !== 'Test' && !always && targetInMaintenance(alert.target)) {
      if (holdable) hold(alert.id, '*');
      return;
    }
    const now: NotificationChannel[] = [];
    for (const a of allResources('NotificationChannel')) {
      if (only ? !only.has(a.id) || !alerterWants(a, alert, true) : !alerterWants(a, alert)) continue;
      if (!always && alerterInMaintenance(a)) {
        if (holdable) hold(alert.id, a.id);
      } else now.push(a);
    }
    // sendRecorded records each delivery, failed ones too
    await Promise.all(now.map((a) => sendRecorded(a, alert).catch(() => {})));
  } catch (e) {
    log.error('alert delivery failed', e);
  }
}

/** '*' holds for the target's window, a notification channel id for that alerter's */
const hold = (alert_id: string, alerter_id: string) =>
  core.db.run('INSERT OR IGNORE INTO alert_held (alert_id, alerter_id, ts) VALUES (?, ?, ?)', alert_id, alerter_id, Date.now());

/** Alerts held by a window that has ended go out now: ones still open, and the end of ones that were sent before it. */
function flushHeld() {
  const rows = core.db.all<{ alert_id: string; alerter_id: string }>('SELECT alert_id, alerter_id FROM alert_held');
  for (const r of rows) {
    const drop = () => core.db.run('DELETE FROM alert_held WHERE alert_id = ? AND alerter_id = ?', r.alert_id, r.alerter_id);
    const row = core.db.get<AlertRow>('SELECT * FROM alerts WHERE id = ?', r.alert_id);
    if (!row) {
      drop();
      continue;
    }
    const kept = rowToAlert(row);
    const alert: Alert = kept.resolved ? { ...kept, level: 'Ok' } : kept;
    if (r.alerter_id === '*') {
      if (targetInMaintenance(alert.target)) continue;
      drop();
      if (alert.resolved) deliverResolution(kept);
      else void deliver(alert);
      continue;
    }
    const a = findResource('NotificationChannel', r.alerter_id);
    if (!a || !alerterWants(a, alert, alert.resolved)) {
      drop();
      continue;
    }
    if (alerterInMaintenance(a)) continue;
    drop();
    // sendRecorded records each delivery, failed ones too
    void sendRecorded(a, alert).catch(() => {});
  }
}

/** A resolution goes to the alerters that were sent (or tried, or are being sent) the alert; one never sent stays quiet. */
function deliverResolution(closed: Alert) {
  core.db.run('DELETE FROM alert_held WHERE alert_id = ?', closed.id);
  const tried = new Set(
    core.db
      .all<{ alerter_id: string }>(
        'SELECT alerter_id FROM alert_deliveries WHERE alert_id = ? UNION SELECT alerter_id FROM alert_sending WHERE alert_id = ?',
        closed.id,
        closed.id,
      )
      .map((r) => r.alerter_id),
  );
  if (tried.size) void deliver({ ...closed, level: 'Ok' }, tried);
}

class DeliveryError extends PassedOn {
  status?: number;
  /** never tried again: the address is one Vigil does not send to */
  refused?: boolean;
  said?: DeliveryDetails['error_said'];
  constructor(message: string, status?: number) {
    super(message);
    this.status = status;
  }
}

/** the language a notification channel writes in: its own, else Core's default (Settings › Core) */
const alerterLanguage = (a: NotificationChannel): Locale => (isLocale(a.config.language) ? a.config.language : coreLanguage());

/** What is said of one alert on one channel, one after another: a slow opening is never overtaken by its resolution. */
const lines = new Map<string, Promise<unknown>>();
/**
 * Send one alert to one alerter, after what is still being sent of the same alert there. Kept in the store until it is
 * done, so a resolution knows of it and a Core that stops in the middle sends it when it starts (resumeSending).
 * Throws on failure.
 */
async function sendRecorded(a: NotificationChannel, alert: Alert): Promise<{ status?: number; ms: number }> {
  const key = `${a.id}:${alert.id}`;
  const what = alert.resolved && !EVENT_ALERT_TYPES.has(alert.type) ? 'resolved' : alert.level;
  // a test is for whoever waits for it now
  const kept = alert.type !== 'Test';
  const note = (sql: string, ...args: unknown[]) => {
    try {
      if (kept) core.db.run(sql, alert.id, a.id, what, ...args);
    } catch (e) {
      // the alert goes out whether or not the store can say so (a full disk is one of the things it tells of)
      log.error('An alert being sent could not be noted', e);
    }
  };
  note('INSERT OR IGNORE INTO alert_sending (alert_id, alerter_id, what, ts) VALUES (?, ?, ?, ?)', Date.now());
  const before = lines.get(key);
  // how the one before went is its own sender's to hear
  const sent = (before ?? Promise.resolve()).catch(() => {}).then(() => sendNow(a, alert));
  lines.set(key, sent);
  try {
    return await sent;
  } finally {
    if (lines.get(key) === sent) lines.delete(key);
    note('DELETE FROM alert_sending WHERE alert_id = ? AND alerter_id = ? AND what = ?');
  }
}

/** an event not sent within this long of its Core stopping is no news any more */
const RESUME_EVENT_MS = 3_600_000;
/**
 * What a Core that stopped was still sending, sent now. Whether it arrived is not known, so the opening goes first even
 * when the alert is over by now: a receiver tells a second one by its delivery id, and never hears an end before a start.
 */
function resumeSending() {
  const rows = core.db.all<{ alert_id: string; alerter_id: string; what: string; ts: number }>(
    "SELECT * FROM alert_sending ORDER BY ts, what = 'resolved'",
  );
  for (const r of rows) {
    const row = core.db.get<AlertRow>('SELECT * FROM alerts WHERE id = ?', r.alert_id);
    const a = findResource('NotificationChannel', r.alerter_id);
    const alert = row && rowToAlert(row);
    const event = alert && EVENT_ALERT_TYPES.has(alert.type);
    core.db.run('DELETE FROM alert_sending WHERE alert_id = ? AND alerter_id = ? AND what = ?', r.alert_id, r.alerter_id, r.what);
    if (!alert || !a?.config.enabled || (event && Date.now() - r.ts > RESUME_EVENT_MS)) continue;
    // sendRecorded records each delivery, failed ones too
    const send = (x: Alert) => void sendRecorded(a, x).catch(() => {});
    if (event) send(alert);
    else if (r.what === 'resolved') send({ ...alert, level: 'Ok' });
    else {
      send({ ...alert, level: r.what as SeverityLevel, resolved: false, resolved_ts: undefined });
      const said = rows.some((x) => x.alert_id === r.alert_id && x.alerter_id === r.alerter_id && x.what === 'resolved');
      // it ended with nobody left to say so (closed by a person it ends quietly, as ever)
      if (alert.resolved && !said && !alert.data.closed_by && !alert.data.closed_note) send({ ...alert, level: 'Ok' });
    }
  }
}

/** Send one alert to one alerter now, and keep a record of how it went (on the notification channel's page). Throws on failure. */
async function sendNow(a: NotificationChannel, alert: Alert): Promise<{ status?: number; ms: number }> {
  const t0 = Date.now();
  let status: number | undefined;
  let error: string | undefined;
  let said: DeliveryDetails['error_said'];
  try {
    status = await sendToNotificationChannel(a, alert);
  } catch (e) {
    error = (e as Error).message;
    said = (e as DeliveryError).said;
    status = (e as DeliveryError).status;
  }
  const ms = Date.now() - t0;
  const ok = !error;
  try {
    core.db.run(
      'INSERT INTO alert_deliveries (id, alerter_id, alert_id, ts, ok, status, error, ms, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      newId(),
      a.id,
      alert.id,
      t0,
      ok ? 1 : 0,
      status ?? null,
      error ?? null,
      ms,
      JSON.stringify({
        type: alert.type,
        level: alert.level,
        resolved: alert.resolved,
        target: alert.target,
        target_name: alert.target_name,
        title: describe(alert, alerterLanguage(a)).title,
        ...(said ? { error_said: said } : {}),
      } satisfies DeliveryDetails),
    );
    updateInfo('NotificationChannel', a.id, { last_delivery_ts: t0, last_delivery_ok: ok, last_delivery_error: error ?? null });
  } catch {
    // the delivery was recorded; its line on the channel is written again at the next one
  }
  if (error) throw new DeliveryError(error, status);
  return { status, ms };
}

// ---------------------------------------------------------------- the words
const LEVEL_WORD: Record<string, string> = { Critical: 'Critical', Warning: 'Warning', Ok: 'Ok' };
/** Vigil's own words kept beside a field of an alert's data (`error_said`, `fix_said`…): a code the reader's language says */
const isCoded = (c: unknown): c is { code: string; params?: Record<string, unknown> } =>
  !!c && typeof c === 'object' && typeof (c as { code?: unknown }).code === 'string' && hasCoreText((c as { code: string }).code);
/** an error as a sentence, so the next one reads apart from it ("… after the deploy. It is down now.") */
const sentence = (s: unknown) => {
  const t = String(s ?? '').trim();
  return !t || /[.!?…:]$/.test(t) ? t : `${t}.`;
};

function linkFor(alert: Alert): string {
  return trimTrailing(core.config.public_url, '/') + alertPath(alert);
}

/**
 * The alert in plain words: a title, a line or two, and where to look. A raw error behind the words (a dialer's
 * "connect ECONNREFUSED …") is said plainly in the body and kept whole as `detail`, for whoever needs the technical cause.
 */
function describe(alert: Alert, lang: Locale = 'en'): { title: string; body: string; link: string; level: string; detail?: string } {
  const d = alert.data as Record<string, any>;
  const L = (code: string, params?: Record<string, unknown>) => coreText(code, params, lang);
  const F = formatters(lang);
  const pct = (n: unknown) => (Number.isFinite(Number(n)) ? F.pct(Number(n), Number(n) < 10 ? 1 : 0) : '?');
  const gbs = (n: unknown) => F.gb(Number(n ?? 0));
  // a state in plain words ("not deployed", never "notdeployed"), in the reader's language
  const stateSaid = (st: unknown) =>
    L('alert.stateWord', {
      state:
        String(st ?? '')
          .replace(/[^A-Za-z]/g, '')
          .toLowerCase() || 'unknown',
      words: stateWords(st),
    });
  // a field Core wrote in English, said by the code kept beside it (`<field>_said`) when there is one
  const told = (field: string): string | undefined => {
    const c = d[`${field}_said`];
    return isCoded(c) ? L(c.code, c.params) : undefined;
  };
  // an uptime probe's own sentence (probe.ts) in the reader's language; anything else as it was
  const probeWords = (e: unknown) => {
    const c = probeSaid(e);
    return c ? L(c.code, c.params) : String(e ?? '');
  };
  const name = String(d.name ?? alert.target_name ?? alert.target.id);
  const region = d.region ? ` (${d.region})` : '';
  const where = d.swarm_name
    ? L('alert.onSwarmSwarmName', { swarm_name: d.swarm_name })
    : d.server_name
      ? L('alert.onServerName', { server: d.server_name })
      : '';
  // recovered (not closed by a person, or by its resource going away)
  const resolution = alert.resolved && !EVENT_ALERT_TYPES.has(alert.type) && !d.closed_by && !d.closed_note;
  let title = '';
  let body = '';
  // the raw cause, when the body says it in other words
  let raw = '';
  // what went wrong in plain words (alert-words.ts): Docker's failures as a person says them ("Port 23866 is already
  // in use on local (front could not start)"), a dialer's error where it stands ("nothing answers at 127.0.0.1:8461"),
  // never cut inside a word; the raw text is kept as the alert's detail
  const said = (e: unknown) => {
    if (e === d.error && told('error')) return told('error')!;
    const w = whatWentWrong(
      e,
      {
        server: String(d.swarm_name ?? d.server_name ?? '') || undefined,
        project: d.project ? String(d.project) : alert.target.type === 'App' ? slugify(name) : undefined,
      },
      lang,
    );
    if (w.raw) raw = w.raw;
    return w.words;
  };
  switch (alert.type) {
    case 'Test':
      title = L('alert.testAlertFromName', { name: name });
      body = L('alert.ifYouCanReadThisThe', { name: name });
      break;
    case 'SwarmUnhealthy':
      title = resolution ? L('alert.swarmNameIsHealthyAgain', { name: name }) : L('alert.swarmNameIsUnhealthy', { name: name });
      body = resolution ? '' : said(d.err);
      break;
    case 'ServerUnreachable':
      title = resolution
        ? L('alert.nameRegionIsConnectedAgain', { name: name, region: region })
        : L('alert.nameRegionIsUnreachable', { name: name, region: region });
      // in the words a person reads on the server's card: "Nothing answers at 10.0.0.5:8461."; an error Vigil has no
      // words for is said after what it means
      if (resolution) body = '';
      else if (!d.err) body = L('alert.coreCannotReachItsAgent');
      else {
        const err = String(d.err).trim();
        const words = reachWords(err, lang);
        if (words && words !== err.replace(/^connect\s+/, '')) {
          body = `${words}.`;
          raw = err;
        } else body = L('alert.coreCannotReachItsAgentErr', { err: err });
      }
      break;
    case 'ServerVersionMismatch':
      title = resolution
        ? L('alert.nameSAgentMatchesCoreAgain', { name: name })
        : L('alert.nameRunsAgentServerVersionCore', { name: name, server_version: d.server_version, core_version: d.core_version });
      body = resolution ? '' : L('alert.updateTheAgentSoBothSpeak');
      break;
    case 'ServerCpu':
      title = resolution
        ? L('alert.cpuBackToPctOnName', { pct: pct(d.percentage), name: name, region: region })
        : L('alert.cpuAtPctOnNameRegion', { pct: pct(d.percentage), name: name, region: region });
      body = d.warning !== undefined ? L('alert.warningAtWarningCriticalAtCritical', { warning: d.warning, critical: d.critical }) : '';
      break;
    case 'ServerMem':
      title = resolution
        ? L('alert.memoryBackToPctOnName', { pct: pct(d.percentage), name: name, region: region })
        : L('alert.memoryAtPctOnNameRegion', { pct: pct(d.percentage), name: name, region: region });
      body = L('alert.gbsOfGbs2InUse', { gbs: gbs(d.used_gb), gbs2: gbs(d.total_gb) });
      break;
    case 'ServerDisk':
      title = resolution
        ? L('alert.diskPathBackToPctOn', { path: d.path, pct: pct(d.percentage), name: name, region: region })
        : L('alert.diskPathAtPctOnName', { path: d.path, pct: pct(d.percentage), name: name, region: region });
      body = L('alert.gbsOfGbs2InUse', { gbs: gbs(d.used_gb), gbs2: gbs(d.total_gb) });
      break;
    case 'ContainerStateChange':
      title = d.service
        ? L('alert.serviceInAppNameIsStatesaid', {
            service: d.service,
            name: name,
            stateSaid: stateSaid(d.to),
            stateSaid2: stateSaid(d.from),
          })
        : L('alert.containerNameIsStatesaidWasStatesaid2', { name: name, stateSaid: stateSaid(d.to), stateSaid2: stateSaid(d.from) });
      // autoheal: what Vigil did about it
      body = [where, d.autoheal ? (told('autoheal') ?? String(d.autoheal)) : ''].filter(Boolean).join(' ');
      break;
    case 'AppStateChange':
      title = L('alert.appNameIsStatesaidWasStatesaid2', { name: name, stateSaid: stateSaid(d.to), stateSaid2: stateSaid(d.from) });
      body = [where, d.autoheal ? (told('autoheal') ?? String(d.autoheal)) : ''].filter(Boolean).join(' ');
      break;
    case 'AppDeployFailed': {
      const what = L('alert.app');
      const at = d.ref
        ? ' ' + L('alert.atRef', { ref: d.ref })
        : d.commit
          ? ' ' + L('alert.atSlice', { slice: String(d.commit).slice(0, 7) })
          : '';
      title = resolution
        ? L('alert.whatNameDeployedAgain', { what: what, name: name })
        : L('alert.whatNameSDeployAtFailed', { what: what, name: name, at: at, v: d.rolled_back ? L('alert.rolledBack') : '' });
      {
        const words = d.error ? sentence(said(d.error)) : '';
        // "It is down now", "It is not running (created)"; the server said once ("… in use on local" already says it)
        const st =
          d.state && d.state !== 'Running' && d.state !== 'Unknown'
            ? /^down$/i.test(String(d.state))
              ? L('alert.itIsDownNow')
              : L('alert.itIsNotRunningStatesaid', { stateSaid: stateSaid(d.state) })
            : '';
        const place =
          d.server_name && words.toLowerCase().includes(L('alert.docker.on', { server: d.server_name }).toLowerCase()) ? '' : where;
        body = resolution
          ? ''
          : [
              words,
              d.rolled_back
                ? d.rolled_back_at
                  ? L('alert.backOnTheDeployOf', {
                      when: `${new Date(Number(d.rolled_back_at)).toISOString().slice(0, 16).replace('T', ' ')} UTC`,
                      ref: d.rolled_back_ref || 'none',
                    })
                  : d.rolled_back_to
                    ? L('alert.backOnRolledBackTo', { rolled_back_to: d.rolled_back_to })
                    : L('alert.thePreviousReleaseIsBack')
                : st,
              d.via && d.via !== 'manual' ? L('alert.startedByAV', { via: d.via }) : '',
              place,
            ]
              .filter(Boolean)
              .join(' ');
      }
      break;
    }
    case 'ImageUpdateBlocked': {
      const what = L('alert.app');
      const images = ((d.images as string[] | undefined) ?? []).join(', ') || L('alert.theNewImage');
      title = resolution
        ? d.anyway
          ? L('alert.whatNameWasDeployedAnyway', { what: what, name: name })
          : L('alert.whatNameSImagesPassThe', { what: what, name: name })
        : L('alert.whatNameSUpdateToImages', { what: what, name: name, kind: d.kind === 'deploy' ? 'deploy' : 'update', images: images });
      body = resolution
        ? ''
        : [
            d.words ? String(d.words) : '',
            d.kind === 'deploy' ? '' : L('alert.whatRunsNowKeepsRunning'),
            L('alert.deployItAnywayOnceIgnoreThe'),
          ]
            .filter(Boolean)
            .join(' ');
      break;
    }
    case 'CheckFailing': {
      // one alert per app, naming every check of it that is down
      // (its end is about every check it named while it was open, not only the last ones left)
      const named = resolution && Array.isArray(d.checks_seen) ? d.checks_seen : d.checks;
      const many = Array.isArray(named) && named.length > 1 ? (named as string[]) : null;
      title = resolution
        ? many
          ? L('alert.theChecksOnNamePassAgain', { name: name, join: many.join(', ') })
          : L('alert.checkOnNamePassesAgain', { check: Array.isArray(named) && named.length ? named[0] : d.check, name: name })
        : many
          ? L('alert.lengthChecksOnNameAreFailing', { length: many.length, name: name, join: many.join(', ') })
          : L('alert.checkOnNameIsFailing', { check: d.check, name: name });
      body = resolution
        ? ''
        : [
            d.error ? sentence(probeWords(d.error)) : '',
            d.target_url ? L('alert.itsAddress', { address: String(d.target_url) }) : '',
            d.fails ? L('alert.failsFailedProbesInARow', { fails: d.fails }) : '',
            where,
          ]
            .filter(Boolean)
            .join(' ');
      break;
    }
    case 'CertificateExpiring': {
      const days = Number(d.days ?? 0);
      title = resolution
        ? L('alert.checkOnNameHasAFresh', { check: d.check, name: name })
        : days < 0
          ? L('alert.theCertificateBehindCheckOnName', { check: d.check, name: name })
          : L('alert.theCertificateBehindCheckOnName2', { check: d.check, name: name, days: days });
      body = resolution
        ? ''
        : [
            d.not_after ? L('alert.itEndsSlice', { slice: new Date(Number(d.not_after)).toISOString().slice(0, 10) }) : '',
            d.target_url ? L('alert.itsAddress', { address: String(d.target_url) }) : '',
            where,
          ]
            .filter(Boolean)
            .join(' ');
      break;
    }
    case 'AppImageUpdateAvailable':
      title = d.to_tag
        ? L('alert.fromTagToTagIsOut2', { from_tag: d.from_tag, to_tag: d.to_tag, service: d.service, name: name })
        : L('alert.aNewerImageIsOutFor2', { image: d.image, service: d.service, name: name });
      body = [
        d.to_tag ? L('alert.imageHasANewerTag', { image: d.image }) : '',
        d.manual ? L('alert.vigilDoesNotSetItItself', { manual: d.manual }) : '',
        d.window ? L('alert.updatesInItsNextWindow') : '',
        where,
      ]
        .filter(Boolean)
        .join(' ');
      break;
    case 'ImageVulnerabilities': {
      const at = L('alert.severityOrWorse', { severity: String(d.severity ?? 'HIGH').toLowerCase() });
      const image = String(d.image ?? '').replace(/^(sha256:[0-9a-f]{12})[0-9a-f]+$/, '$1');
      title = resolution
        ? d.gone
          ? L('alert.imageIsNoLongerUsedOn', { image: image, name: name })
          : d.scans_off
            ? L('alert.imageScansWereTurnedOffOn', { name: name })
            : L('alert.imageOnNameHasNoFixable', { image: image, name: name, at: at })
        : L('alert.fixableVulns', { fixable: d.fixable, at: at, image: image, name: name });
      body = resolution
        ? ''
        : [
            d.counts
              ? L('alert.joinWithAFixOut', {
                  join: Object.entries(d.counts as Record<string, number>)
                    .filter(([, n]) => n)
                    .map(([k, n]) => L('alert.nSeverity', { n, severity: k.toLowerCase() }))
                    .join(', '),
                })
              : '',
            L('alert.aNewerImageMayCarryThe'),
          ]
            .filter(Boolean)
            .join(' ');
      break;
    }
    case 'AppAutoUpdated': {
      const images = (d.images as string[] | undefined) ?? [];
      title = L('alert.appNameUpdatedItself', { name: name });
      body = [images.length ? L('alert.newVJoin', { n: images.length, join: images.join(', ') }) : '', where].filter(Boolean).join(' ');
      break;
    }
    case 'BuildMachineLeftRunning':
      title = resolution
        ? L('alert.buildMachineEnded', { v: d.instance_id ?? '' })
        : L('alert.buildMachineLeftRunning', { v: d.instance_id ?? '' }).trim();
      body = resolution ? '' : (told('message') ?? String(d.message ?? ''));
      break;
    case 'BlueprintChangesPending':
      title = resolution ? L('alert.syncNameHasNothingWaiting', { name: name }) : L('alert.syncNameHasChangesWaiting', { name: name });
      body = resolution ? '' : L('alert.reviewAndRunTheSyncTo');
      break;
    case 'BuildFailed':
      title = L('alert.buildNameVFailed', {
        name: name,
        v: d.version
          ? ` v${typeof d.version === 'object' ? `${(d.version as any).major}.${(d.version as any).minor}.${(d.version as any).patch}` : d.version}`
          : '',
      });
      body = d.error ? said(d.error) : '';
      break;
    case 'WorkflowFailed':
      title = L('alert.workflowNameFailed', { name: name });
      body = d.error ? said(d.error) : '';
      break;
    case 'ScheduleRun':
      title = L('alert.scheduledRunOfTypeNameStarted', { type: String(d.resource_type ?? alert.target.type), name: name });
      break;
    case 'VolumeBackupFailed':
      title = resolution
        ? L('alert.volumeVOnNameBackedUp', { v: d.volume ?? '', name: name })
        : L('alert.volumeBackupFailedVOnName', { v: d.volume ?? L('alert.aVolume'), name: name });
      body = resolution ? '' : d.error ? said(d.error) : '';
      break;
    case 'VolumeRestoreIncomplete':
      title = resolution
        ? L('alert.volumeVOnNameRestored', { v: d.volume ?? '', name: name })
        : L('alert.volumeVOnNameHalfRestored', { v: d.volume ?? L('alert.aVolume'), name: name });
      body = resolution
        ? ''
        : L('alert.volumeHoldsOnlyPart', { backup: String(d.backup ?? ''), how: d.new ? 'new' : d.left_stopped ? 'stopped' : 'other' });
      break;
    case 'SandboxStopped':
      title =
        d.to === 'Crashed'
          ? L('alert.sandboxNameCrashed', { name: name })
          : d.to === 'Gone'
            ? L('alert.sandboxNameIsGoneRemovedOutside', { name: name })
            : L('alert.sandboxNameStoppedOnItsOwn', { name: name });
      body = [d.sandbox && d.sandbox !== name ? L('alert.msbCallsItSandbox', { sandbox: d.sandbox }) : '', where].filter(Boolean).join(' ');
      break;
    case 'CoreDowngraded':
      title = resolution
        ? L('alert.coreRunsVAgain', { v: d.upgraded_to ?? L('alert.itsUpgradedVersion') })
        : L('alert.coreWentBackToVIt', { v: d.running ?? L('alert.anOlderVersion'), v2: d.upgraded_to ?? L('alert.aNewerOne') });
      body = resolution ? '' : (told('fix') ?? String(d.fix ?? ''));
      break;
    case 'AuditForwardingFailing':
      title = resolution
        ? L('alert.auditSinkTakesEventsAgain', { sink: d.sink ?? '' })
        : L('alert.auditSinkIsBehind', { sink: d.sink ?? '', minutes: Math.max(1, Math.round(Number(d.lag_seconds ?? 0) / 60)) });
      body = resolution
        ? ''
        : [d.behind ? L('alert.auditEventsWait', { n: Number(d.behind) }) : '', d.error ? String(d.error) : ''].filter(Boolean).join(' ');
      break;
    case 'SecretsChangedSinceDeploy':
      title = resolution
        ? L('alert.secretsChangedResolved', { name: name })
        : L('alert.secretsChangedSinceDeploy', { name: name, count: Number(d.count ?? (Array.isArray(d.names) ? d.names.length : 1)) });
      body = resolution
        ? ''
        : L('alert.secretsChangedNames', { names: Array.isArray(d.names) ? d.names.join(', ') : String(d.names ?? '') });
      break;
    case 'AccountWaitingForApproval':
      title = resolution
        ? L('alert.accountNoLongerWaits', { user: d.user ?? '' })
        : L('alert.accountWaitsForApproval', { user: d.user ?? '' });
      body = resolution ? '' : L('alert.accountSignedInThrough', { provider: d.provider ?? '' });
      break;
    case 'SecretsPasswordFailures':
      title = L('alert.theSecretsPasswordWasGivenWrong', { n: d.attempts ?? 'none' });
      body = [
        d.user ? L('alert.lastByUser', { user: d.user }) : '',
        d.ip ? L('alert.itsAddress', { address: String(d.ip) }) : '',
        d.what === 'recovery key' ? L('alert.itWasTheRecoveryKey') : '',
      ]
        .filter(Boolean)
        .join(' ');
      break;
    case 'AccountLocked':
      title = L(d.scope === 'account_address' ? 'alert.accountLockedForAddress' : 'alert.accountLocked', {
        user: String(d.user ?? ''),
        minutes: Number(d.minutes) || 1,
      });
      body = [
        d.scope === 'second_factor'
          ? L('alert.accountLockedSecondFactor')
          : d.scope === 'account_address'
            ? L('alert.accountLockedElsewhereOpen')
            : L('alert.accountLockedPassword'),
        d.ip ? L('alert.itsAddress', { address: String(d.ip) }) : '',
        L('alert.accountLockedUnlock'),
      ]
        .filter(Boolean)
        .join(' ');
      break;
    case 'BreakGlass':
      title = resolution
        ? L('alert.breakGlassEnded', { user: String(d.user ?? ''), reason: String(d.ended_reason ?? 'ended') })
        : L('alert.breakGlassStarted', { user: String(d.user ?? ''), minutes: Number(d.minutes) || 1 });
      body = resolution
        ? L('alert.breakGlassBypassed', { n: Number(d.bypassed) || 0 })
        : [
            L('alert.breakGlassReason', { reason: String(d.reason ?? '') }),
            d.ip ? L('alert.itsAddress', { address: String(d.ip) }) : '',
            L('alert.breakGlassBody'),
          ]
            .filter(Boolean)
            .join(' ');
      break;
    case 'ApprovalRequested': {
      // i18n-dynamic: alert.approvalRequested.
      const asked =
        d.kind === 'secret_change'
          ? L('alert.approvalRequested.secrets', { user: String(d.user ?? ''), n: Number(d.names) || 0, env: String(d.env ?? '') })
          : L(
              hasCoreText(`alert.approvalRequested.${d.operation}`)
                ? `alert.approvalRequested.${d.operation}`
                : 'alert.approvalRequested.other',
              { user: String(d.user ?? ''), name: name },
            );
      // i18n-dynamic: alert.approvalRequestClosed.
      title = resolution
        ? L(
            hasCoreText(`alert.approvalRequestClosed.${d.status}`)
              ? `alert.approvalRequestClosed.${d.status}`
              : 'alert.approvalRequestClosed.other',
            { what: asked },
          )
        : asked;
      // i18n-dynamic: alert.approvalOrigin.
      body = resolution
        ? ''
        : [
            L('alert.approvalRequestedNeeds', { n: Number(d.required) || 1 }),
            d.origin && d.origin !== 'manual' && hasCoreText(`alert.approvalOrigin.${d.origin}`)
              ? L(`alert.approvalOrigin.${d.origin}`)
              : '',
            L('alert.approvalRequestedBody'),
          ]
            .filter(Boolean)
            .join(' ');
      break;
    }
    case 'SuperAdminTransferred':
      title = L('alert.superAdminTransferred', { from: String(d.from ?? ''), to: String(d.to ?? '') });
      body = [
        L('alert.superAdminTransferredBody', { from: String(d.from ?? '') }),
        d.ip ? L('alert.itsAddress', { address: String(d.ip) }) : '',
      ]
        .filter(Boolean)
        .join(' ');
      break;
    case 'CoreDatabaseRestored': {
      // a time that reads the same wherever Core runs and whoever is told: 2026-12-14 10:28 UTC
      const at = Date.parse(String(d.backup_made_at ?? ''));
      const when = Number.isFinite(at) ? `${new Date(at).toISOString().slice(0, 16).replace('T', ' ')} UTC` : '';
      title = d.by ? L('alert.coreDatabaseRestoredBy', { by: String(d.by) }) : L('alert.coreDatabaseRestored');
      body = [when ? L('alert.coreDatabaseRestoredFrom', { file: String(d.file ?? ''), when }) : '', L('alert.coreDatabaseRestoredBody')]
        .filter(Boolean)
        .join(' ');
      break;
    }
    case 'SecretInRepository': {
      const files = Array.isArray(d.files) ? (d.files as unknown[]).map(String) : [];
      title = resolution
        ? d.scans_off
          ? L('alert.nameNoLongerScansItsRepo', { name: name })
          : L('alert.theRepoOfNameHasNoSecrets', { name: name })
        : L('alert.secretsWrittenOutInTheRepo', { n: Number(d.count) || 1, name: name });
      body = resolution
        ? ''
        : [
            files.length ? L('alert.secretsInFiles', { files: files.join(', '), more: Number(d.more) || 0 }) : '',
            L('alert.rotateEachAndReferenceASecret'),
          ]
            .filter(Boolean)
            .join(' ');
      break;
    }
    case 'Custom':
      title = String(d.message ?? L('alert.alert'));
      body = String(d.details ?? '');
      break;
    default:
      title = L('alert.typeOnName', { type: alert.type, name: name });
  }
  return {
    title,
    body,
    link: linkFor(alert),
    level: resolution ? 'Resolved' : (LEVEL_WORD[alert.level] ?? alert.level),
    ...(raw && body ? { detail: raw } : {}),
  };
}

// ---------------------------------------------------------------- endpoints
const TIMEOUT = 15_000;
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escAttr = (s: string) => esc(s).replace(/"/g, '&quot;');

async function http(
  url: string,
  init: { method?: string; headers?: Record<string, string>; body?: string },
  secrets: string[],
): Promise<number> {
  // net.probe's rule, for Core's own requests too (a saved alerter, and TestNotificationEndpoint's unsaved one): never a
  // link-local or cloud metadata address, by address or by name (every address a name gives is checked), nor an
  // unspecified, multicast or broadcast one. Local and private addresses stay: an alerter on the LAN is common.
  // the request goes to the address that was checked (guarded-request.ts); the name is resolved once.
  let r: { status: number; statusText: string };
  try {
    if (!/^https?:\/\//i.test(url)) throw new Error(`Not an http(s) URL: ${url ? url.replace(/^(.{0,12}).*$/, '$1…') : '(empty)'}`);
    // never followed: a redirect would turn the post into a request to wherever the endpoint points next
    r = await guardedRequest(url, { method: init.method, headers: init.headers, body: init.body, timeoutMs: TIMEOUT });
  } catch (e) {
    if (e instanceof GuardRefused)
      throw Object.assign(new DeliveryError(redact(`${hostOf(url)} is ${e.message}: Vigil sends nothing there`, secrets)), {
        refused: true,
      });
    // a name the guard could not resolve is never resolved again
    if (e instanceof GuardUnresolved) throw new DeliveryError(redact(`Could not reach ${hostOf(url)}: ${e.message}`, secrets));
    const err = e as Error & { code?: string; cause?: { code?: string; message?: string } };
    const why =
      err.name === 'TimeoutError' ? `no answer in ${TIMEOUT / 1000} s` : (err.code ?? err.cause?.code ?? err.cause?.message ?? err.message);
    throw new DeliveryError(redact(`Could not reach ${hostOf(url)}: ${why}`, secrets));
  }
  if (r.status < 200 || r.status >= 300) {
    // the status only, never the body: an endpoint's answer is not something to read back through Vigil
    const moved = r.status >= 300 && r.status < 400 ? ' (a redirect: Vigil does not follow them, so give the address it points to)' : '';
    throw new DeliveryError(
      redact(`${hostOf(url)} answered ${r.status}${r.statusText ? ` ${r.statusText}` : ''}${moved}`, secrets),
      r.status,
    );
  }
  return r.status;
}
/** Custom: how long to wait before each retry of a 5xx or a request that never got an answer */
const CUSTOM_RETRY_MS = [1_000, 3_000, 9_000];
/**
 * A Custom alerter's POST. With a secret, it is signed: `X-Vigil-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of
 * "<t>.<body>" keyed with the secret>` (and `X-Vigil-Timestamp: <t>`), so the receiver can tell it came from this Core
 * and refuse an old one. A 5xx or no answer at all is tried again after 1, 3 and 9 seconds, each try signed afresh;
 * `X-Vigil-Delivery` stays the same across tries, so a receiver can take each alert once. the header
 * is not signed, so the same id is in the body (`delivery`), which is: a receiver dedupes on that.
 */
async function customPost(
  url: string,
  payload: unknown,
  secret: string,
  delivery: string,
  secrets: string[],
  ready?: string,
): Promise<number> {
  if (!/^https?:\/\//i.test(url)) return http(url, {}, secrets);
  // a body template's text, filled in and checked as JSON already; the signature is over exactly these bytes
  const body = ready ?? JSON.stringify(payload);
  for (let attempt = 0; ; attempt++) {
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      'user-agent': `${core.config.title.replace(/[^\x20-\x7e]/g, '') || 'Vigil'} alerts`,
      'x-vigil-delivery': delivery,
    };
    if (secret) {
      const t = Math.floor(Date.now() / 1000);
      headers['x-vigil-timestamp'] = String(t);
      headers['x-vigil-signature'] = `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`, 'utf8').digest('hex')}`;
    }
    try {
      return await http(url, { method: 'POST', headers, body }, secrets);
    } catch (e) {
      const status = (e as DeliveryError).status;
      if ((e as DeliveryError).refused || (status !== undefined && status < 500) || attempt >= CUSTOM_RETRY_MS.length) throw e;
      await new Promise((r) => setTimeout(r, CUSTOM_RETRY_MS[attempt]));
    }
  }
}

function hostOf(url: string) {
  try {
    return new URL(url).host;
  } catch {
    return 'the endpoint';
  }
}

/** Header values must be Latin-1; anything else goes RFC 2047 encoded (ntfy reads that). */
function headerText(s: string) {
  // eslint-disable-next-line no-control-regex
  return /^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, 'utf8').toString('base64')}?=`;
}

/** Vigil: the values a Custom alerter's body template names, for one alert (the words describe() gives it). */
function templateValues(alert: Alert, delivery: string, lang: Locale = 'en'): Record<AlertTemplateField, string | boolean> {
  const w = describe(alert, lang);
  const d = alert.data as Record<string, unknown>;
  return {
    id: alert.id,
    delivery,
    type: alert.type,
    level: alert.level,
    resolved: !!alert.resolved,
    title: w.title,
    message: [w.title, w.body].filter(Boolean).join('\n'),
    target_type: alert.target.type,
    target_name: String(alert.target_name ?? d.name ?? ''),
    server: String(d.swarm_name ?? d.server_name ?? (alert.target.type === 'Server' ? (alert.target_name ?? '') : '')),
    time: new Date(alert.resolved_ts ?? alert.ts).toISOString(),
    link: w.link,
  };
}
/** Why a body template cannot be saved, or undefined: it is filled in with an alert of every awkward character. */
function bodyTemplateProblem(template: string): string | undefined {
  if (!template.trim()) return undefined;
  const awkward = 'a "quote", a back\\slash, a {{type}}, a new\nline and </tags>';
  const sample = Object.fromEntries(
    ['id', 'delivery', 'type', 'level', 'title', 'message', 'target_type', 'target_name', 'server', 'time', 'link'].map((k) => [
      k,
      awkward,
    ]),
  ) as Record<AlertTemplateField, string | boolean>;
  sample.resolved = false;
  const r = renderAlertTemplate(template, sample);
  return r.problems.length ? r.problems.join('; ') : undefined;
}

/** The alert as the API shapes it (data as { type, data }), plus Vigil's words and link. */
function alertJson(alert: Alert, lang: Locale = 'en') {
  const w = describe(alert, lang);
  return {
    /** the shape's version, for receivers: 1 from Vigil 1.0 */
    version: 1,
    id: alert.id,
    ts: alert.ts,
    resolved: alert.resolved,
    resolved_ts: alert.resolved_ts ?? null,
    level: alert.level,
    target: alert.target,
    target_name: alert.target_name ?? null,
    type: alert.type,
    data: alert.data,
    title: w.title,
    message: [w.title, w.body].filter(Boolean).join('\n'),
    link: w.link,
  };
}

/**
 * What every channel's sender is given: the alert said in the channel's language, its endpoint's params with their
 * secrets resolved (`p`; as saved in `raw`), and what to take out of anything it says back.
 */
interface Sending {
  a: NotificationChannel;
  alert: Alert;
  w: ReturnType<typeof describe>;
  p: {
    url: string;
    token: string;
    chat_id: string;
    email: string;
    smtp_host: string;
    smtp_user: string;
    smtp_password: string;
    smtp_from: string;
    secret: string;
  };
  raw: NotificationChannel['config']['endpoint']['params'];
  secrets: string[];
  lang: Locale;
  levelSaid: string;
  openIn: string;
  level: Alert['level'];
  text: string;
  head: string;
  /** still so: an alert that is open, or an event (recorded as over the moment it happens) */
  open: boolean;
  json: (body: unknown) => { method: string; headers: Record<string, string>; body: string };
}
/** One sender per endpoint type: answers the status the endpoint gave (250 for mail), or throws a DeliveryError. */
const SENDERS: Record<NotificationChannel['config']['endpoint']['type'], (s: Sending) => Promise<number | undefined>> = {
  Browser: async ({ a, alert, w, head, open }) => {
    // a path on Core, for the worker to open on the same origin: the alert's page (its target's, or Alerts)
    const path = (() => {
      try {
        const url = new URL(w.link);
        return url.pathname + url.search;
      } catch {
        return alertPath(alert);
      }
    })();
    const urgency =
      alert.level === 'Critical' && open && alert.type !== 'Test' ? 'high' : alert.level === 'Warning' && open ? 'normal' : 'low';
    try {
      // the level said only where it asks for attention ("Critical: web-1 is unreachable"); news and recoveries are their title
      const title = urgency === 'low' ? w.title : head;
      const r = await pushToNotificationChannel(
        a.id,
        { title, body: w.body, url: path, tag: alert.id, level: alert.level, resolved: !!alert.resolved },
        (u) => canReadTarget(u, alert.target.type, alert.target.id) && alertAudienceAllows(u, alert.type, alert.data),
        urgency,
      );
      return r.status;
    } catch (e) {
      throw Object.assign(new DeliveryError((e as Error).message, (e as { status?: number }).status), {
        refused: (e as { refused?: boolean }).refused,
        said: (e as { said?: DeliveryDetails['error_said'] }).said,
      });
    }
  },
  Custom: async ({ alert, p, raw, secrets, lang }) => {
    // the delivery id is in the signed body too (`delivery`), for a receiver to take each alert once
    const delivery = `${alert.id}:${alert.resolved ? 'resolved' : alert.level}`;
    // a body template (as saved: never interpolated, so no secret lands in it): each value JSON-escaped where it
    // sits, the whole checked as JSON before anything is sent
    const template = raw.body_template ?? '';
    if (!template.trim()) return customPost(p.url, { ...alertJson(alert, lang), delivery }, p.secret, delivery, secrets);
    const filled = renderAlertTemplate(template, templateValues(alert, delivery, lang));
    if (filled.problems.length)
      throw Object.assign(new DeliveryError(`The body template does not give JSON: ${filled.problems.join('; ')}`), { refused: true });
    return customPost(p.url, undefined, p.secret, delivery, secrets, filled.body);
  },
  GoogleChat: async ({ w, p, secrets, levelSaid, openIn, json }) => {
    // an incoming webhook (its URL carries its key and token): the text, with Chat's *bold* and <link|text>
    return http(
      p.url,
      json({ text: `*${levelSaid}*: ${w.title}${w.body ? `\n${w.body}` : ''}\n<${w.link}|${openIn.replace(/[<>|]/g, '')}>` }),
      secrets,
    );
  },
  Slack: async ({ alert, w, p, secrets, levelSaid, openIn, head, json }) => {
    const mk = (s: string) => esc(s);
    return http(
      p.url,
      json({
        text: head,
        blocks: [
          { type: 'header', text: { type: 'plain_text', text: levelSaid, emoji: false } },
          { type: 'section', text: { type: 'mrkdwn', text: `*${mk(w.title)}*${w.body ? `\n${mk(w.body)}` : ''}` } },
          { type: 'context', elements: [{ type: 'mrkdwn', text: `<${w.link}|${mk(openIn)}> · ${mk(alert.type)}` }] },
        ],
      }),
      secrets,
    );
  },
  Discord: async ({ alert, w, p, secrets, levelSaid, level, json }) => {
    return http(
      p.url,
      json({
        username: core.config.title,
        allowed_mentions: { parse: [] },
        embeds: [
          {
            title: w.title.slice(0, 256),
            description: (w.body || '').slice(0, 4000) || undefined,
            url: w.link,
            color: w.level === 'Resolved' || level === 'Ok' ? 0x8a8f98 : level === 'Critical' ? 0xd64545 : 0xd99a22,
            timestamp: new Date(alert.resolved_ts ?? alert.ts).toISOString(),
            footer: { text: `${levelSaid} · ${alert.type}` },
          },
        ],
      }),
      secrets,
    );
  },
  Ntfy: async ({ w, p, secrets, level, text, head, open }) => {
    const headers: Record<string, string> = {
      'content-type': 'text/plain; charset=utf-8',
      'X-Title': headerText(head),
      'X-Priority': level === 'Critical' && open ? '5' : level === 'Warning' && open ? '4' : '3',
      'X-Tags': level === 'Critical' && open ? 'rotating_light' : level === 'Warning' && open ? 'warning' : 'white_check_mark',
      'X-Click': w.link,
    };
    if (p.email) headers['X-Email'] = p.email;
    if (p.token) headers.Authorization = `Bearer ${p.token}`;
    return http(p.url, { method: 'POST', headers, body: `${text}\n${w.link}` }, secrets);
  },
  Pushover: async ({ w, p, secrets, levelSaid, openIn, level, text, open }) => {
    const form = new URLSearchParams({
      message: text,
      title: `${levelSaid}: ${core.config.title}`,
      url: w.link,
      url_title: openIn,
      priority: level === 'Ok' || !open ? '-1' : level === 'Critical' ? '1' : '0',
    });
    if (p.token) form.set('token', p.token);
    if (p.chat_id) form.set('user', p.chat_id);
    return http(
      p.url || 'https://api.pushover.net/1/messages.json',
      { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form.toString() },
      secrets,
    );
  },
  Telegram: async ({ w, p, secrets, levelSaid, openIn, json }) => {
    if (!p.token) throw new DeliveryError('Telegram needs a bot token');
    if (!p.chat_id) throw new DeliveryError('Telegram needs a chat id');
    const base = (p.url || 'https://api.telegram.org').replace(/(?<!\/)\/+$/, '');
    return http(
      `${base}/bot${p.token}/sendMessage`,
      json({
        chat_id: p.chat_id,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
        text: `<b>${esc(levelSaid)}</b> · ${esc(w.title)}${w.body ? `\n${esc(w.body)}` : ''}\n<a href="${escAttr(w.link)}">${esc(openIn)}</a>`,
      }),
      secrets,
    );
  },
  Gotify: async ({ w, p, secrets, level, head, open }) => {
    if (!p.token) throw new DeliveryError('Gotify needs an app token');
    const url = /\/message\/?$/.test(p.url) ? p.url : `${p.url.replace(/(?<!\/)\/+$/, '')}/message`;
    return http(
      url,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'X-Gotify-Key': p.token },
        body: JSON.stringify({
          title: head,
          message: `${w.body ? `${w.body}\n\n` : ''}${w.link}`,
          priority: !open ? 2 : level === 'Critical' ? 8 : level === 'Warning' ? 5 : 2,
          extras: { 'client::display': { contentType: 'text/plain' }, 'client::notification': { click: { url: w.link } } },
        }),
      },
      secrets,
    );
  },
  Teams: async ({ alert, w, p, secrets, levelSaid, openIn, json }) => {
    return http(
      p.url,
      json({
        type: 'message',
        attachments: [
          {
            contentType: 'application/vnd.microsoft.card.adaptive',
            contentUrl: null,
            content: {
              $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
              type: 'AdaptiveCard',
              version: '1.4',
              msteams: { width: 'Full' },
              body: [
                {
                  type: 'TextBlock',
                  text: levelSaid,
                  size: 'Small',
                  weight: 'Bolder',
                  color: w.level === 'Critical' ? 'Attention' : w.level === 'Warning' ? 'Warning' : 'Default',
                  isSubtle: w.level === 'Resolved' || w.level === 'Ok',
                },
                { type: 'TextBlock', text: w.title, size: 'Medium', weight: 'Bolder', wrap: true },
                ...(w.body ? [{ type: 'TextBlock', text: w.body, wrap: true, isSubtle: true }] : []),
                {
                  type: 'FactSet',
                  facts: [
                    { title: 'Type', value: alert.type },
                    ...(alert.target_name ? [{ title: alert.target.type, value: alert.target_name }] : []),
                    { title: 'When', value: new Date(alert.resolved_ts ?? alert.ts).toISOString() },
                  ],
                },
              ],
              actions: [{ type: 'Action.OpenUrl', title: openIn, url: w.link }],
            },
          },
        ],
      }),
      secrets,
    );
  },
  Matrix: async ({ alert, w, p, secrets, levelSaid, openIn, head }) => {
    if (!p.token) throw new DeliveryError('Matrix needs an access token');
    if (!p.chat_id) throw new DeliveryError('Matrix needs a room id');
    const base = (p.url || 'https://matrix.org').replace(/(?<!\/)\/+$/, '');
    const txn = `vigil-${alert.id}-${Date.now()}`;
    return http(
      `${base}/_matrix/client/v3/rooms/${encodeURIComponent(p.chat_id)}/send/m.room.message/${encodeURIComponent(txn)}`,
      {
        method: 'PUT',
        headers: { 'content-type': 'application/json', Authorization: `Bearer ${p.token}` },
        body: JSON.stringify({
          msgtype: 'm.text',
          body: `${head}${w.body ? `\n${w.body}` : ''}\n${w.link}`,
          format: 'org.matrix.custom.html',
          formatted_body: `<strong>${esc(levelSaid)}</strong>: ${esc(w.title)}${w.body ? `<br>${esc(w.body)}` : ''}<br><a href="${escAttr(w.link)}">${esc(openIn)}</a>`,
        }),
      },
      secrets,
    );
  },
  Email: async ({ w, p, raw, secrets, levelSaid, openIn, text }) => {
    if (!p.smtp_host) throw new DeliveryError('Email needs an SMTP host');
    const to = p.email.split(/[,;\s]+/).filter(Boolean);
    if (!to.length) throw new DeliveryError('Email needs at least one recipient');
    const port = raw.smtp_port || 587;
    const tls = raw.smtp_tls;
    // the SMTP host under the same rule as every request Core makes for an alerter, and the
    // connection goes to the address that was checked (TLS still checks the certificate against the name)
    let target: { address: string };
    try {
      target = await guardHost(p.smtp_host.replace(/^\[|\]$/g, ''));
    } catch (e) {
      const code = (e as { code?: string }).code;
      if (!code)
        throw Object.assign(new DeliveryError(redact(`${p.smtp_host} is ${(e as Error).message}: Vigil sends nothing there`, secrets)), {
          refused: true,
        });
      throw new DeliveryError(redact(`SMTP ${p.smtp_host}:${port}: the name is not in DNS (${code})`, secrets));
    }
    const transport = nodemailer.createTransport({
      host: target.address,
      servername: isIP(p.smtp_host.replace(/^\[|\]$/g, '')) ? undefined : p.smtp_host,
      port,
      secure: tls && port === 465,
      requireTLS: tls && port !== 465,
      ignoreTLS: !tls,
      auth: p.smtp_user ? { user: p.smtp_user, pass: p.smtp_password } : undefined,
      connectionTimeout: TIMEOUT,
      greetingTimeout: TIMEOUT,
      socketTimeout: TIMEOUT,
    });
    try {
      await transport.sendMail({
        from: p.smtp_from || p.smtp_user || `vigil@${p.smtp_host}`,
        to,
        subject: `[${levelSaid}] ${w.title}`,
        text: `${text}\n\n${w.link}\n`,
        html: `<p style="margin:0 0 4px;font:600 12px system-ui;letter-spacing:.04em;text-transform:uppercase;opacity:.7">${esc(levelSaid)}</p><p style="margin:0 0 8px;font:600 16px system-ui">${esc(w.title)}</p>${w.body ? `<p style="margin:0 0 12px;font:14px system-ui;opacity:.8">${esc(w.body)}</p>` : ''}<p style="margin:0;font:14px system-ui"><a href="${escAttr(w.link)}">${esc(openIn)}</a></p>`,
      });
    } catch (e) {
      throw new DeliveryError(redact(`SMTP ${p.smtp_host}:${port}: ${(e as Error).message}`, secrets));
    } finally {
      transport.close();
    }
    return 250;
  },
};

/** A text cut at a word so that it takes at most `max` of what `size` counts (escapes, bytes). */
function fit(text: string, max: number, size: (s: string) => number = (s) => s.length): string {
  let out = clipWords(text, max);
  for (let n = max; size(out) > max && n > 1; out = clipWords(text, n)) n = Math.min(n - 1, Math.floor((n * max) / size(out)));
  return out;
}
const escaped = (s: string) => esc(s).length;
/**
 * The most of a title and a body each service takes, with room for what stands around them: past its limit Slack (3000
 * characters a block), Telegram (4096), Pushover (1024), Google Chat and Teams (their messages' sizes) refuse the whole
 * message, and ntfy (4096 bytes) turns it into a file. Not listed: no limit an alert comes near, or its sender cuts.
 */
const FITS: Partial<
  Record<NotificationChannel['config']['endpoint']['type'], { title: number; body: number; size?: (s: string) => number }>
> = {
  Slack: { title: 600, body: 2300, size: escaped },
  Telegram: { title: 600, body: 3200 },
  Pushover: { title: 250, body: 770 },
  Ntfy: { title: 250, body: 3000, size: (s) => Buffer.byteLength(s) },
  GoogleChat: { title: 600, body: 3200 },
  Teams: { title: 600, body: 8000, size: (s) => Buffer.byteLength(JSON.stringify(s)) },
  Matrix: { title: 600, body: 8000, size: escaped },
};

async function sendToNotificationChannel(a: NotificationChannel, alert: Alert): Promise<number | undefined> {
  // Use is asked of whoever saved the alerter last (a name they may not use stays as written: the send then fails)
  // (an alerter tried before it is saved has nobody behind it yet: whoever tries it is the one asked, at its save)
  const ip = new Interpolator(false, [], { runner: a.info ? runnerFor(a) : undefined });
  const raw = a.config.endpoint.params;
  const p = {
    url: ip.text(raw.url).trim(),
    token: ip.text(raw.token).trim(),
    chat_id: ip.text(raw.chat_id).trim(),
    email: ip.text(raw.email).trim(),
    smtp_host: ip.text(raw.smtp_host).trim(),
    smtp_user: ip.text(raw.smtp_user),
    smtp_password: ip.text(raw.smtp_password),
    smtp_from: ip.text(raw.smtp_from).trim(),
    secret: ip.text(raw.secret ?? ''),
  };
  // the URL itself is a credential for Slack, Discord, Teams; the token is for Telegram, Gotify, Matrix, Pushover
  const secrets = ip.redactList(
    [p.token, p.smtp_password, p.secret, ...(p.url ? [p.url, p.url.replace(/^https?:\/\/[^/]+/, '')] : [])].filter((s) => s.length > 6),
  );
  const lang = alerterLanguage(a);
  const w = describe(alert, lang);
  const fits = FITS[a.config.endpoint.type];
  if (fits) {
    w.title = fit(w.title, fits.title, fits.size);
    w.body = fit(w.body, fits.body, fits.size);
  }
  // the words people read: the level and the link's label in the alerter's language (w.level stays the code). i18n-dynamic: alert.level.
  const levelSaid = coreText(`alert.level.${w.level}`, {}, lang);
  const openIn = coreText('alert.openIn', { title: core.config.title }, lang);
  const level = alert.level;
  const text = [w.title, w.body].filter(Boolean).join('\n');
  const head = `${levelSaid}: ${w.title}`;
  const json = (body: unknown) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const open = !alert.resolved || EVENT_ALERT_TYPES.has(alert.type);
  const send = SENDERS[a.config.endpoint.type];
  if (!send) throw new DeliveryError(`Unknown endpoint type ${a.config.endpoint.type}`);
  return send({ a, alert, w, p, raw, secrets, lang, levelSaid, openIn, level, text, head, open, json });
}

// ---------------------------------------------------------------- servers
const buffer = new Set<string>();
/** The alert buffer: a server alert opens only on the second check in a row. */
function readyToOpen(k: string) {
  if (buffer.has(k)) {
    buffer.delete(k);
    return true;
  }
  buffer.add(k);
  return false;
}
const HYSTERESIS = 5;

function health(v: number, warn: number, crit: number): { level: SeverityLevel; close: boolean } {
  if (v >= crit) return { level: 'Critical', close: false };
  if (v >= warn) return { level: 'Warning', close: false };
  return { level: 'Ok', close: v < warn - HYSTERESIS };
}

/** One metric's alert: open (after two checks), escalate, refresh, or resolve below the hysteresis band. */
function metric(
  s: Resource<'Server'>,
  type: AlertType,
  key: string,
  h: { level: SeverityLevel; close: boolean },
  send: boolean,
  data: Data,
) {
  const target: Target = { type: 'Server', id: s.id };
  const bk = `${s.id}:${type}:${key}`;
  const open = openRows(target, type, key)[0];
  if (h.level !== 'Ok') {
    if (!send) {
      if (open) resolveAlert(target, type, key, { send: false, data });
      buffer.delete(bk);
      return;
    }
    if (!open) {
      if (readyToOpen(bk)) raiseAlert(target, type, h.level, data, { key });
      return;
    }
    // an open alert keeps its highest level: no flapping between Warning and Critical
    const lv = compareSeverity(h.level, open.level) > 0 ? h.level : open.level;
    raiseAlert(target, type, lv, data, { key });
    return;
  }
  buffer.delete(bk);
  if (open && h.close) resolveAlert(target, type, key, { send, data });
}

function serverBase(s: Resource<'Server'>): Data {
  return { id: s.id, name: s.name, region: s.config.region || undefined };
}

function checkResources(s: Resource<'Server'>, snap: ServerSnapshot) {
  const st = snap.stats;
  // no longer measured: what was open closes quietly, rather than stand for a reading nobody takes
  if (!s.config.collect_stats)
    for (const type of ['ServerCpu', 'ServerMem', 'ServerDisk'] as const)
      resolveAlert({ type: 'Server', id: s.id }, type, undefined, { send: false });
  if (!st || !s.config.enabled) return;
  const c = s.config;
  metric(s, 'ServerCpu', '', health(st.cpu_perc, c.cpu_warn_at, c.cpu_critical_at), c.alert_cpu, {
    ...serverBase(s),
    percentage: st.cpu_perc,
    warning: c.cpu_warn_at,
    critical: c.cpu_critical_at,
  });
  if (st.mem_total_gb > 0) {
    const mp = (st.mem_used_gb / st.mem_total_gb) * 100;
    metric(s, 'ServerMem', '', health(mp, c.memory_warn_at, c.memory_critical_at), c.alert_memory, {
      ...serverBase(s),
      percentage: mp,
      used_gb: st.mem_used_gb,
      total_gb: st.mem_total_gb,
      warning: c.memory_warn_at,
      critical: c.memory_critical_at,
    });
  }
  const seen = new Set<string>();
  for (const d of st.disks) {
    if (!d.total_gb || c.skip_mounts.includes(d.mount)) continue;
    seen.add(d.mount);
    const dp = (d.used_gb / d.total_gb) * 100;
    metric(s, 'ServerDisk', d.mount, health(dp, c.disk_warn_at, c.disk_critical_at), c.alert_disk, {
      ...serverBase(s),
      path: d.mount,
      percentage: dp,
      used_gb: d.used_gb,
      total_gb: d.total_gb,
      warning: c.disk_warn_at,
      critical: c.disk_critical_at,
    });
  }
  // disks no longer reported close their alerts
  for (const r of openRows({ type: 'Server', id: s.id }, 'ServerDisk')) {
    const path = String(json<Data>(r.data, {}).path ?? '');
    if (!seen.has(path)) resolveAlert({ type: 'Server', id: s.id }, 'ServerDisk', path, { send: c.alert_disk });
  }
}

/** Reachability and versions, for every server (the monitor's hooks only see connected ones). */
function checkServers() {
  const grace = Math.max(15_000, core.config.monitoring_interval_s * 3000);
  for (const s of allResources('Server')) {
    const target: Target = { type: 'Server', id: s.id };
    const ku = `${s.id}:ServerUnreachable:`;
    const kv = `${s.id}:ServerVersionMismatch:`;
    if (!s.config.enabled) {
      resolveAlert(target, 'ServerUnreachable', undefined, { send: s.config.alert_unreachable });
      resolveAlert(target, 'ServerVersionMismatch', undefined, { send: s.config.alert_version });
      buffer.delete(ku);
      buffer.delete(kv);
      continue;
    }
    const connected = isConnected(s.id);
    if (!connected) {
      if (Date.now() - Math.max(core.started_at, s.created_at) < grace) continue;
      const open = openRows(target, 'ServerUnreachable')[0];
      const data = { ...serverBase(s), err: connectionError(s.id) ?? null };
      if (!s.config.alert_unreachable) {
        if (open) resolveAlert(target, 'ServerUnreachable', undefined, { send: false });
      } else if (open || readyToOpen(ku)) raiseAlert(target, 'ServerUnreachable', 'Critical', data);
      resolveAlert(target, 'ServerVersionMismatch', undefined, { send: s.config.alert_version });
      buffer.delete(kv);
      continue;
    }
    buffer.delete(ku);
    resolveAlert(target, 'ServerUnreachable', undefined, { send: s.config.alert_unreachable });
    const version = connection(s.id)?.version;
    if (version && version !== core.config.version) {
      const open = openRows(target, 'ServerVersionMismatch')[0];
      if (!s.config.alert_version) {
        if (open) resolveAlert(target, 'ServerVersionMismatch', undefined, { send: false });
      } else if (open || readyToOpen(kv))
        raiseAlert(target, 'ServerVersionMismatch', 'Warning', {
          ...serverBase(s),
          server_version: version,
          core_version: core.config.version,
        });
    } else {
      buffer.delete(kv);
      resolveAlert(target, 'ServerVersionMismatch', undefined, { send: s.config.alert_version });
    }
  }
}

// ---------------------------------------------------------------- containers, apps
const lastState = new Map<string, string>();

function placeOf(r: Resource<'App'>): Data {
  const server = r.config.server_id ? findResource('Server', r.config.server_id) : undefined;
  const swarm = r.config.swarm_id ? findResource('Swarm', r.config.swarm_id) : undefined;
  return { server_id: server?.id, server_name: server?.name, swarm_id: swarm?.id, swarm_name: swarm?.name };
}

/** An app's state moved: AppStateChange (never via Unknown or a deploy). */
function trackState(type: 'App', r: Resource<'App'>) {
  const k = `${type}:${r.id}`;
  const st = stateOf(r as Resource);
  if (st === 'Deploying' || busyFor({ type, id: r.id }).deploying) return;
  const prev = lastState.get(k);
  lastState.set(k, st);
  if (!prev || prev === st || prev === 'Unknown' || st === 'Unknown') return;
  if (!r.config.alerts_on) return;
  const level: SeverityLevel = st === 'Running' ? 'Ok' : 'Warning';
  raiseAlert({ type, id: r.id }, 'AppStateChange', level, { id: r.id, name: r.name, ...placeOf(r), from: prev, to: st });
}

function onContainers(server_id: string, before: ContainerListItem[], after: ContainerListItem[]) {
  const apps = allResources('App').filter((s) => appServerId(s) === server_id);
  // Vigil: each app service's container, when the list had a before to compare with
  if (before.length) {
    const was = new Map(before.map((c) => [c.name, c]));
    for (const s of apps) {
      if (!s.config.alerts_on || busyFor({ type: 'App', id: s.id }).deploying) continue;
      const project = projectName(s);
      for (const c of after) {
        if (c.project !== project || !c.service || s.config.untracked_services.includes(c.service)) continue;
        const b = was.get(c.name);
        if (!b || b.state === c.state) continue;
        raiseAlert({ type: 'App', id: s.id }, 'ContainerStateChange', c.state === 'running' ? 'Ok' : 'Warning', {
          id: s.id,
          name: s.name,
          ...placeOf(s),
          service: c.service,
          container: c.name,
          from: b.state,
          to: c.state,
        });
      }
    }
  }
  for (const s of apps) trackState('App', s);
}

// ---------------------------------------------------------------- updates, image updates, auto updates
const seenDone = new Set<string>();
const autoStart = new Map<string, { images: string[] }>();
/** the image updates already said, kept in the store: a restart does not say them again */
let imageAlerted: Set<string> | undefined;
const IMAGE_ALERTED = 'image_updates_alerted';

function remember(set: Set<string>, id: string) {
  set.add(id);
  if (set.size > 2000) for (const x of [...set].slice(0, 1000)) set.delete(x);
}

const parentOf = (u: Run) => json<{ parent?: string }>(u.other_data ?? '', {}).parent;
const failedStep = (u: Run) => {
  const cut = interruptedLog(u);
  if (cut) return cut.stderr;
  const l = u.logs.find((x) => !x.success);
  if (!l) return undefined;
  // its last line whole (up to 1000, at a word): the alert says it in plain words and keeps this as its detail
  // its error's message when it ends in a stack trace (never the trace's last line)
  const last = clipWords(errorLine(l.stderr) ?? errorLine(l.stdout), 1000);
  // a thrown error is its own words (its step is called "Error": never "Error failed: …")
  if (l.stage === 'Error') return last || 'It failed';
  return `${l.stage} failed${last ? `: ${last}` : ''}`;
};

function onUpdate(u: Run) {
  if (u.status !== 'Complete') {
    // auto updates: what the update brings, taken before the deploy clears it. The pollers mark their deploys (they run
    // as the resource's last saver, who need not be System); an unmarked System deploy counts too, as before
    const parent = parentOf(u);
    if ((parent === AUTO_UPDATE || (u.operator === 'System' && !parent)) && !autoStart.has(u.id)) {
      if (u.operation === 'DeployApp' && u.target.type === 'App') {
        const s = findResource('App', u.target.id);
        const info = s?.info as (AppInfo & { services_with_update?: string[] }) | undefined;
        if (s?.config.auto_update && info?.services_with_update?.length) {
          const images = info.services_with_update.map((svc) => info.deployed_services?.find((x) => x.service_name === svc)?.image ?? svc);
          autoStart.set(u.id, { images });
        }
      }
    }
    return;
  }
  if (seenDone.has(u.id)) return;
  remember(seenDone, u.id);
  const auto = autoStart.get(u.id);
  autoStart.delete(u.id);
  const t = u.target;
  // a run someone cancelled is not a failure: no failure alert
  if (u.cancelled) return;
  if (!u.success) {
    const error = failedStep(u);
    if (u.operation === 'RunBuild' && t.type === 'Build')
      raiseAlert(t, 'BuildFailed', 'Warning', {
        version: u.version,
        run_id: u.id,
        error,
        ...(interruptedLog(u) ? { error_said: { code: interruptedLog(u)!.code } } : {}),
      });
    else if (u.operation === 'RunWorkflow' && t.type === 'Workflow') {
      // the run's last word in Core's own code, so the alert says it in the reader's language
      const coded = [...u.logs].reverse().find((l) => !l.success && l.code);
      const last = coded
        ? { error: coded.stderr || error, error_said: { code: coded.code, ...(coded.params ? { params: coded.params } : {}) } }
        : { error };
      if (findResource('Workflow', t.id)?.config.alert_on_failure !== false)
        raiseAlert(t, 'WorkflowFailed', 'Warning', { run_id: u.id, ...last });
    }
    return;
  }
  if (auto && u.operation === 'DeployApp' && t.type === 'App') {
    const s = findResource('App', t.id);
    if (s) raiseAlert(t, 'AppAutoUpdated', 'Ok', { ...placeOf(s), images: auto.images, run_id: u.id });
  }
}

/**
 * update_available turning true on an app (and not auto updating, or auto updating only during windows it is outside of
 * now): one alert per service until it clears.
 */
function onResourceInfo(type: ResourceType, id: string, info: Record<string, unknown>) {
  if (type === 'App') {
    const s = findResource('App', id);
    if (!s) return;
    const services = (info.services_with_update as string[] | undefined) ?? [];
    const prefix = `App:${id}:`;
    const said = (imageAlerted ??= new Set(core.db.kvGet<string[]>(IMAGE_ALERTED) ?? []));
    const keep = () => core.db.kvSet(IMAGE_ALERTED, [...said]);
    const over = [...said].filter(
      (k) => k.startsWith(prefix) && (!info.update_available || !services.includes(k.slice(prefix.length).split('|')[0]!)),
    );
    for (const k of over) said.delete(k);
    if (over.length) keep();
    if (!info.update_available || !services.length) return;
    // follow_tags: a newer tag Vigil cannot set itself is alerted even when the app updates itself (it never will)
    const tags = (info.tag_updates as { service: string; from: string; to: string; apply?: string; why?: string }[] | undefined) ?? [];
    const deployed = (s.info as AppInfo).deployed_services ?? [];
    // an auto update held for its next window is news now: said, as for an app that does not update itself
    const waits = s.config.auto_update && updateWaitsForWindow(s.config.auto_update_windows, new Date(), core.config.timezone);
    for (const svc of services) {
      const t = tags.find((x) => x.service === svc);
      if (s.config.auto_update && !waits && !(t && !t.apply)) continue;
      // a tag that moves on again is news again
      const k = `${prefix}${svc}|${t?.to ?? ''}`;
      if (said.has(k)) continue;
      said.add(k);
      keep();
      raiseAlert({ type: 'App', id }, 'AppImageUpdateAvailable', 'Ok', {
        ...placeOf(s),
        service: svc,
        image: deployed.find((x) => x.service_name === svc)?.image ?? '',
        ...(t ? { from_tag: t.from, to_tag: t.to, manual: t.apply ? undefined : t.why } : {}),
        ...(waits && !(t && !t.apply) ? { window: true } : {}),
      });
    }
  }
}

// ---------------------------------------------------------------- reads, writes, executions
interface AlertQuery {
  resolved?: boolean;
  level?: string | string[];
  type?: string | string[];
  types?: string[];
  target?: { type: string; id?: string };
  target_type?: string;
  target_id?: string;
  'target.type'?: string;
  'target.id'?: string;
  'data.type'?: string;
  since?: number;
}

interface AlertListParams {
  query?: AlertQuery;
  page?: number;
  limit?: number;
  before?: number;
  before_id?: string;
}

type AlertAudience = Pick<AlertRow, 'type' | 'target_type' | 'target_id' | 'data'>;

function canReadTarget(user: User, type: string, id: string) {
  return user.admin || user.super_admin || type === 'System' || can(user, { type: type as ResourceType, id }, 'View');
}

/** Targets repeat across a page. An alert's own audience can differ on every row. */
function visibleTo(user: User) {
  const targets = new Map<string, boolean>();
  return (r: AlertAudience) => {
    const key = `${r.target_type}:${r.target_id}`;
    if (!targets.has(key)) targets.set(key, canReadTarget(user, r.target_type, r.target_id));
    if (!targets.get(key)) return false;
    return !hasAlertAudience(r.type) || alertAudienceAllows(user, r.type, json<Data>(r.data, {}));
  };
}

/** Count in the reader's calendar days, including the short and long days around a clock change.
 * The table's pagination and history filters never constrain this window. */
function alertPeriod(bounds: number[], visible: (r: AlertAudience) => boolean) {
  if (
    !Array.isArray(bounds) ||
    bounds.length < 2 ||
    bounds.length > 32 ||
    bounds.some((t, i) => !Number.isSafeInteger(t) || (i > 0 && t <= bounds[i - 1]!))
  )
    throw new HttpError(400, { code: 'err.alerts.dayBounds' });
  const days = new Array<number>(bounds.length - 1).fill(0);
  const targets = new Map<string, { type: ResourceType; id: string; count: number }>();
  const rows = core.db.iterate<AlertAudience & { ts: number }>(
    'SELECT ts, type, target_type, target_id, data FROM alerts WHERE ts >= ? AND ts < ? ORDER BY ts',
    bounds[0],
    bounds.at(-1),
  );
  let day = 0;
  for (const r of rows) {
    if (!visible(r)) continue;
    while (r.ts >= bounds[day + 1]!) day++;
    days[day]!++;
    if (r.target_type === 'System') continue;
    const key = `${r.target_type}:${r.target_id}`;
    const item = targets.get(key) ?? { type: r.target_type as ResourceType, id: r.target_id, count: 0 };
    item.count++;
    targets.set(key, item);
  }
  const top = [...targets.values()]
    .filter((r) => r.count >= 2)
    .sort((a, b) => b.count - a.count || a.type.localeCompare(b.type) || a.id.localeCompare(b.id))
    .slice(0, 5)
    .map((r) => ({ ...r, name: resourceName(r.type, r.id) ?? r.id }));
  return { days, top };
}

function countAlerts(user: User, bounds?: number[]) {
  const visible = visibleTo(user);
  const counts = { open: 0, critical: 0, warning: 0, ok: 0 };
  const open = core.db.iterate<AlertAudience & { level: string }>(
    'SELECT type, target_type, target_id, data, level FROM alerts WHERE resolved = 0',
  );
  for (const r of open) {
    if (!visible(r)) continue;
    counts.open++;
    if (r.level === 'Critical') counts.critical++;
    else if (r.level === 'Warning') counts.warning++;
    else if (r.level === 'Ok') counts.ok++;
  }
  return { ...counts, ...(bounds === undefined ? {} : { period: alertPeriod(bounds, visible) }) };
}

function listAlerts(user: User, p: AlertListParams) {
  const q = p.query ?? {};
  const where: string[] = [];
  const args: unknown[] = [];
  if (typeof q.resolved === 'boolean') {
    where.push('resolved = ?');
    args.push(q.resolved ? 1 : 0);
  }
  const inList = (col: string, v: string | string[] | undefined) => {
    const xs = (Array.isArray(v) ? v : v ? [v] : []).filter(Boolean);
    if (!xs.length) return;
    where.push(`${col} IN (${xs.map(() => '?').join(',')})`);
    args.push(...xs);
  };
  inList('level', q.level);
  inList('type', q.types ?? q.type ?? q['data.type']);
  const tt = q.target?.type ?? q.target_type ?? q['target.type'];
  const ti = q.target?.id ?? q.target_id ?? q['target.id'];
  if (tt) {
    where.push('target_type = ?');
    args.push(tt);
  }
  if (ti) {
    where.push('target_id = ?');
    args.push(ti);
  }
  if (q.since) {
    where.push('ts >= ?');
    args.push(q.since);
  }
  if (p.before != null) {
    where.push(p.before_id ? '(ts, id) < (?, ?)' : 'ts < ?');
    args.push(p.before);
    if (p.before_id) args.push(p.before_id);
  }
  const limit = Math.max(1, Math.min(p.limit ?? 100, 500));
  const skip = Math.max(0, p.page ?? 0) * limit;
  const visible = visibleTo(user);
  const out: AlertResult[] = [];
  let seen = 0;
  const rows = core.db.iterate<AlertRow>(
    `SELECT * FROM alerts ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY ts DESC, id DESC`,
    ...args,
  );
  for (const r of rows) {
    if (!visible(r) || seen++ < skip) continue;
    out.push(present(rowToAlert(r)));
    if (out.length >= limit) break;
  }
  return out;
}

function checkedAlertRow(id: string, user: User) {
  const r = core.db.get<AlertRow>('SELECT * FROM alerts WHERE id = ?', id);
  if (!r) throw new HttpError(404, { code: 'err.alerts.noSuchAlert' });
  if (!visibleTo(user)(r)) throw new HttpError(403, { code: 'err.alerts.notYoursToRead' });
  return r;
}

function getAlertChecked(id: string, user: User) {
  return present(rowToAlert(checkedAlertRow(id, user)));
}

function alertDeliveries(id: string, user: User) {
  checkedAlertRow(id, user);
  const visible = new Map<string, boolean>();
  const rows = core.db.all<DeliveryRow & { channel_id: string; channel_name: string }>(
    `SELECT d.id, d.alerter_id AS channel_id, r.name AS channel_name, d.ts, d.ok, d.status, d.error, d.ms, d.data
     FROM alert_deliveries d JOIN resources r ON r.type = 'NotificationChannel' AND r.id = d.alerter_id
     WHERE d.alert_id = ? ORDER BY d.ts DESC, d.rowid DESC`,
    id,
  );
  return rows
    .filter(({ channel_id }) => {
      if (!visible.has(channel_id)) visible.set(channel_id, can(user, { type: 'NotificationChannel', id: channel_id }, 'View'));
      return visible.get(channel_id);
    })
    .map((r) => ({
      ...deliverySummary(r),
      channel_id: r.channel_id,
      channel_name: r.channel_name,
      resolved: json<Partial<DeliveryDetails>>(r.data, {}).resolved,
    }));
}

/**
 * An alert as the API answers it: with its words (title, body) and its link, the same ones the endpoints get. An alert
 * is kept as its type and data (its code and values), never as text: `title` and `body` are the English (API clients,
 * the CLI, MCP), and `words` has them in every language Vigil speaks, so the UI shows the reader's (and switches with it).
 */
function present(a: Alert): AlertResult {
  const w = describe(a);
  const words = Object.fromEntries(
    LOCALES.map((l) => {
      const x = l === 'en' ? w : describe(a, l);
      return [l, { title: x.title, ...(x.body ? { body: x.body } : {}), ...(x.detail ? { detail: x.detail } : {}) }];
    }),
  ) as AlertWords;
  return { ...a, title: w.title, body: w.body || undefined, detail: w.detail, link: w.link, words };
}

const alerterParam = (p: { channel?: string }) => getResource('NotificationChannel', String(p.channel ?? ''));

export function registerAlerts() {
  core.db.sql.exec(`
    CREATE INDEX IF NOT EXISTS alerts_time ON alerts(ts DESC, id DESC);
    CREATE TABLE IF NOT EXISTS alert_deliveries (
      id TEXT PRIMARY KEY, alerter_id TEXT NOT NULL, alert_id TEXT NOT NULL, ts INTEGER NOT NULL, ok INTEGER NOT NULL,
      status INTEGER, error TEXT, ms INTEGER NOT NULL DEFAULT 0, data TEXT NOT NULL DEFAULT '{}'
    );
    CREATE INDEX IF NOT EXISTS alert_deliveries_alerter ON alert_deliveries(alerter_id, ts DESC);
    CREATE INDEX IF NOT EXISTS alert_deliveries_alert ON alert_deliveries(alert_id, ts DESC);
    CREATE TABLE IF NOT EXISTS alert_held (alert_id TEXT NOT NULL, alerter_id TEXT NOT NULL, ts INTEGER NOT NULL, PRIMARY KEY (alert_id, alerter_id));
    -- what is being sent now (what: the level it opened at, or 'resolved'): a Core that stopped in the middle goes on
    CREATE TABLE IF NOT EXISTS alert_sending (
      alert_id TEXT NOT NULL, alerter_id TEXT NOT NULL, what TEXT NOT NULL, ts INTEGER NOT NULL, PRIMARY KEY (alert_id, alerter_id, what)
    );
  `);

  // an endpoint gets alerts about everything it is set up for and has secrets filled in, so only admins
  // make an alerter or change where it sends; others with Manage may change what it listens for
  onSave('NotificationChannel', (next, prev, user) => {
    // its alert types are names Vigil raises: one it does not know (a typo, a type from another version) is refused by
    // name, not kept as a filter that never matches
    const unknown = (next.config.alert_types ?? []).filter((t) => !(ALERT_TYPES as readonly string[]).includes(t));
    if (unknown.length)
      throw new HttpError(400, { code: 'err.alerts.unknownAlertTypes', params: { n: unknown.length, types: unknown.join(', ') } });
    // a Custom alerter's body template must give JSON whatever an alert holds (quotes, backslashes, new lines, {{)
    const why = bodyTemplateProblem(next.config.endpoint.params.body_template ?? '');
    if (why) throw new HttpError(400, { code: 'err.alerts.theBodyTemplateCannotBeSaved', params: { why } });
    if (isAdmin(user)) return;
    if (!prev) throw new HttpError(403, { code: 'err.alerts.onlyAdminsCanCreateNotificationChannels' });
    if (JSON.stringify(next.config.endpoint) !== JSON.stringify(prev.config.endpoint))
      throw new HttpError(403, { code: 'err.alerts.onlyAdminsCanChangeWhereAn' });
  });
  defineResourceType('NotificationChannel', {
    state: (a) => (a.config.enabled ? 'Enabled' : 'Disabled'),
    listInfo: (a) => {
      const info = a.info;
      return {
        enabled: a.config.enabled,
        endpoint_type: a.config.endpoint.type,
        ...(a.config.endpoint.type === 'Browser' ? { browsers: browserCount(a.id) } : {}),
        alert_types: a.config.alert_types,
        alert_levels: a.config.alert_levels,
        resources: a.config.resources.length,
        skip_resources: a.config.skip_resources.length,
        maintenance: a.config.maintenance_windows.filter((w) => w.enabled).length,
        in_maintenance: alerterInMaintenance(a),
        last_delivery_ts: info.last_delivery_ts,
        last_delivery_ok: info.last_delivery_ok,
        last_delivery_error: info.last_delivery_error ?? undefined,
      };
    },
  });

  // ---- reads
  read('ListAlerts', (p: AlertListParams, ctx) => listAlerts(ctx.user, p), {
    summary:
      'Alerts, newest first. Filter by resolved, level, type or target in query. For the next page, send the last row’s ts as before and id as before_id. A timestamp alone excludes that entire millisecond. The default limit is 100 and the maximum is 500.',
  });
  read('GetAlert', (p: { id: string }, ctx) => getAlertChecked(p.id, ctx.user));
  read('ListAlertDeliveries', (p: { id: string }, ctx) => alertDeliveries(p.id, ctx.user));
  read('CountAlerts', (p: { day_bounds?: number[] }, ctx) => countAlerts(ctx.user, p.day_bounds ?? undefined), {
    summary:
      'Open alerts by level. Optional day_bounds are 2 to 32 increasing Unix millisecond timestamps. The period counts all visible alerts by opening time in each interval, including its start and excluding its end, with up to five resources that each had at least two alerts.',
  });
  read('ListAlertTypes', () => ALERT_TYPES);
  read('ListNotificationDeliveries', (p: { channel: string; limit?: number }, ctx) => {
    const a = alerterParam(p);
    require_(ctx.user, { type: 'NotificationChannel', id: a.id }, 'View');
    return core.db
      .all<DeliveryRow & { alert_id: string }>(
        'SELECT * FROM alert_deliveries WHERE alerter_id = ? ORDER BY ts DESC LIMIT ?',
        a.id,
        Math.max(1, Math.min(p.limit ?? 50, 200)),
      )
      .map((r) => ({
        ...deliverySummary(r),
        alert_id: r.alert_id,
        ...json<Partial<DeliveryDetails>>(r.data, {}),
      }));
  });

  // ---- writes
  write('CloseAlert', (p: { id: string }, ctx) => {
    const a = getAlertChecked(p.id, ctx.user);
    // admins, and whoever may write the target, close its alert
    if (
      !ctx.user.admin &&
      (a.target.type === 'System' || !can(ctx.user, { type: a.target.type as ResourceType, id: a.target.id }, 'Manage'))
    )
      throw new HttpError(403, { code: 'err.alerts.closingAnAlertNeedsAnAdmin' });
    if (a.resolved) return a;
    // a break-glass window's alert stays open as long as the window does: it ends with the window (End),
    // never by hand, so nobody acts without approval behind an alert that reads as over
    if (a.type === 'BreakGlass' && activeBreakGlass().some((b) => b.id === (a.data as { key?: string }).key))
      throw new HttpError(409, { code: 'err.alerts.breakGlassAlertEndsWithItsWindow' });
    // a request's alert is open while the request waits: it closes when it is decided, withdrawn or closes
    if (a.type === 'ApprovalRequested') throw new HttpError(409, { code: 'err.alerts.approvalAlertEndsWithItsRequest' });
    const now = Date.now();
    core.db.run(
      'UPDATE alerts SET resolved = 1, resolved_ts = ?, data = ? WHERE id = ?',
      now,
      JSON.stringify({ ...a.data, closed_by: ctx.user.username }),
      a.id,
    );
    // a channel in a window that never heard of it hears nothing of its end
    core.db.run('DELETE FROM alert_held WHERE alert_id = ?', a.id);
    const closed: Alert = { ...a, resolved: true, resolved_ts: now, data: { ...a.data, closed_by: ctx.user.username } };
    announce(closed);
    recordWrite('CloseAlert', a.target, ctx.user, `Closed ${a.type}: ${describe(a).title}`);
    return present(closed);
  });

  // ---- executions
  execute('TestNotificationChannel', async (p: { channel: string }, ctx) => {
    const a = alerterParam(p);
    if (!a.config.enabled) throw new Error(`${a.name} is turned off. Turn it on to test it.`);
    if (alerterInMaintenance(a)) throw new Error(`${a.name} is in a maintenance window, so nothing was sent. Test again after it ends.`);
    const now = Date.now();
    const alert: Alert = {
      id: newId(),
      ts: now,
      resolved: true,
      resolved_ts: now,
      level: 'Ok',
      target: { type: 'NotificationChannel', id: a.id },
      target_name: a.name,
      type: 'Test',
      data: { id: a.id, name: a.name },
    };
    const t0 = Date.now();
    // the alerter's own name: its endpoint type is an API word ("Custom" is what people know as a webhook)
    ctx.update.stage(`Send a test to ${a.name}`);
    try {
      const r = await sendRecorded(a, alert);
      ctx.update.out(`Sent in ${r.ms} ms${r.status ? ` (${r.status})` : ''}. It should be at the destination now.`);
      ctx.update.end(true);
    } catch (e) {
      ctx.update.err((e as Error).message);
      ctx.update.end(false);
      throw new Error(`The test did not arrive (${Date.now() - t0} ms)`);
    }
  });

  // the new-alerter flow tries an endpoint before it is saved: the same test alert, in the endpoint's own shape,
  // with nothing recorded. Only admins make or change where an alerter sends, so only they try one.
  write(
    'TestNotificationEndpoint',
    async (p: { endpoint: unknown; name?: string }, ctx) => {
      if (!isAdmin(ctx.user)) throw new HttpError(403, { code: 'err.alerts.onlyAdminsCanCreateNotificationChannels' });
      const parsed = NotificationChannelEndpointSchema.safeParse(p.endpoint ?? {});
      if (!parsed.success)
        throw new HttpError(400, {
          code: 'err.alerts.theEndpointIsNotValidMap',
          params: { map: parsed.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ') },
        });
      const why = bodyTemplateProblem(parsed.data.params.body_template ?? '');
      if (why) throw new HttpError(400, { code: 'err.alerts.theBodyTemplateCannotBeUsed', params: { why } });
      const name = (p.name ?? '').trim() || 'New alerter';
      const a = { id: '', name, config: NotificationChannelConfigSchema.parse({ endpoint: parsed.data }) } as NotificationChannel;
      const now = Date.now();
      const alert: Alert = {
        id: newId(),
        ts: now,
        resolved: true,
        resolved_ts: now,
        level: 'Ok',
        target: { type: 'NotificationChannel', id: '' },
        target_name: name,
        type: 'Test',
        data: { id: '', name },
      };
      const t0 = Date.now();
      try {
        const status = await sendToNotificationChannel(a, alert);
        const ms = Date.now() - t0;
        return { ok: true, ms, status, message: `Sent in ${ms} ms${status ? ` (${status})` : ''}. It should be at the destination now.` };
      } catch (e) {
        return { ok: false, ms: Date.now() - t0, status: (e as DeliveryError).status, message: (e as Error).message };
      }
    },
    { summary: 'Send a test alert to an endpoint that is not saved yet ({ endpoint: { type, params } }); nothing is recorded' },
  );

  type SendAlertParams = { level?: SeverityLevel; message: string; details?: string; channels?: string[]; record_only?: boolean };
  const customNotificationChannels = (p: SendAlertParams, level: SeverityLevel) => {
    const wanted = p.channels ?? [];
    return allResources('NotificationChannel').filter(
      (a) =>
        a.config.enabled &&
        (!wanted.length || wanted.includes(a.id) || wanted.includes(a.name)) &&
        matchesAlertFilters(a.config, 'Custom', level),
    );
  };
  const levelOf = (p: SendAlertParams): SeverityLevel =>
    SEVERITY_LEVELS.includes(p.level as SeverityLevel) ? (p.level as SeverityLevel) : 'Ok';
  execute(
    'SendAlert',
    async (p: SendAlertParams, ctx) => {
      const level = levelOf(p);
      const targets = customNotificationChannels(p, level).filter(
        (a) => ctx.user.admin || can(ctx.user, { type: 'NotificationChannel', id: a.id }, 'Operate'),
      );
      if (!targets.length) throw new HttpError(400, { code: 'err.alerts.noNotificationChannelToSendToIt' });
      const alert = raiseAlert(
        { type: 'System', id: '' },
        'Custom',
        level,
        { message: p.message, details: p.details ?? '', sent_by: ctx.user.username },
        { send: false },
      );
      if (!alert) throw new Error('The alert could not be recorded');
      ctx.update.push({
        stage: p.record_only ? 'Record alert' : 'Send alert',
        command: '',
        stdout: JSON.stringify(alertJson(alert), null, 2),
        stderr: '',
        success: true,
        start_ts: Date.now(),
        end_ts: Date.now(),
      });
      if (p.record_only) return;
      const results = await Promise.all(
        targets
          .filter((a) => !alerterInMaintenance(a))
          .map((a) =>
            sendRecorded(a, alert)
              .then(() => ({ a, error: '' }))
              .catch((e: Error) => ({ a, error: e.message })),
          ),
      );
      for (const r of results)
        ctx.update.push({
          stage: r.a.name,
          command: r.a.config.endpoint.type,
          stdout: r.error ? '' : 'Sent',
          stderr: r.error,
          success: !r.error,
          start_ts: Date.now(),
          end_ts: Date.now(),
        });
      const held = targets.filter((a) => alerterInMaintenance(a));
      if (held.length)
        ctx.update.push({
          stage: 'Maintenance',
          command: '',
          stdout: `Not sent to ${held.map((a) => a.name).join(', ')}: in a maintenance window.`,
          stderr: '',
          success: true,
          start_ts: Date.now(),
          end_ts: Date.now(),
        });
    },
    {
      // a SendAlert with nowhere to go (or nothing to say) is a 400, before any Update
      target: (p: SendAlertParams) => {
        if (!p.message?.trim()) throw new HttpError(400, { code: 'err.alerts.aMessageIsRequired' });
        if (!customNotificationChannels(p, levelOf(p)).length)
          throw new HttpError(400, { code: 'err.alerts.noNotificationChannelToSendToIt2' });
        return { type: 'System', id: '' };
      },
    },
  );

  registerWebhookReads();
}

export function startAlertMonitoring() {
  resumeSending();
  // ---- sources
  onPoll((s, snap) => checkResources(s, snap));
  onContainersChanged(onContainers);
  // a swarm app's state comes from its services (read from the manager on the poll, after the containers): its
  // AppStateChange follows the state event that read sends
  bus.on((e) => {
    if (e.type !== 'resource' || e.target.type !== 'App' || e.deleted || e.info || !e.state) return;
    const s = findResource('App', e.target.id);
    if (s?.config.swarm_id) trackState('App', s);
  });
  bus.on((e) => {
    if (e.type === 'run') onUpdate(e.run);
    else if (e.type === 'resource' && e.info && !e.deleted && e.target.type === 'App') onResourceInfo(e.target.type, e.target.id, e.info);
    else if (e.type === 'action_state' && e.target.type === 'App' && !e.busy.deploying) {
      // a deploy ended: take the state it left as the new "before", without an alert
      const r = findResource(e.target.type, e.target.id);
      if (r) {
        const st = stateOf(r as Resource);
        if (st !== 'Deploying') lastState.set(`${e.target.type}:${r.id}`, st);
      }
    } else if (e.type === 'resource' && e.deleted) {
      lastState.delete(`${e.target.type}:${e.target.id}`);
      // a deleted resource's open alerts close quietly
      for (const r of core.db.all<AlertRow>(
        'SELECT * FROM alerts WHERE resolved = 0 AND target_type = ? AND target_id = ?',
        e.target.type,
        e.target.id,
      )) {
        const data = { ...json<Data>(r.data, {}), closed_note: `${e.target.type} deleted` };
        core.db.run('UPDATE alerts SET resolved = 1, resolved_ts = ?, data = ? WHERE id = ?', Date.now(), JSON.stringify(data), r.id);
        core.db.run('DELETE FROM alert_held WHERE alert_id = ?', r.id);
        bus.emit({ type: 'alert', alert: { ...rowToAlert(r), resolved: true, resolved_ts: Date.now(), data } });
      }
    }
  });
  const tick = setInterval(
    () => {
      try {
        checkServers();
        flushHeld();
      } catch (e) {
        log.error('server alert check failed', e);
      }
    },
    Math.max(1, core.config.monitoring_interval_s) * 1000,
  );
  tick.unref();

  // retention: resolved alerts and deliveries older than keep_alerts_for_days
  const prune = () => {
    if (core.config.keep_alerts_for_days <= 0) return;
    const cutoff = Date.now() - core.config.keep_alerts_for_days * 86_400_000;
    try {
      // by when it ended; an open one keeps its deliveries, which say who is to hear that it ended
      core.db.run('DELETE FROM alerts WHERE resolved = 1 AND COALESCE(resolved_ts, ts) < ?', cutoff);
      core.db.run('DELETE FROM alert_deliveries WHERE ts < ? AND alert_id NOT IN (SELECT id FROM alerts)', cutoff);
    } catch (e) {
      log.error('alert retention failed', e);
    }
  };
  setTimeout(prune, 60_000).unref();
  setInterval(prune, 3_600_000).unref();
}
