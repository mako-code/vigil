/**
 * A real Core on the dind: log reads that hide what the live stream hides, searches that match after hiding, key
 * material that never crosses MCP, sign-ups that wait for approval whatever the environment says, and the secrets
 * policy's words.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { startCore, RUN } from './helpers.ts';
import { dind, ensureSwarmManager } from './dind.ts';
import { ensure } from './images.ts';

const P = `p24-${RUN}-`;
const SECRET = `p24-S3cr3t-${RUN}-value-9f2c7d`;
const v = await startCore({});
ensure('busybox:1.37');
const made: (() => void)[] = [];
after(async () => {
  for (const f of made) {
    try {
      f();
    } catch {}
  }
  for (const a of await v.read<any[]>('ListApps').catch(() => [])) {
    if (!a.name.startsWith(P)) continue;
    await v.run('DestroyApp', { app: a.id }).catch(() => {});
  }
  await v.stop();
});
async function until<T>(what: string, fn: () => Promise<T | undefined | false | null>, ms = 60_000): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const r = await fn().catch(() => undefined);
    if (r) return r;
    if (Date.now() - t0 > ms) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 300));
  }
}
const text = (lines: any[]) => lines.map((l) => l.text).join('\n');
/** the first lines a followed log sends over the browser's socket */
function follow(params: Record<string, unknown>): Promise<string> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${v.port}/ws`, { headers: { cookie: v.cookie } });
    let got = '';
    const done = () => (ws.close(), resolve(got));
    const timer = setTimeout(done, 4000);
    ws.on('error', reject);
    ws.on('open', () => ws.send(JSON.stringify({ t: 'stream', id: 's1', kind: 'container_logs', params: { tail: 50, ...params } })));
    ws.on('message', (raw) => {
      const m = JSON.parse(String(raw));
      if (m.id !== 's1') return;
      if (m.t === 'data') got += JSON.stringify(m.d);
      if (m.t === 'end' || got.includes('token=')) (clearTimeout(timer), done());
    });
  });
}

test("a container's log read through its server hides secrets as the live stream does: an app's container, and one no app owns", async () => {
  await v.write('SetSecrets', { changes: [{ name: 'P24_TOKEN', value: SECRET }] });
  const compose = `services:\n  web:\n    image: busybox:1.37\n    environment:\n      TOKEN: "\${{ secrets.P24_TOKEN }}"\n    command: ["sh", "-c", "echo p24-app token=$$TOKEN; trap 'exit 0' TERM; sleep 3600 & wait"]\n`;
  const app = await v.write<any>('CreateApp', { name: `${P}app`, config: { server_id: 'local', compose, verify_s: 4 } });
  const u = await v.run('DeployApp', { app: app.id });
  assert.ok(u.success, v.logsOf(u));
  const mine = (await v.read<any[]>('ListAppServices', { app: app.id }))[0]?.container?.name ?? `${P}app-web-1`;
  // a container nobody deployed from Vigil, printing a value Vigil holds
  const loose = `${P}loose`;
  dind('run', '-d', '--name', loose, 'busybox:1.37', 'sh', '-c', `echo p24-loose token=${SECRET}; trap 'exit 0' TERM; sleep 3600 & wait`);
  made.push(() => dind('rm', '-f', loose));
  for (const [container, mark] of [
    [mine, 'p24-app'],
    [loose, 'p24-loose'],
  ] as const) {
    const lines = await until(`${container}'s log`, async () => {
      const l = await v.read<any[]>('GetContainerLog', { server: 'local', container, tail: 100 });
      return text(l).includes(`${mark} token=`) && l;
    });
    assert.ok(!text(lines).includes(SECRET), `GetContainerLog of ${container} shows the secret:\n${text(lines)}`);
    assert.match(text(lines), new RegExp(`${mark} token=«secret»`));
    // what the stream of the same container shows, for the same reader
    const live = await follow({ server: 'local', container });
    assert.match(live, new RegExp(`${mark} token=`));
    assert.ok(!live.includes(SECRET), `the live stream of ${container} shows the secret`);
  }
  // the app's own log, as before
  assert.ok(!text(await v.read<any[]>('GetAppLog', { app: app.id })).includes(SECRET));
});

