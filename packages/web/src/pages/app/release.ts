/**
 * What of an app runs now, against what is saved and what was deployed before: whether the compose file written in
 * Vigil is the one that is deployed, whether an earlier release was put back and why, and what tells the releases of
 * its history apart. All of it from what Core keeps (the app's config and info, its runs, its deploy history), so
 * everyone who sees the app is told the same. Pure.
 */

interface File {
  path: string;
  contents: string;
}

/** an app's record, as far as this reads it */
export interface ReleasedApp {
  config: { source?: string; compose?: string };
  info: { last_deployed_at?: number; deployed_files?: File[] };
}

/** a compose file's text as it counts: line ends and the space at its foot change nothing */
const text = (s: string | undefined) => (s ?? '').replace(/\r\n/g, '\n').trimEnd();

/**
 * Whether the compose file saved in Vigil differs from the one deployed. False where there is nothing to compare: an
 * app never deployed, or one whose files are in git, on the host or drawn from an image's form.
 */
export function savedFileDiffers(app: ReleasedApp): boolean {
  const deployed = app.info.deployed_files;
  if (app.config.source !== 'vigil' || !app.info.last_deployed_at || !deployed?.length) return false;
  return deployed.length !== 1 || text(deployed[0]!.contents) !== text(app.config.compose);
}

/** a run, as far as this reads it */
export interface ReleaseRun {
  operation: string;
  status: string;
  success: boolean;
  start_ts: number;
  end_ts?: number;
  other_data?: string;
}

const wentBack = (u: ReleaseRun): boolean => {
  try {
    return !!JSON.parse(u.other_data ?? '{}').rolled_back?.ok;
  } catch {
    return false;
  }
};

/**
 * The run that put an earlier release back, when that is what runs now: `auto`, a deploy that failed and went back by
 * itself, or `hand`, someone's Roll back. It is the run under way when the app last deployed; a swarm that put its
 * services back by itself records no deploy of Core's, so there it is a failed run after it. `runs` newest first.
 */
export function putBackBy<R extends ReleaseRun>(
  runs: readonly R[],
  deployedAt: number | undefined,
): { how: 'auto' | 'hand'; run: R } | undefined {
  if (!deployedAt) return undefined;
  const ended = runs.filter((u) => u.status === 'Complete' && (u.operation === 'DeployApp' || u.operation === 'RollbackApp'));
  const latest = ended[0];
  const by =
    latest && latest.start_ts > deployedAt && wentBack(latest)
      ? latest
      : ended.find((u) => u.start_ts <= deployedAt && (u.end_ts ?? Infinity) >= deployedAt);
  if (!by) return undefined;
  if (!by.success) return wentBack(by) ? { how: 'auto', run: by } : undefined;
  return by.operation === 'RollbackApp' ? { how: 'hand', run: by } : undefined;
}

/** a deploy of the history, as far as this reads it */
export interface Release {
  image?: string;
  images?: Record<string, string>;
  services?: { service_name: string; image: string }[];
  files?: File[];
  environment?: string;
}

/** a digest is 64 characters: its first twelve tell two images apart */
const shortDigest = (image: string) => image.replace(/@sha256:([0-9a-f]{12})[0-9a-f]+$/, '@$1');

/** the images a release ran, each once: what a CI handed it for a service over what its file says */
export function releaseImages(r: Release): string[] {
  const own = (r.services ?? []).map((s) => r.images?.[s.service_name] ?? s.image);
  const all = own.length ? own : [...Object.values(r.images ?? {}), r.image ?? ''];
  return [...new Set(all.filter(Boolean).map(shortDigest))];
}

/** how a release's file and variables stand against the one that runs now */
export function releaseDiffers(r: Release, now: Release): 'same' | 'variables' | 'file' {
  const files = (x: Release) => JSON.stringify((x.files ?? []).map((f) => [f.path, text(f.contents)]));
  if (files(r) !== files(now)) return 'file';
  return text(r.environment) === text(now.environment) ? 'same' : 'variables';
}

/**
 * Why Start is not possible for the state the app is in: it has no containers yet (`deploy`), or they are not stopped
 * (`running`). Containers a first deploy left behind when it failed can be started like any other.
 */
export function startBlocked(
  state: string | undefined,
  info: { containers?: number; last_deployed_at?: number },
): 'deploy' | 'running' | undefined {
  if (state === 'Stopped' || state === 'Created') return undefined;
  return state === 'Down' || (!info.last_deployed_at && !info.containers) ? 'deploy' : 'running';
}
