/**
 * How many of an app's services run, said the same everywhere on its page (the header's chip, the Services tab's
 * head): from the services Core lists for it (ListAppServices: one row per service, with its container) once they are
 * read, and from the list's row (its `info`, which Core keeps for the list) before that. A swarm app's rows carry no
 * containers (its tasks run across the swarm's nodes): its count is the row's, which Core takes from the swarm.
 */

/** a row of ListAppServices, as far as the count reads it */
export interface ServiceRow {
  service: string;
  container?: { state?: string } | null;
  ignored?: boolean;
}

/** what the list's row says about the app's services */
export interface ServicesInfo {
  services?: string[];
  services_running?: number;
  running?: number;
  swarm_id?: string;
}

/** `up` of `of` services run (`of` 0: it declares none yet). */
export function servicesUp(rows: readonly ServiceRow[] | undefined, info: ServicesInfo | undefined): { up: number; of: number } {
  if (rows && rows.length && !info?.swarm_id) {
    const running = new Set(rows.filter((r) => r.container?.state === 'running').map((r) => r.service));
    return { up: running.size, of: rows.length };
  }
  return { up: info?.services_running ?? info?.running ?? 0, of: (info?.services ?? []).length };
}
