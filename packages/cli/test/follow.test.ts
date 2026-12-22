import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { WebSocketServer, type WebSocket } from 'ws';

const cli = fileURLToPath(new URL('../src/main.ts', import.meta.url));
const log = (stdout: string) => ({ stage: 'Wait', command: '', stdout, stderr: '', success: true, start_ts: 1, end_ts: 0 });
const snapshot = (stdout: string, done = false) => ({
  id: 'one',
  operation: 'Sleep',
  status: done ? 'Complete' : 'InProgress',
  success: done,
  logs: [{ ...log(stdout), end_ts: done ? 10 : 0 }],
  start_ts: 1,
  end_ts: done ? 10 : undefined,
});

/** the run's end as Core says it on the socket: its steps, and none of their output */
function ended(socket: WebSocket) {
  const { logs, ...run } = snapshot('', true);
  const steps = logs.map(({ stdout: _out, stderr: _err, ...step }) => ({ ...step, out: 0, err: 0 }));
  socket.send(JSON.stringify({ t: 'event', e: { type: 'run', run, steps } }));
}

async function follow(t: TestContext, read: (n: number, res: ServerResponse, socket: WebSocket) => void, timeout = '4s') {
  const config = await mkdtemp(join(tmpdir(), 'vigil follow '));
  t.after(() => rm(config, { recursive: true, force: true }));
  let calls = 0;
  let socket: WebSocket;
  const server = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url === '/api/v1/Sleep') return res.end(JSON.stringify({ id: 'one' }));
    // a Core that does not describe its calls: the params go to it as they are
    if (req.url === '/openapi.json') return res.writeHead(404).end('{}');
    assert.equal(req.url, '/api/v1/GetRun');
    read(++calls, res, socket);
  });
  const ws = new WebSocketServer({ server, path: '/ws' });
  ws.on('connection', (s) => {
    socket = s;
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    ws.clients.forEach((s) => s.terminate());
    ws.close();
    server.closeAllConnections();
    server.close();
  });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const env = {
    XDG_CONFIG_HOME: config,
    VIGIL_URL: 'http://127.0.0.1:' + address.port,
    VIGIL_API_KEY: 'example',
    VIGIL_API_SECRET: 'example',
    NO_COLOR: '1',
  };
  const out = await promisify(execFile)(
    process.execPath,
    [cli, 'run', 'Sleep', 'duration_ms=1', '--timeout', timeout, '--output', 'json'],
    { env, timeout: 8000 },
  );
  return { calls, text: out.stderr, result: JSON.parse(out.stdout) };
}

test('a normal socket close falls back to HTTP and reports the rest of the same step exactly once', async (t) => {
  const { calls, text, result } = await follow(t, (n, res, socket) => {
    if (n === 1) {
      res.end(JSON.stringify(snapshot('already read\n')));
      socket.close(1000);
    } else res.end(JSON.stringify(snapshot('already read\ncompleted while offline\n', true)));
  });
  assert.equal(result.status, 'success');
  assert.equal(calls, 2);
  assert.equal(text.match(/already read/g)?.length, 1);
  assert.equal(text.match(/completed while offline/g)?.length, 1);
});

test('a run that ends while an older HTTP read is still pending is read once more, for its final output', async (t) => {
  const { calls, text, result } = await follow(t, (n, res, socket) => {
    if (n === 1) {
      ended(socket);
      setTimeout(() => res.end(JSON.stringify(snapshot('older\n'))), 100).unref();
    } else res.end(JSON.stringify(snapshot('older\nfinished\n', true)));
  });
  assert.equal(result.status, 'success');
  assert.equal(calls, 2);
  assert.equal(text.match(/older/g)?.length, 1);
  assert.equal(text.match(/finished/g)?.length, 1);
});

test('overlapping snapshots and live output use per-stage stdout and stderr offsets', async (t) => {
  const { calls, text, result } = await follow(t, (n, res, socket) => {
    const line = '☕ ready ✅\n';
    const middle = 'same step\n';
    const final = [
      { ...log(line + middle), stderr: 'warning\n', end_ts: 3 },
      { ...log('last step\n'), end_ts: 8 },
    ];
    if (n === 2) return void res.end(JSON.stringify({ ...snapshot('', true), logs: final }));
    const send = (stream: string, log_index: number, offset?: number, text?: string) =>
      socket.send(JSON.stringify({ t: 'event', e: { type: 'update_log', id: 'one', stage: 'Wait', stream, log_index, offset, text } }));
    send('stage', 0);
    send('out', 0, 0, line);
    send('err', 0, 0, 'warning\n');
    res.end(JSON.stringify(snapshot(line)));
    send('out', 0, 0, line + middle);
    send('end', 0);
    send('stage', 1);
    ended(socket);
  });
  assert.equal(result.status, 'success');
  assert.equal(calls, 2);
  assert.equal(text.match(/Wait/g)?.length, 2);
  for (const phrase of ['☕ ready ✅', 'same step', 'warning', 'last step']) assert.equal(text.split(phrase).length, 2, phrase);
});

test('the run deadline cancels a pending status request without changing the timeout result', async (t) => {
  let requested = false;
  await assert.rejects(
    follow(
      t,
      (_n, res) => {
        requested = true;
        res.write('{"status":');
      },
      '1s',
    ),
    (error: Error & { code: number; stdout: string; stderr: string }) => {
      assert.equal(error.code, 2);
      assert.equal(JSON.parse(error.stdout).status, 'timeout');
      assert.doesNotMatch(error.stderr, /abort|cannot reach|invalid json/i);
      assert.ok(requested);
      return true;
    },
  );
});
