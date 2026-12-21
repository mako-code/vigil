import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { createServer, type RequestListener } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const cli = fileURLToPath(new URL('../src/main.ts', import.meta.url));

async function against(t: TestContext, handler: RequestListener) {
  const config = await mkdtemp(join(tmpdir(), 'vigil-cli-test-'));
  t.after(() => rm(config, { recursive: true, force: true }));
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const env = {
    XDG_CONFIG_HOME: config,
    VIGIL_URL: 'http://127.0.0.1:' + address.port,
    VIGIL_API_KEY: 'example',
    VIGIL_API_SECRET: 'example',
  };
  return (...args: string[]) => promisify(execFile)(process.execPath, [cli, ...args], { env, timeout: 15_000 });
}

test('a proxy response reports the call and HTTP status without dumping HTML or JSON parser errors', async (t) => {
  let status = 200;
  const run = await against(t, (_req, res) => {
    res.writeHead(status, { 'content-type': 'text/html' });
    res.end('<html>proxy notice</html>');
  });
  for (status of [200, 502]) {
    await assert.rejects(run('read', 'GetVersion'), (error: Error & { stderr?: string; code?: number }) => {
      assert.equal(error.code, 1);
      assert.match(error.stderr ?? '', new RegExp('GetVersion: HTTP ' + status));
      assert.doesNotMatch(error.stderr ?? '', /notice|SyntaxError|Unexpected token|<html>/);
      return true;
    });
  }
});

test('both output pipes deliver a complete response before the CLI exits', async (t) => {
  const message = 'x'.repeat(220_000) + 'complete';
  const run = await against(t, (req, res) => {
    const held = req.url?.endsWith('/UpdateApp');
    res.writeHead(held ? 202 : 400, { 'content-type': 'application/json' });
    res.end(JSON.stringify(held ? { approval_request: { id: 'one', status: 'pending' }, message } : { error: message }));
  });
  await assert.rejects(run('read', 'GetVersion'), (error: Error & { stderr: string; code: number }) => {
    assert.equal(error.code, 1);
    assert.ok(error.stderr.includes(message));
    return true;
  });
  await assert.rejects(run('write', 'UpdateApp', '--output', 'json'), (error: Error & { stdout: string; code: number }) => {
    assert.equal(error.code, 2);
    const held = JSON.parse(error.stdout);
    assert.equal(held.status, 'waits_for_approval');
    assert.equal(held.message, message);
    return true;
  });
});

test('a missing optional link after a successful deploy cannot turn it into a failed CI job', async (t) => {
  const calls: string[] = [];
  const run = await against(t, (req, res) => {
    const call = req.url!.split('/').at(-1)!;
    if (call === 'ws') return res.writeHead(404).end();
    calls.push(call);
    const replies: Record<string, unknown> = {
      ListApps: [{ id: 'one', name: 'sample' }],
      DeployApp: { id: 'deploy' },
      GetRun: { id: 'deploy', success: true, status: 'Complete', start_ts: 1, end_ts: 2, logs: [] },
    };
    res.writeHead(call in replies ? 200 : 404, { 'content-type': 'application/json' });
    res.end(JSON.stringify(replies[call] ?? { error: 'App no longer available' }));
  });
  const result = await run('app', 'deploy', 'sample', '--output', 'json');
  assert.equal(JSON.parse(result.stdout).status, 'success');
  assert.deepEqual(calls, ['ListApps', 'DeployApp', 'GetRun', 'GetApp']);
});

test('the import and secrets commands also explain non-JSON responses without printing a proxy page', async (t) => {
  const run = await against(t, (_req, res) => {
    res.writeHead(502, { 'content-type': 'text/html' });
    res.end('<html>proxy notice</html>');
  });
  for (const command of [
    ['import', 'folder', '--server', 'example', '--folder', '/sample'],
    ['secrets', 'list'],
  ]) {
    await assert.rejects(run(...command), (error: Error & { code: number; stderr: string }) => {
      assert.equal(error.code, 1);
      assert.match(error.stderr, /HTTP 502/);
      assert.doesNotMatch(error.stderr, /notice|SyntaxError|Unexpected token|<html>/);
      return true;
    });
  }
});
