/**
 * Named volumes: their backups (a gzipped tar of the volume with a manifest beside it, in a folder on the server or in
 * S3), the rules that make them on a schedule, and the edits Vigil makes to a volume's files. This file is the
 * contract both ends share: the shapes, the agent methods, and the small pure helpers (names, ids, which backups a
 * rule's retention lets go, which volumes a rule takes).
 */
import type { Coded } from './i18n/core.ts';
import { trimTrailing } from './trim.ts';
import type { Log } from './entities.ts';
import type { ScheduleFormat } from './common.ts';
import { matchesPattern, patternProblem } from './text.ts';

/** what Docker accepts as a volume name (no comma: a name is put into `--mount type=volume,src=<name>`) */
export const VOLUME_NAME = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,254}$/;
const BACKUP_ID = /^(local|s3):([a-zA-Z0-9][a-zA-Z0-9_.-]{0,254})\/(\d{8}T\d{6}Z-[0-9a-f]{4})$/;

/** the largest text file Vigil writes into a volume (what the file viewer shows whole) */
export const VOLUME_TEXT_MAX = 256 * 1024;
/** the largest file uploaded into a volume */
export const VOLUME_UPLOAD_MAX = 512 * 1024 * 1024;

export type VolumeBackupDestination = 'local' | 's3';

/** S3 (or anything that speaks its API) for volume backups: the shape of Core's own database backups' settings. */
export interface VolumeBackupS3 {
  endpoint: string;
  bucket: string;
  region: string;
  prefix: string;
  access_key_id: string;
  secret_access_key: string;
  /** plain http (a MinIO on the same host); https otherwise */
  allow_http?: boolean;
}

/** The manifest written beside every archive. */
export interface VolumeBackupManifest {
  format: 'vigil-volume-backup';
  /** the manifest's format: may be encrypted, and lists its files */
  version: 2;
  id: string;
  volume: string;
  server: { id: string; name: string };
  created_at: number;
  finished_at: number;
  compression: 'gzip';
  /** the archive's file name, beside the manifest */
  archive: string;
  /** bytes of the .tar.gz */
  archive_size: number;
  /** bytes of the tar inside it */
  tar_size: number;
  /** sha256 of the .tar.gz, hex */
  sha256: string;
  driver?: string;
  labels: Record<string, string>;
  /** the containers that mounted it when it was backed up */
  containers: string[];
  /** the ones stopped for the backup (and started again after) */
  stopped: string[];
  /** the rule that made it (its retention only ever lets go of its own backups) */
  rule?: string;
  /** who started it */
  by?: string;
  /** encrypted with the backup key of this id; none: an unencrypted archive */
  encryption?: { key_id: string };
  /** how many entries it holds (files, folders, links) */
  entries?: number;
}

/** One entry of a backup's file list: its path, its kind (file, dir, link, hard link, pipe), its size. */
export type BackupFileRow = [path: string, kind: 'f' | 'd' | 'l' | 'h' | 'p', size: number];
/** the most entries a manifest lists (beyond that, a backup's files are read from its archive) */
export const MANIFEST_FILES_MAX = 200_000;

/** One entry of a folder in a backup, as ListVolumeBackupFiles answers it. */
export interface BackupFolderEntry {
  name: string;
  kind: 'file' | 'dir' | 'link' | 'hardlink' | 'pipe';
  size: number;
  /** a folder: how many entries are right inside it */
  count?: number;
}

export interface VolumeBackup extends Omit<VolumeBackupManifest, 'encryption'> {
  destination: VolumeBackupDestination;
  /** where it is, in words: a path on the server or s3://bucket/key */
  where: string;
  /** encrypted: the key's id and the archive's header (base64), from which Core unwraps the file key for a restore */
  encryption?: { key_id: string; header: string };
}

/** What an agent is handed to open an encrypted backup: the one backup's file key Core unwrapped (base64). */
export interface BackupOpen {
  file_key: string;
  key_id: string;
}

/** Where a backup is, as the agent's methods take it. */
export interface BackupRef {
  server_id: string;
  id: string;
  s3?: VolumeBackupS3;
  /** set for an encrypted backup when it is to be opened */
  open?: BackupOpen;
  /** an encrypted backup (its files' names end in .vgb), when it is not opened (a delete, a download as stored) */
  encrypted?: boolean;
}

/** A rule: which volumes, when, how many to keep, where. */
export interface VolumeBackupRule {
  id: string;
  enabled: boolean;
  /** names, wildcards (`data-*`) or a regex between backslashes, comma separated (a batch pattern) */
  volumes: string;
  schedule_format: ScheduleFormat;
  schedule: string;
  /** keep the newest N of this rule's backups of a volume (0: no count) */
  keep_last: number;
  /** keep the ones younger than N days (0: no age) */
  keep_days: number;
  destination: VolumeBackupDestination;
  /** stop the containers that use a volume while it is copied, and start them after */
  stop_containers: boolean;
}

