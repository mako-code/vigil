/** What of an app runs now against what is saved, and what tells its releases apart (pages/app/release.ts). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { putBackBy, releaseDiffers, releaseImages, savedFileDiffers, startBlocked, type ReleaseRun } from '../src/pages/app/release.ts';
import { containerCrashed, deployCrashed } from '../src/lib/crashed.ts';

const OLD = 'services:\n  web:\n    image: nginx:1.29\n';
const NEW = 'services:\n  web:\n    image: nginx:1.30\n';
const app = (compose: string, deployed: string | undefined, more: object = {}) => ({
  config: { source: 'vigil', compose, ...more },
  info: deployed === undefined ? {} : { last_deployed_at: 1000, deployed_files: [{ path: 'compose.yaml', contents: deployed }] },
});

test('a file saved in Vigil since the last deploy is not what runs; the same file is', () => {
  assert.equal(savedFileDiffers(app(NEW, OLD)), true);
  assert.equal(savedFileDiffers(app(OLD, OLD)), false);
  assert.equal(savedFileDiffers(app(OLD.replace(/\n/g, '\r\n') + '\n', OLD)), false, 'line ends and a last empty line change nothing');
});

test('no hint for an app never deployed, nor for files from git, the host or an image form', () => {
  assert.equal(savedFileDiffers(app(NEW, undefined)), false);
  for (const source of ['git', 'host', 'image']) assert.equal(savedFileDiffers(app(NEW, OLD, { source })), false, source);
  // deployed once, but Core kept no files of it: nothing to compare
  assert.equal(savedFileDiffers({ config: { source: 'vigil', compose: NEW }, info: { last_deployed_at: 1, deployed_files: [] } }), false);
});

const run = (r: Partial<ReleaseRun>): ReleaseRun => ({
  operation: 'DeployApp',
  status: 'Complete',
  success: true,
  start_ts: 0,
  end_ts: 0,
  ...r,
});
const back = (ok: boolean, by = 'core') => JSON.stringify({ rolled_back: { ok, by, to: 'the deploy before' } });

test('a deploy that failed and went back is why an earlier release runs, until the next deploy', () => {
  const failed = run({ success: false, start_ts: 100, end_ts: 200, other_data: back(true) });
  assert.deepEqual(putBackBy([failed, run({ start_ts: 10, end_ts: 20 })], 190), { how: 'auto', run: failed });
  assert.equal(putBackBy([run({ start_ts: 300, end_ts: 400 }), failed], 390), undefined, 'a good deploy since');
  const restart = run({ operation: 'RestartApp', start_ts: 300, end_ts: 310 });
  assert.deepEqual(putBackBy([restart, failed], 190)?.run, failed, 'a restart changes nothing');
  const nothingToDo = run({ start_ts: 300, end_ts: 310 });
  assert.deepEqual(putBackBy([nothingToDo, failed], 190)?.run, failed, 'nor a deploy that found nothing changed');
});

test('a swarm that put its services back records no deploy: the failed run after the last one says it', () => {
  const failed = run({ success: false, start_ts: 300, end_ts: 400, other_data: back(true, 'swarm') });
  assert.deepEqual(putBackBy([failed, run({ start_ts: 10, end_ts: 20 })], 15), { how: 'auto', run: failed });
});

test('a roll back by hand, a failed one, a plain failure and a plain deploy', () => {
  const hand = run({ operation: 'RollbackApp', start_ts: 100, end_ts: 200 });
  assert.deepEqual(putBackBy([hand], 190), { how: 'hand', run: hand });
  assert.equal(putBackBy([run({ success: false, start_ts: 100, end_ts: 200, other_data: back(false) })], 50), undefined);
  assert.equal(putBackBy([run({ success: false, start_ts: 100, end_ts: 200, other_data: 'not json' })], 50), undefined);
  assert.equal(putBackBy([run({ start_ts: 100, end_ts: 200 })], 190), undefined);
  assert.equal(putBackBy([hand], undefined), undefined, 'never deployed');
});

test('a release names its images once each, a CI’s over the file’s, a digest cut short', () => {
  const services = [
    { service_name: 'web', image: 'nginx:1.29' },
    { service_name: 'worker', image: 'nginx:1.29' },
    { service_name: 'api', image: 'acme/api:main' },
  ];
  assert.deepEqual(releaseImages({ services }), ['nginx:1.29', 'acme/api:main']);
  assert.deepEqual(releaseImages({ services, images: { api: `acme/api@sha256:${'ab'.repeat(32)}` } }), [
    'nginx:1.29',
    'acme/api@abababababab',
  ]);
  assert.deepEqual(releaseImages({ image: 'redis:8' }), ['redis:8']);
  assert.deepEqual(releaseImages({}), []);
});

test('a release says how its file and variables stand against the one that runs', () => {
  const now = { files: [{ path: 'compose.yaml', contents: OLD }], environment: 'A=1' };
  assert.equal(releaseDiffers({ ...now, environment: 'A=1\n' }, now), 'same');
  assert.equal(releaseDiffers({ ...now, environment: 'A=2' }, now), 'variables');
  assert.equal(releaseDiffers({ files: [{ path: 'compose.yaml', contents: NEW }], environment: 'A=2' }, now), 'file');
});

test('Start: containers a first failed deploy left can be started; with none, deploy first', () => {
  assert.equal(startBlocked('Stopped', { containers: 1 }), undefined);
  assert.equal(startBlocked('Created', { containers: 1 }), undefined);
  assert.equal(startBlocked('Down', { containers: 0 }), 'deploy');
  assert.equal(startBlocked('Unknown', { containers: 0 }), 'deploy');
  assert.equal(startBlocked('Running', { containers: 1 }), 'running');
});

test('a crash is a container Verify saw stop; not another failure, nor one that was rolled back', () => {
  const log = (stage: string, stderr: string) => ({ stage, stderr, success: false });
  assert.equal(deployCrashed({ logs: [log('Verify', 'web is restarting (exit code 1, restarted 3 times), 4 s after the deploy')] }), true);
  assert.equal(deployCrashed({ logs: [log('Verify', 'web exited with code 137, 2 s after the deploy')] }), true);
  assert.equal(deployCrashed({ logs: [log('Verify', 'web is unhealthy, 9 s after the deploy')] }), false);
  assert.equal(deployCrashed({ logs: [log('Pull images', 'web exited with code 1')] }), false);
  assert.equal(deployCrashed({ logs: [log('Verify', 'web exited with code 1')], other_data: back(true) }), false);
});

test('a container that stopped with an error or keeps restarting has crashed; one that finished or was never started has not', () => {
  assert.equal(containerCrashed({ state: 'exited', status: 'Exited (1) 5 seconds ago' }), true);
  assert.equal(containerCrashed({ state: 'restarting', status: 'Restarting (1) 2 seconds ago' }), true);
  assert.equal(containerCrashed({ state: 'exited', status: 'Exited (0) 5 seconds ago' }), false);
  assert.equal(containerCrashed({ state: 'created', status: 'Created' }), false);
  assert.equal(containerCrashed(null), false);
});
