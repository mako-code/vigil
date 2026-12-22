/**
 * CI trust (1.0): one model for every CI identity. A CI job proves who it is with the OIDC token its CI system
 * issues it (GitHub Actions, GitLab CI); a rule an admin made says which jobs Vigil believes and what such a job gets:
 * a credential for the API that lasts 15 minutes and reaches only the apps the rule names (View, or Operate: deploy
 * them), and values it may hand a deploy. No secret of Vigil's is stored in the CI system.
 *
 * A token is taken only when all of this holds (`verifyCiToken`):
 *   - its `iss` is, exactly, the issuer of a rule that is on. Keys are fetched for those issuers only, never for an
 *     address a token names: through the address guard (public addresses only for github.com and gitlab.com), with no
 *     redirect followed, at most 256 KB within 8 seconds, kept, fetched again every hour and for a `kid` not among
 *     them at most once a minute; kept at most 24 hours after they were last read;
 *   - it is signed RS256 or ES256 with one of those keys (`none`, HS256 and everything else are refused before any
 *     key is looked at);
 *   - its `aud` is this Core's audience and nothing else: its public URL as it was set (or VIGIL_CI_AUDIENCE). A Core
 *     that was told neither has no audience: no rule is saved and no token taken there;
 *   - `exp`, `nbf` and `iat` hold, with 60 seconds of clock difference allowed;
 *   - every condition of a rule matches its claims (shared/ci-trust.ts: the repository and its owner by id), and
 *     whoever saved that rule last is an admin still (`ciRuleStopped`);
 *   - its `jti` was never taken before (`takeJti`, in the database: kept until the token would have expired).
 * A token that fails any of them is answered alike.
 *
 * The credential is a session (users.ts): the rule's grant and nothing of a person's. It acts as the built-in service
 * user "CI", which has no permission of its own; permissions.ts gives a CI credential the rule's apps at the rule's
 * access and nothing else, and api.ts lets it make only a CI job's calls (`CI_CALLS`).
 *
 * Values a job hands a deploy arrive sealed to Core's receive key (a sealed box, shared/node/sealed-box.ts): Core
 * holds an X25519 key pair whose private half is sealed with the vault key. What is inside each box names the run and
 * the audience it was sealed for, so a box kept from one run does not open into another's. They are that deploy's
 * alone and never stored, unless the rule says where to keep them (then they are a change in the secret manager, and
 * one that has to wait for approval deploys nothing).
 */
// i18n-dynamic: err.ciTrust.refused.
import { createHash, generateKeyPairSync } from 'node:crypto';
import {
  createLocalJWKSet,
  decodeJwt,
  decodeProtectedHeader,
  errors as joseErrors,
  exportJWK,
  jwtVerify,
  type JSONWebKeySet,
  type JWTPayload,
} from 'jose';
import type {
  CiCondition,
  CiIdentity,
  CiIssuer,
  CiRunNote,
  CiSealedInner,
  CiTrustConfig,
  CiTrustRule,
  KeyScope,
  User,
} from '@vigil/shared';
import {
  CI_CREDENTIAL_SECONDS,
  CI_ISSUER_URL,
  CI_RULE_NAME,
  CI_VALUE_NAME,
  CI_VALUES_MAX,
  CI_VALUES_MAX_BYTES,
  CiTrustConfigSchema,
  ciGrantsApp,
  ciIdentityOf,
  ciIssuerUrl,
  ciJwksUrl,
  ciMatchProblem,
  ciPatternProblem,
  ciWho,
} from '@vigil/shared';
import { openSealedBox, sealedBoxKeyPair } from '@vigil/shared/node/sealed-box';
import { ApprovalPending, type ApiContext } from './api.ts';
import { audit } from './audit.ts';
import { core } from './core.ts';
import { json, newId } from './db.ts';
import { GuardedReadError, guardedGetJson } from './guarded-request.ts';
import { allResources } from './resources.ts';
import type { RunValues } from './run-values.ts';
import { getUpdate } from './updates.ts';
import { envOf, findEnv, getChange, pathOf, SECRET_VALUE_MAX, submitChange } from './secret-store.ts';
import {
  ciSessionToken,
  createUser,
  getUser,
  getUserByName,
  HttpError,
  setCiScopeResolver,
  CI_KEY_PREFIX,
  type CiSessionScope,
} from './users.ts';
import { open as vaultOpen, seal as vaultSeal, storedOpens } from './vault.ts';
import { log } from './log.ts';

// ------------------------------------------------------------------ rules
interface RuleRow {
  id: string;
  name: string;
  config: string;
  enabled: number;
  created_by: string;
  created_at: number;
  updated_at: number;
  updated_by: string;
  last_used_at: number | null;
  last_used: string;
}
export interface CiRule extends CiTrustConfig {
  id: string;
  name: string;
  created_by: string;
  created_at: number;
  updated_at: number;
  updated_by: string;
  last_used_at: number | null;
  last_used: string;
}
const toRule = (r: RuleRow): CiRule => ({
  ...CiTrustConfigSchema.parse(json<Record<string, unknown>>(r.config, {})),
  enabled: !!r.enabled,
  id: r.id,
  name: r.name,
  created_by: r.created_by,
  created_at: r.created_at,
  updated_at: r.updated_at,
  updated_by: r.updated_by,
  last_used_at: r.last_used_at,
  last_used: r.last_used,
});

