/**
 * The GitHub App's rounds and share links, against a real Core with its embedded agent on the sandboxed dind
 * (tcp://127.0.0.1:23750) and the stand-in GitHub (fake-github.ts). No network.
 *
 *   Check for new commits: what the GitHub App read for one resource is never handed to another in the same round. A
 *     resource a person who is not an admin saved last is not read through the app, whatever else is checked beside
 *     it, and it does not stop the app's own checking of what an admin saved.
 *   A share link ends with its maker's account: deactivating someone takes back the links they made that nobody
 *     opened yet.
 *   One person has at most 200 share links waiting at once: a signed-in account with no permission at all cannot
 *     fill Core's database with them.
 *   A share link made from a saved secret ends with the value it was made from: when that value changes, is rolled
 *     back or removed, or its environment is deleted, the link is taken back at once and says so.
 *
 * Its own Core; apps named sp3-<run>-… (P), removed after. Nothing is deployed: the checks only ask the repository.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { RUN, startCore, type Vigil } from './helpers.ts';
import { FakeGithub } from './fake-github.ts';

const P = `sp3-${RUN}-`;
const COMPOSE = 'services:\n  app:\n    image: busybox:1.37\n    command: ["sleep", "3600"]\n';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Client = Pick<Vigil, 'read' | 'write' | 'execute' | 'cookie'>;
let v: Vigil;
const fake = new FakeGithub();

let mallory: Client;

before(async () => {
  await fake.start();
  v = await startCore({ env: { VIGIL_GITHUB_URL: fake.base, VIGIL_GITHUB_API_URL: fake.api }, approveSignUps: true });
  fake.makeApp(
    { name: 'Vigil sp3', default_permissions: { contents: 'read', metadata: 'read', statuses: 'write' }, default_events: ['push'] },
    { login: 'acme', type: 'Organization' },
  );
  fake.install({ account: 'acme' });
  fake.addRepo('acme/sp3-private', { 'compose.yaml': COMPOSE });
  fake.addRepo('acme/sp3-apppoll', { 'compose.yaml': COMPOSE });
  await v.write('RegisterGithubApp', {
    app_id: fake.app!.id,
    private_key: fake.app!.pem,
    webhook_secret: fake.app!.webhook_secret,
    server_url: fake.base,
  });
  // Mallory may make apps on the server, and nothing else: no account for the repository, no admin's save
  mallory = await v.as('sp3-mallory', 'sp3-mallory-password-1');
  await v.write('GrantOnResource', {
    user_target: { type: 'User', id: await userId('sp3-mallory') },
    resource_target: { type: 'Server', id: 'local' },
    permission: { level: 'View', specific: ['Attach'] },
  });
});
after(async () => {
  for (const s of await v.read<any[]>('ListApps').catch(() => [])) {
    if (s.name.startsWith(P)) await v.write('DeleteApp', { app: s.id }).catch(() => {});
  }
  await v?.stop();
  await fake.stop();
});

const pollOf = async (app: string) => (await v.read<any>('GetPushDelivery', { target: { type: 'App', id: app } })).poll;
const userId = async (name: string) => (await v.read<any[]>('ListUsers')).find((x) => x.username === name).id;

/** an app from a repository on the stand-in GitHub, made by `who` */
const repoApp = (who: Client, name: string, repo: string, deploy_on: Record<string, unknown>) =>
  who.write<any>('CreateApp', {
    name: `${P}${name}`,
    config: { source: 'git', server_id: 'local', git_provider: fake.host, git_https: false, repo, branch: 'main', verify_s: 0, deploy_on },
  });

/**
 * Both apps checked in one round of the schedule (a round starts every five seconds, and each app's first check after
 * a save is in the round after the one that saw the save): saved together until their checks are under two seconds
 * apart. The poll state of each, as it stands after that round.
 */
async function checkedTogether(first: { who: Client; id: string }, second: { who: Client; id: string }) {
  for (let attempt = 0; attempt < 6; attempt++) {
    const since = Date.now();
    // a save starts each one's checking afresh (a new tag pattern is a new source: the next check only notes)
    const tags = [`v${attempt}-*`];
    await Promise.all([
      first.who.write('UpdateApp', { app: first.id, config: { deploy_on: { tags } } }),
      second.who.write('UpdateApp', { app: second.id, config: { deploy_on: { tags } } }),
    ]);
    let a: any;
    let b: any;
    for (let i = 0; i < 100; i++) {
      [a, b] = await Promise.all([pollOf(first.id), pollOf(second.id)]);
      if ((a?.checked_at ?? 0) > since && (b?.checked_at ?? 0) > since) break;
      await sleep(200);
    }
    assert.ok((a?.checked_at ?? 0) > since && (b?.checked_at ?? 0) > since, `both were checked: ${JSON.stringify([a, b])}`);
    if (Math.abs(a.checked_at - b.checked_at) < 2000) return { a, b };
  }
  throw new Error('the two apps were never checked in the same round');
}

