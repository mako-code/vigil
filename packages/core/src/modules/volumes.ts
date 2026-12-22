/**
 * Named volumes beyond reading them: backups and restores, the rules that back volumes up on a schedule, and edits of
 * a volume's files. The agent on each server does the work (agent/internal/volumes); Core decides who may, keeps the
 * settings and the list of backups, runs the schedules and opens an alert when a backup fails.
 *
 *   BackupVolume, RestoreVolume              executions on the server (Manage on it: a backup reads all of a volume, a
 *                                            restore replaces it)
 *   ListVolumeBackups, GetVolumeBackupSettings   reads (View on the server); the S3 keys are never returned
 *   UpdateVolumeBackupSettings, DeleteVolumeBackup   writes (Manage on the server)
 *   WriteVolumeFile, CreateVolumeFolder, MoveVolumeFile, DeleteVolumeFile   writes (Write)
 *   GET  /volume-data/backup/download?server=&id=          one backup as it is stored, streamed through Core (Write)
 *   GET  /volume-data/backup/file?server=&id=&path=        one file out of a backup, opened and streamed (Write)
 *   ListVolumeBackupFiles, PlanVolumeBackupFiles     a backup's folders, and what restoring some of it would meet (Write)
 *   RestoreVolumeFiles                       chosen files and folders of a backup into a volume (Write)
 *
 * Encryption (backup-key.ts): a backup is encrypted to the backup key's public half, which is all the
 * agent is sent; the archive's header is kept in the index, and for anything that opens the backup Core unwraps that
 * one backup's file key and sends it (never the backup key).
 *   POST /volume-data/files/upload?server=&volume=&path=   one file into a volume, streamed (Write; 512 MB at most)
 *
 * Settings and the list live in the kv table: `volume_backups:settings:<server id>` (rules, S3 with its keys sealed
 * for that server) and `volume_backups:index:<server id>` (every backup Core made, with the checksum recorded when it
 * was made: a restore checks the archive against this, never against a file beside it). VolumeBackupFailed opens per
 * volume when a backup fails and resolves at its next good one.
 */
import { randomBytes } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { clientIp } from '../server.ts';
import { getCookie } from 'hono/cookie';
import { Cron } from 'croner';
import type {
  BackupFolderEntry,
  BackupOpen,
  User,
  VolumeBackup,
  VolumeBackupRule,
  VolumeBackupS3,
  VolumeBackupSettings,
} from '@vigil/shared';
import { fingerprint, headerFromB64, headerWraps, unwrapFileKey } from '@vigil/shared/node/backup-crypt';
import { allBackupKeys, encryptBackups, ensureBackupKey } from '../backup-key.ts';
import {
  backupId,
  backupStamp,
  expiredBackups,
  parseBackupId,
  redact,
  ruleProblem,
  ruleVolumes,
  toCron,
  CRON_READING,
  nextRuns,
  VOLUME_NAME,
  VOLUME_TEXT_MAX,
  VOLUME_UPLOAD_MAX,
  volumePath,
} from '@vigil/shared';
import { s3Problem } from '../s3.ts';
import { execute, read, startExecution, write } from '../api.ts';
import { agent, isConnected } from '../agents.ts';
import { core } from '../core.ts';
import { require_ } from '../permissions.ts';
import { json } from '../db.ts';
import { allResources, findResource, getResource, runnerFor } from '../resources.ts';
import { mayHoldCoreTokens } from '../secrets.ts';
import { recordWrite } from '../updates.ts';
import { mergeList } from '../merge-list.ts';
import { getUser, HttpError, SYSTEM_USER, userFromApiKey, userFromSession } from '../users.ts';
import { open as openSealed, seal } from '../vault.ts';
import { raiseAlert, resolveAlert } from './alerts.ts';
import { log } from '../log.ts';

interface StoredS3 extends Omit<VolumeBackupS3, 'access_key_id' | 'secret_access_key'> {
  access_key_id_sealed: string;
  secret_sealed: string;
  /** who entered the keys */
  saved_by: string;
}
interface Stored {
  rules: VolumeBackupRule[];
  s3: StoredS3 | null;
  /** who last saved the rules: scheduled backups run as them, with what they may do then */
  saved_by?: string;
}

const settingsKey = (sid: string) => `volume_backups:settings:${sid}`;
const indexKey = (sid: string) => `volume_backups:index:${sid}`;
const purpose = (sid: string, what: string) => `volume-backup-s3-${what}:${sid}`;

/** Rotation (modules/vault-rotate.ts): every server's sealed S3 keys sealed again with the current vault key. */
export function resealVolumeBackups(re: (sealed: string, purpose: string) => string) {
  for (const row of core.db.all<{ key: string }>("SELECT key FROM kv WHERE key LIKE 'volume_backups:settings:%'")) {
    const sid = row.key.slice('volume_backups:settings:'.length);
    const st = core.db.kvGet<Stored>(row.key);
    if (!st?.s3) continue;
    const s3 = {
      ...st.s3,
      access_key_id_sealed: st.s3.access_key_id_sealed && re(st.s3.access_key_id_sealed, purpose(sid, 'key')),
      secret_sealed: st.s3.secret_sealed && re(st.s3.secret_sealed, purpose(sid, 'secret')),
    };
    if (s3.access_key_id_sealed !== st.s3.access_key_id_sealed || s3.secret_sealed !== st.s3.secret_sealed)
      core.db.kvSet(row.key, { ...st, s3 });
  }
}