export const listCiRules = (): CiRule[] => core.db.all<RuleRow>('SELECT * FROM ci_trust_rules ORDER BY name COLLATE NOCASE').map(toRule);
function findCiRule(ident: string): CiRule | undefined {
  const r = core.db.get<RuleRow>(
    'SELECT * FROM ci_trust_rules WHERE id = ? OR name = ? COLLATE NOCASE ORDER BY (id = ?) DESC LIMIT 1',
    ident ?? '',
    ident ?? '',
    ident ?? '',
  );
  return r ? toRule(r) : undefined;
}
export function getCiRule(ident: unknown): CiRule {
  const r = findCiRule(String(ident ?? ''));
  if (!r) throw new HttpError(404, { code: 'err.ciTrust.noRule', params: { name: String(ident ?? '').slice(0, 64) } });
  return r;
}
/** the issuer address a rule's tokens carry */
const ruleIssuer = (r: Pick<CiRule, 'issuer' | 'issuer_url'>) => ciIssuerUrl(r.issuer, r.issuer_url);
/** Whoever made a rule and whoever changed it last: an approval request a job under it makes is traced to them. */
export function ciRuleMakers(rule_id: string): string[] {
  const r = core.db.get<{ created_by: string; updated_by: string }>(
    'SELECT created_by, updated_by FROM ci_trust_rules WHERE id = ?',
    rule_id,
  );
  return r ? [...new Set([r.created_by, r.updated_by].filter(Boolean))] : [];
}
/**
 * A rule is worth what whoever saved it last is now, like everything else a person leaves behind to run
 * without them (resources.ts `runnerFor`). A rule says who gets in without a password, so only an admin's stands: once
 * its last saver is gone, turned off or no admin any more, its jobs get nothing (no credential, and none made before
 * answers) until an admin saves it again. Otherwise an admin who is let go keeps a door: a rule for a repository of
 * their own.
 */
export function ciRuleStopped(r: Pick<CiRule, 'created_by' | 'updated_by'>): boolean {
  const by = r.updated_by || r.created_by;
  if (by === 'System') return false;
  const u = getUser(by);
  return !(u && u.enabled && (u.admin || u.super_admin));
}
/** The apps a rule's patterns pick now. */
const ciRuleApps = (r: Pick<CiRule, 'grants'>) => allResources('App').filter((a) => ciGrantsApp(r.grants, a.name));
/** The rules that name an app now (its "Deploys from CI" facts). */
export const ciRulesFor = (app_name: string) => listCiRules().filter((r) => ciGrantsApp(r.grants, app_name));

/** An issuer address a rule may name: https, no login, no query; http only on loopback (a test's issuer). */
export function checkIssuerUrl(issuer_url: string): string {
  const raw = issuer_url.trim().replace(/(?<!\/)\/+$/, '');
  if (!raw) return '';
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new HttpError(400, { code: 'err.ciTrust.issuerNotAnAddress', params: { url: raw.slice(0, 120) } });
  }
  const loopback = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/i.test(u.hostname);
  if (u.username || u.password || u.search || u.hash || !(u.protocol === 'https:' || (u.protocol === 'http:' && loopback)))
    throw new HttpError(400, { code: 'err.ciTrust.issuerNotHttps', params: { url: raw.slice(0, 120) } });
  return raw;
}

/** A rule's name and config as they may be saved: in shape, its patterns usable, its ids there, what it stores into real. */
export function checkCiRule(name: unknown, config: unknown): { name: string; config: CiTrustConfig } {
  const n = String(name ?? '').trim();
  if (!CI_RULE_NAME.test(n)) throw new HttpError(400, { code: 'err.ciTrust.name' });
  const parsed = CiTrustConfigSchema.safeParse(config);
  if (!parsed.success) {
    const i = parsed.error.issues[0];
    throw new HttpError(400, { code: 'err.ciTrust.notValid', params: { why: `${i?.path.join('.') ?? ''}: ${i?.message ?? ''}` } });
  }
  const c = parsed.data;
  const why = ciPatternProblem(c);
  if (why) throw new HttpError(400, { code: 'err.ciTrust.pattern', params: { why } });
  // only GitLab's tokens say whether the ref is protected; a GitHub rule that asked for it would take no job
  if (c.match.ref_protected && c.issuer !== 'gitlab') throw new HttpError(400, { code: 'err.ciTrust.refProtectedIsGitLab' });
  // never names alone: a rule is matched by the repository's id and its owner's id
  if (!c.match.repository_id || !c.match.owner_id)
    throw new HttpError(400, { code: 'err.ciTrust.needsIds', params: { repository: c.match.repository } });
  c.issuer_url = checkIssuerUrl(c.issuer_url);
  const uniq = (xs: string[]) => [...new Set(xs)];
  c.match = {
    ...c.match,
    refs: uniq(c.match.refs),
    environments: uniq(c.match.environments),
    workflows: uniq(c.match.workflows),
    events: uniq(c.match.events),
  };
  c.grants = { ...c.grants, apps: uniq(c.grants.apps), values: { names: uniq(c.grants.values.names), store: c.grants.values.store } };
  if (c.grants.values.store) {
    const env = findEnv(c.grants.values.store.environment);
    if (!env) throw new HttpError(404, { code: 'err.ciTrust.noEnvironment', params: { name: c.grants.values.store.environment } });
    c.grants.values.store = { environment: env.slug, path: pathOf(c.grants.values.store.path) };
  }
  // values go to a deploy: a rule that deploys nothing takes none
  if (c.grants.values.names.length && (c.grants.access !== 'Operate' || !c.grants.apps.length))
    throw new HttpError(400, { code: 'err.ciTrust.valuesNeedDeploy' });
  return { name: n, config: c };
}

/**
 * One issuer address is one CI system. A token's claims are read as its system writes them (GitHub's
 * `repository_id`, GitLab's `project_id`), and its keys from where that system publishes them: two rules that name one
 * address and disagree on what is there would have one of them read by the other's names.
 */
