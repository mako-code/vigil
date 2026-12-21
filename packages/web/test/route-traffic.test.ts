import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { clean, seed } from '../../../e2e/route-sweep-seed.mjs';
import { trackTraffic } from '../../../e2e/route-traffic.mjs';

const origin = 'http://localhost:8460';

test('route fixtures require a prefix before creating or removing resources', async () => {
  for (const action of [seed, clean]) {
    for (const prefix of [undefined, '', '  ']) {
      await assert.rejects(action('invalid', 'admin', '', prefix), /nonempty fixture prefix/);
    }
  }
});

function fixture() {
  const page = Object.assign(new EventEmitter(), { goto: () => {} });
  const traffic = trackTraffic(page, origin, 'dark');
  const request = (path: string) => {
    const req = {
      url: () => new URL(path, origin).href,
      method: () => 'POST',
      failure: () => ({ errorText: reason }),
    };
    let reason: string;
    page.emit('request', req);
    return {
      fail(message: string) {
        reason = message;
        page.emit('requestfailed', req);
      },
      finish(status: number) {
        page.emit('response', { request: () => req, status: () => status });
        page.emit('requestfinished', req);
      },
    };
  };
  return { ...traffic, request };
}

test('a late response belongs to its original view and never keeps the next tab waiting', () => {
  const { begin, request } = fixture();
  const old = begin('server');
  const pending = request('/api/v1/GetServerSystem');
  const next = begin('server-network');
  assert.equal(old.inflight.size, 1);
  assert.equal(next.inflight.size, 0);
  pending.finish(503);
  assert.equal(old.inflight.size, 0);
  assert.deepEqual(old.refused, ['POST GetServerSystem 503']);
  assert.deepEqual(next.refused, []);
});

test('only cancelled requests from an earlier document count as navigation cancellations', () => {
  for (const reason of ['net::ERR_ABORTED', 'cancelled', 'NS_BINDING_ABORTED']) {
    const { begin, navigate, request, navigationCancellations } = fixture();
    const page = begin('containers');
    const stats = request('/api/v1/ListAllContainerStats');
    const active = request('/api/v1/ListServers');
    const failed = request('/api/v1/ListAllContainers');
    begin('container-tab');
    active.fail(reason);
    const next = begin('terminals');
    navigate('/terminals');
    stats.fail(reason);
    failed.fail('connection reset');
    request('/api/v1/ListTerminals').fail(reason);
    assert.deepEqual(navigationCancellations, [{ view: 'containers', theme: 'dark', call: 'POST ListAllContainerStats', reason }]);
    assert.deepEqual(page.refused, [`POST ListServers ${reason}`, 'POST ListAllContainers connection reset']);
    assert.deepEqual(next.refused, [`POST ListTerminals ${reason}`]);
  }
});

test('the sweep stores call names without query strings and ignores unrelated origins', () => {
  const { begin, request } = fixture();
  const view = begin('dashboard');
  request('/api/v1/GetCoreInfo?fixture=one').finish(200);
  request('/auth/info?fixture=two').finish(200);
  request('https://example.invalid/api/v1/ListApps').finish(404);
  assert.deepEqual(view.calls, ['POST GetCoreInfo', 'POST /auth/info']);
  assert.deepEqual(view.refused, []);
});
