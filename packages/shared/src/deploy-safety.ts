/**
 * Deploy safety, the parts both ends and the browser share: which status codes pass a probe, how a ref pattern
 * matches a branch or tag, and the triggers an app, build, repo or sync deploys on (with the sentence that says so).
 */

/** `200-399`, `200,204`, `2xx` → inclusive ranges. Empty or unreadable means 200-399. */
export function statusRanges(expect: string | undefined): [number, number][] {
  const out: [number, number][] = [];
  for (const part of (expect ?? '').split(/[,\s]+/).filter(Boolean)) {
    const xx = /^([1-5])xx$/i.exec(part);
    if (xx) {
      out.push([Number(xx[1]) * 100, Number(xx[1]) * 100 + 99]);
      continue;
    }
    const m = /^(\d{3})(?:-(\d{3}))?$/.exec(part);
    if (!m) continue;
    const lo = Number(m[1]);
    const hi = m[2] ? Number(m[2]) : lo;
    out.push([Math.min(lo, hi), Math.max(lo, hi)]);
  }
  return out.length ? out : [[200, 399]];
}

/**
 * A plain git ref name, as every execution that takes a `ref` checks it: no leading dash, no `..`, word characters
 * and `. / + @ -` only, at most 200 characters. a ref a delivery names is checked with it before any
 * pattern is matched against it.
 */
export const REF_NAME = /^(?!-)(?!.*\.\.)[\w./+@-]{1,200}$/;
export const isRefName = (ref: unknown): ref is string => typeof ref === 'string' && REF_NAME.test(ref);

/** What a saved ref pattern may be (longer, or with more wildcards, is refused on save and never matches). */
export const REF_PATTERN_MAX = 200;
export const REF_PATTERN_MAX_WILDCARDS = 8;

type PatternToken =
  | { k: 'lit'; c: string }
  /** `?`: one character, not a slash */
  | { k: 'one' }
  /** `[...]`: one character, matched against each item in turn */
  | { k: 'class'; neg: boolean; items: (string | [string, string])[] }
  /** `*` (stops at a slash) or `**` (does not) */
  | { k: 'star'; slash: boolean };

/** How many wildcards a pattern has: each run of stars and each `?`. */
export function refPatternWildcards(pattern: string): number {
  let n = 0;
  for (let i = 0; i < pattern.length; i++) {
    if (pattern[i] === '?') n++;
    else if (pattern[i] === '*') {
      n++;
      while (pattern[i + 1] === '*') i++;
    }
  }
  return n;
}

/** Why a ref pattern cannot be saved, or undefined when it can. */
export function refPatternProblem(pattern: string): string | undefined {
  const p = pattern.trim();
  if (p.length > REF_PATTERN_MAX) return `a ref pattern is at most ${REF_PATTERN_MAX} characters (this one has ${p.length})`;
  const w = refPatternWildcards(p);
  if (w > REF_PATTERN_MAX_WILDCARDS)
    return `a ref pattern has at most ${REF_PATTERN_MAX_WILDCARDS} wildcards (* ** ?); ${p.slice(0, 40)}${p.length > 40 ? '…' : ''} has ${w}`;
  return undefined;
}

/** The pattern as tokens, or undefined when a class cannot be read (a range backwards): then it is matched literally. */
function tokens(p: string): PatternToken[] | undefined {
  const out: PatternToken[] = [];
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    if (c === '*') {
      let slash = false;
      while (p[i + 1] === '*') {
        slash = true;
        i++;
      }
      // a star next to a star adds nothing: keep the wider one
      const prev = out[out.length - 1];
      if (prev?.k === 'star') prev.slash ||= slash;
      else out.push({ k: 'star', slash });
    } else if (c === '?') out.push({ k: 'one' });
    else if (c === '[') {
      const end = p.indexOf(']', i + 1);
      if (end < 0) {
        out.push({ k: 'lit', c });
        continue;
      }
      let body = p.slice(i + 1, end);
      const neg = body[0] === '!' || body[0] === '^';
      if (neg) body = body.slice(1);
      const items: (string | [string, string])[] = [];
      for (let j = 0; j < body.length; j++) {
        if (body[j + 1] === '-' && j + 2 < body.length) {
          if (body[j] > body[j + 2]) return undefined;
          items.push([body[j], body[j + 2]]);
          j += 2;
        } else items.push(body[j]);
      }
      out.push({ k: 'class', neg, items });
      i = end;
    } else out.push({ k: 'lit', c });
  }
  return out;
}

