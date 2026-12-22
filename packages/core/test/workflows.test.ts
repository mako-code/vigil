/**
 * Workflows end to end: steps in order, a parallel group, continue_on_error, a call on every resource a pattern
 * matches, inputs with defaults (and `${{ inputs.NAME }}` in a call's params), a circle refused naming its members (at
 * the save, and at the run when an input closes it), the script runtime (its client, inputs, trigger, YAML, log; a
 * secret and the run's key masked in what it prints, the key gone after, nothing of it in the environment; where it
 * stopped, in Core's words; cancel and timeout), a checkout on the local server, and every trigger: a schedule (as the
 * Workflows service user), a signed webhook (a bad signature refused; a caller of the API cannot pose as one), a deploy
 * that went well or failed, an alert opened. Who may save what: scripts are an admin's, calls need Operate on their
 * targets, a checkout needs Attach on its server.
 *
 * A real Core on a free port with its agent on the dind at tcp://127.0.0.1:23750; every stack is named wf-*, its
 * compose project wf-<run>-*.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { RUN, startCore } from './helpers.ts';
import { gitHost } from './git-http.ts';

const git = await gitHost();
git.repo('wf/tools', { main: { 'hello.sh': 'echo hello from the checkout\n', 'README.md': 'tools\n' } });
const v = await startCore({ approveSignUps: true });
const STACKS = ['wf-p1', 'wf-p2', 'wf-ev-ok', 'wf-ev-bad', 'wf-back', 'wf-first'];
const project = (stack: string) => `wf-${RUN}-${stack.slice(3)}`;
after(async () => {
  for (const name of STACKS) {
    const s = await v.read('GetApp', { app: name }).catch(() => null);
    if (!s) continue;
    await v.run('DestroyApp', { app: s.id }).catch(() => {});
    await v.write('DeleteApp', { app: s.id }).catch(() => {});
  }
  await v.stop();
  await git.close();
});

const sleeper = (svc: string) =>
  `services:\n  ${svc}:\n    image: busybox:1.37\n    command: ["sh", "-c", "trap 'exit 0' TERM; sleep 3600 & wait"]\n`;
const broken = 'services:\n  bad:\n    image: busybox:1.37\n    ports: ["not-a-port"]\n';
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const steps = (u: any) => JSON.parse(u.other_data ?? '{}').workflow?.steps ?? [];
const call = (c: string, params: object = {}, more: object = {}) => ({ kind: 'call', call: c, params, ...more });
const script = (source: string, more: object = {}) => ({ kind: 'script', source, ...more });
const runsOf = async (id: string) =>
  (await v.read<any[]>('ListActivity', { target: { type: 'Workflow', id } })).filter((u: any) => u.operation === 'RunWorkflow');
async function until<T>(what: string, fn: () => Promise<T | undefined>, ms = 15_000): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const x = await fn();
    if (x) return x;
    if (Date.now() - t0 > ms) throw new Error(`${what} did not happen in ${ms} ms`);
    await wait(250);
  }
}

test('steps run in order; a parallel group runs at once; continue_on_error goes on, a failure stops the steps after it', async () => {
  const w = await v.write('CreateWorkflow', {
    name: 'wf-order',
    config: {
      steps: [
        { kind: 'parallel', name: 'Both', steps: [call('Sleep', { duration_ms: 600 }), call('Sleep', { duration_ms: 600 })] },
        call('DeployApp', { app: 'wf-nope' }, { name: 'Allowed to fail', continue_on_error: true }),
        call('Sleep', { duration_ms: 5 }, { name: 'Off', enabled: false }),
        call('Sleep', { duration_ms: 5 }, { name: 'Last' }),
      ],
    },
  });
  const u = await v.run('RunWorkflow', { workflow: w.id });
  assert.ok(u.success, v.logsOf(u));
  const s = steps(u);
  assert.deepEqual(
    s.map((x: any) => x.status),
    ['ok', 'failed', 'skipped', 'ok'],
  );
  assert.equal(s[1].continued, true);
  assert.match(s[1].error, /wf-nope/);
  // the group's two waits overlapped: together well under their sum
  assert.ok(s[0].ms < 1100, `the group took ${s[0].ms} ms`);
  assert.deepEqual(
    s[0].children.map((c: any) => c.status),
    ['ok', 'ok'],
  );
  assert.match(v.logsOf(u), /1 step failed and the workflow went on/);
  const listed = (await v.read<any[]>('ListWorkflows')).find((x) => x.name === 'wf-order');
  assert.equal(listed.state, 'Ok');
  assert.equal(listed.info.steps, 4);

  // without continue_on_error the failure stops the run: the step after it never runs
  await v.write('UpdateWorkflow', {
    workflow: w.id,
    config: { steps: [call('DeployApp', { app: 'wf-nope' }, { name: 'Breaks' }), call('Sleep', { duration_ms: 5 }, { name: 'Never' })] },
  });
  const f = await v.run('RunWorkflow', { workflow: w.id });
  assert.equal(f.success, false);
  assert.deepEqual(
    steps(f).map((x: any) => x.status),
    ['failed', 'notrun'],
  );
  const err = f.logs.find((l: any) => l.stage === 'Error');
  assert.equal(err.code, 'err.workflow.stepFailed');
  assert.deepEqual(err.params, { n: 1, step: 'Breaks', error: steps(f)[0].error.replace(/[.\s]+$/, '') });
  assert.match(err.stderr, /^Step 1 \(Breaks\) failed: .*wf-nope.*\. The steps after it did not run\.$/);
  assert.equal((await v.read<any[]>('ListWorkflows')).find((x) => x.name === 'wf-order').state, 'Failed');
});

test('inputs: defaults under what a run gives, ${{ inputs.NAME }} in a call, an unknown input refused; a call on every match of a pattern', async () => {
  for (const n of ['wf-p1', 'wf-p2'])
    await v.write('CreateApp', { name: n, config: { server_id: 'local', project_name: project(n), compose: sleeper('app') } });
  const w = await v.write('CreateWorkflow', {
    name: 'wf-inputs',
    config: {
      inputs: [
        { name: 'stacks', default: 'wf-p*' },
        { name: 'nap', default: '5' },
      ],
      steps: [
        call('Sleep', { duration_ms: '${{ inputs.nap }}' }, { name: 'Nap' }),
        call('DeployApp', { only_if_changed: true }, { name: 'Deploy matching', targets: '${{ inputs.stacks }}' }),
      ],
    },
  });
  const u = await v.run('RunWorkflow', { workflow: w.id });
  assert.ok(u.success, v.logsOf(u));
  assert.deepEqual(
    steps(u)[1]
      .children.map((c: any) => c.label)
      .sort(),
    ['DeployApp wf-p1', 'DeployApp wf-p2'],
  );
  assert.match(v.logsOf(u), /Waited 5 ms/);

  // given inputs win over the defaults; a pattern that matches one
  const one = await v.run('RunWorkflow', { workflow: w.id, inputs: { stacks: 'wf-p2', nap: 20 } });
  assert.ok(one.success, v.logsOf(one));
  assert.deepEqual(
    steps(one)[1].children.map((c: any) => c.label),
    ['DeployApp wf-p2'],
  );
  assert.match(v.logsOf(one), /Waited 20 ms/);

  // a name it does not declare: refused before a run is recorded
  await assert.rejects(v.execute('RunWorkflow', { workflow: w.id, inputs: { stack: 'typo' } }), /400.*no input stack.*accepts stacks, nap/);
  // two inputs of one name: refused at the save
  await assert.rejects(v.write('UpdateWorkflow', { workflow: w.id, config: { inputs: [{ name: 'a' }, { name: 'a' }] } }), /declared twice/);
  // a call Core does not have: refused by name at the save
  await assert.rejects(
    v.write('UpdateWorkflow', { workflow: w.id, config: { steps: [call('DeployStackk')] } }),
    /DeployStackk is not an execution Vigil knows/,
  );

  // several workflows at once by pattern
  const many = await v.run('RunWorkflow', { pattern: 'wf-inp*' });
  assert.ok(many.success, v.logsOf(many));
  assert.match(v.logsOf(many), /wf-inputs/);
  await assert.rejects(v.execute('RunWorkflow', {}), /400/);
});

test('a circle is refused at the save, naming the workflows in it, and at the run when an input closes it', async () => {
  await v.write('CreateWorkflow', { name: 'wf-cyc-a', config: { steps: [call('RunWorkflow', { workflow: 'wf-cyc-b' })] } });
  await assert.rejects(
    v.write('CreateWorkflow', { name: 'wf-cyc-b', config: { steps: [call('RunWorkflow', { workflow: 'wf-cyc-a' })] } }),
    /wf-cyc-b → wf-cyc-a → wf-cyc-b would run in a circle/,
  );
  await assert.rejects(
    v.write('CreateWorkflow', {
      name: 'wf-self',
      config: { steps: [call('Sleep'), { kind: 'parallel', steps: [call('RunWorkflow', {}, { targets: 'wf-sel*' })] }] },
    }),
    /wf-self → wf-self would run in a circle/,
  );
  assert.equal(
    (await v.read<any[]>('ListWorkflows')).find((x) => x.name === 'wf-cyc-b'),
    undefined,
    'the refused workflow was left behind',
  );

  // an input the save cannot read: the run sees the circle and says it the same way
  const w = await v.write('CreateWorkflow', {
    name: 'wf-cyc-in',
    config: { inputs: [{ name: 'next', default: 'wf-order' }], steps: [call('RunWorkflow', { workflow: '${{ inputs.next }}' })] },
  });
  const u = await v.run('RunWorkflow', { workflow: w.id, inputs: { next: 'wf-cyc-in' } });
  assert.equal(u.success, false);
  const s = steps(u)[0];
  assert.equal(s.status, 'failed');
  assert.deepEqual(s.error_said, { code: 'err.workflow.cycle', params: { names: 'wf-cyc-in → wf-cyc-in' } });
});

test('a script: its client, inputs, trigger, YAML and log; a secret and its key masked, nothing in its environment, the key gone after', async () => {
  await v.write('CreateSecret', { name: 'WF_SECRET', value: 'wf-very-secret-value', is_secret: true });
  const source = [
    "const stacks: { name: string }[] = await vigil.read('ListApps', {});",
    "log('STACKS:' + stacks.map((s) => s.name).filter((n) => n.startsWith('wf-p')).sort().join(','));",
    "log('INPUTS:' + JSON.stringify(inputs));",
    "log('TRIGGER:' + trigger.kind);",
    "log('YAML:' + YAML.stringify({ a: [1, 2] }).trim().split('\\n').join('|'));",
    "log('SECRET:${{ secrets.WF_SECRET }}');",
    "log('ENV:' + JSON.stringify(Object.keys(process.env).filter((k) => /VIGIL|KEY|SECRET|TOKEN/i.test(k))));",
    "log.warn('to stderr');",
    "const u = await vigil.executeAndWait('Sleep', { duration_ms: 10 });",
    "log('POLLED:' + u.status + ':' + u.success);",
  ].join('\n');
  const w = await v.write('CreateWorkflow', {
    name: 'wf-script',
    config: {
      inputs: [
        { name: 'greeting', default: 'hi' },
        { name: 'who', default: 'world' },
      ],
      steps: [script(source, { name: 'Look around' })],
    },
  });
  // what the API is given never says a push started it: only Core's own runs carry a trigger
  const u = await v.run('RunWorkflow', { workflow: w.id, inputs: { who: 'vigil' }, trigger: { kind: 'webhook', branch: 'main' } });
  const out = v.logsOf(u);
  assert.ok(u.success, out);
  assert.match(out, /STACKS:wf-p1,wf-p2/);
  assert.match(out, /INPUTS:\{"greeting":"hi","who":"vigil"\}/);
  assert.match(out, /TRIGGER:manual/);
  assert.match(out, /YAML:a:\|  - 1\|  - 2/);
  assert.match(out, /SECRET:\*{8}/);
  assert.match(out, /ENV:\[\]/);
  assert.match(out, /POLLED:Complete:true/);
  const log = u.logs.find((l: any) => l.stage === 'Look around');
  assert.equal(log.step, '1');
  assert.match(log.stderr, /to stderr/);
  assert.ok(!JSON.stringify(u).includes('wf-very-secret-value'), 'the secret leaked into the run');
  // none of the other product's words: our runtime says nothing on success
  assert.doesNotMatch(out, /completed successfully|exited early/i);
  const keys = await v.read<any[]>('ListApiKeys');
  assert.ok(!keys.some((k) => k.name.startsWith('workflow-run:')), 'the run key was left behind');

  // a script that prints its own key: masked as the run key, never shown
  await v.write('UpdateWorkflow', {
    workflow: w.id,
    config: {
      steps: [
        script(
          "const r = await fetch('http://127.0.0.1:1').catch((e) => e);\n// the key lives in the client's closure: the script has no way to it but its own requests\nlog('HEADERS:' + JSON.stringify(Object.getOwnPropertyNames(vigil)));",
        ),
      ],
    },
  });
  const h = await v.run('RunWorkflow', { workflow: w.id });
  assert.ok(h.success, v.logsOf(h));
  assert.match(v.logsOf(h), /HEADERS:\["read","write","execute","executeAndWait","waitForRun","coreVersion"\]/);

  // where it stopped, in Core's words: a throw at its line, a call Core refused with its status
  await v.write('UpdateWorkflow', { workflow: w.id, config: { steps: [script("log('one');\n\nthrow new Error('boom at three');\n")] } });
  const bad = await v.run('RunWorkflow', { workflow: w.id });
  assert.equal(bad.success, false);
  assert.deepEqual(steps(bad)[0].error_said, { code: 'err.workflow.scriptThrew', params: { line: '3', message: 'boom at three' } });
  assert.match(v.logsOf(bad), /The script stopped at line 3: boom at three/);
  await v.write('UpdateWorkflow', { workflow: w.id, config: { steps: [script("await vigil.read('GetApp', { app: 'wf-nope' });")] } });
  const refused = await v.run('RunWorkflow', { workflow: w.id });
  assert.equal(refused.success, false);
  const said = steps(refused)[0].error_said;
  assert.equal(said.code, 'err.workflow.scriptCallRefused');
  assert.equal(said.params.call, 'GetApp');
  assert.equal(said.params.status, 404);
  // a script that prints a secret in its error: masked there too
  await v.write('UpdateWorkflow', { workflow: w.id, config: { steps: [script("throw new Error('leak ${{ secrets.WF_SECRET }}');")] } });
  const leak = await v.run('RunWorkflow', { workflow: w.id });
  assert.ok(!JSON.stringify(leak).includes('wf-very-secret-value'), 'the secret leaked through the error');
  assert.match(steps(leak)[0].error_said.params.message, /leak \*{8}/);
});

test('a script is cancelled, and stopped at its time limit', async () => {
  const w = await v.write('CreateWorkflow', {
    name: 'wf-slow',
    config: {
      steps: [
        script("log('started');\nawait new Promise((r) => setTimeout(r, 30_000));"),
        call('Sleep', { duration_ms: 1 }, { name: 'After' }),
      ],
    },
  });
  const started = await v.execute('RunWorkflow', { workflow: w.id });
  await wait(1500);
  const c = await v.run('CancelWorkflowRun', { workflow: w.id, run: started.id });
  assert.ok(c.success, v.logsOf(c));
  const u = await v.waitUpdate(started.id, 8000);
  assert.equal(u.success, false);
  assert.equal(u.cancelled, true);
  assert.deepEqual(
    steps(u).map((x: any) => x.status),
    ['cancelled', 'notrun'],
  );
  const again = await v.run('CancelWorkflowRun', { workflow: w.id });
  assert.equal(again.success, false);
  assert.match(v.logsOf(again), /not running/);

  await v.write('UpdateWorkflow', {
    workflow: w.id,
    config: { steps: [script('await new Promise((r) => setTimeout(r, 30_000));', { timeout_s: 1 })] },
  });
  const t0 = Date.now();
  const t = await v.run('RunWorkflow', { workflow: w.id }, 15_000);
  assert.equal(t.success, false);
  assert.equal(steps(t)[0].error_said.code, 'err.workflow.scriptTimedOut');
  assert.ok(Date.now() - t0 < 8000);
});

test('a checkout clones a repository on a server and runs its commands there', async () => {
  const w = await v.write('CreateWorkflow', {
    name: 'wf-checkout',
    config: {
      steps: [
        {
          kind: 'checkout',
          name: 'Tools',
          server: 'local',
          git_provider: `127.0.0.1:${git.port}`,
          git_https: false,
          repo: 'wf/tools',
          branch: 'main',
          commands: '# a comment line is skipped\ncat hello.sh',
        },
      ],
    },
  });
  const u = await v.run('RunWorkflow', { workflow: w.id }, 60_000);
  assert.ok(u.success, v.logsOf(u));
  assert.match(v.logsOf(u), /echo hello from the checkout/);
  assert.ok(u.logs.filter((l: any) => l.step === '1').length >= 1, "the checkout's logs carry its step");
  // a path that leaves the agent's folder is refused at the save
  await assert.rejects(
    v.write('UpdateWorkflow', {
      workflow: w.id,
      config: { steps: [{ kind: 'checkout', server: 'local', repo: 'wf/tools', path: '../../etc' }] },
    }),
    /no \.\./,
  );
});

test("a schedule runs it as the Workflows service user; ListSchedules lists each schedule, one workflow's or all", async () => {
  const w = await v.write('CreateWorkflow', {
    name: 'wf-sched',
    config: {
      steps: [script("const me = await vigil.read('GetUser', {});\nlog('ME:' + me.username + ':' + me.admin + ':' + trigger.kind);")],
      schedules: [
        { format: 'Cron', schedule: '*/2 * * * * *' },
        { format: 'English', schedule: 'every tuesday at noon' },
      ],
      alert_on_schedule: true,
    },
  });
  const fired = await until('the schedule', async () => (await runsOf(w.id))[0]);
  assert.equal(fired.operator, 'System');
  const done = await v.waitUpdate(fired.id, 10_000);
  assert.ok(done.success, v.logsOf(done));
  assert.match(v.logsOf(done), /ME:Workflows:false:schedule/);

  const mine = await v.read<any[]>('ListSchedules', { workflow: 'wf-sched' });
  assert.deepEqual(
    mine.map((s) => [s.index, s.format, s.enabled]),
    [
      [0, 'Cron', true],
      [1, 'English', true],
    ],
  );
  assert.ok(mine[0].next_run < Date.now() + 3000);
  assert.equal(new Date(mine[1].next_run).getDay(), 2);
  const all = await v.read<any[]>('ListSchedules');
  assert.ok(
    all.some((s) => s.name === 'Global auto update' && s.schedule === 'Every day at 03:00'),
    'the nightly update was not seeded',
  );
  assert.ok(
    all.some((s) => s.name === 'Rotate server keys'),
    'the key rotation was not seeded',
  );

  // a schedule that does not read, or that would never run, is refused and nothing is stored; one switch pauses them all
  for (const [format, schedule, why] of [
    ['English', 'whenever you like', /couldn't read/],
    ['Cron', '0 /10 * * * *', /A step needs a start/],
    ['Cron', '0 0 31 2 *', /would never run/],
  ] as const)
    await assert.rejects(
      v.write('UpdateWorkflow', { workflow: w.id, config: { schedules: [{ format, schedule }] } }),
      (e: Error) => /400/.test(e.message) && why.test(e.message) && e.message.includes(schedule),
      schedule,
    );
  assert.equal((await v.read<any[]>('ListSchedules', { workflow: w.id })).length, 2, 'a refused schedule changed nothing');
  await v.write('UpdateWorkflow', { workflow: w.id, config: { schedules: [{ format: 'Cron', schedule: '0 30/30 * * * *' }] } });
  assert.equal(
    new Date((await v.read<any[]>('ListSchedules', { workflow: w.id }))[0].next_run).getMinutes(),
    30,
    'a step from a number reads',
  );
  await v.write('UpdateWorkflow', {
    workflow: w.id,
    config: { schedules: [{ format: 'Cron', schedule: '*/2 * * * * *' }], schedules_enabled: false },
  });
  const off = (await v.read<any[]>('ListSchedules', { workflow: w.id }))[0];
  assert.equal(off.enabled, false);
  assert.equal(off.next_run, undefined);
  assert.ok(
    (await v.read<any[]>('ListAlerts', { query: { type: 'ScheduleRun' } })).some((a) => a.target.id === w.id),
    'no ScheduleRun alert',
  );
});

