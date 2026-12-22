/**
 * Deploy safety: what a deploy asks its agent to verify, how a run that rolled back says so, and the alerts a failed
 * deploy raises.
 *
 * Verify: an app's `verify_s`, `health_url` and `health_expect` go to the agent with the deploy (apps.ts), which
 * watches what it started and answers a "Verify" log. When that fails and `rollback_on_failure` is on, the same Update
 * gets a "Roll back" stage that deploys the previous release again (RollbackApp's own path).
 * The run stays failed; its `other_data.rolled_back` says it rolled back, to what, and whether that worked.
 *
 * Alerts (AppDeployFailed): a failed DeployApp or RollbackApp opens one per app (Warning; Critical when it did not
 * roll back and the app is not
 * running: a crash loop Verify caught counts as not running), with what failed and how the run came to be (`via`: manual, webhook, schedule or auto-update). The next
 * good deploy resolves it. `alerts_on: false` keeps them off; maintenance windows hold sending as for every alert.
 */
import type { GitSource, Log, Resource, SeverityLevel, Run, User, VerifySpec } from '@vigil/shared';
import { clipWords, REF_NAME } from '@vigil/shared';
import { AUTO_UPDATE } from '../api.ts';
import { getUser, HttpError } from '../users.ts';
import { can } from '../permissions.ts';
import { bus } from '../bus.ts';
import { core } from '../core.ts';
import { json } from '../db.ts';
import { findResource, runnerFor, stateOf } from '../resources.ts';
import type { Interpolator } from '../secrets.ts';
import { interruptedLog, type UpdateLog } from '../updates.ts';
import { raiseAlert, resolveAlert } from './alerts.ts';
import { log } from '../log.ts';

type AfterDeploy = { verify_s: number; health_url: string; health_expect: string; rollback_on_failure: boolean };

/** The verify part of an agent's deploy spec (undefined when the watch is off). */
export function verifySpec(c: AfterDeploy, ip: Interpolator, ignore?: string[]): VerifySpec | undefined {
  if (!c.verify_s || c.verify_s <= 0) return undefined;
  const url = c.health_url?.trim() ? ip.text(c.health_url.trim()) : undefined;
  return {
    seconds: c.verify_s,
    health_url: url,
    health_expect: c.health_expect || '200-399',
    rollback: c.rollback_on_failure,
    ignore: ignore?.length ? ignore : undefined,
  };
}

/**
 * A ref a run deploys instead of the branch's head: a tag (a tag push, a release), a branch a pattern matched, or an
 * exact commit (CI: `vigil deploy --commit`, a CI body's `commit`, `vigil apply --ref`). A commit is a hex object name
 * (7 to 64 digits): checked out detached on the configured branch's checkout, and fetched by itself when the branch's
 * recent history does not hold it (agent git.ts).
 */
export type DeployRef = { kind: 'branch' | 'tag' | 'commit'; name: string };

/** A commit's object name as a ref takes it: 7 to 64 hex digits (SHA-1 or SHA-256, abbreviated or whole). */
const COMMIT_NAME = /^[0-9a-f]{7,64}$/i;

/** A `ref` param as given to an execution: checked, or undefined when none was given. */
export function checkRef(ref: unknown): DeployRef | undefined {
  if (ref === undefined || ref === null || ref === '') return undefined;
  const r = ref as { kind?: unknown; name?: unknown };
  if (r.kind === 'commit') {
    if (typeof r.name !== 'string' || !COMMIT_NAME.test(r.name))
      throw new HttpError(400, { code: 'err.deploySafety.refIsKindBranchTagName' });
    return { kind: 'commit', name: r.name.toLowerCase() };
  }
  if ((r.kind !== 'branch' && r.kind !== 'tag') || typeof r.name !== 'string' || !REF_NAME.test(r.name))
    throw new HttpError(400, { code: 'err.deploySafety.refIsKindBranchTagName' });
  return { kind: r.kind, name: r.name };
}

