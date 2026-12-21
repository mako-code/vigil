/**
 * Scoped API keys, replayed as an untrusted program holding a key. A Core on a free port with its agent on the dind;
 * apps are made, never deployed; one busybox container (cached image) for the shell checks.
 */
import { DIND } from './dind.ts';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ResourceUpdatedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { startCore, RUN, type Vigil } from './helpers.ts';

const P = `srv-${RUN}`;
const CONTAINER = `${P}-sh`;
let v: Vigil;
type Key = { key: string; secret: string };
const ids: Record<string, string> = {};
let prodTag = '';

const headers = (k: Key) => ({ 'content-type': 'application/json', 'x-api-key': k.key, 'x-api-secret': k.secret });
const keyCall =
  (k: Key) =>
  async <T = any>(kind: string, name: string, params: object = {}): Promise<T> => {
    const r = await fetch(`${v.url}/api/v1/${name}`, { method: 'POST', headers: headers(k), body: JSON.stringify(params) });
    const text = await r.text();
    const data = text ? JSON.parse(text) : null;
    if (!r.ok) throw Object.assign(new Error(`${kind}/${name} ${r.status}: ${data?.error ?? text}`), { status: r.status });
    return data as T;
  };
const sleeper = 'services:\n  app:\n    image: busybox:1.37\n    command: ["sleep", "3600"]\n';
const docker = (...a: string[]) => execFileSync('docker', ['-H', DIND, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

before(async () => {
  v = await startCore({});
  for (const n of ['a', 'b']) {
    const s = await v.write('CreateApp', {
      name: `${P}-${n}`,
      config: { server_id: 'local', project_name: `${P}-${n}`, compose: sleeper },
    });
    ids[n] = s.id;
  }
  prodTag = (await v.write<{ id: string }>('CreateTag', { name: `${P}-prod` })).id;
  await v.write('UpdateResourceDetails', { target: { type: 'App', id: ids.b }, tags: [prodTag] });
  try {
    docker('rm', '-f', CONTAINER);
  } catch {}
  docker('run', '-d', '--name', CONTAINER, 'busybox:1.37', 'sleep', '600');
});
after(async () => {
  try {
    docker('rm', '-f', CONTAINER);
  } catch {}
  await v?.stop();
});

describe('a scoped key', () => {
  it('a key that reaches only some resources makes no key and changes nothing of its account; it may revoke itself', async () => {
    const k = await v.write<Key>('CreateApiKey', { name: 'sr16 prod full', access: 'Manage', tags: [`${P}-prod`] });
    const c = keyCall(k);
    // the escape: a Manage key on all resources, which is its admin again
    await assert.rejects(
      c('write', 'CreateApiKey', { name: 'sr16 wider', access: 'Manage' }),
      (e: any) => e.status === 403 && /sr16 prod full/.test(e.message) && /makes no API keys/.test(e.message),
    );
    await assert.rejects(c('write', 'UpdateUsername', { username: `${P}-renamed` }), (e: any) => e.status === 403);
    // nor does it turn its person's other keys on again, or say where one may be used from
    await assert.rejects(c('write', 'EnableApiKey', { key: k.key }), (e: any) => e.status === 403);
    await assert.rejects(c('write', 'UpdateApiKeyNetworks', { key: k.key, allowed_cidrs: [] }), (e: any) => e.status === 403);
    const other = await v.write<Key>('CreateApiKey', { name: 'sr16 other' });
    await assert.rejects(c('write', 'DeleteApiKey', { key: other.key }), (e: any) => e.status === 403);
    assert.ok(
      (await v.read<any[]>('ListApiKeys', {})).some((x) => x.key === other.key),
      'the other key is still there',
    );
    await c('write', 'DeleteApiKey', { key: k.key });
    await assert.rejects(c('read', 'ListApps'), (e: any) => e.status === 401);
  });

  it('what a limited key saves stops running unattended once the key is revoked (it ran as its whole person)', async () => {
    const SECRET = `${P}-hook-secret`;
    const proc = await v.write('CreateWorkflow', {
      name: `${P}-proc`,
      config: { webhook_enabled: true, webhook_secret: SECRET, steps: [] },
    });
    await v.write('UpdateResourceDetails', { target: { type: 'Workflow', id: proc.id }, tags: [prodTag] });
    const k = await v.write<Key>('CreateApiKey', { name: 'sr16 hook', access: 'Manage', tags: [`${P}-prod`] });
    const c = keyCall(k);
    // app a is outside the key's where (a stage on it is refused when saved); app b is inside
    await assert.rejects(
      c('write', 'UpdateWorkflow', {
        workflow: proc.id,
        config: { steps: [{ kind: 'call', name: 'Out', call: 'StopApp', params: { app: ids.a } }] },
      }),
      (e: any) => e.status === 403,
    );
    await c('write', 'UpdateWorkflow', {
      workflow: proc.id,
      config: { steps: [{ kind: 'call', name: 'In', call: 'Sleep', params: { duration_ms: 10 } }] },
    });
    const deliver = async () => {
      const body = JSON.stringify({
        ref: 'refs/heads/main',
        after: '1'.repeat(40),
        repository: { full_name: 'sr16/app', pushed_at: Math.floor(Date.now() / 1000) },
        nonce: randomUUID(),
      });
      const r = await fetch(`${v.url}/listener/github/workflow/${proc.id}/main`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-github-event': 'push',
          'x-github-delivery': randomUUID(),
          'x-hub-signature-256': `sha256=${createHmac('sha256', SECRET).update(body).digest('hex')}`,
        },
        body,
      });
      return { status: r.status, json: (await r.json()) as any };
    };
    const hook = await deliver();
    assert.equal(hook.status, 202, JSON.stringify(hook.json));
    const u = await v.waitUpdate(hook.json.run_id, 60_000);
    assert.equal(u.key_name, 'sr16 hook', 'the run acts as the key that saved it');
    // the key revoked: nobody runs it until someone saves it again (it ran on as its admin before)
    await v.write('DeleteApiKey', { key: k.key });
    const again = await deliver();
    assert.equal(again.status, 403, JSON.stringify(again.json));
  });

  it('View and operate never opens a shell: no terminal, no container exec, no command of its own; Full may', async () => {
    const run = await v.write<Key>('CreateApiKey', { name: 'sr16 run', access: 'Operate' });
    const c = keyCall(run);
    const exec = await fetch(`${v.url}/terminal/run/container`, {
      method: 'POST',
      headers: headers(run),
      body: JSON.stringify({ server: 'local', container: CONTAINER, command: 'echo hi' }),
    });
    assert.equal(exec.status, 403, await exec.text());
    const term = await fetch(`${v.url}/terminal/run`, {
      method: 'POST',
      headers: headers(run),
      body: JSON.stringify({ target: { type: 'Server', params: { server: 'local' } }, terminal: 'sr16', command: 'echo hi' }),
    });
    assert.equal(term.status, 403, await term.text());
    // refused before a run starts (no failed run recorded)
    await assert.rejects(
      c<any>('execute', 'RunAppService', { app: ids.a, service: 'app', command: 'cat /etc/passwd' }),
      (e: any) => e.status === 403 && /sr16 run.*a shell is a Manage key's only/s.test(e.message),
    );
    const me = (await (await fetch(`${v.url}/auth/me`, { headers: headers(run) })).json()) as any;
    assert.ok(me.user, 'it signs in');
    // a Manage key of the same person: the exec runs
    const full = await v.write<Key>('CreateApiKey', { name: 'sr16 full' });
    const ok = await fetch(`${v.url}/terminal/run/container`, {
      method: 'POST',
      headers: headers(full),
      body: JSON.stringify({ server: 'local', container: CONTAINER, command: 'echo sr16-hi' }),
    });
    assert.equal(ok.status, 200);
    assert.match(await ok.text(), /sr16-hi/);
  });

  it('a limited key adopts no compose project (adopting makes an app)', async () => {
    const k = await v.write<Key>('CreateApiKey', { name: 'sr16 adopt', access: 'Manage', resources: [{ type: 'Server', id: 'local' }] });
    await assert.rejects(
      keyCall(k)('write', 'AdoptApp', { server: 'local', project: `${P}-nothing` }),
      (e: any) => e.status === 403 && /may not create/.test(e.message),
    );
  });

  it('a command started with a key ends once the key is revoked', async () => {
    const k = await v.write<Key>('CreateApiKey', { name: 'sr16 revoked mid-command' });
    const r = await fetch(`${v.url}/terminal/run/container`, {
      method: 'POST',
      headers: headers(k),
      body: JSON.stringify({ server: 'local', container: CONTAINER, command: 'sleep 25; echo sr16-finished' }),
    });
    assert.equal(r.status, 200);
    setTimeout(() => void v.write('DeleteApiKey', { key: k.key }), 1000);
    const t0 = Date.now();
    const text = await r.text();
    assert.ok(Date.now() - t0 < 20_000, `ended after ${Date.now() - t0} ms`);
    assert.doesNotMatch(text, /sr16-finished/);
    assert.match(text, /"error"/);
  });

  it('an MCP session says nothing more of a resource once its key is revoked', async () => {
    const k = await v.write<Key>('CreateApiKey', { name: 'sr16 mcp', access: 'View', resources: [{ type: 'App', id: ids.a }] });
    const t = new StreamableHTTPClientTransport(new URL(`${v.url}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${k.key}:${k.secret}` } },
    });
    const c = new Client({ name: 'sr16', version: '1.0.0' });
    let n = 0;
    c.setNotificationHandler(ResourceUpdatedNotificationSchema, () => void n++);
    await c.connect(t);
    try {
      await c.subscribeResource({ uri: `vigil://app/${encodeURIComponent(`${P}-a`)}` });
      await v.write('UpdateResourceDetails', { target: { type: 'App', id: ids.a }, description: 'sr16 one' });
      for (let i = 0; i < 30 && !n; i++) await new Promise((r) => setTimeout(r, 100));
      assert.ok(n > 0, 'a change is said while the key holds');
      await v.write('DeleteApiKey', { key: k.key });
      const before = n;
      await v.write('UpdateResourceDetails', { target: { type: 'App', id: ids.a }, description: 'sr16 two' });
      await new Promise((r) => setTimeout(r, 1500));
      assert.equal(n, before, 'nothing is said once the key is gone');
    } finally {
      await c.close().catch(() => {});
    }
  });
});
