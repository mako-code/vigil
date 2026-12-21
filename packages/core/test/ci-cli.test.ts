/**
 * The CLI and the deploy Action in a CI job that signs in with its own identity: the bundle a release ships, run with
 * a plain `node` in a runner's environment (the fake GitHub hands out the job's ID token), against a real Core.
 * What must never happen: the job's token or its credential in the output, the arguments, the step's outputs or the
 * job summary; a value on the command line; a protected app deployed because CI asked.
 */
import { fileURLToPath } from 'node:url';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CiTrustRule } from '@vigil/shared';
import { parseValues } from '../../cli/src/oidc.ts';
import { FakeGithub } from './fake-github.ts';
import { RUN, startCore, type Vigil } from './helpers.ts';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const P = `cic-${RUN}-`;
const TMP = mkdtempSync(join(tmpdir(), 'vigil-ci-cli-'));
const BUNDLE = join(TMP, 'vigil.mjs');
const REPO = 'acme/api';
const COMPOSE = `services:\n  app:\n    image: busybox:1.37\n    command: sleep 1d\n    environment:\n      TOKEN: \${{ secrets.DEPLOY_TOKEN }}\n`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let v: Vigil;
const fake = new FakeGithub();
let nowhere: string;
let open: { id: string; name: string };
let guarded: { id: string; name: string };

interface Ran {
  code: number;
  out: string;
  err: string;
  outputs: string;
  summary: string;
  args: string[];
}
/** Run a script as a step of a job of REPO: the runner's ID-token variables, GitHub's files for outputs and the summary. */
function step(
  script: string,
  args: string[],
  o: { env?: Record<string, string>; claims?: Record<string, unknown>; runner?: boolean } = {},
): Promise<Ran> {
  const dir = mkdtempSync(join(TMP, 'step-'));
  const files = { GITHUB_OUTPUT: join(dir, 'output'), GITHUB_STEP_SUMMARY: join(dir, 'summary') };
  for (const f of Object.values(files)) writeFileSync(f, '');
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? '',
    HOME: dir,
    XDG_CONFIG_HOME: join(dir, 'config'),
    GITHUB_ACTIONS: 'true',
    GITHUB_REPOSITORY: REPO,
    GITHUB_SHA: 'a'.repeat(40),
    ...files,
    ...(o.runner === false ? {} : fake.runner(o.claims ?? fake.jobClaims(REPO))),
    ...o.env,
  };
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [script, ...args], { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('close', (code) =>
      resolve({
        code: code ?? 1,
        out,
        err,
        outputs: readFileSync(files.GITHUB_OUTPUT, 'utf8'),
        summary: readFileSync(files.GITHUB_STEP_SUMMARY, 'utf8'),
        args,
      }),
    );
  });
}
const cli = (args: string[], o: Parameters<typeof step>[2] = {}) => step(BUNDLE, args, { ...o, env: { VIGIL_URL: v.url, ...o.env } });
/** Everything a step showed anyone: its output, its error output, its outputs file, its summary, its arguments. */
const shown = (r: Ran) => [r.out, r.err, r.outputs, r.summary, r.args.join(' ')].join('\n');
/** Every job token the fake issued and every credential Core gave must be in nothing a step showed. */
async function noTokens(r: Ran, why: string) {
  const text = shown(r);
  assert.equal(/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./.test(text), false, `${why}: a token is in what the step showed`);
  for (const t of fake.runners.keys())
    assert.equal(text.includes(t), false, `${why}: the runner's request token is in what the step showed`);
}

before(async () => {
  await fake.start();
  await fake.rotateOidcKey('k1');
  const { bundle } = (await import(String(new URL('../../cli/build.mjs', import.meta.url)))) as {
    bundle: (o: { version?: string }) => Promise<Uint8Array>;
  };
  writeFileSync(BUNDLE, await bundle({ version: '9.9.9-test' }));
  v = await startCore({ env: { VIGIL_GITHUB_URL: fake.base, VIGIL_GITHUB_API_URL: fake.api, VIGIL_LOCAL_AGENT: 'false' } });
  nowhere = (await v.write('CreateServer', { name: `${P}nowhere`, config: { address: 'wss://127.0.0.1:1' } })).id;
  open = await v.write('CreateApp', { name: `${P}api`, config: { server_id: nowhere, compose: COMPOSE } });
  guarded = await v.write('CreateApp', { name: `${P}prod`, config: { server_id: nowhere, compose: COMPOSE } });
  await v.write('SetApprovalPolicy', { target: { type: 'App', id: guarded.id }, approver_groups: [], required: 1 });
  const ids = fake.idsOf(REPO);
  await v.write<CiTrustRule>('CreateCiTrustRule', {
    name: `${P}deploy`,
    config: {
      issuer: 'github',
      issuer_url: fake.issuer,
      match: { repository: REPO, repository_id: String(ids.id), owner_id: String(ids.owner_id), refs: ['main'] },
      grants: { apps: [`${P}*`], access: 'Operate', values: { names: ['DEPLOY_TOKEN'] } },
    },
  });
});
after(async () => {
  await v?.stop();
  await fake.stop();
  rmSync(TMP, { recursive: true, force: true });
});

