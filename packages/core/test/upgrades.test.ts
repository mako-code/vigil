/**
 * Upgrading an agent from the app, end to end in the dind: a release channel in the local release registry
 * (upgrade-release.ts: stand-in agent images 0.9.1 … 0.9.5, signed with a test key or not), an agent container
 * `upg-agent-<run>` from 0.9.1 that Core dials, upgraded to 0.9.2 (it connects again with the same key, the old container
 * is gone), then to 0.9.3, which never connects and is rolled back. Refused before anything is pulled: an unsigned
 * image, one signed with another key, a major version without its confirmation, a server outside its maintenance
 * windows, a person without Write, a View and operate key. Core's own upgrade is refused from a checkout with how to do it
 * by hand. The local release's real signature verifies against the chosen public key.
 */
import { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RUN, runPort, startCore, type Vigil } from './helpers.ts';
import { dind } from './dind.ts';
import { upgradeTests, RELEASE_VERSION, digestOf, keyPair, pushAgent, registryHosts, REPO, retag, signTag } from './upgrade-release.ts';

const P = `upg-${RUN}`;
const AGENT = `upg-agent-${RUN}`;
const KEYS = `upg-agent-keys-${RUN}`;
// a port on the dind the agent publishes, moved by the run's tag (two runs never ask for the same one)
const PORT = runPort(27481);
const { ok, it, removeImages } = await upgradeTests('agent');
let v: Vigil;
let server = '';
let tmp = '';
const hosts = registryHosts();

const sweep = () => {
  for (const n of [AGENT, `${AGENT}-before-upgrade`, `${AGENT}-upgrade`]) {
    try {
      dind('rm', '-f', n);
    } catch {}
  }
  try {
    dind('volume', 'rm', '-f', KEYS);
  } catch {}
};

async function until<T>(fn: () => Promise<T | undefined | false>, ms: number, what: string): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const r = await fn().catch(() => undefined);
    if (r) return r;
    if (Date.now() - t0 > ms) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 500));
  }
}
const serverRow = async () => (await v.read<any[]>('ListServers')).find((s) => s.id === server);

before(async () => {
  if (!ok) return;
  sweep();
  tmp = mkdtempSync(join(tmpdir(), 'upg-'));
  const release = keyPair();
  const stranger = keyPair();
  writeFileSync(join(tmp, 'release.pub'), release.pem);
  for (const [ver, o] of [
    ['0.9.1', {}],
    ['0.9.2', {}],
    ['0.9.3', { never: true }],
    ['0.9.4', {}],
    ['0.9.5', {}],
  ] as const)
    pushAgent(ver, o);
  for (const ver of ['0.9.1', '0.9.2', '0.9.3']) await signTag(ver, release.priv);
  await signTag('0.9.5', stranger.priv);
  v = await startCore({
    env: {
      VIGIL_UPDATE_REGISTRY: hosts.here,
      VIGIL_UPDATE_AGENT_IMAGE: `${hosts.here}/${REPO}`,
      VIGIL_UPDATE_CORE_IMAGE: `${hosts.here}/${REPO}`,
      VIGIL_UPDATE_PULL_REGISTRY: hosts.dind,
      VIGIL_UPDATE_KEY: join(tmp, 'release.pub'),
    },
  });
  dind(
    'run',
    '-d',
    '--name',
    AGENT,
    '-p',
    `${PORT}:8461`,
    '-v',
    '/var/run/docker.sock:/var/run/docker.sock',
    '-v',
    `${KEYS}:/etc/vigil`,
    '-e',
    'VIGIL_TRUST_FIRST_CORE=1',
    '--label',
    `vigil.test=${P}`,
    `${hosts.dind}/${REPO}:0.9.1`,
  );
  const ip = hosts.here.split(':')[0];
  server = (await v.write<any>('CreateServer', { name: P, config: { address: `ws://${ip}:${PORT}` } })).id;
  await until(
    async () => (await serverRow())?.state === 'Ok' && (await serverRow())?.info?.version === '0.9.1',
    60_000,
    `${P} to connect at 0.9.1:\n${dind('logs', AGENT)}`,
  );
});
after(async () => {
  if (!ok) return;
  await v?.stop();
  sweep();
  removeImages();
  rmSync(tmp, { recursive: true, force: true });
});

