import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ContainerListItem } from '@vigil/shared';
import { logSourceName } from '../src/lib/log-sources.ts';
import { appLogSources, composeLogSources, serviceContainers, type AppServices } from '../src/pages/app/service-data.ts';

const container = (name: string, state: ContainerListItem['state'] = 'running'): ContainerListItem => ({
  id: name,
  name,
  state,
  image: 'busybox:1.37',
  image_id: '',
  status: state,
  created: 0,
  ports: [],
  networks: [],
  volumes: [],
  labels: {},
});
const service = { service: 'api', image: 'busybox:1.37', update_available: false, ignored: false };
const services: AppServices = [
  { ...service, container: container('api-1'), additional_containers: [container('api-2'), container('api-3', 'exited')] },
  { ...service, service: 'job', container: null },
  { ...service, service: 'proxy', ignored: true, container: container('proxy-1') },
];

test('the app can follow every local replica or limit the overview to running ones', () => {
  const sources = appLogSources(services, 'a', false, { service: 'api' });
  assert.deepEqual(
    sources.map((x) => x.container),
    ['api-1', 'api-2', 'api-3'],
  );
  assert.ok(sources.every((x) => x.scope.app === 'a' && x.service === 'api'));
  assert.deepEqual(
    sources.map((x) => x.source),
    ['api.1', 'api.2', 'api.3'],
  );
  assert.deepEqual(
    appLogSources(services, 'a', false, { runningOnly: true }).map((x) => x.container),
    ['api-1', 'api-2', 'proxy-1'],
  );
  assert.deepEqual(serviceContainers(services[1]), []);
  assert.equal(serviceContainers(services[2]).length, 1);
});

test('swarm follows the service once through the manager, excluding ignored services', () => {
  const sources = appLogSources(services, 'a', true);
  assert.deepEqual(
    sources.map((x) => x.service),
    ['api', 'job'],
  );
  assert.ok(sources.every((x) => x.follow === 'service' && x.scope.app === 'a' && !x.container));
  assert.deepEqual(appLogSources(services, 'a', true, { service: 'proxy' }), []);
});

test('live, full and project-relative names agree, including services ending in digits', () => {
  const first = container('custom');
  first.labels['com.docker.compose.container-number'] = '3';
  const sources = composeLogSources('a', 'db-2', [first, container('test_db-2_5'), container('extra')]);
  const name = logSourceName(sources);
  assert.deepEqual(
    sources.map((x) => x.source),
    ['db-2.3', 'db-2.5', 'extra'],
  );
  assert.deepEqual(['custom', 'db-2-3', 'db-2.3'].map(name), ['db-2.3', 'db-2.3', 'db-2.3']);
  assert.equal(name('db-2-5'), 'db-2.5');
  assert.equal(name('test_db-2_5'), 'db-2.5');
  assert.equal(name('retired-2'), 'retired-2');
  const single = logSourceName(composeLogSources('a', 'db-2', [first]));
  assert.equal(single('db-2-3'), 'db-2');
  assert.equal(single('db-2'), 'db-2');
});
