/**
 * The audit log's calls (audit.ts holds the chain, audit-forward.ts the sinks).
 *
 *   ListAuditEvents {from?, to?, actions?, groups?, actor?, target?, outcome?, ip?, q?, before_seq?, after_seq?, limit≤500}
 *   GetAuditEvent {id}
 *   GetAuditSummary
 *   VerifyAuditChain {from_seq?, anchors?}      checks every hash, link and signed anchor; `anchors` are ones kept outside
 *   ExportAuditEvents {from, to, format}        an execution: a JSONL or CSV file with the anchors, itself audited
 *   GetAuditSettings / UpdateAuditSettings {keep_days}
 *   ListAuditSinks / CreateAuditSink / UpdateAuditSink / DeleteAuditSink / TestAuditSink {id}
 *
 * Who may: admins, all of it. A person who holds a role with the `audit.read` capability (an auditor) reads, verifies
 * and exports, and changes nothing. An
 * API key that is limited (below Manage, or reaching only some resources) reads none of it, whoever its person is.
 */
import { Hono } from 'hono';
import { clientIp } from '../server.ts';
import { getCookie } from 'hono/cookie';
import { createReadStream, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import type { AuditSinkKind, ResourceTarget, User } from '@vigil/shared';
import { AUDIT_ACTIONS, AUDIT_GROUPS } from '@vigil/shared';
import { execute, read, write } from '../api.ts';
import {
  audit,
  auditHead,
  auditKeepDays,
  exportAuditText,
  getAuditEvent,
  listAuditEvents,
  auditSummary,
  setAuditScrubber,
  verifyAuditChain,
  type AuditQuery,
} from '../audit.ts';
import {
  checkSinkAddress,
  resetSink,
  kickForwarding,
  sealSinkSecret,
  sendErrorWords,
  sinkOut,
  sinkRow,
  sinkRows,
  sinkStopped,
  testSink,
  type SinkConfig,
  type SinkRow,
} from '../audit-forward.ts';
import { core, keepPrivate } from '../core.ts';
import { newId } from '../db.ts';
import { isAdmin, requireAdmin } from '../permissions.ts';
import { everySecretValue } from '../secrets.ts';
import { recordWrite } from '../updates.ts';
import { HttpError, userFromApiKey, userFromSession } from '../users.ts';
import { limitedKey } from '../key-scope.ts';
import { hasCapability } from '../roles.ts';

const SYS: ResourceTarget = { type: 'System', id: '' };

/** Whether this person may read the audit log: an admin or an auditor (the `audit.read` capability), and never through a limited API key. */
function mayReadAudit(user: User): boolean {
  if (user.key_scope && (user.key_scope.access !== 'Manage' || limitedKey(user))) return false;
  return isAdmin(user) || hasCapability(user, 'audit.read');
}
function requireAuditRead(user: User) {
  if (user.key_scope && (user.key_scope.access !== 'Manage' || limitedKey(user)))
    throw new HttpError(403, { code: 'err.audit.aLimitedKeyReadsNoAuditLog', params: { name: user.key_scope.name } });
  if (!isAdmin(user) && !hasCapability(user, 'audit.read')) throw new HttpError(403, { code: 'err.audit.adminsAndAuditorsOnly' });
}

// ------------------------------------------------------------------ export files
const exportsDir = () => join(core.config.data_dir, 'audit-exports');
const EXPORT_NAME = /^audit-[0-9A-Za-z-]{8,80}\.(jsonl|csv)$/;
const EXPORT_KEPT_MS = 24 * 3_600_000;
/** An export's file is kept a day (Core's user's alone), then goes. */
export function sweepAuditExports(now = Date.now()) {
  const dir = exportsDir();
  if (!existsSync(dir)) return;
  for (const f of readdirSync(dir)) {
    try {
      if (statSync(join(dir, f)).mtimeMs < now - EXPORT_KEPT_MS) rmSync(join(dir, f), { force: true });
    } catch {
      // removed at the next sweep
    }
  }
}

/** GET /audit-export/<file>: the file an ExportAuditEvents run wrote, for an admin or auditor. */
export function auditRoutes() {
  const app = new Hono();
  app.get('/:name', (c) => {
    const key = c.req.header('x-api-key');
    const bearer = c.req.header('authorization')?.match(/^Bearer (.+)$/)?.[1];
    const ip = clientIp(c);
    const user = key
      ? userFromApiKey(key, c.req.header('x-api-secret'), ip)
      : userFromSession(bearer ?? getCookie(c, 'vigil_session'), { ip });
    if (!user) return c.json({ error: 'Sign in first' }, 401);
    // a page of another site cannot read the answer (no CORS), and a download is a GET: the cookie alone carries it
    if (!mayReadAudit(user)) return c.json({ error: 'The audit log is for admins and auditors' }, 403);
    const name = c.req.param('name');
    const file = join(exportsDir(), name);
    if (!EXPORT_NAME.test(name) || !existsSync(file)) return c.json({ error: 'No such export (an export is kept for a day)' }, 404);
    c.header('Content-Type', name.endsWith('.csv') ? 'text/csv; charset=utf-8' : 'application/x-ndjson; charset=utf-8');
    c.header('Content-Disposition', `attachment; filename="${name}"`);
    c.header('Cache-Control', 'no-store');
    c.header('Content-Length', String(statSync(file).size));
    return c.body(Readable.toWeb(createReadStream(file)) as ReadableStream);
  });
  return app;
}

/** The last moment a date can say (ECMA-262). */
const LAST_MOMENT = 8.64e15;
/** The time range of an export: from the beginning and until now unless said; one that is no range is refused before the run starts. */
function exportRange(p: { from?: number; to?: number }): { from: number; to: number } {
  const from = Number(p.from ?? 0);
  const to = Number(p.to || Date.now());
  if (!(from >= 0 && from <= to && to <= LAST_MOMENT)) throw new HttpError(400, { code: 'err.audit.thatIsNoTimeRange' });
  return { from, to };
}

// ------------------------------------------------------------------ sinks
interface SinkParams {
  id?: string;
  name?: string;
  kind?: AuditSinkKind;
  enabled?: boolean;
  host?: string;
  port?: number;
  ca?: string;
  url?: string;
  /** webhook: the signing secret; '' takes it away, left out keeps it */
  secret?: string;
  /** a new sink: send everything kept, not only what happens from now */
  from_start?: boolean;
}
const HOST = /^(\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?\.?)$/;

function cleanConfig(kind: AuditSinkKind, p: SinkParams, was: SinkConfig = {}): SinkConfig {
  if (kind === 'syslog') {
    const host = String(p.host ?? was.host ?? '').trim();
    if (!HOST.test(host)) throw new HttpError(400, { code: 'err.audit.giveTheSyslogHost' });
    const port = Number(p.port ?? was.port ?? 6514);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new HttpError(400, { code: 'err.audit.thePortIsANumber' });
    const ca = String(p.ca ?? was.ca ?? '').trim();
    if (ca && (!/-----BEGIN CERTIFICATE-----/.test(ca) || ca.length > 64 * 1024))
      throw new HttpError(400, { code: 'err.audit.theCaIsAPemCertificate' });
    return { host, port, ...(ca ? { ca } : {}) };
  }
  const raw = String(p.url ?? was.url ?? '').trim();
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new HttpError(400, { code: 'err.audit.giveTheWebhookAddress' });
  }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password)
    throw new HttpError(400, { code: 'err.audit.giveTheWebhookAddress' });
  return { url: url.href };
}
async function checkAddress(kind: AuditSinkKind, cfg: SinkConfig) {
  try {
    await checkSinkAddress(kind, cfg);
  } catch (e) {
    throw new HttpError(400, { code: 'err.audit.thatAddressIsRefused', params: { why: sendErrorWords(e) } });
  }
}
const sinkTarget = (r: { id: string; name: string }) => ({ type: 'AuditSink', id: r.id, name: r.name });
/** what the audit log says of a sink: where it sends, never its secret or its CA */
const sinkAddress = (kind: AuditSinkKind, cfg: SinkConfig) =>
  kind === 'syslog'
    ? `${cfg.host}:${cfg.port}`
    : (() => {
        const u = new URL(String(cfg.url));
        return `${u.protocol}//${u.host}`;
      })();