/** What GetVolumeBackupSettings answers: never the S3 secret. */
export interface VolumeBackupSettings {
  rules: (VolumeBackupRule & { next_run?: number; schedule_error?: string })[];
  s3: (Omit<VolumeBackupS3, 'secret_access_key' | 'access_key_id'> & { access_key_id?: string; secret_set: boolean }) | null;
  /** the folder on the server that local backups go to */
  dir?: string;
  saved_by?: string;
  /** whether a backup made now is encrypted (Settings › Backups) */
  encrypt?: boolean;
}

// ------------------------------------------------------------------ ids and names
export function backupStamp(at: Date, rand: string): string {
  return `${at
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '')}-${rand}`;
}
export const backupId = (dest: VolumeBackupDestination, volume: string, stamp: string) => `${dest}:${volume}/${stamp}`;
/** An id from ListVolumeBackups, read back; anything else is refused. */
export function parseBackupId(id: string): { destination: VolumeBackupDestination; volume: string; stamp: string } | null {
  const m = BACKUP_ID.exec(String(id ?? ''));
  return m ? { destination: m[1] as VolumeBackupDestination, volume: m[2]!, stamp: m[3]! } : null;
}
/** When a stamp was made (ms). */
export function stampTime(stamp: string): number {
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z/.exec(stamp);
  return m ? Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!) : 0;
}

/**
 * A path inside a volume as Vigil writes to it: relative, no `.` or `..` part, no empty part, no NUL or line break,
 * at most 4096 bytes. Returns the clean form (`a/b/c`) or throws in words. '' is the volume's top (`allowTop`).
 */
export function volumePath(path: string, o: { allowTop?: boolean } = {}): string {
  const raw = String(path ?? '');
  if (/[\0\n\r]/.test(raw)) throw new Error('A path in a volume has no NUL or line break in it');
  const rel = trimTrailing(raw.replace(/^\/+/, ''), '/');
  if (!rel) {
    if (o.allowTop) return '';
    throw new Error('Name a file or folder in the volume');
  }
  const parts = rel.split('/');
  if (parts.some((x) => x === '' || x === '.' || x === '..'))
    throw new Error('Paths may not leave the volume (no "..", "." or empty part)');
  if (new TextEncoder().encode(rel).length > 4096 || parts.some((x) => new TextEncoder().encode(x).length > 255))
    throw new Error('That path is too long');
  return rel;
}

// ------------------------------------------------------------------ rules
/** Which of these volumes a rule backs up. */
export function ruleVolumes(rule: Pick<VolumeBackupRule, 'volumes'>, names: string[]): string[] {
  return names.filter((n) => VOLUME_NAME.test(n) && matchesPattern(n, rule.volumes));
}

/** What is wrong with a rule, in words, or undefined. The schedule is checked by Core (toCron). */
export function ruleProblem(r: Partial<VolumeBackupRule>): Coded | undefined {
  if (!String(r.volumes ?? '').trim()) return { code: 'err.volumes.ruleVolumes' };
  const p = patternProblem(String(r.volumes));
  if (p) return { code: 'err.volumes.rulePattern', params: { detail: p } };
  if (!String(r.schedule ?? '').trim()) return { code: 'err.volumes.ruleWhen' };
  for (const k of ['keep_last', 'keep_days'] as const) {
    const v = r[k] ?? 0;
    if (!Number.isInteger(v) || v < 0 || v > 100_000) return { code: 'err.volumes.ruleKeep', params: { field: k } };
  }
  if (r.destination !== 'local' && r.destination !== 's3') return { code: 'err.volumes.ruleWhere' };
  return undefined;
}

/**
 * The backups retention lets go: a backup is kept while it is one of the newest `keep_last` or younger than
 * `keep_days` days; with neither set, all are kept. Only the backups given (one rule's, of one volume) are looked at.
 */
export function expiredBackups<T extends { created_at: number }>(
  list: T[],
  keep: { keep_last?: number; keep_days?: number },
  now = Date.now(),
): T[] {
  const last = Math.max(0, Math.floor(keep.keep_last ?? 0));
  const days = Math.max(0, keep.keep_days ?? 0);
  if (!last && !days) return [];
  const newest = [...list].sort((a, b) => b.created_at - a.created_at);
  return newest.filter((b, i) => {
    const byCount = last > 0 && i < last;
    const byAge = days > 0 && now - b.created_at < days * 86_400_000;
    return !byCount && !byAge;
  });
}

