/**
 * Git webhooks, mounted at /listener:
 *
 *   POST /listener/<provider>/<type>/<id or name>/<action>
 *
 *   provider  github | gitlab | gitea | forgejo | bitbucket
 *   type      app (deploy, refresh) · build (build) · blueprint (refresh, apply)
 *             workflow (the branch to listen for, or __ANY__; default main)
 *
 *   POST /listener/custom/app/<id or name>/deploy
 *
 * A CI's own body, not a git host's, every field optional: an image app takes `{"image": "<tag, digest or reference>"}`
 * (its own repository, with that tag or digest); an app takes `{"commit": "<hex>", "images": {"<service>": "<image>"}}`
 * (an exact commit of its repository; each image of the repository that service runs, written where its compose names
 * it: apps.ts DeployApp, shared planAppImages). Signed as a Custom alerter signs: X-Vigil-Signature: t=<unix seconds>,
 * v1=<hex HMAC-SHA256 of "<t>." and the raw body>, t within five minutes of Core's clock. Only with the resource's own
 * webhook secret (never Core's shared one), through the same body cap, rate limit, replay table and runHook.
 * Only while its `deploy_on.ci` switch is on (off by default; 403 otherwise). At most one CI body
 * waits per resource (a newer one takes its place), and a body signed before the newest one taken is refused (409).
 *
 * Every request is verified with the resource's webhook_secret, else Core's (VIGIL_WEBHOOK_SECRET):
 *   GitHub     X-Hub-Signature-256: sha256=<HMAC-SHA256 of the raw body>
 *   GitLab     X-Gitlab-Token: <the secret>
 *   Gitea      X-Gitea-Signature: <hex HMAC-SHA256>        (X-Hub-Signature-256 is accepted too)
 *   Forgejo    X-Forgejo-Signature or X-Gitea-Signature: <hex HMAC-SHA256>
 *   Bitbucket  X-Hub-Signature: sha256=<hex HMAC-SHA256>
 * With no secret configured anywhere, every request is refused (401): an unsigned hook would let anyone who
 * can reach Core deploy. What an app or build runs on is its `deploy_on` (triggerFor: pushes to branches,
 * tags matching a pattern, published releases, or nothing); anything else is answered 200 and ignored. Each delivery is
 * taken once: a replay of one taken in the last 30 days (the same body for the same resource and action, whatever its
 * delivery id or provider path, or the same delivery id) is refused with 409, and a push or release the host says it
 * made over a day ago with 400 (GitHub says when it was pushed, the others do not: a commit's own time says nothing). Accepted work runs as whoever last saved the resource and is answered 202 with the run's id; a
 * delivery that lands while the same work runs is queued once.
 *
 *   POST /listener/github-app
 *
 * Every delivery of the GitHub App (modules/github-app.ts verifies it, takes it once and applies installation events).
 * Its pushes and releases are read by the same parseGitEvent and run through the same runHook, so triggerFor alone
 * decides what runs and on which ref, whichever way a delivery came.
 *
 * A third way a push arrives, for a Vigil no git host can reach: Check for new commits (`deploy_on.poll`,
 * modules/commit-poll.ts) asks the repository on a schedule and hands what moved to runHook as a GitEvent of the
 * `poll` provider. A push a poll found and the same push a webhook delivered are one run (takeRef).
 */
import { trimTrailing } from '@vigil/shared/trim';
import { workflowRunParams } from './workflow-trigger.ts';
import { Hono, type Context } from 'hono';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { DeployOn, PollState, Resource, ResourceType } from '@vigil/shared';
import {
  describeTriggers,
  effectiveTriggers,
  imageWithTag,
  isRefName,
  planAppImages,
  refMatches,
  refPatternProblem,
  SYNC_FROM_APP,
} from '@vigil/shared';
import { core } from './core.ts';
import { clientIp } from './server.ts';
import { CI_HOOK, dispatch, read, runningFor, startExecution, cancelRunning, type StartedExecution, ApprovalPending } from './api.ts';
import { can, require_ } from './permissions.ts';
import { allResources, findResource, getResource, onSave, runnerFor } from './resources.ts';
import { HttpError } from './users.ts';
import { composeFiles, composeText, writtenHere } from './modules/apps.ts';
import { log } from './log.ts';
import { getUpdate } from './updates.ts';
import { hasWaiting, queueAfter, type CommitReport } from './work-queue.ts';
export { resumeWebhookQueue } from './work-queue.ts';
import { coded } from './said.ts';
import type { Coded } from '@vigil/shared/i18n/core';

/** what an unknown or secretless resource's signature is checked against, so it costs the same as a real one */
const STAND_IN_SECRET = randomBytes(32).toString('hex');

const WEBHOOK_PROVIDERS = ['github', 'gitlab', 'gitea', 'forgejo', 'bitbucket'] as const;
export type Provider = (typeof WEBHOOK_PROVIDERS)[number];

const TYPE_OF = { app: 'App', build: 'Build', blueprint: 'Blueprint', workflow: 'Workflow' } as const;
export type Slug = keyof typeof TYPE_OF;
const SLUG_OF = Object.fromEntries(Object.entries(TYPE_OF).map(([k, v]) => [v, k])) as Record<string, Slug>;
const ACTIONS: Record<Slug, string[] | 'branch'> = {
  app: ['deploy', 'refresh'],
  build: ['build'],
  blueprint: ['refresh', 'apply'],
  workflow: 'branch',
};
const ANY_BRANCH = '__ANY__';

/** Vigil: a CI's own body (not a git host's), for apps; signed as a Custom alerter signs */
const CI_PROVIDER = 'custom';
/** a push, tag or release Vigil found by asking the repository (Check for new commits), not one a host delivered */
export const POLL_PROVIDER = 'poll';
/** the Activity's parent of a run a poll started: a webhook's kind, so approvals read it as one */
export const POLL_PARENT = `webhook:${POLL_PROVIDER}`;
const CI_SIGNATURE_HEADER = 'X-Vigil-Signature';
const CI_SLUGS: Slug[] = ['app'];
/** how far a CI body's signed time may be from Core's clock */
const CI_WINDOW_S = 300;
/** the Activity' parent for a CI body's run (its Deploy runs take the image a CI names, as mayChooseImage allows) */
const CI_PARENT = CI_HOOK;

const SIGNATURE_HEADER: Record<Provider, string> = {
  github: 'X-Hub-Signature-256',
  gitlab: 'X-Gitlab-Token',
  gitea: 'X-Gitea-Signature',
  forgejo: 'X-Forgejo-Signature',
  bitbucket: 'X-Hub-Signature',
};

const MAX_BODY = 25 * 1024 * 1024;

export type Hookable = Resource<'App' | 'Build' | 'Blueprint' | 'Workflow'>;
const cfg = (r: Hookable) =>
  r.config as unknown as {
    webhook_enabled?: boolean;
    webhook_secret?: string;
    push_always_deploys?: boolean;
    branch?: string;
    deploy_on?: Partial<DeployOn>;
  };

/**
 * The secret that signs this resource's hooks, and where it came from. An image app's hooks take its own secret only:
 * it deploys from no repository, so Core's shared secret (VIGIL_WEBHOOK_SECRET) could not bind a delivery to it.
 */
function webhookSecret(r: Hookable): { secret: string; from: 'resource' | 'core' | 'none' } {
  const own = cfg(r).webhook_secret ?? '';
  if (own) return { secret: own, from: 'resource' };
  if (core.config.webhook_secret && !(r.type === 'App' && (r.config as { source?: string }).source === 'image'))
    return { secret: core.config.webhook_secret, from: 'core' };
  return { secret: '', from: 'none' };
}

/**
 * A CI body's signature: X-Vigil-Signature `t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>." + the raw body>`, as a
 * Custom alerter signs, with t within CI_WINDOW_S of now. Returns the signed time, or why it is refused.
 */
function verifyCi(c: Context, body: Buffer, secret: string): { t: string } | { error: string } {
  const h = c.req.header('x-vigil-signature')?.trim() ?? '';
  const parts = Object.fromEntries(
    h
      .split(',')
      .map((x) => x.trim().split('=', 2) as [string, string])
      .filter((x) => x.length === 2),
  );
  const t = parts.t ?? '';
  const given = (parts.v1 ?? '').toLowerCase();
  // the HMAC is computed whatever the header holds, so a bad header costs what a bad signature does
  const expected = createHmac('sha256', secret)
    .update(Buffer.concat([Buffer.from(`${t}.`, 'utf8'), body]))
    .digest('hex');
  if (!h || !/^\d{1,12}$/.test(t) || !/^[0-9a-f]{64}$/.test(given))
    return { error: `No ${CI_SIGNATURE_HEADER} header of the form t=<unix seconds>,v1=<hex HMAC-SHA256>` };
  if (!safeEqual(given, expected)) return { error: 'The signature does not match' };
  if (Math.abs(Date.now() / 1000 - Number(t)) > CI_WINDOW_S)
    return { error: `The signed time is more than ${CI_WINDOW_S / 60} minutes from Core's clock` };
  return { t };
}

// over the bytes as sent (a BOM or a bad byte is not dropped or replaced first)
const hmacHex = (secret: string, body: Buffer) => createHmac('sha256', secret).update(body).digest('hex');
/** constant-time equality of two strings of any length */
export function safeEqual(a: string, b: string) {
  const x = createHash('sha256').update(a).digest();
  const y = createHash('sha256').update(b).digest();
  return timingSafeEqual(x, y) && a.length === b.length;
}

