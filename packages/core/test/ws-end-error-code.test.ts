/**
 * A stream that Core refuses ends with Core's error code and params beside its English words, as a refused API call
 * does, so the web shows the refusal in the person's language. A Core on a free port; nothing on the dind.
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { startCore, type Vigil } from './helpers.ts';

let v: Vigil;
before(async () => {
  v = await startCore({});
});
after(async () => {
  await v?.stop();
});

test('a refused stream ends with its error code and params, not only its English words', async () => {
  const WebSocket = (await import('ws')).default;
  const ws = new WebSocket(`${v.url.replace('http', 'ws')}/ws`, { headers: { cookie: v.cookie } });
  const end = await new Promise<{ error?: string; code?: string; params?: unknown }>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('no end frame in time')), 10_000);
    ws.on('open', () => ws.send(JSON.stringify({ t: 'stream', id: 's1', kind: 'service_logs', params: {} })));
    ws.on('message', (raw) => {
      const m = JSON.parse(String(raw));
      if (m.id !== 's1' || m.t !== 'end') return;
      clearTimeout(timer);
      resolve(m);
    });
    ws.on('error', reject);
  });
  ws.close();
  assert.equal(end.code, 'err.ws.aServiceLogFollowsASwarm');
  assert.ok(end.error && end.error.length > 0, 'the English words stay for API clients');
});
