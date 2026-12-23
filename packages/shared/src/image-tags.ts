/**
 * Following an image's tags (a deployment's `follow_tag`, an app's `follow_tags`): which newer tag of a repository a
 * rule picks, and how the reference is written again with it. Pure, so Core, the UI and the tests read rules alike.
 *
 * A tag is read as a version: an optional `v`, one to four numbers (`1`, `1.29`, `1.29.3`), then an optional
 * prerelease (`-rc1`, `-beta.2`, `a1`) and an optional suffix (`-alpine`, `-slim-bookworm`). A rule:
 *   stable (or "latest stable")   the highest release
 *   3.x  /  1.2.x                 the highest release of that major (and minor)
 *   ^1.2  /  ~1.2.3               at least that version, same major (^) or same major and minor (~)
 *   /1\.2\d\.\d+-alpine/           a regular expression the whole tag matches, run in linear time (linear-regex.ts)
 * Except for a pattern, a candidate keeps the current tag's shape: the same `v`, as many numbers and the same suffix
 * (`1.25.3-alpine` follows to `1.25.4-alpine`, never to `1.25.4`). Prereleases count only when asked. The pick is
 * always newer than the current tag (1.9 < 1.10: numbers compare as numbers).
 */
import { isMap, isScalar, parseDocument } from 'yaml';
import { linearRegex } from './linear-regex.ts';
import { imageRefAsWritten, imageWithTag } from './docker.ts';

export interface TagVersion {
  tag: string;
  prefix: string;
  nums: number[];
  /** '' for a release */
  pre: string;
  suffix: string;
}

// a prerelease word (fixed here, never a person's pattern): rc1, beta.2, alpha, a1, b2, dev, preview…
const PRE = /^(alpha|beta|rc|pre|preview|dev|snapshot|nightly|canary|next|ea|a|b|m)(?:[._-]?(\d+))?(?=$|[-_.])/i;

/** A tag as a version, or null when it is not one (latest, main, sha-abc…). */
export function parseTag(tag: string): TagVersion | null {
  if (!tag || tag.length > 128) return null;
  const m = /^(v?)(\d{1,12}(?:\.\d{1,12}){0,3})(.*)$/i.exec(tag);
  if (!m) return null;
  const rest = m[3] ?? '';
  // more numbers than four, or a number glued on: not a version this reads
  if (rest && !/^([-_.+]?[A-Za-z])/.test(rest)) return null;
  const body = rest.replace(/^[-_.+]/, '');
  const p = PRE.exec(body);
  let pre = '';
  let suffix = body;
  if (p) {
    pre = `${p[1]!.toLowerCase()}${p[2] ?? ''}`;
    suffix = body.slice(p[0].length).replace(/^[-_.]/, '');
  }
  return { tag, prefix: m[1]!.toLowerCase(), nums: m[2]!.split('.').map(Number), pre, suffix };
}

/**
 * Git tags in the order they were released: versions as versions (v1.10.0 after v1.9.0, and after v1.10.0-rc.1), also
 * behind a name of their own (api/v1.2.0); anything else by name, its numbers as numbers.
 */
export function compareGitTags(a: string, b: string): number {
  const by = (x: string, y: string) => x.localeCompare(y, 'en', { numeric: true });
  const read = (t: string) => {
    // the first number that begins the tag or follows a separator, with its v
    const m = /(?:^|[^A-Za-z0-9.])(?=v?\d)/i.exec(t);
    const at = m ? m.index + m[0].length : 0;
    const v = m && parseTag(t.slice(at));
    return v ? { name: t.slice(0, at), v } : undefined;
  };
  const [x, y] = [read(a), read(b)];
  if (!x || !y || x.name !== y.name) return by(a, b);
  return compareVersions(x.v, y.v) || by(a, b);
}