function verify(provider: Provider, c: Context, body: Buffer, secret: string): string | null {
  const h = (n: string) => c.req.header(n)?.trim();
  if (provider === 'gitlab') {
    const token = h('x-gitlab-token');
    if (!token) return 'No X-Gitlab-Token header';
    return safeEqual(token, secret) ? null : 'The X-Gitlab-Token does not match';
  }
  const expected = hmacHex(secret, body);
  const candidates =
    provider === 'github'
      ? [h('x-hub-signature-256')]
      : provider === 'bitbucket'
        ? [h('x-hub-signature'), h('x-hub-signature-256')]
        : [h('x-forgejo-signature'), h('x-gitea-signature'), h('x-hub-signature-256')];
  const given = candidates.filter((x): x is string => !!x);
  if (!given.length) return `No ${SIGNATURE_HEADER[provider]} header`;
  for (const g of given) if (safeEqual(g.replace(/^sha256=/i, '').toLowerCase(), expected)) return null;
  return 'The signature does not match';
}

// ------------------------------------------------------------------ what happened on the git host, and what it starts
/** One delivery from a git host, as Vigil reads it: a push to a branch, a tag pushed, or a release published. */
export interface GitEvent {
  provider: Provider | typeof CI_PROVIDER | typeof POLL_PROVIDER;
  /** `other`: anything else (an issue, a deleted ref, a release edited…), never a trigger; `ci`: a CI's own body */
  kind: 'push' | 'tag' | 'release' | 'other' | 'ci';
  /** ci: the tag, digest or reference the CI pushed (an image app's own repository only) */
  image?: string;
  /** ci: an app's images by service (each of the repository that service runs) */
  images?: Record<string, string>;
  /** the branch (push) or the tag (tag, release) */
  ref?: string;
  commit?: string;
  /** a tag's other name in the delivery: the tag object of an annotated tag, which some hosts give for its commit */
  object?: string;
  /** a branch or tag that was deleted */
  deleted?: boolean;
  prerelease?: boolean;
  draft?: boolean;
  /** the host's own name for the event, for the answer */
  event: string;
  /**
   * delivered by the GitHub App (not the resource's own webhook): runs only what opted in. `poll`: found by
   * the resource's own Check for new commits (`deploy_on.poll`), which is its opt-in.
   */
  via?: 'github-app' | 'poll';
}

const ZERO_SHA = /^0{40}$/;
const refName = (ref: unknown): { kind: 'push' | 'tag'; name: string } | undefined => {
  if (typeof ref !== 'string' || !ref) return undefined;
  if (ref.startsWith('refs/heads/')) return { kind: 'push', name: ref.slice(11) };
  if (ref.startsWith('refs/tags/')) return { kind: 'tag', name: ref.slice(10) };
  if (ref.startsWith('refs/')) return undefined;
  return { kind: 'push', name: ref };
};

/** What one change of a Bitbucket push (one of its branches or tags) did. */
function bitbucketChange(event: string, x: any): GitEvent | undefined {
  const n = x?.new ?? x?.old;
  const kind = n?.type === 'tag' ? 'tag' : n?.type === 'branch' ? 'push' : undefined;
  if (!kind || !n?.name) return undefined;
  return { provider: 'bitbucket', kind, ref: n.name, commit: x.new?.target?.hash, deleted: !x.new, event: event || 'repo:push' };
}
/** at most this many changes of one delivery are read (Bitbucket sends far fewer) */
const MAX_CHANGES = 100;
/**
 * Every event of a delivery: one, but for Bitbucket, which tells of everything one `git push` moved (several branches,
 * a branch and its tag) in one delivery.
 */
function parseGitEvents(provider: Provider, header: (name: string) => string | undefined, body: any): GitEvent[] {
  if (provider !== 'bitbucket') return [parseGitEvent(provider, header, body)];
  const [cloud, server] = [body?.push?.changes, body?.changes];
  const each = Array.isArray(cloud) && cloud.length ? cloud : Array.isArray(server) ? server : [];
  if (each.length < 2) return [parseGitEvent(provider, header, body)];
  return each
    .slice(0, MAX_CHANGES)
    .map((x) => parseGitEvent(provider, header, each === cloud ? { push: { changes: [x] } } : { changes: [x] }));
}

/**
 * A delivery's event, from the provider's event header and body: GitHub (X-GitHub-Event push, release), GitLab
 * (X-Gitlab-Event Push Hook, Tag Push Hook, Release Hook), Gitea and Forgejo (X-Gitea-Event / X-Forgejo-Event push,
 * release) and Bitbucket (X-Event-Key repo:push, repo:refs_changed; Bitbucket has no releases). A body without an event
 * header is read by its shape (a `ref` is a push or a tag push).
 */
export function parseGitEvent(provider: Provider, header: (name: string) => string | undefined, body: any): GitEvent {
  const h = (n: string) => header(n)?.trim() ?? '';
  const other = (event: string): GitEvent => ({ provider, kind: 'other', event });
  const fromRef = (event: string, ref: unknown, commit: unknown, deleted: boolean, tagged?: unknown): GitEvent => {
    const r = refName(ref);
    if (!r) return other(event || 'unknown');
    const sha = (x: unknown) => (typeof x === 'string' && x && !ZERO_SHA.test(x) ? x : undefined);
    // an annotated tag's push names the tag object; the commit it is on is beside it
    const named = r.kind === 'tag' ? sha(tagged) : undefined;
    const c = named ?? sha(commit);
    const object = named && sha(commit) !== named ? sha(commit) : undefined;
    return {
      provider,
      kind: r.kind,
      ref: r.name,
      commit: c,
      ...(object ? { object } : {}),
      deleted,
      event: event || (r.kind === 'tag' ? 'tag push' : 'push'),
    };
  };
  if (provider === 'bitbucket') {
    const event = h('x-event-key');
    const cloud = body?.push?.changes?.[0];
    if (cloud) {
      return bitbucketChange(event, cloud) ?? other(event || 'repo:push');
    }
    const server = body?.changes?.[0];
    if (server) {
      const id =
        server.refId ??
        server.ref?.id ??
        (server.ref?.type === 'TAG'
          ? `refs/tags/${server.ref.displayId}`
          : server.ref?.type === 'BRANCH'
            ? `refs/heads/${server.ref.displayId}`
            : undefined);
      return fromRef(
        event || 'repo:refs_changed',
        id,
        server.toHash,
        server.type === 'DELETE' || ZERO_SHA.test(String(server.toHash ?? '')),
      );
    }
    return other(event || 'unknown');
  }
  if (provider === 'gitlab') {
    const event = h('x-gitlab-event');
    const kind = body?.object_kind;
    if (event === 'Release Hook' || kind === 'release') {
      if (body?.action !== 'create') return other(`release ${body?.action ?? ''}`.trim());
      return {
        provider,
        kind: 'release',
        ref: body?.tag,
        commit: body?.commit?.id,
        prerelease: !!body?.upcoming_release,
        event: 'Release Hook',
      };
    }
    if (event && event !== 'Push Hook' && event !== 'Tag Push Hook') return other(event);
    return fromRef(
      event,
      body?.ref,
      kind === 'tag_push' ? body?.after : (body?.checkout_sha ?? body?.after),
      ZERO_SHA.test(String(body?.after ?? '')) || (kind === 'tag_push' && !body?.checkout_sha),
      body?.checkout_sha,
    );
  }
  // GitHub, Gitea, Forgejo
  const event = provider === 'github' ? h('x-github-event') : h('x-forgejo-event') || h('x-gitea-event') || h('x-gogs-event');
  if (event === 'release' || (!event && body?.release && body?.action)) {
    // `published` comes once per release (a pre-release too); created, edited, released… would run it again
    if (body?.action !== 'published') return other(`release ${body?.action ?? ''}`.trim());
    const rel = body?.release ?? {};
    return {
      provider,
      kind: 'release',
      ref: rel.tag_name,
      commit: typeof rel.target_commitish === 'string' && /^[0-9a-f]{40}$/.test(rel.target_commitish) ? rel.target_commitish : undefined,
      prerelease: !!rel.prerelease,
      draft: !!rel.draft,
      event: 'release',
    };
  }
  if (event && event !== 'push') return other(event);
  return fromRef(
    event,
    body?.ref,
    body?.after ?? body?.head_commit?.id,
    !!body?.deleted || ZERO_SHA.test(String(body?.after ?? '')),
    body?.head_commit?.id,
  );
}

/**
 * What a trigger decided: whether to run, which ref (none: the configured branch, as always), and why, in words. A
 * decision not to run also says why by its code (`say`, Core's catalog: `hook.*`), for the UI to say in the reader's
 * language; `reason` is the English a git host and the API read.
 */
export interface TriggerDecision {
  run: boolean;
  ref?: { kind: 'branch' | 'tag'; name: string };
  reason: string;
  say?: Coded;
}

const VERB: Record<string, string> = { App: 'deploys', Build: 'builds', Blueprint: 'applies', Workflow: 'runs' };
/** the same, as a code for the UI's words (`hook.manualOnly`) */
const DOES: Record<string, string> = { App: 'deploy', Build: 'build', Blueprint: 'apply', Workflow: 'run' };

