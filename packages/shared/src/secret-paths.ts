/**
 * Secrets by folder and environment: the names both ends agree on.
 *
 *   a secret lives in a folder (`/`, `/shop`, `/shop/payments`) under a name (`STRIPE_KEY`); its key is the two
 *   together (`/shop/payments/STRIPE_KEY`, `/STRIPE_KEY` at the root);
 *   `${{ secrets.NAME }}` is looked for in a resource's own folder, then in each folder above it up to `/`;
 *   `${{ secrets['/shop/payments/STRIPE_KEY'] }}` names one folder and nothing else;
 *   a grant names an environment and a path pattern: `production:/shop/**`, `staging:/shop/payments/*`, `*:/**`.
 *
 * No reference names an environment: which one a resource reads is its own setting, checked when it is saved.
 */
import { trimTrailing } from './trim.ts';

/** A secret's name: what `${{ secrets.NAME }}` always took. */
export const SECRET_NAME = /^[A-Za-z_][A-Za-z0-9_.-]*$/;
const SEGMENT = /^[A-Za-z0-9_.-]+$/;
/** Folders deep at most. */
export const SECRET_PATH_DEPTH = 8;
/** An environment's slug: lower-case letters, digits and dashes (`production`, `eu-staging`). */
export const SECRET_ENV_SLUG = /^[a-z][a-z0-9-]{0,39}$/;
/** The environment every other one falls back to. */
export const BASE_ENV = 'base';

/** Why a folder is not one (undefined when it is). */
export function secretPathProblem(path: unknown): string | undefined {
  if (typeof path !== 'string' || !path.startsWith('/')) return 'A folder starts with / (the root is /)';
  if (path === '/') return undefined;
  if (path.endsWith('/')) return 'A folder does not end with /';
  const parts = path.slice(1).split('/');
  if (parts.length > SECRET_PATH_DEPTH) return `A folder is at most ${SECRET_PATH_DEPTH} levels deep`;
  if (parts.some((s) => !SEGMENT.test(s) || s === '.' || s === '..')) return 'A folder name is letters, digits, _ . and -';
  return undefined;
}

/** A folder as it is kept: `/` or `/a/b`. `''` and undefined are the root. Throws on one that is not a folder. */
export function normSecretPath(path: unknown): string {
  const p = path === undefined || path === null || path === '' ? '/' : trimTrailing(String(path).trim(), '/') || '/';
  const problem = secretPathProblem(p);
  if (problem) throw new Error(problem);
  return p;
}

/** The key of a name in a folder. */
export const secretKey = (path: string, name: string) => (path === '/' ? `/${name}` : `${path}/${name}`);

/** A reference as written in `${{ secrets… }}`: a bare name (searched for), or a key (one folder). */
export function splitSecretRef(ref: string): { path: string | null; name: string } {
  const i = ref.lastIndexOf('/');
  if (i < 0) return { path: null, name: ref };
  return { path: i === 0 ? '/' : ref.slice(0, i), name: ref.slice(i + 1) };
}

/** A key's folder and name. */
export function splitSecretKey(key: string): { path: string; name: string } {
  const r = splitSecretRef(key.startsWith('/') ? key : `/${key}`);
  return { path: r.path ?? '/', name: r.name };
}

/** Where a bare name is looked for from a folder: the folder, then each one above it, the root last. */
export function secretSearchPaths(path: string): string[] {
  const out: string[] = [];
  let p = path || '/';
  for (;;) {
    out.push(p);
    if (p === '/') return out;
    const i = p.lastIndexOf('/');
    p = i <= 0 ? '/' : p.slice(0, i);
  }
}

/** One path segment against one pattern segment (`*` is any run of characters, never a `/`). */
function segmentMatches(pattern: string, s: string): boolean {
  if (pattern === '*') return true;
  if (!pattern.includes('*')) return pattern === s;
  const parts = pattern.split('*');
  if (!s.startsWith(parts[0])) return false;
  let at = parts[0].length;
  for (let i = 1; i < parts.length - 1; i++) {
    const j = s.indexOf(parts[i], at);
    if (j < 0) return false;
    at = j + parts[i].length;
  }
  const last = parts[parts.length - 1];
  return s.length - at >= last.length && s.endsWith(last);
}

function segmentsMatch(p: string[], pi: number, s: string[], si: number): boolean {
  for (; pi < p.length; pi++, si++) {
    if (p[pi] === '**') {
      // the last one takes everything left (at least one segment); elsewhere, zero or more folders
      if (pi === p.length - 1) return si < s.length;
      for (let k = si; k <= s.length; k++) if (segmentsMatch(p, pi + 1, s, k)) return true;
      return false;
    }
    if (si >= s.length || !segmentMatches(p[pi], s[si])) return false;
  }
  return si === s.length;
}

/** A path pattern (`/shop/**`, `/shop/payments/*`, `/**`) against a key (`/shop/payments/STRIPE_KEY`). */
export function secretPathMatches(pattern: string, key: string): boolean {
  if (!pattern.startsWith('/') || !key.startsWith('/')) return false;
  return segmentsMatch(pattern.slice(1).split('/'), 0, key.slice(1).split('/'), 0);
}

/** A grant's pattern read: `<environment or *>:<path pattern>`. Undefined when it is not one. */
export function parseSecretPattern(pattern: unknown): { env: string; path: string } | undefined {
  if (typeof pattern !== 'string' || pattern.length > 300) return undefined;
  const i = pattern.indexOf(':');
  if (i <= 0) return undefined;
  const env = pattern.slice(0, i);
  const path = pattern.slice(i + 1);
  if (env !== '*' && !SECRET_ENV_SLUG.test(env)) return undefined;
  if (!path.startsWith('/') || path.length < 2 || path.includes('//')) return undefined;
  const parts = path.slice(1).split('/');
  if (parts.length > SECRET_PATH_DEPTH + 1) return undefined;
  if (parts.some((s) => s !== '**' && (!/^[A-Za-z0-9_.*-]+$/.test(s) || s === '.' || s === '..' || s.includes('**')))) return undefined;
  if (parts.filter((s) => s === '**').length > 2) return undefined;
  return { env, path };
}

/**
 * Whether a grant's pattern covers a key in an environment. `*` covers every environment that is not protected: a
 * protected one is covered only by a pattern that names it.
 */
export function secretPatternMatches(pattern: string, env: { slug: string; protected: boolean }, key: string): boolean {
  const p = parseSecretPattern(pattern);
  if (!p) return false;
  if (p.env === '*' ? env.protected : p.env !== env.slug) return false;
  return secretPathMatches(p.path, key);
}

/** How a value is made (GenerateSecretValue, rotation). */
export const SECRET_GENERATORS = ['password', 'hex', 'base64url', 'uuid', 'words'] as const;
export type SecretGeneratorKind = (typeof SECRET_GENERATORS)[number];
export interface SecretGenerator {
  kind: SecretGeneratorKind;
  /** characters (password, hex, base64url) or words; a uuid has none */
  length?: number;
  /** a password's characters (default: letters and digits) */
  alphabet?: string;
}
/** When a value is made again by itself. */
export interface SecretRotation {
  /** in English or as cron (`every 30 days`, `0 3 1 * *`); empty: never */
  schedule: string;
  /** environment slugs it is made again in (empty: every one it has a value in) */
  envs: string[];
  /** what happens to what uses it: a notice, or a redeploy where `deploy_on.secret_change` is on */
  then: 'notice' | 'redeploy';
}
