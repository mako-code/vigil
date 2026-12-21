import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from 'yaml';
import { tailnetPlan, withTailnet } from '../src/lib/tailnet-compose.ts';

const original = `# production
services:
  web:
    image: nginx:alpine
    ports: ["8080:80"]
  cache:
    image: redis:7.4
    ports: ["127.0.0.1:6379:6379"]
volumes:
  keep: {}
`;
const opts = { service: 'web', hostname: 'my-app', port: '80', secret: '/prod/MY_APP_KEY' };

test('private HTTPS changes only the chosen service and keeps existing data and comments', () => {
  const plan = tailnetPlan(original);
  assert.deepEqual(plan.services[0], { name: 'web', published: true, port: '80' });
  const result = withTailnet(original, opts);
  assert.match(result, /# production/);
  const { services, configs, volumes } = parse(result);
  assert.deepEqual(services.web, { image: 'nginx:alpine' });
  assert.deepEqual(services.cache, parse(original).services.cache);
  assert.ok(volumes.keep && volumes['tailscale-state']);
  assert.equal(services.tailscale.network_mode, 'service:web');
  assert.equal(services.tailscale.environment.TS_AUTHKEY, "${{ secrets['/prod/MY_APP_KEY'] }}");
  const serve = JSON.parse(configs['tailscale-serve'].content);
  assert.equal(serve.Web['$${TS_CERT_DOMAIN}:443'].Handlers['/'].Proxy, 'http://127.0.0.1:80');
  assert.equal(serve.AllowFunnel, undefined);
  assert.equal(tailnetPlan(result).error, 'configured');
  assert.throws(() => withTailnet(result, opts));
});

test('refuse conflicting, inherited or ambiguous targets and invalid settings', () => {
  for (const value of ['network_mode: host', 'extends: other', 'deploy: {replicas: 2}', '<<: {ports: [80]}']) {
    assert.equal(tailnetPlan('services:\n  web:\n    ' + value).services.length, 0);
  }
  for (const input of ['broken: [', 'services: []', original + 'configs: {tailscale-serve: {}}', original + 'include: [base.yml]'])
    assert.ok(tailnetPlan(input).error);
  for (const patch of [
    { hostname: 'bad.host' },
    { hostname: '-' },
    { port: '0' },
    { port: '65536' },
    { secret: 'tskey-auth-real' },
    { service: 'other' },
  ]) {
    assert.throws(() => withTailnet(original, { ...opts, ...patch }));
  }
});