/**
 * The one place that decides whether a git event starts a resource's work (`deploy_on`, see effectiveTriggers), and
 * which ref: a push to a branch its `push` names or matches; a tag its `tags` match (that tag's commit, never the
 * branch head); a published release (pre-releases only with `prereleases`; drafts never); nothing when `manual`.
 * An old config with no `deploy_on` deploys on pushes to its branch, as before. `ref` is undefined when the work is
 * the configured branch's head (apps keep "deploy if changed" then); otherwise it is the branch or tag to take.
 * Deliveries reach it already verified (signature, secret, resource); the GitHub App's deliveries route here too.
 */
function triggerFor(r: Hookable, e: GitEvent): TriggerDecision {
  const slug = SLUG_OF[r.type];
  const branch = expectedBranch(slug, r);
  const t = effectiveTriggers(cfg(r).deploy_on, branch);
  const verb = VERB[r.type] ?? 'runs';
  const says = triggerSummary(r).replace(/\.$/, '');
  if (t.manual)
    return {
      run: false,
      reason: `${r.name} ${verb} only when someone runs it`,
      say: coded('hook.manualOnly', { name: r.name, does: DOES[r.type] ?? 'run' }),
    };
  // installing the app arms nothing by itself; a resource takes the app's deliveries when it says so
  if (e.via === 'github-app' && !t.github_app)
    return {
      run: false,
      reason: `${r.name} takes pushes from its own webhook only: turn on From the GitHub App in its settings to run it from the app's`,
      say: coded('hook.ownWebhookOnly', { name: r.name }),
    };
  if (e.via === 'poll' && !t.poll)
    return {
      run: false,
      reason: `${r.name} does not check its repository for new commits: turn on Check for new commits in its settings`,
      say: coded('hook.pollOff', { name: r.name }),
    };
  if (e.kind === 'other')
    return {
      run: false,
      reason: `${e.event || 'This event'} is not a push, a tag or a release. ${says}`,
      say: coded('hook.notPushTagRelease', { event: e.event || '?' }),
    };
  if (!e.ref) return { run: false, reason: `The ${e.event} names no ref. ${says}`, say: coded('hook.noRef', { event: e.event }) };
  if (e.deleted)
    return {
      run: false,
      reason: `${e.kind === 'tag' ? 'The tag' : 'The branch'} ${e.ref} was deleted. ${says}`,
      say: coded('hook.refDeleted', { kind: e.kind === 'tag' ? 'tag' : 'branch', ref: e.ref }),
    };
  // a ref no run could take (over 200 characters, `..`, a leading dash…) is never matched against a pattern
  if (!isRefName(e.ref))
    return {
      run: false,
      reason: `The ${e.event} names ${String(e.ref).length > 200 ? `a ref of ${String(e.ref).length} characters` : 'a ref'} that is not a plain git ref name; nothing runs`,
      say: coded('hook.notPlainRef', { event: e.event }),
    };
  if (e.kind === 'push') {
    if (!t.push.some((p) => refMatches(p, e.ref!)))
      return { run: false, reason: `A push to ${e.ref}. ${says}`, say: coded('hook.pushNotTaken', { ref: e.ref, name: r.name }) };
    return { run: true, ref: e.ref === branch ? undefined : { kind: 'branch', name: e.ref }, reason: `A push to ${e.ref}` };
  }
  if (e.kind === 'tag') {
    if (!t.tags.some((p) => refMatches(p, e.ref!)))
      return {
        run: false,
        reason: `The tag ${e.ref} matches none of ${t.tags.length ? t.tags.join(', ') : 'its tag patterns (it has none)'}. ${says}`,
        say: t.tags.length
          ? coded('hook.tagNotTaken', { ref: e.ref, tags: t.tags.join(', ') })
          : coded('hook.tagNoPatterns', { ref: e.ref, name: r.name }),
      };
    return { run: true, ref: { kind: 'tag', name: e.ref }, reason: `The tag ${e.ref} was pushed` };
  }
  if (!t.releases)
    return { run: false, reason: `A release (${e.ref}). ${says}`, say: coded('hook.releaseNotTaken', { ref: e.ref, name: r.name }) };
  if (e.draft) return { run: false, reason: `A draft release (${e.ref}) runs nothing`, say: coded('hook.draftRelease', { ref: e.ref }) };
  if (e.prerelease && !t.prereleases)
    return {
      run: false,
      reason: `${e.ref} is a pre-release, and ${r.name} takes releases only`,
      say: coded('hook.prerelease', { ref: e.ref, name: r.name }),
    };
  return { run: true, ref: { kind: 'tag', name: e.ref }, reason: `The release ${e.ref} was published` };
}

/**
 * A ref pattern an app, build or blueprint saves is at most REF_PATTERN_MAX characters with at most
 * REF_PATTERN_MAX_WILDCARDS wildcards. Only patterns new to this save are asked, so one kept from before still saves
 * (refMatches never matches it).
 */
for (const type of ['App', 'Build', 'Blueprint'] as const) {
  onSave(type, (next, prev) => {
    const on = (c: unknown) => (c as { deploy_on?: Partial<DeployOn> } | undefined)?.deploy_on;
    const before = new Set([...(on(prev?.config)?.push ?? []), ...(on(prev?.config)?.tags ?? [])]);
    for (const k of ['push', 'tags'] as const) {
      for (const p of on(next.config)?.[k] ?? []) {
        if (before.has(p)) continue;
        const why = refPatternProblem(p);
        if (why) throw new HttpError(400, { code: 'err.webhooks.deployOnKWhy', params: { k, why } });
      }
    }
  });
}

// ------------------------------------------------------------------ each delivery once
// A delivery is taken once, by whoever received it, and only there:
//   - a resource's own webhook (handle) is taken here, in webhook_deliveries, keyed per resource and action, inside
//     runHook once the triggers and the saver have said it would run (so a redelivery runs once either is fixed);
//   - the GitHub App's (modules/github-app.ts) is taken by the app, in github_app_deliveries, by its delivery id and
//     by its body, before it is applied, because one delivery reaches every resource on the repository and is recorded
//     with what it did to each. It reaches runHook with no delivery key, so the shared path never takes it a second
//     time (and never answers the app's own delivery as a replay of itself, nor half a fan-out as one).
// Both paths share refAlreadyStarted below: that is not a replay check but "a tag and its release are one run".
const DELIVERY_ID: Record<Provider, string[]> = {
  github: ['x-github-delivery'],
  gitlab: ['x-gitlab-event-uuid'],
  gitea: ['x-gitea-delivery'],
  forgejo: ['x-forgejo-delivery', 'x-gitea-delivery'],
  bitbucket: ['x-request-uuid', 'x-request-id'],
};
/**
 * How long a delivery is remembered (30 days, at most 100,000 keys), and how old a push may be (a day).
 * The signature covers the body, not the delivery id nor the provider's path: one signed body is taken once per
 * resource and action, whatever id or path it comes with, as the GitHub App's path does.
 */
const KEEP_DELIVERIES_MS = 30 * 86_400_000;
const KEEP_DELIVERY_KEYS = 100_000;
const STALE_PUSH_MS = 86_400_000;
let deliveriesReady = false;
let lastPrune = 0;
/**
 * The delivery's keys: the body's hash (the bytes as sent) for this resource and action, whatever the
 * provider path or id; and the provider's delivery id, when it sends one.
 */
function deliveryKeys(
  provider: Provider,
  header: (n: string) => string | undefined,
  slug: string,
  id: string,
  action: string,
  body: Buffer,
  /** which change of a delivery that tells of several (Bitbucket) */
  part = 0,
): string[] {
  const of = part ? `:${part}` : '';
  const keys = [`${slug}:${id}:${action}:body:${createHash('sha256').update(body).digest('hex')}${of}`];
  const given = DELIVERY_ID[provider].map((n) => header(n)?.trim()).find((x) => !!x);
  if (given) keys.push(`${provider}:${slug}:${id}:${action}:id:${given.slice(0, 200)}${of}`);
  return keys;
}
/**
 * GitLab's body says no time, so a branch pushed to B, forced back to A and pushed to B again sends the same bytes
 * twice. Its token signs no body (whoever holds it can write any), so the same body under another event id is a push
 * of its own once another push to that branch or tag was taken since.
 */
function pushedAgain(provider: Provider, keys: string[], slug: string, id: string, ev: GitEvent): string[] {
  if (provider !== 'gitlab' || keys.length < 2 || !ev.ref) return keys;
  const last = core.db.kvGet<string>(lastBodyKey(slug, id, ev));
  return last && last !== keys[0] ? keys.slice(1) : keys;
}
const lastBodyKey = (slug: string, id: string, ev: GitEvent) => `webhook_last:${slug}:${id}:${ev.kind}:${ev.ref}`;
function ensureDeliveries() {
  if (deliveriesReady) return;
  core.db.sql.exec(
    'CREATE TABLE IF NOT EXISTS webhook_deliveries (key TEXT PRIMARY KEY, ts INTEGER NOT NULL); CREATE INDEX IF NOT EXISTS webhook_deliveries_ts ON webhook_deliveries(ts);',
  );
  deliveriesReady = true;
}
/** Take the delivery: false when any of its keys was taken in the last 30 days (a replay). */
function takeDelivery(keys: string[]): boolean {
  ensureDeliveries();
  const now = Date.now();
  if (now - lastPrune > 60_000) {
    lastPrune = now;
    core.db.run('DELETE FROM webhook_deliveries WHERE ts < ?', now - KEEP_DELIVERIES_MS);
    core.db.run(
      'DELETE FROM webhook_deliveries WHERE ts < (SELECT ts FROM webhook_deliveries ORDER BY ts DESC LIMIT 1 OFFSET ?)',
      KEEP_DELIVERY_KEYS - 1,
    );
  }
  for (const key of keys) {
    const prev = core.db.get<{ ts: number }>('SELECT ts FROM webhook_deliveries WHERE key = ?', key);
    if (prev && now - prev.ts < KEEP_DELIVERIES_MS) return false;
  }
  for (const key of keys)
    core.db.run('INSERT INTO webhook_deliveries (key, ts) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET ts = excluded.ts', key, now);
  return true;
}
const forgetDelivery = (keys: string[]) => {
  for (const key of keys) core.db.run('DELETE FROM webhook_deliveries WHERE key = ?', key);
};