test('--values names where a value is read from: the environment, never the command line', () => {
  assert.deepEqual(parseValues('A,B=env:OTHER', { A: '1', OTHER: '2' }), [
    { name: 'A', value: '1' },
    { name: 'B', value: '2' },
  ]);
  assert.throws(() => parseValues('A=literal-value', { A: '1' }), /never from the command line/);
  assert.throws(() => parseValues('A', {}), /not set/);
  assert.throws(() => parseValues('9A', { '9A': 'x' }), /not a name/);
});

test('vigil app deploy --oidc: the job signs in with its own identity, deploys, waits, and shows no token anywhere', async () => {
  const value = `cli-${RUN}-sealed-value`;
  const r = await cli(['app', 'deploy', open.name, '--oidc', '--values', 'DEPLOY_TOKEN', '--timeout', '60s'], {
    env: { DEPLOY_TOKEN: value },
  });
  // the server is nowhere, so the deploy itself fails: what counts is that it ran as the job, and what was shown
  assert.equal(r.code, 1, shown(r));
  assert.match(r.outputs, /status=failure/);
  const run = /update-id=(\S+)/.exec(r.outputs)![1]!;
  const u = await v.read('GetRun', { id: run });
  assert.deepEqual([u.ci.repository, u.ci.rule, u.ci.values, u.operator_name], [REPO, `${P}deploy`, ['DEPLOY_TOKEN'], 'CI']);
  assert.deepEqual(fake.idTokenCalls.at(-1), { audience: v.url }, "the token was asked for another audience than Vigil's URL");
  await noTokens(r, 'deploy');
  assert.equal(shown(r).includes(value), false, 'the value is in what the step showed');
  assert.match(r.summary, /Vigil: Deploy .* failed/);
  // no profile was written: the credential lived in memory for the command
  assert.equal(/"token"/.test(JSON.stringify(r)), false);
});

