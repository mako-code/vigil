/**
 * Reads that are audited and limits that hold, against a real Core with its embedded agent on the sandboxed dind
 * (tcp://127.0.0.1:23750). No network.
 *
 *   GetBuildStats counts only the builds the caller may view.
 *   A command run through POST /terminal/run is recorded in Activity whichever way it runs (a terminal made for it
 *     with `init`, one that was there, or none), as the API's call of the same name records it.
 *   Reading a file out of a volume, and reading a swarm's join token, each leave an audit event that names what was
 *     read and never holds it.
 *   The diagnostics reach probe goes through the address guard: nothing is sent to a link-local or metadata address,
 *     and what it reaches it reaches at the address that was checked.
 *   A push whose run was refused on one path (its webhook, or Check for new commits) is not read as taken on the
 *     other: it runs there once what refused it is put right. A tag the same.
 *   The share route's request limit is flood protection (CLAUDE.md names it as an exception to "wrong tries are
 *     counted in the database"): it counts every request for a view an address makes, whatever the id, and burns
 *     nothing.
 *
 * Its own Core; what it makes is named sol-<run>-… (P) and removed after.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { AuditEvent, Run } from '@vigil/shared';
import { RUN, startCore, type Vigil } from './helpers.ts';
import { dind, ensureSwarmManager } from './dind.ts';
import { gitHost, type GitHost } from './git-http.ts';

const P = `sol-${RUN}-`;

type Client = Pick<Vigil, 'read' | 'write' | 'execute' | 'cookie'>;
let v: Vigil;
let git: GitHost;

before(async () => {
  git = await gitHost();
  v = await startCore({ approveSignUps: true });
});
after(async () => {
  for (const b of await v.read<any[]>('ListBuilds').catch(() => [])) {
    if (b.name.startsWith(P)) await v.write('DeleteBuild', { build: b.id }).catch(() => {});
  }
  for (const sw of await v.read<any[]>('ListSwarms', {}).catch(() => [])) {
    if (sw.name.startsWith(P)) await v.write('DeleteSwarm', { swarm: sw.id }).catch(() => {});
  }
  for (const t of await v.read<any[]>('ListTerminals', {}).catch(() => [])) {
    if (t.name.startsWith(P)) await v.write('DeleteTerminal', { target: t.target, terminal: t.name }).catch(() => {});
  }
  for (const a of await v.read<any[]>('ListApps').catch(() => [])) {
    if (a.name.startsWith(P)) await v.run('DestroyApp', { app: a.id }).catch(() => {});
  }
  for (const what of [
    ['compose', '-p', `${P}hook`, 'down', '--remove-orphans', '-t', '0'],
    ['volume', 'rm', '-f', VOL],
  ]) {
    try {
      dind(...what);
    } catch {
      // never made
    }
  }
  await v?.stop();
  await git?.close();
});

const VOL = `${P}vol`;
const LOCAL = { type: 'Server', params: { server: 'local' } };
const audited = async (action: string) =>
  (await v.read<{ events: AuditEvent[] }>('ListAuditEvents', { actions: [action], limit: 50 })).events.reverse();
const userId = async (name: string) => (await v.read<any[]>('ListUsers')).find((x) => x.username === name).id;
const grant = async (username: string, target: { type: string; id: string }, permission: { level: string; specific?: string[] }) =>
  v.write('GrantOnResource', { user_target: { type: 'User', id: await userId(username) }, resource_target: target, permission });

test('build stats count only the builds the caller may view', async () => {
  // a git source nothing answers (port 9 refuses): the clone fails at once, and the run still counts as one that ran
  const NO_GIT = { server_id: 'local', git_provider: '127.0.0.1:9', git_https: false, repo: 'sol/nothing', branch: 'main' };
  const mine = await v.write<any>('CreateBuild', { name: `${P}mine`, config: NO_GIT });
  const theirs = await v.write<any>('CreateBuild', { name: `${P}theirs`, config: NO_GIT });
  await v.run('RunBuild', { build: mine.id }, 120_000);
  await v.run('RunBuild', { build: theirs.id }, 120_000);
  await v.run('RunBuild', { build: theirs.id }, 120_000);
  assert.equal((await v.read<any>('GetBuildStats', {})).total_count, 3, 'an admin: every build');
  // someone with no permission on any build learns nothing about how many ran
  const ada: Client = await v.as('sol-ada', 'sol-ada-password-1');
  const none = await ada.read<any>('GetBuildStats', {});
  assert.deepEqual([none.total_count, none.total_time, none.days.length], [0, 0, 30]);
  // with View on one build: that build's runs, and no other's
  await grant('sol-ada', { type: 'Build', id: mine.id }, { level: 'View' });
  const one = await ada.read<any>('GetBuildStats', {});
  assert.equal(one.total_count, 1);
  assert.deepEqual(
    one.days.filter((d: any) => d.count).map((d: any) => d.count),
    [1],
  );
});

test('the reach probe sends nothing to a link-local or metadata address, and still reaches a host on loopback', async () => {
  // every probe of this Core goes to the metadata address (VIGIL_REACH_PROBE_URL): the guard answers, not the network
  const meta = await startCore({ env: { VIGIL_REACH_PROBE_URL: 'http://169.254.169.254:1', VIGIL_LOCAL_AGENT: 'false' } });
  try {
    const d = await meta.read<any>('GetDiagnostics', { fresh: true });
    assert.ok(d.reachability.length >= 2);
    for (const r of d.reachability) {
      assert.equal(r.reachable, false);
      assert.match(r.error, /^169\.254\.169\.254 is a link-local address.*: Vigil sends nothing there$/, r.error);
    }
  } finally {
    await meta.stop();
  }
  // a host on loopback (a git host beside Core) is probed as before: a HEAD, its status kept
  const asked: string[] = [];
  const host = createServer((req, res) => {
    asked.push(`${req.method} ${req.url}`);
    res.writeHead(req.url?.startsWith('/registry/') ? 401 : 204).end();
  });
  await new Promise<void>((r) => host.listen(0, '127.0.0.1', r));
  const near = await startCore({
    env: { VIGIL_REACH_PROBE_URL: `http://127.0.0.1:${(host.address() as AddressInfo).port}`, VIGIL_LOCAL_AGENT: 'false' },
  });
  try {
    const d = await near.read<any>('GetDiagnostics', { fresh: true });
    const by = (domain: string) => d.reachability.find((r: any) => r.domain === domain);
    assert.deepEqual([by('github.com').reachable, by('github.com').status], [true, 204], by('github.com').error);
    assert.deepEqual([by('docker.io').reachable, by('docker.io').status], [true, 401], by('docker.io').error);
    assert.ok(asked.includes('HEAD /git/github.com/') && asked.includes('HEAD /registry/registry-1.docker.io/v2/'), asked.join(', '));
  } finally {
    await near.stop();
    host.close();
  }
});

test('a command run through /terminal/run is recorded in Activity with init, in a terminal that is there, and with none', async () => {
  const run = async (body: object) => {
    const r = await v.fetch('/terminal/run', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    assert.equal(r.status, 200);
    const lines = (await r.text())
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l));
    return lines.at(-1) as { exit_code?: number; error?: string };
  };
  const ran = async () => (await v.read<Run[]>('ListActivity', { limit: 100 })).filter((u) => u.operation === 'ExecuteTerminal').reverse();
  // the list is short of each run's words: the run itself says what it did
  const recorded = async () => Promise.all((await ran()).map(async (u) => (await v.read<Run>('GetRun', { id: u.id })).logs[0]?.stdout));
  const term = `${P}term`;
  const MARK = 'sol-command-text-7f3a';
  // a terminal made for the command (`init`): nothing said so before
  assert.equal(
    (await run({ target: LOCAL, terminal: term, command: `echo ${MARK}; (exit 3)`, init: { command: 'sh', recreate: 'Always' } }))
      .exit_code,
    3,
  );
  // the same terminal again, without `init`
  assert.equal((await run({ target: LOCAL, terminal: term, command: 'true' })).exit_code, 0);
  // no terminal at all (this one was recorded before)
  assert.equal((await run({ target: LOCAL, command: 'exit 4', tty: false })).exit_code, 4);
  assert.deepEqual(await recorded(), [
    `Ran a command in terminal ${term} on local: exit 3`,
    `Ran a command in terminal ${term} on local: exit 0`,
    'Ran a command without a terminal on local: exit 4',
  ]);
  // who ran it is on the run; what was run is not
  const runs = await Promise.all((await ran()).map((u) => v.read<Run>('GetRun', { id: u.id })));
  assert.ok(runs.every((u) => u.operator_name === 'admin' && u.target.type === 'Server'));
  assert.ok(!JSON.stringify(runs).includes(MARK));
  // a command that is refused is not one that ran
  const ada = await v.as('sol-bea', 'sol-bea-password-1');
  const refused = await fetch(`${v.url}/terminal/run`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: ada.cookie },
    body: JSON.stringify({ target: LOCAL, terminal: `${P}no`, command: 'id', init: { command: 'sh' } }),
  });
  assert.equal(refused.status, 403);
  assert.equal((await recorded()).length, 3);
});

test('reading a file out of a volume is said in the audit log: who, which volume and path, never the contents', async () => {
  const SECRET = 'sol-volume-contents-91c4';
  await v.write('CreateVolume', { server: 'local', name: VOL });
  dind('run', '--rm', '-v', `${VOL}:/v`, 'busybox:1.37', 'sh', '-c', `mkdir -p /v/conf && echo ${SECRET} > /v/conf/app.env`);
  assert.deepEqual(await audited('volume.file_read'), []);
  // looking into a folder is not reading a file
  await v.read('BrowseVolume', { server: 'local', volume: VOL, path: '/conf' });
  assert.deepEqual(await audited('volume.file_read'), []);
  const file = await v.read<any>('ReadVolumeFile', { server: 'local', volume: VOL, path: '/conf/app.env' });
  assert.equal(file.contents, `${SECRET}\n`);
  const events = await audited('volume.file_read');
  assert.deepEqual(
    events.map((e) => [e.outcome, e.actor_name, e.target_type, e.target_name, e.details]),
    [['success', 'admin', 'Server', 'local', { resource: `Volume ${VOL}`, path: '/conf/app.env' }]],
  );
  assert.ok(events[0]!.ip, 'the address it was read from');
  assert.ok(!JSON.stringify(events).includes(SECRET));
  // a read that is refused, and one of a file that is not there, read nothing
  const cy = await v.as('sol-cy', 'sol-cy-password-1');
  await assert.rejects(cy.read('ReadVolumeFile', { server: 'local', volume: VOL, path: '/conf/app.env' }), /403/);
  await assert.rejects(v.read('ReadVolumeFile', { server: 'local', volume: VOL, path: '/conf/none.env' }));
  assert.equal((await audited('volume.file_read')).length, 1);
  // with View and Inspect on the server (all it takes): the event names them
  await grant('sol-cy', { type: 'Server', id: 'local' }, { level: 'View', specific: ['Inspect'] });
  await cy.read('ReadVolumeFile', { server: 'local', volume: VOL, path: '/conf/app.env' });
  assert.deepEqual(
    (await audited('volume.file_read')).map((e) => e.actor_name),
    ['admin', 'sol-cy'],
  );
});

test('reading a swarm\u2019s join token is said in the audit log as a secret read: which token, never the token', async () => {
  assert.ok(ensureSwarmManager(), 'the shared Docker sandbox must be a Swarm manager');
  const sw = await v.write<any>('CreateSwarm', { name: `${P}swarm`, config: { server_ids: ['local'] } });
  const before = (await audited('secret.revealed')).length;
  const worker = await v.read<any>('GetSwarmJoinCommand', { swarm: sw.id });
  const manager = await v.read<any>('GetSwarmJoinCommand', { swarm: sw.id, role: 'manager' });
  assert.match(worker.token, /^SWMTKN-/);
  const events = (await audited('secret.revealed')).slice(before);
  assert.deepEqual(
    events.map((e) => [e.outcome, e.actor_name, e.target_type, e.target_id, e.target_name, e.details]),
    [
      ['success', 'admin', 'Swarm', sw.id, `${P}swarm`, { kind: 'swarm_join_token', scope: 'worker' }],
      ['success', 'admin', 'Swarm', sw.id, `${P}swarm`, { kind: 'swarm_join_token', scope: 'manager' }],
    ],
  );
  const text = JSON.stringify(events);
  assert.ok(!text.includes(worker.token) && !text.includes(manager.token) && !text.includes('SWMTKN'));
  // someone who may not read it leaves no "read" behind
  const dee = await v.as('sol-dee', 'sol-dee-password-1');
  await assert.rejects(dee.read('GetSwarmJoinCommand', { swarm: sw.id }), /403|404/);
  assert.equal((await audited('secret.revealed')).length, before + 2);
});

test('a push refused on one path runs on the other once it may: webhook then check, check then webhook, and a tag', async () => {
  const secret = 'sol-webhook-secret';
  const repo = 'sol/hook';
  const compose = (msg: string) =>
    `services:\n  app:\n    image: busybox:1.37\n    command: ["sleep", "3600"]\n    environment:\n      MSG: "${msg}"\n`;
  git.repo(repo, { main: { 'compose.yaml': compose('h0') } });
  const app = await v.write<any>('CreateApp', {
    name: `${P}hook`,
    config: {
      source: 'git',
      server_id: 'local',
      git_provider: `127.0.0.1:${git.port}`,
      git_https: false,
      repo,
      branch: 'main',
      verify_s: 0,
      deploy_on: { push: ['main'], tags: ['v*'], poll: true, poll_interval_s: 3600 },
      webhook_secret: secret,
    },
  });
  // its runs are Pat's, who saved it last and is no admin: taking Pat's access to the app away refuses a run after
  // the push was taken, and giving it back lets the next one start
  const pat = await v.as('sol-pat', 'sol-pat-password-1');
  await grant('sol-pat', { type: 'Server', id: 'local' }, { level: 'View', specific: ['Attach'] });
  const patMay = (level: 'Manage' | 'None') => grant('sol-pat', { type: 'App', id: app.id }, { level, specific: [] });
  await patMay('Manage');
  await pat.write('UpdateApp', { app: app.id, config: { branch: 'main' } });
  const deploys = async () =>
    (await v.read<Run[]>('ListActivity', { target: { type: 'App', id: app.id }, operation: 'DeployApp' })).sort(
      (a, b) => a.start_ts - b.start_ts,
    );
  /** the DeployApp runs there are once there are `want`, each finished */
  const deployed = async (want: number) => {
    for (let i = 0; i < 150; i++) {
      const xs = await deploys();
      if (xs.length >= want) return Promise.all(xs.map((u) => v.waitUpdate(u.id)));
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error(`${want} deploys of ${app.name} never came: ${(await deploys()).length}`);
  };
  const delivered = async (ref: string, sha: string) => {
    const body = JSON.stringify({
      ref,
      after: sha,
      repository: { full_name: repo, pushed_at: Math.floor(Date.now() / 1000) },
      head_commit: { id: sha, timestamp: new Date().toISOString() },
    });
    const r = await fetch(`${v.url}/listener/github/app/${app.id}/deploy`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-github-event': 'push',
        'x-github-delivery': `sol-${ref}-${sha}-${Date.now()}`,
        'x-hub-signature-256': `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`,
      },
      body,
    });
    return { status: r.status, body: (await r.json()) as any };
  };
  const check = async () => v.logsOf(await v.run('CheckForCommits', { app: app.id }));
  // the first check notes where main and the tags are
  assert.match(await check(), /The first check notes/);
  assert.equal((await deploys()).length, 0);

  // a webhook's push that is refused, then found by a check
  await patMay('None');
  const one = git.commit(repo, 'main', { 'compose.yaml': compose('h1') });
  const refused = await delivered('refs/heads/main', one);
  assert.equal(refused.status, 403, JSON.stringify(refused.body));
  assert.equal((await deploys()).length, 0);
  await patMay('Manage');
  assert.match(
    await check(),
    new RegExp(`main moved to ${one.slice(0, 7)}: DeployApp started`),
    'the check runs what the webhook could not',
  );
  await deployed(1);

  // a check's push that is refused, then delivered by webhook
  await patMay('None');
  const two = git.commit(repo, 'main', { 'compose.yaml': compose('h2') });
  const quiet = await check();
  assert.doesNotMatch(quiet, /DeployApp started/, quiet);
  assert.match(quiet, new RegExp(`main moved to ${two.slice(0, 7)}`));
  assert.equal((await deploys()).length, 1);
  await patMay('Manage');
  const taken = await delivered('refs/heads/main', two);
  assert.equal(taken.status, 202, JSON.stringify(taken.body));
  assert.ok(taken.body.run_id, `the webhook runs what the check could not: ${JSON.stringify(taken.body)}`);
  await deployed(2);
  // and it stays one run: the check that finds it now leaves it alone
  assert.match(await check(), new RegExp(`main at ${two.slice(0, 7)} came by webhook already`));
  assert.equal((await deploys()).length, 2);

  // a tag the same: refused by webhook, found by a check within the ten minutes a tag and its release are one run
  await patMay('None');
  const tagged = git.tag(repo, 'v1.0.0', 'main', 'the first release');
  assert.equal((await delivered('refs/tags/v1.0.0', tagged)).status, 403);
  await patMay('Manage');
  assert.match(await check(), /The tag v1\.0\.0 is new at [0-9a-f]{7}: DeployApp started/);
  const all = await deployed(3);
  assert.ok(
    all.every((u) => u.success),
    all.map((u) => v.logsOf(u)).join('\n'),
  );
});

