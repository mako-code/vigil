/**
 * Upgrading Core from the app, end to end in the dind: a stand-in Core 0.9.1 in a container `upg-core-<run>` (the local
 * release's vigil-core image with this checkout's sources and VIGIL_VERSION), its data in the volume
 * `upg-core-data-<run>`. UpgradeCore to 0.9.2: the database is backed up (encrypted), the image's signature checked,
 * the helper stops this Core, starts 0.9.2 on the same data, which answers its health check and finishes the run.
 * Then to 0.9.3, which never answers: the helper puts the database back and starts 0.9.2 again, which finishes the run
 * as failed with the reason.
 */
import { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import { RUN, runPort } from './helpers.ts';
import { dind } from './dind.ts';
import { parseTestResponse, recordApiStatus } from './api-traffic.ts';
import { upgradeTests, CORE_REPO, digestOf, keyPair, pushAgent, registryHosts, signTag } from './upgrade-release.ts';

const NAME = `upg-core-${RUN}`;
const DATA = `upg-core-data-${RUN}`;
// a port on the dind Core publishes, moved by the run's tag (two runs never ask for the same one)
const PORT = runPort(27482);
// it runs as `docker compose` would have made it: the labels say the file and service
const COMPOSE_FILE = `/srv/upg-${RUN}/compose.yaml`;
const { ok, it, removeImages } = await upgradeTests('core');
const hosts = registryHosts();
const url = `http://${hosts.here.split(':')[0]}:${PORT}`;
const PASS = 'upg-core-admin-pw-1';
let cookie = '';

const sweep = () => {
  for (const n of [NAME, `${NAME}-before-upgrade`, `${NAME}-upgrade`]) {
    try {
      dind('rm', '-f', n);
    } catch {}
  }
  try {
    dind('volume', 'rm', '-f', DATA);
  } catch {}
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(fn: () => Promise<T | undefined | false>, ms: number, what: string): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const r = await fn().catch(() => undefined);
    if (r) return r;
    if (Date.now() - t0 > ms)
      throw new Error(
        `Timed out waiting for ${what}\n${(() => {
          try {
            return dind('logs', '--tail', '40', NAME);
          } catch {
            return '';
          }
        })()}`,
      );
    await sleep(1000);
  }
}
const health = async () => (await (await fetch(`${url}/health`)).json()) as { ok: boolean; version: string };
const call = async (name: string, params: object = {}) => {
  const r = await fetch(`${url}/api/v1/${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify(params),
  });
  recordApiStatus(name, r.status);
  const t = await r.text();
  if (!r.ok) throw new Error(`${name} ${r.status}: ${t}`);
  return parseTestResponse(r, t);
};
const signIn = async () => {
  const r = await fetch(`${url}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: PASS }),
  });
  cookie = (r.headers.get('set-cookie') ?? '').split(';')[0]!;
  return !!cookie;
};
const update = (id: string) => call('GetRun', { id });
const logsOf = (u: any) => (u.logs ?? []).map((l: any) => `[${l.stage}] ${l.stdout}${l.stderr}`).join('\n');

async function upgradeCore(version: string, timeout_s: number) {
  const startedAt = () => dind('inspect', '-f', '{{.State.StartedAt}}', NAME).trim();
  const before = startedAt();
  const from = (await health()).version;
  const u = await call('UpgradeCore', { version, timeout_s });
  await until(
    async () => startedAt() !== before || (await update(u.id)).status === 'Complete',
    240_000,
    'a replacement Core or a completed upgrade run',
  );
  await until(async () => (await health()).ok, 240_000, 'Core to answer');
  await until(signIn, 30_000, 'sign-in after the upgrade attempt');
  const done = await until(
    async () => {
      const run = await update(u.id);
      return run.status === 'Complete' ? run : undefined;
    },
    240_000,
    'the upgrade result',
  );
  assert.notEqual(startedAt(), before, `Core did not restart\n${logsOf(done)}`);
  assert.equal((await health()).version, done.success ? version : from, logsOf(done));
  return done;
}