const takes = (t: PatternToken, ch: string): boolean => {
  if (t.k === 'lit') return t.c === ch;
  if (t.k === 'one') return ch !== '/';
  if (t.k === 'class') {
    let hit = false;
    for (const x of t.items) if (typeof x === 'string' ? x === ch : ch >= x[0] && ch <= x[1]) hit = true;
    return hit !== t.neg;
  }
  return false;
};

/**
 * A ref pattern as git hosts write them: `main`, `release/*`, `v*`, `v[0-9]*`. `*` stops at a slash, `**` does not,
 * `?` is one character, `[...]` a class (`[!...]` or `[^...]` negated). Anything else is literal.
 *
 * No regex. The pattern is run as a set of positions over the ref, one character at a time (each class
 * matched against that character), so a match costs at most the ref's length times the pattern's, whatever the
 * pattern; there is no backtracking. A pattern over REF_PATTERN_MAX characters or REF_PATTERN_MAX_WILDCARDS
 * wildcards (saving refuses one) matches nothing.
 */
export function refMatches(pattern: string, ref: string): boolean {
  const p = pattern.trim();
  if (!p || typeof ref !== 'string') return false;
  if (refPatternProblem(p)) return false;
  const toks = tokens(p);
  if (!toks) return p === ref;
  const n = toks.length;
  // positions the pattern may be at; a star may also be passed over without taking anything
  const close = (at: Uint8Array<ArrayBuffer>) => {
    for (let s = 0; s < n; s++) if (at[s] && toks[s].k === 'star') at[s + 1] = 1;
    return at;
  };
  let cur = new Uint8Array(n + 1);
  cur[0] = 1;
  close(cur);
  for (let i = 0; i < ref.length; i++) {
    const ch = ref[i];
    const next = new Uint8Array(n + 1);
    let any = false;
    for (let s = 0; s < n; s++) {
      if (!cur[s]) continue;
      const t = toks[s];
      const to = t.k === 'star' ? (t.slash || ch !== '/' ? s : -1) : takes(t, ch) ? s + 1 : -1;
      if (to < 0) continue;
      next[to] = 1;
      any = true;
    }
    if (!any) return false;
    cur = close(next);
  }
  return cur[n] === 1;
}

/** What deploys a resource from its git host, as saved (`deploy_on`). */
export interface DeployOn {
  push: string[];
  tags: string[];
  releases: boolean;
  prereleases: boolean;
  manual: boolean;
  /**
   * Pushes and releases the GitHub App hears run it too. Off by default: installing the app arms nothing
   * nobody pointed at it (its own signed webhook always can). The deploy wizard turns it on for what it makes from
   * the app's repositories.
   */
  github_app: boolean;
  /** a signed request from CI deploys it (an app; off by default) */
  ci: boolean;
  /**
   * Vigil asks the repository for new commits (and tags, and releases through the GitHub App) on a schedule and runs
   * what a push would: for a Vigil no git host can reach. Apps and builds; off by default.
   */
  poll: boolean;
  /** how often, in seconds: 0 is Core's resource poll interval (VIGIL_RESOURCE_POLL_INTERVAL_S), else at least 60 */
  poll_interval_s: number;
}