/** a time as a delivery gives it: Unix seconds (GitHub's pushed_at) or an ISO date */
const timeOf = (x: unknown): number | undefined =>
  typeof x === 'number' && Number.isFinite(x)
    ? x * 1000
    : typeof x === 'string' && Number.isFinite(Date.parse(x))
      ? Date.parse(x)
      : undefined;
/**
 * When the git host was pushed to or published a release, as the delivery says: a push's `repository.pushed_at`
 * (GitHub), a release's `published_at` (GitLab: `created_at`; its `released_at` is a date its author may choose).
 * Undefined when it says nothing (GitLab, Gitea, Forgejo and Bitbucket pushes): then the dedupe alone holds. Never a
 * commit's time: one made on Friday and pushed on Monday is a new push.
 */
function eventTime(ev: GitEvent, p: any): number | undefined {
  if (ev.kind === 'release') return timeOf(p?.release?.published_at) ?? timeOf(p?.created_at);
  if (ev.kind !== 'push' && ev.kind !== 'tag') return undefined;
  return timeOf(p?.repository?.pushed_at);
}

/**
 * A tag pushed and its release published a moment later are one deploy, not two. kept in SQLite
 * (webhook_recent_refs, 10 minutes), so a restart between the two does not deploy the tag twice. A tag whose run was
 * refused before it started is forgotten again (forgetRecentRef): it did not start. A tag moved to another commit
 * meanwhile is another deploy: only the same commit (or a delivery that names none, as a release does) is the same one.
 */
const RECENT_REF_MS = 10 * 60_000;
let recentRefsReady = false;
const recentRefKey = (target: { type: string; id: string }, name: string) => `${target.type}:${target.id}:${name}`;
function forgetRecentRef(target: { type: string; id: string }, ref: { kind: string; name: string } | undefined) {
  if (ref?.kind === 'tag' && recentRefsReady) core.db.run('DELETE FROM webhook_recent_refs WHERE key = ?', recentRefKey(target, ref.name));
}
function refAlreadyStarted(target: { type: string; id: string }, ref: { kind: string; name: string } | undefined, ev: GitEvent): boolean {
  if (!ref || ref.kind !== 'tag') return false;
  if (!recentRefsReady) {
    core.db.sql.exec('CREATE TABLE IF NOT EXISTS webhook_recent_refs (key TEXT PRIMARY KEY, ts INTEGER NOT NULL)');
    shasColumn('webhook_recent_refs');
    recentRefsReady = true;
  }
  const k = recentRefKey(target, ref.name);
  const now = Date.now();
  core.db.run('DELETE FROM webhook_recent_refs WHERE ts < ?', now - RECENT_REF_MS);
  const prev = core.db.get<{ shas: string }>('SELECT shas FROM webhook_recent_refs WHERE key = ?', k);
  if (prev && sameCommit(prev.shas, ev)) {
    // the release came first and named no commit: its tag's push says which it was
    if (!prev.shas) core.db.run('UPDATE webhook_recent_refs SET shas = ? WHERE key = ?', shasOf(ev), k);
    return true;
  }
  core.db.run('INSERT OR REPLACE INTO webhook_recent_refs (key, ts, shas) VALUES (?, ?, ?)', k, now, shasOf(ev));
  return false;
}
/** The names an event gives what a ref points at: the commit, and an annotated tag's own object. */
const shasOf = (ev: GitEvent) => [ev.commit, ev.object].filter(Boolean).join(' ').toLowerCase();
/** Whether what was kept of a ref and an event name the same commit; one that names none is taken to. */
function sameCommit(kept: string, ev: GitEvent): boolean {
  const now = shasOf(ev);
  return !kept || !now || now.split(' ').some((x) => kept.split(' ').includes(x));
}
/** A table made before the commits were kept gets the column (its rows name none). */
function shasColumn(table: 'webhook_recent_refs' | 'webhook_refs') {
  if (!core.db.all<{ name: string }>(`PRAGMA table_info(${table})`).some((c) => c.name === 'shas'))
    core.db.sql.exec(`ALTER TABLE ${table} ADD COLUMN shas TEXT NOT NULL DEFAULT ''`);
}

/**
 * A push a poll found and the same push a webhook (or the GitHub App) delivered are one run, whichever came first:
 * each push, tag or release taken is kept for 30 days by resource, ref and commit (a tag or release by its name, with
 * the commit it named), with whether a poll found it (webhook_refs). One that came the other way already is not run again. Two deliveries are
 * never folded here (each is taken once by its own keys, as before), nor two polls (a poll's own record moves on).
 *
 * `taken`: it came the other way already. Otherwise it is noted as taken now, and `undo` puts the record back as it
 * was: for a run that was then refused before it started (informational: a push refused on one path was
 * read as "came the other way already" on the other, and ran only with the next push).
 */
let refsReady = false;
const NOT_NOTED = { taken: false, undo: () => {} };
function takeRef(target: { type: string; id: string }, ev: GitEvent): { taken: boolean; undo: () => void } {
  if ((ev.kind !== 'push' && ev.kind !== 'tag' && ev.kind !== 'release') || !ev.ref) return NOT_NOTED;
  if (ev.kind === 'push' && !ev.commit) return NOT_NOTED;
  if (!refsReady) {
    core.db.sql.exec(
      'CREATE TABLE IF NOT EXISTS webhook_refs (key TEXT PRIMARY KEY, polled INTEGER NOT NULL, ts INTEGER NOT NULL); CREATE INDEX IF NOT EXISTS webhook_refs_ts ON webhook_refs(ts);',
    );
    shasColumn('webhook_refs');
    refsReady = true;
  }
  const key = ev.kind === 'push' ? `${target.type}:${target.id}:push:${ev.ref}:${ev.commit}` : `${target.type}:${target.id}:tag:${ev.ref}`;
  const polled = ev.provider === POLL_PROVIDER ? 1 : 0;
  const now = Date.now();
  core.db.run('DELETE FROM webhook_refs WHERE ts < ?', now - KEEP_DELIVERIES_MS);
  const prev = core.db.get<{ polled: number; ts: number; shas: string }>('SELECT polled, ts, shas FROM webhook_refs WHERE key = ?', key);
  if (prev && prev.polled !== polled && sameCommit(prev.shas, ev)) return { taken: true, undo: () => {} };
  core.db.run('INSERT OR REPLACE INTO webhook_refs (key, polled, ts, shas) VALUES (?, ?, ?, ?)', key, polled, now, shasOf(ev));
  return {
    taken: false,
    undo: () => {
      // only this note is taken back: one the other way made meanwhile (a run that did start) stays
      if (prev)
        core.db.run(
          'UPDATE webhook_refs SET ts = ?, polled = ?, shas = ? WHERE key = ? AND polled = ?',
          prev.ts,
          prev.polled,
          prev.shas,
          key,
          polled,
        );
      else core.db.run('DELETE FROM webhook_refs WHERE key = ? AND polled = ?', key, polled);
    },
  };
}

function expectedBranch(_slug: Slug, r: Hookable): string {
  return cfg(r).branch || 'main';
}

/**
 * Why a CI body was refused, naming the settings section that holds its switch as the UI does: an app from git has
 * it under When to deploy (with the git triggers); any other app under Webhooks.
 */
export function ciOffError(slug: Slug, r: Hookable): string {
  const section = slug === 'app' && (r.config as { source?: string }).source === 'git' ? 'When to deploy' : 'Webhooks';
  return `${r.name} does not take signed requests from CI: turn on "A signed request from CI" in its Settings, under ${section}`;
}

// ------------------------------------------------------------------ failure rate limit per address
// A flood limit, not a lockout: kept in memory on purpose (lockout.ts writes each wrong try to the database, which a
// flood of unsigned requests would turn into a write per request). A restart forgets a minute of counts.
const failures = new Map<string, number[]>();
const MAX_FAILING = 5000;
function failed(ip: string) {
  const now = Date.now();
  const xs = (failures.get(ip) ?? []).filter((t) => now - t < 60_000);
  xs.push(now);
  // most recent last: the Map keeps the order addresses last failed in
  failures.delete(ip);
  failures.set(ip, xs);
  // past MAX_FAILING addresses, the ones that failed longest ago go, never every count at once
  for (const k of failures.keys()) {
    if (failures.size <= MAX_FAILING) break;
    failures.delete(k);
  }
}
const limited = (ip: string) => (failures.get(ip) ?? []).filter((t) => Date.now() - t < 60_000).length >= 20;
const tooMany = (c: Context) => c.json({ error: 'Too many failed webhook requests from this address. Wait a minute.' }, 429);

