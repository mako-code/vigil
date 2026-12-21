/**
 * Scoped API keys: a key's access caps its person (View only, View and operate, Full; never above the
 * person), its where (resources, tags; resources tagged later are covered) hides everything else from reads, lists,
 * writes, executions and the socket's events; admin-only calls and secrets are refused below Manage; an expired key is
 * nobody; a run names the key it was made with; keys made before scopes were Full (a 0.x migration, gone with the 1.0 baseline); MCP calls honour
 * the scope and name the limit. A Core on a free port with its agent on the dind; apps are made, never deployed.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import WebSocket from 'ws';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startCore, RUN, type Vigil } from './helpers.ts';

const P = `sak-${RUN}`;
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
const sleeper = 'services:\n  app:\n    image: busybox:1.37\n    command: ["sleep", "3600"]\n';

before(async () => {
  v = await startCore({});
  for (const n of ['a', 'b', 'c']) {
    const s = await v.write('CreateApp', {
      name: `${P}-${n}`,
      config: { server_id: 'local', project_name: `${P}-${n}`, compose: sleeper },
    });
    ids[n] = s.id;
  }
  prodTag = (await v.write<{ id: string }>('CreateTag', { name: `${P}-prod` })).id;
  await v.write('UpdateResourceDetails', { target: { type: 'App', id: ids.b }, tags: [prodTag] });
  await v.write('CreateSecret', { name: `SAK_SECRET_${RUN.replace(/\W/g, '_')}`, value: 'sak-hidden-value', is_secret: true });
});
after(async () => {
  await v?.stop();
});

describe('a key’s access caps its person', () => {
  it('View only reads, and refuses writes and executions with the key’s limit', async () => {
    const k = await v.write<Key & { access: string }>('CreateApiKey', { name: 'sak read', access: 'View' });
    assert.equal(k.access, 'View');
    const c = keyCall(k);
    const apps = await c<any[]>('read', 'ListApps');
    assert.ok(
      apps.some((s) => s.id === ids.a),
      'every app its admin reaches is read',
    );
    await assert.rejects(
      c('write', 'UpdateResourceDetails', { target: { type: 'App', id: ids.a }, description: 'no' }),
      (e: any) => e.status === 403 && /sak read/.test(e.message) && /View only/.test(e.message),
    );
    await assert.rejects(c('execute', 'StopApp', { app: ids.a }), (e: any) => e.status === 403 && /runs nothing/.test(e.message));
  });

  it('View and operate runs, never writes, and a run names the key', async () => {
    const k = await v.write<Key>('CreateApiKey', { name: 'sak run', access: 'Operate' });
    const c = keyCall(k);
    const u = await c<any>('execute', 'StopApp', { app: ids.a });
    assert.equal(u.key_name, 'sak run', 'the run says which key started it');
    await v.waitUpdate(u.id, 60_000);
    await assert.rejects(
      c('write', 'CreateApp', { name: `${P}-nope`, config: { server_id: 'local', compose: sleeper } }),
      (e: any) => e.status === 403 && /makes no changes/.test(e.message),
    );
    const me = (await (await fetch(`${v.url}/auth/me`, { headers: { 'x-api-key': k.key, 'x-api-secret': k.secret } })).json()) as any;
    assert.deepEqual(me.user.may_create, [], 'it may make nothing');
  });

  it('never goes above its person: a Manage key of a reader only reads', async () => {
    await fetch(`${v.url}/auth/signup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: `sak-bob-${RUN}`, password: 'sak-bob-password-1' }),
    });
    const users = await v.read<any[]>('ListUsers', {});
    const bobId = users.find((u) => u.username === `sak-bob-${RUN}`).id;
    await v.write('UpdateUserCreateRights', { user: bobId, enabled: true });
    const bob = await v.as(`sak-bob-${RUN}`, 'sak-bob-password-1');
    await v.write('GrantOnResource', {
      user_target: { type: 'User', id: bobId },
      resource_target: { type: 'App', id: ids.a },
      permission: 'View',
    });
    const k = await bob.write<Key>('CreateApiKey', { name: 'bob full', access: 'Manage' });
    const c = keyCall(k);
    const apps = await c<any[]>('read', 'ListApps');
    assert.deepEqual(
      apps.map((s) => s.id).filter((id) => Object.values(ids).includes(id)),
      [ids.a],
      'only what bob reads',
    );
    await assert.rejects(c('execute', 'StopApp', { app: ids.a }), (e: any) => e.status === 403);
    // a resource bob cannot read cannot be named in a scope either (its name tells nothing)
    await assert.rejects(bob.write('CreateApiKey', { name: 'bob b', access: 'View', resources: [{ type: 'App', id: ids.b }] }), /404/);
  });
});

describe('where a key reaches', () => {
  it('by resource and by tag: lists, reads, executions; a resource tagged later is covered', async () => {
    const k = await v.write<Key & { where: any }>('CreateApiKey', {
      name: 'sak where',
      access: 'Operate',
      resources: [{ type: 'App', id: `${P}-a` }],
      tags: [`${P}-prod`],
    });
    assert.deepEqual(k.where, { resources: [{ type: 'App', id: ids.a }], tags: [prodTag] }, 'names are kept as ids');
    const c = keyCall(k);
    const mine = async () =>
      (await c<any[]>('read', 'ListApps'))
        .map((s) => s.id)
        .filter((id) => Object.values(ids).includes(id))
        .sort();
    assert.deepEqual(await mine(), [ids.a, ids.b].sort());
    await assert.rejects(c('read', 'GetApp', { app: ids.c }), (e: any) => e.status === 403 || e.status === 404);
    await assert.rejects(c('execute', 'StopApp', { app: ids.c }), (e: any) => e.status === 403 && /outside it/.test(e.message));
    const u = await c<any>('execute', 'StopApp', { app: ids.b });
    await v.waitUpdate(u.id, 60_000);
    // the servers are outside it too
    assert.deepEqual(await c<any[]>('read', 'ListServers'), []);
    await v.write('UpdateResourceDetails', { target: { type: 'App', id: ids.c }, tags: [prodTag] });
    assert.deepEqual(await mine(), [ids.a, ids.b, ids.c].sort(), 'tagged later, it is covered');
    await v.write('UpdateResourceDetails', { target: { type: 'App', id: ids.c }, tags: [] });
  });

  it('a Manage key that reaches some resources writes there only, and makes nothing new', async () => {
    const k = await v.write<Key>('CreateApiKey', { name: 'sak full a', access: 'Manage', resources: [{ type: 'App', id: ids.a }] });
    const c = keyCall(k);
    await c('write', 'UpdateResourceDetails', { target: { type: 'App', id: ids.a }, description: 'via a key' });
    await assert.rejects(
      c('write', 'UpdateResourceDetails', { target: { type: 'App', id: ids.c }, description: 'no' }),
      (e: any) => e.status === 403 || e.status === 404,
    );
    await assert.rejects(
      c('write', 'CreateApp', { name: `${P}-new`, config: { server_id: 'local', compose: sleeper } }),
      (e: any) => e.status === 403,
    );
    const updates = await v.read<any>('ListActivity', { target: { type: 'App', id: ids.a }, operation: 'UpdateResourceDetails' });
    const list = Array.isArray(updates) ? updates : updates.updates;
    assert.equal(list[0]?.key_name, 'sak full a', 'the write names its key');
  });

  it('the socket only carries events of what the key reaches', async () => {
    const k = await v.write<Key>('CreateApiKey', { name: 'sak ws', access: 'View', resources: [{ type: 'App', id: ids.a }] });
    const ws = new WebSocket(`${v.url.replace('http', 'ws')}/ws`, { headers: { 'x-api-key': k.key, 'x-api-secret': k.secret } });
    const seen: string[] = [];
    ws.on('message', (raw) => {
      const m = JSON.parse(String(raw));
      if (m.t === 'event' && m.e.type === 'run') seen.push(m.e.run.target.id);
    });
    await new Promise((r, j) => (ws.once('open', r), ws.once('error', j)));
    await v.write('UpdateResourceDetails', { target: { type: 'App', id: ids.c }, description: 'not for the key' });
    await v.write('UpdateResourceDetails', { target: { type: 'App', id: ids.a }, description: 'for the key' });
    await new Promise((r) => setTimeout(r, 800));
    ws.close();
    assert.ok(seen.includes(ids.a), 'what it reaches arrives');
    assert.ok(!seen.includes(ids.c), 'what it does not reach never arrives');
  });
});

describe('admin calls, secrets, account, expiry', () => {
  it('an admin’s key below Manage is refused admin calls; a Manage key is not', async () => {
    const run = await v.write<Key>('CreateApiKey', { name: 'sak admin run', access: 'Operate' });
    await assert.rejects(
      keyCall(run)('read', 'ListApiKeysForServiceUser', { user: 'nobody' }),
      (e: any) => e.status === 403 && /admin calls need a key with Manage access/.test(e.message),
    );
    const full = await v.write<Key>('CreateApiKey', { name: 'sak admin full' });
    const users = await keyCall(full)<any[]>('read', 'ListUsers', {});
    assert.ok(users.length >= 1);
  });

  it('a key below Manage never sees a secret as typed, and cannot unlock them or change the password', async () => {
    const name = `SAK_SECRET_${RUN.replace(/\W/g, '_')}`;
    const full = await v.write<Key>('CreateApiKey', { name: 'sak secret full' });
    assert.equal(
      (await keyCall(full)<any>('write', 'RevealSecret', { name })).value,
      'sak-hidden-value',
      'a Manage key of an admin reads it (no secrets password set)',
    );
    assert.ok(!JSON.stringify(await keyCall(full)('read', 'ListStoredSecrets')).includes('sak-hidden-value'), 'a list carried the value');
    const read = await v.write<Key>('CreateApiKey', { name: 'sak secret read', access: 'View' });
    const vars = (await keyCall(read)<any>('read', 'ListStoredSecrets')).secrets as any[];
    assert.equal(
      vars.find((x) => x.name === name),
      undefined,
      'a View only key is told the secret exists',
    );
    await assert.rejects(keyCall(read)('write', 'RevealSecret', { name }), (e: any) => e.status === 403);
    await assert.rejects(keyCall(read)('write', 'UnlockSecrets', { password: 'x' }), (e: any) => e.status === 403);
    const pw = await fetch(`${v.url}/auth/password`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': read.key, 'x-api-secret': read.secret },
      body: JSON.stringify({ current: 'test-admin-pw', password: 'another-password-123' }),
    });
    assert.equal(pw.status, 403);
  });

  it('an expired key is refused; a past expiry cannot be chosen', async () => {
    await assert.rejects(v.write('CreateApiKey', { name: 'sak past', expires: Date.now() - 1000 }), /400/);
    const k = await v.write<Key>('CreateApiKey', { name: 'sak soon', access: 'View', expires: Date.now() + 1500 });
    await keyCall(k)('read', 'ListApps');
    await new Promise((r) => setTimeout(r, 1700));
    await assert.rejects(keyCall(k)('read', 'ListApps'), (e: any) => e.status === 401);
    const listed = (await v.read<any[]>('ListApiKeys')).find((x) => x.name === 'sak soon');
    assert.ok(listed.expires > 0 && listed.access === 'View', 'the list shows its access and expiry');
  });

  it('a scope is checked when the key is made', async () => {
    await assert.rejects(v.write('CreateApiKey', { name: 'x', access: 'Admin' }), /400/);
    await assert.rejects(v.write('CreateApiKey', { name: 'x', tags: ['no-such-tag-sak'] }), /404/);
  });
});

describe('MCP honours the scope', () => {
  it('lists only what the key reaches, and refuses a change naming the limit', async () => {
    const k = await v.write<Key>('CreateApiKey', { name: 'sak mcp', access: 'View', resources: [{ type: 'App', id: ids.a }] });
    const t = new StreamableHTTPClientTransport(new URL(`${v.url}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${k.key}:${k.secret}` } },
    });
    const c = new Client({ name: 'sak-test', version: '1.0.0' });
    await c.connect(t);
    const { tools } = await c.listTools();
    // a View only key is offered no lifecycle tool; the generic ones stay and refuse with the key's limit
    assert.ok(!tools.some((x) => x.name === 'vigil_deploy') && tools.some((x) => x.name === 'vigil_write'), 'the tools its access can use');
    const text = (r: any) => String(r.content?.[0]?.text ?? '');
    const listed = text(await c.callTool({ name: 'vigil_list_resources', arguments: { type: 'App' } }));
    assert.ok(listed.includes(`${P}-a`) && !listed.includes(`${P}-c`), listed);
    const w = await c.callTool({
      name: 'vigil_write',
      arguments: { call: 'UpdateResourceDetails', params: { target: { type: 'App', id: ids.a }, description: 'no' } },
    });
    assert.ok(w.isError && /sak mcp/.test(text(w)) && /View only/.test(text(w)), text(w));
    const d = await c.callTool({ name: 'vigil_execute', arguments: { call: 'DeployApp', params: { app: ids.a } } });
    assert.ok(d.isError && /runs nothing/.test(text(d)), text(d));
    await c.close();
  });
});

describe('the CLI', () => {
  it('vigil key make takes the scope flags, and vigil key ls shows them', async () => {
    const full = await v.write<Key>('CreateApiKey', { name: 'sak cli parent' });
    const env = {
      ...process.env,
      VIGIL_URL: v.url,
      VIGIL_API_KEY: full.key,
      VIGIL_API_SECRET: full.secret,
      HOME: mkdtempSync(join(tmpdir(), 'sak-cli-home-')),
    };
    const cli = (...args: string[]) => execFileSync(process.execPath, ['packages/cli/src/main.ts', ...args], { env, encoding: 'utf8' });
    const k = JSON.parse(
      cli(
        'key',
        'make',
        'sak cli',
        '--access',
        'operate',
        '--resources',
        `App:${P}-a`,
        '--tags',
        `${P}-prod`,
        '--expires',
        '30d',
        '--output',
        'json',
      ),
    );
    assert.equal(k.access, 'Operate');
    assert.deepEqual(k.where, { resources: [{ type: 'App', id: ids.a }], tags: [prodTag] });
    const ls = cli('key', 'ls');
    assert.match(ls, /sak cli\s.*View and operate\s.*1 resource and 1 tag/);
  });
});
