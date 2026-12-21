/**
 * Upgrades of Vigil itself (agents and Core): versions as semantic versioning reads them, the newest of a release
 * channel's tags, and what the browser and Core agree on about the channel and each agent.
 */
import { VERSION } from './index.ts';

export interface SemVer {
  major: number;
  minor: number;
  patch: number;
  /** the pre-release identifiers (`rc.1` → ['rc', '1']); empty for a release */
  pre: string[];
  raw: string;
}

const SEMVER =
  /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

/** A version like 1.2.3 or 1.2.3-rc.1 (a leading v is allowed, build metadata ignored); undefined for anything else. */
export function parseVersion(s: string | undefined | null): SemVer | undefined {
  const m = SEMVER.exec((s ?? '').trim());
  if (!m) return undefined;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    pre: m[4] ? m[4].split('.') : [],
    raw: (s ?? '').trim().replace(/^v/, ''),
  };
}

/** Semantic versioning's order: negative when a comes first, 0 when equal (build metadata ignored), positive after. */
export function compareSemver(a: string | SemVer, b: string | SemVer): number {
  const x = typeof a === 'string' ? parseVersion(a) : a;
  const y = typeof b === 'string' ? parseVersion(b) : b;
  if (!x || !y) throw new Error(`Not a version: ${!x ? String(a) : String(b)}`);
  for (const k of ['major', 'minor', 'patch'] as const) if (x[k] !== y[k]) return x[k] - y[k];
  // a release comes after its pre-releases
  if (!x.pre.length || !y.pre.length) return (x.pre.length ? -1 : 0) - (y.pre.length ? -1 : 0);
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i];
    const q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    const pn = /^\d+$/.test(p);
    const qn = /^\d+$/.test(q);
    if (pn && qn) {
      if (Number(p) !== Number(q)) return Number(p) - Number(q);
    } else if (pn !== qn) return pn ? -1 : 1;
    else if (p !== q) return p < q ? -1 : 1;
  }
  return 0;
}

/**
 * The newest version among a repository's tags: full versions only (1.2.3, never the moving 1.2, 1 or latest, never
 * a signature's sha256-… tag); pre-releases only when asked for.
 */
export function newestVersion(tags: string[], o: { prereleases?: boolean } = {}): string | undefined {
  let best: SemVer | undefined;
  for (const t of tags) {
    const v = parseVersion(t);
    if (!v || t.startsWith('v')) continue;
    if (v.pre.length && !o.prereleases) continue;
    if (!best || compareSemver(v, best) > 0) best = v;
  }
  return best?.raw;
}

/** Whether `to` is newer than `from` (false when either is not a version). */
export function isNewer(to: string | undefined, from: string | undefined): boolean {
  const a = parseVersion(to);
  const b = parseVersion(from);
  return !!a && !!b && compareSemver(a, b) > 0;
}

/**
 * Whether going from one version to another crosses a major version, as semantic versioning means it: the first
 * number changes, or, before 1.0, the second (0.1 → 0.2 may break as 1.x → 2.x does). Such an upgrade is only made
 * with a confirmation that names the Upgrade guide.
 */
export function crossesMajor(from: string, to: string): boolean {
  const a = parseVersion(from);
  const b = parseVersion(to);
  if (!a || !b) return true;
  if (a.major !== b.major) return true;
  return a.major === 0 && a.minor !== b.minor;
}

/** The release line a version belongs to, as the Upgrade guide names its sections: "1" from 1.0 on, "0.2" before. */
export const majorLine = (v: string) => {
  const p = parseVersion(v);
  return !p ? v : p.major === 0 ? `0.${p.minor}` : String(p.major);
};

/** The version this process runs: the image's (VIGIL_VERSION, set when the image was built), else the source's. */
export function runningVersion(
  env: Record<string, string | undefined> | undefined = (globalThis as { process?: { env: Record<string, string | undefined> } }).process
    ?.env,
): string {
  const v = env?.VIGIL_VERSION?.trim();
  return v && v !== '0.0.0-dev' && parseVersion(v) ? v.replace(/^v/, '') : VERSION;
}

/** The release channel as Core last read it (GetUpgradeStatus). */
export interface UpgradeChannel {
  /** the registry and repositories read, as image names (ghcr.io/mako-code/vigil-core) */
  core_image: string;
  agent_image: string;
  prereleases: boolean;
  allow_unsigned: boolean;
  /** when it was last read, and what went wrong then */
  checked_at?: number;
  /** the registry's own words (English) */
  error?: string;
  /** why, in Vigil's terms: the registry gave no token (it may be private), did not answer, or other */
  error_code?: 'private' | 'unreachable' | 'other';
  core?: { latest?: string; tags: number };
  agent?: { latest?: string; tags: number };
  /** whether Core checks once a day by itself (VIGIL_UPDATE_CHECK) */
  auto_check: boolean;
}

/** How an agent (or Core) runs, as far as an upgrade from the app goes. */
export interface UpgradeHow {
  /** container: from the vigil-agent (or vigil-core) image, upgradable here; embedded: inside Core; other: by hand */
  kind: 'container' | 'embedded' | 'other';
  /** the container's name, when it runs in one */
  container?: string;
  image?: string;
  /** why the app cannot upgrade it, in words (English: logs and the API) */
  reason?: string;
  /** that reason as a code the UI says in the person's language: no-container (`want` core or agent), other-image
   * (`container`, `image`), embedded, no-agent, not-connected (`name`), unknown; none for an error's own text */
  code?: 'no-container' | 'other-image' | 'embedded' | 'no-agent' | 'not-connected' | 'unknown';
  want?: 'core' | 'agent';
  name?: string;
  /** its container was made by `docker compose` (its labels say so): the file and service that name its image */
  compose?: { project: string; service: string; files: string[] };
  /** the version it was upgraded from by the app (the helper marks the container it makes) */
  upgraded_from?: string;
}

/** The compose project, service and files a container's labels name, when `docker compose` made it. */
export function composeOf(labels: Record<string, string> | null | undefined): UpgradeHow['compose'] {
  const l = labels ?? {};
  const project = l['com.docker.compose.project'];
  const service = l['com.docker.compose.service'];
  if (!project || !service) return undefined;
  const files = (l['com.docker.compose.project.config_files'] ?? '')
    .split(',')
    .map((f) => f.trim())
    .filter(Boolean);
  return { project, service, files };
}

/** A channel read's failure in Vigil's own terms (the registry's words stay beside it as a detail). */
export function channelErrorCode(message: string): 'private' | 'unreachable' | 'other' {
  if (/gave no token for .*\((401|403)\)|asks for a login|\b(401|403)\b/.test(message)) return 'private';
  if (/could not reach|timed? ?out|ENOTFOUND|ECONNREFUSED|EAI_AGAIN|did not answer/i.test(message)) return 'unreachable';
  return 'other';
}