/**
 * A webhook's body, as the bytes sent, read with a cap while it streams. Past MAX_BODY it is refused as
 * soon as it gets there, whatever its Content-Length says or does not say (a chunked body has none): 'declared' when
 * its Content-Length said so and nothing was read, 'cut' when it was cut off while streaming.
 */
async function readBody(c: Context): Promise<Buffer | 'declared' | 'cut'> {
  if (Number(c.req.header('content-length') ?? 0) > MAX_BODY) return 'declared';
  const stream = c.req.raw.body;
  if (!stream) return Buffer.alloc(0);
  const reader = stream.getReader();
  const parts: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > MAX_BODY) {
      reader.releaseLock();
      return 'cut';
    }
    parts.push(value);
  }
  return Buffer.concat(parts, n);
}
const tooLarge = (c: Context, why: 'declared' | 'cut') => {
  // a body cut off mid-stream is not read further: the connection ends once the answer is sent. One refused by its
  // Content-Length is drained by the server, so the sender reads the answer as before.
  if (why === 'cut') c.header('Connection', 'close');
  return c.json({ error: 'The body is too large' }, 413);
};

// the socket's address, or a trusted proxy's forwarded one (never a header any client can set)
const ipOf = (c: Context) => clientIp(c);

const DOCS =
  'POST /listener/<github|gitlab|gitea|forgejo|bitbucket>/<app|build|blueprint|workflow>/<id or name>/<action>, or POST /listener/custom/app/<id or name>/deploy with {"image": "…"} (an image app) or {"commit": "…", "images": {"service": "…"}} (any other app) signed with X-Vigil-Signature';

async function handle(c: Context) {
  const ip = ipOf(c);
  // an address with 20 failures in the last minute is refused for that minute before its body is read or
  // hashed. Behind a proxy, name it in VIGIL_TRUSTED_PROXIES so each sender keeps its own address.
  if (limited(ip)) return tooMany(c);
  const refuse = (body: object, status: 401 | 404) => (limited(ip) ? tooMany(c) : (failed(ip), c.json(body, status)));
  const given = c.req.param('provider') ?? '';
  const ci = given === CI_PROVIDER;
  const provider = given as Provider;
  const slug = c.req.param('type') as Slug;
  if (!ci && !WEBHOOK_PROVIDERS.includes(provider))
    return c.json({ error: `Unknown provider ${given}. Use one of ${[...WEBHOOK_PROVIDERS, CI_PROVIDER].join(', ')}.`, usage: DOCS }, 404);
  if (!(slug in TYPE_OF))
    return c.json({ error: `Unknown resource type ${slug}. Use one of ${Object.keys(TYPE_OF).join(', ')}.`, usage: DOCS }, 404);
  if (ci && !CI_SLUGS.includes(slug)) return c.json({ error: `A CI body deploys an app, not a ${slug}`, usage: DOCS }, 404);
  // the id and the action from the raw path, each segment decoded once (a branch may hold slashes)
  const segs = new URL(c.req.url).pathname.split('/');
  const at = segs.findIndex((s, i) => s === provider && segs[i + 1] === slug);
  let id: string;
  let action: string;
  try {
    id = decodeURIComponent(segs[at + 2] ?? '');
    action = segs
      .slice(at + 3)
      .filter((s, i, xs) => s !== '' || i < xs.length - 1)
      .map(decodeURIComponent)
      .join('/');
  } catch {
    return c.json({ error: 'The path is not valid URL encoding' }, 400);
  }
  // an unknown resource, one with no secret and a bad signature all answer alike, after the same
  // work (the size checks first, then a signature check against a stand-in secret), so nothing about a resource is
  // told to a caller who cannot sign. The resource's page says when a secret is missing.
  const raw = await readBody(c);
  if (!Buffer.isBuffer(raw)) return tooLarge(c, raw);
  const body = raw.toString('utf8');
  const type = TYPE_OF[slug];
  const r = findResource(type, id) as Hookable | undefined;
  // a CI body is taken only with the resource's own secret (Core's shared one binds no resource, and a CI body names
  // no repository it could be bound to)
  const secret = r && (!ci || webhookSecret(r).from === 'resource') ? webhookSecret(r).secret : undefined;
  const unsigned = () =>
    refuse(
      {
        error: `No ${ci ? CI_SIGNATURE_HEADER : SIGNATURE_HEADER[provider]} header, or the signature does not match. Check that the webhook's secret matches the resource's (and that it has one${ci ? ' of its own' : ''}).`,
      },
      401,
    );
  const signed = ci ? verifyCi(c, raw, secret || STAND_IN_SECRET) : undefined;
  const bad = ci ? (signed && 'error' in signed ? signed.error : null) : verify(provider, c, raw, secret || STAND_IN_SECRET);
  // signed with the secret, at a time too far off: said as such (only a holder of the secret gets here)
  if (r && secret && bad && /^The signed time/.test(bad)) return refuse({ error: bad }, 401);
  if (!r || !secret || bad) return unsigned();
  const allowed = ACTIONS[slug];
  if (allowed === 'branch') action ||= 'main';
  else {
    action ||= allowed[0];
    if (!allowed.includes(action))
      return c.json(
        { error: `${slug === 'app' ? 'An' : 'A'} ${slug} webhook does ${allowed.join(' or ')}, not ${action}`, usage: DOCS },
        400,
      );
  }
  // the git host's own pings when a hook is saved
  const hostEvent =
    c.req.header('x-github-event') ?? c.req.header('x-gitea-event') ?? c.req.header('x-forgejo-event') ?? c.req.header('x-event-key') ?? '';
  if (!ci && (hostEvent === 'ping' || hostEvent === 'diagnostics:ping')) {
    // the host saved the hook: it is connected (a ping runs nothing, so a repeated one is fine)
    core.db.kvSet(`webhook_seen:${slug}:${r.id}`, Date.now());
    return c.json({ ok: true, pong: true, resource: r.name });
  }

  core.db.kvSet(`webhook_seen:${slug}:${r.id}`, Date.now());
  if (cfg(r).webhook_enabled === false) return c.json({ ok: true, ignored: true, reason: `Webhooks are turned off for ${r.name}` }, 200);

  let payload: unknown;
  try {
    payload = body ? JSON.parse(body) : {};
  } catch {
    return c.json({ error: 'The body is not JSON. Set the webhook content type to application/json.' }, 400);
  }
  if (ci) {
    // a CI's body: {} or {"image"} (an image app), {"commit", "images"} (any other app); taken once by its signed time and bytes
    const parsed = ciBody(r, payload);
    if ('error' in parsed) return c.json({ error: parsed.error }, 400);
    const ev: GitEvent = { provider: CI_PROVIDER, kind: 'ci', event: 'ci', ...parsed };
    const why = ciBodyProblem(r, ev);
    if (why) return c.json({ error: why }, 400);
    const t = (signed as { t: string }).t;
    // a body signed before the newest one this resource took is an older build: never deployed over it
    const newestKey = `ci_newest:${slug}:${r.id}`;
    const newest = core.db.kvGet<number>(newestKey) ?? 0;
    if (Number(t) < newest)
      return c.json(
        {
          error: `This request was signed at ${new Date(Number(t) * 1000).toISOString()}, before one ${r.name} already took (${new Date(newest * 1000).toISOString()}): an older build is not deployed over a newer one`,
          older: true,
        },
        409,
      );
    const key = `${slug}:${r.id}:${action}:ci:${createHash('sha256')
      .update(Buffer.concat([Buffer.from(`${t}.`, 'utf8'), raw]))
      .digest('hex')}`;
    const out = runHook(slug, r, action, ev, payload, { delivery: [key], parent: CI_PARENT });
    if (out.status === 202) core.db.kvSet(newestKey, Math.max(Number(t), core.db.kvGet<number>(newestKey) ?? 0));
    return c.json(out.body, out.status);
  }
  // Core's shared secret binds no resource: one that deploys from a repository takes only that
  // repository's deliveries when it is signed with it (one of its own binds it by itself)
  if (webhookSecret(r).from === 'core') {
    const want = resourceRepo(r);
    if (want && repoPath(payloadRepo(payload)) !== want)
      return c.json(
        {
          error: `This delivery is signed with Core's shared webhook secret and is for a repository ${r.name} does not deploy from. Give ${r.name} a webhook secret of its own, or send it its own repository's deliveries.`,
        },
        403,
      );
  }
  const header = (n: string) => c.req.header(n);
  const events = parseGitEvents(provider, header, payload);
  const ev = events[0]!;
  // a push or release the git host made over a day ago is a kept body sent again, whatever its id
  const made = eventTime(ev, payload);
  if (made !== undefined && Date.now() - made > STALE_PUSH_MS)
    return c.json(
      {
        error: `This ${ev.kind === 'release' ? 'release was published' : 'push was made'} ${new Date(made).toISOString()}, over a day ago: Vigil runs one only when it is new`,
      },
      400,
    );
  // the shared path, which takes this delivery (keyed per resource and action) once it would run
  const outs = events.map((e, i) => {
    const keys = deliveryKeys(provider, header, slug, r.id, action, raw, i);
    const out = runHook(slug, r, action, e, payload, { delivery: pushedAgain(provider, keys, slug, r.id, e) });
    if (provider === 'gitlab' && out.status === 202 && e.ref) core.db.kvSet(lastBodyKey(slug, r.id, e), keys[0]!);
    return out;
  });
  // several branches and tags in one push: answered as what ran, then what was refused, with every one of them listed
  const told = outs.find((o) => o.status === 202) ?? outs.find((o) => o.status !== 200) ?? outs[0]!;
  return c.json(outs.length > 1 ? { ...told.body, changes: outs.map((o) => o.body) } : told.body, told.status);
}

