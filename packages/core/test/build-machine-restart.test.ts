/**
 * An EC2 instance started for a build never outlives it: Core stopped or killed mid build terminates it, as it stops or
 * when it starts again, also when the launch's answer never came; one EC2 refuses to terminate opens the alert. A real
 * Core against a fake EC2; no Docker.
 *
 *   node --test packages/core/test/build-machine-restart.test.ts
 */
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, beforeEach, test } from 'node:test';
import { startCore, type Vigil } from './helpers.ts';

const seen: { action: string; params: URLSearchParams }[] = [];
let hold = false; // RunInstances launches, and its answer never comes
let refuse = false; // TerminateInstances is refused
let away = false; // EC2 answers nothing but errors
let none = false; // RunInstances launched nothing
let id = '';
let token = '';
const ec2 = createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    const params = new URLSearchParams(body);
    const action = params.get('Action') ?? '';
    seen.push({ action, params });
    if (away) {
      res.statusCode = 503;
      if (action === 'RunInstances') token = params.get('ClientToken') ?? '';
      return res.end('<r/>');
    }
    if (action === 'RunInstances') {
      token = params.get('ClientToken') ?? '';
      if (hold) return;
      return res.end(`<r><instanceId>${id}</instanceId></r>`);
    }
    if (action === 'DescribeInstances') {
      const asked =
        params.get('Filter.1.Name') === 'client-token' ? params.get('Filter.1.Value.1') === token : params.get('InstanceId.1') === id;
      if (!asked || none) return res.end('<r/>');
      return res.end(
        `<r><instanceId>${id}</instanceId><instanceState><code>16</code><name>running</name></instanceState><privateIpAddress>127.0.0.1</privateIpAddress></r>`,
      );
    }
    if (action === 'TerminateInstances' && refuse) {
      res.statusCode = 403;
      return res.end('<r><Code>UnauthorizedOperation</Code><Message>not yours</Message></r>');
    }
    res.end('<r/>');
  });
});
const count = (action: string) => seen.filter((x) => x.action === action).length;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(what: string, f: () => unknown, ms = 15_000) {
  for (const end = Date.now() + ms; !(await f()); await sleep(50)) if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
}

let v: Vigil;
let env: Record<string, string>;
before(async () => {
  await new Promise<void>((r) => ec2.listen(0, '127.0.0.1', r));
  env = {
    VIGIL_LOCAL_AGENT: 'false',
    VIGIL_AWS_EC2_ENDPOINT: `http://127.0.0.1:${(ec2.address() as AddressInfo).port}/`,
    VIGIL_AWS_ACCESS_KEY_ID: 'AKIDTEST',
    VIGIL_AWS_SECRET_ACCESS_KEY: 'test-secret',
  };
  v = await startCore({ keep: true, env });
  // nothing answers at the instance's port: the build waits there
  const machine = { kind: 'aws', region: 'eu-west-1', ami_id: 'ami-1', agent_port: 9, reach_by_public_ip: false };
  await v.write('CreateBuildMachine', { name: 'aws', machine });
  await v.write('CreateBuild', { name: 'b', config: { build_machine: 'aws', dockerfile: 'FROM busybox:1.37\n' } });
});
after(async () => {
  await v?.stop();
  ec2.closeAllConnections();
  ec2.close();
  if (v) rmSync(v.dataDir, { recursive: true, force: true });
});
beforeEach(() => {
  seen.length = 0;
  hold = refuse = away = none = false;
});
async function end(signal: NodeJS.Signals) {
  if (v.proc.exitCode !== null || v.proc.signalCode !== null) return;
  const gone = new Promise((r) => v.proc.once('exit', r));
  v.proc.kill(signal);
  await gone;
}
const start = async () => (v = await startCore({ keep: true, dataDir: v.dataDir, env }));

test('Core stopped mid build terminates the instance as it stops', { timeout: 60_000 }, async () => {
  id = 'i-0stop';
  await v.execute('RunBuild', { build: 'b' });
  await until('the instance to run', () => count('DescribeInstances'));
  await end('SIGTERM');
  assert.equal(seen.at(-1)?.params.get('InstanceId.1'), id);
  assert.equal(count('TerminateInstances'), 1);
  await start();
  await sleep(1500);
  assert.equal(count('TerminateInstances'), 1, 'and not again');
});

test('Core killed mid build terminates the instance when it starts again', { timeout: 60_000 }, async () => {
  id = 'i-0kill';
  await v.execute('RunBuild', { build: 'b' });
  await until('the instance to run', () => count('DescribeInstances'));
  await end('SIGKILL');
  assert.equal(count('TerminateInstances'), 0);
  await start();
  await until('its end', () => count('TerminateInstances'));
  assert.equal(seen.at(-1)?.params.get('InstanceId.1'), id);
});

test('an instance whose launch was never answered is found and terminated', { timeout: 60_000 }, async () => {
  id = 'i-0lost';
  hold = true;
  await v.execute('RunBuild', { build: 'b' });
  await until('the launch', () => count('RunInstances'));
  await end('SIGKILL');
  await start();
  await until('its end', () => count('TerminateInstances'));
  assert.equal(seen.at(-1)?.params.get('InstanceId.1'), id);
});

test('one EC2 will not terminate opens the alert', { timeout: 90_000 }, async () => {
  id = 'i-0stay';
  refuse = true;
  await v.execute('RunBuild', { build: 'b' });
  await until('the instance to run', () => count('DescribeInstances'));
  await end('SIGKILL');
  await start();
  const open = async () => (await v.read<any[]>('ListAlerts', { query: { type: 'BuildMachineLeftRunning', resolved: false } }))[0];
  await until('the alert', open, 40_000);
  assert.equal((await open()).data.instance_id, id);
  assert.match((await open()).body, /eu-west-1/);
});

/** all that is known of an instance whose launch was never answered */
const NAME = 'vigil-build-aws-b';
test(
  'the alert of an instance nobody knew the id of closes once it is found and terminated, or was never launched',
  { timeout: 180_000 },
  async () => {
    const open = async () =>
      (await v.read<any[]>('ListAlerts', { query: { type: 'BuildMachineLeftRunning', resolved: false } })).map((a) => a.data.instance_id);
    const error = async () => (await v.read<any[]>('ListBuildMachines')).find((m) => m.name === 'aws').last_error;
    for (const launched of [true, false]) {
      id = 'i-0late';
      away = true;
      seen.length = 0;
      await v.execute('RunBuild', { build: 'b' });
      await until('the alert', async () => (await open()).includes(NAME), 60_000);
      assert.equal(await error(), `Termination of ${NAME} failed`);
      away = false;
      none = !launched;
      if (!launched) {
        // EC2 lists no instance long after the launch
        const db = new DatabaseSync(join(v.dataDir, 'vigil.db'));
        await end('SIGTERM');
        db.prepare("UPDATE kv SET value = json_set(value, '$.at', 0) WHERE key = ?").run(`build_instance:${token}`);
        db.close();
        await start();
      } else {
        await end('SIGTERM');
        await start();
        await until('its end', () => count('TerminateInstances'));
      }
      await until('the alert’s end', async () => !(await open()).includes(NAME), 30_000);
      assert.equal(await error(), undefined);
    }
  },
);