function refuseOtherKind(c: CiTrustConfig, self?: string) {
  const iss = ruleIssuer(c);
  const other = listCiRules().find((r) => r.id !== self && ruleIssuer(r) === iss && r.issuer !== c.issuer);
  if (other) throw new HttpError(409, { code: 'err.ciTrust.issuerKind', params: { url: iss, rule: other.name } });
}
const bodyOf = (c: CiTrustConfig) =>
  JSON.stringify({ description: c.description, issuer: c.issuer, issuer_url: c.issuer_url, match: c.match, grants: c.grants });
export function createCiRule(name: string, c: CiTrustConfig, by: string): CiRule {
  requireCiAudience();
  if (findCiRule(name)) throw new HttpError(409, { code: 'err.ciTrust.nameTaken', params: { name } });
  refuseOtherKind(c);
  const id = newId();
  const now = Date.now();
  core.db.run(
    'INSERT INTO ci_trust_rules (id, name, config, enabled, created_by, created_at, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    id,
    name,
    bodyOf(c),
    c.enabled ? 1 : 0,
    by,
    now,
    now,
    by,
  );
  forgetUnusedKeys();
  return getCiRule(id);
}
/** A rule changed. Every credential made under it ends with the change (its `updated_at` moves). */
export function updateCiRule(cur: CiRule, name: string, c: CiTrustConfig, by: string): CiRule {
  // a rule is turned off without an audience, never saved to be on
  if (c.enabled) requireCiAudience();
  const other = findCiRule(name);
  if (other && other.id !== cur.id) throw new HttpError(409, { code: 'err.ciTrust.nameTaken', params: { name } });
  refuseOtherKind(c, cur.id);
  // never the same millisecond as before: a credential made under the old rule must see another `updated_at`
  const now = Math.max(Date.now(), cur.updated_at + 1);
  core.db.run(
    'UPDATE ci_trust_rules SET name = ?, config = ?, enabled = ?, updated_at = ?, updated_by = ? WHERE id = ?',
    name,
    bodyOf(c),
    c.enabled ? 1 : 0,
    now,
    by,
    cur.id,
  );
  forgetUnusedKeys();
  return getCiRule(cur.id);
}
export function deleteCiRule(id: string) {
  core.db.run('DELETE FROM ci_trust_rules WHERE id = ?', id);
  forgetUnusedKeys();
}

/** A rule as a read shows it. */
export function ciRuleView(r: CiRule, protectedIds: Set<string> = new Set()): CiTrustRule {
  const name = (id: string) => (id === 'System' ? 'System' : (getUser(id)?.username ?? ''));
  return {
    id: r.id,
    name: r.name,
    description: r.description,
    enabled: r.enabled,
    stopped: ciRuleStopped(r),
    issuer: r.issuer,
    issuer_url: r.issuer_url,
    issuer_address: ruleIssuer(r),
    match: r.match,
    grants: r.grants,
    apps_now: ciRuleApps(r).map((a) => ({ id: a.id, name: a.name, protected: protectedIds.has(a.id) })),
    created_by: name(r.created_by),
    created_at: r.created_at,
    updated_at: r.updated_at,
    updated_by: name(r.updated_by),
    last_used_at: r.last_used_at,
    last_used: r.last_used,
  };
}

// ------------------------------------------------------------------ the issuers' keys
interface KeySet {
  jwks: JSONWebKeySet;
  fetched_at: number;
}
const keySets = new Map<string, KeySet>();
/** when each issuer's keys were last asked for (also when the answer was an error), so a stream of unknown `kid`s asks once a minute */
const askedAt = new Map<string, number>();
const fetching = new Map<string, Promise<KeySet | undefined>>();
/** an issuer's keys are asked for again (a `kid` not among them) at most this often: a minute (VIGIL_CI_JWKS_REFETCH_S changes it, for tests; at least a second) */
const JWKS_REFETCH_MS = Math.min(Math.max(Number(process.env.VIGIL_CI_JWKS_REFETCH_S) || 60, 1), 3600) * 1000;
/** kept keys are read again after an hour, so a key the issuer retired stops counting within the hour while the issuer answers */
const JWKS_REFRESH_MS = 3_600_000;
/**
 * Keys that could not be read again are believed for at most this long after they were last read: 24
 * hours (VIGIL_CI_JWKS_KEEP_S only shortens it, for tests). Without an end, whoever can keep Core from reaching the
 * issuer keeps a key the issuer retired (a stolen one) believed for as long as they like.
 */
export const JWKS_KEEP_MS = Math.min(Math.max(Number(process.env.VIGIL_CI_JWKS_KEEP_S) || 24 * 3600, 1), 24 * 3600) * 1000;
const JWKS_MAX_BYTES = 256 * 1024;
const JWKS_TIMEOUT_MS = 8000;
function forgetUnusedKeys() {
  const wanted = new Set(listCiRules().map((r) => ruleIssuer(r)));
  for (const iss of keySets.keys()) if (!wanted.has(iss)) keySets.delete(iss);
}
/** how many times each issuer's keys were fetched (tests) */
const ciKeyFetches = new Map<string, number>();