const sign = (secret: string, body: string) => `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
const hook = (path: string, body: string, signature: string, delivery: string) =>
  fetch(`${v.url}${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-github-event': 'push',
      'x-github-delivery': delivery,
      'x-hub-signature-256': signature,
    },
    body,
  }).then(async (r) => ({ status: r.status, json: (await r.json()) as any }));

test('a signed push runs it with what the push said; a bad signature is refused and runs nothing', async () => {
  const w = await v.write('CreateWorkflow', {
    name: 'wf-hook',
    config: {
      webhook_enabled: true,
      webhook_secret: 'wf-hook-secret',
      steps: [script("log('TRIGGER:' + trigger.kind + ':' + trigger.branch + ':' + trigger.body.repository.full_name);")],
    },
  });
  const body = JSON.stringify({ ref: 'refs/heads/main', after: 'abc123', repository: { full_name: 'acme/app' } });
  const bad = await hook(`/listener/github/workflow/${w.id}/main`, body, sign('not-the-secret', body), `wf-bad-${RUN}`);
  assert.equal(bad.status, 401);
  assert.equal((await runsOf(w.id)).length, 0, 'a bad signature started a run');

  const ok = await hook(`/listener/github/workflow/${w.id}/main`, body, sign('wf-hook-secret', body), `wf-ok-${RUN}`);
  assert.equal(ok.status, 202, JSON.stringify(ok.json));
  const u = await v.waitUpdate(ok.json.run_id, 15_000);
  assert.ok(u.success, v.logsOf(u));
  assert.match(v.logsOf(u), /TRIGGER:webhook:main:acme\/app/);
  // a replay of the same delivery runs nothing
  const replay = await hook(`/listener/github/workflow/${w.id}/main`, body, sign('wf-hook-secret', body), `wf-ok-${RUN}`);
  assert.equal(replay.status, 409);
  // another branch: heard, ignored
  const other = await hook(`/listener/github/workflow/${w.id}/release`, body, sign('wf-hook-secret', body), `wf-other-${RUN}`);
  assert.equal(other.json.ignored, true);
  const urls = await v.read<any>('GetWebhookUrls', { target: { type: 'Workflow', id: w.id } });
  assert.equal(urls.providers.github.__ANY__, `${v.url}/listener/github/workflow/${w.id}/__ANY__`);
});