export function registerAudit() {
  core.db.sql.exec("CREATE INDEX IF NOT EXISTS audit_refused_time ON audit_events(ts) WHERE outcome = 'denied'");
  // the second net: no string in an event holds a secret value Core knows
  setAuditScrubber(everySecretValue);

  read(
    'ListAuditEvents',
    (p: AuditQuery, ctx) => {
      requireAuditRead(ctx.user);
      return listAuditEvents(p);
    },
    {
      summary:
        'Admins and auditors can filter events by from/to (ms), actions, groups, actor, target, outcome, ip and q. Use before_seq to page back or after_seq to follow newer matches. Each page lists up to 500 events newest first. Check has_more before advancing to head_seq.',
    },
  );
  read(
    'GetAuditSummary',
    (_p, ctx) => {
      requireAuditRead(ctx.user);
      return auditSummary();
    },
    {
      summary: 'Audit counts for the last 24 hours and the three most recent successful access changes. Admins and auditors only.',
    },
  );
  read('GetAuditEvent', (p: { id: string }, ctx) => {
    requireAuditRead(ctx.user);
    const e = getAuditEvent(String(p.id ?? ''));
    if (!e) throw new HttpError(404, { code: 'err.audit.noSuchEvent' });
    return e;
  });
  read(
    'VerifyAuditChain',
    (p: { from_seq?: number; anchors?: unknown }, ctx) => {
      requireAuditRead(ctx.user);
      const v = verifyAuditChain(p);
      audit({
        action: 'audit.chain.verified',
        outcome: v.ok ? 'success' : 'failure',
        actor: ctx.user,
        details: {
          ok: v.ok,
          checked: v.checked,
          anchors: v.anchors,
          ...(v.cut ? { count: v.cut } : {}),
          ...(v.broken_at !== undefined ? { broken_at: v.broken_at, reason: v.reason ?? '' } : {}),
        },
      });
      return v;
    },
    {
      summary:
        'Check the audit log: every hash, every link, and every signed anchor. anchors: anchors kept outside Vigil (from an export or a sink) to check against.',
    },
  );
  read('ListAuditActions', (_p, ctx) => {
    requireAuditRead(ctx.user);
    return {
      groups: AUDIT_GROUPS,
      actions: Object.entries(AUDIT_ACTIONS).map(([name, m]) => ({
        name,
        group: m.group,
        reserved: !!(m as { reserved?: boolean }).reserved,
      })),
    };
  });

  execute(
    'ExportAuditEvents',
    async (p: { from?: number; to?: number; format?: string }, ctx) => {
      const format = p.format === 'csv' ? 'csv' : 'jsonl';
      const { from, to } = exportRange(p);
      ctx.update.stage('Export the audit log', `${new Date(from).toISOString()} to ${new Date(to).toISOString()} as ${format}`);
      const out = exportAuditText({ from, to, format });
      const dir = exportsDir();
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      keepPrivate(dir, 0o700);
      sweepAuditExports();
      const name = `audit-${new Date().toISOString().replace(/[:.]/g, '-')}-${newId().slice(0, 8)}.${format}`;
      writeFileSync(join(dir, name), out.text, { mode: 0o600, flag: 'wx' });
      ctx.update.out(
        `Wrote ${out.events} event${out.events === 1 ? '' : 's'} and ${out.anchors} anchor${out.anchors === 1 ? '' : 's'} to ${name}. It is kept for a day.`,
      );
      ctx.update.end(true);
      audit({
        action: 'audit.exported',
        actor: ctx.user,
        details: {
          format,
          from: new Date(from).toISOString(),
          to: new Date(to).toISOString(),
          rows: out.events,
          anchors: out.anchors,
          file: name,
        },
        run_id: ctx.update.id,
      });
      return { other_data: JSON.stringify({ file: name, events: out.events, anchors: out.anchors, format }) };
    },
    {
      target: () => SYS,
      check: (p: { from?: number; to?: number }, ctx) => {
        requireAuditRead(ctx.user);
        exportRange(p);
      },
      summary:
        'Export the audit log of a time range with its anchors: format jsonl (default) or csv. The run names the file; GET /audit-export/<file> downloads it for a day.',
    },
  );

  read('GetAuditSettings', (_p, ctx) => {
    requireAuditRead(ctx.user);
    const oldest = core.db.get<{ seq: number; ts: number }>('SELECT seq, ts FROM audit_events ORDER BY seq LIMIT 1');
    const anchor = core.db.get<{ seq: number; ts: number; kind: string }>(
      'SELECT seq, ts, kind FROM audit_anchors ORDER BY id DESC LIMIT 1',
    );
    return {
      keep_days: auditKeepDays(),
      default_keep_days: core.config.keep_audit_for_days,
      events: core.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM audit_events')?.n ?? 0,
      head_seq: auditHead().seq,
      oldest_seq: oldest?.seq ?? 0,
      oldest_ts: oldest?.ts ?? 0,
      last_anchor: anchor ?? null,
      core_public_key: core.identity.pub,
      may_change: isAdmin(ctx.user),
    };
  });
  write('UpdateAuditSettings', (p: { keep_days?: number }, ctx) => {
    requireAdmin(ctx.user);
    const days = Number(p.keep_days);
    if (!Number.isInteger(days) || days < 0 || days > 36500) throw new HttpError(400, { code: 'err.audit.keepDaysIsANumberOfDays' });
    const was = auditKeepDays();
    core.db.kvSet('audit_settings', { keep_days: days });
    const u = recordWrite(
      'UpdateAuditSettings',
      SYS,
      ctx.user,
      days
        ? `Audit events are kept for ${days} day${days === 1 ? '' : 's'} (was ${was || 'for ever'})`
        : `Audit events are kept for ever (was ${was} days)`,
    );
    audit({
      action: 'audit.settings.changed',
      actor: ctx.user,
      details: { operation: 'UpdateAuditSettings', keep_days: days, was: String(was) },
      run_id: u.id,
    });
    return { keep_days: days };
  });

  read('ListAuditSinks', (_p, ctx) => {
    requireAuditRead(ctx.user);
    // an auditor sees that events are forwarded and how far behind; where to, and the CA, are the admins'
    return sinkRows().map((r) => {
      const s = sinkOut(r);
      return isAdmin(ctx.user) ? s : { ...s, config: {} };
    });
  });
  write('CreateAuditSink', async (p: SinkParams, ctx) => {
    requireAdmin(ctx.user);
    const name = String(p.name ?? '').trim();
    if (!name || name.length > 64) throw new HttpError(400, { code: 'err.audit.nameTheSink' });
    if (p.kind !== 'syslog' && p.kind !== 'webhook') throw new HttpError(400, { code: 'err.audit.aSinkIsSyslogOrWebhook' });
    if (sinkRow(name)) throw new HttpError(409, { code: 'err.usersAdmin.nameExists', params: { name } });
    const cfg = cleanConfig(p.kind, p);
    await checkAddress(p.kind, cfg);
    const id = `as${newId().slice(0, 14)}`;
    const secret = p.kind === 'webhook' && typeof p.secret === 'string' ? p.secret : '';
    if (secret && secret.length < 16) throw new HttpError(400, { code: 'err.audit.theSecretIsAtLeast16' });
    core.db.run(
      'INSERT INTO audit_sinks (id, name, kind, config, secret, enabled, cursor, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      id,
      name,
      p.kind,
      JSON.stringify(cfg),
      sealSinkSecret(id, secret),
      p.enabled === false ? 0 : 1,
      p.from_start ? 0 : auditHead().seq,
      Date.now(),
    );
    const u = recordWrite('CreateAuditSink', SYS, ctx.user, `Added the audit sink ${name} (${p.kind} to ${sinkAddress(p.kind, cfg)})`);
    audit({
      action: 'audit.sink.created',
      actor: ctx.user,
      target: sinkTarget({ id, name }),
      details: { sink: name, kind: p.kind, address: sinkAddress(p.kind, cfg) },
      run_id: u.id,
    });
    kickForwarding();
    return sinkOut(sinkRow(id)!);
  });
  write('UpdateAuditSink', async (p: SinkParams, ctx) => {
    requireAdmin(ctx.user);
    const r = sinkRow(String(p.id ?? ''));
    if (!r) throw new HttpError(404, { code: 'err.audit.noSuchSink' });
    const name = p.name === undefined ? r.name : String(p.name).trim();
    if (!name || name.length > 64) throw new HttpError(400, { code: 'err.audit.nameTheSink' });
    const other = sinkRow(name);
    if (other && other.id !== r.id) throw new HttpError(409, { code: 'err.usersAdmin.nameExists', params: { name } });
    const cfg = cleanConfig(r.kind, p, sinkOut(r).config);
    await checkAddress(r.kind, cfg);
    let secret = r.secret;
    if (r.kind === 'webhook' && typeof p.secret === 'string') {
      if (p.secret && p.secret.length < 16) throw new HttpError(400, { code: 'err.audit.theSecretIsAtLeast16' });
      secret = sealSinkSecret(r.id, p.secret);
    }
    const enabled = p.enabled === undefined ? r.enabled : p.enabled ? 1 : 0;
    core.db.run(
      'UPDATE audit_sinks SET name = ?, config = ?, secret = ?, enabled = ? WHERE id = ?',
      name,
      JSON.stringify(cfg),
      secret,
      enabled,
      r.id,
    );
    resetSink(r.id);
    if (!enabled) sinkStopped(r.id);
    const u = recordWrite(
      'UpdateAuditSink',
      SYS,
      ctx.user,
      `Changed the audit sink ${name} (${r.kind} to ${sinkAddress(r.kind, cfg)}${enabled ? '' : ', turned off'})`,
    );
    audit({
      action: 'audit.sink.updated',
      actor: ctx.user,
      target: sinkTarget({ id: r.id, name }),
      details: { sink: name, kind: r.kind, address: sinkAddress(r.kind, cfg), ok: !!enabled },
      run_id: u.id,
    });
    kickForwarding();
    return sinkOut(sinkRow(r.id)!);
  });
  write('DeleteAuditSink', (p: { id: string }, ctx) => {
    requireAdmin(ctx.user);
    const r = sinkRow(String(p.id ?? ''));
    if (!r) throw new HttpError(404, { code: 'err.audit.noSuchSink' });
    core.db.run('DELETE FROM audit_sinks WHERE id = ?', r.id);
    sinkStopped(r.id);
    const u = recordWrite('DeleteAuditSink', SYS, ctx.user, `Removed the audit sink ${r.name}`);
    audit({ action: 'audit.sink.deleted', actor: ctx.user, target: sinkTarget(r), details: { sink: r.name, kind: r.kind }, run_id: u.id });
    return { ok: true };
  });
  execute(
    'TestAuditSink',
    async (p: { id: string }, ctx) => {
      const r = sinkRow(String(p.id ?? '')) as SinkRow;
      ctx.update.stage('Send a test event', `${r.kind} ${sinkAddress(r.kind, sinkOut(r).config)}`);
      let error = '';
      try {
        await testSink(r);
        ctx.update.out(`${r.name} took the test event.`);
      } catch (e) {
        error = sendErrorWords(e);
        ctx.update.err(error);
      }
      ctx.update.end(!error);
      audit({
        action: 'audit.sink.tested',
        outcome: error ? 'failure' : 'success',
        actor: ctx.user,
        target: sinkTarget(r),
        details: { sink: r.name, kind: r.kind, ...(error ? { error } : {}) },
        run_id: ctx.update.id,
      });
    },
    {
      check: (p: { id?: string }) => {
        if (!sinkRow(String(p.id ?? ''))) throw new HttpError(404, { code: 'err.audit.noSuchSink' });
      },
      summary: 'Send one test event to an audit sink, apart from its queue.',
    },
  );
}