before(async () => {
  if (!ok) return;
  sweep();
  const release = keyPair();
  for (const [ver, o] of [
    ['0.9.1', {}],
    ['0.9.2', {}],
    ['0.9.3', { never: true }],
  ] as const)
    pushAgent(ver, { ...o, core: true, repo: CORE_REPO });
  for (const ver of ['0.9.1', '0.9.2', '0.9.3']) await signTag(ver, release.priv, CORE_REPO);
  // the registry as a container on the dind's bridge reaches it
  reg = `${dind('inspect', '-f', '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}', 'lci-release-registry').trim().split(' ')[0]}:5000`;
  key = release.pem;
  startCoreAt('0.9.1');
  await until(async () => (await health()).version === '0.9.1', 90_000, 'Core 0.9.1 to answer');
  await until(signIn, 30_000, 'the admin to sign in');
});
let reg = '';
let key = '';
/** Core's container from the image of `version`, on its data, as its compose file would make it */
function startCoreAt(version: string) {
  dind(
    'run',
    '-d',
    '--name',
    NAME,
    '-p',
    `${PORT}:8460`,
    '-v',
    '/var/run/docker.sock:/var/run/docker.sock',
    '-v',
    `${DATA}:/var/lib/vigil`,
    '-e',
    'VIGIL_INIT_ADMIN_USERNAME=admin',
    '-e',
    `VIGIL_INIT_ADMIN_PASSWORD=${PASS}`,
    '-e',
    `VIGIL_UPDATE_REGISTRY=${reg}`,
    '-e',
    `VIGIL_UPDATE_CORE_IMAGE=${reg}/${CORE_REPO}`,
    '-e',
    `VIGIL_UPDATE_AGENT_IMAGE=${reg}/${CORE_REPO}`,
    '-e',
    `VIGIL_UPDATE_PULL_REGISTRY=${hosts.dind}`,
    '-e',
    `VIGIL_UPDATE_KEY=${key}`,
    '-e',
    'VIGIL_UPDATE_CHECK=false',
    '-e',
    `VIGIL_LOCAL_SERVER_NAME=${NAME}`,
    '-e',
    `VIGIL_CARE_ONLY=${NAME}`,
    '--label',
    `vigil.test=${NAME}`,
    '--label',
    `com.docker.compose.project=upg-${RUN}`,
    '--label',
    'com.docker.compose.service=core',
    '--label',
    `com.docker.compose.project.config_files=${COMPOSE_FILE}`,
    `${hosts.dind}/${CORE_REPO}:${version}`,
  );
}
after(() => {
  if (!ok) return;
  sweep();
  removeImages();
});

