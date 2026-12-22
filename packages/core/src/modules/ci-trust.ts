/**
 * CI trust, as admins and CI jobs reach it (ci-trust.ts holds the rules and checks the tokens).
 *
 *   ListCiTrustRules, GetCiTrustRule        the rules, with the apps each one's patterns pick now
 *   CreateCiTrustRule {name, config}        a rule (shared CiTrustConfigSchema); the repository's ids are looked up
 *   UpdateCiTrustRule {rule, name, config}  when the config gives none
 *   DeleteCiTrustRule {rule}
 *   ResolveCiRepository                     a repository's id and its owner's, as the CI system gives them
 *   TestCiToken {token}                     what Vigil makes of a job's token, check by check and rule by rule
 *   GetCiTrustSetup                         the audience, the addresses and the receive key a workflow needs
 *   RotateCiReceiveKey                      a new key for sealed values
 *   ListAppCiTrust {app}                    the rules that name an app (its "Deploys from CI" facts)
 *   GetCiCredential                         a CI job's credential asks what it is
 *
 *   POST /auth/ci/token                     a CI job's OIDC token for a credential that lasts 15 minutes
 *   GET  /auth/ci/key                       the key a job seals the values it hands a deploy to
 *
 * Rules are an admin's alone: a rule says who gets in without a password. Every change ends the credentials made under
 * the rule before.
 */
import { trimTrailing } from '@vigil/shared/trim';
import { Hono } from 'hono';
import type { CiIssuer, ResourceTarget } from '@vigil/shared';
import { CI_ISSUERS, CI_ISSUER_URL, CiTrustConfigSchema, ciWho } from '@vigil/shared';
import { read, setCiGuard, setRunStartedHook, setRunValuesOpener, write, type ApiContext } from '../api.ts';
import { policyFor } from '../approvals.ts';
import {
  auditCiDenied,
  auditCiRun,
  checkCiRule,
  checkIssuerUrl,
  ciAudience,
  ciCredentialSeconds,
  ciGuard,
  ciReceiveKey,
  ciRuleStopped,
  ciRuleView,
  ciRulesFor,
  createCiRule,
  deleteCiRule,
  exchangeCiCredential,
  getCiRule,
  JWKS_KEEP_MS,
  listCiRules,
  openRunValuesFor,
  requireCiAudience,
  rotateCiReceiveKey,
  takeJti,
  updateCiRule,
  verifyCiToken,
  type CiRule,
} from '../ci-trust.ts';
import { core } from '../core.ts';
import { GuardedReadError, guardedGetJson } from '../guarded-request.ts';
import { failed, lockedSeconds, passed } from '../lockout.ts';
import { can, requireAdmin } from '../permissions.ts';
import { allResources, findResource } from '../resources.ts';
import { bearerOf, clientIp } from '../server.ts';
import { recordWrite } from '../updates.ts';
import { HttpError } from '../users.ts';
import { appHost, appRepoIds, defaultApi } from './github-app.ts';

const SYS: ResourceTarget = { type: 'System', id: '' };

/**
 * A repository's id and its owner's id, from the CI system: through the GitHub App when one of its installations
 * covers the repository (a private one too), else from the host's public API (a public repository, a public GitLab
 * project). Neither: the rule's maker gives the two ids (the token test shows them).
 */
