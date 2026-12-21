/**
 * A real Core with its own agent: a secret's value filled into a workflow's script is text, never code; an input
 * filled into a checkout's commands is one plain word, never shell; what a script says of how it ended is masked like
 * what it prints; an email a provider calls unverified finds no provisioned account; a limited API key reads no run of
 * a resource outside it because its person started that run.
 *
 * Nothing is made on the dind: the scripts run on Core's host, the checkout on Core's own agent from a git host on
 * loopback (git-http.ts), the provider is the stand-in (fake-idp.ts).
 *
 *   node --test packages/core/test/script-and-checkout-injection.test.ts
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { Browser, startFakeIdp } from './fake-idp.ts';
import { gitHost } from './git-http.ts';
import { RUN, startCore } from './helpers.ts';
import { okta } from './scim-fixtures.ts';

const P = `p25-${RUN}`;
const git = await gitHost();
git.repo('p25/tools', { main: { 'README.md': 'tools\n' } });
const v = await startCore({ env: { VIGIL_ENABLE_NEW_USERS: 'true' } });
const CLIENT = { client_id: 'vigil-test', client_secret: 'p25-client-secret' };
const idp = await startFakeIdp({ ...CLIENT, redirect_uris: () => [`${v.url}/auth/sso/p25dir/callback`] });
after(async () => {
  await v.stop();
  await idp.stop();
  await git.close();
});

const script = (source: string, more: object = {}) => ({ kind: 'script', source, ...more });
const steps = (u: any) => JSON.parse(u.other_data ?? '{}').workflow?.steps ?? [];
const hex = (s: string) => Buffer.from(s, 'utf8').toString('hex');
async function person(name: string) {
  const password = `${name}-password-1`;
  const u = await v.write<any>('CreateLocalUser', { username: name, password });
  return { id: u.id as string, client: await v.as(name, password) };
}
const grant = (user: string, type: string, id: string, permission: string) =>
  v.write('GrantOnResource', { user_target: { type: 'User', id: user }, resource_target: { type, id }, permission });

test("a secret's value filled into a script is text, never code: whoever may set a secret an admin's script names runs nothing on Core's host", async () => {
  // someone who looks after one folder of secrets, and nothing else: no admin, no workflow of their own
  const eve = await person(`${P}-eve`);
  await v.write('SetSecretGrant', { subject: { type: 'User', id: eve.id }, pattern: '*:/p25/**', level: 'Manage' });
  // values that end the string they are written in, each for one way of writing a string, and run a line of their own
  const marker = 'P25-RAN-AS-CODE';
  const values = {
    SINGLE: `x'; log('${marker}-single'); '`,
    DOUBLE: `x"; log("${marker}-double"); "`,
    TEMPLATE: 'x`; log(`' + marker + '-template`); `${1}',
    LINES: `first\nsecond \\ back\u2028slash $& \${{ x }}`,
    BARE: `1; log('${marker}-bare')`,
  };
  for (const [name, value] of Object.entries(values))
    await eve.client.write('CreateSecret', { path: '/p25', name, value, is_secret: true });
  const strings = [
    "const single = '${{ secrets['/p25/SINGLE'] }}';",
    'const double = "${{ secrets[\'/p25/DOUBLE\'] }}";',
    "const template = `${{ secrets['/p25/TEMPLATE'] }}`;",
    'const same = (s: string, want: string) => Buffer.from(s, "utf8").toString("hex") === want;',
    `log('SINGLE:' + same(single, '${hex(values.SINGLE)}'));`,
    `log('DOUBLE:' + same(double, '${hex(values.DOUBLE)}'));`,
    `log('TEMPLATE:' + same(template, '${hex(values.TEMPLATE)}'));`,
  ];
  const w = await v.write<any>('CreateWorkflow', { name: `${P}-m1`, config: { steps: [script(strings.join('\n'))] } });
  const u = await v.run('RunWorkflow', { workflow: w.id }, 60_000);
  const out = v.logsOf(u);
  assert.ok(!out.includes(marker), `a secret's value ran as code in the script:\n${out}`);
  assert.ok(u.success, out);
  // the script got every value exactly as it was set
  for (const k of ['SINGLE', 'DOUBLE', 'TEMPLATE'])
    assert.match(out, new RegExp(`${k}:true`), `${k} did not arrive as it was set:\n${out}`);

  // a value of several lines, backslashes and a line separator, in a string and in a comment: the same text, and the
  // lines after it are still the script's own
  const lines = [
    "const lines = '${{ secrets['/p25/LINES'] }}';",
    "// a comment: ${{ secrets['/p25/LINES'] }}",
    `log('LINES:' + (Buffer.from(lines, 'utf8').toString('hex') === '${hex(values.LINES)}'));`,
  ];
  await v.write('UpdateWorkflow', { workflow: w.id, config: { steps: [script(lines.join('\n'))] } });
  const l = await v.run('RunWorkflow', { workflow: w.id }, 60_000);
  assert.ok(l.success, v.logsOf(l));
  assert.match(v.logsOf(l), /LINES:true/);

  // written outside any string, a value is still no code: the script does not read, and nothing of the value runs
  await v.write('UpdateWorkflow', {
    workflow: w.id,
    config: { steps: [script("const n = ${{ secrets['/p25/BARE'] }};\nlog('P25-WENT-ON');")] },
  });
  const bare = await v.run('RunWorkflow', { workflow: w.id }, 60_000);
  assert.ok(!v.logsOf(bare).includes(marker), `a secret's value written outside a string ran as code:\n${v.logsOf(bare)}`);
  assert.equal(bare.success, false);
  assert.ok(!/^P25-WENT-ON$/m.test(v.logsOf(bare)), v.logsOf(bare));
  // the line the error shows is the script's as written: the value in it is masked there too
  assert.ok(!/RAN.{0,2}AS.{0,2}CODE/.test(JSON.stringify(bare)), `the run shows the value as the source holds it: ${v.logsOf(bare)}`);
});

test("an input filled into a checkout's commands is one plain word: whoever may run the workflow gets no shell on its server", async () => {
  const w = await v.write<any>('CreateWorkflow', {
    name: `${P}-m2`,
    config: {
      inputs: [{ name: 'tag', default: 'v1.0.0' }],
      steps: [
        {
          kind: 'checkout',
          name: 'Tools',
          server: 'local',
          git_provider: `127.0.0.1:${git.port}`,
          git_https: false,
          repo: 'p25/tools',
          branch: 'main',
          commands: 'echo "tag=${{ inputs.tag }}"\necho bare=${{ inputs.tag }}',
        },
      ],
    },
  });
  // someone who may run it and run things on the server, with no shell there (no Terminal, no Attach, no Manage)
  const bob = await person(`${P}-bob`);
  const local = await v.read<any>('GetServer', { server: 'local' });
  await grant(bob.id, 'Workflow', w.id, 'Operate');
  await grant(bob.id, 'Server', local.id, 'Operate');
  const wait = async (id: string) => v.waitUpdate(id, 60_000);

  // a plain word is filled in as before
  const fine = await wait((await bob.client.execute<any>('RunWorkflow', { workflow: w.id, inputs: { tag: 'v1.2.3-rc.1' } })).id);
  assert.ok(fine.success, v.logsOf(fine));
  assert.match(v.logsOf(fine), /tag=v1\.2\.3-rc\.1/);
  assert.match(v.logsOf(fine), /bare=v1\.2\.3-rc\.1/);

  // shell in an input: out of the quotes, a command of its own, a substitution
  for (const tag of [
    'x"; echo P25-SHELL-$((40+2)); "',
    'x; echo P25-SHELL-$((40+2))',
    '$(echo P25-SHELL-$((40+2)))',
    '`echo P25-SHELL-42`',
    'a b',
    '-rf',
  ]) {
    const u = await wait((await bob.client.execute<any>('RunWorkflow', { workflow: w.id, inputs: { tag } })).id);
    const out = v.logsOf(u);
    assert.ok(!/P25-SHELL-42/.test(out), `an input ran as shell on the server (${tag}):\n${out}`);
    assert.equal(u.success, false, `the checkout ran with ${JSON.stringify(tag)} in its commands:\n${out}`);
    assert.equal(steps(u)[0].error_said?.code, 'err.workflow.inputNotPlain', out);
    assert.ok(!/tag=/.test(out), `the commands ran:\n${out}`);
  }
});

test('what a script says of how it ended is masked like what it prints: no secret leaves through the result channel', async () => {
  await v.write('CreateSecret', { path: '/p25', name: 'REPORT', value: 'p25-report-secret-value', is_secret: true });
  const source = [
    "const fs = await import('node:fs');",
    "const s = '${{ secrets['/p25/REPORT'] }}';",
    "fs.writeSync(3, JSON.stringify({ kind: 'call', call: 'Call ' + s, status: 'status ' + s, message: 'said' }) + '\\n');",
    'process.exit(1);',
  ].join('\n');
  const w = await v.write<any>('CreateWorkflow', { name: `${P}-l1`, config: { steps: [script(source)] } });
  const u = await v.run('RunWorkflow', { workflow: w.id }, 60_000);
  assert.equal(u.success, false);
  assert.ok(!JSON.stringify(u).includes('p25-report-secret-value'), `the run shows the secret: ${JSON.stringify(u).slice(0, 2000)}`);
  // and a line that is no call's (a line number that is text) is told as text never was
  await v.write('UpdateWorkflow', {
    workflow: w.id,
    config: {
      steps: [
        script(
          [
            "const fs = await import('node:fs');",
            "const s = '${{ secrets['/p25/REPORT'] }}';",
            "fs.writeSync(3, JSON.stringify({ kind: 'threw', message: 'm', line: s }) + '\\n');",
            'process.exit(1);',
          ].join('\n'),
        ),
      ],
    },
  });
  const t = await v.run('RunWorkflow', { workflow: w.id }, 60_000);
  assert.equal(t.success, false);
  assert.ok(!JSON.stringify(t).includes('p25-report-secret-value'), `the run shows the secret: ${JSON.stringify(t).slice(0, 2000)}`);
});

test('an email the provider says is not verified finds no provisioned account', async () => {
  await v.write('CreateSignInProvider', {
    kind: 'oidc',
    issuer: idp.base,
    ...CLIENT,
    scopes: 'openid email profile',
    first_sign_in: 'no_access',
    enabled: true,
    id: 'p25dir',
    name: 'P25 directory',
    link_provisioned: true,
  });
  const token = (await v.write<any>('CreateScimConnection', { name: `${P}-idp` })).token as string;
  const name = `${P}-prov@example.com`;
  const made = await fetch(`${v.url}/scim/v2/Users`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/scim+json' },
    body: JSON.stringify(okta.createUser(name, { given: 'Pia', family: 'Provisioned' })),
  });
  assert.equal(made.status, 201);
  const id = ((await made.json()) as { id: string }).id;
  const me = (b: Browser) =>
    b
      .fetch('/auth/me')
      .then((r) => r.json() as Promise<any>)
      .then((x) => x.user);
  const linked = async () => ((await v.read<any>('FindUser', { user: id })).identities as any[]).map((i) => i.provider_id);

  // someone at the provider typed a colleague's address as their own; the provider says it never checked it
  idp.user = { sub: 'sub-mallory', email: name, email_verified: false, preferred_username: 'mallory' };
  const mallory = new Browser(v.url);
  await mallory.sso('p25dir');
  assert.notEqual((await me(mallory))?.id, id, 'an unverified email signed in as the provisioned account');
  assert.deepEqual(await linked(), [], 'an unverified email was linked to the provisioned account');

  // the person themselves, their address verified (or the provider says nothing of it): linked as before
  idp.user = { sub: 'sub-pia', email: name, email_verified: true, preferred_username: 'pia' };
  const pia = new Browser(v.url);
  await pia.sso('p25dir');
  assert.equal((await me(pia)).id, id);
  assert.deepEqual(await linked(), ['p25dir']);
});

test('a limited API key reads no run of a resource outside it, though its person started that run', async () => {
  const inside = await v.write<any>('CreateWorkflow', {
    name: `${P}-l3-in`,
    config: { steps: [{ kind: 'call', call: 'Sleep', params: { duration_ms: 1 } }] },
  });
  const outside = await v.write<any>('CreateWorkflow', {
    name: `${P}-l3-out`,
    config: { steps: [{ kind: 'call', call: 'Sleep', params: { duration_ms: 1 } }] },
  });
  const carol = await person(`${P}-carol`);
  await grant(carol.id, 'Workflow', inside.id, 'Operate');
  await grant(carol.id, 'Workflow', outside.id, 'Operate');
  const theirs = await v.waitUpdate((await carol.client.execute<any>('RunWorkflow', { workflow: outside.id })).id, 30_000);
  assert.ok(theirs.success);
  // a key of theirs that reaches the other workflow only
  const key = await carol.client.write<{ key: string; secret: string }>('CreateApiKey', {
    name: `${P}-l3`,
    access: 'Operate',
    resources: [{ type: 'Workflow', id: inside.id }],
  });
  const asKey = async (name: string, params: object) => {
    const r = await fetch(`${v.url}/api/v1/${name}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': key.key, 'x-api-secret': key.secret },
      body: JSON.stringify(params),
    });
    return { status: r.status, body: (await r.json()) as any };
  };
  assert.equal((await asKey('GetWorkflow', { workflow: outside.id })).status, 403, 'the key reaches the workflow it should not');
  const got = await asKey('GetRun', { id: theirs.id });
  assert.equal(got.status, 403, `the key read a run of a workflow outside it: ${JSON.stringify(got.body).slice(0, 300)}`);
  // what it starts itself it still follows: one workflow inside it, and several at once (a run on Core that is its own)
  const own = await asKey('RunWorkflow', { workflow: inside.id });
  assert.equal(own.status, 200, JSON.stringify(own.body));
  assert.equal((await asKey('GetRun', { id: own.body.id })).status, 200);
  const many = await asKey('RunWorkflow', { workflows: [inside.id] });
  assert.equal(many.status, 200, JSON.stringify(many.body));
  assert.equal((await asKey('GetRun', { id: many.body.id })).status, 200);
});
