/**
 * On a real Core: an image update check asks the engine about an image only, a provisioning connection turns on only
 * the accounts it may, a blueprint's script steps need an admin's switch, and Core's own agent gets no cloud
 * credentials from Core's environment. The agent's side is in agent/internal (image_check_test.go and friends).
 *
 *   node --test packages/core/test/image-checks-scim-blueprints.test.ts
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { RUN, startCore } from './helpers.ts';
import { okta } from './scim-fixtures.ts';

const P = `p26-${RUN}`;
const v = await startCore({});
after(async () => {
  await v.stop();
});

async function person(name: string) {
  const password = `${name}-password-1`;
  const u = await v.write<any>('CreateLocalUser', { username: name, password });
  return { id: u.id as string, client: await v.as(name, password) };
}
const grant = (user: string, type: string, id: string, permission: string) =>
  v.write('GrantOnResource', { user_target: { type: 'User', id: user }, resource_target: { type, id }, permission });
const refused = async (f: () => Promise<unknown>): Promise<{ status?: number; code?: string; message: string }> => {
  try {
    await f();
  } catch (e) {
    return e as { status?: number; code?: string; message: string };
  }
  return assert.fail('it was not refused');
};

test("an image update check takes an image reference and nothing else: a server's viewer makes its agent ask the engine for no other path", async () => {
  const local = (await v.read<any[]>('ListServers')).find((s) => s.name === 'local');
  const viewer = await person(`${P}-viewer`);
  await grant(viewer.id, 'Server', local.id, 'View');
  // what the agent would put into the engine's address: Docker answers a path with dot segments with a redirect to
  // the cleaned one, and the old agent followed it and read the whole answer (a container's export) into memory
  for (const image of ['../containers/anything/export?x=:1', 'x/../../images/get?names=busybox&x=:1', '../events#:1', '-x', 'a b:1']) {
    const e = await refused(() => viewer.client.read('CheckImageForUpdate', { server: local.id, image }));
    assert.match(String(e.message), /not an image reference/i, `${image}: ${e.message}`);
  }
  // an image is still asked about (the dind has no route to a registry: the answer is the engine's own words)
  const r = await viewer.client.read<any>('CheckImageForUpdate', { server: local.id, image: 'registry.invalid/acme/web:1.2' });
  assert.equal(r.update_available, false);
});

test('a provisioning connection turns on only an account it turned off or made: one that waits for an admin stays waiting', async () => {
  // a connection that manages every account (an admin says so): the one that could take an account over
  const token = (await v.write<any>('CreateScimConnection', { name: `${P}-idp`, manage_all: true })).token as string;
  const scim = (method: string, path: string, body?: unknown) =>
    fetch(`${v.url}/scim/v2${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/scim+json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  // someone signed up and waits for an admin (sign-ups need approval here)
  const name = `${P}-waits`;
  const signed = await fetch(`${v.url}/auth/signup`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: v.url },
    body: JSON.stringify({ username: name, password: `${name}-password-1` }),
  });
  assert.equal(((await signed.json()) as { pending?: boolean }).pending, true);
  const id = (await v.read<any>('FindUser', { user: name })).id as string;
  // the connection takes the account over (any change does) and then says it is active, as Okta does
  const first = await scim('PATCH', `/Users/${id}`, okta.reactivate);
  const second = await scim('PATCH', `/Users/${id}`, okta.reactivate);
  assert.equal(
    (await v.read<any>('FindUser', { user: name })).enabled,
    false,
    'a provisioning connection approved an account that waits for an admin',
  );
  assert.equal(first.status, 409);
  assert.equal(second.status, 409);
  // an account the connection made inactive is its own to turn on
  const made = await scim('POST', '/Users', { ...okta.createUser(`${P}-later@example.com`), active: false });
  assert.equal(made.status, 201);
  const mine = (await made.json()) as { id: string; active: boolean };
  assert.equal(mine.active, false);
  const on = await scim('PATCH', `/Users/${mine.id}`, okta.reactivate);
  assert.equal(on.status, 200);
  assert.equal(((await on.json()) as { active: boolean }).active, true);
  // and one it turned off itself comes back
  assert.equal((await scim('PATCH', `/Users/${mine.id}`, okta.deactivate)).status, 200);
  assert.equal(((await (await scim('PATCH', `/Users/${mine.id}`, okta.reactivate)).json()) as { active: boolean }).active, true);
});

test('a blueprint declares a workflow with a script step only when an admin turned script steps on for it, and no file turns them on', async () => {
  const wf = `${P}-scripted`;
  const text = `kind: Workflow\nname: ${wf}\nconfig:\n  steps:\n    - name: say\n      source: |\n        log('from the files');\n`;
  const b = await v.write<any>('CreateBlueprint', { name: `${P}-bp`, config: { file_contents: text } });
  assert.equal(b.config.script_steps, false, 'script steps are off unless an admin turns them on');
  const workflows = async () => (await v.read<any[]>('ListWorkflows')).map((w) => w.name);
  let r = await v.write<any>('RefreshBlueprintPlan', { blueprint: b.id });
  const why = r.info.problems.find((p: any) => p.code === 'err.sync.scriptStepsAreOff');
  assert.ok(why, `the plan does not say why: ${JSON.stringify(r.info.problems)}`);
  assert.equal(why.level, 'error');
  assert.equal(why.params.name, wf);
  await v.run('ApplyBlueprint', { blueprint: b.id }).catch(() => undefined);
  assert.ok(!(await workflows()).includes(wf), 'a script step declared by the files was saved with the switch off');
  // inside a group of steps too
  const grouped = `kind: Workflow\nname: ${wf}\nconfig:\n  steps:\n    - name: both\n      steps:\n        - call: Sleep\n          params: { ms: 1 }\n        - source: "log('in a group')"\n`;
  await v.write('UpdateBlueprint', { blueprint: b.id, config: { file_contents: grouped } });
  r = await v.write<any>('RefreshBlueprintPlan', { blueprint: b.id });
  assert.ok(
    r.info.problems.some((p: any) => p.code === 'err.sync.scriptStepsAreOff'),
    'a script step inside a group was not seen',
  );
  await v.run('ApplyBlueprint', { blueprint: b.id }).catch(() => undefined);
  assert.ok(!(await workflows()).includes(wf));
  // a workflow without one is applied as before
  const plain = `${P}-plain`;
  await v.write('UpdateBlueprint', {
    blueprint: b.id,
    config: { file_contents: `kind: Workflow\nname: ${plain}\nconfig:\n  steps:\n    - call: Sleep\n      params: { ms: 1 }\n` },
  });
  await v.write('RefreshBlueprintPlan', { blueprint: b.id });
  await v.run('ApplyBlueprint', { blueprint: b.id });
  assert.ok((await workflows()).includes(plain));

  // no file turns the switch on: a blueprint declared with it is refused, and none is made
  const other = `${P}-other-bp`;
  const outer = await v.write<any>('CreateBlueprint', {
    name: `${P}-outer`,
    config: {
      file_contents: `kind: Blueprint\nname: ${other}\nconfig:\n  files_on_host: true\n  paths: [/tmp/${P}-nowhere]\n  script_steps: true\n`,
    },
  });
  r = await v.write<any>('RefreshBlueprintPlan', { blueprint: outer.id });
  assert.ok(
    r.info.problems.some((p: any) => p.code === 'err.sync.scriptStepsIsNotAFilesToSet'),
    JSON.stringify(r.info.problems),
  );
  await v.run('ApplyBlueprint', { blueprint: outer.id }).catch(() => undefined);
  assert.ok(!(await v.read<any[]>('ListBlueprints')).some((x) => x.name === other), 'a file made a blueprint with script steps on');

  // an admin turns it on for this blueprint: the same files apply
  await v.write('UpdateBlueprint', { blueprint: b.id, config: { script_steps: true, file_contents: text } });
  r = await v.write<any>('RefreshBlueprintPlan', { blueprint: b.id });
  assert.ok(!r.info.problems.some((p: any) => p.code === 'err.sync.scriptStepsAreOff'));
  await v.run('ApplyBlueprint', { blueprint: b.id });
  assert.ok((await workflows()).includes(wf));
  // and the switch is not written out: an export of the blueprints never carries it
  const yaml = (await v.read<any>('ExportAllResources', {})).yaml as string;
  assert.ok(!/script_steps/.test(yaml), 'the switch was exported');
});

test("Core's own agent gets no cloud credentials from Core's environment, and build machines read VIGIL_AWS_* only", async () => {
  const { childEnv } = await import('../src/local-agent.ts');
  const { awsCredentialsFromEnv } = await import('../src/modules/build-machines.ts');
  const was = { ...process.env };
  try {
    for (const k of Object.keys(process.env)) if (/^(VIGIL_)?AWS_/.test(k)) delete process.env[k];
    Object.assign(process.env, {
      AWS_ACCESS_KEY_ID: 'AKIDP26',
      AWS_SECRET_ACCESS_KEY: 'p26-aws-secret',
      AWS_SESSION_TOKEN: 'p26-session',
      GOOGLE_APPLICATION_CREDENTIALS: '/etc/gcp.json',
      AZURE_CLIENT_SECRET: 'p26-azure',
      GITHUB_TOKEN: 'p26-gh',
      P26_PLAIN: 'kept',
    });
    const env = childEnv({ VIGIL_SOCKET: '/tmp/x.sock' });
    for (const k of [
      'AWS_ACCESS_KEY_ID',
      'AWS_SECRET_ACCESS_KEY',
      'AWS_SESSION_TOKEN',
      'GOOGLE_APPLICATION_CREDENTIALS',
      'AZURE_CLIENT_SECRET',
      'GITHUB_TOKEN',
    ])
      assert.equal(env[k], undefined, `${k} reaches Core's own agent`);
    // what the agent and what it runs need is still there
    assert.equal(env.P26_PLAIN, 'kept');
    assert.equal(env.PATH, process.env.PATH);
    assert.equal(env.VIGIL_SOCKET, '/tmp/x.sock');
    // AWS's own names are not Vigil's credentials
    assert.equal(awsCredentialsFromEnv(), undefined, "AWS_* in the environment was read as the build machines' credentials");
    Object.assign(process.env, { VIGIL_AWS_ACCESS_KEY_ID: 'AKIDVIGIL', VIGIL_AWS_SECRET_ACCESS_KEY: 'p26-vigil-secret' });
    assert.deepEqual(awsCredentialsFromEnv(), {
      accessKeyId: 'AKIDVIGIL',
      secretAccessKey: 'p26-vigil-secret',
      sessionToken: undefined,
      endpoint: undefined,
    });
    assert.equal(childEnv({}).VIGIL_AWS_SECRET_ACCESS_KEY, undefined);
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in was)) delete process.env[k];
    Object.assign(process.env, was);
  }
});
