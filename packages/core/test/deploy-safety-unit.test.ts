/**
 * A failed deploy's alert level (deploy-safety.ts deployFailureLevel): a crash loop under `restart: always` is
 * Critical even when the state read as the run ends catches its container up between two exits.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Log } from '@vigil/shared';
import { deployFailureLevel, verifySawCrash } from '../src/modules/deploy-safety.ts';

const verify = (success: boolean, stderr = ''): Log => ({
  stage: 'Verify',
  command: 'verify',
  stdout: '',
  stderr,
  success,
  start_ts: 0,
  end_ts: 1,
});
const deploy: Log = { stage: 'Deploy', command: 'docker compose up -d', stdout: '', stderr: '', success: true, start_ts: 0, end_ts: 1 };

test('a crash loop Verify caught is Critical though its state reads Running', () => {
  const restarting = [deploy, verify(false, 'web is restarting (exit code 1, restarted 3 times)\n')];
  assert.equal(deployFailureLevel(restarting, false, 'Running'), 'Critical');
  const exited = [deploy, verify(false, 'web exited with code 1\n')];
  assert.equal(deployFailureLevel(exited, false, 'Running'), 'Critical');
  assert.equal(deployFailureLevel(restarting, false, 'Restarting'), 'Critical');
});

test('a deploy that rolled back is a Warning, crash or not', () => {
  assert.equal(deployFailureLevel([verify(false, 'web is restarting (exit code 1)\n')], true, 'Running'), 'Warning');
  assert.equal(deployFailureLevel([verify(false, 'web is restarting (exit code 1)\n')], true, 'Down'), 'Warning');
});

test('a target that runs after a failure that was not a crash is a Warning; one that is down is Critical', () => {
  const unhealthy = [deploy, verify(false, 'web is unhealthy\n')];
  assert.equal(deployFailureLevel(unhealthy, false, 'Running'), 'Warning');
  assert.equal(deployFailureLevel([{ ...deploy, success: false, stderr: 'pull access denied' }], false, 'Running'), 'Warning');
  assert.equal(deployFailureLevel([{ ...deploy, success: false }], false, 'Down'), 'Critical');
});

test('verifySawCrash reads only a failed Verify, and an exit 0 is no crash', () => {
  assert.equal(verifySawCrash([verify(true, 'web is restarting')]), false);
  assert.equal(verifySawCrash([{ ...deploy, success: false, stderr: 'web exited with code 1' }]), false);
  assert.equal(verifySawCrash([verify(false, 'job exited with code 0')]), false);
  assert.equal(verifySawCrash([verify(false, 'web exited with code 137')]), true);
});
