/**
 * Check for new commits (`deploy_on.poll`): a push arriving for a Vigil no git host can reach. Each app or build that
 * turns it on has its repository asked on a schedule (its `deploy_on.poll_interval_s`, else Core's
 * VIGIL_RESOURCE_POLL_INTERVAL_S, never under a minute, a tenth either way of jitter, longer after each failure). What
 * moved since the last check (a branch head its triggers take, a new tag they match, a new release) becomes a GitEvent
 * of the `poll` provider and goes to webhooks.ts runHook, the path every push takes: its triggers, approvals,
 * queueing, policies, scans, Activity and audit all behave as for a webhook. Nothing moved: nothing runs and nothing
 * is written to Activity.
 *
 * How the repository is asked:
 *   - one the GitHub App covers, for what an admin saved last: GitHub's API with an installation token for that one
 *     repository (Contents: read), in a header, never in a URL; releases come this way only;
 *   - any other: `git ls-remote` by the agent of the server it deploys on (a build on a build machine: Core's own),
 *     with the account a deploy would send there (secrets.ts gitSource, the same gate).
 * Settings › GitHub App can also turn it on for everything that takes the app's pushes (github-app.ts `appPolls`):
 * those are asked through the app's API as the app's pushes (`via: 'github-app'`).
 *
 * The first check after it is turned on, or after the repository, branch or triggers change, only notes where each
 * branch and tag is: nothing deploys until something moves after it. What each check found is kept per resource
 * (commit_polls), so a restart neither misses nor repeats a push. Several new tags at once run the newest only (by
 * version order), as several releases do.
 */
import type { DeployOn, PollState, Resource } from '@vigil/shared';
import { compareGitTags, effectiveTriggers, pollEvery, refMatches } from '@vigil/shared';
import type { Coded } from '@vigil/shared/i18n/core';
import { execute } from '../api.ts';
import { agent, coreHostServer, isConnected } from '../agents.ts';
import { bus } from '../bus.ts';
import { core } from '../core.ts';
import { log } from '../log.ts';
import { allResources, attachStillHolds, findResource, getResource } from '../resources.ts';
import { gitSource, withheldNote } from '../secrets.ts';
import { HttpError } from '../users.ts';
import { scrub } from '../updates.ts';
import { POLL_PARENT, POLL_PROVIDER, runHook, setPollState, type GitEvent, type HookOutcome, type Hookable } from '../webhooks.ts';
import { appPollRefs, appPolls, appPushTakers, appReadsFor, appTakesPushes, reportRun, type PolledRelease } from './github-app.ts';
import { appServerId, serverOf } from './apps.ts';
import { setUpByAdmin } from './build-machines.ts';
import { knownGitHosts } from './github.ts';
import { eachBounded } from './image-follow.ts';

type Pollable = Resource<'App' | 'Build'>;
type App = Resource<'App'>;
type Build = Resource<'Build'>;
const SLUG = { App: 'app', Build: 'build' } as const;
const ACTION = { App: 'deploy', Build: 'build' } as const;
/** how often the schedule looks for what is due */
const TICK_MS = 5_000;
/** the longest wait after failures (or the interval, when that is longer) */
const BACKOFF_MAX_S = 3_600;
/** how many releases each check remembers */
const KEEP_RELEASES = 50;

/** what a repository says now */
export interface Refs {
  heads: Record<string, string>;
  tags: Record<string, string>;
  /** through the GitHub App only (git has no releases) */
  releases?: PolledRelease[];
}
/** what a check keeps of it: the branches and tags its triggers take, and the releases seen */
export interface Seen {
  heads: Record<string, string>;
  tags: Record<string, string>;
  releases: number[];
}
/** something that moved, as a push would have said it */
export interface Moved {
  kind: 'push' | 'tag' | 'release';
  ref: string;
  commit?: string;
  prerelease?: boolean;
  draft?: boolean;
}