describe('Core upgrades itself through a helper container', () => {
  it('knows it runs in a container from the vigil-core image', async () => {
    await call('CheckForUpgrades');
    const st = await until(
      async () => {
        const s = await call('GetUpgradeStatus');
        return s.channel.core?.latest && s.core.how.kind === 'container' ? s : undefined;
      },
      30_000,
      'the channel and how Core runs',
    );
    assert.equal(st.core.how.container, NAME);
    assert.equal(st.core.newer, '0.9.3');
    // run by compose: before an upgrade, what to change in its file once it is done
    assert.equal(st.core.compose.file, COMPOSE_FILE);
    assert.equal(st.core.compose.before.line, `image: ${hosts.dind}/${CORE_REPO}:0.9.3`);
    assert.match(
      st.core.compose.before.text,
      new RegExp(
        `^Core runs from ${COMPOSE_FILE}, service core; after the upgrade, change its image line .*or 0\\.9\\.1 comes back the next time compose makes the container again`,
      ),
    );
    assert.equal(st.core.compose.after, undefined);
  });

  it('0.9.1 → 0.9.2: backed up, checked, swapped; the new Core finishes the run', async () => {
    const done = await upgradeCore('0.9.2', 120);
    const logs = logsOf(done);
    assert.ok(done.success, logs);
    assert.match(logs, /\[Back up the database\] Backed up/);
    assert.match(logs, /Signature checked/);
    assert.match(logs, /Copied the database/);
    assert.match(logs, /The new Core 0\.9\.2 answers its health check/);
    assert.match(logs, /\[Core started again\] This Core runs 0\.9\.2/);
    const backups = await call('ListCoreBackups');
    assert.ok(
      backups.some((b: any) => b.encrypted),
      'an encrypted backup was made first',
    );
    assert.throws(() => dind('inspect', `${NAME}-before-upgrade`));
    assert.throws(() => dind('inspect', `${NAME}-upgrade`));
    assert.match(dind('inspect', '-f', '{{range .Mounts}}{{.Name}} {{end}}', NAME), new RegExp(DATA));
    // run by compose: after the upgrade, the exact line its file needs, or compose brings 0.9.1 back
    const line = `image: ${hosts.dind}/${CORE_REPO}@${(await digestOf('0.9.2', CORE_REPO)).digest}`;
    assert.match(logs, /Core runs from .* upgraded from 0\.9\.1 to 0\.9\.2 here; change its image line to the one below/);
    const st = await call('GetUpgradeStatus');
    assert.equal(st.core.compose.after.line, line);
    assert.equal(st.core.compose.after.from, '0.9.1');
    assert.match(st.core.compose.after.text, /or 0\.9\.1 comes back the next time compose makes the container again \(.*\)\.$/);
  });

  it('never backwards, nor to the version it runs', async () => {
    await assert.rejects(call('UpgradeCore', { version: '0.9.1' }), /409: .*Core runs 0\.9\.2: going back to 0\.9\.1 is not an upgrade/);
    await assert.rejects(call('UpgradeCore', { version: '0.9.2' }), /409: .*Core already runs 0\.9\.2/);
  });

  it('0.9.2 → 0.9.3, which never answers: rolled back to 0.9.2 with its database, and the run says why', async () => {
    const done = await upgradeCore('0.9.3', 30);
    const logs = logsOf(done);
    assert.equal(done.success, false, logs);
    assert.match(logs, /health check did not answer within 30 s/);
    assert.match(logs, /Put the database back/);
    assert.match(logs, /rolled back to 0\.9\.2/);
    assert.throws(() => dind('inspect', `${NAME}-before-upgrade`));
    // the database copy is gone once it is back in place
    assert.equal(
      dind('exec', NAME, 'sh', '-c', 'ls -A /var/lib/vigil/upgrade 2>/dev/null; true')
        .trim()
        .split(/\s+/)
        .filter((f) => f === 'before').length,
      0,
    );
  });

  it('started again from the old image (docker compose up with the old line): one alert, naming the fix', async () => {
    dind('rm', '-f', NAME);
    startCoreAt('0.9.1');
    await until(async () => (await health()).version === '0.9.1', 90_000, 'Core 0.9.1 again');
    await until(signIn, 30_000, 'sign-in on the old Core');
    const open = async () => {
      const r = await call('ListAlerts', { query: { resolved: false, type: 'CoreDowngraded' } });
      return ((r.alerts ?? r.items ?? r) as any[]).filter((a) => a.type === 'CoreDowngraded' && !a.resolved);
    };
    const alerts = await until(async () => ((await open()).length ? open() : undefined), 30_000, 'the CoreDowngraded alert');
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].data.running, '0.9.1');
    assert.equal(alerts[0].data.upgraded_to, '0.9.2');
    assert.equal(alerts[0].data.line, `image: ${hosts.dind}/${CORE_REPO}@${(await digestOf('0.9.2', CORE_REPO)).digest}`);
    assert.match(alerts[0].data.fix, /docker compose up/);
    // started once more: still the one alert
    dind('restart', NAME);
    await until(async () => (await health()).version === '0.9.1', 90_000, 'Core 0.9.1 after a restart');
    await until(signIn, 30_000, 'sign-in after the restart');
    assert.equal((await open()).length, 1);
  });
});