/** Compare two versions: numbers as numbers, a release above its prereleases. */
export function compareVersions(a: TagVersion, b: TagVersion): number {
  for (let i = 0; i < Math.max(a.nums.length, b.nums.length); i++) {
    const d = (a.nums[i] ?? 0) - (b.nums[i] ?? 0);
    if (d) return d;
  }
  if (!a.pre !== !b.pre) return a.pre ? -1 : 1;
  if (a.pre !== b.pre) {
    const [, an = '', ad = ''] = /^([a-z]*)(\d*)$/.exec(a.pre) ?? [];
    const [, bn = '', bd = ''] = /^([a-z]*)(\d*)$/.exec(b.pre) ?? [];
    if (an !== bn) return an < bn ? -1 : 1;
    return (Number(ad) || 0) - (Number(bd) || 0);
  }
  return 0;
}

export type FollowRule =
  | { kind: 'stable' }
  | { kind: 'range'; major: number; minor?: number }
  | { kind: 'caret' | 'tilde'; nums: number[] }
  | { kind: 'pattern'; source: string; test: (tag: string) => boolean };

const RULE_WORDS = 'stable, 3.x, 1.2.x, ^1.2, ~1.2.3 or a /pattern/';

/** A rule as written, read; `error` says what is wrong in plain words. An empty rule is none. */
export function parseFollowRule(text: string): { rule?: FollowRule; error?: string } {
  const t = String(text ?? '').trim();
  if (!t) return {};
  if (/^(latest\s+)?stable$/i.test(t)) return { rule: { kind: 'stable' } };
  let m = /^v?(\d+)\.(?:x|\*)$/i.exec(t);
  if (m) return { rule: { kind: 'range', major: Number(m[1]) } };
  m = /^v?(\d+)\.(\d+)\.(?:x|\*)$/i.exec(t);
  if (m) return { rule: { kind: 'range', major: Number(m[1]), minor: Number(m[2]) } };
  m = /^([\^~])v?(\d+(?:\.\d+){0,2})$/.exec(t);
  if (m) return { rule: { kind: m[1] === '^' ? 'caret' : 'tilde', nums: m[2]!.split('.').map(Number) } };
  if (t.length > 2 && t.startsWith('/') && t.endsWith('/')) {
    const source = t.slice(1, -1);
    try {
      const re = linearRegex(`^(?:${source})$`, { max: 260 });
      return { rule: { kind: 'pattern', source, test: re.test } };
    } catch (e) {
      return { error: `The pattern ${t} does not run: ${(e as Error).message}` };
    }
  }
  return { error: `"${t}" is not a rule to follow tags by: write ${RULE_WORDS}` };
}

/** Why a rule cannot be used, or undefined (for the config schema). */
export const followRuleProblem = (text: string) => parseFollowRule(text).error;

/** An app's `follow_tags`: `service=rule` lines (`*=rule` for every service without its own line). */
export function parseAppFollow(text: string): { rules: Record<string, string>; error?: string } {
  const rules: Record<string, string> = {};
  for (const raw of String(text ?? '').split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    const svc = eq > 0 ? line.slice(0, eq).trim() : '';
    const rule = eq > 0 ? line.slice(eq + 1).trim() : '';
    if (!svc || !rule || !/^(\*|[A-Za-z0-9][A-Za-z0-9_.-]*)$/.test(svc))
      return { rules, error: `"${line}" is not service=rule (for example web=1.x, or *=stable for every service)` };
    const e = followRuleProblem(rule);
    if (e) return { rules, error: `${svc}: ${e}` };
    if (svc in rules) return { rules, error: `${svc} has two rules` };
    rules[svc] = rule;
  }
  return { rules };
}
export const appFollowProblem = (text: string) => parseAppFollow(text).error;
/** The rule an app's service follows, if any. */
export function appFollowRule(text: string, service: string): string | undefined {
  const { rules, error } = parseAppFollow(text);
  if (error) return undefined;
  return rules[service] ?? rules['*'];
}

