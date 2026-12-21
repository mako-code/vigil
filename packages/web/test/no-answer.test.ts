/** Core down: every call says the one thing, never the browser's own words (lib/no-answer.ts, used by lib/api.ts). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answerOf, noAnswer } from '../src/lib/no-answer.ts';

const unreachable = () => new Error('Core is unreachable');

test('what the browser says when there is no answer never reaches the person, in any browser', async () => {
  for (const words of ['Failed to fetch', 'Load failed', 'NetworkError when attempting to fetch resource.'])
    await assert.rejects(
      answerOf(() => Promise.reject(new TypeError(words)), unreachable),
      (e: Error) => e.message === 'Core is unreachable',
      words,
    );
});

test('an answer is passed on as it is, a refusal too', async () => {
  for (const status of [200, 403, 500]) {
    const res = new Response('{}', { status });
    assert.equal(await answerOf(async () => res, unreachable), res);
  }
});

test('no status, or a proxy’s 502 to 504 without a code of Core’s, is Core not answering', () => {
  assert.equal(noAnswer(0), true);
  for (const status of [502, 503, 504]) {
    assert.equal(noAnswer(status), true);
    assert.equal(noAnswer(status, 'err.agent.failed'), false, 'Core said it itself');
  }
  for (const status of [400, 401, 403, 404, 500]) assert.equal(noAnswer(status), false);
});
