/**
 * Scans that block updates. Before an update (an auto update, or a move to a newer tag) pulls a new image, and before
 * every deploy when the policy says so, Vigil pulls the new image on the server (the running containers are left as
 * they are), scans it with Trivy there (scans.ts scanAndKeep) and judges the findings by the vulnerability policy
 * (shared scan-policy.ts): Core's (Settings) or the app's own. When the image breaks it, the run fails its "Scan"
 * stage in plain words, the running version keeps running, and ImageUpdateBlocked opens on the app. Someone with
 * Manage on it may deploy it anyway, once (DeployApp { app, anyway: <the held-up run> }), which runs the blocked run
 * again with the scan's verdict set aside, recorded in both Activity.
 *
 * A roll back someone asks for is a deploy like any other here; the one a failed deploy makes by itself is never held
 * up (it puts back what ran a moment ago). What is scanned is what the deploy starts: Core works out its images first
 * (apps.ts plannedImages), and the agent stops before it touches a container when one of them is another (built there,
 * named by a file a command wrote, a tag that moved meanwhile): that one is scanned too, then the deploy goes on. An image that cannot be scanned is held up like one that breaks
 * the policy (the Scan stage says why). An auto update held up is not tried again for the same new image(s) under the
 * same policy for a day (the database moves, an ignored id may expire), so the poll does not scan it every minute.
 *
 *   read  GetScanPolicy { app? }        Core's policy; with an app, its own and the one it works under
 *   write UpdateScanPolicy { policy }   Core's policy (admins)
 */
import type { ImageScanFinding, RegistryAuth, Resource, ScanPolicy, Run } from '@vigil/shared';
import {
  blockingWords,
  DEFAULT_SCAN_POLICY,
  effectivePolicy,
  idsWords,
  judgeFindings,
  parseIgnoreList,
  SCAN_BLOCK_SEVERITIES,
} from '@vigil/shared';
import { AUTO_UPDATE, read, startExecution, write, type ExecuteContext } from '../api.ts';
import { agent } from '../agents.ts';
import { core } from '../core.ts';
import { json } from '../db.ts';
import { require_, requireAdmin } from '../permissions.ts';
import { findResource, getResource, updateInfo } from '../resources.ts';
import { getUpdate, recordWrite } from '../updates.ts';
import { HttpError } from '../users.ts';
import { raiseAlert, resolveAlert } from './alerts.ts';
import { noteOnUpdate } from './deploy-safety.ts';
import { scanAndKeep } from './scans.ts';

type Target = { type: 'App'; id: string };
const KV = 'scan_policy';
/** how long an auto update held up by a scan waits before the same new image(s) are scanned again */
const HOLD_MS = () => Math.max(1, Number(process.env.VIGIL_SCAN_HOLD_S) || 86_400) * 1000;

function globalPolicy(): ScanPolicy {
  const p = core.db.kvGet<Partial<ScanPolicy>>(KV) ?? {};
  return { ...DEFAULT_SCAN_POLICY, ...p };
}

function cleanPolicy(p: Partial<ScanPolicy> | undefined): ScanPolicy {
  const cur = globalPolicy();
  const x = { ...cur, ...(p ?? {}) };
  if (!(SCAN_BLOCK_SEVERITIES as readonly string[]).includes(String(x.block_at)))
    throw new HttpError(400, {
      code: 'err.scanGate.blockAtIsOneOfScan',
      params: { SCAN_BLOCK_SEVERITIES: SCAN_BLOCK_SEVERITIES.join(', ') },
    });
  const ignore = String(x.ignore ?? '').slice(0, 20_000);
  const problem = parseIgnoreList(ignore).problems[0];
  if (problem) throw new HttpError(400, problem);
  return { block_at: x.block_at, fixable_only: !!x.fixable_only, every_deploy: !!x.every_deploy, ignore };
}

/** The policy an app works under now. */
function policyOf(r: Resource<'App'>) {
  return effectivePolicy(globalPolicy(), r.config);
}

const note = (stage: string, text: string, success = true) => ({
  stage,
  command: '',
  stdout: success ? text : '',
  stderr: success ? '' : text,
  success,
  start_ts: Date.now(),
  end_ts: Date.now(),
});

/** the runs Deploy anyway started (by the DeployAnyway run's id): their scan's verdict is set aside, once */
const anyway = new Map<string, { target: Target; by: string; blocked: string }>();