test('without a CI identity, or with one no rule takes, the job is told why and nothing runs', async () => {
  const none = await cli(['app', 'deploy', open.name, '--oidc'], { runner: false });
  assert.equal(none.code, 1);
  assert.match(none.err, /id-token: write/);
  const other = await cli(['app', 'deploy', open.name, '--oidc'], { claims: fake.jobClaims(REPO, { ref: 'refs/heads/feature' }) });
  assert.equal(other.code, 1);
  assert.match(other.err, /No CI trust rule takes this token/);
  await noTokens(other, 'a refused job');
  const fork = await cli(['app', 'deploy', open.name, '--oidc'], { claims: fake.jobClaims('mallory/api') });
  assert.equal(fork.code, 1);
  // an app the rule does not name is not there for the job
  await v.write('CreateApp', { name: `other-${P}x`, config: { server_id: nowhere, compose: COMPOSE } });
  const beyond = await cli(['app', 'deploy', `other-${P}x`, '--oidc']);
  assert.equal(beyond.code, 1);
  assert.match(beyond.err, /No app named/);
  // values without the job's identity
  const key = await v.write('CreateApiKey', { name: `${P}key` });
  const withKey = await cli(['app', 'deploy', open.name, '--values', 'DEPLOY_TOKEN'], {
    runner: false,
    env: { VIGIL_API_KEY: key.key, VIGIL_API_SECRET: key.secret, DEPLOY_TOKEN: 'x' },
  });
  assert.equal(withKey.code, 1);
  assert.match(withKey.err, /sign in with the job's identity/);
});

test("a protected app from CI: exit 2 with the request's link; --wait-approval waits for the decision and then follows the run or fails clearly", async () => {
  const before = (await v.read<any[]>('ListActivity', { target: { type: 'App', id: guarded.id }, operation: 'DeployApp' })).length;
  // the job ran in a GitHub Environment (its reviewers approved there): Vigil's approval is still asked
  const claims = fake.jobClaims(REPO, { environment: 'production' });
  const held = await cli(['app', 'deploy', guarded.name, '--oidc'], { claims });
  assert.equal(held.code, 2, shown(held));
  const id = /approval-request=(\S+)/.exec(held.outputs)![1]!;
  assert.match(held.outputs, /status=waits_for_approval/);
  assert.ok(held.outputs.includes(`url=${v.url}/approvals/${id}`));
  assert.equal(
    (await v.read<any[]>('ListActivity', { target: { type: 'App', id: guarded.id }, operation: 'DeployApp' })).length,
    before,
    'a protected app was deployed because CI asked',
  );
  await noTokens(held, 'a held deploy');

  // waiting, and nobody decides: exit 2 once the time is over, the request still waits
  const timed = await cli(['app', 'deploy', guarded.name, '--oidc', '--wait-approval', '2s'], { claims });
  assert.equal(timed.code, 2, shown(timed));
  assert.match(timed.out, /Still waiting for approval/);
  assert.equal((await v.read('GetApprovalRequest', { id })).status, 'pending');

  // someone else approves while the job waits: the job follows the run that starts
  await v.write('CreateLocalUser', { username: `${P}ben`, password: `ben-Pw-${RUN}-9!x` });
  const benId = (await v.read<any[]>('ListUsers')).find((u) => u.username === `${P}ben`).id;
  await v.write('GrantOnResource', {
    user_target: { type: 'User', id: benId },
    resource_target: { type: 'App', id: guarded.id },
    permission: 'Manage',
  });
  const ben = await v.as(`${P}ben`, `ben-Pw-${RUN}-9!x`);
  const waiting = cli(['app', 'deploy', guarded.name, '--oidc', '--wait-approval', '30s', '--timeout', '60s'], { claims });
  await sleep(1500);
  const approved = await ben.write<{ run_id: string }>('ApproveRequest', { id });
  const done = await waiting;
  assert.match(done.out, new RegExp(`Approved by ${P}ben`));
  assert.ok(done.outputs.includes(`update-id=${approved.run_id}`), 'the job did not follow the approved run');
  assert.equal(done.code, 1, 'the run on a server that is nowhere fails, and so does the job');
  await noTokens(done, 'an approved deploy');

  // rejected: the job fails, with the request's link
  const rejecting = cli(['app', 'deploy', guarded.name, '--oidc', '--wait-approval', '30s', '--if-changed'], { claims });
  await sleep(1500);
  const waitingNow = (await v.read<any[]>('ListApprovalRequests', { status: 'pending', target: { type: 'App', id: guarded.id } }))[0];
  await ben.write('RejectRequest', { id: waitingNow.id });
  const rejected = await rejecting;
  assert.equal(rejected.code, 1);
  assert.match(rejected.err, /was rejected: nothing was deployed/);
  assert.match(rejected.outputs, /status=rejected/);
});

test('vigil login --oidc keeps the credential in a profile only its owner reads, and says which rule, never the token', async () => {
  const dir = mkdtempSync(join(TMP, 'login-'));
  const r = await step(BUNDLE, ['login', '--oidc', v.url], { env: { XDG_CONFIG_HOME: dir } });
  assert.equal(r.code, 0, shown(r));
  assert.match(r.out, new RegExp(`under the CI trust rule ${P}deploy`));
  await noTokens(r, 'login');
  const file = join(dir, 'vigil', 'config.json');
  const { statSync } = await import('node:fs');
  assert.equal(statSync(file).mode & 0o077, 0, 'the profile is readable by others');
  const next = await step(BUNDLE, ['app', 'ls', '--output', 'json'], { runner: false, env: { XDG_CONFIG_HOME: dir } });
  assert.equal(next.code, 0, shown(next));
  assert.deepEqual(
    JSON.parse(next.out)
      .map((a: any) => a.name)
      .sort(),
    [open.name, guarded.name].sort(),
  );
});

test("the deploy Action with auth: oidc stores no secret, asks for Vigil's audience, and refuses a job with no token", async () => {
  const action = join(ROOT, 'actions/deploy/deploy.mjs');
  const inputs = {
    INPUT_URL: v.url,
    INPUT_APP: open.name,
    INPUT_AUTH: 'oidc',
    INPUT_VALUES: 'DEPLOY_TOKEN',
    INPUT_TIMEOUT: '60s',
    INPUT_GITHUB_DEPLOYMENT: 'false',
    DEPLOY_TOKEN: `act-${RUN}-value`,
  };
  // the Action runs the copy bundled beside it (actions/deploy/vigil.mjs, which CI checks against this source)
  const calls = fake.idTokenCalls.length;
  const r = await step(action, [], { env: { ...inputs } });
  assert.equal(r.code, 1, shown(r));
  assert.match(r.outputs, /status=failure/);
  assert.equal(fake.idTokenCalls.length, calls + 1);
  assert.equal(fake.idTokenCalls.at(-1)!.audience, v.url);
  const run = /update-id=(\S+)/.exec(r.outputs)![1]!;
  assert.deepEqual((await v.read('GetRun', { id: run })).ci.values, ['DEPLOY_TOKEN']);
  await noTokens(r, 'the Action');
  assert.equal(shown(r).includes(`act-${RUN}-value`), false);
  // a job that may not ask for a token (a fork's pull request): said, and nothing is tried
  const noToken = await step(action, [], { runner: false, env: { ...inputs } });
  assert.equal(noToken.code, 1);
  assert.match(noToken.out, /id-token: write/);
  // a key beside oidc is refused: one way to sign in
  const both = await step(action, [], { env: { ...inputs, INPUT_API_KEY: 'k', INPUT_API_SECRET: 's' } });
  assert.equal(both.code, 1);
  assert.match(both.out, /leave api-key and api-secret out/);
});