/** Whether an app takes a signed CI body (`deploy_on.ci`, off by default; never when manual). */
function ciOn(r: Hookable): boolean {
  const on = cfg(r).deploy_on as Partial<DeployOn> | undefined;
  return !!on?.ci && !on?.manual;
}

/** A CI body's fields, in shape: `image` (an image app), `commit` and `images` (any other app); or what is wrong with it. */
function ciBody(r: Hookable, payload: unknown): { image?: string; commit?: string; images?: Record<string, string> } | { error: string } {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload))
    return {
      error:
        'The body is a JSON object: {} or {"image": "<tag or digest>"} for an image app, {"commit": "<sha>", "images": {"<service>": "<image>"}} for any other app',
    };
  const imageApp = r.type === 'App' && (r.config as { source?: string }).source === 'image';
  const b = payload as { image?: unknown; commit?: unknown; images?: unknown };
  const out: { image?: string; commit?: string; images?: Record<string, string> } = {};
  const given = (v: unknown) => v !== undefined && v !== null && v !== '';
  if (given(b.image)) {
    if (typeof b.image !== 'string') return { error: 'image is a string: a tag, a digest or a whole image reference' };
    if (!imageApp)
      return {
        error: `${r.name} runs a compose file: give each service's image in images, e.g. {"images": {"web": "ghcr.io/acme/web:1.4"}}`,
      };
    out.image = b.image;
  }
  if (given(b.commit)) {
    if (r.type !== 'App' || imageApp) return { error: `${r.name} runs one image, so a CI body for it carries no commit` };
    if (typeof b.commit !== 'string' || !/^[0-9a-f]{7,64}$/i.test(b.commit)) return { error: "commit is a commit's 7 to 64 hex digits" };
    out.commit = b.commit.toLowerCase();
  }
  if (given(b.images)) {
    if (r.type !== 'App' || imageApp) return { error: `${r.name} runs one image: give it in image` };
    const m = b.images;
    if (typeof m !== 'object' || Array.isArray(m) || Object.keys(m as object).length > 50)
      return { error: 'images is a map of service to image (at most 50)' };
    const images: Record<string, string> = {};
    for (const [svc, img] of Object.entries(m as Record<string, unknown>)) {
      if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}$/.test(svc)) return { error: `${svc.slice(0, 64)} is not a service name` };
      if (typeof img !== 'string' || !img.trim() || img.length > 512 || /\s/.test(img.trim()))
        return { error: `images.${svc} is an image reference, a tag or a digest` };
      images[svc] = img.trim();
    }
    if (Object.keys(images).length) out.images = images;
  }
  return out;
}

/**
 * Why a CI body's images cannot be taken, or undefined. An image app's: its own repository, a new tag or digest only.
 * Any other app's: each of the repository that service runs, where Vigil can write it (planAppImages over the compose
 * files as Core last read them; the run checks again on the files as they are then).
 */
function ciBodyProblem(r: Hookable, ev: Pick<GitEvent, 'image' | 'images'>): string | undefined {
  if (ev.image && r.type === 'App') {
    const svc = (r as Resource<'App'>).config.service;
    if (svc.build_id) return `${r.name} deploys a build's image: a CI body for it carries no image`;
    const t = imageWithTag(svc.image, ev.image, { the: r.name, this: r.name });
    return 'error' in t ? t.error : undefined;
  }
  if (ev.images && r.type === 'App') {
    const s = r as Resource<'App'>;
    const ui = writtenHere(s);
    const compose = composeFiles(s);
    const files = ui
      ? [{ path: compose[0]!, contents: composeText(s) }]
      : ((s.info as { repo_files?: { path: string; contents: string }[] }).repo_files ?? []).filter((f) => compose.includes(f.path));
    // a git app never read yet: its files are read when the run starts, and checked there
    if (!files.length) return undefined;
    const plan = planAppImages({ ui, files, environment: s.config.environment, images: ev.images });
    return plan.problems.length ? `Not deployed: ${plan.problems.map((x) => `${x.service}: ${x.why}`).join('; ')}` : undefined;
  }
  return undefined;
}

export interface HookOutcome {
  status: 200 | 202 | 400 | 403 | 404 | 409 | 500 | 501;
  body: {
    ok?: boolean;
    ignored?: boolean;
    reason?: string;
    error?: string;
    operation?: string;
    run_id?: string;
    /** the app is protected: no run started, this request waits for approval */
    approval_request?: string;
    queued?: boolean;
    coalesced?: boolean;
    resource?: string;
    branch?: string;
    /** the host's own name for the event */
    event?: string;
    /** the branch or tag taken, when it is not the configured branch's head */
    ref?: TriggerDecision['ref'];
    replay?: boolean;
    /** a CI body that took the place of one waiting */
    replaced?: boolean;
  };
  /** the execution, when one started now */
  started?: StartedExecution;
  /** it waits for the resource to be free */
  waits?: boolean;
  /** why nothing ran, by its code (Core's catalog), for the UI; never sent to the host, which reads `reason` */
  say?: Coded;
}

export interface HookOptions {
  /** the Activity' parent: webhook:<provider> for a resource's own webhook, github-app for the app's */
  parent?: string;
  /**
   * The delivery's keys, when this path is the one to take it (a resource's own webhook). The GitHub App took its
   * delivery already, for every resource it reaches, and passes none (see "each delivery once" above).
   */
  delivery?: string[];
  /** the commit to mark with how the run went, for work that has to wait (work-queue.ts) */
  report?: CommitReport;
}

/**
 * What a verified delivery does to one resource, whichever way it came (its own signed webhook, or the GitHub App's):
 * nothing when its webhooks are off or triggerFor says no (workflows: the branch in their path);
 * otherwise its work (deploy, build, clone or pull, sync, refresh, run) on the ref triggerFor chose (a tag or a
 * release deploys exactly that tag's commit), as the person who last saved it, queued once when the same work runs.
 * A saver who can no longer run it is refused before the delivery is taken, so a redelivery runs once that is fixed.
 */
