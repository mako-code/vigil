/**
 * Vigil's MCP server (mcp/server.ts) through the official SDK's own client, against a Core on a free port with its
 * agent on the dind: the tools and their hints, a read, a refusal for a View only key, a destructive tool refused
 * without confirm (and when the person declines), a deploy with its log streamed as progress and recorded as MCP's,
 * secrets masked even for an admin, the Origin rule, a session bound to its key, the off switch, and `vigil mcp` over
 * stdio. No network: everything is on loopback and the dind.
 */
import { fileURLToPath } from 'node:url';
import { RESOURCE_TYPES } from '@vigil/shared';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { startCore, RUN, type Vigil } from './helpers.ts';
import { DIND } from './dind.ts';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeMsb } from './fake-msb.ts';

const P = `mcp-${RUN}`;
const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
let v: Vigil;
const fake = fakeMsb(join(mkdtempSync(join(tmpdir(), 'vigil-msb-mcp-')), 'msb'));
let admin: { key: string; secret: string };

const text = (r: any) => String(r.content?.[0]?.text ?? '');
const json = (r: any) => JSON.parse(text(r));
async function connect(k: { key: string; secret: string }, o: { elicit?: 'accept' | 'decline' } = {}) {
  const t = new StreamableHTTPClientTransport(new URL(`${v.url}/mcp`), {
    requestInit: { headers: { authorization: `Bearer ${k.key}:${k.secret}` } },
  });
  const c = new Client({ name: 'vigil-test', version: '1.0.0' }, o.elicit ? { capabilities: { elicitation: {} } } : {});
  if (o.elicit)
    c.setRequestHandler(ElicitRequestSchema, async () =>
      o.elicit === 'accept' ? { action: 'accept', content: { confirm: true } } : { action: 'decline' },
    );
  await c.connect(t);
  return { c, t };
}
const sweep = () => {
  try {
    const ids = execFileSync('docker', ['-H', DIND, 'ps', '-aq', '--filter', `label=com.docker.compose.project`, '--filter', `name=${P}`], {
      encoding: 'utf8',
    }).trim();
    if (ids) execFileSync('docker', ['-H', DIND, 'rm', '-f', ...ids.split('\n')], { stdio: 'ignore' });
  } catch {}
  // and the compose projects' networks (mcp-<run>-web_default): left behind, every run took one of the dind's address
  // pools until none was left
  try {
    const nets = execFileSync('docker', ['-H', DIND, 'network', 'ls', '-q', '--filter', `name=${P}-`], { encoding: 'utf8' }).trim();
    if (nets) execFileSync('docker', ['-H', DIND, 'network', 'rm', ...nets.split('\n')], { stdio: 'ignore' });
  } catch {}
};

before(async () => {
  sweep();
  v = await startCore({
    env: { VIGIL_ALLOWED_ORIGINS: 'https://allowed.example', VIGIL_MSB_BIN: fake.bin, VIGIL_MSB_HYPERVISOR: 'assume' },
  });
  admin = await v.write('CreateApiKey', { name: 'mcp test' });
});
after(async () => {
  sweep();
  await v?.stop();
});