/** A `commit` param (short for `ref: { kind: 'commit', name }`) beside a `ref`: one ref, or a 400 when both are given. */
export function refWithCommit(ref: unknown, commit: unknown): DeployRef | undefined {
  if (commit === undefined || commit === null || commit === '') return checkRef(ref);
  if (ref !== undefined && ref !== null && ref !== '') throw new HttpError(400, { code: 'err.deploySafety.refOrCommitNotBoth' });
  return checkRef({ kind: 'commit', name: commit });
}

/** The git source checking out a ref instead of the configured branch (a commit: on the configured branch's checkout). */
export function applyRef<G extends GitSource | undefined>(git: G, ref: DeployRef | undefined): G {
  if (!git || !ref) return git;
  if (ref.kind === 'commit') return { ...git, tag: undefined, commit: ref.name } as G;
  return (ref.kind === 'tag' ? { ...git, tag: ref.name, commit: undefined } : { ...git, branch: ref.name, commit: undefined }) as G;
}

/** A ref in words: "the tag v1.2", "the branch dev", "the commit 3f2a9c1b04de". */
const refWords = (ref: DeployRef) => (ref.kind === 'commit' ? `the commit ${ref.name.slice(0, 12)}` : `the ${ref.kind} ${ref.name}`);
/** what a ref deploys, said after its words */
const refHow = (ref: DeployRef) =>
  ref.kind === 'tag' ? ' (its commit, not the branch head)' : ref.kind === 'commit' ? ' (exactly that commit, not the branch head)' : '';

/** Say in the run which ref the run takes, and keep it on the run (the Deploys tab shows it). */
export function sayRef(u: UpdateLog, ref: DeployRef | undefined, what = 'Deploying') {
  if (!ref) return;
  noteOnUpdate(u, { ref });
  u.push({
    stage: 'Ref',
    command: '',
    stdout: `${what} ${refWords(ref)}${refHow(ref)}.`,
    stderr: '',
    success: true,
    start_ts: Date.now(),
    end_ts: Date.now(),
  });
}
/**
 * Who may deploy an image they name (Deploy `image`, DeployApp `images`), always of the repository the target runs:
 * someone with Manage on it; or, when the target takes signed requests from CI (`deploy_on.ci`, which someone with Manage
 * turned on to let CI pick versions of its own images), anyone who may run it (a run-scoped API key in a pipeline, the
 * CI webhook's run). The image is saved as the target's own, so whoever last saved it must still be able to change it.
 * Throws the refusal; the CI webhook's runs pass because the switch is on.
 */
export function mayChooseImage(r: Resource<'App'>, user: User) {
  const target = { type: r.type, id: r.id };
  const on = (r.config as { deploy_on?: { ci?: boolean; manual?: boolean } }).deploy_on;
  const ci = !!on?.ci && !on?.manual;
  if (!can(user, target, 'Manage') && !ci)
    throw new HttpError(403, { code: 'err.apps.choosingTheImageNeedsWrite', params: { name: r.name } });
  const saver = runnerFor(r);
  if (!saver || (saver.id !== 'System' && !can(saver, target, 'Manage')))
    throw new HttpError(403, { code: 'err.apps.whoeverLastSavedCannotChange', params: { name: r.name } });
}

/** Whether every image named here is pinned by digest (nothing to pull again: a digest never moves). */
export const allByDigest = (images: string[]) => images.length > 0 && images.every((i) => /@sha256:[0-9a-f]{64}$/.test(i));

/** The same words for an app's run (apps.ts writes its own Ref stage). */
export const refSentence = (ref: DeployRef) => `Deploying ${refWords(ref)}${refHow(ref)}.`;

/**
 * Who wrote what a deploy runs: whoever last saved the resource's config when it deployed (a user id, or
 * System), kept in its history entry with their name. A rollback's own entry keeps the author of what it went back to.
 */
export type HistoryAuthor = { author_id?: string; author?: string };
export function historyAuthor(r: Resource): HistoryAuthor {
  const info = r.info as { last_saved_by?: string; saved_by?: string };
  const by = info.last_saved_by ?? info.saved_by;
  if (!by) return {};
  return { author_id: by, author: by === 'System' ? 'Vigil' : (getUser(by)?.username ?? by) };
}
/** The author's name as it is now, for a history list. */
export const authorName = (e: HistoryAuthor) =>
  e.author_id && e.author_id !== 'System' ? (getUser(e.author_id)?.username ?? e.author) : e.author;

