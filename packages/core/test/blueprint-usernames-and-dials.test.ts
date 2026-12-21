/**
 * A username a blueprint gives access to is not free for the taking; a key that is not told which secrets exist is
 * not told the names of the ones in Core's environment either; Core does not dial a server at an address it fetches
 * nothing from. A running Core; no Docker: nothing here deploys.
 *
 *   node --test packages/core/test/blueprint-usernames-and-dials.test.ts
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { RUN, startCore } from './helpers.ts';

const P = `p32-${RUN}`;
const PW = 'Qm4-prerelease-pw!';
const v = await startCore({ env: { VIGIL_SECRET_P32_TOKEN: 'p32-never-shown' } });
after(() => v.stop());

/** an account a person made for themselves, enabled by the admin: an ordinary user */
async function person(username: string) {
  await v.as(username, PW);
  const u = (await v.read<any[]>('ListUsers')).find((x) => x.username === username);
  await v.write('UpdateUserCreateRights', { user: u.id, enabled: true });
  return { id: u.id as string, ...(await v.as(username, PW)) };
}
const refusal = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    return (e as Error).message;
  }
  return 'not refused';
};

test('a username a blueprint gives a group or a role to is not free for the taking: only an admin gives it to an account', async () => {
  const [alice, carol, dave] = [`${P}-alice`, `${P}-carol`, `${P}-dave`];
  const group = (users: string[]) => `kind: UserGroup\nname: ${P}-deployers\nusers: [${users.join(', ')}]\nall:\n  App: Operate\n`;
  const role = `---\nkind: Role\nname: ${P}-owners\nconfig:\n  all: { Server: { level: Manage } }\n  bindings: { users: [${dave}] }\n`;
  await v.write('CreateLocalUser', { username: alice, password: PW });
  const bob = await person(`${P}-bob`);
  const b = await v.write<any>('CreateBlueprint', {
    name: `${P}-people`,
    config: { file_contents: group([alice, carol]) + role, manage_user_groups: true, script_steps: true },
  });
  const apply = async () => {
    await v.write('RefreshBlueprintPlan', { blueprint: b.id });
    const run = await v.run('ApplyBlueprint', { blueprint: b.id });
    assert.ok(run.success, v.logsOf(run));
  };
  const members = async () => {
    const g = (await v.read<any[]>('ListUserGroups')).find((x) => x.name === `${P}-deployers`);
    const users = await v.read<any[]>('ListUsers');
    return (g?.users ?? []).map((id: string) => users.find((u) => u.id === id)?.username ?? id).sort();
  };
  const rename = (to: string) => bob.write('UpdateUsername', { username: to });
  const signUp = (username: string) =>
    fetch(`${v.url}/auth/signup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username, password: PW }),
    }).then((r) => r.status);

  await apply();
  assert.deepEqual(await members(), [alice]);

  // Alice leaves; the files still name her. Her name is not Bob's to take, and the next apply gives him nothing
  await v.write('DeleteUser', { user: alice, force: true });
  assert.match(await refusal(rename(alice)), /409.*reserved/s);
  assert.match(await refusal(rename(alice.toUpperCase())), /409.*reserved/s, 'usernames compare without case');
  await apply();
  assert.deepEqual(await members(), []);
  // a name the files hold before its account exists, in a group or in a role's bindings
  assert.match(await refusal(rename(carol)), /409.*reserved/s);
  assert.match(await refusal(rename(dave)), /409.*reserved/s);
  // a sign-up does not get one either; to a stranger it is simply taken
  assert.equal(await signUp(carol), 409);
  assert.equal(await signUp(`${P}-nobody-named`), 200, 'another name signs up as before');
  // Bob is who he was
  assert.equal((await v.read<any[]>('ListUsers')).find((x) => x.id === bob.id).username, `${P}-bob`);

  // an admin gives the name to an account: that is who the files meant
  await v.write('CreateLocalUser', { username: carol, password: PW });
  await apply();
  assert.deepEqual(await members(), [carol]);

  // a name the files no longer hold is a name like any other
  await v.write('UpdateBlueprint', { blueprint: b.id, config: { file_contents: group([carol]) + role } });
  await v.write('RefreshBlueprintPlan', { blueprint: b.id });
  assert.equal(((await rename(alice)) as any).username, alice);
  await apply();
  assert.deepEqual(await members(), [carol], 'and it brings nothing with it');
  // and so is every name of a blueprint that is gone
  assert.match(await refusal(rename(dave)), /409.*reserved/s);
  await v.write('DeleteBlueprint', { blueprint: b.id });
  assert.equal(((await rename(dave)) as any).username, dave);
});

test("a key that is not told which secrets exist is not told the names of the ones in Core's environment", async () => {
  type Key = { key: string; secret: string };
  const as =
    (k: Key) =>
    async (name: string, params: object = {}) => {
      const r = await fetch(`${v.url}/api/v1/${name}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': k.key, 'x-api-secret': k.secret },
        body: JSON.stringify(params),
      });
      assert.equal(r.status, 200, `${name}: ${r.status}`);
      return r.json() as Promise<any>;
    };
  const key = (name: string, access: string, tags?: string[]) =>
    v.write<Key>('CreateApiKey', { name: `${P} ${name}`, access, ...(tags ? { tags } : {}) });
  await v.write('CreateTag', { name: `${P}-prod` });
  const NAME = 'P32_TOKEN';
  // a person, and a key that may do all its person may, see the names (an app's environment offers them)
  assert.ok((await v.read<any>('GetCoreInfo')).secrets.includes(NAME));
  assert.ok((await v.read<string[]>('ListSecrets')).includes(NAME));
  const full = as(await key('full', 'Manage'));
  assert.ok((await full('GetCoreInfo')).secrets.includes(NAME));
  // a key that only reads, and one that reaches only chosen resources: the rest of the answer, and no name
  for (const [what, k] of [
    ['View only', await key('view', 'View')],
    ['only what is tagged', await key('tagged', 'Manage', [`${P}-prod`])],
  ] as const) {
    const call = as(k);
    const info = await call('GetCoreInfo');
    assert.deepEqual(info.secrets, [], `${what}: GetCoreInfo`);
    assert.ok(info.version && info.public_key, `${what}: the rest of GetCoreInfo is there`);
    assert.deepEqual(await call('ListSecrets'), [], `${what}: ListSecrets`);
    assert.ok(!JSON.stringify(info).includes(NAME));
  }
});