async function resolveCiRepository(
  issuer: CiIssuer,
  issuer_url: string,
  repository: string,
): Promise<{ repository: string; repository_id: string; owner_id: string; via: 'github_app' | 'api' }> {
  const repo = String(repository ?? '')
    .trim()
    .replace(/^\/+|(?<!\/)\/+$/g, '')
    .replace(/\.git$/, '');
  const own = checkIssuerUrl(issuer_url ?? '');
  const cannot = (why: string) => new HttpError(400, { code: 'err.ciTrust.cannotResolve', params: { repository: repo || 'none', why } });
  if (!repo || !/^[\w.-]+(\/[\w.-]+)+$/.test(repo)) throw cannot('a repository is owner/name');
  const read1 = async (url: string, publicOnly: boolean, headers?: Record<string, string>) => {
    try {
      return await guardedGetJson(url, { timeoutMs: 8000, publicOnly, allowHttp: url.startsWith('http://'), headers });
    } catch (e) {
      throw e instanceof GuardedReadError ? cannot(e.message) : e;
    }
  };
  if (issuer === 'github') {
    const host = own ? new URL(own).host.toLowerCase() : 'github.com';
    if (!own || appHost() === host) {
      // no installation covers it: the API below is asked instead
      const viaApp = await appRepoIds(repo).catch(() => undefined);
      if (viaApp) return { ...viaApp, via: 'github_app' };
    }
    // github.com's API (or the one Core is told GitHub is at), or the Enterprise Server's own
    const base = own ? `${new URL(own).origin}/api/v3` : defaultApi();
    const r = await read1(`${base}/repos/${repo}`, base === 'https://api.github.com', {
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
    });
    const j = r.json as { id?: unknown; full_name?: unknown; owner?: { id?: unknown } } | null;
    if (r.status === 200 && typeof j?.id === 'number' && typeof j.owner?.id === 'number')
      return {
        repository: typeof j.full_name === 'string' ? j.full_name : repo,
        repository_id: String(j.id),
        owner_id: String(j.owner.id),
        via: 'api',
      };
    throw cannot(
      r.status === 404
        ? 'GitHub shows no such public repository (a private one is found through the GitHub App, or give its two ids)'
        : `GitHub answered ${r.status}`,
    );
  }
  const r = await read1(`${own || CI_ISSUER_URL.gitlab}/api/v4/projects/${encodeURIComponent(repo)}`, !own);
  const j = r.json as { id?: unknown; path_with_namespace?: unknown; namespace?: { id?: unknown } } | null;
  if (r.status === 200 && typeof j?.id === 'number' && typeof j.namespace?.id === 'number')
    return {
      repository: typeof j.path_with_namespace === 'string' ? j.path_with_namespace : repo,
      repository_id: String(j.id),
      owner_id: String(j.namespace.id),
      via: 'api',
    };
  throw cannot(
    r.status === 404
      ? "GitLab shows no such public project (give a private one's project id and namespace id)"
      : `GitLab answered ${r.status}`,
  );
}

const protectedApps = () =>
  new Set(
    allResources('App')
      .filter((a) => policyFor({ type: 'App', id: a.id })?.covers.includes('deploy'))
      .map((a) => a.id),
  );
const view = (r: CiRule) => ciRuleView(r, protectedApps());

async function inputOf(p: { name?: unknown; config?: unknown }, cur?: CiRule) {
  // nothing is looked up, and nothing saved, for a Core that has no audience to check a token against
  if (!cur) requireCiAudience();
  // a GitLab rule takes only protected branches and tags unless it says otherwise: a new one when its
  // config does not say, a changed one as it was
  let raw: unknown = p.config;
  const m = (raw as { match?: Record<string, unknown> } | null)?.match;
  if (
    raw &&
    typeof raw === 'object' &&
    m &&
    typeof m === 'object' &&
    m.ref_protected === undefined &&
    (raw as { issuer?: unknown }).issuer === 'gitlab'
  )
    raw = { ...raw, match: { ...m, ref_protected: cur ? cur.issuer === 'gitlab' && cur.match.ref_protected : true } };
  // the ids looked up before the rule is checked whole (a rule is never saved on a name alone)
  const pre = CiTrustConfigSchema.safeParse(raw);
  let config: unknown = raw;
  if (pre.success && (!pre.data.match.repository_id || !pre.data.match.owner_id)) {
    const ids = await resolveCiRepository(pre.data.issuer, pre.data.issuer_url, pre.data.match.repository);
    config = {
      ...pre.data,
      match: { ...pre.data.match, repository: ids.repository, repository_id: ids.repository_id, owner_id: ids.owner_id },
    };
  }
  return checkCiRule(p.name, config);
}
const grantWords = (r: CiRule) => {
  const g = r.grants;
  const apps = g.apps.length ? g.apps.join(', ') : 'no app';
  return `${g.access === 'View' ? 'reads' : 'deploys'} ${apps}${g.values.names.length ? `; hands over ${g.values.names.join(', ')}${g.values.store ? ` (kept in ${g.values.store.environment}:${g.values.store.path})` : ' for one deploy'}` : ''}`;
};
const hint = (r: CiRule) => ({
  target: { type: 'CiTrust', id: r.id, name: r.name },
  details: { rule: r.name, issuer: r.issuer, repository: r.match.repository },
});

