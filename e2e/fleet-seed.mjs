#!/usr/bin/env node
// What e2e/fleet.mjs opens, on a running Core over the dind, every name with one prefix (fleet- by default):
// two compose apps (one publishing a port, one with a named volume and a healthcheck), a container no app owns, a
// swarm over the local server with a stack of two services (one with two replicas), a config and a secret on it, and
// a kept terminal session on the server. Idempotent: a second run makes nothing new. `--down` removes all of it, the
// db app's named volume too (DestroyApp keeps an app's volumes: compose down without -v), and every network and volume
// on the dind whose name starts with the prefix.
//   node e2e/fleet-seed.mjs <core> [<prefix>] [--down]
import { dind, SWARM_VERIFY_S } from '../packages/core/test/dind.ts';
import { vigil } from './api.mjs';

const args = process.argv.slice(2).filter((x) => !x.startsWith('--'));
const down = process.argv.includes('--down');
const core = args[0] ?? 'http://127.0.0.1:8484';
const P = args[1] ?? 'fleet-';
if (!P.trim()) throw new Error('Use a nonempty prefix for the fleet fixtures.');
const v = await vigil(core, 'admin', 'vigil-admin-pw');
const quiet = (p) => p.catch((e) => console.log(`  (${String(e.message).slice(0, 160)})`));
const all = async () => (await v.read('ListAllResources')) ?? {};
const find = async (type, name) => ((await all())[type] ?? []).find((r) => r.name === name);
const docker = (...args) => dind(...args).trim();
const servers = await v.read('ListServers');
const server = servers.find((s) => s.config?.local || s.info?.local) ?? servers[0];

const loose = `${P}loose`;
if (down) {
  for (const name of [`${P}web`, `${P}db`, `${P}stack`]) {
    const a = await find('App', name);
    if (!a) continue;
    await quiet(v.run('DestroyApp', { app: a.id }, 120_000));
    await quiet(v.write('DeleteApp', { app: a.id }));
  }
  const sw = await find('Swarm', `${P}swarm`);
  if (sw) {
    for (const [list, remove, key] of [
      ['ListSwarmConfigs', 'RemoveSwarmConfigs', 'configs'],
      ['ListSwarmSecrets', 'RemoveSwarmSecrets', 'secrets'],
    ]) {
      const xs = ((await quiet(v.read(list, { swarm: sw.id }))) ?? []).filter((x) => String(x.name).startsWith(P));
      if (xs.length) await quiet(v.run(remove, { swarm: sw.id, [key]: xs.map((x) => x.name) }, 60_000));
    }
    await quiet(v.write('DeleteSwarm', { swarm: sw.id }));
  }
  for (const t of (await quiet(v.read('ListTerminals', {}))) ?? [])
    if (String(t.name).startsWith(P)) await quiet(v.write('DeleteTerminal', { target: t.target, terminal: t.name }));
  try {
    docker('rm', '-f', loose);
  } catch {}
  for (const n of docker('network', 'ls', '--format', '{{.Name}}').split('\n'))
    if (n.startsWith(P)) await quiet(Promise.resolve().then(() => docker('network', 'rm', n)));
  // the db app's volume (fleet-db_data): DestroyApp leaves an app's volumes, so they are removed here, by the prefix
  for (const vol of docker('volume', 'ls', '--format', '{{.Name}}').split('\n'))
    if (vol.startsWith(P)) await quiet(Promise.resolve().then(() => docker('volume', 'rm', vol)));
  console.log('removed');
  process.exit(0);
}

const app = async (name, config) =>
  (await find('App', name)) ?? (await v.write('CreateApp', { name, config: { server_id: server.id, ...config } }));
const web = await app(`${P}web`, {
  compose: `services:\n  web:\n    image: busybox:1.37\n    command: ["sh", "-c", "i=0; while true; do i=$$((i+1)); echo \\"web tick $$i\\"; sleep 2; done"]\n    ports: ["18484:80"]\n`,
});
const db = await app(`${P}db`, {
  compose: `services:\n  db:\n    image: busybox:1.37\n    command: ["sh", "-c", "echo ready; sleep 36000"]\n    volumes: ["data:/data"]\n    healthcheck:\n      test: ["CMD", "true"]\n      interval: 5s\nvolumes:\n  data: {}\n`,
});
for (const a of [web, db]) if (a.state !== 'Running') await quiet(v.run('DeployApp', { app: a.id }, 180_000));

// a container nothing in Vigil owns
try {
  docker('inspect', loose);
} catch {
  docker('run', '-d', '--name', loose, 'busybox:1.37', 'sh', '-c', 'while true; do echo loose; sleep 5; done');
}

// a swarm over the local server, a stack on it, a config and a secret
const swarm =
  (await find('Swarm', `${P}swarm`)) ??
  (await v.write('CreateSwarm', { name: `${P}swarm`, description: 'The dind as a swarm', config: { server_ids: [server.id] } }));
const stack = await app(`${P}stack`, {
  swarm_id: swarm.id,
  verify_s: SWARM_VERIFY_S,
  compose: `services:\n  api:\n    image: busybox:1.37\n    command: ["sh", "-c", "while true; do echo api up; sleep 3; done"]\n    deploy:\n      replicas: 2\n  worker:\n    image: busybox:1.37\n    command: ["sh", "-c", "while true; do echo working; sleep 4; done"]\n`,
});
if (stack.state !== 'Running') await quiet(v.run('DeployApp', { app: stack.id }, 240_000));
const configs = (await quiet(v.read('ListSwarmConfigs', { swarm: swarm.id }))) ?? [];
if (!configs.some((c) => c.name === `${P}settings`))
  await quiet(v.run('CreateSwarmConfig', { swarm: swarm.id, name: `${P}settings`, data: 'level: info\n' }, 60_000));
const secrets = (await quiet(v.read('ListSwarmSecrets', { swarm: swarm.id }))) ?? [];
if (!secrets.some((c) => c.name === `${P}token`))
  await quiet(v.run('CreateSwarmSecret', { swarm: swarm.id, name: `${P}token`, data: 'not-a-real-token' }, 60_000));

// a kept session on the server
const terms = (await v.read('ListTerminals', {})) ?? [];
if (!terms.some((x) => x.name === `${P}term`))
  await quiet(
    v.write('CreateTerminal', { name: `${P}term`, target: { type: 'Server', params: { server: server.id } }, recreate: 'Never' }),
  );

console.log(JSON.stringify({ server: server.id, web: web.id, db: db.id, swarm: swarm.id, stack: stack.id }));