interface GateImage {
  image: string;
  registry?: RegistryAuth;
  /** made on the server: there is nothing to pull */
  built?: boolean;
  /** an app's service it is for */
  service?: string;
}
export interface Gate {
  target: Target;
  server_id: string;
  images: GateImage[];
  /** an update (an auto update or a newer tag) or any other deploy */
  kind: 'update' | 'deploy';
  /** what Deploy anyway runs again (the blocked run's own operation and params) */
  rerun: { operation: string; params: Record<string, unknown> };
  /** what an auto update was for (its new tags or digests): held up once, it waits a day for the same ones */
  updateKey?: string;
}

/** Held up by an earlier scan: an auto update for the same new image(s) under the same policy, within the day. */
export function heldByScan(r: Resource<'App'>, updateKey: string): boolean {
  const h = r.info.scan_hold;
  return !!h && h.key === `${updateKey}|${JSON.stringify(policyOf(r))}` && h.until > Date.now();
}

/** Whether the policy judges this run's images: not when it blocks nothing, reaches updates only, or was set aside once. */
export function gateReaches(target: Target, kind: Gate['kind'], ctx: ExecuteContext): boolean {
  const policy = policyOf(getResource(target.type, target.id) as Resource<'App'>);
  if (policy.block_at === 'none' || (kind === 'deploy' && !policy.every_deploy)) return false;
  return !allowedAnyway(target, ctx);
}
const allowedAnyway = (target: Target, ctx: ExecuteContext) => {
  const a = ctx.parent ? anyway.get(ctx.parent) : undefined;
  return a && a.target.type === target.type && a.target.id === target.id ? a : undefined;
};

/**
 * Scan what the run is about to start and judge it. The images that passed, each with the id it had when it was scanned
 * (none: nothing to judge, the policy does not reach this run, or Deploy anyway set the verdict aside): go on. False: the
 * run is held up (its run says why; the caller returns without touching the running containers).
 */
