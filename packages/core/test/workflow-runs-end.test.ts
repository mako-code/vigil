/**
 * What a run starts ends with it: runs a workflow started through another, through a call on several, and through a
 * script; a workflow is never started again by what its own script did (its own name, a failed deploy it listens for); a
 * script that may fail does not fail the run; one the system stopped says so.
 *
 *   node --test packages/core/test/workflow-runs-end.test.ts
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { startCore, type Vigil } from './helpers.ts';

let v: Vigil;
before(async () => {
  v = await startCore({});
});
after(() => v?.stop());
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const script = (source: string, more: object = {}) => ({ kind: 'script', name: 'Script', source, ...more });
const call = (call: string, params: object) => ({ kind: 'call', call, params });
const make = (name: string, steps: object[], more: object = {}) => v.write('CreateWorkflow', { name, config: { steps, ...more } });
const runsOf = async (name: string) => (await v.read<any[]>('ListActivity', { limit: 500 })).filter((r) => r.target_name === name);

test('cancelling a workflow ends every run it started, however it started it', async () => {
  const wait = call('Sleep', { duration_ms: 20_000 });
  for (const name of ['kid-a', 'kid-b', 'kid-c', 'kid-d']) await make(name, [wait]);
  await make('parent', [
    {
      kind: 'parallel',
      name: 'All',
      steps: [
        call('RunWorkflow', { pattern: 'kid-a, kid-b' }),
        call('RunWorkflow', { workflow: 'kid-c' }),
        script("await vigil.executeAndWait('RunWorkflow', { workflow: 'kid-d' });"),
      ],
    },
  ]);
  const u = await v.execute('RunWorkflow', { workflow: 'parent' });
  const kids = async () =>
    (await Promise.all(['kid-a', 'kid-b', 'kid-c', 'kid-d'].map(runsOf))).flat().filter((r) => r.operation === 'RunWorkflow');
  for (const end = Date.now() + 10_000; (await kids()).length < 4 && Date.now() < end;) await sleep(50);
  assert.equal((await kids()).length, 4);
  const t = Date.now();
  await v.execute('CancelWorkflowRun', { workflow: 'parent' });
  assert.ok((await v.waitUpdate(u.id)).cancelled);
  await sleep(300);
  assert.ok(Date.now() - t < 8000, `it took ${Date.now() - t} ms`);
  assert.deepEqual(
    (await kids()).map((r) => [r.status, r.cancelled]),
    Array(4).fill(['Complete', true]),
  );
  assert.ok((await v.read<any[]>('ListActivity', { operation: 'Sleep' })).every((r) => r.cancelled));
});

test('a workflow never starts itself again through its script: by its name, or by the event it listens for', async () => {
  await make('itself', [
    script("const r = await vigil.executeAndWait('RunWorkflow', { workflow: 'itself' }); log(r.success, r.logs.at(-1).stderr);"),
  ]);
  const u = await v.run('RunWorkflow', { workflow: 'itself' });
  assert.match(v.logsOf(u), /false itself → itself would run in a circle/);
  assert.equal((await runsOf('itself')).filter((r) => r.operation === 'RunWorkflow').length, 2);
  // the app cannot be deployed, and the workflow tries again when a deploy fails
  await v.write('CreateApp', { name: 'broken', config: { server_id: 'local', compose: 'services: {}' } });
  await make('again', [script("await vigil.executeAndWait('DeployApp', { app: 'broken' });")], { events: [{ on: 'deploy_failed' }] });
  await v.run('DeployApp', { app: 'broken' });
  await sleep(4000);
  assert.equal((await runsOf('again')).filter((r) => r.operation === 'RunWorkflow').length, 1);
  assert.equal((await runsOf('broken')).filter((r) => r.operation === 'DeployApp').length, 2);
});

test('a script that may fail leaves the run a success; one out of memory says the system stopped it', async () => {
  await make('soft', [script("throw new Error('soft')", { continue_on_error: true }), script("log('after')")]);
  const u = await v.run('RunWorkflow', { workflow: 'soft' });
  assert.ok(u.success, v.logsOf(u));
  assert.match(v.logsOf(u), /The script stopped at line 1: soft[\s\S]*after[\s\S]*1 step failed and the workflow went on/);
  await sleep(300);
  assert.equal(
    (await v.read<any[]>('ListAlerts', { query: { type: 'WorkflowFailed', target: { type: 'Workflow', id: u.target.id } } })).length,
    0,
  );
  await make('hungry', [script('const a: number[][] = []; for (;;) a.push(new Array(1e6).fill(1));')]);
  const h = await v.run('RunWorkflow', { workflow: 'hungry' });
  const said = h.logs.find((l: any) => l.code?.startsWith('err.workflow.script'));
  assert.equal(said.code, 'err.workflow.scriptKilled', v.logsOf(h).slice(-500));
});

test('a Wait step takes milliseconds or 1s, from an input too, says how long, and fails on what is no time', async () => {
  await make('naps', [call('Sleep', { duration_ms: '${{ inputs.nap }}' }), script("log('went on')")], {
    inputs: [{ name: 'nap', default: '20' }],
  });
  const nap = (nap?: unknown) => v.run('RunWorkflow', { workflow: 'naps', ...(nap === undefined ? {} : { inputs: { nap } }) });
  for (const [given, said] of [
    [undefined, '20 ms'],
    [30, '30 ms'],
    ['1s', '1.0 s'],
    ['1e2', '100 ms'],
    // as before: nothing, or less than none, is no wait
    ['', '0 ms'],
    ['-5', '0 ms'],
  ] as const) {
    const u = await nap(given);
    assert.ok(u.success, v.logsOf(u));
    assert.ok(u.end_ts - u.start_ts >= (given === '1s' ? 1000 : given === '' || given === '-5' ? 0 : 20));
    assert.match(v.logsOf(u), new RegExp(`Sleep ${said}[\\s\\S]*Waited ${said}[\\s\\S]*went on`));
  }
  for (const bad of ['soon', '5 parsecs']) {
    const u = await nap(bad);
    assert.equal(u.success, false, bad);
    assert.ok(v.logsOf(u).includes(`A wait is milliseconds (1500) or a time such as 30s, 5m or 1h, not ${bad}`), v.logsOf(u));
    assert.doesNotMatch(v.logsOf(u), /NaN|went on/);
  }
});
