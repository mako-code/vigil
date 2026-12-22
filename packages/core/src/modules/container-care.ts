/**
 * Looking after containers on a server:
 *   - autoheal (a server setting, off by default): a container whose healthcheck has said unhealthy for
 *     `autoheal_after_s` is restarted (RestartContainer, as whoever saved the server, marked AUTOHEAL), at most
 *     `autoheal_max_per_hour` times an hour; the label vigil.autoheal=false keeps a container out. It reads the
 *     monitor's own container poll. The unhealthy alert of its app says what Vigil did.
 *   - ListContainerProcesses { server, container }   docker top, with Processes on the server (as ListServerProcesses)
 *   - TagImage { server, image, target }              docker tag, Manage on the server
 *   - CommitContainer { server, container, target }   docker commit, Manage on the server
 */
import type { ContainerListItem, Resource } from '@vigil/shared';
import { splitImageRef, validImageReference } from '@vigil/shared';
import { AUTOHEAL, execute, read, startExecution } from '../api.ts';
import { agent } from '../agents.ts';
import { onPoll, refreshContainers } from '../monitor.ts';
import { require_ } from '../permissions.ts';
import { getResource, runnerFor } from '../resources.ts';
import { HttpError } from '../users.ts';
import { noteOnRecentAlert } from './alerts.ts';
import { owner, serverFor } from './servers.ts';
import { log } from '../log.ts';

const HOUR = 3_600_000;
const validContainer = (s: unknown): s is string => typeof s === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,254}$/.test(s);
const validSource = (s: unknown): s is string =>
  typeof s === 'string' && (/^(sha256:)?[0-9a-f]{12,64}$/.test(s) || (!!splitImageRef(s) && !s.startsWith('-')));

// ---------------------------------------------------------------- autoheal
/**
 * VIGIL_CARE_ONLY (tests on a shared Docker): autoheal and the scheduled scans look only at containers whose name
 * starts with it, never at anyone else's.
 */