// ------------------------------------------------------------------ the agent's methods
/** A volume a restore cleared and did not fill. */
export interface HalfVolume {
  /** the restore's run, or a name of the agent's own for one whose Core did not say */
  id: string;
  /** the backup only part of which is in it */
  backup: string;
  left_stopped: boolean;
  new: boolean;
}

/**
 * Streams: `volume.backup.read` emits `{ seq, data }` chunks (base64) and waits while more than 8 are not acknowledged
 * (the caller sends `{ ack: seq }` as input). `docker.volume.upload` emits `{ ready: true }` once it takes input, then
 * takes `{ seq, data }` chunks and `{ end: true }` and emits `{ ack: seq }` once each is written.
 */
export interface VolumeAgentMethods {
  /** tar the volume (a read-only helper), gzip, hash, write archive and manifest to the destination; streamed */
  'volume.backup': {
    p: {
      name: string;
      server: { id: string; name: string };
      stamp: string;
      destination: VolumeBackupDestination;
      s3?: VolumeBackupS3;
      stop?: boolean;
      rule?: string;
      by?: string;
      /** encrypt to this backup key (its public half, base64): the agent never holds what opens it */ encrypt?: {
        key_id: string;
        public: string;
        /** the file key Core chose (base64), which Core checks the header wraps */ file_key?: string;
      };
      /** the id Core asks `volume.outcome` for */ run?: string;
    };
    /** half: it was refused, since a restore left the volume half filled */
    r: { backup?: VolumeBackup; logs: Log[]; half?: HalfVolume };
  };
  'volume.backup.dir': { p: Record<string, never>; r: { dir: string } };
  'volume.backup.delete': { p: BackupRef; r: { ok: true } };
  /** checksum first, every entry checked, then the volume emptied and the archive extracted; streamed */
  'volume.restore': {
    p: BackupRef & {
      sha256: string;
      target: string;
      create: boolean;
      labels?: Record<string, string>;
      stop?: boolean;
      /** bytes of the .tar.gz, as recorded (an S3 download is held to it) */ archive_size?: number;
      run?: string;
    };
    /**
     * incomplete: the volume was cleared and holds only part of the backup; left_stopped: something is down for it; new:
     * it is a volume this restore made, and could not be removed again
     */
    r: { logs: Log[]; incomplete?: boolean; left_stopped?: boolean; new?: boolean };
  };
  /**
   * How a backup or restore ended whose answer Core could not hear (its connection was lost, or Core or the agent was
   * started again): one still at work is waited for. The agent keeps the last 50 answers.
   * keep: a person says that the volume this restore (or a half's id) left half filled is fine as it is. What was
   * stopped for it is started; found says whether it was still half.
   */
  'volume.outcome': {
    p: { run: string; keep?: boolean };
    r: {
      found: boolean;
      backup?: VolumeBackup;
      logs?: Log[];
      incomplete?: boolean;
      left_stopped?: boolean;
      new?: boolean;
      half?: HalfVolume;
      /** the agent was killed meanwhile: the logs say so, and come after those Core heard */ after?: boolean;
    };
  };
  /** the stored file as it is (encrypted ones stay encrypted); streamed */
  'volume.backup.read': { p: BackupRef; r: { size: number } };
  /** a folder of a backup: from its manifest's list, or (older backups) read from its archive */
  'volume.backup.files': {
    p: BackupRef & { path: string };
    /** here: how many entries this folder has, when that is more than one answer holds (the first 20 000 are here) */
    r: { entries: BackupFolderEntry[]; total: number; from: 'manifest' | 'archive'; here?: number };
  };
  /** what restoring these paths would write, and what of it is already in the target volume */
  'volume.backup.plan': {
    p: BackupRef & { paths: string[]; into: string; target: string };
    r: {
      files: number;
      dirs: number;
      links: number;
      bytes: number;
      existing: string[];
      existing_count: number;
      links_in_the_way: string[];
    };
  };
  /** chosen files and folders of a backup into a volume (at their place, or under `into`); streamed */
  'volume.backup.extract': {
    p: BackupRef & {
      sha256: string;
      archive_size?: number;
      paths: string[];
      into: string;
      target: string;
      overwrite: boolean;
      run?: string;
    };
    r: { logs: Log[] };
  };
  /** one file of a backup, streamed as `volume.backup.read` is */
  'volume.backup.file': { p: BackupRef & { path: string }; r: { size: number } };
  'docker.volume.write': { p: { name: string; path: string; contents: string }; r: { size: number } };
  'docker.volume.mkdir': { p: { name: string; path: string }; r: { ok: true } };
  'docker.volume.move': { p: { name: string; from: string; to: string }; r: { ok: true } };
  'docker.volume.delete': { p: { name: string; path: string }; r: { ok: true } };
  'docker.volume.upload': { p: { name: string; path: string; size: number }; r: { size: number } };
}
