/**
 * Reading a compose file without Docker: its services (image, build, ports, volumes, depends_on) and the
 * variables it expects (${NAME}, ${NAME:-default}, ${NAME:?error}), so the deploy wizard can show what an app
 * is and ask only for what it needs.
 */
import { parse } from 'yaml';

export interface ComposeService {
  name: string;
  image?: string;
  build?: boolean;
  ports: string[];
  volumes: string[];
  depends_on: string[];
  healthcheck: boolean;
}

export interface ComposeVariable {
  name: string;
  default?: string;
  required: boolean;
  /** the services that use it */
  used_in: string[];
}

export interface ComposeSummary {
  services: ComposeService[];
  variables: ComposeVariable[];
  named_volumes: string[];
  networks: string[];
  error?: string;
}

/** `$$` is compose's escaped dollar (a literal `$` for the container): matched first, so `$$NAME` and `$${NAME}` are no variable */
const VAR = /\$\$|\$\{([A-Za-z_][A-Za-z0-9_]*)(?:(:?[-?+])([^}]*))?\}|\$([A-Za-z_][A-Za-z0-9_]*)/g;

export function readCompose(text: string): ComposeSummary {
  const out: ComposeSummary = { services: [], variables: [], named_volumes: [], networks: [] };
  let doc: any;
  try {
    doc = parse(text, { strict: false, uniqueKeys: false });
  } catch (e) {
    out.error = (e as Error).message.split('\n')[0];
    return out;
  }
  if (!doc || typeof doc !== 'object') {
    out.error = 'The file is empty or not a compose file';
    return out;
  }
  const services = doc.services && typeof doc.services === 'object' ? doc.services : {};
  const vars = new Map<string, ComposeVariable>();
  const scan = (value: unknown, service: string) => {
    const s = typeof value === 'string' ? value : JSON.stringify(value ?? '');
    for (const m of s.matchAll(VAR)) {
      if (m[0] === '$$') continue;
      const name = m[1] ?? m[4];
      if (!name) continue;
      const v = vars.get(name) ?? { name, required: false, used_in: [] };
      if (m[2]?.endsWith('-') && m[3] !== undefined && v.default === undefined) v.default = m[3];
      if (m[2]?.endsWith('?')) v.required = true;
      if (!m[2]) v.required = v.default === undefined;
      if (!v.used_in.includes(service)) v.used_in.push(service);
      vars.set(name, v);
    }
  };
  for (const [name, svc] of Object.entries<any>(services)) {
    if (!svc || typeof svc !== 'object') continue;
    const list = (x: unknown) =>
      Array.isArray(x)
        ? x.map((y) => (typeof y === 'string' ? y : y?.published ? `${y.published}:${y.target}` : (y?.source ?? JSON.stringify(y))))
        : [];
    out.services.push({
      name,
      image: typeof svc.image === 'string' ? svc.image : undefined,
      build: !!svc.build,
      ports: list(svc.ports).map(String),
      volumes: list(svc.volumes).map(String),
      depends_on: Array.isArray(svc.depends_on)
        ? svc.depends_on
        : svc.depends_on && typeof svc.depends_on === 'object'
          ? Object.keys(svc.depends_on)
          : [],
      healthcheck: !!svc.healthcheck,
    });
    scan(svc, name);
  }
  out.variables = [...vars.values()].sort((a, b) => Number(b.required) - Number(a.required) || a.name.localeCompare(b.name));
  out.named_volumes = doc.volumes && typeof doc.volumes === 'object' ? Object.keys(doc.volumes) : [];
  out.networks = doc.networks && typeof doc.networks === 'object' ? Object.keys(doc.networks) : [];
  if (!out.services.length) out.error = 'No services in this file';
  return out;
}

/**
 * The variables that set a published host port in a service's short port syntax: `${PORT:-8000}:80`,
 * `${X_BIND:-127.0.0.1}:${PORT:-8000}:80`, `${DNS_PORT}:53/udp`. A literal host port, a range, or a port with no
 * host part names none. The app wizard checks each one's value against what the server already publishes.
 */
export function hostPortVariables(
  services: ComposeService[],
): { name: string; default?: string; protocol: 'tcp' | 'udp'; service: string }[] {
  const out: { name: string; default?: string; protocol: 'tcp' | 'udp'; service: string }[] = [];
  const seen = new Set<string>();
  for (const s of services)
    for (const raw of s.ports) {
      // the ${…} parts are set aside first: their defaults can hold a colon (an address)
      const refs: string[] = [];
      if (raw.includes('\u0000')) continue;
      const mask = (m: string) => `\u0000${refs.push(m) - 1}\u0000`;
      const chunks: string[] = [];
      let cursor = 0;
      for (;;) {
        const start = raw.indexOf('${', cursor);
        if (start < 0) break;
        const end = raw.indexOf('}', start + 2);
        if (end < 0) break;
        chunks.push(raw.slice(cursor, start), mask(raw.slice(start, end + 1)));
        cursor = end + 1;
      }
      chunks.push(raw.slice(cursor));
      const masked = chunks.join('').replace(/\$[A-Za-z_][A-Za-z0-9_]*/g, mask);
      const [spec = '', proto] = masked.split('/');
      const parts = spec.split(':');
      if (parts.length < 2) continue;
      const host = parts[parts.length - 2]!.trim().match(/^\u0000(\d+)\u0000$/);
      if (!host) continue;
      const ref = refs[Number(host[1])]!.match(/^\$\{?([A-Za-z_][A-Za-z0-9_]*)(?::?-([^}]*))?\}?$/);
      if (!ref) continue;
      const protocol = proto?.trim().toLowerCase() === 'udp' ? 'udp' : 'tcp';
      if (seen.has(`${ref[1]}/${protocol}`)) continue;
      seen.add(`${ref[1]}/${protocol}`);
      out.push({ name: ref[1]!, default: ref[2], protocol, service: s.name });
    }
  return out;
}

/** Compose file names Docker looks for, and the ones people name theirs. */
export const COMPOSE_FILE = /(^|\/)((docker-)?compose|app)(\.[\w.-]+)?\.ya?ml$/i;
