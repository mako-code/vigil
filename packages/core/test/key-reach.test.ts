/**
 * A limited key never runs what reaches beyond it (key-reach.ts): syncs and
 * workflows with a script step need a Manage key on all resources; a workflow, and a batch execution, run only when
 * everything they would touch (steps, workflows they start, what a pattern or tag picks now) is inside the key and
 * allowed at its access. Nothing here deploys: apps are made, never deployed; what runs is Sleep steps and a script
 * that prints a line.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { startCore, RUN, type Vigil } from './helpers.ts';

const P = `srk-${RUN}`;
let v: Vigil;
type Key = { key: string; secret: string };
const ids: Record<string, string> = {};
let prodTag = '';

const keyCall =
  (k: Key) =>
  async <T = any>(kind: string, name: string, params: object = {}): Promise<T> => {
    const r = await fetch(`${v.url}/api/v1/${name}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': k.key, 'x-api-secret': k.secret },
      body: JSON.stringify(params),
    });
    const text = await r.text();
    const data = text ? JSON.parse(text) : null;
    if (!r.ok) throw Object.assign(new Error(`${kind}/${name} ${r.status}: ${data?.error ?? text}`), { status: r.status });
    return data as T;
  };
const refused = (key: string, what: RegExp) => (e: any) => e.status === 403 && e.message.includes(key) && what.test(e.message);
const sleepStage = (name: string) => ({ kind: 'call', name, call: 'Sleep', params: { duration_ms: 10 } });
const stage = (name: string, call: string, params: object, more: object = {}) => ({ kind: 'call', name, call, params, ...more });
const tag = (type: string, id: string) => v.write('UpdateResourceDetails', { target: { type, id }, tags: [prodTag] });
const key = (name: string, access: string, tags?: string[]) => v.write<Key>('CreateApiKey', { name, access, ...(tags ? { tags } : {}) });
const ok = async (u: any) => {
  const done = await v.waitUpdate(u.id);
  assert.equal(done.success, true, JSON.stringify(done.logs));
};

before(async () => {
  v = await startCore({});
  const sleeper = 'services:\n  app:\n    image: busybox:1.37\n    command: ["sleep", "3600"]\n';
  for (const n of ['out', 'in'])
    ids[n] = (
      await v.write('CreateApp', { name: `${P}-${n}`, config: { server_id: 'local', project_name: `${P}-${n}`, compose: sleeper } })
    ).id;
  prodTag = (await v.write<{ id: string }>('CreateTag', { name: `${P}-prod` })).id;
  await tag('App', ids.in);
  // workflows: inner (Sleep), inside (runs inner), reaching (stops the app outside), batch (its pattern picks the one
  // outside), targets (a call on every match of a pattern), a script, and one that starts the script's workflow
  ids.act = (
    await v.write('CreateWorkflow', { name: `${P}-act`, config: { steps: [{ kind: 'script', name: 'Say hi', source: "log('hi');" }] } })
  ).id;
  ids.inner = (await v.write('CreateWorkflow', { name: `${P}-pin-inner`, config: { steps: [sleepStage('Wait')] } })).id;
  ids.inside = (
    await v.write('CreateWorkflow', {
      name: `${P}-pin-outer`,
      config: { steps: [sleepStage('Wait'), stage('Nested', 'RunWorkflow', { workflow: ids.inner })] },
    })
  ).id;
  ids.reach = (
    await v.write('CreateWorkflow', {
      name: `${P}-preach`,
      config: { steps: [sleepStage('First'), stage('Stop the other', 'StopApp', { app: ids.out })] },
    })
  ).id;
  ids.nested = (
    await v.write('CreateWorkflow', {
      name: `${P}-pnest`,
      config: { steps: [{ kind: 'parallel', name: 'Group', steps: [stage('Nested', 'RunWorkflow', { workflow: ids.reach })] }] },
    })
  ).id;
  ids.batch = (
    await v.write('CreateWorkflow', { name: `${P}-pbatch`, config: { steps: [stage('All apps', 'PullApp', { pattern: `${P}-*` })] } })
  ).id;
  ids.targets = (
    await v.write('CreateWorkflow', {
      name: `${P}-ptargets`,
      config: { steps: [stage('Every app', 'StopApp', {}, { targets: `${P}-*` })] },
    })
  ).id;
  ids.write = (
    await v.write('CreateWorkflow', {
      name: `${P}-pwrite`,
      config: { steps: [stage('Anyway', 'DeployApp', { app: ids.in, anyway: 'x' })] },
    })
  ).id;
  ids.calls = (
    await v.write('CreateWorkflow', { name: `${P}-pcalls`, config: { steps: [stage('Script', 'RunWorkflow', { workflow: ids.act })] } })
  ).id;
  for (const k of ['act', 'inner', 'inside', 'reach', 'nested', 'batch', 'targets', 'write', 'calls']) await tag('Workflow', ids[k]);
  ids.sync = (await v.write('CreateBlueprint', { name: `${P}-sync`, config: { file_contents: '' } })).id;
  await tag('Blueprint', ids.sync);
});
after(async () => {
  await v?.stop();
});

describe('a limited key runs nothing that reaches beyond it', () => {
  it('syncs and scripts: refused for View and operate and for a Manage key on some resources; a Manage key on all and a person run them', async () => {
    const rr = keyCall(await key('srk rr', 'Operate'));
    const fullProd = keyCall(await key('srk full prod', 'Manage', [`${P}-prod`]));
    const full = keyCall(await key('srk full', 'Manage'));
    for (const c of [rr, fullProd]) {
      const name = c === rr ? 'srk rr' : 'srk full prod';
      await assert.rejects(
        c('execute', 'RunWorkflow', { workflow: ids.act }),
        refused(name, /runs a script.*a Manage key on all resources only/),
      );
      await assert.rejects(c('execute', 'RunWorkflow', { pattern: `${P}-act` }), refused(name, /a Manage key on all resources only/));
      await assert.rejects(c('execute', 'ApplyBlueprint', { blueprint: ids.sync }), refused(name, /a Manage key on all resources only/));
    }
    await ok(await full('execute', 'RunWorkflow', { workflow: ids.act }));
    await ok(await v.execute('RunWorkflow', { workflow: ids.act }));
    // a sync with nothing in it runs and finds nothing to do
    await ok(await full('execute', 'ApplyBlueprint', { blueprint: ids.sync }));
    await ok(await v.execute('ApplyBlueprint', { blueprint: ids.sync }));
  });

  it('workflows: a step outside the key (also nested, also a pattern) is refused up front, naming the step; one wholly inside runs', async () => {
    const rr = keyCall(await key('srk p rr', 'Operate'));
    const fullProd = keyCall(await key('srk p prod', 'Manage', [`${P}-prod`]));
    const rrProd = keyCall(await key('srk p rr prod', 'Operate', [`${P}-prod`]));
    const full = keyCall(await key('srk p full', 'Manage'));
    for (const [c, name] of [
      [fullProd, 'srk p prod'],
      [rrProd, 'srk p rr prod'],
    ] as const) {
      await assert.rejects(
        c('execute', 'RunWorkflow', { workflow: ids.reach }),
        refused(name, new RegExp(`${P}-preach's step Stop the other .*${P}-out, which is outside it`)),
      );
      await assert.rejects(
        c('execute', 'RunWorkflow', { workflow: ids.nested }),
        refused(name, /step Nested reaches beyond it .*step Stop the other/),
      );
      await assert.rejects(
        c('execute', 'RunWorkflow', { workflow: ids.batch }),
        refused(name, new RegExp(`${P}-out, which is outside it`)),
      );
      await assert.rejects(
        c('execute', 'RunWorkflow', { workflow: ids.targets }),
        refused(name, new RegExp(`step Every app .*${P}-out, which is outside it`)),
      );
      await assert.rejects(c('execute', 'RunWorkflow', { pattern: `${P}-p*` }), refused(name, /reaches beyond it/));
    }
    // View and operate (all resources): a step that needs Manage, a step that starts a workflow with a script
    await assert.rejects(rr('execute', 'RunWorkflow', { workflow: ids.write }), refused('srk p rr', /step Anyway .*needs Manage/));
    await assert.rejects(
      rr('execute', 'RunWorkflow', { workflow: ids.calls }),
      refused('srk p rr', /step Script .*runs a script.*a Manage key on all resources only/),
    );
    await assert.rejects(
      fullProd('execute', 'RunWorkflow', { workflow: ids.calls }),
      refused('srk p prod', /a Manage key on all resources only/),
    );
    // wholly inside: runs, for View and operate on the tag and for a Manage key on the tag
    await ok(await rrProd('execute', 'RunWorkflow', { workflow: ids.inside }));
    await ok(await fullProd('execute', 'RunWorkflow', { workflow: ids.inside }));
    await ok(await rrProd('execute', 'RunWorkflow', { pattern: `${P}-pin-*` }));
    // a Manage key on all resources and a person: the refusals above do not apply (the run is the workflow's own)
    for (const run of [(n: string, p: object) => full('execute', n, p), (n: string, p: object) => v.execute(n, p)]) {
      const u = await run('RunWorkflow', { workflow: ids.reach });
      assert.ok(u.id, 'started');
      await v.waitUpdate(u.id);
      await ok(await run('RunWorkflow', { workflow: ids.inside }));
    }
  });

  it('batch executions: a pattern that picks a resource outside the key is refused; one that picks only inside runs', async () => {
    const fullProd = keyCall(await key('srk b prod', 'Manage', [`${P}-prod`]));
    await assert.rejects(
      fullProd('execute', 'PullApp', { pattern: `${P}-*` }),
      refused('srk b prod', new RegExp(`${P}-out, which is outside it`)),
    );
    await assert.rejects(fullProd('execute', 'DestroyApp', { pattern: `${P}-out` }), refused('srk b prod', /outside it/));
    // a pattern that picks only the app inside starts (whether a pull of a never-deployed app succeeds is not the point)
    const u = await fullProd('execute', 'RunWorkflow', { pattern: `${P}-pin-inner` });
    await ok(u);
  });
});
