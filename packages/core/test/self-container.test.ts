/**
 * Core's own container on its own host: the embedded agent marks the container it runs in (agent/internal/self) and
 * ListAllContainers says it is Vigil's Core (`vigil: 'core'`), only to someone who may read that server. Core runs on
 * this machine, so VIGIL_SELF_CONTAINER names the container that plays it (on the owner's host its mounts say it).
 * A real Core on the sandboxed dind; its two containers are its own (vigil-test-self-*), removed after.
 *
 *   node --test packages/core/test/self-container.test.ts
 */
import { DIND as DOCKER_HOST } from './dind.ts';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { startCore, type Vigil } from './helpers.ts';

const docker = (...a: string[]) =>
  execFileSync('docker', a, { env: { ...process.env, DOCKER_HOST }, stdio: 'pipe' })
    .toString()
    .trim();
const ME = `vigil-test-self-${process.pid}`;
const OTHER = `vigil-test-self-other-${process.pid}`;
let v: Vigil;

before(async () => {
  for (const n of [ME, OTHER]) {
    try {
      docker('rm', '-f', n);
    } catch {}
    docker('run', '-d', '--name', n, '--label', `com.docker.compose.project=${n}`, 'busybox:1.37', 'sleep', '600');
  }
  v = await startCore({ port: 9646, env: { VIGIL_SELF_CONTAINER: ME } });
});

after(async () => {
  await v?.stop();
  for (const n of [ME, OTHER])
    try {
      docker('rm', '-f', n);
    } catch {}
});

const mine = async (read: (n: string, p?: object) => Promise<any>) => {
  for (let i = 0; i < 40; i++) {
    const all = (await read('ListAllContainers', {})) as any[];
    const ours = all.filter((c) => c.name === ME || c.name === OTHER);
    if (ours.length === 2) return ours;
    await new Promise((r) => setTimeout(r, 250));
  }
  return [];
};

test('Core’s own container is Vigil’s Core; the one beside it is not', async () => {
  const ours = await mine(v.read);
  assert.equal(ours.length, 2, 'the monitor never listed the two containers');
  const me = ours.find((c) => c.name === ME)!;
  const other = ours.find((c) => c.name === OTHER)!;
  assert.equal(me.self, true);
  assert.equal(me.vigil, 'core');
  assert.equal(me.owner, undefined, 'nothing of Vigil’s owns Core’s container');
  assert.equal(other.self, undefined);
  assert.equal(other.vigil, undefined);
  // the server's own list carries the mark too
  const local = (await v.read('ListServers')).find((s: any) => s.info?.local || s.config?.local);
  const listed = (await v.read('ListContainers', { server: local.id })) as any[];
  assert.equal(listed.find((c) => c.name === ME)?.self, true);
  assert.equal(listed.find((c) => c.name === OTHER)?.self, undefined);
});

test('someone who may not read the server is told nothing of its containers; given Read, they see Core’s mark', async () => {
  await v.as('sc-eve', 'sc-eve-password');
  const id = (await v.read<any[]>('ListUsers')).find((x) => x.username === 'sc-eve').id;
  await v.write('UpdateUserCreateRights', { user: id, enabled: true });
  const eve = await v.as('sc-eve', 'sc-eve-password');
  assert.equal(((await eve.read('ListAllContainers', {})) as any[]).length, 0);
  const local = (await v.read('ListServers')).find((s: any) => s.info?.local || s.config?.local);
  await assert.rejects(eve.read('ListContainers', { server: local.id }), /403|404/);
  await v.write('GrantOnResource', {
    user_target: { type: 'User', id },
    resource_target: { type: 'Server', id: local.id },
    permission: 'View',
  });
  const seen = await mine(eve.read);
  assert.equal(seen.find((c) => c.name === ME)?.vigil, 'core');
});