test('a repository the GitHub App read for an admin’s app is not handed to someone else’s in the same round', async () => {
  // her app is checked after the admin's (by name) in the same round
  const admins = await repoApp(v, 'a-admin', 'acme/sp3-private', { push: ['*'], tags: ['v*'], poll: true, poll_interval_s: 60 });
  const hers = await repoApp(mallory, 'b-mallory', 'acme/sp3-private', { push: ['*'], tags: ['v*'], poll: true, poll_interval_s: 60 });
  const { a, b } = await checkedTogether({ who: v, id: admins.id }, { who: mallory, id: hers.id });
  assert.equal(a.error, undefined, `the admin's app is read through the app: ${a.error}`);
  assert.equal(a.noted, true);
  assert.ok(b.error, 'her app is not read through the GitHub App: the repository is not hers to read');
  assert.notEqual(b.noted, true, 'nothing of the repository is kept for her app');
});

test('someone else’s app, checked first in a round, does not stop the GitHub App’s own checking', async () => {
  // the app's own checking (everything that takes its pushes); her app comes first in the round (by name)
  await v.write('SetGithubAppPolling', { on: true });
  const taker = await repoApp(v, 'z-admin', 'acme/sp3-apppoll', { push: ['*'], tags: ['v*'], github_app: true });
  const first = await repoApp(mallory, 'y-mallory', 'acme/sp3-apppoll', { push: ['*'], tags: ['v*'], poll: true, poll_interval_s: 60 });
  const { a, b } = await checkedTogether({ who: v, id: taker.id }, { who: mallory, id: first.id });
  assert.equal(a.via, 'github-app');
  assert.equal(a.error, undefined, `the app's own checking still reads what an admin saved: ${a.error}`);
  assert.equal(a.noted, true);
  assert.ok(b.error, 'and her app is still not read through it');
  await v.write('SetGithubAppPolling', { on: false });
});

test('deactivating someone takes back the share links they made', async () => {
  const sam = await v.as('sp3-sam', 'sp3-sam-password-1');
  const ciphertext = randomBytes(60).toString('base64url');
  const mine = await sam.write<any>('CreateSecretShare', { ciphertext, hours: 12, note: 'sp3 handover' });
  const kept = await v.write<any>('CreateSecretShare', { ciphertext, hours: 12, note: 'sp3 admin' });
  assert.ok((await v.read<any[]>('ListSecretShares')).some((s) => s.id === mine.id));

  await v.write('DeactivateUser', { user: await userId('sp3-sam'), reason: 'left' });

  assert.ok(!(await v.read<any[]>('ListSecretShares')).some((s) => s.id === mine.id), 'the link is gone from the list');
  const r = await fetch(`${v.url}/share/${mine.id}`, { headers: { accept: 'application/json' } });
  assert.equal(r.status, 404, 'the link of someone deactivated opens nothing');
  // someone else's link is untouched
  const other = await fetch(`${v.url}/share/${kept.id}`, { headers: { accept: 'application/json' } });
  assert.equal(other.status, 200);
  assert.equal(((await other.json()) as { ciphertext: string }).ciphertext, ciphertext);
  // and the audit log says how many links ended with the account
  const events = (await v.read<any>('ListAuditEvents', { actions: ['secret.changed'], limit: 20 })).events as any[];
  assert.ok(
    events.some((e) => e.details?.operation === 'DeactivateUser' && e.details?.count === 1 && e.target_name === 'sp3-sam'),
    JSON.stringify(events.map((e) => [e.target_name, e.details])),
  );
});

test('one person has at most 200 unopened share links at once', async () => {
  const pat = await v.as('sp3-pat', 'sp3-pat-password-1');
  const ciphertext = randomBytes(40).toString('base64url');
  const made: string[] = [];
  for (let i = 0; i < 200; i++) made.push((await pat.write<any>('CreateSecretShare', { ciphertext, hours: 1 })).id);
  await assert.rejects(pat.write('CreateSecretShare', { ciphertext, hours: 1 }), /429|200 share links/);
  // someone else is not held by her links, and one opened or taken back makes room
  await v.write('RevokeSecretShare', { id: (await v.write<any>('CreateSecretShare', { ciphertext, hours: 1 })).id });
  await pat.write('RevokeSecretShare', { id: made[0] });
  const again = await pat.write<any>('CreateSecretShare', { ciphertext, hours: 1 });
  assert.match(again.id, /^[A-Za-z0-9_-]{22}$/);
  for (const id of [...made.slice(1), again.id]) await pat.write('RevokeSecretShare', { id });
});