function allowed(v: TagVersion, cur: TagVersion, rule: FollowRule): boolean {
  if (rule.kind === 'pattern') return rule.test(v.tag);
  if (v.prefix !== cur.prefix || v.suffix !== cur.suffix || v.nums.length !== cur.nums.length) return false;
  if (rule.kind === 'stable') return true;
  if (rule.kind === 'range') return v.nums[0] === rule.major && (rule.minor === undefined || v.nums[1] === rule.minor);
  const floor: TagVersion = { tag: '', prefix: '', nums: rule.nums, pre: '', suffix: '' };
  if (v.nums[0] !== rule.nums[0] || compareVersions(v, floor) < 0) return false;
  // ^0.2 holds the minor, as a caret does below 1.0; ~ always holds a minor it names
  const holdMinor = rule.kind === 'tilde' ? rule.nums.length > 1 : rule.nums[0] === 0 && rule.nums.length > 1;
  return !holdMinor || v.nums[1] === rule.nums[1];
}

/**
 * The highest tag a rule allows that is newer than the current one (none when the current is the newest), or why
 * nothing can be said (the current tag is not a version).
 */
export function pickNewerTag(
  current: string,
  tags: string[],
  ruleText: string,
  o: { prereleases?: boolean } = {},
): { tag?: string; error?: string } {
  const { rule, error } = parseFollowRule(ruleText);
  if (error) return { error };
  if (!rule) return {};
  const cur = parseTag(current);
  if (!cur)
    return {
      error: `${current || 'latest'} is not a version tag, so there is no newer one to follow: pin a version (for example 1.2.3) first`,
    };
  let best: TagVersion | undefined;
  for (const t of tags) {
    if (typeof t !== 'string') continue;
    const v = parseTag(t);
    if (!v || (v.pre && !o.prereleases) || !allowed(v, cur, rule)) continue;
    if (compareVersions(v, cur) <= 0) continue;
    if (!best || compareVersions(v, best) > 0) best = v;
  }
  return best ? { tag: best.tag } : {};
}

// ---------------------------------------------------------------- image references
export interface ImageRef {
  /** the registry: docker.io for Docker Hub */
  domain: string;
  /** the repository at the registry (library/nginx for nginx) */
  repository: string;
  /** '' when none is written (Docker reads latest) */
  tag: string;
  digest: string;
  /** what was written before the tag */
  name: string;
}