/** How a resource's Check for new commits stands, for its page (GetPushDelivery's `poll`). */
export interface PollState {
  /** its repository is checked (its own switch, or the GitHub App's checking for what takes the app's pushes) */
  on: boolean;
  via?: 'poll' | 'github-app';
  /** how often, in seconds */
  every_s?: number;
  checked_at?: number;
  /** when the next check is due (none: Core has not scheduled it yet) */
  next_at?: number;
  /** when a check last found something that ran */
  found_at?: number;
  /** where each branch and tag is has been noted for what it deploys now (false: the next check only notes it) */
  noted?: boolean;
  /** why the last check failed, in English, and by its code */
  error?: string;
  error_said?: { code: string; params?: Record<string, unknown> };
  /** failures in a row */
  fails?: number;
}

/** the shortest time between two checks of a repository for new commits, in seconds */
export const POLL_FLOOR_S = 60;
/** the longest (a day) */
export const POLL_CEILING_S = 86_400;
/** How often a resource's repository is checked, in seconds: its own interval, else Core's, never under the floor. */
export const pollEvery = (on: Partial<DeployOn> | undefined, coreInterval: number): number =>
  Math.min(POLL_CEILING_S, Math.max(POLL_FLOOR_S, on?.poll_interval_s || coreInterval || 300));

/**
 * The triggers in effect. An old config (or one that names no trigger) deploys on pushes to its branch, as before
 * `deploy_on` existed; naming tags or releases without pushes means only those; `manual` means no event deploys (and
 * no CI request either).
 */
export function effectiveTriggers(on: Partial<DeployOn> | undefined, branch: string): DeployOn {
  const t: DeployOn = {
    push: [...(on?.push ?? [])].map((x) => x.trim()).filter(Boolean),
    tags: [...(on?.tags ?? [])].map((x) => x.trim()).filter(Boolean),
    releases: !!on?.releases,
    prereleases: !!on?.prereleases,
    manual: !!on?.manual,
    github_app: !!on?.github_app,
    ci: !!on?.ci,
    poll: !!on?.poll,
    poll_interval_s: on?.poll_interval_s ?? 0,
  };
  if (t.manual)
    return {
      push: [],
      tags: [],
      releases: false,
      prereleases: false,
      manual: true,
      github_app: false,
      ci: false,
      poll: false,
      poll_interval_s: t.poll_interval_s,
    };
  if (!t.push.length && !t.tags.length && !t.releases) t.push = [branch || 'main'];
  return t;
}

export const isPattern = (p: string) => /[*?[]/.test(p);
const list = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} or ${xs[xs.length - 1]}`);
/** a tag a pattern would take, for the sentence: `v*` → v1.2.3 */
export function exampleTag(p: string): string {
  if (!isPattern(p)) return p;
  const prefix = p.split(/[*?[]/, 1)[0]!;
  return /^v$/i.test(prefix) || prefix === '' ? `${prefix || 'v'}1.2.3` : `${prefix}1.2.3`;
}

/** The triggers in a sentence: "Deploys when a tag like v1.2.3 is pushed, and on every push to main." */
/** What a push the GitHub App hears does to a blueprint that takes them (never an apply, which a person reviews). */
export const SYNC_FROM_APP = '; from the GitHub App, a push refreshes its pending changes for review';

export function describeTriggers(t: DeployOn, verb = 'Deploys', o: { app?: string } = {}): string {
  if (t.manual) return `${verb} only when someone runs it (or a workflow does).`;
  const parts: string[] = [];
  if (t.tags.length) {
    const exact = t.tags.filter((x) => !isPattern(x));
    const pats = t.tags.filter(isPattern);
    if (pats.length) parts.push(`when a tag like ${list(pats.map(exampleTag))} is pushed`);
    if (exact.length) parts.push(`when the tag ${list(exact)} is pushed`);
  }
  if (t.releases) parts.push(t.prereleases ? 'when a release or pre-release is published' : 'when a release is published');
  if (t.push.length) {
    const exact = t.push.filter((x) => !isPattern(x));
    const pats = t.push.filter(isPattern);
    if (exact.length) parts.push(`on every push to ${list(exact)}`);
    if (pats.length) parts.push(`on pushes to branches like ${list(pats)}`);
  }
  if (!parts.length) return `${verb} only when someone runs it.`;
  // whether the GitHub App's deliveries count, in the same sentence (said only when they do)
  const from = t.github_app ? (o.app ?? ', from its own webhook or the GitHub App') : '';
  // and a signed request from CI, said only when it is on
  const ci = t.ci ? ' A signed request from CI deploys it too.' : '';
  return `${verb} ${parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')}, and ${parts[parts.length - 1]}`}${from}.${ci}`;
}

