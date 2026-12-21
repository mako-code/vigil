/**
 * A one-off service run (RunAppService) is cancelled like other runs: CancelAppServiceRun ends its run
 * cancelled and the agent takes the one-off container down (compose's client going away left it running). On the
 * dind, with its own compose project (busybox:1.37), taken down after.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { startCore, RUN, type Vigil } from './helpers.ts';
import { DIND } from './dind.ts';

const P = `lv4svc-${RUN}`;
let v: Vigil;
let app = '';
const oneOffs = () => execFileSync('docker', ['-H', DIND, 'ps', '-aq', '--filter', `name=${P}-app-run-`], { encoding: 'utf8' }).trim();

before(async () => {
  v = await startCore({});
  app = (
    await v.write('CreateApp', {
      name: P,
      config: {
        server_id: 'local',
        project_name: P,
        compose: 'services:\n  app:\n    image: busybox:1.37\n    command: ["sleep", "3600"]\n',
      },
    })
  ).id;
});
after(async () => {
  try {
    const ids = oneOffs();
    if (ids) execFileSync('docker', ['-H', DIND, 'rm', '-f', ...ids.split('\n')], { stdio: 'ignore' });
    execFileSync('docker', ['-H', DIND, 'compose', '-p', P, 'down', '--remove-orphans'], { stdio: 'ignore', input: '' });
  } catch {}
  await v?.stop();
});

test('a one-off run that goes on is cancelled, and its container goes with it', async () => {
  // its files are written by a deploy
  const d = await v.run('DeployApp', { app });
  assert.equal(d.success, true, v.logsOf(d));
  const u = await v.execute<{ id: string }>('RunAppService', { app, service: 'app', command: 'echo started; sleep 600' });
  // wait until its container is there
  for (let i = 0; i < 60 && !oneOffs(); i++) await new Promise((r) => setTimeout(r, 500));
  assert.ok(oneOffs(), `the one-off container runs: ${JSON.stringify(await v.read('GetRun', { id: u.id }))}`);
  const c = await v.run('CancelAppServiceRun', { app });
  assert.equal(c.success, true, v.logsOf(c));
  const done = await v.waitUpdate(u.id, 60_000);
  assert.equal(done.cancelled, true, v.logsOf(done));
  for (let i = 0; i < 40 && oneOffs(); i++) await new Promise((r) => setTimeout(r, 500));
  assert.equal(oneOffs(), '', 'the one-off container is gone');
});
