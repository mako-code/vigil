/**
 * Two ways a little access once reached further: a one-off command of the caller's own (RunAppService) is a shell in
 * the service's container, so it asks for Terminal; reading a repository for the New flows never contacts the
 * addresses its .gitmodules names. The Docker side is the dind's; git is a loopback host.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { dind } from './dind.ts';
import { gitHost, type GitHost } from './git-http.ts';
import { RUN, startCore, type Vigil } from './helpers.ts';

const P = `oneoff-${RUN}`;
let v: Vigil;
let host: GitHost;
let inside: Server;
let asked = 0;
let app = '';
before(async () => {
  host = await gitHost();
  inside = createServer((_q, s) => (asked++, (s.statusCode = 404), s.end()));
  await new Promise<void>((r) => inside.listen(0, '127.0.0.1', r));
  v = await startCore({ approveSignUps: true });
  const compose = 'services:\n  app:\n    image: busybox:1.37\n    command: ["echo", "its own"]\n';
  app = (await v.write('CreateApp', { name: P, config: { server_id: 'local', project_name: P, compose } })).id;
  assert.ok((await v.run('DeployApp', { app })).id);
});
after(async () => {
  try {
    dind('compose', '-p', P, 'down', '--remove-orphans');
  } catch {}
  await v?.stop();
  await host?.close();
  inside?.close();
});

test('a command of the caller’s own needs Terminal; the service’s own command needs Operate', async () => {
  const eve = await v.as('eve', 'eve-password-1');
  const { id } = (await v.read<any[]>('ListUsers')).find((u) => u.username === 'eve');
  const grant = (specific: string[]) =>
    v.write('GrantOnResource', {
      user_target: { type: 'User', id },
      resource_target: { type: 'App', id: app },
      permission: { level: 'Operate', specific },
    });
  const runs = async () => (await v.read<any[]>('ListActivity', { operation: 'RunAppService' })).length;
  await grant([]);
  await assert.rejects(eve.execute('RunAppService', { app, service: 'app', command: 'env' }), { status: 403 });
  assert.equal(await runs(), 0, 'refused before a run starts');
  const own = await v.waitUpdate((await eve.execute<any>('RunAppService', { app, service: 'app' })).id);
  assert.match(v.logsOf(own), /its own/);
  await grant(['Terminal']);
  const typed = await v.waitUpdate((await eve.execute<any>('RunAppService', { app, service: 'app', command: 'echo typed-$((6*7))' })).id);
  assert.match(v.logsOf(typed), /typed-42/);
});

test('reading a repository contacts no address of its submodules', async () => {
  host.repo('evil/reads', { main: { 'compose.yaml': 'services:\n  web:\n    image: busybox:1.37\n' } });
  const work = mkdtempSync(join(tmpdir(), 'vigil-sub-'));
  const git = (...a: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@vigil.invalid', ...a], { cwd: work, stdio: 'pipe' });
  try {
    git('clone', '-q', join(host.root, 'evil/reads.git'), '.');
    const to = `http://127.0.0.1:${(inside.address() as AddressInfo).port}/secret.git`;
    writeFileSync(join(work, '.gitmodules'), `[submodule "in"]\n\tpath = in\n\turl = ${to}\n`);
    git('add', '.gitmodules');
    git('update-index', '--add', '--cacheinfo', `160000,${'1'.repeat(40)},in`);
    git('commit', '-q', '-m', 'a submodule');
    git('push', '-q', 'origin', 'main');
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  for (let i = 0; i < 2; i++) {
    // the first read clones, the second pulls
    const r = await v.read('InspectGitRepo', { repo: `http://127.0.0.1:${host.port}/evil/reads.git` });
    assert.equal(r.compose_files.length, 1);
  }
  assert.equal(asked, 0, 'the address in .gitmodules was contacted');
});