/**
 * Why a history entry may not be deployed again now, by hand or after a failed Verify, or undefined
 * when it may. Its files (or image) are its author's, so they go back only when the author is Vigil or an admin, or is
 * the person the resource runs as today and still holds Attach where it runs. An entry from before authors were kept
 * goes back only when an admin asks for it by hand.
 */
export function rollbackRefused(
  r: Resource,
  e: HistoryAuthor,
  where: { type: 'Server' | 'Swarm'; id: string; name: string } | undefined,
  user: User,
): string | undefined {
  if (!e.author_id) {
    if (user.id !== 'System' && (user.admin || user.super_admin)) return undefined;
    return 'nobody is recorded as the author of that deploy, so only an admin can roll back to it, by hand';
  }
  if (e.author_id === 'System') return undefined;
  const u = getUser(e.author_id);
  if (!u) return `${e.author ?? 'its author'}, who wrote that deploy, is no longer here`;
  if (u.enabled && (u.admin || u.super_admin)) return undefined;
  const runner = runnerFor(r);
  if (!runner || runner.id !== u.id)
    return `${u.username} wrote that deploy, and ${r.name} no longer runs as ${u.username}: deploy its current config, or ask an admin`;
  if (!u.enabled) return `${u.username}, who wrote that deploy, is disabled`;
  if (where && !can(u, { type: where.type, id: where.id }, 'View', 'Attach'))
    return `${u.username}, who wrote that deploy, no longer has Attach on ${where.name}`;
  return undefined;
}

/** Whether the agent's Verify failed in these logs. */
export const verifyFailed = (logs: Log[]) => logs.some((l) => l.stage === 'Verify' && !l.success);

/**
 * Whether the agent's Verify failed because something it started kept stopping: a container restarting (or restarted
 * since the watch began) or one that exited non-zero (agent verify.ts `judge`). Under `restart: always` such a
 * container is up for a moment between two exits, so the target's state read when the run ends can say Running.
 */
export const verifySawCrash = (logs: Log[]) =>
  logs.some((l) => l.stage === 'Verify' && !l.success && /\bis restarting\b|\bexited with code [1-9]/.test(l.stderr ?? ''));

/**
 * A failed deploy's alert level: Critical when it did not roll back and the target is not running; a crash loop that
 * Verify caught is not running, whatever the state read between two of its restarts says.
 */
export function deployFailureLevel(logs: Log[], rolledBack: boolean, state: string): SeverityLevel {
  if (rolledBack) return 'Warning';
  return state === 'Running' && !verifySawCrash(logs) ? 'Warning' : 'Critical';
}

/** Merge into a run's other_data (a JSON object kept as text). */
export function noteOnUpdate(u: UpdateLog, patch: Record<string, unknown>) {
  const cur = json<Record<string, unknown>>(u.update.other_data ?? '', {});
  u.update.other_data = JSON.stringify({ ...cur, ...patch });
}

export interface RolledBack {
  /** the deploy history entry it went back to */
  history_id?: string;
  /** what it went back to, in words */
  to: string;
  /** when that release was deployed, and its ref: an alert says both in its reader's language */
  at?: number;
  ref?: string;
  ok: boolean;
  /** who put it back: Core (a redeploy), the agent (the old container) or the swarm */
  by: 'core' | 'agent' | 'swarm';
}

const DEPLOY_OPS: Record<string, 'App'> = {
  DeployApp: 'App',
  RollbackApp: 'App',
};

