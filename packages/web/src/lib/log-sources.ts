export interface LogSource {
  /** what the line says it came from (a service, or a swarm task: "web.1") */
  source: string;
  /** the app's service the container runs, when the source is not it (a swarm task's): what a search names */
  service?: string;
  /** Compose prefixes search results with the project-relative name, such as web-1. */
  composeName?: string;
  /** the container followed; none for a swarm app's service, followed through its manager */
  container?: string;
  /** 'service': follow the swarm service (every node's tasks) instead of a container on one server; 'sandbox': a
   *  microsandbox sandbox's log (msb logs -f) */
  follow?: 'container' | 'service' | 'sandbox';
  /** the scope the stream is opened in: { app } | { server } | { sandbox } */
  scope: Record<string, string>;
}

/** A search may return the full container name, its Compose prefix, or the displayed source. */
export function logSourceName(sources: LogSource[]) {
  const names = new Map<string, string>();
  for (const { source, container, composeName } of sources) {
    names.set(source, source);
    if (container) names.set(container, source);
    if (composeName) names.set(composeName, source);
  }
  return (name?: string) => (name ? (names.get(name) ?? name) : (sources[0]?.source ?? ''));
}
