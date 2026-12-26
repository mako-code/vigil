/**
 * What a run costs those who watch: a page asks for `run` events without output, so it is sent about what was printed, once;
 * and the web app's store still shows a run whole from its start, opened late, and after a socket that broke. A real
 * Core and the app's own store, no Docker.
 *
 *   node --test packages/web/test/run-events.test.ts
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { LeanVigilEvent, Run } from '@vigil/shared';
import { createActivity } from '../src/lib/activity.ts';
import { startCore, type Vigil } from '../../core/test/helpers.ts';

let v: Vigil;
before(async () => {
  v = await startCore({ env: { VIGIL_LOCAL_AGENT: 'false' } });
});
after(() => v?.stop());
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(what: string, f: () => unknown, ms = 30_000) {
  for (const end = Date.now() + ms; !(await f()); await sleep(20)) if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
}

/** a browser: its socket, its store as lib/store.ts feeds it */
async function browser() {
  const activity = createActivity((id) => v.read<Run>('GetRun', { id }));
  const b = { activity, bytes: 0, closed: 0, events: [] as LeanVigilEvent[], ws: undefined as unknown as WebSocket, connect };
  async function connect() {
    const ws = (b.ws = new WebSocket(`${v.url.replace('http', 'ws')}/ws`, { headers: { cookie: v.cookie } } as never));
    ws.onclose = () => b.closed++;
    ws.onmessage = ({ data }) => {
      b.bytes += String(data).length;
      const m = JSON.parse(String(data));
      if (m.t !== 'event') return;
      if (m.e.type === 'run') activity.follow(m.e.run, m.e.steps);
      if (m.e.type === 'update_log') activity.print(m.e);
      if (m.e.type === 'run') b.events.push(m.e);
    };
    await new Promise((res, rej) => ((ws.onopen = res), (ws.onerror = rej)));
    ws.send(JSON.stringify({ t: 'runs', output: false }));
  }
  await connect();
  return b;
}
const texts = (run: Run | undefined) => run?.logs.map((l) => [l.stage, l.stdout, l.stderr, !!l.end_ts]);
const script = (name: string, source: string) => ({ kind: 'script', name, source });
const make = async (name: string, steps: object[]) => (await v.write('CreateWorkflow', { name, config: { steps } })).id as string;

test('a run that prints a lot sends each socket about what it printed, and cuts none off', { timeout: 120_000 }, async () => {
  const MB = 1024 * 1024;
  const loud = `const l = 'x'.repeat(1023); for (let i = 0; i < 1536; i++) console.log(l);`;
  const workflow = await make(
    'loud',
    Array.from({ length: 8 }, (_, i) => script(`step ${i}`, loud)),
  );
  const all = await Promise.all([1, 2, 3].map(browser));
  const u = await v.run('RunWorkflow', { workflow });
  assert.ok(u.success);
  await until('its end', () => all.every((b) => b.activity.running()[u.id]?.status === 'Complete'));
  for (const b of all) {
    assert.equal(b.closed, 0);
    assert.ok(b.bytes > 12 * MB && b.bytes < 14 * MB, `${(b.bytes / MB).toFixed(1)} MB for 12 MB printed`);
    assert.deepEqual(texts(b.activity.running()[u.id]), texts(u));
    assert.ok(b.events.length > 0);
    assert.ok(b.events.every((e) => e.type === 'run' && !('logs' in e.run)));
    b.ws.close();
  }
});

test('the store has a run whole from its start, opened late, and after its socket broke', { timeout: 120_000 }, async () => {
  const slow = `for (let i = 0; i < 60; i++) { console.log('line', i); console.error('warn', i); await new Promise((r) => setTimeout(r, 50)); }`;
  const workflow = await make('slow', [
    script('one', slow),
    { kind: 'parallel', name: 'both', steps: [script('two', slow), { kind: 'call', call: 'Sleep', params: { duration_ms: 300 } }] },
    script('three', `${slow} process.stdout.write('no line end'); throw new Error('at the end');`),
  ]);
  const early = await browser();
  const broken = await browser();
  const { id } = await v.execute('RunWorkflow', { workflow });
  const shows = (b: Awaited<ReturnType<typeof browser>>) => b.activity.running()[id];
  /** the same output as Core has now, but for what was printed since */
  const live = async (b: Awaited<ReturnType<typeof browser>>, what: string) => {
    const now = await v.read<Run>('GetRun', { id });
    await until(what, () => {
      const run = shows(b);
      return (
        run &&
        now.logs.every(
          (l, i) => run.logs[i]?.stage === l.stage && run.logs[i].stdout.startsWith(l.stdout) && run.logs[i].stderr.startsWith(l.stderr),
        )
      );
    });
  };
  await until('the first lines', () => shows(early)?.logs.some((l) => l.stdout.includes('line 9')));
  // someone comes in the middle of a step and opens the run
  const late = await browser();
  const opened = await late.activity.detail(id);
  assert.match(opened.logs.at(-1)!.stdout, /line 0\n/);
  await live(late, 'a late reader');
  await live(early, 'an early reader');
  // and one whose socket breaks, with the run open, and comes back
  void broken.activity.detail(id);
  broken.ws.close();
  await sleep(700);
  await broken.connect();
  await live(broken, 'a reader whose socket broke');
  // a fourth never opened it: its steps, and no reading of the output
  const other = await browser();
  const ends = [early, late, broken].map((b) => b.activity.finished(id));
  const done = await v.waitUpdate(id, 60_000);
  assert.equal(done.success, false);
  for (const run of await Promise.all(ends)) assert.deepEqual(texts(run), texts(done));
  await until('the steps', () => shows(other)?.status === 'Complete');
  assert.deepEqual(
    shows(other)!.logs.map((l) => l.stage),
    done.logs.map((l: Run['logs'][number]) => l.stage),
  );
  for (const b of [early, late, broken, other]) b.ws.close();
});

test('a socket that asks for nothing is sent whole runs, as the API reference says', { timeout: 60_000 }, async () => {
  const workflow = await make('whole', [script('one', `console.log('hello')`)]);
  const runs: Run[] = [];
  const ws = new WebSocket(`${v.url.replace('http', 'ws')}/ws`, { headers: { cookie: v.cookie } } as never);
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(String(data));
    if (m.t === 'event' && m.e.type === 'run') runs.push(m.e.run);
  };
  await new Promise((res, rej) => ((ws.onopen = res), (ws.onerror = rej)));
  const u = await v.run('RunWorkflow', { workflow });
  await until('its end', () => runs.some((r) => r.id === u.id && r.status === 'Complete'));
  assert.deepEqual(texts(runs.findLast((r) => r.id === u.id)), texts(u));
  ws.close();
});
