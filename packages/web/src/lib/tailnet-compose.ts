import { isMap, isSeq, parseDocument } from 'yaml';
import { SECRET_NAME, secretPathProblem, splitSecretRef } from '@vigil/shared/secret-paths';
import { secretRef } from '@vigil/shared/text';

interface Service {
  name: string;
  published: boolean;
  port: string;
}
interface Plan {
  services: Service[];
  error?: 'invalid' | 'configured' | 'unsupported';
}

function inspect(text: string) {
  const doc = parseDocument(text);
  const services = doc.get('services');
  const none: Service[] = [];
  if (doc.errors.length || doc.warnings.length || !isMap(services)) return { doc, services: none, error: 'invalid' as const };
  const volumes = doc.get('volumes');
  const configs = doc.get('configs');
  if (services.has('tailscale') || doc.hasIn(['configs', 'tailscale-serve']) || doc.hasIn(['volumes', 'tailscale-state']))
    return { doc, services: none, error: 'configured' as const };
  if (
    doc.has('include') ||
    doc.has('<<') ||
    services.has('<<') ||
    (doc.has('volumes') && !isMap(volumes)) ||
    (doc.has('configs') && !isMap(configs))
  )
    return { doc, services: none, error: 'unsupported' as const };
  const eligible: Service[] = [];
  for (const { key, value } of services.items) {
    const name = String(key);
    if (
      !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(name) ||
      !isMap(value) ||
      value.anchor ||
      ['network_mode', 'extends', '<<', 'scale', 'profiles'].some((k) => value.has(k)) ||
      value.hasIn(['deploy', 'replicas'])
    )
      continue;
    const ports = value.get('ports');
    const first = isSeq(ports) ? ports.get(0) : undefined;
    const target = isMap(first) ? first.get('target') : first;
    const port = String(target).match(/(?:^|:)([0-9]+)(?:\/tcp)?$/)?.[1] ?? '';
    eligible.push({ name, published: value.has('ports'), port });
  }
  return { doc, services: eligible, error: eligible.length ? undefined : ('unsupported' as const) };
}

export function tailnetPlan(text: string): Plan {
  const { services, error } = inspect(text);
  return { services, error };
}

export function invalidTailnetField(o: { hostname: string; port: string; secret: string }) {
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(o.hostname)) return 'hostname';
  if (!/^[1-9][0-9]{0,4}$/.test(o.port) || Number(o.port) > 65535) return 'port';
  const { path, name } = splitSecretRef(o.secret);
  if (!path || secretPathProblem(path) || !SECRET_NAME.test(name)) return 'secret';
}

export function withTailnet(text: string, o: { service: string; hostname: string; port: string; secret: string }) {
  const { doc, services } = inspect(text);
  if (!services.some((s) => s.name === o.service) || invalidTailnetField(o)) throw new Error('Invalid Tailscale configuration');
  // Serve shares only the selected container's network. Docker Compose consumes the first dollar.
  const serve = {
    TCP: { 443: { HTTPS: true } },
    Web: { '$${TS_CERT_DOMAIN}:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:' + o.port } } } },
  };
  doc.deleteIn(['services', o.service, 'ports']);
  doc.setIn(
    ['services', 'tailscale'],
    doc.createNode({
      image: 'docker.io/tailscale/tailscale:v1.106.4@sha256:f35eb2bb8142b452a8f3bd04b163406200c3a28cb11437b539efdec9bad23a9c',
      restart: 'unless-stopped',
      network_mode: 'service:' + o.service,
      environment: {
        TS_HOSTNAME: o.hostname,
        TS_AUTHKEY: secretRef(o.secret),
        TS_AUTH_ONCE: 'true',
        TS_USERSPACE: 'true',
        TS_STATE_DIR: '/var/lib/tailscale',
        TS_SERVE_CONFIG: '/config/serve.json',
      },
      volumes: ['tailscale-state:/var/lib/tailscale'],
      configs: [{ source: 'tailscale-serve', target: '/config/serve.json' }],
    }),
  );
  doc.setIn(['volumes', 'tailscale-state'], doc.createNode({}));
  doc.setIn(['configs', 'tailscale-serve'], doc.createNode({ content: JSON.stringify(serve, null, 2) + '\n' }));
  return doc.toString({ lineWidth: 0 });
}
