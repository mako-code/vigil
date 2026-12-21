import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { VigilClient, VigilError } from '../src/index.ts';

const client = (send: typeof fetch) => new VigilClient({ url: 'https://core.example.test', fetch: send });

test('JSON errors keep Core’s message, status, code and details', async () => {
  const vigil = client(async () =>
    Response.json({ error: 'Choose a name.', code: 'err.name', params: { field: 'name' } }, { status: 400 }),
  );
  await assert.rejects(vigil.read('GetApp', { app: 'demo' }), {
    name: 'VigilError',
    status: 400,
    call: 'GetApp',
    message: 'GetApp: Choose a name.',
    code: 'err.name',
    params: { field: 'name' },
  });
});

test('unexpected replies are errors, never results or copies of a proxy page', async () => {
  for (const [status, body] of [
    [200, '<html>gateway notice</html>'],
    [200, ''],
    [502, '<p>gateway notice</p>'],
    [503, ''],
  ] as const) {
    const vigil = client(async () => new Response(body, { status }));
    await assert.rejects(vigil.read('GetVersion'), (err) => {
      assert.ok(err instanceof VigilError);
      assert.equal(err.status, status);
      assert.match(err.message, new RegExp('GetVersion: .*' + status));
      assert.doesNotMatch(err.message, /gateway notice/);
      return true;
    });
  }
  for (const value of [null, 0, false, 'text']) assert.equal(await client(async () => Response.json(value)).read('Example'), value);
  assert.equal(await client(async () => new Response(null, { status: 204 })).write('Example'), null);
});

test('typed writes and executions report a pending approval without polling a nonexistent run', async () => {
  let calls = 0;
  const held = { approval_request: { id: 'approval-3', status: 'pending' }, message: 'Waiting for approval' };
  const vigil = client(async () => {
    calls++;
    return Response.json(held, { status: 202 });
  });
  const expected = { name: 'VigilApprovalRequired', status: 202, request: held.approval_request };
  await assert.rejects(vigil.executeAndWait('DeployApp', { app: 'demo' }, { timeoutMs: 200 }), expected);
  await assert.rejects(vigil.write('UpdateApp', { app: 'demo', config: {} }), expected);
  assert.deepEqual(await vigil.call('execute', 'DeployApp', { app: 'demo' }), held);
  assert.equal(calls, 3);
});

test('an aborted wait makes no requests, including the initial execution', async () => {
  let calls = 0;
  const vigil = client(async () => {
    calls++;
    return Response.json({ id: 'r1', status: 'Complete' });
  });
  const signal = AbortSignal.abort(new Error('Stopped before the start'));
  await assert.rejects(vigil.waitForRun('r1', { signal }), /Stopped before the start/);
  await assert.rejects(vigil.executeAndWait('DeployApp', { app: 'demo' }, { signal }), /Stopped before the start/);
  await assert.rejects(vigil.executeAndWait('DeployApp', { app: 'demo' }, { timeoutMs: 0 }), { status: 408 });
  await assert.rejects(vigil.waitForRun('r1', { timeoutMs: Number.NaN }), RangeError);
  assert.equal(calls, 0);
});

test('the deadline covers the initial request, in-flight reads and the gap between polls', async () => {
  for (const step of ['submit', 'read', 'delay']) {
    let calls = 0;
    let cancelled = false;
    const vigil = client(async (_url, init) => {
      calls++;
      if (step === 'delay') return Response.json({ id: 'r1', status: 'InProgress' });
      const signal = init?.signal;
      assert.ok(signal, 'fetch must be cancellable');
      return new Promise<Response>((_, reject) => {
        signal.addEventListener(
          'abort',
          () => {
            cancelled = true;
            reject(signal.reason);
          },
          { once: true },
        );
      });
    });
    const options = { timeoutMs: 25 };
    const result = step === 'submit' ? vigil.executeAndWait('DeployApp', { app: 'demo' }, options) : vigil.waitForRun('r1', options);
    await assert.rejects(result, { name: 'VigilError', status: 408 });
    assert.equal(calls, 1);
    assert.equal(cancelled, step !== 'delay');
  }
});

