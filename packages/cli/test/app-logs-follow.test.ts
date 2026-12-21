/** `vigil app logs <app> -f` against a stand-in Core: every container followed, and an end that says why. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, type TestContext } from 'node:test';
import { WebSocketServer, type WebSocket } from 'ws';

const cli = fileURLToPath(new URL('../src/main.ts', import.meta.url));
const box = (name: string) => ({ name, state: 'running' });

async function logs(
  t: TestContext,
  services: unknown[],
  stream: (s: WebSocket, req: any) => void,
  o: { args?: string[]; refuse?: boolean } = {},
) {
  const config = await mkdtemp(join(tmpdir(), 'vigil logs '));
  t.after(() => rm(config, { recursive: true, force: true }));
  const server = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(req.url === '/api/v1/ListApps' ? [{ id: 'a1', name: 'web', info: {} }] : services));
  });
  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    if (o.refuse) return void socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n');
    wss.handleUpgrade(req, socket, head, (s) => s.on('message', (raw) => stream(s, JSON.parse(String(raw)))));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    wss.clients.forEach((s) => s.terminate());
    server.closeAllConnections();
    server.close();
  });
  const { port } = server.address() as { port: number };
  const p = spawn(process.execPath, [cli, 'app', 'logs', 'web', '-f', ...(o.args ?? [])], {
    env: { XDG_CONFIG_HOME: config, VIGIL_URL: `http://127.0.0.1:${port}`, VIGIL_API_KEY: 'k', VIGIL_API_SECRET: 's', NO_COLOR: '1' },
    timeout: 6000,
  });
  let out = '';
  let err = '';
  p.stdout.on('data', (d) => (out += d));
  p.stderr.on('data', (d) => (err += d));
  const [code, signal] = await once(p, 'close');
  assert.equal(signal, null, `it never ended:\n${out}${err}`);
  return { code, out, err };
}

test('every replica of a service is followed, from as many lines as -n says; it ends when they all have', async (t) => {
  const tails = new Set<number>();
  const r = await logs(
    t,
    [
      { service: 'app', container: box('web-app-1'), additional_containers: [box('web-app-2')] },
      { service: 'db', container: box('web-db-1') },
    ],
    (s, req) => {
      tails.add(req.params.tail);
      s.send(JSON.stringify({ t: 'data', id: req.id, d: { text: `line of ${req.params.container}` } }));
      s.send(JSON.stringify({ t: 'end', id: req.id }));
    },
    { args: ['-n', '7'] },
  );
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(r.out.trim().split('\n').sort(), [
    'db | line of web-db-1',
    'web-app-1 | line of web-app-1',
    'web-app-2 | line of web-app-2',
  ]);
  assert.deepEqual([...tails], [7]);
});

test('an app with no container says so', async (t) => {
  const r = await logs(t, [{ service: 'app', container: null }], () => {});
  assert.equal(r.code, 1);
  assert.match(r.err, /web has no containers to follow/);
});

test('a socket Core refuses, or closes, is said in one line and fails', async (t) => {
  const services = [{ service: 'app', container: box('web-app-1') }];
  const refused = await logs(t, services, () => {}, { refuse: true });
  assert.equal(refused.code, 1);
  assert.match(refused.err, /Cannot follow the logs/);
  assert.doesNotMatch(refused.err, /\n\s+at /, 'no stack trace');
  const closed = await logs(t, services, (s) => s.close(4401, 'signed out'));
  assert.equal(closed.code, 1);
  assert.match(closed.err, /signed out/);
});
