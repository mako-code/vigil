import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { startCore } from './helpers.ts';

const repo = 'example/demo';
const file = 'services:\n  api:\n    image: registry.example.invalid/example/api:stable\n';
const github = createServer((req, res) => {
  if (req.url === '/repos/' + repo) {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id: 12, full_name: repo, owner: { id: 34 } }));
  } else if (req.url === '/repos/' + repo + '/contents/deploy/demo%20app.yml?ref=release%2Fstable') res.end(file);
  else res.writeHead(404).end();
});
github.listen(0, '127.0.0.1');
await once(github, 'listening');
after(() => github.close());
const address = github.address();
assert.ok(address && typeof address === 'object');
const v = await startCore({ env: { VIGIL_GITHUB_API_URL: 'http://127.0.0.1:' + address.port } });
after(() => v.stop());

test('a repository lookup and Compose preview use the selected branch and exact file path', async () => {
  assert.deepEqual(await v.read('ResolveCiRepository', { issuer: 'github', repository: repo }), {
    repository: repo,
    repository_id: '12',
    owner_id: '34',
    via: 'api',
  });
  const result = await v.read('ReadGitFile', { repo, path: 'deploy/demo app.yml', branch: 'release/stable' });
  assert.equal(result.contents, file);
  const summary = await v.read('ParseCompose', result);
  assert.equal(summary.services[0].image, 'registry.example.invalid/example/api:stable');
});

test('Compose preview distinguishes service variables, named volumes and a broken document', async () => {
  const contents =
    'services:\n  api:\n    image: registry.example.invalid/example/api:${APP_TAG:-stable}\n    volumes: [store:/data]\nvolumes:\n  store: {}\n';
  const summary = await v.read('ParseCompose', { contents });
  assert.equal(summary.services[0].name, 'api');
  assert.deepEqual(summary.named_volumes, ['store']);
  assert.deepEqual(summary.variables, [{ name: 'APP_TAG', default: 'stable', required: false, used_in: ['api'] }]);
  assert.ok((await v.read('ParseCompose', { contents: 'services: [' })).error);
});

test('the schedule editor shows UTC occurrences, limits the preview and explains invalid input', async () => {
  const schedule = { schedule: '15 9 * * *', format: 'Cron', timezone: 'UTC' };
  const preview = await v.read('PreviewSchedule', { ...schedule, n: 50 });
  assert.equal(preview.cron, '0 15 9 * * *');
  assert.equal(preview.timezone, 'UTC');
  assert.equal(preview.runs.length, 10);
  assert.ok(preview.runs.every((ts: number) => new Date(ts).toISOString().endsWith('T09:15:00.000Z')));
  assert.equal(preview.runs[1] - preview.runs[0], 86400000);
  const english = await v.read('PreviewSchedule', { schedule: 'every day at 09:15', timezone: 'UTC', n: 1 });
  assert.equal(english.runs.length, 1);
  assert.match(new Date(english.runs[0]).toISOString(), /T09:15:00\.000Z$/);
  const bad = await v.read('PreviewSchedule', { ...schedule, schedule: 'not a cron expression' });
  assert.deepEqual(bad.runs, []);
  assert.ok(bad.error);
});

test('a standalone wait returns a run with its duration in the log', async () => {
  const run = await v.run('Sleep', { duration_ms: 10 });
  assert.ok(run.success, v.logsOf(run));
  assert.equal(run.operation, 'Sleep');
  assert.equal(run.logs[0].stage, 'Sleep');
  assert.match(run.logs[0].stdout, /^Waited /);
});

test('Activity follows a workflow run, clears its running state and records the last visit', async () => {
  const workflow = await v.write('CreateWorkflow', {
    name: 'preview-activity',
    config: { steps: [{ kind: 'call', name: 'Wait', call: 'Sleep', params: { duration_ms: 1500 } }] },
  });
  const params = { target: { type: 'Workflow', id: workflow.id } };
  const started = await v.execute('RunWorkflow', { workflow: workflow.id });
  assert.deepEqual(await v.read('ListRunning', params), [{ operation: 'RunWorkflow', run_id: started.id }]);
  assert.ok((await v.waitUpdate(started.id)).success);
  assert.deepEqual(await v.read('ListRunning', params), []);
  const seen = await v.write('SetLastSeenActivity');
  assert.equal(seen.ok, true);
  const unseen = await v.read('GetUnseenActivityCount');
  assert.equal(unseen.last_activity_view, seen.last_activity_view);
  assert.equal(unseen.count, 0);
  assert.ok(unseen.as_of >= seen.last_activity_view);
  assert.ok(unseen.cap > 0);
  assert.deepEqual(await v.read('ListRolesOfUserTarget', { user_target: { type: 'User', id: 'admin' } }), []);
});

test('server history returns the readings that fit the requested range and limit', async () => {
  const agent = await v.read('GetAgentInformation', { server: 'local' });
  assert.ok(agent.connected);
  assert.equal(agent.kind, 'local');
  const upgrade = await v.read('GetAgentUpgrade', { server: 'local' });
  assert.equal(upgrade.how.kind, 'embedded');
  assert.equal(upgrade.may, true);
  const rows = await v.read('GetServerStatsHistory', { server: 'local', points: 1 });
  assert.equal(rows.length, 1);
  assert.equal(typeof rows[0].cpu_perc, 'number');
  assert.ok(rows[0].ts && rows[0].mem_total_gb > 0);
  assert.deepEqual(await v.read('GetServerStatsHistory', { server: 'local', since: Date.now() + 60000 }), []);
});