export async function scanGate(g: Gate, ctx: ExecuteContext): Promise<Record<string, string> | false> {
  const r = getResource(g.target.type, g.target.id) as Resource<'App'>;
  const policy = policyOf(r);
  if (policy.block_at === 'none') return {};
  if (g.kind === 'deploy' && !policy.every_deploy) return {};
  const images = [...new Map(g.images.filter((x) => x.image && !x.image.startsWith('-')).map((x) => [x.image, x])).values()];
  const allowed = allowedAnyway(g.target, ctx);
  if (allowed) {
    ctx.update.push(
      note('Scan', `Deployed anyway: ${allowed.by} allowed the run that was held up (${allowed.blocked}) once. The scan was not repeated.`),
    );
    noteOnUpdate(ctx.update, { scan_allowed: { by: allowed.by, blocked_update: allowed.blocked } });
    return {};
  }
  if (!images.length) {
    ctx.update.push(note('Scan', 'Its images are known once its files are on the server: they are scanned then, before anything starts.'));
    return {};
  }
  const server = getResource('Server', g.server_id);
  const passed: Record<string, string> = {};
  const results: {
    image: string;
    service?: string;
    scan_id?: string;
    blocking: ImageScanFinding[];
    ignored: number;
    expired: string[];
    failed?: boolean;
  }[] = [];
  for (const x of images) {
    if (ctx.signal.aborted) return false;
    // the new image onto the server (the running containers keep theirs); one already there is scanned as it is. An
    // update always pulls; any other deploy follows the server's pull policy (auto), as its deploy will
    if (!x.built) {
      const mark = ctx.update.mark();
      const pulled = await agent(server.id)
        .call(
          'docker.image.pull',
          { image: x.image, registry: x.registry, auto: g.kind === 'deploy' },
          { timeout: 0, signal: ctx.signal, onEvent: ctx.update.onStream },
        )
        .catch((e: Error) => ({
          stage: 'Pull',
          command: `docker pull ${x.image}`,
          stdout: '',
          stderr: e.message,
          success: false,
          start_ts: Date.now(),
          end_ts: Date.now(),
        }));
      // a pull that fails is not the run's failure: the copy on the server (if any) is scanned, as the deploy would run it
      ctx.update.settle(mark, [
        pulled.success
          ? { ...pulled, stage: 'Pull for the scan', command: `docker pull ${x.image}` }
          : note(
              'Pull for the scan',
              `Could not pull ${x.image} (${(pulled.stderr || 'no reason given').trim().split('\n').pop()?.slice(0, 200)}); the copy on ${server.name}, if any, is scanned.`,
            ),
      ]);
    }
    const k = await scanAndKeep(server, x.image, ctx, { wait: true });
    if (!k.ok) {
      results.push({ image: x.image, service: x.service, blocking: [], ignored: 0, expired: [], failed: true });
      continue;
    }
    if (k.image_id) passed[x.image] = k.image_id;
    const v = judgeFindings(k.findings, policy);
    results.push({
      image: x.image,
      service: x.service,
      scan_id: k.scan_id,
      blocking: v.blocking,
      ignored: v.ignored.length,
      expired: v.expired.map((e) => e.id),
    });
  }
  const bad = results.filter((x) => x.failed || x.blocking.length);
  const tail = (x: (typeof results)[number]) =>
    [
      x.ignored ? `${x.ignored} ignored by the policy` : '',
      x.expired.length ? `ignoring ${idsWords(x.expired.map((id) => ({ id }) as ImageScanFinding))} ended` : '',
    ]
      .filter(Boolean)
      .join('; ');
  if (!bad.length) {
    ctx.update.push(
      note('Scan', results.map((x) => `${x.image}: nothing breaks the vulnerability policy${tail(x) ? ` (${tail(x)})` : ''}.`).join('\n')),
    );
    resolveAlert(g.target, 'ImageUpdateBlocked', undefined, { data: { resolved_by: ctx.update.id } });
    if (r.info.scan_hold) updateInfo(g.target.type, g.target.id, { scan_hold: undefined });
    return passed;
  }
  // held up: the words, the record, the alert
  const was = g.kind === 'update' ? 'the update was not applied' : 'the deploy did not run';
  const lines = bad.map((x) =>
    x.failed
      ? `${x.image} could not be scanned on ${server.name}; ${was}.`
      : `${x.image} has ${blockingWords(x.blocking, policy)} (${idsWords(x.blocking)}); ${was}.`,
  );
  const running = g.kind === 'update' ? ' What runs now keeps running.' : '';
  ctx.update.push(note('Scan', `${lines.join('\n')}${running} Allow it once (Deploy anyway), ignore them, or change the policy.`, false));
  const all = bad.flatMap((x) => x.blocking);
  const counts: Record<string, number> = {};
  for (const f of all) counts[f.severity] = (counts[f.severity] ?? 0) + 1;
  const record = {
    images: bad.map((x) => ({
      image: x.image,
      service: x.service,
      scan_id: x.scan_id,
      failed: !!x.failed,
      ids: [...new Set(x.blocking.map((f) => f.id))].slice(0, 50),
      counts: x.blocking.reduce<Record<string, number>>((a, f) => ((a[f.severity] = (a[f.severity] ?? 0) + 1), a), {}),
    })),
    server_id: server.id,
    kind: g.kind,
    policy: { block_at: policy.block_at, fixable_only: policy.fixable_only, own: policy.own },
    rerun: g.rerun,
  };
  noteOnUpdate(ctx.update, { scan_blocked: record });
  if (g.updateKey)
    updateInfo(g.target.type, g.target.id, {
      scan_hold: { key: `${g.updateKey}|${JSON.stringify(policy)}`, until: Date.now() + HOLD_MS(), run_id: ctx.update.id },
    });
  if (r.config.alerts_on !== false) {
    raiseAlert(g.target, 'ImageUpdateBlocked', counts.CRITICAL || bad.some((x) => x.failed) ? 'Critical' : 'Warning', {
      run_id: ctx.update.id,
      kind: g.kind,
      via: ctx.parent === AUTO_UPDATE ? 'auto-update' : 'manual',
      images: record.images.map((x) => x.image),
      ids: [...new Set(all.map((f) => f.id))].slice(0, 20),
      count: all.length,
      counts,
      failed: bad.filter((x) => x.failed).map((x) => x.image),
      words: lines.join(' '),
      server_name: server.name,
    });
  }
  return false;
}

// ------------------------------------------------------------------ Deploy anyway
interface Blocked {
  images: { image: string; ids: string[] }[];
  rerun: { operation: string; params: Record<string, unknown> };
}
const RERUNS: Record<Target['type'], string[]> = { App: ['DeployApp', 'RollbackApp'] };

