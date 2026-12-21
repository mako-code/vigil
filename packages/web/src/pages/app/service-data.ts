import type { ContainerListItem } from '@vigil/shared';
import type { ReadResult } from '../../lib/api';
import type { LogSource } from '../../lib/log-sources';

export type AppServices = ReadResult<'ListAppServices'>;
export type AppService = AppServices[number];

export function serviceContainers(row?: AppService) {
  if (!row?.container) return [];
  return [row.container, ...(row.additional_containers ?? [])];
}

export function composeLogSources(app: string, service: string, containers: ContainerListItem[]): LogSource[] {
  return containers.map(({ name, labels }) => {
    const number = labels['com.docker.compose.container-number'] ?? /[-_](\d+)$/.exec(name)?.[1];
    const replica = number && /^\d+$/.test(number) ? number : undefined;
    return {
      scope: { app },
      service,
      container: name,
      composeName: replica ? `${service}-${replica}` : undefined,
      source: containers.length === 1 ? service : replica ? `${service}.${replica}` : name,
    };
  });
}

/** Compose streams each replica separately. A Swarm manager streams the whole service, including tasks on other nodes. */
export function appLogSources(
  rows: AppServices,
  app: string,
  swarm: boolean,
  options: { service?: string | null; runningOnly?: boolean } = {},
): LogSource[] {
  const sources: LogSource[] = [];
  for (const row of rows) {
    if (options.service && options.service !== row.service) continue;
    if (swarm) {
      if (!row.ignored) sources.push({ source: row.service, service: row.service, scope: { app }, follow: 'service' });
      continue;
    }
    const containers = serviceContainers(row).filter((c) => !options.runningOnly || c.state === 'running');
    sources.push(...composeLogSources(app, row.service, containers));
  }
  return sources;
}