test("a log search matches after the secrets are hidden: a term cannot confirm a secret's value, in any log search", async () => {
  const app = (await v.read<any[]>('ListApps')).find((a) => a.name === `${P}app`);
  const mine = (await v.read<any[]>('ListAppServices', { app: app.id }))[0]?.container?.name ?? `${P}app-web-1`;
  for (const [container, mark] of [
    [mine, 'p24-app'],
    [`${P}loose`, 'p24-loose'],
  ] as const) {
    const search = (terms: string[], o: object = {}) => v.read<any[]>('SearchContainerLog', { server: 'local', container, terms, ...o });
    // the line is found by what a reader may see of it, with the value hidden
    const found = await search([mark]);
    assert.equal(found.length, 1, text(found));
    assert.ok(!text(found).includes(SECRET), `SearchContainerLog of ${container} shows the secret`);
    // a guess at the value, whole or in part, finds nothing: right and wrong guesses answer alike
    for (const guess of [SECRET, SECRET.slice(0, 12), SECRET.slice(-8), SECRET.toUpperCase()]) {
      assert.deepEqual(
        await search([guess]),
        [],
        `a search for ${JSON.stringify(guess)} in ${container} found the line that holds the secret`,
      );
      assert.deepEqual(await search([guess, 'never-in-any-line'], { combinator: 'Or' }), []);
    }
    assert.deepEqual(await search(['not-the-secret-either']), []);
    // inverted, a right guess and a wrong one keep the same lines
    assert.deepEqual(text(await search([SECRET], { invert: true })), text(await search(['a-wrong-guess-entirely'], { invert: true })));
  }
  // the app's own search (already so before this pass) and its services'
  assert.deepEqual(await v.read('SearchAppLog', { app: app.id, terms: [SECRET] }), []);
  assert.equal((await v.read<any[]>('SearchAppLog', { app: app.id, terms: ['p24-app'] })).length, 1);
});

test("a swarm service's log read through its swarm hides secrets, and its search matches after hiding", async (t) => {
  if (!ensureSwarmManager()) return t.skip('dind is not a swarm manager');
  const svc = `${P}svc`;
  const sw = await v.write<any>('CreateSwarm', { name: `${P}swarm`, config: { server_ids: ['local'] } });
  dind(
    'service',
    'create',
    '--detach',
    '--name',
    svc,
    '--replicas',
    '1',
    'busybox:1.37',
    'sh',
    '-c',
    `echo p24-svc token=${SECRET}; sleep 3600`,
  );
  made.push(() => dind('service', 'rm', svc));
  const lines = await until(
    "the service's log",
    async () => {
      const l = await v.read<any[]>('GetSwarmServiceLog', { swarm: sw.id, service: svc, tail: 50 });
      return text(l).includes('p24-svc token=') && l;
    },
    120_000,
  );
  assert.ok(!text(lines).includes(SECRET), `GetSwarmServiceLog shows the secret:\n${text(lines)}`);
  const search = (terms: string[]) => v.read<any[]>('SearchSwarmServiceLog', { swarm: sw.id, service: svc, terms });
  const found = await search(['p24-svc']);
  assert.equal(found.length, 1);
  assert.ok(!text(found).includes(SECRET), 'SearchSwarmServiceLog shows the secret');
  assert.deepEqual(await search([SECRET]), [], "a search for the secret's value found its line");
  assert.deepEqual(await search([SECRET.slice(0, 12)]), []);
});

// ---------------------------------------------------------------- MCP
const mcpText = (r: any) => String(r.content?.[0]?.text ?? '');
async function mcp() {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
  const k = await v.write<any>('CreateApiKey', { name: `${P}mcp` });
  const t = new StreamableHTTPClientTransport(new URL(`${v.url}/mcp`), {
    requestInit: { headers: { authorization: `Bearer ${k.key}:${k.secret}` } },
  });
  const c = new Client({ name: 'vigil-test', version: '1.0.0' }, {});
  await c.connect(t);
  made.push(() => void t.close());
  return c;
}