test('a share link made from a saved secret ends when that value changes, is rolled back or removed, or its environment is deleted', async () => {
  const open = (id: string) => fetch(`${v.url}/share/${id}`, { headers: { accept: 'application/json' } });
  const listed = async (who: Pick<Vigil, 'read'>, id: string) => (await who.read<any[]>('ListSecretShares')).find((s) => s.id === id);
  const set = (env: string, name: string, value: string) => v.write('SetSecrets', { env, changes: [{ path: '/sp3', name, value }] });
  const share = (env: string, name: string, more: object = {}) =>
    v.write<any>('CreateSecretShare', { from: { path: '/sp3', name, env }, hours: 12, ...more });
  await v.write('CreateSecretEnvironment', { name: 'Sp3 Live' });
  await v.write('CreateSecretEnvironment', { name: 'Sp3 Temp' });

  // ---- the value changes: every link made from it ends at once
  await set('sp3-live', 'DB_PASSWORD', 'first-value-1');
  const a = await share('sp3-live', 'DB_PASSWORD');
  const b = await share('sp3-live', 'DB_PASSWORD');
  // (others that must stay: another secret's link, the same name in another environment, a value typed in)
  await set('sp3-live', 'OTHER', 'other-value-1');
  await set('base', 'DB_PASSWORD', 'base-value-1');
  const otherSecret = await share('sp3-live', 'OTHER');
  const otherEnv = await share('base', 'DB_PASSWORD');
  const typedText = randomBytes(60).toString('base64url');
  const typed = await v.write<any>('CreateSecretShare', { ciphertext: typedText, hours: 12, note: 'sp3 typed' });
  assert.deepEqual([(await listed(v, a.id)).from_secret, (await listed(v, typed.id)).from_secret], [true, false]);
  assert.equal((await listed(v, a.id)).ended_at, undefined);

  // the value is found in the wrong hands and rotated
  await set('sp3-live', 'DB_PASSWORD', 'second-value-2');
  for (const link of [a, b]) {
    const r = await open(link.id);
    // the recipient's page is told the link was taken back (never what happened to the secret), and gets no ciphertext
    assert.equal(r.status, 410);
    assert.deepEqual(await r.json(), { error: 'This link was taken back', ended: 'taken_back' });
    const row = await listed(v, link.id);
    // its maker sees why, in their list, until it would have expired
    assert.equal(row.ended_reason, 'secret_changed');
    assert.ok(row.ended_at > 0 && row.source === '/sp3/DB_PASSWORD in Sp3 Live');
  }
  // asked again, it is still taken back: an ended link is never "used up" by a look
  assert.equal((await open(a.id)).status, 410);
  // the ciphertext is gone from Core's database, not only refused
  const db = new DatabaseSync(join(v.dataDir, 'vigil.db'), { readOnly: true });
  const stored = db
    .prepare('SELECT ciphertext, views_left, secret_id, env_id, secret_version FROM secret_shares WHERE id = ?')
    .get(a.id) as any;
  db.close();
  assert.deepEqual([stored.ciphertext, stored.views_left, stored.secret_version], ['', 0, 1]);
  assert.ok(stored.secret_id && stored.env_id, 'the link does not remember the secret it was made from');
  // a link that ended cannot be taken back again, and no longer counts against the 200 a person may have waiting
  await assert.rejects(v.write('RevokeSecretShare', { id: a.id }), /404/);

  // the audit log says it: one event for the secret, how many links, why, by whoever changed the value; never a value
  const events = ((await v.read<any>('ListAuditEvents', { actions: ['secret.changed'], limit: 50 })).events as any[]).filter(
    (e) => e.details?.kind === 'share_links_ended',
  );
  assert.equal(events.length, 1, JSON.stringify(events.map((e) => e.details)));
  assert.deepEqual(
    [events[0].actor_name, events[0].target_type, events[0].target_name, events[0].details.count, events[0].details.reason],
    ['admin', 'Secret', '/sp3/DB_PASSWORD in Sp3 Live', 2, 'secret_changed'],
  );
  assert.ok(!JSON.stringify(events).includes('first-value-1') && !JSON.stringify(events).includes('second-value-2'));

  // what was not made from that value still opens: another secret, the same name elsewhere, a value typed in
  assert.equal((await open(otherSecret.id)).status, 200);
  assert.equal((await open(otherEnv.id)).status, 200);
  const stillTyped = await open(typed.id);
  assert.deepEqual([stillTyped.status, ((await stillTyped.json()) as any).ciphertext], [200, typedText]);

  // ---- a new link, made from the new value, works; a change that changes nothing ends nothing
  const c = await share('sp3-live', 'DB_PASSWORD');
  await set('sp3-live', 'DB_PASSWORD', 'second-value-2');
  assert.equal((await listed(v, c.id)).ended_at, undefined);
  // ---- rolled back
  await v.write('RollbackSecret', { path: '/sp3', name: 'DB_PASSWORD', env: 'sp3-live', to_version: 1 });
  assert.equal((await open(c.id)).status, 410);
  assert.equal((await listed(v, c.id)).ended_reason, 'secret_rolled_back');
  // ---- the secret deleted
  const d = await share('sp3-live', 'DB_PASSWORD');
  await v.write('DeleteSecret', { path: '/sp3', name: 'DB_PASSWORD' });
  assert.equal((await open(d.id)).status, 410);
  assert.equal((await listed(v, d.id)).ended_reason, 'secret_removed');
  // ---- the environment deleted, with a link that asks for a sign-in: signing in is asked for before anything is said
  await set('sp3-temp', 'TOKEN', 'temp-value-1');
  const e = await share('sp3-temp', 'TOKEN', { require_sign_in: true });
  assert.deepEqual(await v.write('DeleteSecretEnvironment', { env: 'sp3-temp', confirm: 'sp3-temp' }), {
    ok: true,
    versions: 1,
    secrets: 1,
  });
  assert.equal((await open(e.id)).status, 401);
  const asAdmin = await fetch(`${v.url}/share/${e.id}`, { headers: { accept: 'application/json', cookie: v.cookie } });
  assert.equal(asAdmin.status, 410);
  assert.equal((await listed(v, e.id)).ended_reason, 'environment_deleted');
  const why = ((await v.read<any>('ListAuditEvents', { actions: ['secret.changed'], limit: 50 })).events as any[])
    .filter((x) => x.details?.kind === 'share_links_ended')
    .map((x) => x.details.reason)
    .sort();
  assert.deepEqual(why, ['environment_deleted', 'secret_changed', 'secret_removed', 'secret_rolled_back']);

  // ---- a link from before the links remembered their secret (no id on its row): untouched until it expires
  const old = await share('sp3-live', 'OTHER');
  const w = new DatabaseSync(join(v.dataDir, 'vigil.db'));
  w.prepare("UPDATE secret_shares SET secret_id = '', env_id = '', secret_version = 0 WHERE id = ?").run(old.id);
  w.close();
  await set('sp3-live', 'OTHER', 'other-value-2');
  assert.equal((await listed(v, old.id)).ended_at, undefined);
  assert.equal((await open(old.id)).status, 200);
  await v.write('DeleteSecret', { path: '/sp3', name: 'OTHER' }).catch(() => {});
  await v.write('DeleteSecretEnvironment', { env: 'sp3-live', confirm: 'sp3-live' });
});