async function fetchKeys(issuer: CiIssuer, iss: string, own: boolean): Promise<KeySet | undefined> {
  const running = fetching.get(iss);
  if (running) return running;
  const p = (async () => {
    askedAt.set(iss, Date.now());
    ciKeyFetches.set(iss, (ciKeyFetches.get(iss) ?? 0) + 1);
    try {
      // github.com's and gitlab.com's keys are on the public internet and nowhere else; an issuer of your own (a
      // GitHub Enterprise Server, a self-managed GitLab) may be on your network, and is still never a link-local or
      // metadata address. Never a redirect: the keys are read where the issuer is, or not at all
      const r = await guardedGetJson(ciJwksUrl(issuer, iss), {
        timeoutMs: JWKS_TIMEOUT_MS,
        publicOnly: !own,
        maxBytes: JWKS_MAX_BYTES,
        allowHttp: own && iss.startsWith('http://'),
      });
      const keys = (r.json as { keys?: unknown } | null)?.keys;
      if (r.status !== 200 || !Array.isArray(keys)) return undefined;
      // public signing keys only: never a symmetric key, never a private one, each with an id
      const clean = keys
        .filter(
          (k): k is Record<string, unknown> =>
            !!k &&
            typeof k === 'object' &&
            ((k as { kty?: unknown }).kty === 'RSA' || (k as { kty?: unknown }).kty === 'EC') &&
            !('d' in (k as object)) &&
            typeof (k as { kid?: unknown }).kid === 'string' &&
            (k as { use?: unknown }).use !== 'enc',
        )
        .slice(0, 50);
      const set: KeySet = { jwks: { keys: clean as unknown as JSONWebKeySet['keys'] }, fetched_at: Date.now() };
      keySets.set(iss, set);
      return set;
    } catch (e) {
      if (!(e instanceof GuardedReadError)) log.error(`CI trust: the keys of ${iss} could not be read`, e);
      return undefined;
    } finally {
      fetching.delete(iss);
    }
  })();
  fetching.set(iss, p);
  return p;
}
/** The issuer's keys: the kept ones, fetched when there are none or (`again`: an unknown kid) at most once a minute. */
async function keysOf(issuer: CiIssuer, iss: string, own: boolean, again: boolean): Promise<KeySet | 'too_old' | undefined> {
  const have = keySets.get(iss);
  const recently = Date.now() - (askedAt.get(iss) ?? 0) < JWKS_REFETCH_MS;
  // (a test's shorter keep is also its refresh: keys are never kept past what they may be believed for)
  if (have && !again && Date.now() - have.fetched_at < Math.min(JWKS_REFRESH_MS, JWKS_KEEP_MS)) return have;
  const got = recently ? undefined : await fetchKeys(issuer, iss, own);
  if (got) return got;
  // the issuer did not answer: the kept keys count for 24 hours after they were last read, then nothing does
  if (have && Date.now() - have.fetched_at >= JWKS_KEEP_MS) return 'too_old';
  return have;
}

// ------------------------------------------------------------------ a token
const CI_ALGORITHMS = ['RS256', 'ES256'];
const CLOCK_S = 60;
const TOKEN_MAX = 16 * 1024;
/**
 * The audience a job's token must carry: this Core's public URL as it was set (VIGIL_PUBLIC_URL), or VIGIL_CI_AUDIENCE,
 * without a trailing slash. empty when neither was set. The address Core otherwise calls itself
 * (http://localhost:8460) is the same on every such install: a token asked for one of them would be one for all.
 */
export const ciAudience = () => core.config.ci_audience;
export function requireCiAudience(): string {
  const aud = ciAudience();
  if (!aud) throw new HttpError(409, { code: 'err.ciTrust.noAudience' });
  return aud;
}

type CiRefusal =
  | 'malformed'
  | 'algorithm'
  | 'no_audience'
  | 'issuer'
  | 'keys'
  | 'keys_too_old'
  | 'signature'
  | 'audience'
  | 'expired'
  | 'not_yet'
  | 'claims'
  | 'no_rule'
  | 'replay';
interface RuleVerdict {
  rule: CiRule;
  /** the first condition that does not take the job, when one does not */
  problem?: { condition: CiCondition | 'maker'; had: string };
}
export interface VerifiedCi {
  identity: CiIdentity;
  /** every rule that is on and whose conditions all match, by name */
  rules: CiRule[];
  jti: string;
  exp: number;
  iat: number;
}
export type CiVerdict =
  | { ok: true; ci: VerifiedCi; considered: RuleVerdict[] }
  | {
      ok: false;
      why: CiRefusal;
      /** the claims of a token whose signature held (for the audit log and the test tool) */ identity?: CiIdentity;
      considered?: RuleVerdict[];
      jti?: string;
      exp?: number;
    };