test('Core dials a server only at an address it may fetch from: a refused one gets no request, and the server says why', async () => {
  // something that answers on this machine: what a dial would reach
  let hits = 0;
  const there = createServer((_req, res) => {
    hits++;
    res.statusCode = 418;
    res.end();
  });
  await new Promise<void>((r) => there.listen(0, '127.0.0.1', r));
  const port = (there.address() as AddressInfo).port;
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const stateOf = (name: string) => v.read<{ status: string; connected: boolean; error?: string }>('GetServerState', { server: name });
  const said = async (name: string, what: RegExp) => {
    for (let i = 0; i < 100; i++) {
      const st = await stateOf(name);
      if (what.test(st.error ?? '')) return st.error!;
      await sleep(100);
    }
    return (await stateOf(name)).error ?? 'no error said';
  };
  const made: string[] = [];
  const server = async (name: string, address: string) => {
    await v.write('CreateServer', { name, config: { address } });
    made.push(name);
  };
  try {
    // the unspecified address reaches this machine itself; the link-local one is where cloud metadata answers
    await server(`${P}-unspecified`, `ws://0.0.0.0:${port}/latest/meta-data/`);
    assert.match(await said(`${P}-unspecified`, /unspecified/), /Core does not connect to 0\.0\.0\.0: it is an unspecified address/);
    await server(`${P}-metadata`, 'ws://169.254.169.254/latest/meta-data/');
    assert.match(await said(`${P}-metadata`, /link-local/), /Core does not connect to 169\.254\.169\.254: it is a link-local address/);
    await server(`${P}-metadata-name`, 'wss://metadata.google.internal/computeMetadata/v1/');
    assert.match(
      await said(`${P}-metadata-name`, /metadata/),
      /Core does not connect to metadata\.google\.internal: it is a cloud metadata name/,
    );
    // the dialer tries again and again: still nothing was sent
    await sleep(2500);
    assert.equal(hits, 0, 'a refused address was sent a request');
    // an agent lives on a private or loopback address: those are dialled as before
    await server(`${P}-loopback`, `ws://127.0.0.1:${port}`);
    assert.match(await said(`${P}-loopback`, /418/), /Unexpected server response: 418/);
    assert.ok(hits > 0);
  } finally {
    for (const name of made) await v.write('DeleteServer', { server: name }).catch(() => undefined);
    await new Promise((r) => there.close(r));
  }
});

test('a dial that is stopped while its address was being checked ends quietly: a socket closed before it connects is no error of Core', async () => {
  // in this process: what the dialer does when a server is deleted, or its address changed, during the check
  const { agentSocket } = await import('../src/agents.ts');
  const socket = await agentSocket('ws://127.0.0.1:9', {});
  const closed = new Promise<void>((r) => socket.once('close', () => r()));
  socket.close();
  // without a listener of its own the socket's 'error' would be an uncaught exception: Core would stop
  await Promise.race([closed, new Promise((_r, no) => setTimeout(() => no(new Error('the socket never closed')), 5000))]);
  await assert.rejects(
    agentSocket('ws://169.254.169.254:9', {}),
    /Core does not connect to 169\.254\.169\.254: it is a link-local address/,
  );
  await assert.rejects(agentSocket('ws://[fe80::1]:9', {}), /Core does not connect to fe80::1: it is a link-local address/);
  await assert.rejects(agentSocket('not an address', {}), /is not an address Core can connect to/);
});
