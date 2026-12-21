/**
 * Image vulnerability scans: ScanImage runs Trivy on the server the image is on (the agent's own pinned
 * scanner image, in a throwaway container with the engine's socket read-only), and Core keeps the summary and the
 * findings. Scanning is Operate on the server; reading the results is View on it.
 *
 *   execute ScanImage { server, image }
 *   read    GetImageScan { server, image } | { id }     the latest scan of that image there, with its findings
 *   read    ListImageScans { server?, image? }          the latest scan of each image (counts only)
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { ImageScanFinding, ImageScanResult, Resource, User } from '@vigil/shared';
import { findingsCsv, rankFindings } from '@vigil/shared';
import { busyFor, execute, markBusy, read, SCHEDULED_SCAN, startExecution, type ExecuteContext } from '../api.ts';
import { agent, dockerOff, isConnected } from '../agents.ts';
import { bus } from '../bus.ts';
import { core } from '../core.ts';
import { json, newId } from '../db.ts';
import { can, require_ } from '../permissions.ts';
import { allResources, findResource, getResource, runnerFor, updateInfo } from '../resources.ts';
import { containersOn, normalizeImage } from '../monitor.ts';
import { HttpError } from '../users.ts';
import { raiseAlert, resolveAlert } from './alerts.ts';
import { inCareScope } from './container-care.ts';
import { log } from '../log.ts';

/** How many scans of one image on one server are kept (the newest). */
const KEEP_PER_IMAGE = 10;

interface ScanRow {
  id: string;
  server_id: string;
  image: string;
  image_id: string | null;
  ts: number;
  run_id: string | null;
  operator: string | null;
  summary: string;
  findings: string;
}

interface ScanSummary {
  /** the reference as it was asked for (the row is keyed by its normal form) */
  ref?: string;
  counts: ImageScanResult['counts'];
  total: number;
  scanner: string;
  scanner_version?: string;
  db_updated_at?: string;
  os?: string;
  truncated: boolean;
}

/** One key for every way of writing an image: busybox, busybox:latest and docker.io/library/busybox:latest. */
const imageKey = (ref: string) => (/^sha256:[0-9a-f]{12,64}$/i.test(ref) ? ref.toLowerCase() : normalizeImage(ref));

/** An image reference or id as a scan may name it (the agent checks again). */
const validImage = (s: unknown): s is string =>
  typeof s === 'string' && s.length > 0 && s.length <= 512 && /^[A-Za-z0-9][A-Za-z0-9._\-/:@+]*$/.test(s);

/**
 * A finding as Core keeps and shows it, whatever the agent sent (a compromised one included): a link only
 * when it is http(s), text fields as short strings, the severity one of five.
 */
const SEVERITY = new Set(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'UNKNOWN']);
function cleanFinding(f: Partial<ImageScanFinding>): ImageScanFinding {
  const str = (v: unknown, n: number) =>
    typeof v === 'string' ? v.slice(0, n) : v === undefined || v === null ? undefined : String(v).slice(0, n);
  let url: string | undefined;
  try {
    const u = typeof f.url === 'string' ? new URL(f.url) : undefined;
    if (u && (u.protocol === 'https:' || u.protocol === 'http:')) url = u.href.slice(0, 500);
  } catch {
    // a finding's link that is not a URL is left out
  }
  return {
    id: str(f.id, 100) ?? '',
    pkg: str(f.pkg, 200) ?? '',
    installed: str(f.installed, 200) ?? '',
    fixed: str(f.fixed, 300),
    severity: (SEVERITY.has(String(f.severity)) ? f.severity : 'UNKNOWN') as ImageScanFinding['severity'],
    title: str(f.title, 300),
    url,
    target: str(f.target, 200),
    ...(f.kev === true ? { kev: true } : {}),
  };
}