const stored = (sid: string): Stored => core.db.kvGet<Stored>(settingsKey(sid)) ?? { rules: [], s3: null };
const backupsOf = (sid: string): VolumeBackup[] => core.db.kvGet<VolumeBackup[]>(indexKey(sid)) ?? [];
function editIndex(sid: string, f: (list: VolumeBackup[]) => VolumeBackup[]) {
  // every archive that is there stays listed: one dropped from here would never be found by its rule's retention again
  core.db.kvSet(indexKey(sid), f(backupsOf(sid)));
}

function server(p: { server?: unknown }, user: User, level: 'View' | 'Manage') {
  const s = getResource('Server', String(p.server ?? ''));
  require_(user, { type: 'Server', id: s.id }, level);
  return s;
}
const volumeName = (v: unknown) => {
  const n = String(v ?? '');
  if (!VOLUME_NAME.test(n)) throw new HttpError(400, { code: 'err.volumes.nIsNotAVolumeName', params: { n: n || '(none)' } });
  return n;
};
const path = (v: unknown, o?: { allowTop?: boolean }) => {
  try {
    return volumePath(String(v ?? ''), o);
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
};

/**
 * The S3 settings with their keys, for this server's agent only. They go to a server Core may give its own tokens to
 * (its own host, or one an admin saved last), or to one whose last saver is whoever entered the keys (their keys to
 * their server); otherwise they are kept back.
 */
function s3For(sid: string): VolumeBackupS3 {
  const st = stored(sid).s3;
  if (!st) throw new HttpError(400, { code: 'err.volumes.s3IsNotSetUpFor' });
  const s = getResource('Server', sid);
  if (!mayHoldCoreTokens(sid) && runnerFor(s)?.id !== st.saved_by) {
    throw new HttpError(403, { code: 'err.volumes.theS3KeysAreKeptFrom', params: { name: s.name } });
  }
  const { access_key_id_sealed, secret_sealed, saved_by: _by, ...rest } = st;
  return {
    ...rest,
    access_key_id: openSealed(access_key_id_sealed, purpose(sid, 'key')),
    secret_access_key: openSealed(secret_sealed, purpose(sid, 'secret')),
  };
}
const secretsOf = (s3?: VolumeBackupS3) => (s3 ? [s3.secret_access_key, s3.access_key_id] : []);

/** What the agent needs to open an encrypted backup: its file key, unwrapped here. Undefined for a plain one. */
function openOf(b: VolumeBackup): BackupOpen | undefined {
  if (!b.encryption) return undefined;
  try {
    const fk = unwrapFileKey(headerFromB64(b.encryption.header), allBackupKeys());
    return { file_key: fk.toString('base64'), key_id: b.encryption.key_id };
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
}
/** A backup of this server by id, or 404. */
function backupOf(sid: string, id: unknown): VolumeBackup {
  const b = backupsOf(sid).find((x) => x.id === String(id ?? ''));
  if (!b || !parseBackupId(b.id)) throw new HttpError(404, { code: 'err.volumes.noSuchBackup' });
  return b;
}
const pathsOf = (v: unknown): string[] => {
  if (!Array.isArray(v) || !v.length) throw new HttpError(400, { code: 'err.volumes.chooseTheFilesOrFoldersTo' });
  if (v.length > 1000) throw new HttpError(400, { code: 'err.volumes.choose1000PathsAtMostA' });
  return v.map((x) => path(x));
};

// ------------------------------------------------------------------ schedules
const jobs = new Map<string, { job?: Cron; sig: string; error?: string; running?: boolean }>();
const jobKey = (sid: string, rule: string) => `${sid}:${rule}`;

/** (Re)build a server's rule jobs. */
function scheduleVolumeBackups(sid: string) {
  const st = stored(sid);
  const want = new Set<string>();
  for (const r of st.rules) {
    const k = jobKey(sid, r.id);
    want.add(k);
    const sig = JSON.stringify([r.enabled, r.schedule_format, r.schedule.trim(), core.config.timezone]);
    const cur = jobs.get(k);
    if (cur && cur.sig === sig) continue;
    cur?.job?.stop();
    const next: { job?: Cron; sig: string; error?: string } = { sig };
    try {
      const cron = toCron(r.schedule_format, r.schedule);
      if (r.enabled)
        next.job = new Cron(
          cron,
          {
            timezone: core.config.timezone || undefined,
            ...CRON_READING,
            protect: true,
            catch: (e) => log.error('volume backup schedule', e),
          },
          () => void runRule(sid, r.id),
        );
    } catch (e) {
      next.error = (e as Error).message;
    }
    jobs.set(k, next);
  }
  for (const [k, j] of jobs) {
    if (k.startsWith(`${sid}:`) && !want.has(k)) {
      j.job?.stop();
      jobs.delete(k);
    }
  }
}

/** Who a server's scheduled backups run as: whoever saved the rules, as they are now (an admin runs as Vigil). */
function ruleRunner(st: Stored): User | null {
  if (!st.saved_by) return null;
  if (st.saved_by === 'System') return SYSTEM_USER;
  const u = getUser(st.saved_by);
  if (!u || !u.enabled) return null;
  return u.admin || u.super_admin ? SYSTEM_USER : u;
}

/** One run of a rule: each volume it takes, one BackupVolume (one run) after the other. */
async function runRule(sid: string, ruleId: string) {
  const j = jobs.get(jobKey(sid, ruleId));
  if (j?.running) return;
  const s = findResource('Server', sid);
  const st = stored(sid);
  const rule = st.rules.find((r) => r.id === ruleId);
  if (!s || !rule || !rule.enabled) return;
  if (j) j.running = true;
  try {
    const runner = ruleRunner(st);
    if (!runner) {
      raiseAlert({ type: 'Server', id: sid }, 'VolumeBackupFailed', 'Critical', {
        key: `rule:${rule.id}`,
        volume: rule.volumes,
        error: 'Whoever saved the volume backup rules is gone or disabled: save them again to take them over',
        error_said: { code: 'alert.backupRulesOwnerGone' },
      });
      return;
    }
    let names: string[];
    try {
      names = ((await agent(sid).call('docker.volumes', {}, { timeout: 60_000 })) as { name: string }[]).map((v) => v.name);
    } catch (e) {
      raiseAlert({ type: 'Server', id: sid }, 'VolumeBackupFailed', 'Critical', {
        key: `rule:${rule.id}`,
        volume: rule.volumes,
        error: `The volumes could not be listed: ${(e as Error).message}`,
        error_said: { code: 'alert.volumesNotListed', params: { err: (e as Error).message } },
      });
      return;
    }
    resolveAlert({ type: 'Server', id: sid }, 'VolumeBackupFailed', `rule:${rule.id}`);
    volumesHere(sid, names);
    for (const volume of ruleVolumes(rule, names)) {
      try {
        await startExecution('BackupVolume', { server: sid, volume, rule: rule.id }, { user: runner, parent: 'schedule' }).done;
      } catch (e) {
        raiseAlert({ type: 'Server', id: sid }, 'VolumeBackupFailed', 'Critical', { key: volume, volume, error: (e as Error).message });
      }
    }
  } finally {
    if (j) j.running = false;
  }
}

// ------------------------------------------------------------------ alerts of what is gone
/** What the open alerts of failed backups on a server are about: a volume, or `rule:<id>` (a rule that did not start). */
const failedOn = (sid: string) =>
  core.db
    .all<{ data: string }>(
      "SELECT data FROM alerts WHERE target_type = 'Server' AND target_id = ? AND type = 'VolumeBackupFailed' AND resolved = 0",
      sid,
    )
    .map((r) => String(json<{ key?: string }>(r.data, {}).key ?? ''))
    .filter(Boolean);

/** The volumes a server has now: a failed backup of one that is gone waits for no good one any more. */
export function volumesHere(sid: string, names: string[]) {
  const here = new Set(names);
  for (const key of failedOn(sid))
    if (!key.startsWith('rule:') && !here.has(key)) resolveAlert({ type: 'Server', id: sid }, 'VolumeBackupFailed', key, { send: false });
}
/** Ask a server for its volumes, when there is an alert that may be about one that is gone. */
export async function lookForGone(sid: string) {
  if (!isConnected(sid) || !failedOn(sid).some((k) => !k.startsWith('rule:'))) return;
  // a server that does not answer keeps its alerts
  const vols = await agent(sid)
    .call('docker.volumes', {}, { timeout: 60_000 })
    .catch(() => undefined);
  if (vols)
    volumesHere(
      sid,
      vols.map((v) => v.name),
    );
}

// ------------------------------------------------------------------ requests that are not JSON calls
function requestUser(c: Context): { user: User | null; viaCookie: boolean } {
  const key = c.req.header('x-api-key');
  const ip = clientIp(c);
  if (key) return { user: userFromApiKey(key, c.req.header('x-api-secret'), ip), viaCookie: false };
  const bearer = c.req.header('authorization')?.match(/^Bearer (.+)$/)?.[1];
  if (bearer) return { user: userFromSession(bearer, { ip }), viaCookie: false };
  return { user: userFromSession(getCookie(c, 'vigil_session'), { ip }), viaCookie: true };
}

/** A cookie-carried request must come from Vigil's own pages (Origin, and Sec-Fetch-Site when the browser sends it). */
async function fromOwnPages(c: Context): Promise<boolean> {
  const { sameOrigin } = await import('../server.ts');
  const site = c.req.header('sec-fetch-site');
  if (site && site !== 'same-origin' && site !== 'none') return false;
  return sameOrigin(c.req.header('origin'), c.req.header('host'), c.req.header('x-forwarded-host'));
}

/** `attachment; filename="…"` with a plain-ASCII name and the exact one in filename* (RFC 6266). */
export function attachment(name: string): string {
  const ascii = name.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 200) || 'download';
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`)}`;
}

export function volumeRoutes() {
  const app = new Hono();

  /** an agent's chunked stream (`{ seq, data }`, acknowledged as the reader keeps up) as a response body */
  const streamed = (
    sid: string,
    method: 'volume.backup.read' | 'volume.backup.file',
    params: Record<string, unknown>,
    s3?: VolumeBackupS3,
  ) => {
    const peer = agent(sid);
    let pending = 0;
    let handle!: ReturnType<typeof peer.open>;
    return new ReadableStream<Uint8Array>(
      {
        start(ctl) {
          handle = peer.open(method, params as never, {
            timeout: 0,
            onEvent: (e: { seq?: number; data?: string }) => {
              if (!e?.data) return;
              try {
                ctl.enqueue(new Uint8Array(Buffer.from(e.data, 'base64')));
              } catch {
                return;
              }
              // acknowledged once the browser keeps up: the agent waits while 8 are not
              if ((ctl.desiredSize ?? 0) > 0) handle.input({ ack: e.seq });
              else pending = e.seq ?? 0;
            },
          });
          handle.result.then(
            () => ctl.close(),
            (e) => ctl.error(new Error(redact((e as Error).message, secretsOf(s3)))),
          );
        },
        pull() {
          if (pending) {
            handle.input({ ack: pending });
            pending = 0;
          }
        },
        cancel() {
          handle.cancel();
        },
      },
      { highWaterMark: 8 },
    );
  };
  /** who asks, their Manage on the server, the backup and its S3 settings; or the error response */
  const backupRequest = async (c: Context) => {
    const { user, viaCookie } = requestUser(c);
    if (!user) return { error: c.json({ error: 'Sign in first' }, 401) };
    if (viaCookie && !(await fromOwnPages(c))) return { error: c.json({ error: 'Cross-site request refused' }, 403) };
    try {
      const s = server({ server: c.req.query('server') }, user, 'Manage');
      const b = backupOf(s.id, c.req.query('id'));
      const s3 = b.destination === 's3' ? s3For(s.id) : undefined;
      return { user, s, b, s3 };
    } catch (e) {
      const h = e as HttpError;
      return { error: c.json({ error: h.message }, (h.status ?? 403) as 403) };
    }
  };

  app.get('/backup/download', async (c) => {
    const r = await backupRequest(c);
    if ('error' in r) return r.error;
    const { user, s, b, s3 } = r;
    const body = streamed(s.id, 'volume.backup.read', { server_id: s.id, id: b.id, s3, encrypted: !!b.encryption }, s3);
    recordWrite(
      'DownloadVolumeBackup',
      { type: 'Server', id: s.id },
      user,
      `Downloaded the backup ${b.id} of ${b.volume}${b.encryption ? ' (encrypted, as stored)' : ''}`,
    );
    return new Response(body, {
      headers: {
        'content-type': b.encryption ? 'application/octet-stream' : 'application/gzip',
        'content-length': String(b.archive_size),
        'content-disposition': attachment(`${b.volume}-${b.id.split('/').pop()}.tar.gz${b.encryption ? '.vgb' : ''}`),
        'cache-control': 'no-store',
      },
    });
  });

  // one file out of a backup, opened on the agent with the backup's file key, streamed as it is read
  app.get('/backup/file', async (c) => {
    const r = await backupRequest(c);
    if ('error' in r) return r.error;
    const { user, s, b, s3 } = r;
    let rel: string;
    let open: BackupOpen | undefined;
    try {
      rel = path(c.req.query('path'));
      open = openOf(b);
    } catch (e) {
      const h = e as HttpError;
      return c.json({ error: h.message }, (h.status ?? 400) as 400);
    }
    const body = streamed(s.id, 'volume.backup.file', { server_id: s.id, id: b.id, s3, open, path: rel }, s3);
    recordWrite('DownloadVolumeBackupFile', { type: 'Server', id: s.id }, user, `Downloaded ${rel} from the backup ${b.id} of ${b.volume}`);
    return new Response(body, {
      headers: {
        'content-type': 'application/octet-stream',
        'content-disposition': attachment(rel.split('/').pop() || 'file'),
        'cache-control': 'no-store',
      },
    });
  });

  app.post('/files/upload', async (c) => {
    const { user, viaCookie } = requestUser(c);
    if (!user) return c.json({ error: 'Sign in first' }, 401);
    // a form on another site can post here with the person's cookie: it cannot set this header, nor pass the origin check
    if (viaCookie && (c.req.header('x-vigil-upload') !== '1' || !(await fromOwnPages(c))))
      return c.json({ error: 'Cross-site request refused' }, 403);
    if (core.config.read_only_ui && !c.req.header('x-api-key') && !user.admin)
      return c.json({ error: 'Writes from the UI are turned off' }, 403);
    let s, name: string, rel: string;
    try {
      s = server({ server: c.req.query('server') }, user, 'Manage');
      name = volumeName(c.req.query('volume'));
      rel = path(c.req.query('path'));
    } catch (e) {
      const h = e as HttpError;
      return c.json({ error: h.message }, (h.status ?? 400) as 400);
    }
    const size = Number(c.req.header('content-length') ?? NaN);
    if (!Number.isSafeInteger(size) || size < 0) return c.json({ error: 'Say how large the file is (Content-Length)' }, 411);
    if (size > VOLUME_UPLOAD_MAX) return c.json({ error: 'A file uploaded into a volume is 512 MB at most' }, 413);
    const peer = agent(s.id);
    let acked = 0;
    let wake: (() => void) | null = null;
    let ready!: () => void;
    const isReady = new Promise<void>((r) => (ready = r));
    const h = peer.open(
      'docker.volume.upload',
      { name, path: rel, size },
      {
        timeout: 0,
        onEvent: (e: { ready?: boolean; ack?: number }) => {
          if (e?.ready) ready();
          if (typeof e?.ack === 'number' && e.ack > acked) {
            acked = e.ack;
            wake?.();
            wake = null;
          }
        },
      },
    );
    let settled = false;
    const failed = h.result.then(
      () => ((settled = true), null),
      (e: Error) => ((settled = true), e),
    );
    c.req.raw.signal?.addEventListener('abort', () => h.cancel());
    try {
      await Promise.race([isReady, failed.then((e) => Promise.reject(e ?? new Error('The agent stopped')))]);
      let seq = 0;
      let got = 0;
      const reader = c.req.raw.body?.getReader();
      for (;;) {
        const r = reader ? await reader.read() : { done: true, value: undefined };
        if (r.done) break;
        const buf = Buffer.from(r.value);
        got += buf.length;
        if (got > size) {
          h.cancel();
          return c.json({ error: 'The body is larger than its Content-Length' }, 413);
        }
        for (let at = 0; at < buf.length; at += 256 * 1024) {
          seq++;
          h.input({ seq, data: buf.subarray(at, at + 256 * 1024).toString('base64') });
          while (seq - acked > 8) {
            const stop = await Promise.race([new Promise<null>((res) => (wake = () => res(null))), failed]);
            if (stop) throw stop;
            if (settled && seq - acked > 8) throw new Error('The agent stopped before the file was written');
          }
        }
      }
      h.input({ end: true });
      const r = await h.result;
      recordWrite('UploadVolumeFile', { type: 'Server', id: s.id }, user, `Uploaded ${rel} into ${name} (${r.size} bytes)`);
      return c.json({ size: r.size });
    } catch (e) {
      h.cancel();
      return c.json({ error: (e as Error).message }, 400);
    }
  });
  return app;
}

// ------------------------------------------------------------------ the calls
function publicSettings(sid: string, dir?: string): VolumeBackupSettings {
  const st = stored(sid);
  const by = st.saved_by ? (st.saved_by === 'System' ? 'Vigil' : getUser(st.saved_by)?.username) : undefined;
  return {
    rules: st.rules.map((r) => {
      const j = jobs.get(jobKey(sid, r.id));
      return { ...r, next_run: j?.job?.nextRun()?.getTime(), schedule_error: j?.error };
    }),
    s3: st.s3
      ? {
          endpoint: st.s3.endpoint,
          bucket: st.s3.bucket,
          region: st.s3.region,
          prefix: st.s3.prefix,
          allow_http: !!st.s3.allow_http,
          secret_set: true,
        }
      : null,
    dir,
    saved_by: by,
    encrypt: encryptBackups(),
  };
}

function cleanRule(r: Partial<VolumeBackupRule>): VolumeBackupRule {
  const rule: VolumeBackupRule = {
    id: /^[a-z0-9]{1,16}$/.test(String(r.id ?? '')) ? String(r.id) : randomBytes(4).toString('hex'),
    enabled: r.enabled !== false,
    volumes: String(r.volumes ?? '')
      .trim()
      .slice(0, 1000),
    schedule_format: r.schedule_format === 'Cron' ? 'Cron' : 'English',
    schedule: String(r.schedule ?? '')
      .trim()
      .slice(0, 200),
    keep_last: Number(r.keep_last ?? 7),
    keep_days: Number(r.keep_days ?? 0),
    destination: r.destination === 's3' ? 's3' : r.destination === 'local' ? 'local' : (r.destination as never),
    stop_containers: !!r.stop_containers,
  };
  const why = ruleProblem(rule);
  if (why) throw new HttpError(400, why);
  try {
    toCron(rule.schedule_format, rule.schedule);
    // read in Core's zone, as the rule runs (scheduleRules): a date that exists there is never refused for the host's
    const unread = nextRuns(rule.schedule_format, rule.schedule, core.config.timezone, 1).error;
    if (unread) throw new Error(unread);
  } catch (e) {
    throw new HttpError(400, {
      code: 'err.volumes.vigilCannotReadTheScheduleSchedule',
      params: { schedule: rule.schedule, error: (e as Error).message },
    });
  }
  return rule;
}

/** The rules once what somebody changed in their copy (`was` to `next`) is made to them; refused when a rule they changed is not as they saw it. */
function mergeRules(now: VolumeBackupRule[], was: Partial<VolumeBackupRule>[], next: VolumeBackupRule[]) {
  // only a rule's own fields: a copy as it was read also says when each runs next
  const text = (r: VolumeBackupRule) =>
    JSON.stringify([r.enabled, r.volumes, r.schedule_format, r.schedule, r.keep_last, r.keep_days, r.destination, r.stop_containers]);
  const merged = mergeList(now, was as VolumeBackupRule[], next, { key: (r) => r.id, same: (a, b) => text(a) === text(b) });
  if ('clash' in merged) throw new HttpError(409, { code: 'err.volumes.aRuleChangedMeanwhile', params: { volumes: merged.clash.volumes } });
  return merged.list;
}

/** Alerts about volumes that went without Vigil doing it (`docker volume rm` on the host) close within ten minutes. */
export function startVolumeAlertCleanup() {
  setInterval(() => {
    for (const s of allResources('Server')) void lookForGone(s.id);
  }, 10 * 60_000).unref();
}

export function registerVolumes() {
  // every server's rules, scheduled again at start
  for (const r of core.db.all<{ key: string }>("SELECT key FROM kv WHERE key LIKE 'volume_backups:settings:%'")) {
    const sid = r.key.slice('volume_backups:settings:'.length);
    if (findResource('Server', sid)) scheduleVolumeBackups(sid);
  }

  read('GetVolumeBackupSettings', async (p: { server: string }, ctx) => {
    const s = server(p, ctx.user, 'View');
    const dir = await agent(s.id)
      .call('volume.backup.dir', {}, { timeout: 10_000 })
      .then(
        (r) => r.dir,
        () => undefined,
      );
    return publicSettings(s.id, dir);
  });

  write(
    'UpdateVolumeBackupSettings',
    (
      p: {
        server: string;
        rules?: Partial<VolumeBackupRule>[];
        was_rules?: Partial<VolumeBackupRule>[];
        s3?: (Partial<VolumeBackupS3> & { keep_keys?: boolean }) | null;
      },
      ctx,
    ) => {
      const s = server(p, ctx.user, 'Manage');
      const st = stored(s.id);
      const said: string[] = [];
      if (p.s3 === null) {
        if (st.s3) said.push('S3 removed');
        st.s3 = null;
      } else if (p.s3) {
        const prev = st.s3;
        const endpoint = String(p.s3.endpoint ?? '')
          .trim()
          .replace(/\/+$/, '');
        const bucket = String(p.s3.bucket ?? '').trim();
        // stored keys stay with the endpoint and bucket they were entered for: a new one needs them again
        const moved = !!prev && (endpoint !== prev.endpoint || bucket !== prev.bucket);
        const keyId = p.s3.access_key_id?.trim() || (prev && !moved ? openSealed(prev.access_key_id_sealed, purpose(s.id, 'key')) : '');
        const secret = p.s3.secret_access_key?.trim() || (prev && !moved ? openSealed(prev.secret_sealed, purpose(s.id, 'secret')) : '');
        if (moved && (!keyId || !secret)) throw new HttpError(400, { code: 'err.volumes.theEndpointOrBucketChangedEnter' });
        const next: VolumeBackupS3 = {
          endpoint,
          bucket,
          region: String(p.s3.region ?? '').trim() || 'us-east-1',
          prefix: String(p.s3.prefix ?? '').trim(),
          allow_http: !!p.s3.allow_http,
          access_key_id: keyId,
          secret_access_key: secret,
        };
        const why = s3Problem(next);
        if (why) throw new HttpError(400, why);
        const newKeys = !!(p.s3.access_key_id?.trim() || p.s3.secret_access_key?.trim());
        st.s3 = {
          endpoint: next.endpoint,
          bucket: next.bucket,
          region: next.region,
          prefix: next.prefix,
          allow_http: next.allow_http,
          access_key_id_sealed: seal(keyId, purpose(s.id, 'key')),
          secret_sealed: seal(secret, purpose(s.id, 'secret')),
          saved_by: newKeys || !prev ? ctx.user.id : prev.saved_by,
        };
        said.push(`S3 bucket ${next.bucket}${next.endpoint ? ` at ${new URL(next.endpoint).host}` : ''}${newKeys ? ', new keys' : ''}`);
      }
      if (p.rules) {
        const next = p.rules.map(cleanRule);
        st.rules = p.was_rules ? mergeRules(st.rules, p.was_rules, next) : next;
        if (st.rules.length > 50) throw new HttpError(400, { code: 'err.volumes.aServerHas50BackupRules' });
        st.saved_by = ctx.user.id;
        said.push(
          `${st.rules.length} ${st.rules.length === 1 ? 'rule' : 'rules'}: ${st.rules.map((r) => `${r.volumes} ${r.schedule}`).join('; ') || 'none'}`,
        );
      }
      if (st.rules.some((r) => r.destination === 's3') && !st.s3) throw new HttpError(400, { code: 'err.volumes.aRuleSendsItsBackupsTo' });
      core.db.kvSet(settingsKey(s.id), st);
      scheduleVolumeBackups(s.id);
      // a rule that is gone or off will never run well again
      const on = new Set(st.rules.filter((r) => r.enabled).map((r) => `rule:${r.id}`));
      for (const key of failedOn(s.id))
        if (key.startsWith('rule:') && !on.has(key)) resolveAlert({ type: 'Server', id: s.id }, 'VolumeBackupFailed', key, { send: false });
      recordWrite(
        'UpdateVolumeBackupSettings',
        { type: 'Server', id: s.id },
        ctx.user,
        `Volume backups: ${said.join('. ') || 'no change'}`,
      );
      return publicSettings(s.id);
    },
  );

  read('ListVolumeBackups', (p: { server: string; volume?: string }, ctx) => {
    const s = server(p, ctx.user, 'View');
    const v = p.volume ? volumeName(p.volume) : undefined;
    // newest first; two made in the same second (the stamp's grain) keep the later-recorded one first
    return backupsOf(s.id)
      .filter((b) => !v || b.volume === v)
      .reverse()
      .sort((a, b) => b.created_at - a.created_at);
  });

  // the backup is `backup`, as RestoreVolume names it
  write('DeleteVolumeBackup', async (p: { server: string; backup: string }, ctx) => {
    const s = server(p, ctx.user, 'Manage');
    const want = p.backup;
    const b = backupsOf(s.id).find((x) => x.id === want);
    if (!b) throw new HttpError(404, { code: 'err.volumes.noSuchBackup' });
    const s3 = b.destination === 's3' ? s3For(s.id) : undefined;
    try {
      await agent(s.id).call('volume.backup.delete', { server_id: s.id, id: b.id, s3, encrypted: !!b.encryption }, { timeout: 120_000 });
    } catch (e) {
      throw new HttpError(502, redact((e as Error).message, secretsOf(s3)));
    }
    editIndex(s.id, (l) => l.filter((x) => x.id !== b.id));
    recordWrite('DeleteVolumeBackup', { type: 'Server', id: s.id }, ctx.user, `Deleted the backup ${b.id} of ${b.volume}`);
    return { ok: true };
  });

  execute(
    'BackupVolume',
    async (p: { server: string; volume: string; destination?: 'local' | 's3'; stop?: boolean; rule?: string }, ctx) => {
      const s = server(p, ctx.user, 'Manage');
      const volume = volumeName(p.volume);
      const st = stored(s.id);
      const rule = p.rule ? st.rules.find((r) => r.id === p.rule) : undefined;
      if (p.rule && !rule) throw new HttpError(404, { code: 'err.volumes.noSuchBackupRule' });
      const destination = rule?.destination ?? (p.destination === 's3' ? 's3' : 'local');
      const stop = rule ? rule.stop_containers : !!p.stop;
      const target = { type: 'Server' as const, id: s.id };
      let s3: VolumeBackupS3 | undefined;
      try {
        if (destination === 's3') s3 = s3For(s.id);
        const stamp = backupStamp(new Date(), randomBytes(2).toString('hex'));
        // encrypted to the backup key's public half (made on first use); the agent gets nothing that opens it
        const key = encryptBackups() ? ensureBackupKey() : null;
        // Core picks the file key and records only a header that wraps it (never one the agent brought)
        const fileKey = key ? randomBytes(32) : null;
        const mark = ctx.update.mark();
        const r = await agent(s.id).call(
          'volume.backup',
          {
            name: volume,
            server: { id: s.id, name: s.name },
            stamp,
            destination,
            s3,
            stop,
            rule: rule?.id,
            by: ctx.user.username,
            ...(key ? { encrypt: { key_id: key.id, public: key.public.toString('base64'), file_key: fileKey!.toString('base64') } } : {}),
          },
          { onEvent: ctx.update.onStream, timeout: 0, signal: ctx.signal },
        );
        ctx.update.settle(
          mark,
          r.logs.map((l) => ({ ...l, stdout: redact(l.stdout, secretsOf(s3)), stderr: redact(l.stderr, secretsOf(s3)) })),
        );
        if (key && r.backup && !r.backup.encryption) {
          ctx.update.stage('Encryption', `backup key ${fingerprint(key.id)}`);
          ctx.update.err(`The agent on ${s.name} is from before encrypted backups: this backup is not encrypted. Update the agent.`);
          ctx.update.end(false);
        }
        if (!r.backup) {
          // the agent's logs say what went wrong (the run fails with them)
          const why = redact(r.logs.find((l) => !l.success)?.stderr.trim() || 'The backup did not finish', secretsOf(s3));
          // one a person ended is no failure
          if (ctx.signal.aborted) return;
          raiseAlert(target, 'VolumeBackupFailed', 'Critical', { key: volume, volume, error: why.slice(0, 500), run_id: ctx.update.id });
          await lookForGone(s.id);
          return;
        }
        const made = r.backup;
        // what is recorded is the backup asked for, and an encrypted one's header is this backup's own
        if (made.id !== backupId(destination, volume, stamp))
          throw new Error(`The agent answered with another backup (${String(made.id).slice(0, 120)}): not recorded`);
        if (made.encryption && !(key && made.encryption.key_id === key.id && headerWraps(made.encryption.header, key, fileKey!)))
          throw new Error('The backup’s encryption header is not the one this backup was made with: not recorded');
        fileKey?.fill(0);
        editIndex(s.id, (l) => [...l.filter((x) => x.id !== made.id), made]);
        resolveAlert(target, 'VolumeBackupFailed', volume);
        // a rule's retention lets go of that rule's older backups of this volume, at this destination
        if (rule && (rule.keep_last || rule.keep_days)) {
          const mine = backupsOf(s.id).filter((b) => b.volume === volume && b.rule === rule.id && b.destination === rule.destination);
          const gone = expiredBackups(mine, rule);
          if (gone.length) {
            ctx.update.stage(
              'Retention',
              `keep ${[rule.keep_last ? `the last ${rule.keep_last}` : '', rule.keep_days ? `${rule.keep_days} days` : ''].filter(Boolean).join(' and ')}`,
            );
            let ok = true;
            for (const b of gone) {
              try {
                await agent(s.id).call(
                  'volume.backup.delete',
                  { server_id: s.id, id: b.id, s3, encrypted: !!b.encryption },
                  { timeout: 120_000 },
                );
                editIndex(s.id, (l) => l.filter((x) => x.id !== b.id));
                ctx.update.out(`Deleted ${b.id}`);
              } catch (e) {
                ok = false;
                ctx.update.err(`${b.id} was not deleted: ${redact((e as Error).message, secretsOf(s3))}`);
              }
            }
            ctx.update.end(ok);
          }
        }
      } catch (e) {
        const msg = redact((e as Error).message, secretsOf(s3));
        raiseAlert(target, 'VolumeBackupFailed', 'Critical', { key: volume, volume, error: msg.slice(0, 500), run_id: ctx.update.id });
        throw new Error(msg);
      }
    },
  );

  execute('RestoreVolume', async (p: { server: string; backup: string; target?: string; new?: boolean; stop?: boolean }, ctx) => {
    const s = server(p, ctx.user, 'Manage');
    const want = p.backup;
    const b = backupsOf(s.id).find((x) => x.id === want);
    if (!b) throw new HttpError(404, { code: 'err.volumes.noSuchBackup' });
    const target = p.target ? volumeName(p.target) : b.volume;
    const s3 = b.destination === 's3' ? s3For(s.id) : undefined;
    const open = openOf(b);
    const mark = ctx.update.mark();
    const r = await agent(s.id).call(
      'volume.restore',
      {
        server_id: s.id,
        id: b.id,
        sha256: b.sha256,
        archive_size: b.archive_size,
        target,
        create: !!p.new,
        labels: p.new ? b.labels : undefined,
        stop: !!p.stop,
        s3,
        open,
      },
      { onEvent: ctx.update.onStream, timeout: 0, signal: ctx.signal },
    );
    ctx.update.settle(
      mark,
      r.logs.map((l) => ({ ...l, stdout: redact(l.stdout, secretsOf(s3)), stderr: redact(l.stderr, secretsOf(s3)) })),
    );
  });

  // ---------------------------------------------------------------- single files out of a backup
  // Listing a backup's files opens it (its names are its contents' as much as its bytes are): Write, as a download is
  read('ListVolumeBackupFiles', async (p: { server: string; backup: string; path?: string }, ctx) => {
    const s = server(p, ctx.user, 'Manage');
    const b = backupOf(s.id, p.backup);
    const dir = path(p.path ?? '', { allowTop: true });
    const s3 = b.destination === 's3' ? s3For(s.id) : undefined;
    try {
      const r = await agent(s.id).call(
        'volume.backup.files',
        { server_id: s.id, id: b.id, s3, open: openOf(b), encrypted: !!b.encryption, path: dir },
        { timeout: 600_000 },
      );
      return {
        path: dir,
        entries: r.entries as BackupFolderEntry[],
        total: r.total,
        from: r.from,
        encrypted: !!b.encryption,
        ...(r.here ? { here: r.here } : {}),
      };
    } catch (e) {
      throw new HttpError(e instanceof HttpError ? e.status : 502, redact((e as Error).message, secretsOf(s3)));
    }
  });

  read('PlanVolumeBackupFiles', async (p: { server: string; backup: string; paths: string[]; into?: string; target?: string }, ctx) => {
    const s = server(p, ctx.user, 'Manage');
    const b = backupOf(s.id, p.backup);
    const paths = pathsOf(p.paths);
    const into = path(p.into ?? '', { allowTop: true });
    const target = p.target ? volumeName(p.target) : b.volume;
    const s3 = b.destination === 's3' ? s3For(s.id) : undefined;
    try {
      return await agent(s.id).call(
        'volume.backup.plan',
        { server_id: s.id, id: b.id, s3, open: openOf(b), encrypted: !!b.encryption, paths, into, target },
        { timeout: 600_000 },
      );
    } catch (e) {
      throw new HttpError(e instanceof HttpError ? e.status : 400, redact((e as Error).message, secretsOf(s3)));
    }
  });

  execute(
    'RestoreVolumeFiles',
    async (p: { server: string; backup: string; paths: string[]; into?: string; target?: string; overwrite?: boolean }, ctx) => {
      const s = server(p, ctx.user, 'Manage');
      const b = backupOf(s.id, p.backup);
      const paths = pathsOf(p.paths);
      const into = path(p.into ?? '', { allowTop: true });
      const target = p.target ? volumeName(p.target) : b.volume;
      const s3 = b.destination === 's3' ? s3For(s.id) : undefined;
      const mark = ctx.update.mark();
      const r = await agent(s.id).call(
        'volume.backup.extract',
        {
          server_id: s.id,
          id: b.id,
          sha256: b.sha256,
          archive_size: b.archive_size,
          s3,
          open: openOf(b),
          encrypted: !!b.encryption,
          paths,
          into,
          target,
          overwrite: p.overwrite === true,
        },
        { onEvent: ctx.update.onStream, timeout: 0, signal: ctx.signal },
      );
      ctx.update.settle(
        mark,
        r.logs.map((l) => ({ ...l, stdout: redact(l.stdout, secretsOf(s3)), stderr: redact(l.stderr, secretsOf(s3)) })),
      );
    },
  );

  // ---------------------------------------------------------------- a volume's files
  write('WriteVolumeFile', async (p: { server: string; volume: string; path: string; contents: string }, ctx) => {
    const s = server(p, ctx.user, 'Manage');
    const name = volumeName(p.volume);
    const rel = path(p.path);
    const contents = String(p.contents ?? '');
    if (Buffer.byteLength(contents, 'utf8') > VOLUME_TEXT_MAX) throw new HttpError(413, { code: 'err.volumes.aFileWrittenHereIs256' });
    if (contents.includes('\u0000')) throw new HttpError(400, { code: 'err.volumes.onlyTextIsWrittenHereNo' });
    const r = await agent(s.id)
      .call('docker.volume.write', { name, path: rel, contents }, { timeout: 120_000 })
      .catch((e: Error) => {
        throw new HttpError(400, e.message);
      });
    recordWrite('WriteVolumeFile', { type: 'Server', id: s.id }, ctx.user, `Wrote ${rel} in ${name} (${r.size} bytes)`);
    return r;
  });
  write('CreateVolumeFolder', async (p: { server: string; volume: string; path: string }, ctx) => {
    const s = server(p, ctx.user, 'Manage');
    const name = volumeName(p.volume);
    const rel = path(p.path);
    await agent(s.id)
      .call('docker.volume.mkdir', { name, path: rel }, { timeout: 120_000 })
      .catch((e: Error) => {
        throw new HttpError(400, e.message);
      });
    recordWrite('CreateVolumeFolder', { type: 'Server', id: s.id }, ctx.user, `Made the folder ${rel} in ${name}`);
    return { ok: true };
  });
  write('MoveVolumeFile', async (p: { server: string; volume: string; from: string; to: string }, ctx) => {
    const s = server(p, ctx.user, 'Manage');
    const name = volumeName(p.volume);
    const from = path(p.from);
    const to = path(p.to);
    await agent(s.id)
      .call('docker.volume.move', { name, from, to }, { timeout: 120_000 })
      .catch((e: Error) => {
        throw new HttpError(400, e.message);
      });
    recordWrite('MoveVolumeFile', { type: 'Server', id: s.id }, ctx.user, `Moved ${from} to ${to} in ${name}`);
    return { ok: true };
  });
  write('DeleteVolumeFile', async (p: { server: string; volume: string; path: string }, ctx) => {
    const s = server(p, ctx.user, 'Manage');
    const name = volumeName(p.volume);
    const rel = path(p.path);
    await agent(s.id)
      .call('docker.volume.delete', { name, path: rel }, { timeout: 300_000 })
      .catch((e: Error) => {
        throw new HttpError(400, e.message);
      });
    recordWrite('DeleteVolumeFile', { type: 'Server', id: s.id }, ctx.user, `Deleted ${rel} in ${name}`);
    return { ok: true };
  });
}