describe('MCP over Streamable HTTP', () => {
  it('lists by a tag, by its name or its id, and shows tags by name', async () => {
    const { c } = await connect(admin);
    const tag = await v.write('CreateTag', { name: `${P}-prod` });
    await v.write('CreateWorkflow', { name: `${P}-tagged`, tags: [tag.id], config: {} });
    try {
      for (const by of [tag.name, tag.id]) {
        const r = json(await c.callTool({ name: 'vigil_list_resources', arguments: { type: 'Workflow', tag: by } }));
        assert.deepEqual([r.total, r.items[0].name, r.items[0].tags], [1, `${P}-tagged`, [tag.name]]);
      }
      assert.equal(json(await c.callTool({ name: 'vigil_list_resources', arguments: { type: 'Workflow', tag: 'none' } })).total, 0);
    } finally {
      await c.close();
    }
  });

  it('lists every resource kind, including notification channels', async () => {
    const { c } = await connect(admin);
    const channel = await v.write('CreateNotificationChannel', {
      name: `${P}-browser`,
      config: { endpoint: { type: 'Browser', params: {} } },
    });
    try {
      for (const type of RESOURCE_TYPES) {
        const response = await c.callTool({ name: 'vigil_list_resources', arguments: { type } });
        assert.ok(!response.isError, `${type}: ${text(response)}`);
        const list = json(response);
        assert.ok(Array.isArray(list.items));
        if (type === 'NotificationChannel') assert.ok(list.items.some((x: { name: string }) => x.name === channel.name));
      }
    } finally {
      await c.close();
      await v.write('DeleteNotificationChannel', { channel: channel.id });
    }
  });

  it('lists the tools with strict schemas and the right hints, and answers a read', async () => {
    const { c } = await connect(admin);
    const { tools } = await c.listTools();
    const by = Object.fromEntries(tools.map((t) => [t.name, t]));
    for (const n of [
      'vigil_fleet_status',
      'vigil_list_resources',
      'vigil_get_resource',
      'vigil_deploy',
      'vigil_stop',
      'vigil_destroy',
      'vigil_get_logs',
      'vigil_explain_failure',
      'vigil_list_alerts',
      'vigil_close_alert',
      'vigil_create_app',
      'vigil_create_sandbox',
      'vigil_list_calls',
      'vigil_read',
      'vigil_write',
      'vigil_execute',
    ])
      assert.ok(by[n], `${n} is offered`);
    assert.equal(by.vigil_fleet_status.annotations?.readOnlyHint, true);
    assert.equal(by.vigil_stop.annotations?.destructiveHint, true);
    assert.equal(by.vigil_destroy.annotations?.destructiveHint, true);
    assert.equal(by.vigil_deploy.annotations?.destructiveHint, false);
    assert.equal(by.vigil_deploy.annotations?.idempotentHint, true);
    assert.equal((by.vigil_get_logs.inputSchema as any).additionalProperties, false, 'unknown arguments are refused');
    assert.deepEqual((by.vigil_stop.inputSchema as any).required?.includes('confirm'), true);

    const fleet = json(await c.callTool({ name: 'vigil_fleet_status', arguments: {} }));
    assert.equal(fleet.as, 'admin');
    assert.equal(fleet.servers.total, 1);
    assert.equal(fleet.servers.by_state.Ok, 1);
    const bad = await c.callTool({ name: 'vigil_list_resources', arguments: { type: 'Server', nope: 1 } });
    assert.ok(bad.isError && /nope/.test(text(bad)), text(bad));
    const calls = json(await c.callTool({ name: 'vigil_list_calls', arguments: { kind: 'write', query: 'ApiKey' } }));
    assert.ok(!calls.writes.some((w: any) => w.name === 'CreateApiKey'), 'an MCP session is never offered making keys');
    const resources = await c.listResources();
    assert.ok(resources.resources.some((r) => r.uri === 'vigil://fleet'));
    assert.ok(resources.resources.some((r) => r.uri === 'vigil://server/local'));
    const prompts = await c.listPrompts();
    assert.deepEqual(prompts.prompts.map((p) => p.name).sort(), ['deploy_compose_safely', 'diagnose_app', 'what_changed']);
    const pr = await c.getPrompt({ name: 'diagnose_app', arguments: { app: 'shop' } });
    assert.match(String((pr.messages[0].content as any).text), /vigil_explain_failure/);
    await c.close();
  });

  it('previews, creates and deploys an app with its log as progress, recorded as the key’s user via MCP', async () => {
    const { c } = await connect(admin);
    const name = `${P}-web`;
    const compose =
      'services:\n  web:\n    image: nginx:alpine\n    command: ["sh", "-c", "echo mcp-hello && exec nginx -g \'daemon off;\'"]\n';
    const pre = json(await c.callTool({ name: 'vigil_create_app', arguments: { name, server: 'local', compose } }));
    assert.equal(pre.preview, true);
    assert.equal(pre.created, false);
    assert.equal(pre.valid, true, JSON.stringify(pre));
    assert.equal(pre.services[0].name, 'web');
    await assert.rejects(v.read('GetApp', { app: name }), /404/, 'a preview makes nothing');
    const made = json(await c.callTool({ name: 'vigil_create_app', arguments: { name, server: 'local', compose, preview: false } }));
    assert.equal(made.created, true);

    const progress: string[] = [];
    const r = await c.callTool({ name: 'vigil_deploy', arguments: { type: 'app', name } }, undefined, {
      onprogress: (p) => void progress.push(String(p.message ?? '')),
      timeout: 300_000,
    });
    const run = json(r);
    assert.equal(run.status, 'succeeded', text(r));
    assert.equal(run.via, 'mcp');
    assert.equal(run.by, 'admin');
    assert.ok(progress.length >= 2, `the log came as progress (${progress.length})`);
    assert.ok(
      progress.some((m) => /Compose up|compose/i.test(m)),
      progress.join('|'),
    );
    const u = await v.read('GetRun', { id: run.run_id });
    assert.equal(u.via, 'mcp', 'the run says it came through MCP');
    assert.equal(u.operator_name, 'admin');

    const logs = text(await c.callTool({ name: 'vigil_get_logs', arguments: { type: 'app', name, search: ['MCP-HELLO'], since: '10m' } }));
    assert.match(logs, /mcp-hello/, logs);
    const resource = await c.readResource({ uri: `vigil://app/${name}` });
    assert.equal(JSON.parse(String((resource.contents[0] as any).text)).state, 'Running');
    const runLog = await c.readResource({ uri: `vigil://run/${run.run_id}/log` });
    assert.match(String((runLog.contents[0] as any).text), /DeployApp on App/);
    await c.close();
  });

  it('refuses a destructive tool without confirm, and when the person declines; goes ahead when they agree', async () => {
    const name = `${P}-web`;
    const plain = await connect(admin);
    const no = await plain.c.callTool({ name: 'vigil_stop', arguments: { type: 'app', name } });
    assert.ok(no.isError, 'refused without confirm');
    assert.match(text(no), /confirm/);
    const noExec = await plain.c.callTool({ name: 'vigil_execute', arguments: { call: 'DestroyApp', params: { app: name } } });
    assert.ok(noExec.isError && /confirm: true/.test(text(noExec)), text(noExec));
    const noWrite = await plain.c.callTool({ name: 'vigil_write', arguments: { call: 'DeleteApp', params: { app: name } } });
    assert.ok(noWrite.isError && /confirm: true/.test(text(noWrite)), text(noWrite));
    const blocked = await plain.c.callTool({ name: 'vigil_write', arguments: { call: 'CreateApiKey', params: { name: 'x' } } });
    assert.ok(blocked.isError && /not offered over MCP/.test(text(blocked)));
    await plain.c.close();

    const declines = await connect(admin, { elicit: 'decline' });
    const d = await declines.c.callTool({ name: 'vigil_stop', arguments: { type: 'app', name, confirm: true } });
    assert.ok(d.isError && /not confirmed/.test(text(d)), text(d));
    assert.equal((await v.read('GetApp', { app: name })).state, 'Running', 'nothing was stopped');
    await declines.c.close();

    const agrees = await connect(admin, { elicit: 'accept' });
    const s = json(
      await agrees.c.callTool({ name: 'vigil_stop', arguments: { type: 'app', name, confirm: true } }, undefined, { timeout: 120_000 }),
    );
    assert.equal(s.status, 'succeeded');
    await agrees.c.close();
  });

  it('acts with the key’s user’s permissions: a View only key reads but may not deploy', async () => {
    const name = `${P}-web`;
    const app = await v.read('GetApp', { app: name });
    const reader = await v.write('CreateLocalUser', { username: `${P}-reader`, password: 'mcp-reader-pw-1' });
    await v.write('GrantOnResource', {
      user_target: { type: 'User', id: reader.id ?? reader.user?.id },
      resource_target: { type: 'App', id: app.id },
      permission: { level: 'View' },
    });
    const r = await fetch(`${v.url}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: `${P}-reader`, password: 'mcp-reader-pw-1' }),
    });
    const cookie = (r.headers.get('set-cookie') ?? '').split(';')[0];
    const key = (await (
      await fetch(`${v.url}/api/v1/CreateApiKey`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({ name: 'reader mcp' }),
      })
    ).json()) as { key: string; secret: string };
    const { c } = await connect(key);
    const list = json(await c.callTool({ name: 'vigil_list_resources', arguments: { type: 'App' } }));
    assert.deepEqual(
      list.items.map((x: any) => x.name),
      [name],
      'it sees only what it may read',
    );
    const dep = await c.callTool({ name: 'vigil_deploy', arguments: { type: 'app', name } });
    assert.ok(dep.isError, 'refused');
    assert.match(text(dep), /^Refused/);
    const servers = json(await c.callTool({ name: 'vigil_list_resources', arguments: { type: 'Server' } }));
    assert.equal(servers.total, 0);
    await c.close();
  });

  it('never shows a secret as typed, even to an admin who sees them over the HTTP API', async () => {
    const secret = `mcp-secret-${RUN}-Zq81xK`;
    await v.write('CreateSecret', { name: `MCP_SECRET_${RUN.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`, value: secret, is_secret: true });
    assert.equal(
      (await v.write('RevealSecret', { name: `MCP_SECRET_${RUN.toUpperCase().replace(/[^A-Z0-9]/g, '_')}` })).value,
      secret,
      'the admin reads it over HTTP (no secrets password set)',
    );
    const { c } = await connect(admin);
    const r = text(await c.callTool({ name: 'vigil_read', arguments: { call: 'ListStoredSecrets' } }));
    assert.ok(!r.includes(secret), 'not over MCP');
    // reading one is never offered here, to an admin's Manage key either
    const reveal = await c.callTool({
      name: 'vigil_write',
      arguments: { call: 'RevealSecret', params: { name: `MCP_SECRET_${RUN.toUpperCase().replace(/[^A-Z0-9]/g, '_')}` } },
    });
    assert.ok(reveal.isError && !text(reveal).includes(secret), text(reveal));
    // a container that prints the secret: its logs come back masked
    const name = `${P}-leak`;
    const vn = `MCP_SECRET_${RUN.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`;
    await v.write('CreateApp', {
      name,
      config: {
        server_id: 'local',
        compose: `services:\n  leak:\n    image: nginx:alpine\n    command: ["sh", "-c", "echo token=\${{ secrets.${vn} }}; sleep 600"]\n`,
      },
    });
    const run = json(await c.callTool({ name: 'vigil_deploy', arguments: { type: 'app', name } }, undefined, { timeout: 300_000 }));
    assert.equal(run.status, 'succeeded', JSON.stringify(run));
    const logs = text(await c.callTool({ name: 'vigil_get_logs', arguments: { type: 'app', name, search: ['token='] } }));
    assert.match(logs, /token=/);
    assert.ok(!logs.includes(secret), logs);
    const inspect = text(await c.callTool({ name: 'vigil_inspect_container', arguments: { app: name, service: 'leak' } }));
    assert.ok(inspect.length > 100 && !inspect.includes(secret), 'inspect is masked');
    const resource = text(await c.callTool({ name: 'vigil_get_resource', arguments: { type: 'App', name } }));
    assert.match(resource, new RegExp(`\\$\\{\\{ secrets\\.${vn} \\}\\}`), 'the config shows the variable as written');
    await c.callTool({ name: 'vigil_destroy', arguments: { type: 'app', name, confirm: true } }, undefined, { timeout: 120_000 });
    await c.close();
  });

  it('explains a failed deploy: its stage, its error in words, the lines around it', async () => {
    const name = `${P}-bad`;
    const { c } = await connect(admin);
    await c.callTool({
      name: 'vigil_create_app',
      arguments: {
        name,
        server: 'local',
        compose: 'services:\n  app:\n    image: nginx:alpine\n    command: ["sh", "-c", "echo failing-now; exit 7"]\n',
        preview: false,
      },
    });
    const run = json(await c.callTool({ name: 'vigil_deploy', arguments: { type: 'app', name } }, undefined, { timeout: 300_000 }));
    assert.equal(run.status, 'failed', JSON.stringify(run));
    assert.ok(run.why?.failed_stage, 'a failed run says why at once');
    const why = json(await c.callTool({ name: 'vigil_explain_failure', arguments: { type: 'App', name } }));
    assert.equal(why.status, 'failed');
    assert.equal(why.run_id, run.run_id);
    assert.ok(why.failed_stage && why.error && why.log_around_error.lines.length >= 1, JSON.stringify(why));
    assert.match(why.error, /code 7|exit/i);
    await c.callTool({ name: 'vigil_destroy', arguments: { type: 'app', name, confirm: true } });
    await c.close();
  });

  it('checks the Origin, needs a key, and keeps a session to the key that opened it', async () => {
    const init = {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'raw', version: '1' } },
    };
    const post = (headers: Record<string, string>, body: unknown = init) =>
      fetch(`${v.url}/mcp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
        body: JSON.stringify(body),
      });
    const auth = { authorization: `Bearer ${admin.key}:${admin.secret}` };
    assert.equal((await post({ ...auth, origin: 'https://evil.example' })).status, 403, 'another site is refused');
    // a rebinding page reaches Core under its own name: the Origin matching the Host is not enough
    assert.equal((await post({ ...auth, origin: 'http://rebound.example:1234', host: 'rebound.example:1234' })).status, 403);
    assert.equal((await post({ ...auth, origin: 'https://allowed.example' })).status, 200, 'VIGIL_ALLOWED_ORIGINS lets one in');
    assert.equal((await post({ ...auth, origin: v.url })).status, 200, 'the public URL is Vigil’s own');
    const none = await post({});
    assert.equal(none.status, 401);
    assert.match(none.headers.get('www-authenticate') ?? '', /Bearer/);
    assert.equal((await post({ cookie: v.cookie })).status, 401, 'a browser session is not a key');
    assert.equal((await post({ authorization: `Bearer ${admin.key}:wrong` })).status, 401);

    const ok = await post(auth);
    const sid = ok.headers.get('mcp-session-id')!;
    assert.ok(sid);
    const other = await v.write('CreateApiKey', { name: 'mcp other' });
    const list = { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} };
    const hijack = await post(
      { authorization: `Bearer ${other.key}:${other.secret}`, 'mcp-session-id': sid, 'mcp-protocol-version': '2025-11-25' },
      list,
    );
    assert.equal(hijack.status, 404, 'another key cannot use the session');
  });

  it('turns off with the switch (admins), and an MCP session cannot turn it back on', async () => {
    const { c } = await connect(admin);
    const self = await c.callTool({ name: 'vigil_write', arguments: { call: 'UpdateMcpSettings', params: { enabled: true } } });
    assert.ok(self.isError);
    await c.close();
    const st = await v.read('GetMcpSettings');
    assert.equal(st.enabled, true);
    assert.equal(st.url, `${v.url}/mcp`);
    assert.ok(st.tools.length >= 20);
    await v.write('UpdateMcpSettings', { enabled: false });
    const r = await fetch(`${v.url}/mcp`, {
      method: 'POST',
      headers: { authorization: `Bearer ${admin.key}:${admin.secret}`, 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(r.status, 404);
    await v.write('UpdateMcpSettings', { enabled: true });
    const runs = await v.read<any[]>('ListActivity', { operation: 'UpdateMcpSettings', limit: 5 });
    assert.equal(runs.length, 2, 'both changes are recorded');
  });

  it('creates a sandbox, runs a command in it, and destroys it (with confirm)', async () => {
    const { c } = await connect(admin);
    const name = `vigil-test-mcp-${RUN.replace(/[^a-z0-9]/g, '')}`;
    const made = json(
      await c.callTool(
        { name: 'vigil_create_sandbox', arguments: { name, server: 'local', image: 'alpine', memory_mib: 256 } },
        undefined,
        { timeout: 120_000 },
      ),
    );
    assert.equal(made.created.name, name);
    assert.equal(made.boot.status, 'succeeded', JSON.stringify(made));
    const ran = json(
      await c.callTool({ name: 'vigil_run_in_sandbox', arguments: { name, command: 'echo from-mcp-sandbox' } }, undefined, {
        timeout: 120_000,
      }),
    );
    assert.equal(ran.status, 'succeeded', JSON.stringify(ran));
    assert.match(JSON.stringify(ran.stages), /from-mcp-sandbox/);
    const no = await c.callTool({ name: 'vigil_destroy_sandbox', arguments: { name } });
    assert.ok(no.isError);
    const gone = json(
      await c.callTool({ name: 'vigil_destroy_sandbox', arguments: { name, confirm: true, delete: true } }, undefined, {
        timeout: 120_000,
      }),
    );
    assert.equal(gone.status, 'succeeded');
    assert.equal(gone.deleted, true);
    await assert.rejects(v.read('GetSandbox', { sandbox: name }), /404/);
    await c.close();
  });

  it('a limited key: offered only the tools it can use, its shell refusals are errors that start no run, it names itself, and sees no secret names', async () => {
    const app = `${P}-web`;
    const sbx = `vigil-test-mcp-lim-${RUN.replace(/[^a-z0-9]/g, '')}`;
    await v.write('CreateSandbox', { name: sbx, config: { server_id: 'local', image: 'alpine' } });
    await v.write('CreateSecret', { name: `${P}_SECRET_NAME`.toUpperCase().replace(/-/g, '_'), value: 'x', is_secret: true });
    await v.write('CreateSecret', { name: `${P}_PLAIN_NAME`.toUpperCase().replace(/-/g, '_'), value: 'y', is_secret: false });
    const ro = await v.write('CreateApiKey', { name: 'mcp lim ro', access: 'View' });
    const rr = await v.write('CreateApiKey', { name: 'mcp lim rr', access: 'Operate' });
    const names = async (k: any) => {
      const { c } = await connect(k);
      const xs = (await c.listTools()).tools.map((t) => t.name);
      await c.close();
      return xs;
    };
    const roTools = await names(ro);
    for (const n of ['vigil_deploy', 'vigil_stop', 'vigil_run', 'vigil_create_app', 'vigil_run_in_sandbox', 'vigil_close_alert'])
      assert.ok(!roTools.includes(n), `${n} is not offered to a View only key`);
    for (const n of ['vigil_fleet_status', 'vigil_get_logs', 'vigil_read', 'vigil_write', 'vigil_execute'])
      assert.ok(roTools.includes(n), `${n} is offered to a View only key`);
    const rrTools = await names(rr);
    for (const n of ['vigil_create_app', 'vigil_create_sandbox', 'vigil_run_in_sandbox', 'vigil_close_alert'])
      assert.ok(!rrTools.includes(n), `${n} is not offered to View and operate`);
    for (const n of ['vigil_deploy', 'vigil_restart', 'vigil_run', 'vigil_execute', 'vigil_write'])
      assert.ok(rrTools.includes(n), `${n} is offered to View and operate`);
    assert.equal((await names(admin)).length, 28, 'a Manage key on all resources is offered every tool');

    const { c } = await connect(rr);
    const shells = async () =>
      (await v.read<any[]>('ListActivity', { limit: 500 })).filter(
        (u) => u.operation === 'RunAppService' || u.operation === 'RunSandboxCommand',
      ).length;
    const runsBefore = await shells();
    const one = await c.callTool({
      name: 'vigil_execute',
      arguments: { call: 'RunAppService', params: { app, service: 'web', command: 'id' } },
    });
    assert.ok(one.isError, text(one));
    assert.match(text(one), /^Refused: .*mcp lim rr.*a shell is a Manage key's only/);
    const two = await c.callTool({
      name: 'vigil_execute',
      arguments: { call: 'RunSandboxCommand', params: { sandbox: sbx, command: 'id' } },
    });
    assert.ok(two.isError, text(two));
    assert.match(text(two), /a shell is a Manage key's only/);
    assert.equal(await shells(), runsBefore, 'a refusal records no run');
    const fleet = json(await c.callTool({ name: 'vigil_fleet_status', arguments: {} }));
    assert.match(fleet.as, /^admin \(key mcp lim rr, View and operate, on all resources\)$/);
    await c.close();

    const r = await connect(ro);
    const vars = json(await r.c.callTool({ name: 'vigil_read', arguments: { call: 'ListStoredSecrets' } })).secrets;
    const vn = vars.map((x: any) => x.name);
    assert.ok(
      vn.some((n: string) => n.endsWith('_PLAIN_NAME')),
      'a plain variable is listed',
    );
    assert.ok(!vn.some((n: string) => n.endsWith('_SECRET_NAME')), "a secret's name is not shown to a View only key");
    await r.c.close();
    await v.write('DeleteSandbox', { sandbox: sbx });
  });

  it('vigil mcp relays stdio to Core with a profile’s key', async () => {
    const t = new StdioClientTransport({
      command: process.execPath,
      args: [`${ROOT}packages/cli/src/main.ts`, 'mcp'],
      env: {
        ...(process.env as Record<string, string>),
        VIGIL_URL: v.url,
        VIGIL_API_KEY: admin.key,
        VIGIL_API_SECRET: admin.secret,
        XDG_CONFIG_HOME: `${v.dataDir}/no-config`,
      },
      stderr: 'pipe',
    });
    const c = new Client({ name: 'stdio-test', version: '1.0.0' });
    await c.connect(t);
    const { tools } = await c.listTools();
    assert.ok(tools.some((x) => x.name === 'vigil_fleet_status'));
    const fleet = json(await c.callTool({ name: 'vigil_fleet_status', arguments: {} }));
    assert.equal(fleet.as, 'admin');
    await c.close();
  });
});