const pick = (m: Record<string, string>, ok: (name: string) => boolean) => Object.fromEntries(Object.entries(m).filter(([n]) => ok(n)));
/**
 * What moved between two checks, under a resource's triggers (`effectiveTriggers`), and what to keep for the next.
 * With nothing kept yet (the first check) nothing moved: it notes where things are. A branch its push patterns take
 * whose head is another commit (or that is new); a tag its tag patterns match that is new or names another commit (the
 * newest by version order when several moved at once); a release not seen before (the newest, when several). Pure.
 */
export function changesOf(before: Seen | undefined, now: Refs, t: DeployOn, branch: string): { moved: Moved[]; keep: Seen } {
  const heads = pick(now.heads, (n) => t.push.some((p) => refMatches(p, n)));
  const tags = pick(now.tags, (n) => t.tags.some((p) => refMatches(p, n)));
  const releases = [...(now.releases ?? [])].sort((a, b) => (b.at ?? 0) - (a.at ?? 0) || b.id - a.id);
  const keep: Seen = {
    heads,
    tags,
    releases: [...new Set([...releases.map((r) => r.id), ...(before?.releases ?? [])])].slice(0, KEEP_RELEASES),
  };
  if (!before) return { moved: [], keep };
  const moved: Moved[] = [];
  // the configured branch first, then the others by name
  const names = Object.keys(heads).sort((a, b) => Number(b === branch) - Number(a === branch) || a.localeCompare(b));
  for (const n of names) if (before.heads[n] !== heads[n]) moved.push({ kind: 'push', ref: n, commit: heads[n] });
  const newTags = Object.keys(tags)
    .filter((n) => before.tags[n] !== tags[n])
    .sort(compareGitTags);
  const tag = newTags[newTags.length - 1];
  if (tag) moved.push({ kind: 'tag', ref: tag, commit: tags[tag] });
  if (t.releases && now.releases) {
    const seen = new Set(before.releases);
    const fresh = releases.find((r) => !seen.has(r.id) && !r.draft && (t.prereleases || !r.prerelease));
    if (fresh) moved.push({ kind: 'release', ref: fresh.tag, commit: fresh.commit, prerelease: fresh.prerelease });
  }
  return { moved, keep };
}

// ------------------------------------------------------------------ which resources, and how
type Cfg = { deploy_on?: Partial<DeployOn>; branch?: string; repo?: string; git_provider?: string; git_account?: string };
const cfgOf = (r: Pollable) => r.config as unknown as Cfg & { source?: string; files_on_host?: boolean; server_id?: string };

/** what deploys from a repository at all: an app from git, a build from a repository (not files on its host) */
function fromGit(r: Pollable): boolean {
  const c = cfgOf(r);
  if (!c.repo) return false;
  return r.type === 'App' ? c.source === 'git' : !c.files_on_host;
}

/**
 * Whether a resource's repository is checked, and as what: its own Check for new commits (`poll`), else the GitHub
 * App's checking for everything that takes the app's pushes (`github-app`), else not at all. Never when it runs only
 * by hand. `takers`: what takes the app's pushes, worked out once for a round (appPushTakers).
 */
function viaOf(r: Pollable, takers?: Set<string>): 'poll' | 'github-app' | undefined {
  if (!fromGit(r)) return undefined;
  const on = cfgOf(r).deploy_on;
  if (on?.manual) return undefined;
  if (on?.poll) return 'poll';
  if (takers ? takers.has(keyOf(r)) : appPolls() && appTakesPushes(r as unknown as Hookable)) return 'github-app';
  return undefined;
}

const keyOf = (r: { type: string; id: string }) => `${r.type}:${r.id}`;
const branchOf = (r: Pollable) => cfgOf(r).branch || 'main';
const triggersOf = (r: Pollable) => effectiveTriggers(cfgOf(r).deploy_on, branchOf(r));
/** how often, in seconds */
const everyOf = (r: Pollable) => pollEvery(cfgOf(r).deploy_on, core.config.resource_poll_interval_s);

