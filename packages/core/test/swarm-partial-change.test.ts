/**
 * A swarm app with several services, one of them changed, with the settings an app has when nobody sets any: the swarm
 * watches the changed one as long as Verify does, and the others have no update of their own.
 *
 *   node --test packages/core/test/swarm-partial-change.test.ts
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { dind, ensureSwarmManager } from './dind.ts';
import { RUN, startCore, type Vigil } from './helpers.ts';

const P = `spc-${RUN}-`;
let v: Vigil;
before(async () => {
  v = await startCore({ env: { VIGIL_RESOURCE_POLL_INTERVAL_S: '3600', VIGIL_CARE_ONLY: P } });
});
after(() => v?.stop());

test('one service of a swarm app changes, or one is added, with the default settings', { timeout: 300_000 }, async (t) => {
  if (!ensureSwarmManager()) return t.skip('dind is not a swarm manager');
  const swarm = await v.write('CreateSwarm', { name: `${P}swarm`, config: { server_ids: ['local'] } });
  // on the host's network: no overlay network of its own to wait for
  const service = (name: string, more = '') =>
    `  ${name}:\n    image: busybox:1.37\n    command: ["sleep", "3600"]\n    stop_grace_period: 0s\n    networks: [none]\n${more}`;
  const file = (...services: string[]) => `services:\n${services.join('')}networks:\n  none:\n    external: true\n    name: host\n`;
  const { id } = await v.write('CreateApp', {
    name: `${P}app`,
    config: { swarm_id: swarm.id, server_id: '', source: 'vigil', compose: file(service('web'), service('db')) },
  });
  try {
    const { config } = await v.read('GetApp', { app: id });
    assert.deepEqual([config.verify_s, config.rollback_on_failure], [20, true], 'the defaults this is about');
    const deploy = async () => {
      const u = await v.run('DeployApp', { app: id });
      assert.ok(u.success, v.logsOf(u));
    };
    await deploy();
    const changed = service('web', '    environment: { Z: "1" }\n');
    await v.write('UpdateApp', { app: id, config: { compose: file(changed, service('db')) } });
    await deploy();
    assert.match(dind('service', 'inspect', '-f', '{{json .Spec.TaskTemplate.ContainerSpec.Env}}', `${P}app_web`), /Z=1/);
    await v.write('UpdateApp', { app: id, config: { compose: file(service('web'), service('db'), service('cache')) } });
    await deploy();
    // one that keeps stopping is still found, beside another's update
    const broken = `  cache:\n    image: busybox:1.37\n    command: ["sh", "-c", "sleep 1; exit 3"]\n    networks: [none]\n`;
    const { id: bad } = await v.write('CreateApp', {
      name: `${P}bad`,
      config: { swarm_id: swarm.id, server_id: '', source: 'vigil', compose: file(service('web')) },
    });
    try {
      const first = await v.run('DeployApp', { app: bad });
      assert.ok(first.success, v.logsOf(first));
      await v.write('UpdateApp', { app: bad, config: { rollback_on_failure: false, compose: file(changed, broken) } });
      const u = await v.run('DeployApp', { app: bad });
      assert.equal(u.success, false, v.logsOf(u));
      assert.match(v.logsOf(u), /_cache/);
    } finally {
      await v.run('DestroyApp', { app: bad }).catch(() => {});
      await v.write('DeleteApp', { app: bad }).catch(() => {});
    }
  } finally {
    await v.run('DestroyApp', { app: id }).catch(() => {});
    await v.write('DeleteApp', { app: id }).catch(() => {});
    await v.write('DeleteSwarm', { swarm: swarm.id }).catch(() => {});
  }
});
