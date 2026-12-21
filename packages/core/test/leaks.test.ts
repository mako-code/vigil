/**
 * Leak scanning, against a real Core (its embedded agent on the sandboxed dind), a git host on loopback and a stand-in
 * scanner image (leak-…-fake-trivy: a busybox that answers `fs --scanners secret` with a report that QUOTES the secret
 * it found, as the real scanner's Match and Code do). Never the real Trivy, never a registry on the network.
 *
 *   - on save: a credential written out in an app's compose text or environment, or a deployment's environment, comes
 *     back as a masked finding (the field, the line, at most four characters and the length); the save goes through;
 *     the value is in no API answer, no run (the save's before-and-after included), no alert and no line Core prints;
 *   - Make it a secret: the value is stored sealed, the text gets ${{ secrets.NAME }}, the Activity of it hold no value; someone
 *     who may write the app but not create variables is refused, as is the API for a text that changed;
 *   - on deploy from git: the stage "Secrets in the repository" says where and which kind, SecretInRepository opens
 *     and resolves, the per-app switch turns it off, and the secret the scanner quoted is nowhere.
 *
 *   VIGIL_TEST_RUN=lk1 VIGIL_TEST_PORT_BASE=9680 node --test --test-concurrency=1 packages/core/test/leaks.test.ts
 */
import { DIND } from './dind.ts';
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RUN, startCore, type Vigil, secretValue, storedSecrets } from './helpers.ts';
import { gitHost, type GitHost } from './git-http.ts';
import { ensure } from './images.ts';

