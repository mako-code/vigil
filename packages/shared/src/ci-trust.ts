/**
 * CI trust, the part both ends read: a rule's shape (`CiTrustConfigSchema`), what a CI job's OIDC token says
 * (`CiIdentity`, from GitHub's and GitLab's claims) and whether a rule's conditions take it (`ciMatchProblem`). Pure:
 * Core verifies the token first (core/ci-trust.ts); nothing here is a check of who signed it.
 *
 * One model for every CI identity. A rule says which jobs Vigil believes and what such a job gets:
 *
 *   name: acme-api-production
 *   config:
 *     issuer: github
 *     match:
 *       repository: acme/api              # for people; its id and its owner's id are what is matched
 *       repository_id: "701234567"
 *       owner_id: "9919"
 *       refs: [refs/heads/main]
 *       environments: [production]
 *       workflows: [acme/api/.github/workflows/deploy.yml@refs/heads/main]
 *     grants:
 *       apps: [api, "api-*"]             # the apps its credential reaches, by name or pattern
 *       access: Operate                   # View: read them and their runs; Operate: also deploy them
 *       values: { names: [MIGRATION_TOKEN] }   # values it may hand a deploy, sealed; this deploy only unless `store`
 */
import { trimTrailing } from './trim.ts';
import { z } from 'zod';
import { refMatches, refPatternProblem } from './deploy-safety.ts';
import { matchesPattern, patternProblem } from './text.ts';

export const CI_ISSUERS = ['github', 'gitlab'] as const;
export type CiIssuer = (typeof CI_ISSUERS)[number];
/** where each CI system's tokens come from when a rule names no address of its own */
export const CI_ISSUER_URL: Record<CiIssuer, string> = {
  github: 'https://token.actions.githubusercontent.com',
  gitlab: 'https://gitlab.com',
};
export const CI_RUNNERS = ['', 'hosted', 'self-hosted'] as const;
/**
 * The events a rule takes only when it lists them: their tokens are issued to code someone proposed, not code that
 * was merged. A pull request's own events, the reviews of one (GitHub runs the workflow of the pull request's merge
 * commit for them), a merge queue's trial merge, and GitLab's merge request pipelines.
 */
export const CI_PULL_REQUEST_EVENTS = [
  'pull_request',
  'pull_request_target',
  'pull_request_review',
  'pull_request_review_comment',
  'merge_group',
  'merge_request_event',
  'external_pull_request_event',
] as const;
/** A ref that is a pull or merge request's (GitHub `refs/pull/7/merge`, GitLab `refs/merge-requests/7/head`): proposed code, whatever the event is called. */
export const ciProposedRef = (ref: string) => /^refs\/(pull|merge-requests)\//.test(ref);
export const CI_VALUE_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,119}$/;
export const CI_VALUES_MAX = 50;
export const CI_VALUES_MAX_BYTES = 64 * 1024;
/** how long the credential a CI job exchanges its token for lasts */
export const CI_CREDENTIAL_SECONDS = 15 * 60;
export const CI_ACCESS = ['View', 'Operate'] as const;

