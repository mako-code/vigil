/**
 * Scans that block updates: a vulnerability policy (Core's, in Settings, and an app's own), what a
 * scan's findings come to under it, the order findings are shown in, and a scan's findings as CSV.
 *
 * A policy blocks at a severity (none, critical, high or medium: that one or worse), optionally only for findings
 * with a fix, and applies to updates only (auto updates and newer tags) or to every deploy. Its ignore list is
 * written like a .trivyignore: one id a line, an optional `exp:YYYY-MM-DD` after which it counts again, and a
 * reason after `#` (or on the comment line above it).
 *
 * An app or deployment with its own policy uses its own severity, fixable-only and reach; the ignore lists add up
 * (an id ignored in Settings stays ignored everywhere).
 */
import type { ImageScanFinding } from './protocol.ts';

export const SCAN_BLOCK_SEVERITIES = ['none', 'CRITICAL', 'HIGH', 'MEDIUM'] as const;
export type ScanBlockAt = (typeof SCAN_BLOCK_SEVERITIES)[number];

export interface ScanPolicy {
  /** the severity that blocks (and worse); none: nothing is blocked */
  block_at: ScanBlockAt;
  /** only findings with a fix out block */
  fixable_only: boolean;
  /** every deploy is scanned first, not only updates (auto updates and newer tags) */
  every_deploy: boolean;
  /** .trivyignore lines: `CVE-2026-1234 exp:2026-12-31 # why` */
  ignore: string;
}
export const DEFAULT_SCAN_POLICY: ScanPolicy = { block_at: 'none', fixable_only: false, every_deploy: false, ignore: '' };

/** An app's or deployment's policy fields, as their configs carry them. */
export interface ScanPolicyFields {
  scan_policy_own?: boolean;
  scan_block_severity?: ScanBlockAt;
  scan_fixable_only?: boolean;
  scan_every_deploy?: boolean;
  scan_ignore?: string;
}

export interface IgnoreEntry {
  id: string;
  /** YYYY-MM-DD: ignored through that day, counted again after it */
  until?: string;
  reason?: string;
  /** the line it was written on (1-based) */
  line: number;
}

const ID = /^[A-Za-z][A-Za-z0-9._:-]{1,99}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Read an ignore list; a line that does not read is named in `problems` and left out. */
export function parseIgnoreList(text: string): { entries: IgnoreEntry[]; problems: string[] } {
  const entries: IgnoreEntry[] = [];
  const problems: string[] = [];
  let note: string | undefined;
  for (const [i, raw] of String(text ?? '')
    .split('\n')
    .entries()) {
    const line = raw.trim();
    if (!line) {
      note = undefined;
      continue;
    }
    if (line.startsWith('#')) {
      note = line.replace(/^#+\s*/, '') || undefined;
      continue;
    }
    const hash = line.indexOf('#');
    const body = (hash >= 0 ? line.slice(0, hash) : line).trim();
    const reason = (hash >= 0 ? line.slice(hash + 1).trim() : '') || note;
    note = undefined;
    const [id, ...rest] = body.split(/\s+/);
    if (!id || !ID.test(id)) {
      problems.push(`Line ${i + 1}: "${clip(id || body)}" is not a vulnerability id`);
      continue;
    }
    let until: string | undefined;
    let bad = false;
    for (const w of rest) {
      const m = /^(?:exp:|until:|until=|exp=)?(\d{4}-\d{2}-\d{2})$/.exec(w);
      if (m && DAY.test(m[1]!) && !Number.isNaN(Date.parse(`${m[1]}T00:00:00Z`))) until = m[1];
      else {
        problems.push(`Line ${i + 1}: "${clip(w)}" is not a date (write exp:2026-12-31)`);
        bad = true;
      }
    }
    if (bad) continue;
    entries.push({ id: id.toUpperCase(), ...(until ? { until } : {}), ...(reason ? { reason: reason.slice(0, 300) } : {}), line: i + 1 });
  }
  return { entries, problems };
}
const clip = (s: string) => (s.length > 40 ? `${s.slice(0, 40)}…` : s);

/** Whether an entry still holds on a day (its `until` day is the last one it does). */
export const ignoreHolds = (e: IgnoreEntry, now = Date.now()) => !e.until || Date.parse(`${e.until}T23:59:59.999Z`) >= now;

/** The policy an app works under: its own when it has one, else Core's; the ignore lists add up. */
export function effectivePolicy(global: ScanPolicy, own: ScanPolicyFields | undefined): ScanPolicy & { own: boolean } {
  if (!own?.scan_policy_own) return { ...global, own: false };
  const ignore = [global.ignore, own.scan_ignore ?? ''].filter((x) => x.trim()).join('\n');
  return {
    block_at: own.scan_block_severity ?? 'none',
    fixable_only: !!own.scan_fixable_only,
    every_deploy: !!own.scan_every_deploy,
    ignore,
    own: true,
  };
}

const RANK = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'UNKNOWN'];
/** Severity first, then those with a fix, then the known exploited, then by id and package. */
export function rankFindings<T extends ImageScanFinding>(findings: T[]): T[] {
  const r = (s: string) => (RANK.indexOf(s) < 0 ? RANK.length : RANK.indexOf(s));
  return [...findings].sort(
    (a, b) =>
      r(a.severity) - r(b.severity) ||
      (a.fixed ? 0 : 1) - (b.fixed ? 0 : 1) ||
      (a.kev ? 0 : 1) - (b.kev ? 0 : 1) ||
      a.id.localeCompare(b.id) ||
      a.pkg.localeCompare(b.pkg),
  );
}