/** what a check's record is for: the repository, its account, the way it is asked and the triggers (a change starts afresh) */
function sourceKey(r: Pollable, via: string): string {
  const c = cfgOf(r);
  const t = triggersOf(r);
  return JSON.stringify([
    via,
    (c.git_provider || 'github.com').toLowerCase(),
    c.repo,
    c.git_account ?? '',
    branchOf(r),
    t.push,
    t.tags,
    t.releases,
    t.prereleases,
  ]);
}

/** the server whose agent asks: an app's own (or its swarm's manager), a build's, else Core's own host */
function askerOf(r: Pollable): string {
  if (r.type === 'App') {
    if (!appServerId(r as App)) throw new HttpError(409, { code: 'err.poll.noServer', params: { name: r.name } });
    // the address asked is the resource's own: from a server its last saver may still put work on, as a deploy's is
    return serverOf(r as App).id;
  }
  const own = (r as Build).config.server_id;
  const at = own ? findResource('Server', own) : undefined;
  if (at) attachStillHolds(r, { type: 'Server', id: at.id }, at.name);
  // Core's own host asks for a build with no server: anyone's of a public host, an admin's of any other
  else if (!setUpByAdmin(r)) {
    const provider = cfgOf(r).git_provider || 'github.com';
    if (!knownGitHosts().has(provider.toLowerCase()))
      throw new HttpError(403, { code: 'err.github.providerIsNotAGitHost', params: { provider } });
  }
  const id = at?.id ?? coreHostServer()?.id;
  if (!id) throw new HttpError(409, { code: 'err.poll.noServer', params: { name: r.name } });
  return id;
}

/** The repository's refs now, and how they were read. One read per repository, account and server in a round. */
async function refsOf(r: Pollable, via: 'poll' | 'github-app', cache: Map<string, Promise<Read>>): Promise<Read> {
  const t = triggersOf(r);
  const c = cfgOf(r);
  // the GitHub App's API, for a repository it covers that an admin saved last. whether the app
  // reads for this resource is asked for this resource, before the round's shared read is looked at: one read is shared
  // only by resources the app reads for (the same installation and repository), never handed to one it does not read
  // for, and one it does not read for never answers for the others
  const reads = c.git_account ? undefined : appReadsFor(r as unknown as Hookable);
  if (reads) {
    const appKey = `app:${reads.cover.installation}:${reads.cover.repo.toLowerCase()}:${t.tags.length > 0}:${t.releases}`;
    let p = cache.get(appKey);
    if (!p) {
      p = appPollRefs(r as unknown as Hookable, { tags: t.tags.length > 0, releases: t.releases }).then((x): Read =>
        x ? { how: 'github-app', refs: x, repo: x.repo, installation: x.installation } : { how: 'none', refs: { heads: {}, tags: {} } },
      );
      cache.set(appKey, p);
    }
    const x = await p;
    if (x.how === 'github-app') return x;
    // the app stopped reading it while this was asked (uninstalled, saved by someone else): nothing is kept of that
    if (cache.get(appKey) === p) cache.delete(appKey);
  }
  if (via === 'github-app')
    // the app's own checking reads only through the app (what it does not cover is not the app's push)
    throw new HttpError(409, { code: 'err.poll.appNoLongerCovers', params: { name: r.name } });
  const server = askerOf(r);
  if (!isConnected(server)) {
    const s = findResource('Server', server);
    throw new HttpError(503, { code: 'err.poll.serverNotConnected', params: { server: s?.name ?? server } });
  }
  const held: string[] = [];
  const git = gitSource(
    {
      git_provider: c.git_provider || 'github.com',
      git_https: (r.config as unknown as { git_https?: boolean }).git_https !== false,
      git_account: c.git_account ?? '',
      repo: c.repo ?? '',
      branch: branchOf(r),
    },
    { server, withheld: (a) => held.push(a), resources: [r] },
  );
  // one read for the same repository asked the same way: the same server, account and whatever was kept back from it
  const k = `git:${server}:${git.provider}:${git.repo}:${git.username ?? ''}:${held.join('\u0001')}`;
  let p = cache.get(k);
  if (!p) {
    p = agent(server)
      .call('git.ls_remote', { git }, { timeout: 60_000 })
      .then((x): Read => {
        if (!x.heads || !x.tags) {
          const s = findResource('Server', server);
          throw new HttpError(409, { code: 'err.poll.agentTooOld', params: { server: s?.name ?? server } });
        }
        return { how: 'git', refs: { heads: x.heads, tags: x.tags }, note: withheldNote(held, server) || undefined };
      });
    cache.set(k, p);
  }
  return p;
}
interface Read {
  how: 'github-app' | 'git' | 'none';
  refs: Refs;
  /** the GitHub App's: owner/name and the installation (for commit statuses) */
  repo?: string;
  installation?: number;
  /** tokens kept back from the server, in words */
  note?: string;
}