test('progress can cancel the wait and completion releases the caller’s listeners', async () => {
  const controller = new AbortController();
  const { signal } = controller;
  let calls = 0;
  const vigil = client(async () => Response.json({ id: 'r1', status: ++calls === 1 ? 'InProgress' : 'Complete', success: false }));
  const progress: string[] = [];
  const run = await vigil.waitForRun('r1', { signal, onProgress: (u) => progress.push(u.status) });
  assert.equal(run.success, false);
  assert.deepEqual(progress, ['InProgress', 'Complete']);
  assert.deepEqual(getEventListeners(signal, 'abort'), []);
  calls = 0;
  await assert.rejects(
    vigil.waitForRun('r1', { signal, onProgress: () => controller.abort(new Error('Stopped by caller')) }),
    /Stopped by caller/,
  );
  assert.equal(calls, 1);
});

test('named calls use generated results and preserve explicitly typed extensions', async () => {
  const vigil = client(async (url) => {
    const name = String(url).split('/').pop();
    switch (name) {
      case 'GetCoreInfo':
        return Response.json({ agent_image: 'example/image' });
      case 'GetApp':
        return Response.json({ permission: { level: 'View' } });
      case 'ListSandboxes':
        return Response.json([{ type: 'Sandbox', info: { ports: ['127.0.0.1:8000:80'] } }]);
      case 'ListAllResources':
        return Response.json({ App: [{ info: { services: ['web'] } }], Server: [{ can_terminal: false }] });
      case 'ListAllContainers':
        return Response.json([{ server_id: 'server-1' }]);
      default:
        return Response.json({ resource: 'future' });
    }
  });
  const [sandbox] = await vigil.read('ListSandboxes');
  const kind: 'Sandbox' = sandbox.type;
  const ports: string[] = sandbox.info.ports;
  const all = await vigil.read('ListAllResources');
  const services: string[] = all.App[0].info.services;
  const terminal: boolean = all.Server[0].can_terminal;
  assert.deepEqual([kind, ports, services, terminal], ['Sandbox', ['127.0.0.1:8000:80'], ['web'], false]);
  const image: string = (await vigil.read('GetCoreInfo')).agent_image;
  const level: string = (await vigil.read('GetApp', { app: 'demo' })).permission.level;
  const server: string = (await vigil.read('ListAllContainers', { servers: ['server-1'] }))[0].server_id;
  const extension = await vigil.write<{ resource: string }>('FutureCall', {});
  assert.deepEqual([image, level, server, extension.resource], ['example/image', 'View', 'server-1', 'future']);
});

test('a malformed run result stops immediately', async () => {
  const vigil = client(async () => Response.json({}));
  await assert.rejects(vigil.executeAndWait('DeployApp', { app: 'demo' }, { timeoutMs: 100 }), /run ID/);
  await assert.rejects(vigil.waitForRun('r1', { timeoutMs: 100 }), /run status/);
});

test('closing a subscription twice leaves no retry or late events', async (t) => {
  let socket: FakeSocket;
  let closed = 0;
  let received = 0;
  class FakeSocket {
    onmessage?: (message: { data: string }) => void;
    onclose?: (event: { code: number; reason: string }) => void;
    constructor() {
      socket = this;
    }
    close() {
      closed++;
    }
  }
  const vigil = new VigilClient({ url: 'https://core.example.test', WebSocket: FakeSocket as unknown as typeof WebSocket });
  const sub = vigil.subscribe(() => received++);
  socket!.onmessage!({ data: JSON.stringify({ t: 'hello', user: { id: 'u1' }, version: '1' }) });
  await sub.ready;
  const scheduled = t.mock.method(globalThis, 'setTimeout');
  const cleared = t.mock.method(globalThis, 'clearTimeout');
  socket!.onclose!({ code: 1006, reason: 'offline' });
  assert.equal(scheduled.mock.callCount(), 1);
  sub.close();
  sub.close();
  assert.equal(closed, 1);
  assert.equal(cleared.mock.calls[0]?.arguments[0], scheduled.mock.calls[0].result);
  socket!.onmessage!({ data: JSON.stringify({ t: 'event', e: { type: 'containers', server_id: 's1' } }) });
  assert.equal(received, 0);
});

test('an incomplete approval response cannot stand in for a result', async () => {
  for (const approval_request of [undefined, { id: 'a' }, { id: '', status: 'pending' }, { id: 'a', status: 'approved' }]) {
    const vigil = client(async () => Response.json({ approval_request, message: 'Waiting' }, { status: 202 }));
    await assert.rejects(vigil.execute('DeployApp', { app: 'demo' }), { name: 'VigilError', status: 202 });
  }
});