const list = (max: number, each = 300) => z.array(z.string().trim().min(1).max(each)).max(max).default([]);
export const CiTrustMatchSchema = z.object({
  /** owner/name (GitHub) or the project's full path (GitLab): for people; the ids below are what is matched */
  repository: z.string().trim().min(1).max(300),
  /** the repository's (GitLab: project's) id and its owner's (namespace's) id; empty: looked up when the rule is saved */
  repository_id: z.string().trim().max(40).regex(/^\d*$/).default(''),
  owner_id: z.string().trim().max(40).regex(/^\d*$/).default(''),
  /** ref patterns over the whole ref (`refs/heads/main`, `refs/tags/v*`); a pattern without `refs/` is a branch. None: any ref */
  refs: list(20, 200),
  /** GitLab only: take a job only when its branch or tag is protected in the project (the token's `ref_protected`). On for a new GitLab rule */
  ref_protected: z.boolean().default(false),
  /** the job's environment (GitHub Environments, GitLab environments). None: any, or no environment */
  environments: list(20, 200),
  /** GitHub's `job_workflow_ref` (owner/repo/.github/workflows/deploy.yml@refs/heads/main), GitLab's `ci_config_ref_uri`; patterns. None: any */
  workflows: list(20, 400),
  /** the events taken (GitHub's `event_name`, GitLab's `pipeline_source`). None: every event but a pull or merge request's */
  events: list(20, 60),
  /** '' any; `hosted`: the CI system's own runners; `self-hosted`: yours */
  runner: z.enum(CI_RUNNERS).default(''),
});
export const CiTrustGrantsSchema = z.object({
  /** the apps a job's credential reaches: names, or patterns (`api-*`), matched as the apps are named when it asks */
  apps: list(100, 200),
  /** View: read those apps and their runs. Operate: also deploy, roll back, pull, restart them */
  access: z.enum(CI_ACCESS).default('Operate'),
  /** values a job may hand a deploy, sealed: only these names. `store`: kept in the secret manager as a change; none: this deploy only */
  values: z
    .object({
      names: z.array(z.string().regex(CI_VALUE_NAME)).max(CI_VALUES_MAX).default([]),
      store: z
        .object({ environment: z.string().trim().min(1).max(64), path: z.string().trim().min(1).max(300).default('/') })
        .nullable()
        .default(null),
    })
    .default({ names: [], store: null }),
});
export const CiTrustConfigSchema = z.object({
  description: z.string().max(500).default(''),
  enabled: z.boolean().default(true),
  issuer: z.enum(CI_ISSUERS).default('github'),
  /** a GitHub Enterprise Server's token service (https://HOST/_services/token) or a self-managed GitLab (https://HOST); empty: github.com, gitlab.com */
  issuer_url: z.string().trim().max(300).default(''),
  match: CiTrustMatchSchema,
  grants: CiTrustGrantsSchema.default(() => CiTrustGrantsSchema.parse({})),
});
export type CiTrustConfig = z.infer<typeof CiTrustConfigSchema>;
export type CiTrustMatch = z.infer<typeof CiTrustMatchSchema>;
export type CiTrustGrants = z.infer<typeof CiTrustGrantsSchema>;
export const CI_RULE_NAME = /^[\w .-]{1,64}$/;

/** A CI trust rule as the API gives it. */
export interface CiTrustRule extends CiTrustConfig {
  id: string;
  name: string;
  /** on, and still taking no job: whoever saved it last is no admin any more (an admin saves it again to take it over) */
  stopped: boolean;
  /** the issuer address its tokens carry */
  issuer_address: string;
  /** the apps its patterns pick now */
  apps_now: { id: string; name: string; protected: boolean }[];
  created_by: string;
  created_at: number;
  updated_at: number;
  updated_by: string;
  last_used_at: number | null;
  /** who used it last: "acme/api · run 4821 · production" */
  last_used: string;
}

/** A CI job, as its verified token names it. Ids are strings: GitHub sends them as strings, GitLab as either. */
export interface CiIdentity {
  issuer: CiIssuer;
  /** the token's `iss`, exactly */
  iss: string;
  /** owner/name, or the project's full path */
  repository: string;
  repository_id: string;
  owner: string;
  owner_id: string;
  /** the whole ref: refs/heads/main, refs/tags/v1.2.0, refs/pull/7/merge */
  ref: string;
  /** GitLab: whether the ref is protected in the project ('true' | 'false'); '' when the token does not say (GitHub's never does) */
  ref_protected: string;
  /** '' when the job names no environment */
  environment: string;
  /** GitHub's job_workflow_ref, GitLab's ci_config_ref_uri */
  workflow: string;
  event: string;
  /** hosted | self-hosted | '' (not said) */
  runner: string;
  /** GitHub: the workflow run; GitLab: the job. What a sealed value is bound to */
  run_id: string;
  run_attempt: string;
  /** who started it (a login) */
  actor: string;
  sha: string;
}

