/** The App page's "1 of 2 running": from the services Core lists once they are read, from the list's row before. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { servicesUp } from '../src/pages/app/services-count.ts';

const info = { services: ['web', 'db'], services_running: 2 };

test('before the services are read, the list row says it', () => {
  assert.deepEqual(servicesUp(undefined, info), { up: 2, of: 2 });
  assert.deepEqual(servicesUp(undefined, { services: ['web'], running: 1 }), { up: 1, of: 1 });
  assert.deepEqual(servicesUp(undefined, undefined), { up: 0, of: 0 });
});

test('once read, the rows count: a stopped service is not running, whatever the row still says', () => {
  const rows = [
    { service: 'web', container: { state: 'running' } },
    { service: 'db', container: { state: 'exited' } },
  ];
  assert.deepEqual(servicesUp(rows, info), { up: 1, of: 2 });
});

test('a service with no container yet counts as declared, not running', () => {
  assert.deepEqual(servicesUp([{ service: 'web', container: null }], { services: [] }), { up: 0, of: 1 });
});

test('a service the files leave out but that runs (left untracked) counts as a row Core lists', () => {
  const rows = [
    { service: 'web', container: { state: 'running' } },
    { service: 'sidecar', container: { state: 'running' }, ignored: true },
  ];
  assert.deepEqual(servicesUp(rows, { services: ['web'] }), { up: 2, of: 2 });
});

test('a swarm app keeps the row its swarm gave (its rows carry no containers)', () => {
  const rows = [{ service: 'web', container: null }];
  assert.deepEqual(servicesUp(rows, { services: ['web'], services_running: 1, swarm_id: 'sw1' }), { up: 1, of: 1 });
});

test('an empty list read (nothing declared, nothing running) falls back to the row', () => {
  assert.deepEqual(servicesUp([], { services: ['web'], services_running: 0 }), { up: 0, of: 1 });
});