function rowOut(r: ScanRow, withFindings: boolean) {
  const summary = json<ScanSummary>(r.summary, {
    counts: { CRITICAL: 0, HIGH: 0, MEDIUM: 0, LOW: 0, UNKNOWN: 0 },
    total: 0,
    scanner: '',
    truncated: false,
  });
  return {
    id: r.id,
    server_id: r.server_id,
    server_name: findResource('Server', r.server_id)?.name,
    ...summary,
    image: summary.ref ?? r.image,
    image_key: r.image,
    image_id: r.image_id ?? undefined,
    ts: r.ts,
    run_id: r.run_id ?? undefined,
    operator: r.operator ?? undefined,
    ...(withFindings
      ? { findings: rankFindings(withKev(json<ImageScanFinding[]>(r.findings, []).map(cleanFinding))), kev_list: kevList().source }
      : {}),
  };
}

// ---------------------------------------------------------------- known exploited vulnerabilities
/**
 * CISA's list of known exploited vulnerabilities, when a copy is on Core's disk: VIGIL_KEV_FILE, or kev.json in the
 * data folder (the catalogue's own JSON: { vulnerabilities: [{ cveID }] }, or a plain list of ids). Vigil never
 * fetches it; Trivy's own data marks findings too (the agent's knownExploited).
 */
let kevCache: { file: string; mtime: number; ids: Set<string> } | undefined;
function kevList(): { ids: Set<string>; source?: string } {
  const file = process.env.VIGIL_KEV_FILE || join(core.config.data_dir, 'kev.json');
  try {
    if (!existsSync(file)) return { ids: new Set() };
    const mtime = statSync(file).mtimeMs;
    if (kevCache?.file !== file || kevCache.mtime !== mtime) {
      const j = JSON.parse(readFileSync(file, 'utf8'));
      const list: unknown[] = Array.isArray(j) ? j : Array.isArray(j?.vulnerabilities) ? j.vulnerabilities : [];
      const ids = new Set<string>();
      for (const x of list.slice(0, 100_000)) {
        const id = typeof x === 'string' ? x : (x as { cveID?: unknown })?.cveID;
        if (typeof id === 'string' && id.length < 64) ids.add(id.toUpperCase());
      }
      kevCache = { file, mtime, ids };
    }
    return { ids: kevCache.ids, source: 'local' };
  } catch {
    return { ids: new Set() };
  }
}
/** Findings with Core's local KEV list laid over what the scanner said. */
function withKev(findings: ImageScanFinding[]): ImageScanFinding[] {
  const { ids } = kevList();
  if (!ids.size) return findings;
  return findings.map((f) => (f.kev || !ids.has(f.id.toUpperCase()) ? f : { ...f, kev: true }));
}