export const inCareScope = (name: string) =>
  !process.env.VIGIL_CARE_ONLY || name.replace(/^\//, '').startsWith(process.env.VIGIL_CARE_ONLY);

/** server:container id → when it was first seen unhealthy (since the last restart) */
const unhealthySince = new Map<string, number>();
/** server:container id → when Vigil restarted it, within the last hour */
const restarts = new Map<string, number[]>();
/** server:container id → the hour's cap was said (once per hour) */
const capSaid = new Map<string, number>();

/** The containers a poll found unhealthy long enough to restart now (pure but for the maps; `now` for tests). */
export function dueForRestart(
  s: Resource<'Server'>,
  containers: ContainerListItem[],
  now = Date.now(),
): { container: ContainerListItem; count: number; capped: boolean }[] {
  const out: { container: ContainerListItem; count: number; capped: boolean }[] = [];
  const here = new Set<string>();
  for (const c of containers) {
    const k = `${s.id}:${c.id}`;
    if (
      !s.config.autoheal ||
      c.state !== 'running' ||
      // Vigil's own container is nobody's to restart from here: the agent that would do it is in it
      c.self ||
      c.health !== 'unhealthy' ||
      c.labels?.['vigil.autoheal'] === 'false' ||
      !inCareScope(c.name)
    ) {
      unhealthySince.delete(k);
      continue;
    }
    here.add(k);
    const since = unhealthySince.get(k) ?? now;
    unhealthySince.set(k, since);
    if (now - since < s.config.autoheal_after_s * 1000) continue;
    const recent = (restarts.get(k) ?? []).filter((t) => now - t < HOUR);
    restarts.set(k, recent);
    if (recent.length >= s.config.autoheal_max_per_hour) {
      if (now - (capSaid.get(k) ?? 0) >= HOUR) {
        capSaid.set(k, now);
        out.push({ container: c, count: recent.length, capped: true });
      }
      continue;
    }
    recent.push(now);
    // the next restart waits the whole time again
    unhealthySince.set(k, now);
    out.push({ container: c, count: recent.length, capped: false });
  }
  for (const k of [...unhealthySince.keys()]) if (k.startsWith(`${s.id}:`) && !here.has(k)) unhealthySince.delete(k);
  for (const [k, ts] of restarts) if (!ts.some((t) => now - t < HOUR)) restarts.delete(k);
  return out;
}

const mins = (s: number) => (s % 60 ? `${s} s` : `${s / 60} min`);

function heal(s: Resource<'Server'>, c: ContainerListItem, count: number, capped: boolean) {
  const max = s.config.autoheal_max_per_hour;
  const o = owner(c, s.id);
  const line = capped
    ? `Vigil did not restart ${c.name} again: it already did ${count} ${count === 1 ? 'time' : 'times'} this hour (at most ${max}).`
    : `Vigil restarted ${c.name} after ${mins(s.config.autoheal_after_s)} unhealthy (${count} of at most ${max} this hour).`;
  // the same in the reader's language (the alert's words): its code beside the English
  const autoheal_said = capped
    ? { code: 'alert.autohealCapped', params: { name: c.name, count, max } }
    : { code: 'alert.autohealRestarted', params: { name: c.name, after: mins(s.config.autoheal_after_s), count, max } };
  // the unhealthy alert of its app says so (a container nothing owns has none)
  if (o && o.type === 'App')
    noteOnRecentAlert(
      { type: o.type, id: o.id },
      ['ContainerStateChange', 'AppStateChange'],
      Date.now() - s.config.autoheal_after_s * 1000 - 15 * 60_000,
      (d) => String(d.to ?? '').toLowerCase() === 'unhealthy',
      { autoheal: line, autoheal_said },
    );
  if (capped) return;
  const runner = runnerFor(s);
  if (!runner) return;
  try {
    startExecution('RestartContainer', { server: s.id, container: c.name, reason: line }, { user: runner, parent: AUTOHEAL });
  } catch (e) {
    log.error(`Could not restart ${c.name} on ${s.name}: ${(e as Error).message}`);
  }
}

// ---------------------------------------------------------------- processes
interface Proc {
  pid: number;
  user?: string;
  name: string;
  exe: string;
  cmd: string[];
  start_time: number;
  cpu_perc?: number;
  mem_mb?: number;
}

/** ps's elapsed time ([[dd-]hh:]mm:ss, or busybox's 1h02 / 3d04) in seconds, or undefined. */
export function elapsedSeconds(t: string): number | undefined {
  const v = t.trim();
  let m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(v);
  if (m) return (Number(m[1] ?? 0) * 24 + Number(m[2] ?? 0)) * 3600 + Number(m[3]) * 60 + Number(m[4]);
  m = /^(\d+)([hd])(\d+)$/.exec(v);
  if (m) return m[2] === 'h' ? Number(m[1]) * 3600 + Number(m[3]) * 60 : Number(m[1]) * 86400 + Number(m[3]) * 3600;
  return undefined;
}
/** ps's resident size (KB, or busybox's 12m / 1.2g) in MB. */
const rssMb = (t: string) => {
  const m = /^([\d.]+)([kmg])?$/i.exec(t.trim());
  if (!m) return undefined;
  const n = Number(m[1]);
  const unit = (m[2] ?? 'k').toLowerCase();
  return unit === 'g' ? n * 1024 : unit === 'm' ? n : n / 1024;
};

/** docker top's table as rows the processes table reads. */
export function processesOfTop(top: { titles: string[]; processes: string[][] }, now = Date.now()): Proc[] {
  const col = (...names: string[]) => top.titles.findIndex((t) => names.includes(t.trim().toUpperCase()));
  const pid = col('PID');
  const user = col('USER', 'UID');
  const cpu = col('%CPU', 'C');
  const rss = col('RSS');
  const etime = col('ELAPSED', 'ETIME');
  const cmd = col('COMMAND', 'CMD', 'ARGS');
  return top.processes
    .map((row) => {
      const args = (cmd >= 0 ? row.slice(cmd).join(' ') : '').trim();
      const words = args.split(/\s+/).filter(Boolean);
      const secs = etime >= 0 ? elapsedSeconds(row[etime] ?? '') : undefined;
      return {
        pid: Number(row[pid] ?? NaN),
        user: user >= 0 ? row[user] : undefined,
        name: (words[0] ?? '').split('/').pop() || '?',
        exe: words[0] ?? '',
        cmd: words,
        start_time: secs === undefined ? 0 : now - secs * 1000,
        cpu_perc: cpu >= 0 ? Number(row[cpu]) || 0 : undefined,
        mem_mb: rss >= 0 ? rssMb(row[rss] ?? '') : undefined,
      };
    })
    .filter((x) => Number.isFinite(x.pid));
}

export function registerContainerCare() {
  onPoll((s, snap) => {
    if (!s.config.autoheal) {
      dueForRestart(s, []);
      return;
    }
    for (const x of dueForRestart(s, snap.containers)) heal(s, x.container, x.count, x.capped);
  });

  read('ListContainerProcesses', async (p: { server: string; container: string }, ctx) => {
    const s = serverFor(p, ctx.user, 'View', 'Processes');
    if (!validContainer(p.container)) throw new HttpError(400, { code: 'err.containerCare.thatIsNotAContainerName' });
    const top = await agent(s.id).call('docker.container.top', { name: p.container }, { timeout: 30_000 });
    return processesOfTop(top);
  });

  execute(
    'TagImage',
    async (p: { server: string; image: string; target: string }, ctx) => {
      const s = getResource('Server', String(p.server ?? ''));
      // a new name on the server's images is a change to the server, as deleting one is
      require_(ctx.user, { type: 'Server', id: s.id }, 'Manage');
      if (!validSource(p.image)) throw new HttpError(400, { code: 'err.containerCare.thatIsNotAnImageOn' });
      const target = String(p.target ?? '').trim();
      if (!validImageReference(target)) throw new HttpError(400, { code: 'err.containerCare.targetIsNotANameTag', params: { target } });
      ctx.update.push(await agent(s.id).call('docker.image.tag', { image: p.image, target }, { timeout: 60_000 }));
    },
    { target: (p) => ({ type: 'Server', id: getResource('Server', String(p.server ?? '')).id }) },
  );

  execute(
    'CommitContainer',
    async (p: { server: string; container: string; target: string; comment?: string }, ctx) => {
      const s = getResource('Server', String(p.server ?? ''));
      require_(ctx.user, { type: 'Server', id: s.id }, 'Manage');
      if (!validContainer(p.container)) throw new HttpError(400, { code: 'err.containerCare.thatIsNotAContainerName' });
      const target = String(p.target ?? '').trim();
      if (!validImageReference(target)) throw new HttpError(400, { code: 'err.containerCare.targetIsNotANameTag', params: { target } });
      const mark = ctx.update.mark();
      ctx.update.settle(mark, [
        await agent(s.id).call(
          'docker.container.commit',
          { name: p.container, target, comment: typeof p.comment === 'string' ? p.comment.slice(0, 500) : undefined },
          { timeout: 600_000 },
        ),
      ]);
      await refreshContainers(s.id);
    },
    { target: (p) => ({ type: 'Server', id: getResource('Server', String(p.server ?? '')).id }) },
  );
}