export function runHook(slug: Slug, r: Hookable, action: string, ev: GitEvent, payload: unknown, o: HookOptions = {}): HookOutcome {
  const ignored = (reason: string, event?: string, say?: Coded): HookOutcome => ({
    status: 200,
    body: { ok: true, ignored: true, ...(event ? { event } : {}), reason },
    ...(say ? { say } : {}),
  });
  // its own Check for new commits is no webhook: Listen to the git host does not turn it off (the GitHub App's, polled
  // or delivered, is the app's push, which that switch does)
  if (cfg(r).webhook_enabled === false && ev.via !== 'poll')
    return ignored(`Webhooks are turned off for ${r.name}`, undefined, coded('hook.webhooksOff', { name: r.name }));
  const type = TYPE_OF[slug];
  const allowed = ACTIONS[slug];
  const branch = ev.kind === 'push' ? ev.ref : undefined;
  let ref: TriggerDecision['ref'];
  if (ev.kind === 'ci') {
    // a CI's body: an app deploys, unless it deploys only by hand
    if (slug !== 'app') return ignored(`A CI body deploys an app, not ${r.name}`);
    if (slug === 'app' && effectiveTriggers(cfg(r).deploy_on, expectedBranch(slug, r)).manual)
      return ignored(`${r.name} deploys only when someone runs it`, ev.event);
    // a CI body names no branch or tag, so the git triggers cannot decide it: it has its own switch
    if (!ciOn(r)) return { status: 403, body: { error: ciOffError(slug, r) } };
    const bad = ciBodyProblem(r, ev);
    if (bad) return { status: 400, body: { error: bad } };
  } else if (allowed === 'branch') {
    // workflows: pushes to a branch only (on __ANY__ too, never an issue, a star, a tag
    // or a release), to the branch in the path (or any); a push that deleted it runs nothing
    if (ev.kind !== 'push' || !branch)
      return ignored(`${ev.event || 'This event'} is not a push to a branch; ${r.name} runs on pushes only`, ev.event);
    // the branch goes to a workflow's script as trigger.branch: a plain git ref name only
    if (!isRefName(branch))
      return ignored(`The push names a branch that is not a plain git ref name; ${r.name} runs on plain names only`, ev.event);
    if (action !== ANY_BRANCH && branch !== action) return ignored(`A push to ${branch}; ${r.name} listens for ${action}`);
    if (ev.deleted) return ignored(`${ev.ref ?? branch ?? 'The ref'} was deleted; there is nothing to run`);
  } else {
    // apps and builds: their triggers (deploy_on)
    const decision = triggerFor(r, ev);
    if (!decision.run) return ignored(decision.reason, ev.event, decision.say);
    ref = decision.ref;
  }

  const target = { type, id: r.id };
  // the run is the person's who set it up (as they are now), never the platform's on their behalf
  const runner = runnerFor(r);
  if (!runner)
    return { status: 403, body: { error: `The person who last saved ${r.name} can no longer run it. Save it again to take it over.` } };
  // each delivery is taken once (a replay is refused), by its receiver only, and a tag with its release is one run
  if (o.delivery && !takeDelivery(o.delivery))
    return {
      status: 409,
      body: { error: 'This delivery was already taken: a replay runs nothing. Send a new delivery to run again.', replay: true },
    };
  const ctx = { user: runner, parent: o.parent ?? `webhook:${ev.provider}` };
  const said = { resource: r.name, branch, event: ev.event, ...(ref ? { ref } : {}) };
  // refreshes are writes: run them in the background
  const writeName =
    slug === 'app' && action === 'refresh'
      ? 'RefreshApp'
      : slug === 'blueprint' && action === 'refresh'
        ? 'RefreshBlueprintPlan'
        : undefined;
  if (writeName) {
    const params = slug === 'app' ? { app: r.id } : { blueprint: r.id };
    void Promise.resolve()
      .then(() => dispatch('write', writeName, params, { user: runner }))
      .catch((e) => log.error(`webhook ${writeName} for ${r.name} failed: ${(e as Error).message}`));
    return { status: 202, body: { ok: true, operation: writeName, ...said } };
  }
  if (refAlreadyStarted(target, ref, ev))
    return ignored(`${ref!.name} started a moment ago (its tag and its release are one run)`, ev.event);
  const noted = takeRef(target, ev);
  if (noted.taken)
    return ignored(
      ev.provider === POLL_PROVIDER
        ? `${ev.ref}${ev.commit ? ` at ${ev.commit.slice(0, 7)}` : ''} came by webhook already`
        : `${ev.ref}${ev.commit ? ` at ${ev.commit.slice(0, 7)}` : ''} was found by Check for new commits already`,
      ev.event,
      coded('hook.takenAlready', { ref: ev.ref ?? '', via: ev.provider === POLL_PROVIDER ? 'webhook' : 'poll' }),
    );

  let name: string;
  let params: Record<string, unknown>;
  switch (slug) {
    case 'app':
      // a tag or another branch deploys that ref whole; the configured branch deploys if changed, as always; a CI's
      // body says an image moved, which no file change shows: it deploys whole (and pulls)
      // an image app's CI tag or digest of its own repository goes to DeployApp, which checks it again and saves it
      name = 'DeployApp';
      params = {
        app: r.id,
        ...(ref || cfg(r).push_always_deploys || ev.kind === 'ci' ? {} : { only_if_changed: true }),
        ...(ref ? { ref } : {}),
        ...(ev.kind === 'ci' && ev.commit ? { commit: ev.commit } : {}),
        ...(ev.images ? { images: ev.images } : {}),
        ...(ev.image ? { image: ev.image } : {}),
      };
      break;
    case 'build':
      name = 'RunBuild';
      params = { build: r.id, ...(ref ? { ref } : {}) };
      // a new push to a branch cancels its build in progress and builds again; another ref's build goes on, and this
      // one waits for it (a tag pushed with its branch is an image of its own)
      for (const id of buildsOf(target, ref)) cancelRunning(target, ['RunBuild'], id);
      break;
    case 'blueprint':
      name = 'ApplyBlueprint';
      params = { blueprint: r.id, ...(ref ? { ref } : {}) };
      break;
    case 'workflow':
      name = 'RunWorkflow';
      // the host and its event, so a script can ask Core what this push runs (ListGitEventTargets); Core's own mark, so
      // no caller of the API can say a run came from a push (workflow-trigger.ts)
      params = workflowRunParams(r.id, {
        kind: 'webhook',
        provider: ev.provider,
        event: ev.event ?? '',
        branch: branch ?? '',
        body: payload,
      });
      break;
  }
  try {
    // what waits already came first: this goes behind it, though the resource may be free for a moment
    if (hasWaiting(target)) throw new HttpError(409, 'other work waits');
    const run = startExecution(name, params, ctx);
    return { status: 202, body: { ok: true, operation: name, run_id: run.update.id, ...said }, started: run };
  } catch (e) {
    // approvals: a protected app starts nothing, a request waits for approval (never queued to run later by itself)
    if (e instanceof ApprovalPending)
      return { status: 202, body: { ok: true, operation: name, approval_request: e.request.id, ...said, reason: e.message } };
    if (e instanceof HttpError && e.status === 409) {
      // a CI body waits in one place per resource: a newer one takes the place of the one waiting (the
      // order they came in is the order they were built, and only the newest is worth deploying)
      if (ev.kind === 'ci') {
        const replaced = queueAfter(target, `${name}:ci`, { name, params, parent: ctx.parent }, { replace: true });
        return {
          status: 202,
          body: {
            ok: true,
            operation: name,
            queued: true,
            coalesced: false,
            replaced: !replaced,
            ...said,
            reason: `${r.name} is busy; this runs once it is done${!replaced ? ', in place of the request that was waiting' : ''}`,
          },
        };
      }
      const queued = queueAfter(target, `${name}${ref ? `:${ref.kind}:${ref.name}` : ''}`, {
        name,
        params,
        parent: ctx.parent,
        ...(o.report ? { reports: [o.report] } : {}),
      });
      return {
        status: 202,
        waits: true,
        body: {
          ok: true,
          operation: name,
          queued: true,
          coalesced: !queued,
          ...said,
          reason: `${r.name} is busy; this runs once it is done`,
        },
      };
    }
    // it did not start: a redelivery may run it once what stopped it is fixed, and so may the other way it can arrive
    // (a webhook's push that a check finds, a check's that a webhook delivers)
    if (o.delivery) forgetDelivery(o.delivery);
    noted.undo();
    forgetRecentRef(target, ref);
    if (e instanceof HttpError && e.status === 404 && /Unknown execution/.test(e.message))
      return { status: 501, body: { error: `${name} is not available on this Core` } };
    if (e instanceof HttpError) return { status: e.status as 400, body: { error: e.message } };
    log.error('webhook failed', e);
    return { status: 500, body: { error: (e as Error).message } };
  }
}

/** The running builds of one ref (none: the configured branch's head), as each noted it when it started (builds.ts). */
function buildsOf(target: { type: ResourceType; id: string }, ref: TriggerDecision['ref']): string[] {
  const key = (x: { kind: string; name: string } | undefined) => (x ? `${x.kind}:${x.name}` : '');
  return runningFor(target)
    .filter((x) => x.operation === 'RunBuild' && key(runRef(x.run_id)) === key(ref))
    .map((x) => x.run_id);
}
function runRef(run_id: string): { kind: string; name: string } | undefined {
  try {
    return (JSON.parse(getUpdate(run_id)?.other_data ?? '{}') as { ref?: { kind: string; name: string } }).ref;
  } catch {
    return undefined;
  }
}

// ------------------------------------------------------------------ the GitHub App's one webhook
/** What the GitHub App's deliveries are handed to (modules/github-app.ts): the raw body and its headers. */
export type AppReceiver = (
  raw: Buffer,
  h: { event?: string; delivery?: string; signature?: string },
) => Promise<{ status: 200 | 202 | 400 | 401 | 409 | 503; body: object }>;
let appReceiver: AppReceiver | null = null;
export const setGithubAppReceiver = (f: AppReceiver) => void (appReceiver = f);
/** whether a push from the GitHub App would run a resource (modules/github-app.ts sets it, as it does the receiver) */
let appTakes: (r: Hookable) => boolean = () => false;
export const setGithubAppPushCheck = (f: (r: Hookable) => boolean) => void (appTakes = f);
/** how a resource's Check for new commits stands (modules/commit-poll.ts sets it) */
let pollState: (r: Hookable) => PollState | undefined = () => undefined;
export const setPollState = (f: (r: Hookable) => PollState | undefined) => void (pollState = f);

/** POST /listener/github-app: every delivery of the GitHub App, signed with its webhook secret. */
async function handleApp(c: Context) {
  const ip = ipOf(c);
  // as handle(): the limiter first, then the body with a cap while it streams, as bytes
  if (limited(ip)) return tooMany(c);
  const raw = await readBody(c);
  if (!Buffer.isBuffer(raw)) return tooLarge(c, raw);
  if (!appReceiver) return c.json({ error: 'The GitHub App is not available on this Core' }, 404);
  const r = await appReceiver(raw, {
    event: c.req.header('x-github-event'),
    delivery: c.req.header('x-github-delivery'),
    signature: c.req.header('x-hub-signature-256'),
  });
  if (r.status === 401) failed(ip);
  return c.json(r.body, r.status);
}

export function webhookRoutes() {
  const app = new Hono();
  app.post('/github-app', handleApp);
  app.post('/:provider/:type/:id', handle);
  app.post('/:provider/:type/:id/*', handle);
  app.all('*', (c) => c.json({ error: 'Git webhooks are POSTed', usage: DOCS }, c.req.method === 'POST' ? 404 : 405));
  return app;
}