// ---------------------------------------------------------------- one scan, kept
export interface KeptScan {
  ok: boolean;
  scan_id?: string;
  image_id?: string;
  findings: ImageScanFinding[];
  counts?: ImageScanResult['counts'];
  total?: number;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Scan an image on a server into a run and keep the result (the newest few of each image). `wait`: a scan
 * already running on that server is waited for (up to half an hour) and this one holds the server's "scanning" while
 * it runs (a deploy's scan; ScanImage holds it itself and was refused with 409 when one ran).
 */
export async function scanAndKeep(
  s: Resource<'Server'>,
  image: string,
  ctx: ExecuteContext,
  o: { wait?: boolean } = {},
): Promise<KeptScan> {
  const target = { type: 'Server' as const, id: s.id };
  if (o.wait) {
    for (let n = 0; n < 360 && busyFor(target).scanning; n++) {
      if (ctx.signal.aborted) return { ok: false, findings: [] };
      await sleep(5_000);
    }
    markBusy(target, 'scanning', true);
  }
  try {
    const mark = ctx.update.mark();
    const r = await agent(s.id).call('image.scan', { image }, { timeout: 0, signal: ctx.signal, onEvent: ctx.update.onStream });
    ctx.update.settle(mark, r.logs);
    if (!r.logs.length || !r.logs.every((l) => l.success)) return { ok: false, findings: [] };
    const total = Object.values(r.counts).reduce((a, b) => a + b, 0);
    const summary: ScanSummary = {
      ref: image,
      counts: r.counts,
      total,
      scanner: r.scanner,
      scanner_version: r.scanner_version,
      db_updated_at: r.db_updated_at,
      os: r.os,
      truncated: r.truncated,
    };
    const findings = (Array.isArray(r.findings) ? r.findings : []).slice(0, 2000).map(cleanFinding);
    const id = newId();
    core.db.run(
      'INSERT INTO image_scans (id, server_id, image, image_id, ts, run_id, operator, summary, findings) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      id,
      s.id,
      imageKey(image),
      r.image_id ?? null,
      Date.now(),
      ctx.update.id,
      ctx.user.username,
      JSON.stringify(summary),
      JSON.stringify(findings),
    );
    // keep the newest few of each image
    core.db.run(
      'DELETE FROM image_scans WHERE server_id = ? AND image = ? AND id NOT IN (SELECT id FROM image_scans WHERE server_id = ? AND image = ? ORDER BY ts DESC LIMIT ?)',
      s.id,
      imageKey(image),
      s.id,
      imageKey(image),
      KEEP_PER_IMAGE,
    );
    scanAlert(getResource('Server', s.id), image, findings, id);
    return { ok: true, scan_id: id, image_id: r.image_id, findings: withKev(findings), counts: r.counts, total };
  } finally {
    if (o.wait) markBusy(target, 'scanning', false);
  }
}

// ---------------------------------------------------------------- the alert, and scans on a schedule
const SEVERITY_RANK = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'];

/** The findings an ImageVulnerabilities alert counts: those with a fix, at or above the server's severity. */
function fixableAtOrAbove(findings: ImageScanFinding[], severity: string): ImageScanFinding[] {
  const at = Math.max(0, SEVERITY_RANK.indexOf(severity));
  return findings.filter((f) => !!f.fixed && SEVERITY_RANK.indexOf(f.severity) >= 0 && SEVERITY_RANK.indexOf(f.severity) <= at);
}

/**
 * After a scan of an image on a server that scans its images: ImageVulnerabilities opens (one per image) when
 * findings with a fix reach the server's severity, and resolves when a later scan has none.
 */
function scanAlert(s: Resource<'Server'>, ref: string, findings: ImageScanFinding[], scan_id: string) {
  if (!s.config.scan_images) return;
  const key = imageKey(ref);
  const fix = fixableAtOrAbove(findings, s.config.scan_alert_severity);
  if (!fix.length) {
    resolveAlert({ type: 'Server', id: s.id }, 'ImageVulnerabilities', key, { data: { scan_id } });
    return;
  }
  const counts: Record<string, number> = {};
  for (const f of fix) counts[f.severity] = (counts[f.severity] ?? 0) + 1;
  raiseAlert(
    { type: 'Server', id: s.id },
    'ImageVulnerabilities',
    counts.CRITICAL ? 'Critical' : 'Warning',
    { key, image: ref, fixable: fix.length, counts, severity: s.config.scan_alert_severity, scan_id, server_name: s.name },
    { key },
  );
}

/** The images a server's running containers use, one reference per image (the same one each day: a name before an id). */
function imagesInUse(server_id: string): string[] {
  const seen = new Map<string, string>();
  const rank = (r: string) => `${r.startsWith('sha256:') || /^[0-9a-f]{12,64}$/.test(r) ? 1 : 0}${r}`;
  for (const c of containersOn(server_id)) {
    if (c.state !== 'running' || !validImage(c.image) || c.image.startsWith('-') || !inCareScope(c.name)) continue;
    const k = c.image_id || c.image;
    const cur = seen.get(k);
    if (!cur || rank(c.image) < rank(cur)) seen.set(k, c.image);
  }
  return [...seen.values()];
}

/** How often a server that scans its images has them scanned (a day; VIGIL_IMAGE_SCAN_EVERY_S for tests). */
const scanEveryMs = () => Math.max(1, Number(process.env.VIGIL_IMAGE_SCAN_EVERY_S) || 86_400) * 1000;
let schedule: ReturnType<typeof setInterval> | null = null;
let passing = false;

/** One pass: each server whose images are due is scanned, one image at a time, as whoever saved the server. */
async function scanDueServers() {
  if (passing) return;
  passing = true;
  try {
    for (const s of allResources('Server')) {
      const target = { type: 'Server' as const, id: s.id };
      if (!s.config.scan_images) {
        // turned off: its open alerts close quietly
        resolveAlert(target, 'ImageVulnerabilities', undefined, { send: false, data: { scans_off: true } });
        continue;
      }
      if (!s.config.enabled || !isConnected(s.id) || dockerOff(s.id)) continue;
      const last = (s.info as { images_scanned_at?: number }).images_scanned_at ?? 0;
      if (Date.now() - last < scanEveryMs()) continue;
      const runner = runnerFor(s);
      if (!runner) continue;
      const images = imagesInUse(s.id);
      // the pass is counted when it starts, so a failing one waits for the next day like any other
      updateInfo('Server', s.id, { images_scanned_at: Date.now() });
      for (const [i, image] of images.entries()) {
        // turned off (or gone) meanwhile: the pass stops
        if (!findResource('Server', s.id)?.config.scan_images) break;
        // a breather between scans (one asked by hand gets its turn), and a scan someone started goes first
        if (i) await new Promise((r) => setTimeout(r, 2_000));
        for (let n = 0; n < 360 && busyFor(target).scanning; n++) await new Promise((r) => setTimeout(r, 5_000));
        try {
          await startExecution('ScanImage', { server: s.id, image }, { user: runner, parent: SCHEDULED_SCAN }).done;
        } catch (e) {
          log.error(`Scheduled scan of ${image} on ${s.name} did not start: ${(e as Error).message}`);
        }
      }
      // an image no longer in use has nothing left to fix here
      const used = new Set(images.map(imageKey));
      for (const a of core.db.all<{ data: string }>(
        "SELECT data FROM alerts WHERE resolved = 0 AND type = 'ImageVulnerabilities' AND target_type = 'Server' AND target_id = ?",
        s.id,
      )) {
        const key = String(json<{ key?: string }>(a.data, {}).key ?? '');
        if (key && !used.has(key)) resolveAlert(target, 'ImageVulnerabilities', key, { data: { gone: true } });
      }
    }
  } finally {
    passing = false;
  }
}

export function startScanSchedule() {
  if (schedule) return;
  const pass = () => void scanDueServers().catch((e) => log.error('scheduled scans failed', e));
  schedule = setInterval(pass, Math.min(60_000, Math.max(1_000, scanEveryMs() / 4)));
  schedule.unref?.();
  // a server's settings saved (scans turned on): its first pass starts now, not at the next minute
  bus.on((e) => {
    if (e.type === 'resource' && e.target.type === 'Server' && !e.info && !e.deleted) setTimeout(pass, 1_000).unref?.();
  });
}

/** A scan by id, or the latest of an image on a server, for someone who may read that server (null: not scanned). */
function readScan(p: { id?: string; server?: string; image?: string }, user: User) {
  let row: ScanRow | undefined;
  if (p.id) row = core.db.get<ScanRow>('SELECT * FROM image_scans WHERE id = ?', p.id);
  else {
    const s = findResource('Server', String(p.server ?? ''));
    if (!s) throw new HttpError(404, { code: 'err.apps.noServerNamedServer', params: { server: p.server } });
    require_(user, { type: 'Server', id: s.id }, 'View');
    row = core.db.get<ScanRow>(
      'SELECT * FROM image_scans WHERE server_id = ? AND image = ? ORDER BY ts DESC LIMIT 1',
      s.id,
      imageKey(String(p.image ?? '')),
    );
    if (!row) return null;
  }
  // the same answer for a scan that does not exist and one on a server the caller cannot read
  if (!row || !findResource('Server', row.server_id) || !can(user, { type: 'Server', id: row.server_id }, 'View'))
    throw new HttpError(404, { code: 'err.scans.noSuchScan' });
  return rowOut(row, true);
}

export function registerScans() {
  core.db.sql.exec(`
    CREATE TABLE IF NOT EXISTS image_scans (
      id TEXT PRIMARY KEY, server_id TEXT NOT NULL, image TEXT NOT NULL, image_id TEXT, ts INTEGER NOT NULL,
      run_id TEXT, operator TEXT, summary TEXT NOT NULL, findings TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS image_scans_by_image ON image_scans (server_id, image, ts);
  `);

  execute('ScanImage', async (p: { server: string; image: string }, ctx) => {
    const s = getResource('Server', p.server);
    if (!validImage(p.image) || p.image.startsWith('-')) throw new HttpError(400, { code: 'err.scans.thatIsNotAnImageReference' });
    ctx.update.push({
      stage: 'Scan',
      command: `trivy image ${p.image}`,
      stdout: `Scanning ${p.image} on ${s.name}`,
      stderr: '',
      success: true,
      start_ts: Date.now(),
      end_ts: Date.now(),
    });
    const k = await scanAndKeep(s, p.image, ctx);
    if (!k.ok) return;
    // a scheduled scan stays marked as one
    return {
      other_data: JSON.stringify({ ...(ctx.parent ? { parent: ctx.parent } : {}), scan_id: k.scan_id, counts: k.counts, total: k.total }),
    };
  });

  read('GetImageScan', (p: { id?: string; server?: string; image?: string }, ctx) => readScan(p, ctx.user));

  // an image's findings as CSV, ranked (severity, then those with a fix, then the known exploited)
  read(
    'ExportImageScanCsv',
    (p: { id?: string; server?: string; image?: string }, ctx) => {
      const scan = readScan(p, ctx.user);
      if (!scan) throw new HttpError(404, { code: 'err.scans.thatImageHasNotBeenScanned' });
      const day = new Date(scan.ts).toISOString().slice(0, 10);
      const name = `${String(scan.image)
        .replace(/[^A-Za-z0-9._-]+/g, '_')
        .slice(0, 80)}-${day}.csv`;
      return { filename: name, content_type: 'text/csv', csv: findingsCsv(scan.findings ?? []), count: scan.findings?.length ?? 0 };
    },
    { summary: "An image's latest scan (or one scan by id) as CSV, most severe first" },
  );

  read('ListImageScans', (p: { server?: string; image?: string }, ctx) => {
    const servers = p.server ? [findResource('Server', p.server)].filter((s) => !!s) : allResources('Server');
    const readable = servers.filter((s) => can(ctx.user, { type: 'Server', id: s!.id }, 'View')).map((s) => s!.id);
    if (p.server && !readable.length) throw new HttpError(404, { code: 'err.apps.noServerNamedServer', params: { server: p.server } });
    if (!readable.length) return [];
    const marks = readable.map(() => '?').join(',');
    const rows = core.db.all<ScanRow>(
      `SELECT s.* FROM image_scans s JOIN (SELECT server_id, image, MAX(ts) AS ts FROM image_scans WHERE server_id IN (${marks}) GROUP BY server_id, image) l
         ON s.server_id = l.server_id AND s.image = l.image AND s.ts = l.ts ORDER BY s.ts DESC`,
      ...readable,
    );
    return rows.filter((r) => !p.image || r.image === imageKey(p.image)).map((r) => rowOut(r, false));
  });
}