test('a push’s deploy cut off by a stop of Core does not leave its commit pending on GitHub', { timeout: 90_000 }, async () => {
  const compose = COMPOSE + '    healthcheck: { test: ["CMD", "false"], interval: 1s, retries: 1000 }\n';
  fake.addRepo('acme/sp3-cut', { 'compose.yaml': compose });
  const made = await repoApp(v, 'cut', 'acme/sp3-cut', { push: ['*'], github_app: true });
  await v.write('UpdateApp', { app: made.id, config: { verify_s: 300 } });
  try {
    const sha = fake.commit('acme/sp3-cut', { 'compose.yaml': `${compose}    stop_grace_period: 0s\n` });
    await fake.deliver('push', fake.pushPayload(fake.installations[0]!, 'acme/sp3-cut', sha), { url: `${v.url}/listener/github-app` });
    const states = () => fake.statuses.filter((x) => x.sha === sha).map((x) => x.state);
    for (let i = 0; i < 100 && !states().length; i++) await sleep(200);
    assert.deepEqual(states(), ['pending']);
    await sleep(1500);
    const gone = new Promise((r) => v.proc.once('exit', r));
    v.proc.kill('SIGKILL');
    await gone;
    v = await startCore({ dataDir: v.dataDir, env: { VIGIL_GITHUB_URL: fake.base, VIGIL_GITHUB_API_URL: fake.api } });
    for (let i = 0; i < 100 && states().length < 2; i++) await sleep(200);
    await sleep(1000);
    assert.deepEqual(states(), ['pending', 'failure']);
  } finally {
    await v.run('DestroyApp', { app: made.id });
  }
});