export function registerCiTrust() {
  setCiGuard(ciGuard);
  setRunValuesOpener(openRunValuesFor);
  setRunStartedHook(auditCiRun);

  read(
    'ListCiTrustRules',
    (_p, ctx) => {
      requireAdmin(ctx.user);
      const prot = protectedApps();
      return listCiRules().map((r) => ciRuleView(r, prot));
    },
    { summary: 'The CI trust rules: which CI jobs Vigil believes (by their OIDC token) and what each gets. Admins only' },
  );
  read(
    'GetCiTrustRule',
    (p: { rule: string }, ctx) => {
      requireAdmin(ctx.user);
      return view(getCiRule(p.rule));
    },
    { summary: 'One CI trust rule, by id or name. Admins only', params: { rule: 'string' } },
  );
  write(
    'CreateCiTrustRule',
    async (p: { name?: unknown; config?: unknown }, ctx: ApiContext) => {
      requireAdmin(ctx.user);
      const input = await inputOf(p);
      const made = createCiRule(input.name, input.config, ctx.user.id);
      recordWrite(
        'CreateCiTrustRule',
        SYS,
        ctx.user,
        `Made the CI trust rule ${made.name}: jobs of ${made.match.repository} (${made.issuer === 'gitlab' ? 'GitLab CI' : 'GitHub Actions'}); ${grantWords(made)}`,
        {},
        hint(made),
      );
      return view(made);
    },
    {
      summary:
        "Make a CI trust rule (issuer, match, grants). The repository's id and its owner's id are looked up and kept when the config gives none: a rule is matched by ids, never by a name. Admins only",
      params: { name: 'string', config: 'CiTrustConfig' },
    },
  );
  write(
    'UpdateCiTrustRule',
    async (p: { rule: string; name?: unknown; config?: unknown }, ctx: ApiContext) => {
      requireAdmin(ctx.user);
      const cur = getCiRule(p.rule);
      const input = await inputOf({ name: p.name ?? cur.name, config: p.config }, cur);
      const next = updateCiRule(cur, input.name, input.config, ctx.user.id);
      recordWrite(
        'UpdateCiTrustRule',
        SYS,
        ctx.user,
        `Changed the CI trust rule ${next.name}${next.enabled ? '' : ' (turned off)'}: ${grantWords(next)}. Every credential made under it before ended`,
        {},
        hint(next),
      );
      return view(next);
    },
    {
      summary: 'Change a CI trust rule (its whole config). Every credential made under it before ends. Admins only',
      params: { rule: 'string', name: 'string?', config: 'CiTrustConfig' },
    },
  );
  write(
    'DeleteCiTrustRule',
    (p: { rule: string }, ctx: ApiContext) => {
      requireAdmin(ctx.user);
      const cur = getCiRule(p.rule);
      deleteCiRule(cur.id);
      recordWrite(
        'DeleteCiTrustRule',
        SYS,
        ctx.user,
        `Deleted the CI trust rule ${cur.name}: jobs of ${cur.match.repository} are no longer believed under it`,
        {},
        hint(cur),
      );
      return { ok: true };
    },
    { summary: 'Delete a CI trust rule. Every credential made under it ends. Admins only', params: { rule: 'string' } },
  );
  read(
    'ResolveCiRepository',
    async (p: { issuer?: string; issuer_url?: string; repository?: string }, ctx) => {
      requireAdmin(ctx.user);
      const issuer = (CI_ISSUERS as readonly string[]).includes(String(p.issuer)) ? (p.issuer as CiIssuer) : 'github';
      return resolveCiRepository(issuer, String(p.issuer_url ?? ''), String(p.repository ?? ''));
    },
    {
      summary:
        "A repository's id and its owner's id, as the CI system gives them (through the GitHub App when it covers the repository, else the host's public API). Admins only",
      params: { issuer: 'github | gitlab', issuer_url: 'string?', repository: 'string' },
    },
  );
  write(
    'TestCiToken',
    async (p: { token?: unknown }, ctx: ApiContext) => {
      requireAdmin(ctx.user);
      const v = await verifyCiToken(p.token);
      const identity = v.ok ? v.ci.identity : v.identity;
      const considered = (v.ok ? v.considered : (v.considered ?? [])).map((c) => ({
        id: c.rule.id,
        name: c.rule.name,
        matches: !c.problem,
        ...(c.problem ? { condition: c.problem.condition, had: c.problem.had } : {}),
      }));
      // a token shown to a person is used up: whoever read it over their shoulder exchanges nothing with it
      const jti = v.ok ? v.ci.jti : v.jti;
      const exp = v.ok ? v.ci.exp : v.exp;
      const spent = identity && jti && exp ? !takeJti(identity.iss, jti, exp) : false;
      recordWrite(
        'TestCiToken',
        SYS,
        ctx.user,
        identity
          ? `Tested a CI job's token (${ciWho(identity)}): ${
              v.ok
                ? `it matches ${considered
                    .filter((c) => c.matches)
                    .map((c) => c.name)
                    .join(', ')}`
                : `refused (${v.why})`
            }. The token is used up`
          : `Tested a CI job's token: refused (${v.ok ? '' : v.why})`,
      );
      return {
        ok: v.ok,
        ...(v.ok ? {} : { refused: v.why }),
        ...(identity ? { identity, who: ciWho(identity) } : {}),
        rules: considered,
        already_used: spent,
        audience: ciAudience(),
      };
    },
    {
      summary:
        "What Vigil makes of a CI job's OIDC token: whether its signature, issuer, audience and times hold, what it says of the job (the repository's id and its owner's id among it), and for each rule of its issuer whether it matches or which condition stops it. The token is used up by the test and is never kept. Admins only",
      params: { token: 'string' },
    },
  );
  read(
    'GetCiTrustSetup',
    (_p, ctx) => {
      requireAdmin(ctx.user);
      // the addresses are Core's own; the audience is empty until it was told its public URL
      const base = trimTrailing(core.config.public_url.trim(), '/');
      return {
        audience: ciAudience(),
        audience_set: !!ciAudience(),
        token_url: `${base}/auth/ci/token`,
        key_url: `${base}/auth/ci/key`,
        credential_seconds: ciCredentialSeconds(),
        issuers: CI_ISSUER_URL,
        receive_key: ciReceiveKey(),
        github_app_host: appHost(),
      };
    },
    {
      summary:
        'What a workflow needs to sign in with its own identity: the audience its token must carry, where it is exchanged, and the key values are sealed to. Admins only',
    },
  );
  write(
    'RotateCiReceiveKey',
    (_p, ctx: ApiContext) => {
      requireAdmin(ctx.user);
      const k = rotateCiReceiveKey(ctx.user.id);
      recordWrite(
        'RotateCiReceiveKey',
        SYS,
        ctx.user,
        `Made a new key for the values CI jobs hand over (${k.key_id}); the one before opens what was sealed to it for 15 more minutes`,
        {},
        { details: { key: k.key_id } },
      );
      return k;
    },
    {
      summary:
        'A new receive key: the key pair CI jobs seal the values they hand a deploy to. The one before still opens what was sealed to it for 15 minutes. Admins only',
    },
  );
  read(
    'ListAppCiTrust',
    (p: { app?: string }, ctx) => {
      const app = findResource('App', String(p.app ?? ''));
      if (!app || !can(ctx.user, { type: 'App', id: app.id }, 'View'))
        throw new HttpError(404, { code: 'err.noTypeNamed', params: { type: 'App', ref: String(p.app ?? '') } });
      const prot = !!policyFor({ type: 'App', id: app.id })?.covers.includes('deploy');
      return {
        protected: prot,
        rules: ciRulesFor(app.name).map((r) => ({
          id: r.id,
          name: r.name,
          // a rule whose last saver is no admin any more deploys nothing
          enabled: r.enabled && !ciRuleStopped(r),
          issuer: r.issuer,
          repository: r.match.repository,
          refs: r.match.refs,
          environments: r.match.environments,
          workflows: r.match.workflows,
          access: r.grants.access,
          values: r.grants.values.names,
          last_used_at: r.last_used_at,
          last_used: r.last_used,
        })),
      };
    },
    {
      summary:
        "The CI trust rules that name an app: which repository's jobs may read or deploy it with their own identity, and when one last did. For everyone who may view the app",
      params: { app: 'string' },
    },
  );
  read(
    'GetCiCredential',
    (_p, ctx) => {
      const ks = ctx.user.key_scope;
      if (!ks?.ci) throw new HttpError(404, { code: 'err.ciTrust.notACredential' });
      return {
        rule: ks.ci.rule,
        access: ks.access,
        who: ciWho(ks.ci),
        apps: allResources('App')
          .filter((a) => ks.where.resources?.some((r) => r.id === a.id))
          .map((a) => a.name),
        values: ks.ci.value_names,
        store: ks.ci.store,
        run_id: ks.ci.run_id,
        audience: ciAudience(),
        receive_key: ks.ci.value_names.length ? ciReceiveKey() : null,
      };
    },
    {
      summary:
        "A CI job's credential asks what it is: its rule, its access, the apps it reaches, the values it may hand a deploy and the key to seal them to",
    },
  );
}