// what a token of no known issuer is checked against, so it costs what a real check does
let standIn: Promise<ReturnType<typeof createLocalJWKSet>> | null = null;
const standInKeys = () =>
  (standIn ??= (async () => {
    const { publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    return createLocalJWKSet({ keys: [{ ...(await exportJWK(publicKey)), kid: 'stand-in', alg: 'RS256' }] });
  })());

/**
 * Whether a CI job's token is one Vigil takes, and for which rules. Nothing is recorded here: the caller takes the
 * `jti` (`takeJti`) once it knows the token is used for something.
 */
export async function verifyCiToken(token: unknown): Promise<CiVerdict> {
  if (typeof token !== 'string' || !token || token.length > TOKEN_MAX || token.split('.').length !== 3)
    return { ok: false, why: 'malformed' };
  // a Core that was never told its own address takes no token at all
  if (!ciAudience()) return { ok: false, why: 'no_audience' };
  let header: { alg?: unknown; kid?: unknown };
  let unverified: JWTPayload;
  try {
    header = decodeProtectedHeader(token);
    unverified = decodeJwt(token);
  } catch {
    return { ok: false, why: 'malformed' };
  }
  // the allow-list, before any key is looked at: `none` and the symmetric algorithms never reach a verifier
  if (typeof header.alg !== 'string' || !CI_ALGORITHMS.includes(header.alg)) return { ok: false, why: 'algorithm' };
  const iss = typeof unverified.iss === 'string' ? unverified.iss : '';
  // only an issuer a rule that is on names, exactly as written (no trailing slash added or taken, no other case)
  const rules = listCiRules().filter((r) => r.enabled && ruleIssuer(r) === iss);
  if (!iss || !rules.length || typeof header.kid !== 'string') {
    // only for the time it takes: the token is refused either way
    await jwtVerify(token, await standInKeys(), { algorithms: CI_ALGORITHMS }).catch(() => {});
    return { ok: false, why: 'issuer' };
  }
  const issuer = rules[0]!.issuer;
  const own = iss !== CI_ISSUER_URL[issuer];
  let payload: JWTPayload | undefined;
  for (const again of [false, true]) {
    const set = await keysOf(issuer, iss, own, again);
    if (!set) return { ok: false, why: 'keys' };
    if (set === 'too_old') return { ok: false, why: 'keys_too_old' };
    try {
      payload = (
        await jwtVerify(token, createLocalJWKSet(set.jwks), {
          algorithms: CI_ALGORITHMS,
          issuer: iss,
          clockTolerance: CLOCK_S,
          requiredClaims: ['exp', 'iat', 'jti', 'aud'],
        })
      ).payload;
      break;
    } catch (e) {
      // a key id not among the kept ones: the issuer may have rotated its keys. Asked once more (at most once a minute)
      if (e instanceof joseErrors.JWKSNoMatchingKey && !again) continue;
      if (e instanceof joseErrors.JWTExpired) return { ok: false, why: 'expired' };
      if (e instanceof joseErrors.JWTClaimValidationFailed) return { ok: false, why: e.claim === 'nbf' ? 'not_yet' : 'claims' };
      return { ok: false, why: e instanceof joseErrors.JWKSNoMatchingKey ? 'keys' : 'signature' };
    }
  }
  if (!payload) return { ok: false, why: 'keys' };
  const now = Date.now() / 1000;
  const identity = ciIdentityOf(issuer, payload as Record<string, unknown>);
  // a rule whose last saver is no admin any more takes no job, whatever the job is
  const considered: RuleVerdict[] = rules.map((rule) => ({
    rule,
    problem:
      ciMatchProblem(rule.match, identity) ??
      (ciRuleStopped(rule) ? { condition: 'maker' as const, had: getUser(rule.updated_by || rule.created_by)?.username ?? '' } : undefined),
  }));
  const jti = typeof payload.jti === 'string' ? payload.jti : '';
  const exp = typeof payload.exp === 'number' ? payload.exp : 0;
  const no = (why: CiRefusal): CiVerdict => ({ ok: false, why, identity, considered, jti, exp });
  // the audience is Core's public URL and nothing beside it: a token made for another service is not one for Vigil
  const aud = Array.isArray(payload.aud) ? (payload.aud.length === 1 ? payload.aud[0] : undefined) : payload.aud;
  if (typeof aud !== 'string' || aud.replace(/(?<!\/)\/+$/, '') !== ciAudience()) return no('audience');
  if (typeof payload.iat !== 'number' || payload.iat > now + CLOCK_S) return no('not_yet');
  if (!exp || !jti || jti.length > 200) return no('claims');
  const matching = considered.filter((p) => !p.problem).map((p) => p.rule);
  if (!matching.length) return no('no_rule');
  return { ok: true, ci: { identity, rules: matching, jti, exp, iat: payload.iat }, considered };
}

/** Take a token's `jti`: false when it was taken before (a replay). Kept, in the database, until the token would have expired. */
export function takeJti(iss: string, jti: string, exp: number): boolean {
  const now = Date.now();
  core.db.run('DELETE FROM ci_jti WHERE exp < ?', Math.floor(now / 1000) - CLOCK_S);
  return (
    Number(
      core.db.run('INSERT INTO ci_jti (iss, jti, exp) VALUES (?, ?, ?) ON CONFLICT(iss, jti) DO NOTHING', iss, jti, Math.ceil(exp)).changes,
    ) === 1
  );
}

const ciNote = (rule: CiRule, id: CiIdentity): CiRunNote => ({
  rule: rule.name,
  issuer: id.issuer,
  repository: id.repository.slice(0, 300),
  repository_id: id.repository_id.slice(0, 40),
  ref: id.ref.slice(0, 300),
  environment: id.environment.slice(0, 200),
  workflow: id.workflow.slice(0, 400),
  event: id.event.slice(0, 60),
  run_id: id.run_id.slice(0, 40),
  run_attempt: id.run_attempt.slice(0, 20),
  actor: id.actor.slice(0, 100),
  sha: id.sha.slice(0, 64),
});

/** who a rule was used by, and when */
function markRuleUsed(rule: CiRule, id: Pick<CiIdentity, 'repository' | 'run_id' | 'environment' | 'issuer'>) {
  core.db.run('UPDATE ci_trust_rules SET last_used_at = ?, last_used = ? WHERE id = ?', Date.now(), ciWho(id).slice(0, 300), rule.id);
}

// ------------------------------------------------------------------ audit
/** a refusal of a token whose signature held is said at most once a minute for each repository and reason */
const saidDenied = new Map<string, number>();
const jobDetails = (id: Pick<CiIdentity, 'issuer' | 'repository' | 'ref' | 'workflow' | 'run_id' | 'environment' | 'event'>) => ({
  issuer: id.issuer,
  repository: id.repository.slice(0, 200),
  ref: id.ref.slice(0, 200),
  workflow: id.workflow.slice(0, 300),
  run: id.run_id.slice(0, 40),
  environment: id.environment.slice(0, 200),
  event: id.event.slice(0, 60),
});
export function auditCiDenied(id: CiIdentity | undefined, reason: string, o: { rule?: string; ip?: string } = {}) {
  // a token nobody signed says nothing true of itself: only one whose signature held is written down
  if (!id) return;
  const k = `${id.iss}|${id.repository_id}|${reason}`;
  const now = Date.now();
  if (now - (saidDenied.get(k) ?? 0) < 60_000) return;
  if (saidDenied.size > 5000) saidDenied.clear();
  saidDenied.set(k, now);
  audit({
    action: 'oidc_trust.exchange.denied',
    outcome: 'denied',
    actor: { type: 'ci_oidc', id: id.repository_id, name: ciWho(id) },
    reason: `err.ciTrust.refused.${reason}`,
    details: { ...jobDetails(id), ...(o.rule ? { rule: o.rule } : {}) },
    ip: o.ip,
  });
}

// ------------------------------------------------------------------ the 15-minute credential
/** how long a credential lasts: 15 minutes (VIGIL_CI_CREDENTIAL_S only shortens it, for tests: 1 to 900) */
export const ciCredentialSeconds = () =>
  Math.min(Math.max(Math.floor(Number(process.env.VIGIL_CI_CREDENTIAL_S)) || CI_CREDENTIAL_SECONDS, 1), CI_CREDENTIAL_SECONDS);
const CI_USERNAME = 'CI';
const CI_USER_KV = 'ci_user_id';
const CI_USER_DESCRIPTION =
  'Who a CI job acts as with its own identity (Settings › CI trust). It has no permission of its own: each job gets only what its rule grants, for 15 minutes.';
export const ciUserId = (): string | undefined => core.db.kvGet<string>(CI_USER_KV) ?? undefined;
/** The service user every CI credential is a session of, made on first need. Never an admin, with nothing granted. */
function ciUser(): User {
  const id = ciUserId();
  const had = id ? getUser(id) : undefined;
  if (had?.service_user) return had;
  let name = CI_USERNAME;
  for (let i = 2; getUserByName(name) && i < 100; i++) name = `${CI_USERNAME}-${i}`;
  const u = createUser({ username: name, service: true, description: CI_USER_DESCRIPTION, enabled: true, created_by: 'System' });
  core.db.kvSet(CI_USER_KV, u.id);
  return u;
}

/** What a credential's rule gives now: nothing when the rule is off, gone or changed since the credential was made. */
function scopeNow(scope: CiSessionScope, session_id: string): KeyScope | null {
  const r = core.db.get<RuleRow>('SELECT * FROM ci_trust_rules WHERE id = ?', scope.rule_id);
  if (!r || !r.enabled || r.updated_at !== scope.rule_at) return null;
  const rule = toRule(r);
  if (ciRuleStopped(rule)) return null;
  const apps = ciRuleApps(rule).map((a) => ({ type: 'App' as const, id: a.id }));
  return {
    key: `${CI_KEY_PREFIX}${session_id}`,
    name: `CI ${ciWho(scope.note)}`.slice(0, 200),
    access: rule.grants.access,
    // never an empty list: a where that names nothing reaches everything for a stored key (key-scope.ts)
    where: { resources: apps.length ? apps : [{ type: 'App', id: '\u0000none' }] },
    person_admin: false,
    ci: { ...scope.note, rule: rule.name, rule_id: rule.id, value_names: rule.grants.values.names, store: rule.grants.values.store },
  };
}
setCiScopeResolver(scopeNow);

export interface CiCredential {
  token: string;
  expires_at: number;
  expires_in: number;
  session_id: string;
  rule: string;
  access: 'View' | 'Operate';
  apps: string[];
}
/** The credential a verified job gets from one rule: a session under the rule's grant, for 15 minutes. */
export function exchangeCiCredential(v: VerifiedCi, rule: CiRule, o: { ip?: string; user_agent?: string }): CiCredential {
  const user = ciUser();
  if (!user.enabled) throw new HttpError(403, { code: 'err.ciTrust.userDisabled', params: { username: user.username } });
  const note = ciNote(rule, v.identity);
  const s = ciSessionToken(
    user,
    { rule_id: rule.id, rule_at: rule.updated_at, note },
    { ttl_s: ciCredentialSeconds(), ip: o.ip, user_agent: o.user_agent },
  );
  markRuleUsed(rule, v.identity);
  const apps = ciRuleApps(rule).map((a) => a.name);
  audit({
    action: 'oidc_trust.exchange.succeeded',
    actor: { type: 'ci_oidc', id: v.identity.repository_id, name: ciWho(v.identity) },
    target: { type: 'CiTrust', id: rule.id, name: rule.name },
    credential: s.id,
    details: { ...jobDetails(v.identity), rule: rule.name, access: rule.grants.access, count: apps.length, seconds: ciCredentialSeconds() },
    ip: o.ip,
    user_agent: o.user_agent,
  });
  return {
    token: s.token,
    expires_at: s.expires_at,
    expires_in: ciCredentialSeconds(),
    session_id: s.id,
    rule: rule.name,
    access: rule.grants.access,
    apps,
  };
}

/** Every run a CI credential starts is said in the audit log: the job, the rule, the app, the names of what it handed over. */
export function auditCiRun(name: string, target: { type: string; id: string }, ctx: ApiContext, run_id: string, value_names: string[]) {
  const ci = ctx.user.key_scope?.ci;
  if (!ci) return;
  const app = target.type === 'App' ? allResources('App').find((a) => a.id === target.id) : undefined;
  audit({
    action: 'oidc_trust.used',
    actor: { type: 'ci_oidc', id: ci.repository_id, name: ciWho(ci) },
    target: { type: target.type, id: target.id, name: app?.name },
    credential: ctx.user.key_scope!.key.slice(CI_KEY_PREFIX.length),
    run_id,
    details: {
      ...jobDetails(ci),
      rule: ci.rule,
      operation: name,
      ...(value_names.length ? { names: value_names, count: value_names.length } : {}),
    },
    ip: ctx.ip,
  });
}

// ------------------------------------------------------------------ the receive key
const RECEIVE_KV = 'ci_receive_keys';
const RECEIVE_PURPOSE = 'ci-receive.key';
/** a key that was replaced still opens what was sealed to it for this long (a job that fetched it a moment before) */
const RECEIVE_KEY_GRACE_MS = 15 * 60_000;
interface StoredReceiveKey {
  key_id: string;
  /** base64, 32 bytes */
  public: string;
  /** the private half, sealed with the vault key */
  private: string;
  created_at: number;
  created_by: string;
  /** when it was replaced */
  retired_at?: number;
}
const receiveKeys = (): StoredReceiveKey[] => core.db.kvGet<StoredReceiveKey[]>(RECEIVE_KV) ?? [];
const keyIdOf = (pub: Uint8Array) => createHash('sha256').update('vigil-ci-receive-key:').update(pub).digest('hex').slice(0, 16);
function newReceiveKey(by: string): StoredReceiveKey {
  const k = sealedBoxKeyPair();
  const out = {
    key_id: keyIdOf(k.publicKey),
    public: Buffer.from(k.publicKey).toString('base64'),
    private: vaultSeal(Buffer.from(k.privateKey).toString('base64'), RECEIVE_PURPOSE),
    created_at: Date.now(),
    created_by: by,
  };
  k.privateKey.fill(0);
  return out;
}
/** The key jobs seal values to now (made the first time it is asked for): its id and its public half. */
export function ciReceiveKey(): { key_id: string; key: string; created_at: number } {
  let keys = receiveKeys();
  let cur = keys.find((k) => !k.retired_at);
  if (!cur) {
    cur = newReceiveKey('System');
    keys = [...keys, cur];
    core.db.kvSet(RECEIVE_KV, keys);
  }
  return { key_id: cur.key_id, key: cur.public, created_at: cur.created_at };
}
/** A new receive key. The one before opens what was sealed to it for 15 more minutes, then it is gone. */
export function rotateCiReceiveKey(by: string): { key_id: string; key: string; created_at: number } {
  const now = Date.now();
  const kept = receiveKeys()
    .map((k) => (k.retired_at ? k : { ...k, retired_at: now }))
    .filter((k) => now - (k.retired_at ?? now) < RECEIVE_KEY_GRACE_MS);
  const next = newReceiveKey(by);
  core.db.kvSet(RECEIVE_KV, [...kept, next]);
  return { key_id: next.key_id, key: next.public, created_at: next.created_at };
}
/** At start (lost-keys.ts): a receive key whose private half no vault key here opens is replaced; jobs ask for the new one. */
export function replaceLostCiReceiveKey(): number {
  const cur = receiveKeys().find((k) => !k.retired_at);
  if (!cur || storedOpens(cur.private, RECEIVE_PURPOSE)) return 0;
  rotateCiReceiveKey('System');
  return 1;
}
/** Rotation of the vault key (modules/vault-rotate.ts): the private halves sealed again. */
export function resealCiReceiveKeys(re: (sealed: string, purpose: string) => string) {
  const keys = receiveKeys();
  if (!keys.length) return;
  const next = keys.map((k) => ({ ...k, private: re(k.private, RECEIVE_PURPOSE) }));
  if (next.some((k, i) => k.private !== keys[i]!.private)) core.db.kvSet(RECEIVE_KV, next);
}

/**
 * The values a job sent, opened: only names its rule allows, each sealed to a receive key Core holds, and each
 * naming, inside its box, this run and this Core. Throws a refusal that says which name and why (never a value).
 */
function openCiValues(values: unknown, ci: NonNullable<KeyScope['ci']>): RunValues {
  const out: RunValues = new Map();
  if (values === undefined || values === null) return out;
  if (typeof values !== 'object' || Array.isArray(values)) throw new HttpError(400, { code: 'err.ciTrust.valuesShape' });
  const entries = Object.entries(values as Record<string, { key_id?: unknown; sealed?: unknown }>);
  if (!entries.length) return out;
  if (entries.length > CI_VALUES_MAX) throw new HttpError(400, { code: 'err.ciTrust.tooManyValues', params: { max: CI_VALUES_MAX } });
  // what a box may be bound to: a run that has no id binds nothing, so it hands over nothing
  if (!ci.run_id) throw new HttpError(400, { code: 'err.ciTrust.noRunId' });
  const audience = requireCiAudience();
  const now = Date.now();
  const keys = receiveKeys().filter((k) => !k.retired_at || now - k.retired_at < RECEIVE_KEY_GRACE_MS);
  let total = 0;
  for (const [name, v] of entries) {
    if (!CI_VALUE_NAME.test(name)) throw new HttpError(400, { code: 'err.ciTrust.valueName', params: { name: name.slice(0, 64) } });
    if (!ci.value_names.includes(name)) throw new HttpError(403, { code: 'err.ciTrust.valueNotAllowed', params: { name, rule: ci.rule } });
    if (!v || typeof v !== 'object' || typeof v.sealed !== 'string' || typeof v.key_id !== 'string')
      throw new HttpError(400, { code: 'err.ciTrust.valueShape', params: { name } });
    const key = keys.find((k) => k.key_id === v.key_id);
    if (!key) throw new HttpError(400, { code: 'err.ciTrust.valueKey', params: { name } });
    const box = Buffer.from(v.sealed, 'base64');
    total += box.length;
    if (total > CI_VALUES_MAX_BYTES + entries.length * 256)
      throw new HttpError(400, { code: 'err.ciTrust.valuesTooLarge', params: { max: CI_VALUES_MAX_BYTES } });
    let inner: Partial<CiSealedInner>;
    const sk = Buffer.from(vaultOpen(key.private, RECEIVE_PURPOSE), 'base64');
    try {
      inner = JSON.parse(
        new TextDecoder('utf-8', { fatal: true }).decode(
          openSealedBox(new Uint8Array(box), new Uint8Array(Buffer.from(key.public, 'base64')), new Uint8Array(sk)),
        ),
      );
    } catch {
      throw new HttpError(400, { code: 'err.ciTrust.valueDoesNotOpen', params: { name } });
    } finally {
      sk.fill(0);
    }
    // sealed for this run and for this Core: a box kept from another run, or made for another Vigil, is refused
    if (
      !inner ||
      typeof inner !== 'object' ||
      typeof inner.v !== 'string' ||
      String(inner.run_id ?? '') !== ci.run_id ||
      String(inner.aud ?? '').replace(/(?<!\/)\/+$/, '') !== audience
    )
      throw new HttpError(403, { code: 'err.ciTrust.valueOtherRun', params: { name } });
    if (inner.v.length > SECRET_VALUE_MAX)
      throw new HttpError(400, { code: 'err.ciTrust.valuesTooLarge', params: { max: CI_VALUES_MAX_BYTES } });
    out.set(name, { value: inner.v, is_secret: true });
  }
  return out;
}

/**
 * What api.ts asks before a run starts: the values a CI job's deploy carries (`values` in DeployApp's params), opened.
 * Anyone else's `values` is refused: only a CI job under a rule hands a run values. Where the rule says to keep them,
 * they are a change in the secret manager first: applied now, or (a protected environment) a request that waits, and
 * then nothing is deployed until it is decided.
 */
export function openRunValuesFor(name: string, params: Record<string, unknown>, ctx: ApiContext): RunValues | undefined {
  if (params.values === undefined || params.values === null) return undefined;
  const ks = ctx.user.key_scope;
  if (!ks?.ci || name !== 'DeployApp') throw new HttpError(400, { code: 'err.ciTrust.valuesOnlyFromCi' });
  const values = openCiValues(params.values, ks.ci);
  if (!values.size) return undefined;
  const store = ks.ci.store;
  // an approved request being carried out stored (or asked to store) its values when it was made
  if (store && !ctx.approval) {
    const env = envOf(store.environment);
    const names = [...values.keys()];
    const res = submitChange({
      env,
      items: names.map((n) => ({ path: store.path, name: n, value: values.get(n)!.value, is_secret: true })),
      user: ctx.user,
      source: 'ci_oidc',
      comment: `From ${ks.ci.issuer === 'gitlab' ? 'GitLab CI' : 'GitHub Actions'}: ${ks.ci.repository}, ${ks.ci.issuer === 'gitlab' ? 'job' : 'run'} ${ks.ci.run_id}${ks.ci.environment ? `, environment ${ks.ci.environment}` : ''} (the CI trust rule ${ks.ci.rule})`,
    });
    if (res.status !== 'unchanged') {
      audit({
        action: 'oidc_trust.used',
        actor: { type: 'ci_oidc', id: ks.ci.repository_id, name: ciWho(ks.ci) },
        target: { type: 'SecretEnvironment', id: env.id, name: env.name },
        credential: ks.key.slice(CI_KEY_PREFIX.length),
        details: {
          ...jobDetails(ks.ci),
          rule: ks.ci.rule,
          operation: 'StoreValues',
          env: env.slug,
          path: store.path,
          names,
          count: names.length,
          status: res.status,
          ...(res.change ? { change_id: res.change.id } : {}),
        },
        ip: ctx.ip,
      });
    }
    // what waits for approval is not this deploy's: nothing runs with values nobody approved, nor without them
    if (res.status === 'pending' && res.change) {
      const request = getChange(res.change.id)?.approval_id;
      if (request) throw new ApprovalPending({ id: request, status: 'pending' }, env.name);
      throw new HttpError(409, { code: 'err.ciTrust.valuesWait', params: { env: env.name } });
    }
  }
  return values;
}

/**
 * The two reads of a CI job that are not about an app it names (api.ts `CI_CALLS`): a run, which must be on one of
 * its rule's apps, and an approval request, which must be on one of them or be the change its own rule's values made.
 */
export function ciGuard(name: string, p: Record<string, unknown>, ctx: ApiContext) {
  const ks = ctx.user.key_scope;
  if (!ks?.ci) return;
  const inside = (type: string, id: string) => type === 'App' && !!ks.where.resources?.some((r) => r.type === 'App' && r.id === id);
  if (name === 'GetRun') {
    const t = getUpdate(String(p.id ?? ''))?.target;
    if (!t || !inside(String(t.type), String(t.id))) throw new HttpError(404, { code: 'err.misc.noSuchRun' });
  }
  if (name === 'GetApprovalRequest') {
    const r = core.db.get<{ target_type: string; target_id: string; change_id: string | null }>(
      'SELECT target_type, target_id, change_id FROM approval_requests WHERE id = ?',
      String(p.id ?? ''),
    );
    const mine =
      r &&
      (inside(r.target_type, r.target_id) ||
        (r.target_type === 'SecretEnvironment' &&
          !!ks.ci.store &&
          findEnv(r.target_id)?.slug === ks.ci.store.environment &&
          !!r.change_id &&
          (getChange(r.change_id)?.items ?? []).every((i) => ks.ci!.value_names.includes(i.name))));
    if (!mine) throw new HttpError(404, { code: 'err.approvals.noRequest' });
  }
}