const str = (x: unknown): string =>
  typeof x === 'string' ? x : typeof x === 'number' && Number.isFinite(x) ? String(x) : typeof x === 'boolean' ? String(x) : '';

/** The issuer address a rule's tokens carry: its own (no trailing slash), or the CI system's public one. */
export function ciIssuerUrl(issuer: CiIssuer, issuer_url: string | undefined): string {
  const own = trimTrailing((issuer_url ?? '').trim(), '/');
  return own || CI_ISSUER_URL[issuer];
}
/** Where an issuer publishes its signing keys. */
export function ciJwksUrl(issuer: CiIssuer, iss: string): string {
  return issuer === 'github' ? `${iss}/.well-known/jwks` : `${iss}/oauth/discovery/keys`;
}

/** What the claims of a token say, read as the CI system that issued it writes them. */
export function ciIdentityOf(issuer: CiIssuer, claims: Record<string, unknown>): CiIdentity {
  if (issuer === 'github') {
    return {
      issuer,
      iss: str(claims.iss),
      repository: str(claims.repository),
      repository_id: str(claims.repository_id),
      owner: str(claims.repository_owner),
      owner_id: str(claims.repository_owner_id),
      ref: str(claims.ref),
      ref_protected: '',
      environment: str(claims.environment),
      workflow: str(claims.job_workflow_ref),
      event: str(claims.event_name),
      runner: claims.runner_environment === 'github-hosted' ? 'hosted' : claims.runner_environment === 'self-hosted' ? 'self-hosted' : '',
      run_id: str(claims.run_id),
      run_attempt: str(claims.run_attempt),
      actor: str(claims.actor),
      sha: str(claims.sha),
    };
  }
  const ref =
    str(claims.ref_path) || (str(claims.ref) ? `${claims.ref_type === 'tag' ? 'refs/tags/' : 'refs/heads/'}${str(claims.ref)}` : '');
  return {
    issuer,
    iss: str(claims.iss),
    repository: str(claims.project_path),
    repository_id: str(claims.project_id),
    owner: str(claims.namespace_path),
    owner_id: str(claims.namespace_id),
    ref,
    // GitLab writes it as the string "true" or "false"
    ref_protected: str(claims.ref_protected) === 'true' ? 'true' : str(claims.ref_protected) === 'false' ? 'false' : '',
    environment: str(claims.environment),
    workflow: str(claims.ci_config_ref_uri),
    event: str(claims.pipeline_source),
    runner: claims.runner_environment === 'gitlab-hosted' ? 'hosted' : claims.runner_environment === 'self-hosted' ? 'self-hosted' : '',
    run_id: str(claims.job_id),
    run_attempt: '',
    actor: str(claims.user_login),
    sha: str(claims.sha),
  };
}

/** A rule's ref pattern as it is matched: over the whole ref; one without `refs/` names a branch. */
export const ciRefPattern = (p: string) => (p.trim().startsWith('refs/') ? p.trim() : `refs/heads/${p.trim()}`);

/** The conditions of a rule, in the order they are asked. */
export const CI_CONDITIONS = ['repository', 'owner', 'event', 'ref', 'ref_protected', 'environment', 'workflow', 'runner'] as const;
export type CiCondition = (typeof CI_CONDITIONS)[number];

/**
 * The first condition of a rule that does not take a job (and what the job had there), or undefined when every one
 * does. The repository and its owner are matched by id alone: a repository renamed or moved keeps its id and still
 * matches; one deleted and made again under the same name has a new id and does not. A fork is another repository. A
 * pull request's event (and any job on a pull request's ref) is taken only by a rule that lists its event.
 */