/** A deployed ref in a line: "v1.4.2 · abc1234" (a tag), "main · abc1234" (a branch), or the commit alone. */
export function refLine(ref: { kind?: string; name?: string } | undefined, commit?: string): string {
  const c = commit ? commit.slice(0, 7) : '';
  if (ref?.kind === 'commit') return c || (ref.name ?? '').slice(0, 7);
  if (!ref?.name) return c;
  return c ? `${ref.name} · ${c}` : ref.name;
}

/** What a deploy history entry ran, as ListAppDeployHistory gives it. */
export interface DeployHistoryEntry {
  id: string;
  ts: number;
  run_id?: string;
  /** an image app's image as written, and the digest it ran when the registry gave one */
  image?: string;
  digest?: string;
  /** an app's commit, files and environment, and the images a CI handed it */
  commit?: string;
  files?: { path: string; contents: string }[];
  environment?: string;
  images?: Record<string, string>;
  ref?: { kind: string; name: string };
  /** each service's image as it ran, kept since 1.1.4 */
  ran?: Record<string, RanImage>;
}
/** The image a service of a deploy ran: as its compose names it, its digest when it came from a registry, and its id. */
export interface RanImage {
  image: string;
  digest?: string;
  id?: string;
}

/** Whether two history entries ran the same release (the same image, or the same commit, files and environment). */
const releaseOf = (e: DeployHistoryEntry) =>
  JSON.stringify([e.image ?? null, e.digest ?? null, e.commit ?? null, e.files ?? null, e.environment ?? null, e.images ?? null]);

/**
 * The entry a rollback goes back to when none is named (`vigil rollback`, `--to previous`): the newest successful
 * deploy before the current one (the newest entry: only deploys that succeeded are kept) that ran something else. An
 * entry that ran the same release as the current one (a redeploy) is passed over. Undefined when there is none.
 * `history` is newest first. Pure.
 */
export function previousRelease<T extends DeployHistoryEntry>(history: T[]): T | undefined {
  const [current, ...rest] = history;
  if (!current) return undefined;
  const now = releaseOf(current);
  // the same files under a tag that moved are another release; an entry kept before images were is judged without them
  const moved = (e: T) =>
    !!e.ran && !!current.ran && Object.keys(current.ran).some((s) => (e.ran![s]?.id ?? '') !== (current.ran![s]?.id ?? ''));
  return rest.find((e) => releaseOf(e) !== now || moved(e));
}

/**
 * What a promotion deploys from its source's last successful deploy (the newest history entry): for an image app the
 * exact image, by its digest when the registry gave one (`repo@sha256:…`); for an app its commit and the images a CI
 * handed it. Undefined when the source never deployed. Pure.
 */
export function promotionOf(
  entry: DeployHistoryEntry | undefined,
): { image?: string; commit?: string; images?: Record<string, string> } | undefined {
  if (!entry) return undefined;
  if (entry.image !== undefined) {
    const at = entry.image.indexOf('@');
    const repo = at >= 0 ? entry.image.slice(0, at) : entry.image;
    const colon = repo.lastIndexOf(':');
    const bare = colon > repo.lastIndexOf('/') ? repo.slice(0, colon) : repo;
    return { image: entry.digest ? `${bare}@${entry.digest}` : entry.image };
  }
  return {
    ...(entry.commit ? { commit: entry.commit } : {}),
    ...(entry.images && Object.keys(entry.images).length ? { images: entry.images } : {}),
  };
}