// ------------------------------------------------------------------ what each check keeps
interface Row {
  target: string;
  source: string;
  refs: string;
  checked_at: number | null;
  found_at: number | null;
  error: string | null;
  error_said: string | null;
  fails: number;
}
let ready = false;
function db() {
  if (!ready) {
    core.db.sql.exec(
      'CREATE TABLE IF NOT EXISTS commit_polls (target TEXT PRIMARY KEY, source TEXT NOT NULL, refs TEXT NOT NULL, checked_at INTEGER, found_at INTEGER, error TEXT, error_said TEXT, fails INTEGER NOT NULL DEFAULT 0)',
    );
    ready = true;
  }
  return core.db;
}
const rowOf = (r: { type: string; id: string }) => db().get<Row>('SELECT * FROM commit_polls WHERE target = ?', keyOf(r));
const json = <T>(s: string | null | undefined, d: T): T => {
  try {
    return s ? (JSON.parse(s) as T) : d;
  } catch {
    return d;
  }
};
const saidOfError = (e: unknown): Coded | undefined => {
  const c = (e as { code?: unknown })?.code;
  if (typeof c !== 'string' || !/^err\./.test(c)) return undefined;
  const params = (e as { params?: Record<string, unknown> }).params;
  return { code: c, ...(params ? { params } : {}) };
};

// ------------------------------------------------------------------ one check
export interface CheckOutcome {
  /** how the repository was read */
  how: 'github-app' | 'git';
  /** nothing kept before: where things are was noted, nothing ran */
  first: boolean;
  moved: { ev: Moved; out: HookOutcome }[];
  /** the branches and tags its triggers take, as they are now */
  heads: Record<string, string>;
  tags: Record<string, string>;
  note?: string;
}

/**
 * Ask a resource's repository once and hand what moved to runHook, as a push would. Refused work (its saver can no
 * longer run it, a start error) keeps its ref where it was, so the next check tries it again; anything that ran, was
 * queued, waits for approval or was ignored moves on. Throws when the repository could not be read.
 */
