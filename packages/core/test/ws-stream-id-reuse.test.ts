/**
 * A socket that opens a stream under an id that is still open: the first one ends. Left running it was in no list, so
 * neither the re-check of the person's permissions nor the socket's close ever stopped it. Two log writers on the dind.
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { dind } from './dind.ts';
import { RUN, startCore, type Vigil } from './helpers.ts';

const A = `vigil-wsid-${RUN}-a`;
const B = `vigil-wsid-${RUN}-b`;
const remove = () => {
  try {
    dind('rm', '-f', A, B);
  } catch {}
};
let v: Vigil;
before(async () => {
  remove();
  for (const [name, word] of [
    [A, 'first'],
    [B, 'second'],
  ])
    dind('run', '-d', '--pull', 'never', '--name', name!, 'busybox:1.37', 'sh', '-c', `while :; do echo ${word}; sleep 1; done`);
  v = await startCore({});
});
after(async () => {
  await v?.stop();
  remove();
});

test('a stream opened under an id still in use ends the one before it', { timeout: 60_000 }, async () => {
  const WebSocket = (await import('ws')).default;
  const ws = new WebSocket(`${v.url.replace('http', 'ws')}/ws`, { headers: { cookie: v.cookie } });
  await new Promise((res, rej) => (ws.on('open', res), ws.on('error', rej)));
  let text = '';
  let ends = 0;
  ws.on('message', (raw) => {
    const m = JSON.parse(String(raw));
    if (m.id !== 's1') return;
    if (m.t === 'data') text += JSON.stringify(m.d);
    if (m.t === 'end') ends++;
  });
  const until = async (word: string) => {
    for (let i = 0; i < 100 && !text.includes(word); i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(text.includes(word), `no "${word}" line came`);
  };
  const follow = (container: string) =>
    ws.send(JSON.stringify({ t: 'stream', id: 's1', kind: 'container_logs', params: { server: 'local', container, tail: 1 } }));
  follow(A);
  await until('first');
  follow(B);
  await until('second');
  await new Promise((r) => setTimeout(r, 500));
  text = '';
  await new Promise((r) => setTimeout(r, 2500));
  assert.ok(text.includes('second'), 'the new stream goes on');
  assert.ok(!text.includes('first'), 'the stream before it still sends');
  assert.equal(ends, 0, 'the id is still in use: no end was sent for it');
  // the new one is still the socket's to close
  ws.send(JSON.stringify({ t: 'close', id: 's1' }));
  await new Promise((r) => setTimeout(r, 500));
  text = '';
  await new Promise((r) => setTimeout(r, 2000));
  assert.equal(text, '', 'a closed stream sends nothing');
  ws.close();
});