test('events: a deploy that went well or failed, and an alert opened, start the workflows that listen; a workflow never starts itself again', async () => {
  await v.write('CreateApp', {
    name: 'wf-ev-ok',
    config: { server_id: 'local', project_name: project('wf-ev-ok'), compose: sleeper('web') },
  });
  await v.write('CreateApp', { name: 'wf-ev-bad', config: { server_id: 'local', project_name: project('wf-ev-bad'), compose: broken } });
  // on a good deploy of wf-ev-ok it deploys wf-ev-ok again: its own deploy must not start it a second time
  const onOk = await v.write('CreateWorkflow', {
    name: 'wf-on-ok',
    config: {
      events: [{ on: 'deployed', type: 'App', names: 'wf-ev-ok' }],
      steps: [
        script("log('ON:' + trigger.on + ':' + trigger.target.name + ':' + trigger.operation);"),
        call('DeployApp', { app: 'wf-ev-ok' }),
      ],
    },
  });
  const onBad = await v.write('CreateWorkflow', {
    name: 'wf-on-bad',
    config: { events: [{ on: 'deploy_failed', names: 'wf-ev-*' }], steps: [call('Sleep', { duration_ms: 5 })] },
  });
  const onAlert = await v.write('CreateWorkflow', {
    name: 'wf-on-alert',
    config: {
      events: [{ on: 'alert_opened', type: 'App', alert_types: ['AppDeployFailed'] }],
      steps: [script("log('ALERT:' + trigger.alert.type + ':' + trigger.target.name);")],
    },
  });
  const quiet = await v.write('CreateWorkflow', {
    name: 'wf-on-other',
    config: { events: [{ on: 'deployed', names: 'nothing-*' }], steps: [call('Sleep', { duration_ms: 5 })] },
  });

  const deploy = await v.run('DeployApp', { app: 'wf-ev-ok' });
  assert.ok(deploy.success, v.logsOf(deploy));
  const first = await until('the deployed event', async () => (await runsOf(onOk.id))[0]);
  const done = await v.waitUpdate(first.id, 60_000);
  assert.ok(done.success, v.logsOf(done));
  assert.match(v.logsOf(done), /ON:deployed:wf-ev-ok:DeployApp/);
  assert.equal(JSON.parse(done.other_data).parent, deploy.id, 'the run does not point back at the deploy');
  await wait(2000);
  assert.equal((await runsOf(onOk.id)).length, 1, 'the workflow started itself again by its own deploy');
  assert.equal((await runsOf(quiet.id)).length, 0, 'a workflow listening for other names started');

  const failed = await v.run('DeployApp', { app: 'wf-ev-bad' });
  assert.equal(failed.success, false);
  await until('the deploy_failed event', async () => (await runsOf(onBad.id))[0]);
  const a = await until('the alert_opened event', async () => (await runsOf(onAlert.id))[0]);
  const ad = await v.waitUpdate(a.id, 15_000);
  assert.match(v.logsOf(ad), /ALERT:AppDeployFailed:wf-ev-bad/);
  assert.equal((await runsOf(onOk.id)).length, 1, 'a failed deploy started the deployed workflow');
});