function docker(args: string[]): string {
  try {
    return execFileSync('docker', args, {
      env: { ...process.env, DOCKER_HOST: DIND },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch (e) {
    return `ERR ${(e as { stderr?: string }).stderr ?? (e as Error).message}`;
  }
}

const P = `leak-${RUN}-`;
const SCANNER = `${P}fake-trivy:1`;
const j = (...parts: string[]) => parts.join('');
// made up, and put together from pieces so no scanner of this repository reads one
const GH = j('gh', 'p_', 'Zx9Qw3Er7Ty1Ui5Op2As6Df0Gh4Jk8Lz3Xc7');
const STRIPE = j('sk', '_live_', 'Qw3Er7Ty1Ui5Op2As6Df0Gh4');
const DSN_PW = 'kV8nQ2xLm4Rt7w';
const RANDOM = 'h7Gk2Lp9Qz4Xv1Bn6Mw3Rt8Yc5Jd0Fs2Ua7Ei4';
const REPO_TOKEN = j('gh', 'p_', 'Rp7Lk2Mn9Bv4Cx1Zq8Ws3Ed6Rf0Tg5Yh2Uj7');
const ALL = [GH, STRIPE, DSN_PW, RANDOM, REPO_TOKEN];
/** where the repo's token is: the file and the line (put together: images.test.ts reads a quoted name:tag as an image) */
const WHERE = ['config/app.env', 2].join(':');

let v: Vigil;
let git: GitHost;
const made: { apps: string[]; deployments: string[] } = { apps: [], deployments: [] };

/** Everything Core has stored in its Activity and alerts, as one text (read from the file itself, not through the API). */
function stored(tables = ['runs', 'alerts']): string {
  const db = new DatabaseSync(join(v.dataDir, 'vigil.db'), { readOnly: true });
  try {
    return tables.map((t) => JSON.stringify(db.prepare(`SELECT * FROM ${t}`).all())).join('\n');
  } finally {
    db.close();
  }
}
/** No value in any Update, alert or line Core printed; `also` are other texts to hold to the same. */
function nowhere(values: string[], ...also: unknown[]) {
  const texts: [string, string][] = [
    ['the updates and alerts tables', stored()],
    ['what Core printed', v.output()],
    ...also.map((a, i): [string, string] => [`answer ${i + 1}`, typeof a === 'string' ? a : JSON.stringify(a)]),
  ];
  for (const [where, text] of texts) {
    for (const val of values) {
      assert.ok(!text.includes(val), `a finding's value is in ${where}`);
      // nor most of it: at most the first four characters are ever shown
      assert.ok(!text.includes(val.slice(0, 8)), `the start of a finding's value is in ${where}`);
      assert.ok(!text.includes(val.slice(-8)), `the end of a finding's value is in ${where}`);
      assert.ok(!text.includes(Buffer.from(val).toString('base64').slice(0, 12)), `a finding's value is in ${where} in base64`);
    }
  }
}
async function person(name: string) {
  await v.as(name, `${name}-password-1`);
  const u = (await v.read<any[]>('ListUsers')).find((x) => x.username === name);
  await v.write('UpdateUserCreateRights', { user: u.id, enabled: true });
  return { id: u.id as string, ...(await v.as(name, `${name}-password-1`)) };
}
const alertsOf = (id: string) => v.read<any[]>('ListAlerts', { query: { type: 'SecretInRepository', target: { type: 'App', id } } });

before(async () => {
  assert.ok(ensure('busybox:1.37'), 'busybox:1.37 is not on the dind');
  // the stand-in scanner: `fs --scanners secret … /scan` reads the copy it was given and reports the token it finds,
  // QUOTING it in Match and Code as the real scanner does (masked there; in full here, to prove it is dropped)
  const dir = mkdtempSync(join(tmpdir(), `${P}fake-trivy-`));
  const script = join(dir, 'fake-trivy');
  writeFileSync(
    script,
    [
      '#!/bin/sh',
      '[ "$1" = fs ] || exit 4',
      'case "$*" in *"--scanners secret"*) ;; *) exit 3;; esac',
      '[ -d /scan/.git ] || exit 5',
      '[ -f /scan/break-the-scanner ] && { echo "boom: API_TOKEN=$(cat /scan/config/app.env)" >&2; exit 7; }',
      'f=$(grep -rl "gh""p_" /scan 2>/dev/null | grep -v "/\\.git/" | head -1)',
      'if [ -z "$f" ]; then echo \'{"Results":[]}\'; exit 0; fi',
      'tok=$(grep -o "gh""p_[A-Za-z0-9]*" "$f" | head -1)',
      'n=$(grep -n "gh""p_" "$f" | head -1 | cut -d: -f1)',
      'printf \'{"Results":[{"Target":"%s","Class":"secret","Secrets":[{"RuleID":"github-pat","Category":"GitHub","Severity":"CRITICAL","Title":"GitHub Personal Access Token","StartLine":%s,"EndLine":%s,"Match":"API_TOKEN=%s","Code":{"Lines":[{"Number":%s,"Content":"API_TOKEN=%s","IsCause":true}]}}]}]}\' "${f#/scan/}" "$n" "$n" "$tok" "$n" "$tok"',
      '',
    ].join('\n'),
  );
  chmodSync(script, 0o755);
  let last = '';
  for (let i = 0; i < 4; i++) {
    const src = `${P}src-${i}-${Math.random().toString(36).slice(2, 8)}`;
    if (docker(['create', '--name', src, 'busybox:1.37', 'true']).startsWith('ERR')) continue;
    const cp = docker(['cp', script, `${src}:/fake-trivy`]);
    last = cp.startsWith('ERR') ? cp : docker(['commit', '--change', 'ENTRYPOINT ["/fake-trivy"]', '--change', 'CMD []', src, SCANNER]);
    docker(['rm', '-f', src]);
    if (!last.startsWith('ERR')) break;
  }
  assert.ok(!last.startsWith('ERR'), `could not make ${SCANNER}: ${last}`);
  rmSync(dir, { recursive: true, force: true });
  git = await gitHost();
  const compose = `services:\n  web:\n    image: busybox:1.37\n    command: sleep 3600\n`;
  git.repo('leak/dirty', { main: { 'compose.yaml': compose, 'config/app.env': `LOG_LEVEL=info\nAPI_TOKEN=${REPO_TOKEN}\n` } });
  git.repo('leak/broken', { main: { 'compose.yaml': compose, 'break-the-scanner': '1', 'config/app.env': `API_TOKEN=${REPO_TOKEN}\n` } });
  git.repo('leak/clean', { main: { 'compose.yaml': compose, 'config/app.env': 'LOG_LEVEL=info\nAPI_TOKEN=${{ secrets.API_TOKEN }}\n' } });
  v = await startCore({ env: { VIGIL_SCANNER_IMAGE: SCANNER, VIGIL_RESOURCE_POLL_INTERVAL_S: '3600', VIGIL_CARE_ONLY: P } });
});

after(async () => {
  for (const id of made.deployments) await v.write('DeleteApp', { app: id }).catch(() => {});
  for (const id of made.apps) {
    await v.run('DestroyApp', { app: id }).catch(() => {});
    await v.write('DeleteApp', { app: id }).catch(() => {});
  }
  await v?.stop();
  docker(['rmi', '-f', SCANNER]);
  await git?.close();
});

const COMPOSE = [
  'services:',
  '  web:',
  '    image: busybox:1.37',
  '    command: sleep 3600',
  '    environment:',
  `      - GITHUB_TOKEN=${GH}`,
  '      - API_KEY=${{ secrets.API_KEY }}',
  '      - LOG_LEVEL=info',
].join('\n');
const ENV = `TZ=Europe/Berlin\nDATABASE_URL=postgres://app:${DSN_PW}@db:5432/app\nSESSION_SECRET=${RANDOM}\nSTRIPE_KEY=\${{ secrets.STRIPE_KEY }}\n`;

test('a save with credentials written out goes through and says so, masked: the field, the line, four characters at most', async () => {
  const s = await v.write('CreateApp', { name: `${P}ui`, config: { server_id: 'local', compose: COMPOSE, environment: ENV } });
  made.apps.push(s.id);
  // not refused: the text is saved as written
  const full = await v.read('GetApp', { app: s.id });
  assert.equal(full.config.compose, COMPOSE);
  // and reading it says the same as the save did
  assert.deepEqual(full.leaks, s.leaks);
  assert.equal(full.config.environment, ENV);
  assert.deepEqual(s.leaks, [
    {
      field: 'compose',
      line: 6,
      col: 22,
      length: GH.length,
      rule: 'github-token',
      kind: 'credential',
      provider: 'GitHub',
      excerpt: 'ghp_…',
      suggested_name: 'GITHUB_TOKEN',
      can_fix: true,
    },
    {
      field: 'environment',
      line: 2,
      col: 29,
      length: DSN_PW.length,
      rule: 'dsn-password',
      kind: 'dsn_password',
      excerpt: `${DSN_PW.slice(0, 3)}…`,
      suggested_name: 'DATABASE_PASSWORD',
      can_fix: true,
    },
    {
      field: 'environment',
      line: 3,
      col: 16,
      length: RANDOM.length,
      rule: 'entropy',
      kind: 'entropy',
      excerpt: `${RANDOM.slice(0, 4)}…`,
      suggested_name: 'SESSION_SECRET',
      can_fix: true,
    },
  ]);
  // the ${{ secrets.NAME }} references are not findings, and no finding carries more than four characters of a value
  for (const f of s.leaks) assert.ok(f.excerpt.length <= 5 && !('value' in f) && !('start' in f), JSON.stringify(f));
  // the answer's warnings (the list beside the resource) hold no value; the resource itself is the text as saved
  nowhere([GH, DSN_PW, RANDOM], JSON.stringify(s.leaks), JSON.stringify(s.warnings ?? []));

  // an update says the same, for what the text holds now
  const up = await v.write('UpdateApp', { app: s.id, config: { environment: `${ENV}MAIL=1\nSTRIPE=${STRIPE}\n` } });
  assert.deepEqual(
    up.leaks.map((f: any) => [f.field, f.line, f.rule, f.excerpt]),
    [
      ['compose', 6, 'github-token', 'ghp_…'],
      ['environment', 2, 'dsn-password', `${DSN_PW.slice(0, 3)}…`],
      ['environment', 3, 'entropy', `${RANDOM.slice(0, 4)}…`],
      ['environment', 6, 'stripe-secret-key', 'sk_l…'],
    ],
  );
  nowhere([GH, DSN_PW, RANDOM, STRIPE], JSON.stringify(up.leaks));
  // the save's own Update keeps a before-and-after of the text: without the values, with everything else
  const ups = await v.read<any[]>('ListActivity', { target: { type: 'App', id: s.id } });
  const saved = await v.read('GetRun', { id: ups.find((u) => u.operation === 'UpdateApp').id });
  const text = `${saved.prev_yaml}\n${saved.current_yaml}`;
  assert.match(text, /LOG_LEVEL=info/);
  assert.match(text, /\$\{\{ secrets\.API_KEY \}\}/);
  assert.match(saved.current_yaml, /MAIL=1/);
  nowhere(ALL, JSON.stringify(saved), JSON.stringify(ups));
  // a text with nothing written out: an empty list
  const clean = await v.write('UpdateApp', {
    app: s.id,
    config: {
      environment: 'TZ=Europe/Berlin\nSTRIPE_KEY=${{ secrets.STRIPE_KEY }}\n',
      compose: COMPOSE.replace(GH, '${{ secrets.GITHUB_TOKEN }}'),
    },
  });
  assert.deepEqual(clean.leaks, []);
  assert.deepEqual((await v.read('GetApp', { app: s.id })).leaks, []);
  nowhere(ALL);
  await v.write('UpdateApp', { app: s.id, config: { environment: ENV, compose: COMPOSE } });
});

test("an image app's environment is scanned too; an app's compose text in a repo or on the host is not its config's", async () => {
  const d = await v.write('CreateApp', {
    name: `${P}dep`,
    config: { server_id: 'local', source: 'image', service: { image: 'busybox:1.37' }, environment: `A=1\nSTRIPE_SECRET_KEY=${STRIPE}\n` },
  });
  made.deployments.push(d.id);
  assert.deepEqual(d.leaks, [
    {
      field: 'environment',
      line: 2,
      col: 19,
      length: STRIPE.length,
      rule: 'stripe-secret-key',
      kind: 'credential',
      provider: 'Stripe',
      excerpt: 'sk_l…',
      suggested_name: 'STRIPE_SECRET_KEY',
      can_fix: true,
    },
  ]);
  const up = await v.write('UpdateApp', {
    app: d.id,
    config: { environment: `A=1\nSTRIPE_SECRET_KEY=\${{ secrets.STRIPE_SECRET_KEY }}\n` },
  });
  assert.deepEqual(up.leaks, []);
  nowhere([STRIPE], JSON.stringify(d.leaks));
  // compose left over on an app whose files are in a repo is not what deploys: only its environment is read
  const g = await v.write('CreateApp', {
    name: `${P}host`,
    config: { server_id: 'local', source: 'host', directory: '/tmp/nowhere', compose: COMPOSE, environment: 'A=1' },
  });
  made.apps.push(g.id);
  assert.deepEqual(g.leaks, []);
  // other types carry no such list
  assert.equal('leaks' in (await v.read('GetServer', { server: 'local' })), false);
});

test('Make it a secret: stored sealed, ${{ secrets.NAME }} in its place, no value in the Activity; Manage on secrets there is needed', async () => {
  const s = (await v.read<any[]>('ListApps')).find((x) => x.name === `${P}ui`);
  const saved = await v.write('UpdateApp', { app: s.id, config: { environment: `${ENV}# again\n` } });
  const dsn = saved.leaks.find((f: any) => f.rule === 'dsn-password');
  const gh = saved.leaks.find((f: any) => f.rule === 'github-token');
  const ask = (f: any, name: string) => ({
    target: { type: 'App', id: s.id },
    field: f.field,
    line: f.line,
    col: f.col,
    rule: f.rule,
    name,
  });

  // someone who may write the app, and holds no Manage on secrets there (the default grant is Use): refused, and
  // nothing is made or changed
  const writer = await person(`${P}writer`.replace(/-/g, '_'));
  await v.write('GrantOnResource', {
    user_target: { type: 'User', id: writer.id },
    resource_target: { type: 'App', id: s.id },
    permission: { level: 'Manage' },
  });
  assert.equal((await writer.read('GetApp', { app: s.id })).permission.level, 'Manage');
  assert.equal((await writer.read('GetApp', { app: s.id })).leaks_fixable, false, 'the action is offered to someone who may not take it');
  assert.equal((await v.read('GetApp', { app: s.id })).leaks_fixable, true);
  await assert.rejects(writer.write('MakeSecretFromFinding', ask(dsn, 'DATABASE_PASSWORD')), (e: any) => e.status === 403);
  await assert.rejects(
    writer.write('CreateSecret', { name: 'DATABASE_PASSWORD', value: 'x', is_secret: true }),
    (e: any) => e.status === 403,
  );
  assert.ok(!(await storedSecrets(v)).some((x) => x.name === 'DATABASE_PASSWORD'));
  assert.equal((await v.read('GetApp', { app: s.id })).config.environment, `${ENV}# again\n`);
  // what the writer's own save says is masked like anyone's
  const theirs = await writer.write('UpdateApp', { app: s.id, config: { environment: `${ENV}# theirs\n` } });
  assert.equal(theirs.leaks.length, 3);
  nowhere([GH, DSN_PW, RANDOM], JSON.stringify(theirs.leaks));

  // Manage on secrets in another folder is not Write here
  await v.write('SetSecretGrant', { subject: { type: 'User', id: writer.id }, pattern: 'base:/elsewhere/**', level: 'Manage' });
  await assert.rejects(writer.write('MakeSecretFromFinding', ask(dsn, 'DATABASE_PASSWORD')), (e: any) => e.status === 403);
  assert.equal((await v.read('GetApp', { app: s.id })).config.environment, `${ENV}# theirs\n`);

  // an admin: a name that is not one, a place that holds nothing, a name already taken
  await assert.rejects(v.write('MakeSecretFromFinding', ask(dsn, '9 lives')), (e: any) => e.status === 400);
  await assert.rejects(v.write('MakeSecretFromFinding', ask({ ...dsn, line: 1 }, 'DATABASE_PASSWORD')), (e: any) => e.status === 409);
  await assert.rejects(
    v.write('MakeSecretFromFinding', ask({ ...dsn, rule: 'github-token' }, 'DATABASE_PASSWORD')),
    (e: any) => e.status === 409,
  );
  await v.write('CreateSecret', { name: 'TAKEN', value: 'x', is_secret: false });
  await assert.rejects(v.write('MakeSecretFromFinding', ask(dsn, 'TAKEN')), (e: any) => e.status === 409);
  assert.equal((await v.read('GetApp', { app: s.id })).config.environment, `${ENV}# theirs\n`);

  // the password inside the address
  const r1 = await v.write('MakeSecretFromFinding', ask(dsn, 'DATABASE_PASSWORD'));
  assert.equal(r1.name, 'DATABASE_PASSWORD');
  assert.equal(r1.resource.config.environment.split('\n')[1], 'DATABASE_URL=postgres://app:${{ secrets.DATABASE_PASSWORD }}@db:5432/app');
  assert.deepEqual(
    r1.leaks.map((f: any) => f.rule),
    ['github-token', 'entropy'],
  );
  // the token in the compose text, under a name of the person's own
  const r2 = await v.write('MakeSecretFromFinding', ask(gh, 'shop.github-token'));
  assert.equal(r2.resource.config.compose.split('\n')[5], "      - GITHUB_TOKEN=${{ secrets['shop.github-token'] }}");
  assert.deepEqual(
    r2.leaks.map((f: any) => f.rule),
    ['entropy'],
  );
  // the same finding again: its place holds a reference now
  await assert.rejects(v.write('MakeSecretFromFinding', ask(gh, 'AGAIN')), (e: any) => e.status === 409);

  // stored sealed, as a secret; shown masked
  const db = new DatabaseSync(join(v.dataDir, 'vigil.db'), { readOnly: true });
  const rows = db
    .prepare(
      'SELECT s.name, v.value, s.is_secret, s.path, v.env_id FROM secrets s JOIN secret_versions v ON v.secret_id = s.id AND v.superseded_at IS NULL WHERE s.name IN (?, ?)',
    )
    .all('DATABASE_PASSWORD', 'shop.github-token') as { name: string; value: string; is_secret: number; path: string; env_id: string }[];
  db.close();
  assert.equal(rows.length, 2);
  for (const r of rows) {
    assert.equal(r.is_secret, 1);
    assert.match(r.value, /^v2\.[0-9a-f]+\./);
    // in the app's own environment and folder (the base one, the root: it names neither)
    assert.deepEqual([r.path, r.env_id], ['/', 'base']);
    assert.ok(!r.value.includes(DSN_PW) && !r.value.includes(GH));
  }
  const listed = (await storedSecrets(writer)).filter((x) => rows.some((r) => r.name === x.name));
  nowhere([GH, DSN_PW], JSON.stringify(listed));
  // the text Core stores no longer holds either value (the one it was told to keep, RANDOM, is still there)
  const cfg = (await v.read('GetApp', { app: s.id })).config;
  assert.ok(!JSON.stringify(cfg).includes(GH) && !JSON.stringify(cfg).includes(DSN_PW));
  assert.ok(cfg.environment.includes(RANDOM));
  // and it deploys with the secret filled in: what the value was, the secret now is
  assert.equal(await secretValue(v, 'DATABASE_PASSWORD'), DSN_PW);
  // its Activity: one on the app saying what was done, one for the variable; no value in any, before or after
  const ups = await v.read<any[]>('ListActivity', { target: { type: 'App', id: s.id }, operation: 'MakeSecretFromFinding' });
  assert.equal(ups.length, 2);
  const both = await Promise.all(ups.map((x) => v.read('GetRun', { id: x.id })));
  const u = both.find((x) => /DATABASE_PASSWORD/.test(v.logsOf(x)));
  assert.match(v.logsOf(u), /Made \/DATABASE_PASSWORD a secret in Base: it was written out in the environment of app .*, line 2/);
  assert.match(u.current_yaml, /\$\{\{ secrets\.DATABASE_PASSWORD \}\}/);
  assert.ok(!u.prev_yaml.includes('${{ secrets.DATABASE_PASSWORD }}'));
  nowhere([GH, DSN_PW, RANDOM, STRIPE], JSON.stringify(both), JSON.stringify(ups));
});

test('what cannot be replaced in place is said, and left to the person', async () => {
  const s = await v.write('CreateApp', {
    name: `${P}odd`,
    config: { server_id: 'local', environment: `DATABASE_URL=postgres://app:pa$$w0rd${DSN_PW}@db/app\n` },
  });
  made.apps.push(s.id);
  assert.equal(s.leaks.length, 1);
  assert.equal(s.leaks[0].can_fix, false);
  await assert.rejects(
    v.write('MakeSecretFromFinding', {
      target: { type: 'App', id: s.id },
      field: 'environment',
      line: 1,
      col: s.leaks[0].col,
      rule: 'dsn-password',
      name: 'ODD',
    }),
    (e: any) => e.status === 400,
  );
  await assert.rejects(
    v.write('MakeSecretFromFinding', {
      target: { type: 'Server', id: 'local' },
      field: 'environment',
      line: 1,
      col: 1,
      rule: 'x',
      name: 'ODD',
    }),
    (e: any) => e.status === 400,
  );
  assert.ok(!(await storedSecrets(v)).some((x) => x.name === 'ODD'));
});

test('a deploy from git scans the clone: the stage says where and which kind, SecretInRepository opens; the value is nowhere', async () => {
  const s = await v.write('CreateApp', {
    name: `${P}git`,
    config: {
      server_id: 'local',
      git_provider: `127.0.0.1:${git.port}`,
      git_https: false,
      repo: 'leak/dirty',
      branch: 'main',
      verify_s: 0,
    },
  });
  made.apps.push(s.id);
  // on unless turned off
  assert.equal((await v.read('GetApp', { app: s.id })).config.scan_repo_for_secrets, true);
  const u = await v.run('DeployApp', { app: s.id }, 300_000);
  assert.ok(u.success, v.logsOf(u));
  const stage = u.logs.find((l: any) => l.stage === 'Secrets in the repository');
  assert.ok(stage, v.logsOf(u));
  assert.equal(stage.success, true);
  assert.match(stage.command, /trivy fs --scanners secret/);
  assert.match(stage.stdout, /1 secret is written out in the repository/);
  assert.match(stage.stdout, /config\/app\.env:2 {2}GitHub Personal Access Token \(github-pat, critical\)/);
  // it ran after the clone and before compose
  const order = u.logs.map((l: any) => l.stage);
  assert.ok(
    order.indexOf('Clone repo') < order.indexOf('Secrets in the repository') &&
      order.indexOf('Secrets in the repository') < order.indexOf('Compose up'),
    order.join(' > '),
  );
  // the alert: a warning on the app, with where and which kind
  const open = (await alertsOf(s.id)).filter((a) => !a.resolved);
  assert.equal(open.length, 1);
  assert.equal(open[0].level, 'Warning');
  assert.equal(open[0].data.count, 1);
  assert.deepEqual(open[0].data.files, [WHERE]);
  assert.deepEqual(open[0].data.findings, [
    { file: 'config/app.env', line: 2, rule: 'github-pat', title: 'GitHub Personal Access Token', severity: 'CRITICAL' },
  ]);
  assert.equal(open[0].data.run_id, u.id);
  assert.match(open[0].title, /1 secret is written out in the repo of app /);
  assert.match(open[0].body, /In config\/app\.env:2\. Whoever can read the repo can read them/);
  // the scanner quoted the token in its report: it is in no run, no alert, nothing Core printed, no answer
  nowhere(
    [REPO_TOKEN],
    JSON.stringify(u),
    JSON.stringify(await v.read('ListAlerts', {})),
    JSON.stringify(await v.read('GetApp', { app: s.id })),
  );
  // the scanner's container is gone
  assert.equal(docker(['ps', '-a', '-q', '--filter', `ancestor=${SCANNER}`]), '');

  // a second deploy with the same finding: still one open alert
  const again = await v.run('DeployApp', { app: s.id }, 300_000);
  assert.ok(again.success, v.logsOf(again));
  assert.equal((await alertsOf(s.id)).filter((a) => !a.resolved).length, 1);

  // the repo cleaned up: the stage says so, and the alert resolves
  await v.write('UpdateApp', { app: s.id, config: { repo: 'leak/clean' } });
  const clean = await v.run('DeployApp', { app: s.id }, 300_000);
  assert.ok(clean.success, v.logsOf(clean));
  assert.match(clean.logs.find((l: any) => l.stage === 'Secrets in the repository').stdout, /No secrets written out in the repository/);
  const after = await alertsOf(s.id);
  assert.equal(after.filter((a) => !a.resolved).length, 0);
  assert.match(after[0].title, /has no secrets written out any more|1 secret is written out/);
  nowhere([REPO_TOKEN], JSON.stringify(clean), JSON.stringify(after));
});

test('scan_repo_for_secrets off: no stage, no alert, and an open one closes quietly', async () => {
  const s = (await v.read<any[]>('ListApps')).find((x) => x.name === `${P}git`);
  await v.write('UpdateApp', { app: s.id, config: { repo: 'leak/dirty' } });
  const on = await v.run('DeployApp', { app: s.id }, 300_000);
  assert.ok(on.success, v.logsOf(on));
  assert.equal((await alertsOf(s.id)).filter((a) => !a.resolved).length, 1);
  await v.write('UpdateApp', { app: s.id, config: { scan_repo_for_secrets: false } });
  const off = await v.run('DeployApp', { app: s.id }, 300_000);
  assert.ok(off.success, v.logsOf(off));
  assert.ok(!off.logs.some((l: any) => l.stage === 'Secrets in the repository'), v.logsOf(off));
  assert.equal((await alertsOf(s.id)).filter((a) => !a.resolved).length, 0);
  nowhere([REPO_TOKEN]);
});

test('a scanner that cannot run never fails the deploy: the stage says so, and what the scanner printed is not passed on', async () => {
  const s = (await v.read<any[]>('ListApps')).find((x) => x.name === `${P}git`);
  // this repo makes the stand-in exit 7, printing the file it choked on
  await v.write('UpdateApp', { app: s.id, config: { scan_repo_for_secrets: true, repo: 'leak/broken' } });
  try {
    const u = await v.run('DeployApp', { app: s.id }, 300_000);
    assert.ok(u.success, v.logsOf(u));
    const stage = u.logs.find((l: any) => l.stage === 'Secrets in the repository');
    assert.equal(stage.success, true);
    assert.match(
      stage.stderr,
      /The repository was not scanned for secrets: the scanner gave no report \(exit not 0\)\. The deploy goes on\./,
    );
    // a scan that did not run opens nothing
    assert.equal((await alertsOf(s.id)).filter((a) => !a.resolved).length, 0);
    nowhere([REPO_TOKEN], JSON.stringify(u));
  } finally {
    await v.run('DestroyApp', { app: s.id }).catch(() => {});
  }
});

test('Make it a secret goes where the resource reads its secrets: its environment and its folder, for whoever may write there', async () => {
  await v.write('CreateSecretEnvironment', { name: 'Leakstage' });
  const dev = await person(`${P}dev`.replace(/-/g, '_'));
  const s = await v.write('CreateApp', {
    name: `${P}placed`,
    config: {
      server_id: 'local',
      secret_environment: 'leakstage',
      secret_path: '/shop/api',
      environment: `DATABASE_URL=postgres://app:${DSN_PW}@db:5432/app\n`,
    },
  });
  made.apps.push(s.id);
  await v.write('GrantOnResource', {
    user_target: { type: 'User', id: dev.id },
    resource_target: { type: 'App', id: s.id },
    permission: { level: 'Manage' },
  });
  const f = s.leaks.find((x: any) => x.rule === 'dsn-password');
  const ask = { target: { type: 'App', id: s.id }, field: f.field, line: f.line, col: f.col, rule: f.rule, name: 'DB_PASSWORD' };
  // Manage on the app is not Manage on its secrets: the right environment, the wrong folder; the right folder, the base environment
  await v.write('SetSecretGrant', { subject: { type: 'User', id: dev.id }, pattern: 'leakstage:/shop/web/*', level: 'Manage' });
  await v.write('SetSecretGrant', { subject: { type: 'User', id: dev.id }, pattern: 'base:/shop/api/*', level: 'Manage' });
  await assert.rejects(dev.write('MakeSecretFromFinding', ask), (e: any) => e.status === 403);
  assert.equal((await dev.read('GetApp', { app: s.id })).leaks_fixable, false);
  await v.write('SetSecretGrant', { subject: { type: 'User', id: dev.id }, pattern: 'leakstage:/shop/api/*', level: 'Manage' });
  assert.equal((await dev.read('GetApp', { app: s.id })).leaks_fixable, true);
  const r = await dev.write('MakeSecretFromFinding', ask);
  assert.deepEqual([r.key, r.env, r.status], ['/shop/api/DB_PASSWORD', 'leakstage', 'applied']);
  assert.equal(r.resource.config.environment, 'DATABASE_URL=postgres://app:${{ secrets.DB_PASSWORD }}@db:5432/app\n');
  nowhere([DSN_PW], JSON.stringify(r));
  // it is where the app looks for it, and nowhere else
  const listed = (await v.read('ListStoredSecrets', { path: '/shop/api' })).secrets.find((x: any) => x.name === 'DB_PASSWORD');
  assert.deepEqual(Object.keys(listed.values), ['leakstage']);
  assert.equal(listed.is_secret, true);
  assert.equal(await secretValue(v, 'DB_PASSWORD', { path: '/shop/api', env: 'leakstage' }), DSN_PW);
});