/** Every webhook URL a resource has, per provider and action, with how it is signed. */
function webhookUrls(r: Hookable, branch?: string) {
  const slug = SLUG_OF[r.type];
  const base = `${trimTrailing(core.config.public_url, '/')}/listener`;
  const allowed = ACTIONS[slug];
  const actions = allowed === 'branch' ? [ANY_BRANCH, branch || 'main'] : allowed;
  const providers = {} as Record<Provider, Record<string, string>>;
  for (const p of WEBHOOK_PROVIDERS) {
    providers[p] = {};
    for (const a of actions) providers[p][a] = `${base}/${p}/${slug}/${r.id}/${a === ANY_BRANCH ? a : encodeURI(a)}`;
  }
  const s = webhookSecret(r);
  // a delivery that arrived signed (or a ping) says the git host is connected
  const last = core.db.kvGet<number>(`webhook_seen:${slug}:${r.id}`);
  return {
    type: r.type,
    last_delivery_ts: last,
    id: r.id,
    name: r.name,
    base,
    enabled: cfg(r).webhook_enabled !== false,
    secret: s.from,
    /**
     * with Core's shared secret, whether a delivery must name the resource's own repository (it deploys
     * from one); without one (a workflow, files on the host) anyone holding that secret runs it
     */
    ...(s.from === 'core' ? { bound_to_repo: !!resourceRepo(r) } : {}),
    /** with no secret, every request is refused */
    accepting: s.from !== 'none' && cfg(r).webhook_enabled !== false,
    branch: allowed === 'branch' ? undefined : expectedBranch(slug, r),
    // what runs it (deploy_on), in a sentence, and the events to turn on at the git host for that
    ...(allowed === 'branch' ? {} : triggerInfo(r, expectedBranch(slug, r))),
    content_type: 'application/json',
    actions,
    providers,
    headers: SIGNATURE_HEADER,
    /**
     * a CI's own body (apps): its address, how it is signed, and whether it is taken (own secret
     * only). given only while "A signed request from CI" is on (`deploy_on.ci`)
     */
    ...(CI_SLUGS.includes(slug) && ciOn(r)
      ? {
          ci: {
            url: `${base}/${CI_PROVIDER}/${slug}/${r.id}/deploy`,
            header: CI_SIGNATURE_HEADER,
            window_s: CI_WINDOW_S,
            accepting: s.from === 'resource' && cfg(r).webhook_enabled !== false,
            image:
              slug === 'app' && (r.config as { source?: string }).source === 'image' && !(r as Resource<'App'>).config.service.build_id,
          },
        }
      : {}),
  };
}

/** A resource's triggers in one sentence (a blueprint says what the GitHub App's push does to it: a refresh, for review). */
export function triggerSummary(r: Hookable): string {
  const t = triggersInEffect(r);
  return describeTriggers(t, `${r.name} ${VERB[r.type] ?? 'runs'}`, r.type === 'Blueprint' ? { app: SYNC_FROM_APP } : {});
}

/** A resource's triggers as they are in effect (its `deploy_on`, or its branch's pushes when it has none), for the UI to say. */
export function triggersInEffect(r: Hookable): DeployOn {
  return effectiveTriggers(cfg(r).deploy_on, expectedBranch(SLUG_OF[r.type], r));
}

/** A resource's triggers for its webhook page: in effect, in words, and which events each host must send. */
function triggerInfo(r: Hookable, branch: string) {
  const t = effectiveTriggers(cfg(r).deploy_on, branch);
  const wants = { push: t.push.length > 0 || t.tags.length > 0, releases: t.releases };
  const events: Record<Provider, string[]> = {
    github: [...(wants.push ? ['push'] : []), ...(wants.releases ? ['release'] : [])],
    gitlab: [
      ...(t.push.length ? ['Push events'] : []),
      ...(t.tags.length ? ['Tag push events'] : []),
      ...(wants.releases ? ['Releases events'] : []),
    ],
    gitea: [...(wants.push ? ['push'] : []), ...(wants.releases ? ['release'] : [])],
    forgejo: [...(wants.push ? ['push'] : []), ...(wants.releases ? ['release'] : [])],
    bitbucket: wants.push ? ['repo:push'] : [],
  };
  return { triggers: t, summary: triggerSummary(r), events };
}

/** owner/name of the repository a delivery names: repository.full_name (GitHub, Gitea, Forgejo, Bitbucket), project.path_with_namespace (GitLab) */
function payloadRepo(p: any): string {
  const x = p?.repository?.full_name ?? p?.project?.path_with_namespace ?? p?.repository?.path_with_namespace;
  return typeof x === 'string' ? x : '';
}
/** a repository as owner/name, from owner/name or an address (https://host/…, git@host:…), lowercased */
const repoPath = (repo: string) =>
  repo
    .trim()
    .replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*\//i, '')
    .replace(/^git@[^:]+:/, '')
    .replace(/\.git$/, '')
    .replace(/^\/+|(?<!\/)\/+$/g, '')
    .toLowerCase();
/** owner/name of what a resource deploys from, lowercased; '' when none */
function resourceRepo(r: Hookable): string {
  const repo = (r.config as unknown as { repo?: string }).repo ?? '';
  return repo ? repoPath(repo) : '';
}

export function registerWebhookReads() {
  /**
   * Whether a push can reach a resource at all, from what Core knows: the GitHub App covers its repository and it takes
   * the app's pushes, or its own webhook has delivered (the last time one was taken). A header that says "builds on
   * every push" says so only then; otherwise it says how to turn pushes on.
   */
  read(
    'GetPushDelivery',
    (p: { target?: { type?: string; id?: string } }, ctx) => {
      const slug = SLUG_OF[String(p.target?.type ?? '')];
      if (!slug || !p.target?.id) throw new HttpError(400, { code: 'err.webhooks.nameAnAppBuildBlueprint' });
      const r = getResource(TYPE_OF[slug], String(p.target.id)) as Hookable;
      require_(ctx.user, { type: r.type, id: r.id }, 'View');
      ensureDeliveries();
      const last =
        core.db.get<{ ts: number | null }>('SELECT MAX(ts) AS ts FROM webhook_deliveries WHERE key LIKE ?', `${slug}:${r.id}:%`)?.ts ??
        undefined;
      return { github_app: appTakes(r), webhook_received_at: last ?? undefined, poll: pollState(r) };
    },
    {
      summary:
        'Whether a push can reach a resource: the GitHub App takes its pushes, its own webhook has delivered (and when it last did), or Vigil checks its repository for new commits (poll: how often, when it last checked, what it found, what went wrong)',
    },
  );
  /**
   * The resources (that the caller may read) whose webhooks are signed with Core's shared secret
   * (VIGIL_WEBHOOK_SECRET) because they have none of their own: whoever holds it can run them. One that deploys from a
   * repository takes only that repository's deliveries (`bound_to_repo`); a workflow takes any.
   */
  read(
    'ListCoreSecretWebhooks',
    (_p: unknown, ctx) => {
      if (!core.config.webhook_secret) return [];
      return Object.values(TYPE_OF).flatMap((type) =>
        (allResources(type) as Hookable[])
          .filter((r) => webhookSecret(r).from === 'core' && cfg(r).webhook_enabled !== false && can(ctx.user, { type, id: r.id }, 'View'))
          .map((r) => ({ type, id: r.id, name: r.name, repo: resourceRepo(r) || undefined, bound_to_repo: !!resourceRepo(r) })),
      );
    },
    {
      summary:
        "The resources whose webhooks rely on Core's shared secret (they have none of their own), and whether each takes only its own repository's deliveries",
    },
  );
  /**
   * What a delivery would run, as each resource's own webhook would decide it: the apps (builds or
   * blueprints) the caller may read that deploy from the payload's repository, each with triggerFor's answer and ref. The
   * "Webhook handler" workflow template asks this instead of matching repos itself.
   */
  read(
    'ListGitEventTargets',
    (p: { provider?: string; event?: string; payload?: unknown; type?: 'App' | 'Build' | 'Blueprint' }, ctx) => {
      const provider: Provider = WEBHOOK_PROVIDERS.includes(p.provider as Provider) ? (p.provider as Provider) : 'github';
      const type = p.type ?? 'App';
      if (!['App', 'Build', 'Blueprint'].includes(type)) throw new HttpError(400, { code: 'err.webhooks.typeIsAppBuildOrBlueprint' });
      const event = typeof p.event === 'string' ? p.event.slice(0, 60) : undefined;
      const events = parseGitEvents(provider, (n) => (/-event(-key)?$/i.test(n) ? event : undefined), p.payload ?? {});
      const ev = events[0]!;
      const repo = payloadRepo(p.payload);
      const targets = !repo
        ? []
        : (allResources(type) as Hookable[])
            .filter((r) => can(ctx.user, { type, id: r.id }, 'View') && resourceRepo(r) === repoPath(repo))
            .flatMap((r) => {
              if (cfg(r).webhook_enabled === false)
                return [{ type, id: r.id, name: r.name, run: false, reason: `Webhooks are turned off for ${r.name}` }];
              // a push of several branches and tags: one row for each that runs it, else why the first does not
              const all = events.map((e) => triggerFor(r, e));
              const runs = all.filter((d) => d.run);
              return (runs.length ? runs : all.slice(0, 1)).map((d) => ({
                type,
                id: r.id,
                name: r.name,
                run: d.run,
                ...(d.ref ? { ref: d.ref } : {}),
                reason: d.reason,
              }));
            });
      return { provider, event: ev.event, kind: ev.kind, ref: ev.ref, repo, targets };
    },
    {
      summary:
        "What a git host's delivery would run: the resources you can read that deploy from its repository, each with whether its own triggers take it, and on which ref",
    },
  );

  read(
    'GetWebhookUrls',
    (p: { target: { type: ResourceType; id: string }; branch?: string }, ctx) => {
      const type = p.target?.type;
      const id = p.target?.id ?? '';
      if (!type || !SLUG_OF[type])
        throw new HttpError(400, { code: 'err.webhooks.webhooksExistForValues', params: { values: Object.values(TYPE_OF).join(', ') } });
      const r = getResource(type, id) as Hookable;
      require_(ctx.user, { type, id: r.id }, 'View');
      return webhookUrls(r, p.branch);
    },
    { summary: 'Every webhook URL of an app, build, blueprint or workflow, per git provider and action' },
  );
}