test("key material and the vault's and backups' encryption never cross MCP: an admin's key is refused each call, of any kind, and the list leaves them out", async () => {
  const c = await mcp();
  const refused = async (tool: string, call: string, params: object = {}) => {
    const r: any = await c.callTool({
      name: tool,
      arguments: {
        call,
        params,
        ...(tool === 'vigil_read' ? {} : { confirm: true }),
        ...(tool === 'vigil_execute' ? { wait: false } : {}),
      },
    });
    assert.ok(r.isError && /not offered over MCP/.test(mcpText(r)), `${call} over ${tool} was not refused: ${mcpText(r).slice(0, 300)}`);
  };
  // the five the catalog let through: the backup key itself (its private half), its rotation, a key put in, backups'
  // encryption switched off, the vault key rotated
  for (const call of ['ShowBackupKey', 'RotateBackupKey', 'AddBackupKey', 'UpdateBackupEncryption', 'RotateVaultKey'])
    await refused('vigil_write', call);
  // their siblings: agents' keys and what binds a server to its agent, the LDAP bind password as typed
  for (const call of ['RotateServerKeys', 'UpdateServerPublicKey', 'BindServerKey', 'CreateOnboardingKey', 'RevealLdapBindPassword'])
    await refused('vigil_write', call, { server: 'local' });
  for (const call of ['RotateAllServerKeys', 'RotateCoreKeys']) await refused('vigil_execute', call);
  // a read that hands out a token: a swarm's join command
  await refused('vigil_read', 'GetSwarmJoinCommand', { swarm: `${P}swarm`, role: 'manager' });
  // nothing was done: the backup key was never shown, the key ids are what they were
  const bk = await v.read<any>('GetBackupKey');
  assert.ok(!bk.key?.saved_at, 'the backup key was shown to an MCP session');
  // a read that says a state only is still there
  const status: any = await c.callTool({ name: 'vigil_read', arguments: { call: 'GetVaultKeyStatus' } });
  assert.ok(!status.isError, mcpText(status));
  // and the list of calls offers none of a refused class
  const { MCP_BLOCKED_CLASSES, MCP_CLASS_READS, mcpRefuses } = (await import('../src/mcp/catalog.ts')) as any;
  const listed = JSON.parse(mcpText(await c.callTool({ name: 'vigil_list_calls', arguments: {} })));
  const names = [...listed.reads, ...listed.writes, ...listed.executions].map((x: any) => x.name as string);
  assert.ok(names.length > 250, `vigil_list_calls lists ${names.length} calls`);
  for (const n of names) {
    if (MCP_CLASS_READS.has(n)) continue;
    assert.ok(!MCP_BLOCKED_CLASSES.some((re: RegExp) => re.test(n)), `vigil_list_calls offers ${n}`);
  }
  for (const n of [
    'ShowBackupKey',
    'RotateVaultKey',
    'UpdateBackupEncryption',
    'GetSwarmJoinCommand',
    'RevealLdapBindPassword',
    'RevealSecret',
    'CreateApiKey',
  ])
    assert.ok(!names.includes(n), `${n} is listed`);
  // deny by default: a call of such a class that does not exist yet is refused the day it is registered
  for (const [kind, n] of [
    ['write', 'ShowAuditSigningKey'],
    ['write', 'UpdateVolumeEncryption'],
    ['read', 'GetAgentToken'],
    ['execute', 'RotateEveryVaultKey'],
    ['read', 'RevealAnything'],
    ['write', 'SetRecoveryCodes'],
  ] as const) {
    assert.equal(mcpRefuses(kind, n), true, `${kind} ${n} would be offered`);
  }
  // only reads are ever excepted, and only the listed ones
  for (const n of MCP_CLASS_READS) assert.equal(mcpRefuses('write', n), true);
  assert.equal(mcpRefuses('read', 'ListApps'), false);
  assert.equal(mcpRefuses('write', 'UpdateApp'), false);
  assert.equal(mcpRefuses('read', 'GetKeyboardShortcuts'), false);
});

// ---------------------------------------------------------------- sign-ups
test("a sign-up waits for an admin's approval whatever the environment says: VIGIL_ENABLE_NEW_USERS=true lets nobody in", async () => {
  // the policy as an admin reads it in Settings: sign-ups "with an admin's approval"; and the old switch, set
  const c = await startCore({ env: { VIGIL_LOCAL_AGENT: 'false', VIGIL_SIGN_UPS: 'approval', VIGIL_ENABLE_NEW_USERS: 'true' } });
  try {
    assert.equal((await c.read<any>('GetSecurityPolicy')).policy.accounts.sign_up, 'approval');
    const post = (path: string, body: object) =>
      fetch(`${c.url}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const made = await post('/auth/signup', { username: 'p24-walk-in', password: 'p24-walk-in-password-1' });
    const body = (await made.json()) as { pending?: boolean; user?: { enabled?: boolean } };
    assert.equal(made.headers.get('set-cookie'), null, 'a sign-up was signed in at once: nobody approved it');
    assert.equal(body.pending, true);
    assert.equal(body.user?.enabled, false);
    const login = await post('/auth/login', { username: 'p24-walk-in', password: 'p24-walk-in-password-1' });
    assert.ok(!login.ok && !login.headers.get('set-cookie'), `an account nobody approved signed in (${login.status})`);
    const u = (await c.read<any[]>('ListUsers')).find((x) => x.username === 'p24-walk-in');
    assert.equal(u.enabled, false);
    // an admin's approval is what lets them in
    await c.write('UpdateUserCreateRights', { user: u.id, enabled: true });
    const after = await post('/auth/login', { username: 'p24-walk-in', password: 'p24-walk-in-password-1' });
    assert.ok(after.ok && after.headers.get('set-cookie'));
  } finally {
    await c.stop();
  }
});

test('the secrets policy says what is so and carries no mark of a question nobody asks (use_asked is gone)', async () => {
  assert.deepEqual(Object.keys(await v.read('GetSecretsPolicy')).sort(), ['default_use', 'sharing']);
  await v.write('SetSecretsPolicy', { default_use: 'nobody' });
  const p = await v.read<any>('GetSecretsPolicy');
  assert.deepEqual(Object.keys(p).sort(), ['default_use', 'sharing']);
  assert.equal(p.default_use, 'nobody');
  await v.write('SetSecretsPolicy', { default_use: 'everyone' });
});