async function checkOne(r: Pollable, cache = new Map<string, Promise<Read>>()): Promise<CheckOutcome> {
  const via = viaOf(r);
  if (!via) throw new HttpError(409, { code: 'err.poll.offForName', params: { name: r.name } });
  const source = sourceKey(r, via);
  const read = await refsOf(r, via, cache);
  // as it is now: a save while the repository was read starts afresh next time
  const fresh = findResource(r.type, r.id) as Pollable | undefined;
  if (!fresh || viaOf(fresh) !== via || sourceKey(fresh, via) !== source) throw new HttpError(409, { code: 'err.poll.changedMeanwhile' });
  const row = rowOf(r);
  const before = row && row.source === source ? json<Seen | undefined>(row.refs, undefined) : undefined;
  const { moved, keep } = changesOf(before, read.refs, triggersOf(fresh), branchOf(fresh));
  const outcomes: CheckOutcome['moved'] = [];
  let found = false;
  for (const ev of moved) {
    const g: GitEvent = {
      provider: POLL_PROVIDER,
      kind: ev.kind,
      ref: ev.ref,
      commit: ev.commit,
      prerelease: ev.prerelease,
      draft: ev.draft,
      event: ev.kind === 'push' ? 'push' : ev.kind === 'tag' ? 'tag push' : 'release',
      via,
    };
    const out = runHook(
      SLUG[fresh.type],
      fresh as unknown as Hookable,
      ACTION[fresh.type],
      g,
      {},
      {
        parent: POLL_PARENT,
        ...(via === 'github-app' && read.repo && read.installation && ev.commit
          ? { report: { installation: read.installation, repo: read.repo, sha: ev.commit } }
          : {}),
      },
    );
    outcomes.push({ ev, out });
    if (out.status === 202) found = true;
    // refused before anything started: its ref stays where it was, for the next check to try again
    if (out.status >= 400 && out.status !== 409) {
      const back = ev.kind === 'push' ? before?.heads : ev.kind === 'tag' ? before?.tags : undefined;
      const into = ev.kind === 'push' ? keep.heads : ev.kind === 'tag' ? keep.tags : undefined;
      if (into) {
        if (back?.[ev.ref] !== undefined) into[ev.ref] = back[ev.ref]!;
        else delete into[ev.ref];
      } else keep.releases = keep.releases.filter((id) => !read.refs.releases?.some((x) => x.id === id && x.tag === ev.ref));
    }
    // the app's push marks its commit with how its run went, as a delivery's does
    if (via === 'github-app' && read.repo && read.installation && ev.commit)
      reportRun({ installation: read.installation, repo: read.repo, sha: ev.commit }, fresh as unknown as Hookable, SLUG[fresh.type], out);
  }
  const refused = outcomes.find((o) => o.out.status >= 400 && o.out.status !== 409);
  const now = Date.now();
  db().run(
    'INSERT INTO commit_polls (target, source, refs, checked_at, found_at, error, error_said, fails) VALUES (?, ?, ?, ?, ?, ?, ?, 0) ON CONFLICT(target) DO UPDATE SET source = excluded.source, refs = excluded.refs, checked_at = excluded.checked_at, found_at = COALESCE(excluded.found_at, commit_polls.found_at), error = excluded.error, error_said = excluded.error_said, fails = 0',
    keyOf(r),
    source,
    JSON.stringify(keep),
    now,
    found ? now : null,
    refused ? scrub(refused.out.body.error ?? refused.out.body.reason ?? '') || null : null,
    null,
  );
  return {
    how: read.how === 'github-app' ? 'github-app' : 'git',
    first: !before,
    moved: outcomes,
    heads: keep.heads,
    tags: keep.tags,
    note: read.note,
  };
}

function recordFailure(r: Pollable, e: unknown, fails: number) {
  const via = viaOf(r);
  if (!via) return;
  const row = rowOf(r);
  db().run(
    'INSERT INTO commit_polls (target, source, refs, checked_at, found_at, error, error_said, fails) VALUES (?, ?, ?, ?, NULL, ?, ?, ?) ON CONFLICT(target) DO UPDATE SET checked_at = excluded.checked_at, error = excluded.error, error_said = excluded.error_said, fails = excluded.fails',
    keyOf(r),
    row?.source ?? sourceKey(r, via),
    row?.refs ?? 'null',
    Date.now(),
    scrub((e as Error).message ?? String(e)).slice(0, 1000),
    JSON.stringify(saidOfError(e) ?? null),
    fails,
  );
}