/** How a run came to be: an update id parent is followed up to where it started (a workflow a schedule ran…). */
function viaOf(u: Pick<Run, 'other_data'>, depth = 0): 'manual' | 'webhook' | 'schedule' | 'auto-update' {
  const parent = json<{ parent?: string }>(u.other_data ?? '', {}).parent;
  if (!parent) return 'manual';
  if (parent === AUTO_UPDATE) return 'auto-update';
  if (parent === 'schedule') return 'schedule';
  if (parent.startsWith('webhook')) return 'webhook';
  if (depth > 8) return 'manual';
  const row = core.db.get<{ data: string }>('SELECT data FROM runs WHERE id = ?', parent);
  return row ? viaOf(json<Pick<Run, 'other_data'>>(row.data, {}), depth + 1) : 'manual';
}

const failedStep = (u: Run) => {
  const cut = interruptedLog(u);
  if (cut) return cut.stderr;
  const l = [...u.logs].reverse().find((x) => !x.success && x.stage !== 'Roll back') ?? u.logs.find((x) => !x.success);
  if (!l) return 'It failed';
  // its last line whole (up to 1000, at a word, never inside one): the alert says it in plain words, keeps this as
  // its detail (alert-words.ts)
  const last = clipWords(l.stderr?.trim().split('\n').pop(), 1000);
  // a thrown error is its own words (its step is called "Error": never "Error failed: …")
  if (l.stage === 'Error') return last || 'It failed';
  return `${l.stage} failed${last ? `: ${last}` : ''}`;
};

/** Where an app runs, for an alert's words. */
export function placeOf(r: Resource<'App'>): Record<string, unknown> {
  const server = r.config.server_id ? findResource('Server', r.config.server_id) : undefined;
  const swarm = r.config.swarm_id ? findResource('Swarm', r.config.swarm_id) : undefined;
  return { server_id: server?.id, server_name: server?.name, swarm_id: swarm?.id, swarm_name: swarm?.name };
}

/** A deploy ended: open (or refresh) its failure alert, or resolve it when it went well. */
function onDeployDone(u: Run) {
  const type = DEPLOY_OPS[u.operation];
  if (!type || u.target.type !== type) return;
  const r = findResource(type, u.target.id) as Resource<'App'> | undefined;
  if (!r) return;
  const alertType = 'AppDeployFailed';
  const target = { type, id: r.id };
  const od = json<{ rolled_back?: RolledBack; ref?: { name?: string } }>(u.other_data ?? '', {});
  // a deploy with only_if_changed that found nothing to do ran no deploy: it says nothing about the last failure
  if (u.success) {
    const deployed = u.logs.some((l) => l.stage !== 'Compare');
    if (deployed) resolveAlert(target, alertType, undefined, { data: { resolved_by: u.id } });
    return;
  }
  if (!r.config.alerts_on) return;
  // held up by a scan: ImageUpdateBlocked says so (nothing was deployed, nothing failed to)
  if ((od as { scan_blocked?: unknown }).scan_blocked) return;
  const rolledBack = !!od.rolled_back?.ok;
  const state = stateOf(r as Resource);
  const level = deployFailureLevel(u.logs, rolledBack, state);
  const said = interruptedLog(u);
  raiseAlert(target, alertType, level, {
    ...placeOf(r),
    run_id: u.id,
    operation: u.operation,
    error: failedStep(u),
    error_said: said ? { code: said.code } : null,
    commit: u.commit_hash ?? null,
    ref: od.ref?.name ?? null,
    rolled_back: rolledBack,
    rolled_back_to: od.rolled_back?.to ?? null,
    rolled_back_at: od.rolled_back?.at ?? null,
    rolled_back_ref: od.rolled_back?.ref ?? null,
    via: viaOf(u),
    state,
  });
}

const done = new Set<string>();
export function registerDeploySafety() {
  bus.on((e) => {
    if (e.type !== 'run' || e.run.status !== 'Complete' || !DEPLOY_OPS[e.run.operation] || done.has(e.run.id)) return;
    done.add(e.run.id);
    if (done.size > 2000) for (const x of [...done].slice(0, 1000)) done.delete(x);
    const u = structuredClone(e.run);
    // after the run lets go of its busy flag (the target's state reads "Deploying" until then)
    setTimeout(() => {
      try {
        onDeployDone(u);
      } catch (err) {
        log.error('deploy alert failed', err);
      }
    }, 0);
  });
}
