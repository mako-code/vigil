/**
 * Words for states and failures:
 *   A state in plain words for every resource type ("not deployed", never "notdeployed")
 *   A failure's line is its error's message, never the last line of its stack trace
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { errorLine, stateWords } from '../src/index.ts';

// every state of every resource type (entities.ts StateOf, sandbox.ts SandboxState) and a run's
const STATES = [
  'Ok',
  'NotOk',
  'Disabled',
  'Healthy',
  'Unhealthy',
  'Down',
  'Unknown',
  'Deploying',
  'Running',
  'Paused',
  'Stopped',
  'Created',
  'Restarting',
  'Dead',
  'Removing',
  'Stopping',
  'Exited',
  'NotDeployed',
  'Building',
  'Failed',
  'Cloning',
  'Pulling',
  'Cancelled',
  'Applying',
  'Pending',
  'Enabled',
  'Starting',
  'Draining',
  'Crashed',
  // Docker's container states, as the store holds them
  'running',
  'exited',
  'created',
  'paused',
  'restarting',
  'dead',
  'removing',
];

test('every state reads as words in a sentence: lower case, spaced, never a squashed enum', () => {
  for (const s of STATES) {
    const w = stateWords(s);
    assert.ok(w.length > 0, s);
    assert.equal(w, w.toLowerCase(), `${s} → ${w}`);
    assert.ok(!/[a-z][A-Z]/.test(w) && !/notdeployed|notok/.test(w), `${s} → ${w}`);
  }
  assert.equal(stateWords('NotDeployed'), 'not deployed');
  assert.equal(stateWords('NotOk'), 'unreachable');
  assert.equal(stateWords('Unhealthy'), 'unhealthy');
  assert.equal(stateWords('Unknown'), 'in an unknown state');
  assert.equal(stateWords(undefined), 'in an unknown state');
  assert.equal(`It is not running (${stateWords('NotDeployed')}).`, 'It is not running (not deployed).');
});

test('the line that says what went wrong is the error, not the trace', () => {
  const node = [
    'cov-boom-out',
    'file:///tmp/action.ts:2',
    "throw new Error('cov-boom');",
    '^',
    '',
    'Error: cov-boom',
    '    at file:///tmp/action.ts:2:7',
    '    at ModuleJob.run (node:internal/modules/esm/module_job:569:25)',
    '',
    'Node.js v26.13.0',
  ].join('\n');
  assert.equal(errorLine(node), 'cov-boom');
  assert.equal(errorLine('TypeError: x is not a function\n    at run (a.js:1:1)'), 'x is not a function');
  assert.equal(errorLine('Uncaught RangeError [ERR_OUT_OF_RANGE]: too far\n    at f (b.js:2:2)'), 'too far');
  // no trace: the last line, as before
  assert.equal(errorLine('pulling\nport is already allocated\n'), 'port is already allocated');
  assert.equal(errorLine(''), undefined);
  assert.equal(errorLine(undefined), undefined);
});
