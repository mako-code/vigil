/**
 * Adopting a lone container as an image app (AdoptApp { server, container }): its settings become the app's one
 * service, as `docker inspect` says them less what its image says already (environment, labels, command), and the app
 * remembers the container it came from (`adopted_container`). Nothing runs at adoption: the container keeps running
 * as it is. The app's first deploy recreates it under compose (`handOver`): the old one is set aside (renamed and
 * stopped, freeing its name and ports), compose starts the new one, and the old one is removed once the deploy went
 * well, or put back as it was when it did not.
 */
import type { AppService, ContainerInspection, ImageInspection, Log } from '@vigil/shared';
import { RESTART_MODES, STOP_SIGNALS } from '@vigil/shared';
import { agent } from '../agents.ts';

/** An image app's service and environment that recreate a container as it runs now. Pure over the two inspects. */
export function serviceFromInspect(
  inspect: ContainerInspection,
  imageInspect?: ImageInspection,
): { service: Partial<AppService>; environment: string } {
  const cfg = inspect.Config ?? {};
  const host = inspect.HostConfig ?? {};
  const imgEnv = new Set<string>(imageInspect?.Config?.Env ?? []);
  const imgLabels: Record<string, string> = imageInspect?.Config?.Labels ?? {};
  const env = (cfg.Env ?? []).filter((e) => !imgEnv.has(e));
  const labels = Object.entries(cfg.Labels ?? {}).filter(
    ([k, v]) =>
      imgLabels[k] !== v && !k.startsWith('com.docker.compose.') && !k.startsWith('vigil.') && !k.startsWith('org.opencontainers.'),
  );
  const ports: string[] = [];
  for (const [priv, binds] of Object.entries(host.PortBindings ?? {})) {
    const [port, proto] = priv.split('/');
    for (const b of binds ?? []) {
      const ip = b.HostIp && b.HostIp !== '0.0.0.0' && b.HostIp !== '::' ? `${b.HostIp}:` : '';
      ports.push(`${ip}${b.HostPort || ''}:${port}${proto && proto !== 'tcp' ? `/${proto}` : ''}`);
    }
  }
  const volumes = [...(host.Binds ?? [])];
  for (const m of inspect.Mounts ?? []) {
    // a named volume keeps its name; an anonymous one (a 64-hex name) is the old container's only
    if (m.Type === 'volume' && m.Name && !volumes.some((v) => v.split(':')[1] === m.Destination) && !/^[0-9a-f]{64}$/.test(m.Name))
      volumes.push(`${m.Name}:${m.Destination}${m.RW ? '' : ':ro'}`);
  }
  const imgCmd = JSON.stringify(imageInspect?.Config?.Cmd ?? null);
  const cmd =
    JSON.stringify(cfg.Cmd ?? null) !== imgCmd
      ? (cfg.Cmd ?? []).map((a) => (/[\s"']/.test(a) ? `"${a.replace(/(["\\])/g, '\\$1')}"` : a)).join(' ')
      : '';
  const mode = host.NetworkMode || 'bridge';
  const named = Object.keys(inspect.NetworkSettings?.Networks ?? {}).filter((n) => !['bridge', 'host', 'none'].includes(n));
  const networks = ['host', 'none'].includes(mode)
    ? [mode]
    : named.length
      ? named
      : mode === 'default' || mode === 'bridge'
        ? ['bridge']
        : [mode];
  const name = inspect.Name.replace(/^\//, '');
  return {
    service: {
      image: cfg.Image ?? '',
      container_name: name,
      ports: ports.join('\n'),
      volumes: volumes.join('\n'),
      networks: networks.join('\n'),
      restart: RESTART_MODES.find((mode) => mode === host.RestartPolicy?.Name) ?? 'no',
      command: cmd,
      labels: labels.map(([k, v]) => `${k}=${v}`).join('\n'),
      stop_signal: STOP_SIGNALS.find((signal) => signal === cfg.StopSignal) ?? 'SIGTERM',
      stop_timeout_s: typeof cfg.StopTimeout === 'number' ? cfg.StopTimeout : 10,
    },
    environment: env.join('\n'),
  };
}

const note = (stage: string, text: string, success = true): Log => ({
  stage,
  command: '',
  stdout: success ? text : '',
  stderr: success ? '' : text,
  success,
  start_ts: Date.now(),
  end_ts: Date.now(),
});

/**
 * Why a container is not one an app takes over at its first deploy. A container compose or a swarm made
 * is its project's (or its service's): setting it aside would stop and remove a part of something else. AdoptApp
 * refuses those when a person names one; the same is asked wherever the name came from somewhere else (an import).
 */
export function takeOverRefusal(inspect: ContainerInspection): string | undefined {
  const labels = inspect.Config?.Labels ?? {};
  if (labels['com.docker.compose.project']) return `it is part of the compose project ${labels['com.docker.compose.project']}`;
  if (labels['com.docker.swarm.service.name']) return 'it is a task of a swarm service';
  return undefined;
}

/**
 * The first deploy of an app adopted from a container: the container (by its id) is set aside before `deploy` runs and
 * removed after it went well; when it did not, compose's new container goes and the old one comes back as it was.
 * `push` writes a step into the run. Returns what `deploy` returned (undefined when it could not be set aside).
 */
export async function handOver<T>(
  server: string,
  adopted: string,
  project: string,
  deploy: () => Promise<T>,
  ok: () => boolean,
  push: (l: Log) => void,
  refused?: () => void,
): Promise<T | undefined> {
  const a = agent(server);
  let inspect: ContainerInspection;
  try {
    inspect = await a.call('docker.container.inspect', { name: adopted }, { timeout: 30_000 });
  } catch {
    push(note('Adopted container', 'The container it was adopted from is gone: compose starts the app as new.'));
    return deploy();
  }
  const name = String(inspect?.Name ?? '').replace(/^\//, '');
  // whatever named it (an import remembers a name while its server is away), never a container that is
  // part of a compose project or a swarm; nothing is deployed, and the app forgets it
  const why = takeOverRefusal(inspect);
  if (why) {
    refused?.();
    push(
      note(
        'Adopted container',
        `The container ${name || adopted} is not taken over: ${why}. Nothing was deployed and the container was not touched; the app no longer waits for it, so the next deploy starts a container of its own (give the service another container name if this one is taken).`,
        false,
      ),
    );
    return undefined;
  }
  // by its id from here on: after the rename its old name is free, and compose gives it to the new container
  const container = String(inspect?.Id || adopted);
  const aside = `${name}-vigil-adopted`;
  const running = !!inspect?.State?.Running;
  const timeout: number = typeof inspect?.Config?.StopTimeout === 'number' ? inspect.Config.StopTimeout : 10;
  const set = await a.call('docker.container.rename', { name: container, to: aside }, { timeout: 30_000 });
  push(set);
  // still under its name: compose could not take it, so nothing is deployed
  if (!set.success) return undefined;
  if (running)
    push(await a.call('docker.container.action', { name: container, action: 'stop', time: timeout }, { timeout: (timeout + 30) * 1000 }));
  const out = await deploy();
  if (ok()) {
    push(await a.call('docker.container.action', { name: container, action: 'remove' }, { timeout: 60_000 }));
    push(note('Adopted container', `${name} now runs under compose; the container it was adopted from is removed.`));
    return out;
  }
  // put it back: compose's container (if it made one under that name: only one of this app's project) goes, and the
  // old one takes its name again
  const now = await a.call('docker.container.inspect', { name }, { timeout: 30_000 }).catch(() => undefined);
  // no container of that name: nothing to put back
  if (now && now.Id !== inspect.Id && now.Config?.Labels?.['com.docker.compose.project'] === project)
    await a.call('docker.container.action', { name: now.Id, action: 'remove' }, { timeout: 60_000 }).catch(() => undefined);
  push(await a.call('docker.container.rename', { name: container, to: name }, { timeout: 30_000 }));
  if (running) push(await a.call('docker.container.action', { name: container, action: 'start' }, { timeout: 60_000 }));
  push(note('Adopted container', `The deploy failed: ${name} is back as it was, and the next deploy tries again.`, false));
  return out;
}