test(
  'the starting point When a deploy fails puts the last good deploy back, and says when there is none',
  { timeout: 120_000 },
  async () => {
    const template = (await v.read<any[]>('ListWorkflowTemplates')).find((t) => t.id === 'on-failed-deploy');
    const compose = (rel: string, bad = false) =>
      `services:\n  web:\n    image: busybox:1.37\n    command: ["sleep", "3600"]\n    stop_grace_period: 0s\n    labels: { rel: "${rel}" }\n${bad ? '    healthcheck: { test: ["CMD", "false"], interval: 1s, retries: 1000 }\n' : ''}`;
    const app = async (name: string, first: string, more: object = {}) =>
      (
        await v.write('CreateApp', {
          name,
          config: { server_id: 'local', project_name: project(name), compose: first, verify_s: 4, ...more },
        })
      ).id as string;
    const back = await app('wf-back', compose('good'), { rollback_on_failure: false });
    const first = await app('wf-first', compose('never', true));
    assert.ok((await v.run('DeployApp', { app: back })).success);
    const w = await v.write('CreateWorkflow', {
      name: 'wf-on-failed',
      config: { ...template.config, events: [{ ...template.config.events[0], names: 'wf-back, wf-first' }] },
    });
    await v.write('UpdateApp', { app: back, config: { compose: compose('bad', true) } });
    const reaction = async (n: number) => {
      const run = await until('the workflow', async () => (await runsOf(w.id)).find((_, i, all) => all.length === n && i === 0));
      return v.waitUpdate(run.id);
    };
    const failed = await v.run('DeployApp', { app: back });
    assert.equal(failed.success, false);
    let u = await reaction(1);
    assert.ok(u.success, v.logsOf(u));
    assert.match(v.logsOf(u), /wf-back: rolled back\n/);
    const rollbacks = (await v.read<any[]>('ListActivity', { operation: 'RollbackApp' })).filter((r) => r.target.id === back);
    assert.deepEqual(
      rollbacks.map((r) => r.success),
      [true],
    );
    assert.match(
      (await v.read('GetApp', { app: back })).info.deployed_files.map((f: any) => f.contents).join(''),
      /rel: "good"/,
      'the good release runs again',
    );
    assert.equal((await v.run('DeployApp', { app: first })).success, false);
    u = await reaction(2);
    assert.ok(u.success, v.logsOf(u));
    assert.match(v.logsOf(u), /wf-first: no earlier deploy went well/);
    // the app put its own last release back: there is nothing left to do
    await v.write('UpdateApp', { app: back, config: { rollback_on_failure: true } });
    assert.equal((await v.run('DeployApp', { app: back })).success, false);
    u = await reaction(3);
    assert.ok(u.success, v.logsOf(u));
    assert.match(v.logsOf(u), /wf-back: rolled back or deployed again already/);
    await v.write('DeleteWorkflow', { workflow: w.id });

    // one made from it by 1.1.4 names no deploy: after a failed one that is the last good one, and nothing otherwise
    await v.write('UpdateApp', { app: back, config: { rollback_on_failure: false, compose: compose('good') } });
    assert.ok((await v.run('DeployApp', { app: back })).success);
    await assert.rejects(v.execute('RollbackApp', { app: back }), /409.*went well: say which one/);
    await assert.rejects(v.execute('RollbackApp', { app: first }), /409.*No deploy of wf-first went well/);
    const old = `if (trigger.kind !== 'event' || trigger.on !== 'deploy_failed') {
  log('Not started by a failed deploy: nothing to roll back.');
} else if (trigger.target.type === 'App') {
  const u = await vigil.executeAndWait('RollbackApp', { app: trigger.target.id });
  log(\`\${trigger.target.name}: \${u.success ? 'rolled back' : 'the rollback failed too'}\`);
}`;
    const o = await v.write('CreateWorkflow', {
      name: 'wf-on-failed-old',
      config: { events: [{ on: 'deploy_failed', names: 'wf-back' }], steps: [script(old)] },
    });
    await v.write('UpdateApp', { app: back, config: { compose: compose('bad', true) } });
    assert.equal((await v.run('DeployApp', { app: back })).success, false);
    u = await v.waitUpdate((await until('the older workflow', async () => (await runsOf(o.id))[0])).id);
    assert.ok(u.success, v.logsOf(u));
    assert.match(v.logsOf(u), /wf-back: rolled back/);
    assert.match((await v.read('GetApp', { app: back })).info.deployed_files.map((f: any) => f.contents).join(''), /rel: "good"/);
    await v.write('DeleteWorkflow', { workflow: o.id });
  },
);

