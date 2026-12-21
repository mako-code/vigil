import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { DIND, dind, RUN } from './dind.ts';
import { startCore } from './helpers.ts';

const host = process.env.VIGIL_TEST_EMPTY_DOCKER_HOST;

test(
  'a separate empty Docker sandbox can start and leave a swarm, control all containers and prune unused resources',
  {
    skip: host === undefined && 'Set VIGIL_TEST_EMPTY_DOCKER_HOST to a second, disposable Docker daemon.',
  },
  async (t) => {
    assert.ok(host);
    assert.match(host, /^tcp:\/\/127\.0\.0\.1:\d+$/);
    const docker = (...args: string[]) => execFileSync('docker', ['-H', host, ...args], { encoding: 'utf8', timeout: 60000 }).trim();
    const id = docker('info', '--format', '{{.ID}}');
    assert.ok(id);
    assert.notEqual(id, dind('info', '--format', '{{.ID}}').trim());
    assert.ok(JSON.parse(docker('info', '--format', '{{json .Labels}}') || 'null')?.includes('vigil.test=disposable'));
    assert.equal(docker('info', '--format', '{{.Swarm.LocalNodeState}}'), 'inactive');
    assert.equal(docker('container', 'ls', '-aq'), '');
    assert.equal(docker('network', 'ls', '-q', '--filter', 'type=custom'), '');
    assert.equal(docker('volume', 'ls', '-q'), '');
    const image = 'busybox:1.37';
    const images = docker('image', 'ls', '--format', '{{.Repository}}:{{.Tag}}');
    assert.ok(!images || images === image);
    if (!images) {
      const input = execFileSync('docker', ['-H', DIND, 'image', 'save', image], { maxBuffer: 32 * 1024 * 1024 });
      execFileSync('docker', ['-H', host, 'image', 'load'], { input, timeout: 60000 });
    }
    const v = await startCore({ env: { DOCKER_HOST: host } });
    t.after(() => v.stop());
    const server = 'local';
    const run = async (operation: string, extra?: object) => {
      const result = await v.run(operation, { server, ...extra });
      assert.ok(result.success, v.logsOf(result));
    };

    await run('InitSwarm');
    const sw = await v.write('CreateSwarm', { name: 'lifecycle', config: { server_ids: [server] } });
    const status = () => v.read('GetSwarmStatus', { swarm: sw.id, fresh: true });
    assert.equal((await status()).state, 'Healthy');
    await run('LeaveSwarm', { force: true });
    const down = await status();
    assert.equal(down.state, 'Down');
    assert.match(down.err, /not in a swarm/);
    await v.write('DeleteSwarm', { swarm: sw.id });

    for (const suffix of ['a', 'b']) docker('create', '--name', `all-${RUN}-${suffix}`, '--stop-timeout', '1', image, 'sleep', '600');
    const states = () => docker('container', 'ls', '-a', '--format', '{{.State}}').split('\n');
    for (const [operation, state] of [
      ['StartAllContainers', 'running'],
      ['PauseAllContainers', 'paused'],
      ['UnpauseAllContainers', 'running'],
      ['RestartAllContainers', 'running'],
      ['StopAllContainers', 'exited'],
    ] as const) {
      await run(operation);
      assert.deepEqual(states(), [state, state], operation);
    }
    await run('PruneContainers');
    assert.equal(docker('container', 'ls', '-aq'), '');
    docker('volume', 'create');
    assert.ok(docker('volume', 'ls', '-q'));
    await run('PruneVolumes');
    assert.equal(docker('volume', 'ls', '-q'), '');
    docker('network', 'create', `all-${RUN}`);
    await run('PruneNetworks');
    assert.equal(docker('network', 'ls', '-q', '--filter', 'type=custom'), '');
    await run('PruneBuildCache');
    await run('PruneSystem');
    assert.ok(docker('image', 'inspect', '--format', '{{.Id}}', image));
  },
);