// ------------------------------------------------------------------ the schedule
interface Slot {
  next: number;
  fails: number;
  busy?: boolean;
}
const slots = new Map<string, Slot>();
const jitter = (s: number) => Math.round(s * 1000 * (0.9 + Math.random() * 0.2));

function candidates(): Pollable[] {
  // what takes the app's pushes, once for the round (not once a resource: that reads every resource again)
  const takers = appPolls() ? appPushTakers() : new Set<string>();
  return [...allResources('App'), ...allResources('Build')].filter((r) => viaOf(r as Pollable, takers)) as Pollable[];
}

/** when a resource's first check is: soon when nothing is kept for it as it is now, else somewhere in its interval */
function firstAt(r: Pollable, now: number): number {
  const via = viaOf(r)!;
  const row = rowOf(r);
  if (row && row.source === sourceKey(r, via) && row.refs !== 'null') return now + Math.round(Math.random() * everyOf(r) * 1000);
  return now + 2_000 + Math.round(Math.random() * 3_000);
}

/** a check on the schedule: no run, no Activity; what it found or what went wrong is kept on its record */
async function scheduled(r: Pollable, slot: Slot, cache: Map<string, Promise<Read>>) {
  slot.busy = true;
  try {
    const now = findResource(r.type, r.id) as Pollable | undefined;
    if (!now || !viaOf(now)) return;
    await checkOne(now, cache);
    slot.fails = 0;
    slot.next = Date.now() + jitter(everyOf(now));
  } catch (e) {
    slot.fails++;
    const every = everyOf(r);
    slot.next = Date.now() + jitter(Math.min(every * 2 ** slot.fails, Math.max(every, BACKOFF_MAX_S)));
    if (!(e instanceof HttpError && e.code === 'err.poll.changedMeanwhile')) {
      recordFailure(r, e, slot.fails);
      if (slot.fails === 1) log.warn(`Checking ${r.name} for new commits failed: ${(e as Error).message}`);
    } else slot.next = Date.now() + 2_000;
  } finally {
    slot.busy = false;
  }
}

let ticking = false;
async function tick() {
  if (ticking) return;
  ticking = true;
  try {
    const now = Date.now();
    const due: [Pollable, Slot][] = [];
    const live = new Set<string>();
    for (const r of candidates()) {
      const k = keyOf(r);
      live.add(k);
      let s = slots.get(k);
      if (!s) slots.set(k, (s = { next: firstAt(r, now), fails: 0 }));
      if (s.next <= now && !s.busy) due.push([r, s]);
    }
    for (const k of slots.keys()) if (!live.has(k)) slots.delete(k);
    if (!due.length) return;
    // one read per repository, account and server in a round; a few at a time, each bounded
    const cache = new Map<string, Promise<Read>>();
    await eachBounded(due, ([r, s]) => scheduled(r, s, cache), { atOnce: 4, ms: 120_000 });
  } catch (e) {
    log.error('checking for new commits failed', e);
  } finally {
    ticking = false;
  }
}

/** how a resource's checking stands, for its page (GetPushDelivery's `poll`) */
function stateOf(r: Hookable): PollState | undefined {
  if (r.type !== 'App' && r.type !== 'Build') return undefined;
  const p = r as unknown as Pollable;
  const via = viaOf(p);
  const row = via ? rowOf(p) : undefined;
  const current = !!row && row.source === sourceKey(p, via!);
  const slot = slots.get(keyOf(p));
  return {
    on: !!via,
    ...(via
      ? {
          via,
          every_s: everyOf(p),
          checked_at: row?.checked_at ?? undefined,
          next_at: slot?.next,
          found_at: row?.found_at ?? undefined,
          // nothing kept for what it deploys now: the next check notes where things are
          noted: current && row!.refs !== 'null',
          ...(row?.error
            ? {
                error: row.error,
                ...(json<Coded | null>(row.error_said, null) ? { error_said: json<Coded | null>(row.error_said, null)! } : {}),
              }
            : {}),
          fails: row?.fails ?? 0,
        }
      : {}),
  };
}