const DOMAIN =
  /^(?:localhost|(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*)(?::\d{1,5})?$/;
const PATH_PART = /^[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*$/;
const TAG = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;
const DIGEST = /^sha256:[0-9a-f]{64}$/;

/** An image reference split as a registry reads it, or null when it is not one Docker accepts. */
export function splitImageRef(ref: string): ImageRef | null {
  const r = String(ref ?? '').trim();
  if (!r || r.length > 512) return null;
  let rest = r;
  let digest = '';
  const at = rest.indexOf('@');
  if (at >= 0) {
    digest = rest.slice(at + 1);
    rest = rest.slice(0, at);
    if (!DIGEST.test(digest)) return null;
  }
  let tag = '';
  const colon = rest.lastIndexOf(':');
  if (colon > rest.lastIndexOf('/')) {
    tag = rest.slice(colon + 1);
    rest = rest.slice(0, colon);
    if (!TAG.test(tag)) return null;
  }
  const parts = rest.split('/');
  const first = parts[0]!;
  let domain = 'docker.io';
  if (parts.length > 1 && (first.includes('.') || first.includes(':') || first === 'localhost')) {
    if (!DOMAIN.test(first)) return null;
    domain = first.toLowerCase();
    parts.shift();
  }
  if (domain === 'index.docker.io' || domain === 'registry-1.docker.io') domain = 'docker.io';
  if (!parts.length || parts.some((p) => !PATH_PART.test(p)) || parts.join('/').length > 255) return null;
  if (domain === 'docker.io' && parts.length === 1) parts.unshift('library');
  return { domain, repository: parts.join('/'), tag, digest, name: rest };
}

/**
 * The registry an image comes from, as a registry reads it: lowercased, `docker.io` for Docker Hub (`nginx`,
 * `index.docker.io/…`). A reference that is not one yet (being typed, or written with a variable) is read by its first
 * part: a host when it has a dot or a port or is localhost, else Docker Hub. The one reading for Core and the web.
 */
export function imageRegistry(ref: string): string {
  const parsed = splitImageRef(ref);
  if (parsed) return parsed.domain;
  const s = String(ref ?? '').trim();
  const first = s.split('/')[0] ?? '';
  const domain = s.includes('/') && (/[.:]/.test(first) || first === 'localhost') ? first.toLowerCase() : 'docker.io';
  return domain === 'index.docker.io' || domain === 'registry-1.docker.io' ? 'docker.io' : domain;
}

/** Whether a reference is one Docker accepts (a name, an optional tag; no digest), for tag and commit. */
export function validImageReference(ref: string): boolean {
  const r = splitImageRef(ref);
  return !!r && !r.digest && !String(ref).startsWith('-');
}

/** The same reference with another tag (null for a pinned digest or a reference that is not one). */
export function withTag(ref: string, tag: string): string | null {
  const r = splitImageRef(ref);
  if (!r || r.digest || !TAG.test(tag)) return null;
  return `${r.name}:${tag}`;
}

// ---------------------------------------------------------------- release notes
/**
 * Where an image's release notes are, from its OCI labels (org.opencontainers.image.source, then …url): a GitHub
 * repository's releases page, or the link itself. Only http(s); Core never fetches it.
 */
export function releaseNotesUrl(labels: Record<string, unknown> | undefined | null): string | undefined {
  for (const k of ['org.opencontainers.image.source', 'org.opencontainers.image.url']) {
    const v = labels?.[k];
    if (typeof v !== 'string' || !v.trim() || v.length > 500) continue;
    let u: URL;
    try {
      u = new URL(v.trim());
    } catch {
      continue;
    }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') continue;
    if (u.username || u.password) continue;
    const host = u.hostname.toLowerCase();
    if (host === 'github.com' || host === 'www.github.com') {
      const [owner, repo] = u.pathname.split('/').filter(Boolean);
      if (owner && repo) return `https://github.com/${owner}/${repo.replace(/\.git$/, '')}/releases`;
    }
    return u.href;
  }
  return undefined;
}

// ---------------------------------------------------------------- rewriting where a tag is written
export type ComposeImageAt =
  | { kind: 'literal'; text: string }
  /** repo: the image as written before its tag */
  | { kind: 'variable'; name: string; repo: string }
  /** found: the service writes an image, in a form Vigil does not change */
  | { kind: 'none'; why: string; found?: boolean };

/** `$NAME`, `${NAME}`, or either with a default (`${NAME:-main}`, `${NAME-main}`), alone: the variable and its default. */
function soleVariable(text: string): { name: string; fallback?: string } | undefined {
  const m = /^\$(?:([A-Za-z_][A-Za-z0-9_]*)|\{([A-Za-z_][A-Za-z0-9_]*)(?::?-([^${}]*))?\})$/.exec(text);
  return m ? { name: (m[1] ?? m[2])!, ...(m[3] ? { fallback: m[3] } : {}) } : undefined;
}
/** An image whose tag alone is a variable (`ghcr.io/acme/web:${WEB_TAG:-main}`): its repository, and that variable. */
function tagVariable(text: string): { repo: string; name: string; fallback?: string } | undefined {
  const at = text.indexOf('$');
  if (at < 2 || text[at - 1] !== ':') return undefined;
  const v = soleVariable(text.slice(at));
  return v && { repo: text.slice(0, at - 1), ...v };
}

/** Where a compose service's image is written: a literal reference, a tag held by a variable, or neither. */
export function composeImageAt(compose: string, service: string): ComposeImageAt {
  const doc = parseDocument(compose);
  if (doc.errors.length) return { kind: 'none', why: 'the compose file does not parse' };
  const services = doc.get('services', true);
  if (!isMap(services)) return { kind: 'none', why: 'the compose file has no services' };
  const svc = services.get(service, true);
  if (!isMap(svc)) return { kind: 'none', why: `${service} is not written out in the compose file` };
  const img = svc.get('image', true);
  if (!isScalar(img) || typeof img.value !== 'string' || !img.range)
    return { kind: 'none', why: `${service} has no image line of its own` };
  const v = img.value;
  if (!v.includes('$')) return { kind: 'literal', text: v };
  const held = tagVariable(v);
  return held
    ? { kind: 'variable', name: held.name, repo: held.repo }
    : { kind: 'none', why: `${service}'s image is built from variables (${v})`, found: true };
}

/**
 * The compose text with one service's image tag changed, everything else as written (comments, order, quotes), or
 * why it cannot be done safely. Only a literal reference whose tag is `from` is changed.
 */
export function rewriteComposeTag(compose: string, service: string, from: string, to: string): { text?: string; why?: string } {
  const at = composeImageAt(compose, service);
  if (at.kind !== 'literal') return { why: at.kind === 'none' ? at.why : `${service}'s tag is the variable ${at.name}` };
  const ref = splitImageRef(at.text);
  if (!ref || ref.digest) return { why: `${service}'s image ${at.text} is pinned or not a reference` };
  if ((ref.tag || 'latest') !== from) return { why: `${service}'s compose file names ${at.text}, not the tag ${from}` };
  const next = withTag(at.text, to);
  if (!next) return { why: `${to} is not a tag` };
  const doc = parseDocument(compose);
  const node = (doc.get('services', true) as any).get(service, true).get('image', true);
  const [start, end] = node.range as [number, number, number];
  const q = node.type === 'QUOTE_DOUBLE' ? '"' : node.type === 'QUOTE_SINGLE' ? "'" : '';
  const text = `${compose.slice(0, start)}${q}${next}${q}${compose.slice(end)}`;
  // the change is that one value: anything else that moved (a block scalar, an odd quote) and nothing is written
  const before = parseDocument(compose).toJS() as any;
  const after = parseDocument(text).toJS() as any;
  if (after?.services?.[service]?.image !== next) return { why: `${service}'s image line could not be rewritten safely` };
  after.services[service].image = before.services[service].image;
  if (JSON.stringify(after) !== JSON.stringify(before)) return { why: `${service}'s image line could not be rewritten safely` };
  return { text };
}

/** KEY=value text with one variable's value changed from `from` to `to`, or why not (unset, set twice, another value). */
export function rewriteEnvValue(env: string, name: string, from: string, to: string): { text?: string; why?: string } {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || !TAG.test(to)) return { why: `${name} cannot be set to ${to}` };
  const { lines, hits } = envLines(env, name);
  if (!hits.length) return { why: `${name} is not set in the app's environment` };
  if (hits.length > 1) return { why: `${name} is set more than once in the app's environment` };
  const h = hits[0]!;
  if (h.value !== from) return { why: `${name} is ${h.value || 'empty'} in the app's environment, not ${from}` };
  lines[h.i] = `${h.head}${h.q}${to}${h.q}${h.tail}`;
  return { text: lines.join('\n') };
}

/**
 * How KEY=value text sets one variable: the lines that set it cleanly (NAME=value, NAME="value", export NAME=value,
 * with an optional comment; read by hand, no pattern built from text), and how many lines name it at all.
 */
function envLines(env: string, name: string) {
  const lines = String(env ?? '').split('\n');
  const hits: { i: number; head: string; q: string; value: string; tail: string }[] = [];
  let loose = 0;
  lines.forEach((l, i) => {
    let s = l.replace(/^\s+/, '');
    const lead = l.slice(0, l.length - s.length);
    let exp = '';
    if (s.startsWith('export ')) {
      exp = 'export ';
      s = s.slice(7).replace(/^\s+/, '');
    }
    if (!s.startsWith(name)) return;
    const after = s.slice(name.length);
    const eq = /^\s*=\s*/.exec(after);
    if (!eq) return;
    loose++;
    const rest = after.slice(eq[0].length);
    const q = rest[0] === '"' || rest[0] === "'" ? rest[0] : '';
    const body = q ? rest.slice(1) : rest;
    const end = q ? body.indexOf(q) : body.search(/[\s#]|$/);
    if (end < 0) return;
    const value = body.slice(0, end);
    const tail = body.slice(end + (q ? 1 : 0));
    if (tail && !/^\s*(#.*)?$/.test(tail)) return;
    hits.push({ i, head: `${lead}${exp}${name}${eq[0]}`, q, value, tail });
  });
  return { lines, hits, loose };
}

// ---------------------------------------------------------------- images a CI hands an app
/** A variable's value in KEY=value text, when exactly one line sets it, cleanly (undefined otherwise). */
export function envValue(env: string, name: string): string | undefined {
  const e = envLines(env, name);
  return e.hits.length === 1 && e.loose === 1 ? e.hits[0]!.value : undefined;
}

/** KEY=value text with a variable set to `value`: its one line changed, or a line added when none sets it. */
export function setEnvValue(env: string, name: string, value: string): { text?: string; why?: string } {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || !/^[A-Za-z0-9_.:/@+-]{1,512}$/.test(value))
    return { why: `${name} cannot be set to ${value}` };
  const e = envLines(env, name);
  if (e.loose > 1) return { why: `${name} is set more than once in the app's environment` };
  if (e.loose === 1 && e.hits.length !== 1) return { why: `${name} is written in the app's environment in a form Vigil does not change` };
  if (!e.hits.length) {
    const text = String(env ?? '');
    return { text: `${text}${text && !text.endsWith('\n') ? '\n' : ''}${name}=${value}\n` };
  }
  const h = e.hits[0]!;
  e.lines[h.i] = `${h.head}${h.q}${value}${h.q}${h.tail}`;
  return { text: e.lines.join('\n') };
}

/** A compose service's `image:` value as written (variables and all), or undefined when it writes none. */
export function composeImageLine(compose: string, service: string): string | undefined {
  const doc = parseDocument(compose);
  if (doc.errors.length) return undefined;
  const services = doc.get('services', true);
  if (!isMap(services)) return undefined;
  const svc = services.get(service, true);
  if (!isMap(svc)) return undefined;
  const img = svc.get('image', true);
  return isScalar(img) && typeof img.value === 'string' ? img.value : undefined;
}

/** The compose text with one service's literal `image:` value replaced, everything else as written; or why not. */
export function rewriteComposeImage(compose: string, service: string, next: string): { text?: string; why?: string } {
  const at = composeImageAt(compose, service);
  if (at.kind !== 'literal') return { why: at.kind === 'none' ? at.why : `${service}'s image is set by the variable ${at.name}` };
  const doc = parseDocument(compose);
  const node = (doc.get('services', true) as any).get(service, true).get('image', true);
  const [start, end] = node.range as [number, number, number];
  const q = node.type === 'QUOTE_DOUBLE' ? '"' : node.type === 'QUOTE_SINGLE' ? "'" : '';
  const text = `${compose.slice(0, start)}${q}${next}${q}${compose.slice(end)}`;
  // the change is that one value: anything else that moved (a block scalar, an odd quote) and nothing is written
  const before = parseDocument(compose).toJS() as any;
  const after = parseDocument(text).toJS() as any;
  if (after?.services?.[service]?.image !== next) return { why: `${service}'s image line could not be rewritten safely` };
  after.services[service].image = before.services[service].image;
  if (JSON.stringify(after) !== JSON.stringify(before)) return { why: `${service}'s image line could not be rewritten safely` };
  return { text };
}

/** One service's image a CI asked for, and where Vigil wrote it. */
export interface AppImageChange {
  service: string;
  /** the image as it ran before (a tag variable's value filled in) */
  from: string;
  to: string;
  /** compose: the app's own compose text; env: a variable in the app's environment */
  where: 'compose' | 'env';
  variable?: string;
}

/** a variable name a service's image could be kept in, for the words of a problem */
const envNameOf = (service: string) => service.toUpperCase().replace(/[^A-Z0-9]+/g, '_');

/**
 * Where each image a CI hands an app (`images: { service: image }`) is written, and the app's compose text and
 * environment with them written in. Each image must be of the repository that service runs (imageWithTag: a tag, a
 * digest, or a whole reference of the same repository), and goes where the service's `image:` line says:
 *   - `image: ghcr.io/acme/web:1.4` in the app's own compose text (an app whose file Vigil holds): that line;
 *   - `image: ghcr.io/acme/web:${WEB_TAG}`: the variable WEB_TAG in the app's environment (a tag only);
 *   - `image: ${WEB_IMAGE}`: the variable WEB_IMAGE, the whole reference (a digest too). Its current value in the
 *     app's environment, or its default in the file (`${WEB_IMAGE:-ghcr.io/acme/web:1.4}`), says the repository, so
 *     one of them must be there first.
 * A literal line in a file Vigil does not hold (git, on the host) is never rewritten: that is a problem, with its fix.
 * `files` are the app's compose files as last read (a UI app: its own text, first); the last that writes a
 * service's image counts, as compose merges them. Pure.
 */
export function planAppImages(o: {
  ui: boolean;
  files: { path: string; contents: string }[];
  environment: string;
  images: Record<string, string>;
}): { compose?: string; environment: string; changes: AppImageChange[]; problems: { service: string; why: string }[] } {
  let compose = o.ui ? o.files[0]?.contents : undefined;
  let environment = o.environment;
  const changes: AppImageChange[] = [];
  const problems: { service: string; why: string }[] = [];
  for (const [service, given] of Object.entries(o.images)) {
    const what = { the: `The service ${service}`, this: `the service ${service}` };
    const no = (why: string) => problems.push({ service, why });
    let text: string | undefined;
    let file = '';
    const files = o.ui && compose !== undefined ? [{ path: o.files[0]!.path, contents: compose }] : o.files;
    for (const f of files) {
      const t = composeImageLine(f.contents, service);
      if (t !== undefined) {
        text = t;
        file = f.path;
      }
    }
    if (text === undefined) {
      no(`${service} has no image line in the app's compose files`);
      continue;
    }
    const whole = soleVariable(text);
    const tagged = tagVariable(text);
    if (!text.includes('$')) {
      const next = imageWithTag(text, given, what);
      if ('error' in next) {
        no(next.error);
        continue;
      }
      if (!o.ui || compose === undefined) {
        const repo = imageRefAsWritten(text).repository;
        no(
          `its image is written in ${file}, which Vigil does not rewrite: write it there as ${repo}:$${'{'}${envNameOf(service)}_TAG} (or $${'{'}${envNameOf(service)}_IMAGE}) and Vigil sets that variable in the app's environment`,
        );
        continue;
      }
      const r = rewriteComposeImage(compose, service, next.image);
      if (r.text === undefined) {
        no(r.why ?? 'its image line could not be rewritten');
        continue;
      }
      compose = r.text;
      changes.push({ service, from: text, to: next.image, where: 'compose' });
    } else if (whole) {
      const name = whole.name;
      const cur = envValue(environment, name) || whole.fallback;
      if (!cur) {
        no(
          `its image is the variable ${name}: set ${name} in the app's environment first (to the image it runs now), so Vigil knows its repository`,
        );
        continue;
      }
      const next = imageWithTag(cur, given, what);
      if ('error' in next) {
        no(next.error);
        continue;
      }
      const r = setEnvValue(environment, name, next.image);
      if (r.text === undefined) {
        no(r.why ?? `${name} could not be set`);
        continue;
      }
      environment = r.text;
      changes.push({ service, from: cur, to: next.image, where: 'env', variable: name });
    } else if (tagged) {
      const { repo, name } = tagged;
      const cur = envValue(environment, name) || tagged.fallback || 'latest';
      const next = imageWithTag(repo, given, what);
      if ('error' in next) {
        no(next.error);
        continue;
      }
      const ref = imageRefAsWritten(next.image);
      if (ref.digest || !ref.tag) {
        no(`${name} holds only a tag: write the image as $${'{'}${envNameOf(service)}_IMAGE} to take a digest`);
        continue;
      }
      const r = setEnvValue(environment, name, ref.tag);
      if (r.text === undefined) {
        no(r.why ?? `${name} could not be set`);
        continue;
      }
      environment = r.text;
      changes.push({ service, from: `${repo}:${cur}`, to: next.image, where: 'env', variable: name });
    } else no(`its image is built from variables (${text}): Vigil sets a whole image variable or a tag variable only`);
  }
  return { compose, environment, changes, problems };
}