export interface PolicyVerdict {
  /** what breaks the policy (ranked) */
  blocking: ImageScanFinding[];
  /** what would have, but the ignore list holds it */
  ignored: (ImageScanFinding & { reason?: string; until?: string })[];
  /** ignore entries past their day that matched a finding (counted again) */
  expired: IgnoreEntry[];
}

/** What a scan's findings come to under a policy. */
export function judgeFindings(findings: ImageScanFinding[], policy: ScanPolicy, now = Date.now()): PolicyVerdict {
  if (policy.block_at === 'none') return { blocking: [], ignored: [], expired: [] };
  const at = RANK.indexOf(policy.block_at);
  const { entries } = parseIgnoreList(policy.ignore);
  const blocking: ImageScanFinding[] = [];
  const ignored: PolicyVerdict['ignored'] = [];
  const expired = new Map<string, IgnoreEntry>();
  for (const f of findings) {
    const r = RANK.indexOf(f.severity);
    if (r < 0 || r > at || r === 4) continue;
    if (policy.fixable_only && !f.fixed) continue;
    const mine = entries.filter((e) => e.id === f.id.toUpperCase());
    const holding = mine.find((e) => ignoreHolds(e, now));
    if (holding) {
      ignored.push({ ...f, ...(holding.reason ? { reason: holding.reason } : {}), ...(holding.until ? { until: holding.until } : {}) });
      continue;
    }
    for (const e of mine) expired.set(`${e.id}|${e.line}`, e);
    blocking.push(f);
  }
  return { blocking: rankFindings(blocking), ignored: rankFindings(ignored), expired: [...expired.values()] };
}

/** "2 critical vulnerabilities with fixes" / "1 high or critical vulnerability" */
export function blockingWords(blocking: ImageScanFinding[], policy: Pick<ScanPolicy, 'block_at' | 'fixable_only'>): string {
  const n = blocking.length;
  const sev = policy.block_at === 'CRITICAL' ? 'critical' : policy.block_at === 'HIGH' ? 'high or critical' : 'medium or worse';
  const kinds = new Set(blocking.map((f) => f.severity));
  const what = kinds.size === 1 ? [...kinds][0]!.toLowerCase() : sev;
  return `${n} ${what} ${n === 1 ? 'vulnerability' : 'vulnerabilities'}${policy.fixable_only ? (n === 1 ? ' with a fix' : ' with fixes') : ''}`;
}

/** The ids a message names (the first few, then how many more). */
export function idsWords(blocking: ImageScanFinding[], max = 4): string {
  const ids = [...new Set(blocking.map((f) => f.id))];
  return ids.length <= max ? ids.join(', ') : `${ids.slice(0, max).join(', ')} and ${ids.length - max} more`;
}

const cell = (v: unknown) => {
  const s = v === undefined || v === null ? '' : String(v);
  // a cell a spreadsheet would read as a formula is written as text
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};
/** A scan's findings as CSV, ranked, one finding a row. */
export function findingsCsv(findings: ImageScanFinding[]): string {
  const head = ['severity', 'id', 'known_exploited', 'package', 'installed', 'fixed_in', 'target', 'title', 'url'];
  const rows = rankFindings(findings).map((f) =>
    [f.severity, f.id, f.kev ? 'yes' : '', f.pkg, f.installed, f.fixed ?? '', f.target ?? '', f.title ?? '', f.url ?? '']
      .map(cell)
      .join(','),
  );
  return `${[head.join(','), ...rows].join('\r\n')}\r\n`;
}