export function startCommitPolling() {
  // a save may turn it on or off, or change what it reads: its schedule starts again (a source that changed is checked
  // soon, to note where things are)
  bus.on((e) => {
    if (e.type !== 'resource' || (e.target.type !== 'App' && e.target.type !== 'Build')) return;
    // A runtime state transition can also have no info. Only a write carries metadata.
    if (!e.meta && !e.created && !e.deleted) return;
    slots.delete(keyOf(e.target));
    if (e.deleted) db().run('DELETE FROM commit_polls WHERE target = ?', keyOf(e.target));
  });
  setTimeout(() => void tick(), 3_000).unref();
  setInterval(() => void tick(), TICK_MS).unref();
}

export function registerCommitPoll() {
  setPollState(stateOf);
  /**
   * Check now: the same check as the schedule's, said in a run. What moved runs as a push would, as whoever last saved
   * the app; the check's own run says what it found.
   */
  execute(
    'CheckForCommits',
    async (p: { app: string }, ctx) => {
      const s = getResource('App', p.app) as Pollable;
      ctx.update.stage('Check for new commits');
      const slot = slots.get(keyOf(s)) ?? { next: 0, fails: 0 };
      slots.set(keyOf(s), slot);
      slot.busy = true;
      let o: CheckOutcome;
      try {
        o = await checkOne(s);
        slot.fails = 0;
      } catch (e) {
        slot.fails++;
        recordFailure(s, e, slot.fails);
        throw e;
      } finally {
        slot.busy = false;
        slot.next = Date.now() + jitter(everyOf(s));
      }
      const c = cfgOf(s);
      ctx.update.out(`${c.repo}, read ${o.how === 'github-app' ? 'through the GitHub App' : 'with git ls-remote'}.`);
      if (o.note) ctx.update.out(o.note);
      const where = [
        ...Object.entries(o.heads).map(([n, h]) => `${n} at ${h.slice(0, 7)}`),
        ...Object.entries(o.tags)
          .sort(([a], [b]) => compareGitTags(b, a))
          .slice(0, 5)
          .map(([n, h]) => `tag ${n} at ${h.slice(0, 7)}`),
      ];
      ctx.update.out(where.length ? where.join(', ') : 'No branch or tag its triggers take is there.');
      if (o.first) ctx.update.out('The first check notes where each branch and tag is: nothing deploys until something moves after it.');
      else if (!o.moved.length) ctx.update.out('Nothing moved since the last check: nothing to run.');
      for (const m of o.moved) {
        const what = `${m.ev.kind === 'push' ? `${m.ev.ref} moved to` : m.ev.kind === 'tag' ? `The tag ${m.ev.ref} is new at` : `The release ${m.ev.ref} is new at`} ${m.ev.commit?.slice(0, 7) ?? '?'}`;
        const b = m.out.body;
        ctx.update.out(
          b.run_id
            ? `${what}: ${b.operation} started (run ${b.run_id}).`
            : b.approval_request
              ? `${what}: ${b.operation} waits for approval (request ${b.approval_request}).`
              : b.queued
                ? `${what}: ${b.operation} runs once ${s.name} is free.`
                : b.ignored
                  ? `${what}: nothing runs. ${b.reason ?? ''}`.trim()
                  : `${what}: not run. ${b.error ?? ''}`.trim(),
        );
      }
      ctx.update.end(true);
    },
    {
      // refused before a run is recorded: nothing to check
      check: (p: { app: string }) => {
        const s = getResource('App', p.app) as Pollable;
        if (!viaOf(s)) throw new HttpError(409, { code: 'err.poll.offForName', params: { name: s.name } });
      },
      summary:
        "Ask an app's repository for new commits now, as Check for new commits does on its schedule: a branch head, tag or release that moved since the last check runs as a push would, as whoever last saved the app. Only while Check for new commits is on.",
    },
  );
}