export function ciMatchProblem(match: CiTrustMatch, id: CiIdentity): { condition: CiCondition; had: string } | undefined {
  if (!match.repository_id || !id.repository_id || id.repository_id !== match.repository_id)
    return { condition: 'repository', had: id.repository };
  if (!match.owner_id || !id.owner_id || id.owner_id !== match.owner_id) return { condition: 'owner', had: id.owner };
  // with no events listed, proposed code is refused by what it is, not only by the two names it most
  // often has: every pull request event, and any job whose ref is a pull or merge request's
  if (
    match.events.length
      ? !match.events.includes(id.event)
      : !id.event || (CI_PULL_REQUEST_EVENTS as readonly string[]).includes(id.event) || ciProposedRef(id.ref)
  )
    return { condition: 'event', had: id.event };
  if (match.refs.length && !match.refs.some((p) => refMatches(ciRefPattern(p), id.ref))) return { condition: 'ref', had: id.ref };
  // only a ref the project protects (who may push there is the project's own rule); a token that does not say is not one
  if (match.ref_protected && id.ref_protected !== 'true') return { condition: 'ref_protected', had: id.ref_protected };
  if (
    match.environments.length &&
    !(id.environment && match.environments.some((e) => (/[*?[]/.test(e) ? refMatches(e, id.environment) : e === id.environment)))
  )
    return { condition: 'environment', had: id.environment };
  if (match.workflows.length && !(id.workflow && match.workflows.some((w) => refMatches(w, id.workflow))))
    return { condition: 'workflow', had: id.workflow };
  if (match.runner && match.runner !== id.runner) return { condition: 'runner', had: id.runner };
  return undefined;
}

/** Why a rule's patterns cannot be saved, or undefined. */
export function ciPatternProblem(c: {
  match: Pick<CiTrustMatch, 'refs' | 'environments' | 'workflows'>;
  grants: Pick<CiTrustGrants, 'apps'>;
}): string | undefined {
  for (const p of [...c.match.refs.map(ciRefPattern), ...c.match.environments, ...c.match.workflows]) {
    const why = refPatternProblem(p);
    if (why) return why;
  }
  for (const p of c.grants.apps) {
    const why = patternProblem(p);
    if (why) return why;
  }
  return undefined;
}

/** Whether a rule's app patterns pick an app of this name. */
export const ciGrantsApp = (grants: Pick<CiTrustGrants, 'apps'>, name: string) =>
  grants.apps.some((p) => p === name || matchesPattern(name, p));

/** "acme/api · run 4821 · production": who a CI job is, for a run, a session and the audit log. */
export function ciWho(id: Pick<CiIdentity, 'repository' | 'run_id' | 'environment' | 'issuer'>): string {
  return [id.repository, `${id.issuer === 'gitlab' ? 'job' : 'run'} ${id.run_id || '?'}`, id.environment].filter(Boolean).join(' · ');
}

/** What is kept of a job where it acted (a run's `ci`, a credential's row): names and numbers, never a token. */
export interface CiRunNote {
  rule: string;
  issuer: CiIssuer;
  repository: string;
  repository_id: string;
  ref: string;
  environment: string;
  workflow: string;
  event: string;
  run_id: string;
  run_attempt: string;
  actor: string;
  sha: string;
  /** the names of the values it handed this run, for this deploy only */
  values?: string[];
}

/** What is inside each box: the value, and the run and the Core it was sealed for. */
export interface CiSealedInner {
  v: string;
  run_id: string;
  aud: string;
}

/** The job a credential's scope names, as a run keeps it. */
export function ciNoteOf(ci: CiRunNote): CiRunNote {
  const { rule, issuer, repository, repository_id, ref, environment, workflow, event, run_id, run_attempt, actor, sha } = ci;
  return { rule, issuer, repository, repository_id, ref, environment, workflow, event, run_id, run_attempt, actor, sha };
}