/** the held-up run DeployApp `anyway` names, and whether it may run again (thrown: 404, 400, or 409 once it has) */
export function heldRun(type: Target['type'], key: 'app', p: Record<string, unknown>) {
  const r = getResource(type, String(p[key] ?? ''));
  const u: Run | undefined = getUpdate(String(p.anyway ?? ''));
  const b = u ? json<{ scan_blocked?: Blocked }>(u.other_data ?? '', {}).scan_blocked : undefined;
  if (!u || u.target.type !== type || u.target.id !== r.id || !b)
    throw new HttpError(404, { code: 'err.scanGate.noRunOfNameHeldUp', params: { name: r.name } });
  if (!RERUNS[type].includes(b.rerun.operation)) throw new HttpError(400, { code: 'err.scanGate.thatRunCannotBeRunAgain' });
  // once: a held-up run is allowed one time (another hold-up is another run)
  const used = `scan_anyway:${u.id}`;
  const before = core.db.kvGet<{ by: string; run_id: string }>(used);
  if (before)
    throw new HttpError(409, { code: 'err.scanGate.byAlreadyDeployedThatRunAnyway', params: { by: before.by, run_id: before.run_id } });
  return { r, u, b, used };
}

export async function deployAnyway(type: Target['type'], key: 'app', p: Record<string, unknown>, ctx: ExecuteContext) {
  // checked again inside the run: two at once both pass the check before either starts
  const { r, u, b, used } = heldRun(type, key, p);
  const target = { type, id: r.id };
  core.db.kvSet(used, { by: ctx.user.username, run_id: ctx.update.id, ts: Date.now() });
  const ids = [...new Set(b.images.flatMap((x) => x.ids))];
  ctx.update.push(
    note(
      'Allow',
      `${ctx.user.username} allowed ${b.images.map((x) => x.image).join(', ')} once${ids.length ? `, with ${idsWords(ids.map((id) => ({ id }) as ImageScanFinding))}` : ''}. Held-up run: ${u.id}.`,
    ),
  );
  noteOnUpdate(ctx.update, { scan_anyway: { blocked_update: u.id, images: b.images.map((x) => x.image), ids } });
  anyway.set(ctx.update.id, { target, by: ctx.user.username, blocked: u.id });
  try {
    const run = startExecution(b.rerun.operation, { ...b.rerun.params, [key]: r.id }, { user: ctx.user, parent: ctx.update.id });
    const done = await run.done;
    ctx.update.push(
      note(b.rerun.operation, done.success ? `Deployed (run ${done.id}).` : `The deploy failed (run ${done.id}).`, done.success),
    );
    if (done.success) resolveAlert(target, 'ImageUpdateBlocked', undefined, { data: { resolved_by: ctx.update.id, anyway: true } });
    return {
      other_data: JSON.stringify({ ...json<Record<string, unknown>>(ctx.update.update.other_data ?? '', {}), deploy_update: done.id }),
    };
  } catch (e) {
    // it never started: the allowance is not spent
    core.db.run('DELETE FROM kv WHERE key = ?', used);
    throw e;
  } finally {
    anyway.delete(ctx.update.id);
  }
}

export function registerScanGate() {
  read(
    'GetScanPolicy',
    (p: { app?: string }, ctx) => {
      const global = globalPolicy();
      const ref = p.app ? (['App', p.app] as const) : undefined;
      if (!ref) return { global, problems: parseIgnoreList(global.ignore).problems };
      const r = findResource(ref[0], ref[1]);
      if (!r) throw new HttpError(404, { code: 'err.noTypeNamed', params: { type: ref[0], ref: ref[1] } });
      require_(ctx.user, { type: ref[0], id: r.id }, 'View');
      const eff = effectivePolicy(global, r.config);
      const hold = r.info.scan_hold;
      return {
        global,
        effective: eff,
        own: eff.own,
        entries: parseIgnoreList(eff.ignore).entries,
        held: hold && hold.until > Date.now() ? hold : undefined,
      };
    },
    { summary: "Core's vulnerability policy, or the one an app works under" },
  );

  write(
    'UpdateScanPolicy',
    (p: { policy: Partial<ScanPolicy> }, ctx) => {
      requireAdmin(ctx.user);
      const next = cleanPolicy(p.policy);
      core.db.kvSet(KV, next);
      const words =
        next.block_at === 'none'
          ? 'Scans block nothing'
          : `Scans block ${next.block_at.toLowerCase()}${next.block_at === 'CRITICAL' ? '' : ' or worse'}${next.fixable_only ? ' with a fix' : ''}, ${next.every_deploy ? 'on every deploy' : 'on updates'}; ${parseIgnoreList(next.ignore).entries.length} ignored`;
      recordWrite('UpdateScanPolicy', { type: 'System', id: '' }, ctx.user, words);
      return next;
    },
    { summary: "Set Core's vulnerability policy (admins)" },
  );
}