test('the share route limits requests an address makes, whatever they ask for, and a link outlasts the flood', async () => {
  // behind a proxy Core trusts, so two addresses can ask
  const c = await startCore({ env: { VIGIL_TRUSTED_PROXIES: '127.0.0.1', VIGIL_LOCAL_AGENT: 'false' } });
  try {
    const link = await c.write<any>('CreateSecretShare', { ciphertext: randomBytes(60).toString('base64url'), hours: 1 });
    const view = (id: string, ip: string) =>
      fetch(`${c.url}/share/${id}`, { headers: { accept: 'application/json', 'x-forwarded-for': ip } }).then((r) => r.status);
    const unknown = () => randomBytes(16).toString('base64url');
    // 30 a minute from one address: ids nobody made, an id that is no id, all count alike
    const answers: number[] = [];
    for (let i = 0; i < 29; i++) answers.push(await view(unknown(), '198.51.100.31'));
    answers.push(await view('not-an-id', '198.51.100.31'));
    assert.deepEqual([...new Set(answers)], [404]);
    // the next is refused before its id is read: even the real link's, which stays whole
    assert.equal(await view(link.id, '198.51.100.31'), 429);
    assert.ok(
      (await c.read<any[]>('ListSecretShares')).some((x) => x.id === link.id),
      'a refused request burns nothing',
    );
    // the page itself is not counted (a chat app's preview, a reload): only a view is
    // (200 with the web app built, 503 without: never the limit's 429)
    const page = await fetch(`${c.url}/share/${link.id}`, { headers: { 'x-forwarded-for': '198.51.100.31' } });
    assert.ok(page.status === 200 || page.status === 503, `the page answered ${page.status}`);
    // another address is not held up by it, and opens the link once
    assert.equal(await view(link.id, '203.0.113.31'), 200);
    assert.equal(await view(link.id, '203.0.113.31'), 404);
  } finally {
    await c.stop();
  }
});