const NO_AUDIENCE =
  "This Vigil was not told its public URL, so it takes no CI job's token: set VIGIL_PUBLIC_URL (or VIGIL_CI_AUDIENCE) and start Vigil again.";
/** wrong tokens from one address: 20 lock it for a while (lockout.ts, in the database) */
const addressKey = (ip: string) => `ci-token:${ip}`;

/**
 * POST /auth/ci/token: a CI job's OIDC token (`{"token": "…"}`, or as a bearer) for a credential that lasts 15
 * minutes and is the rule's grant. A token that is not valid and a job no rule names are answered alike. Twenty
 * refused tokens from one address and its refusals are 429 for a while; a token a rule takes is still taken.
 */
export function ciAuthRoutes() {
  const r = new Hono();
  r.get('/key', (c) => {
    c.header('Cache-Control', 'no-store');
    if (!ciAudience()) return c.json({ error: NO_AUDIENCE, code: 'err.ciTrust.noAudience' }, 409);
    const k = ciReceiveKey();
    return c.json({ key_id: k.key_id, key: k.key, audience: ciAudience() });
  });
  r.post('/token', async (c) => {
    const ip = clientIp(c);
    // a locked address is answered 429 for what would be refused, and never for a token a rule takes.
    // Runners share addresses (a CI system's pool, an office's gateway, a proxy in front of Core): refusing everyone
    // there let whoever can send twenty wrong tokens from one stop every deploy from it. A token cannot be guessed,
    // so nothing is lost by still looking at one
    const wait = lockedSeconds(addressKey(ip));
    let body: { token?: unknown; rule?: unknown } = {};
    try {
      body = ((await c.req.json()) ?? {}) as typeof body;
    } catch {
      // a body that is not JSON is refused below
    }
    const token = typeof body?.token === 'string' ? body.token : bearerOf(c);
    c.header('Cache-Control', 'no-store');
    const no = () => {
      if (wait > 0) return c.json({ error: `Too many refused tokens from this address. Wait ${wait} seconds.` }, 429);
      failed(addressKey(ip), { threshold: 20 });
      return c.json(
        {
          error:
            "No CI trust rule takes this token, or the token is not valid. Check the rule's conditions against the job (repository, ref, environment, workflow) and that the token's audience is this Vigil's public URL. An admin can test a token in Settings › CI trust.",
        },
        401,
      );
    };
    const verdict = await verifyCiToken(token);
    if (!verdict.ok) {
      // two refusals are this Core's own state and say nothing of the token: said plainly, so a job's log shows why
      if (verdict.why === 'no_audience') return c.json({ error: NO_AUDIENCE, code: 'err.ciTrust.noAudience' }, 409);
      if (verdict.why === 'keys_too_old')
        return c.json(
          {
            error: `Vigil could not read this issuer's signing keys for more than ${Math.round(JWKS_KEEP_MS / 3_600_000)} hours, so it takes none of its tokens until it can. Check that Vigil reaches the issuer.`,
            code: 'err.ciTrust.refused.keys_too_old',
          },
          503,
        );
      auditCiDenied(verdict.identity, verdict.why, { ip });
      return no();
    }
    const { identity } = verdict.ci;
    const named = typeof body?.rule === 'string' && body.rule ? body.rule.toLowerCase() : '';
    const rule = named
      ? verdict.ci.rules.find((x) => x.id === body.rule || x.name.toLowerCase() === named)
      : verdict.ci.rules.length === 1
        ? verdict.ci.rules[0]
        : undefined;
    // the caller is a job a rule names: it is told which rules to choose from (their names, nothing else)
    if (!rule && !named && verdict.ci.rules.length > 1)
      return c.json(
        {
          error: `More than one CI trust rule takes this job: name one (${verdict.ci.rules.map((x) => x.name).join(', ')})`,
          rules: verdict.ci.rules.map((x) => x.name),
        },
        400,
      );
    if (!rule) {
      auditCiDenied(identity, 'no_rule', { ip });
      return no();
    }
    if (!takeJti(identity.iss, verdict.ci.jti, verdict.ci.exp)) {
      auditCiDenied(identity, 'replay', { rule: rule.name, ip });
      return c.json(
        {
          error:
            "This job's token was used before: a token is taken once. Ask for a new one (GitHub issues one for every request; on GitLab, declare one id token for each use, or keep the credential for the job).",
          replay: true,
        },
        401,
      );
    }
    try {
      const cred = exchangeCiCredential(verdict.ci, rule, { ip, user_agent: c.req.header('user-agent') });
      // a real job among refused tokens does not unlock the address for them
      if (wait <= 0) passed(addressKey(ip));
      return c.json({
        token: cred.token,
        token_type: 'Bearer',
        expires_at: cred.expires_at,
        expires_in: cred.expires_in,
        rule: cred.rule,
        access: cred.access,
        apps: cred.apps,
        run_id: identity.run_id,
      });
    } catch (e) {
      if (!(e instanceof HttpError)) throw e;
      return c.json({ error: e.message, ...(e.code ? { code: e.code } : {}) }, e.status as 403);
    }
  });
  return r;
}