describe('the release channel', () => {
  it('reads the newest version from the registry, and every server row says when its agent is behind', async () => {
    const u = await v.run('CheckForUpgrades', {});
    assert.ok(u.success, v.logsOf(u));
    const st = await v.read<any>('GetUpgradeStatus');
    assert.equal(st.channel.agent.latest, '0.9.5');
    assert.equal(st.channel.prereleases, false);
    assert.equal((await serverRow()).info.version_newer, '0.9.5');
    const local = (await v.read<any[]>('ListServers')).find((s) => s.info.local);
    assert.equal(local.info.version_newer, undefined, 'the embedded agent upgrades with Core');
  });

  it('knows how the agent runs: a container from the vigil-agent image', async () => {
    const a = await v.read<any>('GetAgentUpgrade', { server });
    assert.equal(a.how.kind, 'container', JSON.stringify(a));
    assert.equal(a.how.container, AGENT);
    const local = await v.read<any>('GetAgentUpgrade', { server: 'local' });
    assert.equal(local.how.kind, 'embedded');
  });
});

describe('refused before anything is pulled', () => {
  it('an unsigned image (until an admin allows unsigned images), and one signed with another key, always', async () => {
    const u = await v.run('UpgradeAgent', { server, version: '0.9.4' });
    assert.equal(u.success, false);
    assert.match(v.logsOf(u), /is not signed .*Nothing was pulled\. An admin can allow unsigned images in Settings › Core/s);
    const w = await v.run('UpgradeAgent', { server, version: '0.9.5' });
    assert.equal(w.success, false);
    assert.match(v.logsOf(w), /does not verify with Vigil's release key/);
    await v.write('UpdateUpgradeSettings', { allow_unsigned: true });
    const again = await v.run('UpgradeAgent', { server, version: '0.9.5' });
    assert.match(v.logsOf(again), /does not verify/, 'allowing unsigned images never lets a bad signature through');
    await v.write('UpdateUpgradeSettings', { allow_unsigned: false });
    assert.equal((await serverRow()).info.version, '0.9.1');
    // taking unsigned images, and refusing them again, are in the audit log (SET-29); offering pre-releases is not
    await v.write('UpdateUpgradeSettings', { prereleases: true });
    await v.write('UpdateUpgradeSettings', { prereleases: false });
    const events = (
      await v.read<{ events: { action: string; details?: Record<string, unknown> }[] }>('ListAuditEvents', { limit: 100 })
    ).events.filter((e) => e.details?.operation === 'UpdateUpgradeSettings');
    assert.deepEqual(
      events.map((e) => [e.action, e.details?.changes, e.details?.to]),
      [
        ['policy.changed', ['allow_unsigned'], 'false'],
        ['policy.changed', ['allow_unsigned'], 'true'],
      ],
    );
  });

  it('a major version without its confirmation, naming the Upgrade guide', async () => {
    await assert.rejects(
      v.execute('UpgradeAgent', { server, version: '1.0.0' }),
      (e: any) => e.status === 409 && /crosses a major version .*Upgrade guide \(\/docs\/prologue\/upgrade\)/.test(e.message),
    );
  });

  it('a server outside its maintenance windows, unless now anyway', async () => {
    const s = await v.read<any>('GetServer', { server });
    const hour = (new Date().getHours() + 12) % 24;
    await v.write('UpdateServer', {
      server: server,
      config: {
        ...s.config,
        maintenance_windows: [
          { name: 'night', schedule_type: 'Daily', hour, minute: 0, duration_minutes: 30, enabled: true, timezone: '' },
        ],
      },
    });
    await assert.rejects(
      v.execute('UpgradeAgent', { server, version: '0.9.1' }),
      (e: any) => e.status === 409 && /outside its maintenance windows/.test(e.message),
    );
    const u = await v.run('UpgradeAgent', { server, version: '0.9.1', anyway: true });
    assert.ok(u.success, v.logsOf(u));
    assert.match(v.logsOf(u), /already runs 0\.9\.1/);
    await v.write('UpdateServer', { server: server, config: { ...s.config, maintenance_windows: [] } });
  });

  it('a person without Manage on the server, and a View and operate key; Core needs an admin', async () => {
    const name = `${P}-ann`;
    await fetch(`${v.url}/auth/signup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: name, password: 'upg-ann-password-1' }),
    });
    const id = (await v.read<any[]>('ListUsers', {})).find((u) => u.username === name).id;
    await v.write('UpdateUserCreateRights', { user: id, enabled: true });
    await v.write('GrantOnResource', {
      user_target: { type: 'User', id },
      resource_target: { type: 'Server', id: server },
      permission: 'Operate',
    });
    const ann = await v.as(name, 'upg-ann-password-1');
    await assert.rejects(ann.execute('UpgradeAgent', { server, version: '0.9.2' }), (e: any) => e.status === 403);
    await assert.rejects(ann.execute('UpgradeAgents', { servers: [server] }), (e: any) => e.status === 403);
    await assert.rejects(ann.execute('UpgradeCore', {}), (e: any) => e.status === 403);
    const k = await v.write<any>('CreateApiKey', { name: 'upg run', access: 'Operate' });
    const r = await fetch(`${v.url}/api/v1/UpgradeAgent`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': k.key, 'x-api-secret': k.secret },
      body: JSON.stringify({ server, version: '0.9.2' }),
    });
    assert.equal(r.status, 403, await r.text());
  });

  it('Core from a checkout: says how to upgrade it by hand and offers nothing', async () => {
    const st = await v.read<any>('GetUpgradeStatus');
    assert.equal(st.core.how.kind, 'other');
    assert.match(st.core.by_hand, /git pull\n {2}npm ci\n {2}npm run agent:go\n {2}npm run build -w web/);
    await assert.rejects(v.execute('UpgradeCore', {}), (e: any) => e.status === 409 && /by hand/.test(e.message));
  });
});

describe('the agent dance', () => {
  it('0.9.1 → 0.9.2: the new agent connects with the same key, the old container is removed', async () => {
    const before = await v.read<any>('GetServer', { server });
    const u = await v.run('UpgradeAgent', { server, version: '0.9.2', timeout_s: 90 }, 240_000);
    assert.ok(u.success, v.logsOf(u));
    const logs = v.logsOf(u);
    assert.match(logs, /Signature checked: a sigstore bundle signed with the key/);
    assert.match(logs, /The new agent 0\.9\.2 connected with .*'s key/);
    assert.match(logs, /Removed the old container/);
    const row = await serverRow();
    assert.equal(row.state, 'Ok');
    assert.equal(row.info.version, '0.9.2');
    const after_ = await v.read<any>('GetServer', { server });
    assert.equal(after_.config.public_key, before.config.public_key, 'the same identity key');
    assert.equal(after_.info.public_key_seen, before.config.public_key, 'proven by the handshake');
    const img = dind('inspect', '-f', '{{.Config.Image}}', AGENT).trim();
    assert.equal(img, `${hosts.dind}/${REPO}@${(await digestOf('0.9.2')).digest}`, 'pulled by the digest whose signature was checked');
    assert.throws(() => dind('inspect', `${AGENT}-before-upgrade`), 'the old container is gone');
    assert.throws(() => dind('inspect', `${AGENT}-upgrade`), 'the helper is gone');
    // the keys volume and the published port came along
    assert.match(
      dind('inspect', '-f', '{{range .Mounts}}{{.Name}} {{end}}{{json .HostConfig.PortBindings}}', AGENT),
      new RegExp(`${KEYS}.*"HostPort":"${PORT}"`),
    );
  });

  it('0.9.2 → 0.9.3, which never connects: rolled back to 0.9.2, and the run says why; one upgrade of a server at a time', async () => {
    const started = await v.execute('UpgradeAgent', { server, version: '0.9.3', timeout_s: 20 });
    // while it runs, another upgrade of the same server is refused
    await until(async () => ((await v.read<any>('GetRun', { id: started.id })).logs ?? []).length > 0, 30_000, 'the run to start');
    await assert.rejects(
      v.execute('UpgradeAgent', { server, version: '0.9.3' }),
      (e: any) => e.status === 409 && /being upgraded already/.test(e.message),
    );
    const u = await v.waitUpdate(started.id, 240_000);
    assert.equal(u.success, false);
    const logs = v.logsOf(u);
    assert.match(logs, /The old agent 0\.9\.2 connected again/);
    assert.match(logs, /did not connect to Core within 20 s/);
    assert.match(logs, /rolled back to 0\.9\.2/);
    const row = await until(async () => ((await serverRow())?.state === 'Ok' ? serverRow() : undefined), 30_000, 'the server back');
    assert.equal(row.info.version, '0.9.2');
    assert.equal(dind('inspect', '-f', '{{.Config.Image}}', AGENT).trim(), `${hosts.dind}/${REPO}@${(await digestOf('0.9.2')).digest}`);
    assert.throws(() => dind('inspect', `${AGENT}-before-upgrade`));
  });

  it('a signed older release offered under a newer version is refused before it runs', async () => {
    // the registry names the signed 0.9.2 as 0.9.6: its signature verifies (it is a real release), its version does not
    await retag('0.9.2', '0.9.6');
    const before = dind('inspect', '-f', '{{.Id}}', AGENT).trim();
    const u = await v.run('UpgradeAgent', { server, version: '0.9.6' }, 240_000);
    assert.equal(u.success, false);
    assert.match(v.logsOf(u), /Signature checked/);
    assert.match(
      v.logsOf(u),
      /says it is version 0\.9\.2, not 0\.9\.6: a registry offered another release under this version's tag\. Nothing was started/,
    );
    assert.equal(dind('inspect', '-f', '{{.Id}}', AGENT).trim(), before, 'the agent container was never swapped');
    assert.throws(() => dind('inspect', `${AGENT}-upgrade`), 'no helper was started');
    assert.equal((await serverRow()).info.version, '0.9.2');
  });

  it('several agents: none behind the chosen version is upgraded twice', async () => {
    const u = await v.run('UpgradeAgents', { servers: [server], pause_s: 0 });
    // the channel's newest is 0.9.5 (signed with another key): the batch stops at that failure
    assert.equal(u.success, false);
    assert.match(v.logsOf(u), /does not verify/);
    assert.equal((await serverRow()).info.version, '0.9.2');
  });
});

describe("the local release's own signature", () => {
  it('vigil-agent and vigil-core from npm run release:local verify against the chosen public key', async () => {
    const { repositoryReader, registryTrust } = await import('../src/registry.ts');
    const { checkSignature } = await import('@vigil/shared/node/cosign');
    registryTrust.allow = [...registryTrust.allow, hosts.here];
    const pem = readFileSync(process.env.VIGIL_COSIGN_PUB ?? new URL('../../../cosign.pub', import.meta.url), 'utf8');
    for (const name of ['vigil-agent', 'vigil-core']) {
      const reg = repositoryReader(`${hosts.here}/${name}`);
      const m = await reg.manifest(RELEASE_VERSION);
      assert.ok(m, `missing ${name}:${RELEASE_VERSION}`);
      const r = await checkSignature(
        { referrers: reg.referrers, blob: reg.blob, manifest: async (x) => (await reg.manifest(x))?.body },
        m.digest,
        pem,
      );
      assert.deepEqual(r, { signed: true, ok: true, detail: 'a sigstore bundle signed with the key' }, `${name}:${RELEASE_VERSION}`);
      const stranger = keyPair();
      assert.equal(
        (
          await checkSignature(
            { referrers: reg.referrers, blob: reg.blob, manifest: async (x) => (await reg.manifest(x))?.body },
            m.digest,
            stranger.pem,
          )
        ).ok,
        false,
      );
    }
  });
});
