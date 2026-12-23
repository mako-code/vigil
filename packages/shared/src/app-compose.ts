/**
 * An image app's compose: the one service the New app form (or an adopted container) describes, written as a compose
 * file Vigil deploys like any other. Pure, so Core writes it at every deploy and the web shows it ("Edit as compose"
 * turns the app into one whose compose is written in Vigil, starting from this text).
 *
 * - ports, volumes and labels are a line each; a named volume keeps its own name (`pgdata:/data` is the volume
 *   `pgdata`, as `docker run -v` names it, never `<project>_pgdata`), so an adopted container keeps its data;
 * - networks are names made outside the app (external); `host`, `none` or `bridge` alone is the network mode (`bridge`:
 *   Docker's default bridge, as `docker run` joins it, so no network of the app's own is made);
 * - the app's environment reaches the container through its env file (`env_file`), the file Vigil writes it to;
 * - on a swarm there is no container name, and the restart mode is the swarm's restart policy;
 * - what the form says is meant as written (as `docker run` takes it): a `$` is written `$$`, so compose leaves it to
 *   the container (`${{ secrets.NAME }}` is Core's, filled in before compose reads the file);
 * - its memory and CPU limits go under `deploy.resources.limits` (compose applies them to the container, a swarm to
 *   each task); its healthcheck command runs with the container's shell (`CMD-SHELL`), as `--health-cmd` does.
 */
import { Document, isMap, isScalar } from 'yaml';
import type { AppService } from './resources.ts';
import { lines, replaceSecretRefs, secretRef } from './text.ts';

/** host:container lines (also `- 8080:80` and quoted), comments dropped */
export const specLines = (t: string) =>
  lines(t)
    .map((l) => l.replace(/^-\s+/, '').replace(/^(["'])(.*)\1$/, '$2'))
    .filter(Boolean);

/** The named volume a `volume:path` line mounts, if it names one (not a host path). */
export function namedVolume(line: string): string | undefined {
  const src = line.split(':')[0] ?? '';
  if (!src || line.indexOf(':') < 0) return undefined;
  if (src.startsWith('/') || src.startsWith('.') || src.startsWith('~') || src.includes('$')) return undefined;
  return /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(src) ? src : undefined;
}

const SWARM_RESTART: Record<AppService['restart'], string> = {
  no: 'none',
  'on-failure': 'on-failure',
  always: 'any',
  'unless-stopped': 'any',
};

export interface ImageComposeOptions {
  /** the image to run (the service's own, or its Build's at the version deployed) */
  image: string;
  /** deployed with `docker stack deploy` */
  swarm?: boolean;
  /** the app's env file, when its environment holds anything */
  env_file?: string;
}

/** `$` as compose writes a literal one; a reference stays one, in the spelling no quoting of this file breaks */
const lit = (t: string) => {
  const refs: string[] = [];
  const parts = replaceSecretRefs(t, (name) => `\0${refs.push(secretRef(name))}\0`).split('\0');
  return parts.map((p, i) => (i % 2 ? refs[Number(p) - 1]! : p.replace(/\$/g, '$$$$'))).join('');
};

/** The compose text of an image app's one service. */
export function imageAppCompose(svc: AppService, o: ImageComposeOptions): string {
  const s: Record<string, unknown> = { image: o.image };
  if (svc.container_name && !o.swarm) s.container_name = svc.container_name;
  if (svc.command.trim()) s.command = lit(svc.command.trim());
  const ports = specLines(svc.ports);
  if (ports.length) s.ports = ports.map(lit);
  const volumes = specLines(svc.volumes);
  if (volumes.length) s.volumes = volumes.map(lit);
  if (o.env_file) s.env_file = [o.env_file];
  const labels = Object.fromEntries(
    specLines(svc.labels)
      .map((l) => {
        const i = l.indexOf('=');
        return i > 0
          ? [
              l.slice(0, i).trim(),
              lit(
                l
                  .slice(i + 1)
                  .trim()
                  .replace(/^(["'])(.*)\1$/, '$2'),
              ),
            ]
          : [l.trim(), ''];
      })
      .filter(([k]) => k),
  );
  const nets = specLines(svc.networks);
  const mode = nets.length === 1 && ['host', 'none', 'bridge'].includes(nets[0]!) && !o.swarm ? nets[0] : undefined;
  const external = nets.filter((n) => !['host', 'none', 'bridge', 'default'].includes(n));
  if (mode) s.network_mode = mode;
  else if (external.length) s.networks = external;
  if (svc.stop_signal !== 'SIGTERM') s.stop_signal = svc.stop_signal;
  if (svc.stop_timeout_s !== 10) s.stop_grace_period = `${svc.stop_timeout_s}s`;
  const hc = svc.healthcheck;
  if (hc?.command?.trim())
    s.healthcheck = {
      test: ['CMD-SHELL', lit(hc.command.trim())],
      interval: `${hc.interval_s}s`,
      timeout: `${hc.timeout_s}s`,
      retries: hc.retries,
      start_period: `${hc.start_period_s}s`,
    };
  const deploy: Record<string, unknown> = {};
  // limits under deploy.resources: compose applies them to the container, and a swarm to each task
  const limits: Record<string, string> = {};
  if (svc.cpus) limits.cpus = String(svc.cpus);
  if (svc.memory_mb) limits.memory = `${svc.memory_mb}m`;
  if (Object.keys(limits).length) deploy.resources = { limits };
  if (o.swarm) {
    deploy.replicas = svc.replicas;
    deploy.restart_policy = { condition: SWARM_RESTART[svc.restart] };
    if (Object.keys(labels).length) deploy.labels = labels;
  } else {
    s.restart = svc.restart;
    if (svc.replicas !== 1) deploy.replicas = svc.replicas;
  }
  if (Object.keys(labels).length) s.labels = labels;
  if (Object.keys(deploy).length) s.deploy = deploy;
  const doc: Record<string, unknown> = { services: { [svc.name || 'app']: s } };
  const named = [...new Set(volumes.map(namedVolume).filter((x): x is string => !!x))];
  if (named.length) doc.volumes = Object.fromEntries(named.map((n) => [n, { name: n }]));
  if (!mode && external.length) doc.networks = Object.fromEntries(external.map((n) => [n, { external: true }]));
  const out = new Document(doc);
  // every label in quotes: compose reads a bare date, 1_000 or 0b11 as a value of its own and gives the container that
  for (const at of [['labels'], ['deploy', 'labels']]) {
    const m = out.getIn(['services', svc.name || 'app', ...at], true);
    if (isMap(m)) for (const it of m.items) if (isScalar(it.value)) it.value.type = 'QUOTE_DOUBLE';
  }
  return out.toString({ lineWidth: 0 });
}