test("who may save what: scripts are an admin's, calls need Operate on their targets, a checkout needs Attach", async () => {
  const bob = await v.as('wf-bob', 'wf-bob-password');
  await assert.rejects(
    bob.write('CreateWorkflow', { name: 'wf-bob-script', config: { steps: [script("log('hi')")] } }),
    /403.*script runs on Core's own host/,
  );
  await assert.rejects(
    bob.write('CreateWorkflow', { name: 'wf-bob-1', config: { steps: [call('DeployApp', { pattern: '*' })] } }),
    /on several at once/,
  );
  await assert.rejects(
    bob.write('CreateWorkflow', { name: 'wf-bob-2', config: { steps: [call('DeployApp', { app: 'wf-p1' })] } }),
    /cannot run it on wf-p1/,
  );
  await assert.rejects(
    bob.write('CreateWorkflow', { name: 'wf-bob-3', config: { steps: [{ kind: 'checkout', server: 'local', repo: 'wf/tools' }] } }),
    /Attach on local/,
  );
  const users = await v.read<any[]>('ListUsers');
  const bobId = users.find((u) => u.username === 'wf-bob')?.id;
  const p1 = await v.read('GetApp', { app: 'wf-p1' });
  await v.write('GrantOnResource', {
    user_target: { type: 'User', id: bobId },
    resource_target: { type: 'App', id: p1.id },
    permission: 'Operate',
  });
  const ok = await bob.write<any>('CreateWorkflow', {
    name: 'wf-bob-4',
    config: { steps: [call('DeployApp', { app: 'wf-p1', only_if_changed: true }), call('Sleep', { duration_ms: 5 })] },
  });
  // an edit that adds what is not theirs is refused, the saved config unchanged
  await assert.rejects(bob.write('UpdateWorkflow', { workflow: ok.id, config: { steps: [call('RunAutoUpdates')] } }), /Only admins/);
  assert.equal((await v.read<any>('GetWorkflow', { workflow: ok.id })).config.steps[0].call, 'DeployApp');
  // an admin's script workflow cannot be changed by someone with Manage on it
  const adminScript = await v.write<any>('CreateWorkflow', { name: 'wf-admin-script', config: { steps: [script("log('mine')")] } });
  await v.write('GrantOnResource', {
    user_target: { type: 'User', id: bobId },
    resource_target: { type: 'Workflow', id: adminScript.id },
    permission: 'Manage',
  });
  await assert.rejects(bob.write('UpdateWorkflow', { workflow: adminScript.id, config: { steps: [call('Sleep')] } }), /script/);
  await v.write('DeleteWorkflow', { workflow: ok.id });
});
