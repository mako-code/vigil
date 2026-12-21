import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ContainerInspection, ImageInspection, NetworkInspection, VolumeInspection } from '@vigil/shared';
import { dind, RUN } from './dind.ts';
import { startCore } from './helpers.ts';

test('container controls change the Docker state and remove only the selected container and its own resources', async (t) => {
  const v = await startCore({});
  t.after(() => v.stop());
  const server = 'local';
  const name = `lifecycle-${RUN}-${process.pid}`;
  const network = name + '-net';
  const volume = name + '-vol';
  const image = name + ':1';
  const container = name + '-app';
  const cleanup: string[][] = [];
  t.after(() => {
    for (const args of cleanup.reverse()) {
      try {
        dind(...args);
      } catch {
        // A successful deletion through the API already removed it.
      }
    }
  });
  const run = async (operation: string, params: object) => {
    const u = await v.run(operation, { server, ...params });
    assert.ok(u.success, v.logsOf(u));
  };
  const n = await v.write('CreateNetwork', { server, name: network, driver: 'bridge' });
  assert.ok(n.success);
  cleanup.push(['network', 'rm', network]);
  const bridge = await v.read<NetworkInspection>('InspectNetwork', { server, network });
  assert.equal(bridge.Name, network);
  assert.equal(bridge.Driver, 'bridge');
  const disk = await v.write('CreateVolume', { server, name: volume });
  assert.ok(disk.success);
  cleanup.push(['volume', 'rm', volume]);
  const storage = await v.read<VolumeInspection>('InspectVolume', { server, volume });
  assert.equal(storage.Name, volume);
  assert.equal(storage.Driver, 'local');
  assert.ok(storage.Mountpoint);

  const id = dind(
    'create',
    '--name',
    container,
    '--network',
    network,
    '-v',
    volume + ':/data',
    '--stop-timeout',
    '1',
    'busybox:1.37',
    'sleep',
    '600',
  ).trim();
  cleanup.push(['rm', '-f', id]);
  const imageId = dind('commit', id, image).trim();
  cleanup.push(['image', 'rm', image]);
  const built = await v.read<ImageInspection>('InspectImage', { server, image });
  assert.equal(built.Id, imageId);
  assert.ok(built.RepoTags?.includes(image));
  assert.deepEqual(built.Config?.Cmd, ['sleep', '600']);
  assert.ok((await v.read('ListImageHistory', { server, image })).length > 0);

  const state = () => dind('container', 'inspect', '--format', '{{.State.Status}}', id).trim();
  const started = () => dind('container', 'inspect', '--format', '{{.State.StartedAt}}', id).trim();
  assert.equal(state(), 'created');
  await run('StartContainer', { container });
  assert.equal(state(), 'running');
  const running = await v.read<ContainerInspection>('InspectContainer', { server, container });
  assert.equal(running.Id, id);
  assert.equal(running.State?.Running, true);
  assert.ok(running.NetworkSettings?.Networks?.[network]);
  assert.ok(running.Mounts?.some((mount) => mount.Name === volume));
  const connected = await v.read<NetworkInspection>('InspectNetwork', { server, network });
  assert.equal(connected.Containers?.[id]?.Name, container);
  const counts = await v.read('CountContainers');
  assert.equal(counts.running + counts.stopped + counts.unknown, counts.total);
  assert.ok(counts.unhealthy >= 0 && counts.unhealthy <= counts.total);
  await run('PauseContainer', { container });
  assert.equal(state(), 'paused');
  await run('UnpauseContainer', { container });
  assert.equal(state(), 'running');
  const before = started();
  await run('RestartContainer', { container });
  assert.equal(state(), 'running');
  assert.notEqual(started(), before);
  await run('StopContainer', { container });
  assert.equal(state(), 'exited');
  await run('DestroyContainer', { container });
  assert.equal(dind('container', 'ls', '-aq', '--filter', 'id=' + id).trim(), '');
  await run('DeleteImage', { image });
  await run('DeleteNetwork', { network });
  await run('DeleteVolume', { volume });
  assert.equal(dind('image', 'ls', '-q', image).trim(), '');
  assert.equal(dind('network', 'ls', '-q', '--filter', 'name=' + network).trim(), '');
  assert.equal(dind('volume', 'ls', '-q', '--filter', 'name=' + volume).trim(), '');
  cleanup.length = 0;
  assert.ok(dind('image', 'inspect', '--format', '{{.Id}}', 'busybox:1.37').trim());
});
