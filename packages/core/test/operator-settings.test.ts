/**
 * Settings and endpoints an operator reaches for: secrets from files, framing (VIGIL_FRAME_ANCESTORS), the password
 * policy, sign-up switches per door, the sync files' JSON Schema, Prometheus metrics, the last-admin rule of the
 * single sign-on admin group, and a password reset from Core's shell. Each with its abuse cases: hostile origins, a
 * wrong or missing token, a reset without file access, settings that cannot be read.
 */
import { fileURLToPath } from 'node:url';
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RESOURCE_TYPES, VERSION } from '@vigil/shared';
import { parseYamlDocs } from '@vigil/shared/sync-format';
import { runHostCommand, startCore, testDataDir, testPort, type Vigil, agentBin } from './helpers.ts';
import { ignoredSettings, ldapCheckS, mcpIdleS, parseFrameAncestors, passwordMinLength, readCoreConfig, timezone } from '../src/config.ts';
import { escapeLabel, metricsAllowed } from '../src/metrics.ts';
import { s3Problem } from '../src/s3.ts';
import { core, initCore } from '../src/core.ts';
import { createUserWithPassword, verifyPassword, getUserRow } from '../src/users.ts';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const MAIN = join(ROOT, 'packages/core/src/main.ts');
const files = mkdtempSync(join(tmpdir(), 'vigil-g2-files-'));
const secretFile = (name: string, contents: string) => {
  const p = join(files, name);
  writeFileSync(p, contents, { mode: 0o600 });
  return p;
};
const METRICS_TOKEN = 'g2-metrics-token-6f1c0a9e5b';
const CORE_SECRET = 'g2-core-secret-from-a-file';

// ================================================================== pure parts
test('frame ancestors: origins only; *, keywords, paths, semicolons, new lines and spaces inside one are refused', () => {
  assert.deepEqual(parseFrameAncestors(undefined), []);
  assert.deepEqual(parseFrameAncestors(''), []);
  // a wildcard has three labels after it at least
  assert.deepEqual(
    parseFrameAncestors(
      'https://dash.example.com, http://localhost:3000\nhttps://*.apps.example.org https://10.0.0.5:8443 https://dash.example.com/',
    ),
    ['https://dash.example.com', 'http://localhost:3000', 'https://*.apps.example.org', 'https://10.0.0.5:8443'],
  );
  assert.throws(() => parseFrameAncestors('https://*.example.org'), /wildcard needs at least three labels/);
  for (const bad of [
    '*',
    'https://*',
    'https://*.com',
    'https://*.co.uk',
    'https://*.github.io',
    "'unsafe-inline'",
    'data:',
    'https://a.example.com\u0000',
    'https://a.example.com:0',
    'https://[::1]',
    'https:',
    "'self'",
    "'none'",
    'dash.example.com',
    'javascript:alert(1)',
    'data:text/html,x',
    'https://dash.example.com/path',
    'https://dash.example.com?x=1',
    'https://user@dash.example.com',
    'https://dash.example.com;script-src *',
    'https://dash.example.com; frame-ancestors *',
    'https://dash.example.com:99999',
    'https://exa mple.com'.replace(' ', ' '),
    'https://dash.example.com\r\nX-Injected: 1',
    'ftp://files.example.com',
    'https://*.*.example.com',
    'https://dash.*.example.com',
    'http://[::1]:3000',
    'https://-bad.example.com',
  ]) {
    assert.throws(() => parseFrameAncestors(bad), /VIGIL_FRAME_ANCESTORS: .* is not an origin/, bad);
  }
  // the message quotes what was given escaped (a new line cannot start a fake log line)
  assert.throws(
    () => parseFrameAncestors('https://ok.example.com x\ny'),
    (e: Error) => !e.message.includes('\n'),
  );
});

test('password minimum: default 8, never under 8 nor over 128', () => {
  assert.equal(passwordMinLength(undefined), 8);
  assert.equal(passwordMinLength(''), 8);
  assert.equal(passwordMinLength('4'), 8);
  assert.equal(passwordMinLength('12'), 12);
  assert.equal(passwordMinLength('12.9'), 12);
  assert.equal(passwordMinLength('1000'), 128);
  assert.equal(passwordMinLength('many'), 8);
});

/** What `read` gives with these variables set; the environment is as it was afterwards. */
function under<T>(vars: Record<string, string | undefined>, read: () => T): T {
  const was = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  const set = (all: Record<string, string | undefined>) => {
    for (const [k, v] of Object.entries(all)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
  set(vars);
  try {
    return read();
  } finally {
    set(was);
  }
}

test('settings: a value Core cannot read is said, and the default or the nearest one it takes is used', () => {
  const said = (vars: Record<string, string>) => {
    const c = under(vars, () => readCoreConfig());
    const [name, value] = Object.entries(vars)[0]!;
    return { c, used: ignoredSettings().find((x) => x.name === name && x.value === value)?.used };
  };
  for (const [name, value, used] of [
    ['VIGIL_PORT', 'abc', '8460'],
    ['VIGIL_PASSWORD_MIN_LENGTH', '12chars', '8'],
    ['VIGIL_SESSION_IDLE_S', '30 minutes', '43200'],
    ['VIGIL_SESSION_IDLE_S', '-1', '0'],
    ['VIGIL_JWT_TTL_S', '0', '60'],
    ['VIGIL_JWT_TTL_S', '401d', '34560000'],
    // a timer set longer than this fires at once, again and again
    ['VIGIL_RESOURCE_POLL_INTERVAL_S', '2592000', '2147483'],
    ['VIGIL_MONITORING_INTERVAL_S', '5sec', '5'],
    ['VIGIL_KEEP_STATS_FOR_DAYS', '14d', '14'],
    ['VIGIL_KEEP_AUDIT_FOR_DAYS', 'forever', '365'],
    ['VIGIL_MCP_IDLE_S', 'long', '1800'],
    ['VIGIL_LDAP_CHECK_INTERVAL_S', '1', '5'],
    ['VIGIL_TRUSTED_PROXIES', 'localhost', ''],
    ['VIGIL_ALLOWED_ORIGINS', 'vigil.example.com', ''],
  ] as const)
    assert.equal(said({ [name]: value }).used, used, `${name}=${value}`);
  assert.equal(said({ VIGIL_SESSION_IDLE_S: 'soon' }).c.session_idle_s, 43_200);
  const zone = said({ VIGIL_TIMEZONE: 'Mars/Base' });
  assert.equal(zone.used, zone.c.timezone);
  assert.doesNotThrow(() => new Intl.DateTimeFormat('en', { timeZone: zone.c.timezone }));
  // one that is right is not named
  assert.equal(said({ VIGIL_SESSION_IDLE_S: '45m' }).used, undefined);
  // a backup goes nowhere rather than to AWS when its own address is mistyped
  const s3 = said({ VIGIL_BACKUP_S3_ENDPOINT: 'minio:9000' }).c.backup_s3;
  assert.deepEqual(s3Problem({ ...s3, bucket: 'backups', access_key_id: 'a', secret_access_key: 'b' }), { code: 'err.s3.endpointHttps' });
});

test('settings: a public address without its http:// or https:// never stops Core: the nearest address is used, and said', () => {
  const read = (value: string, more: Record<string, string> = {}) => {
    const c = under({ VIGIL_PUBLIC_URL: value, VIGIL_PORT: '8460', ...more }, () => readCoreConfig());
    const said = ignoredSettings().find((x) => x.name === 'VIGIL_PUBLIC_URL' && x.value === value);
    return { url: c.public_url, used: said?.used, audience: c.ci_audience };
  };
  for (const [value, url] of [
    ['nas:8460', 'http://nas:8460'],
    ['localhost:8460', 'http://localhost:8460'],
    ['192.168.1.5:8460', 'http://192.168.1.5:8460'],
    ['[fd00::1]:8460', 'http://[fd00::1]:8460'],
    ['vigil.example.com', 'http://vigil.example.com'],
    ['vigil.example.com/ops/', 'http://vigil.example.com/ops/'],
    // (http on https's port answers nobody)
    ['vigil.example.com:443', 'http://vigil.example.com'],
    ['htps://vigil.example.com', 'http://vigil.example.com'],
    ['https//vigil.example.com', 'http://vigil.example.com'],
    ['//vigil.example.com', 'http://vigil.example.com'],
    ['https://', 'http://localhost:8460'],
    ['my vigil', 'http://localhost:8460'],
    ['nas:port', 'http://localhost:8460'],
  ] as const)
    // what a CI job's token is asked for stays what was typed
    assert.deepEqual(read(value), { url, used: url, audience: value.replace(/(?<!\/)\/+$/, '') }, value);
  assert.deepEqual(read('https://vigil.example.com'), {
    url: 'https://vigil.example.com',
    used: undefined,
    audience: 'https://vigil.example.com',
  });
  assert.equal(read('vigil.example.ts.net', { VIGIL_TAILSCALE_SERVE: 'sidecar' }).url, 'https://vigil.example.ts.net');
});

test('a browser signs in at a Core whose public address lacks its scheme, straight or through a proxy that speaks https', async () => {
  for (const value of ['nas:8460', 'vigil.example.com', 'https://']) {
    const c = await startCore({
      env: { VIGIL_LOCAL_AGENT: 'false', VIGIL_PUBLIC_URL: value, VIGIL_REACH_PROBE_URL: 'http://127.0.0.1:1' },
    });
    try {
      const from = (origin: string, host: string, more: object = {}) =>
        new Promise<{ status: number; cookie: string }>((res, rej) => {
          const headers = { host, origin, 'content-type': 'application/json', ...more };
          const q = request({ host: '127.0.0.1', port: c.port, path: '/auth/login', method: 'POST', headers }, (r) => {
            r.resume();
            res({ status: r.statusCode!, cookie: String(r.headers['set-cookie']) });
          });
          q.on('error', rej).end(JSON.stringify({ username: 'admin', password: 'test-admin-pw' }));
        });
      for (const [origin, host, more] of [
        ['http://vigil.lan:8460', 'vigil.lan:8460', {}],
        ['https://vigil.lan', 'vigil.lan', { 'x-forwarded-proto': 'https' }],
        ['https://vigil.lan', '127.0.0.1:8460', { 'x-forwarded-host': 'vigil.lan' }],
      ] as const) {
        const r = await from(origin, host, more);
        assert.equal(r.status, 200, `${value}: ${origin} as ${host}`);
        // over http too, the browser keeps the session
        assert.doesNotMatch(r.cookie, /secure/i);
      }
      assert.equal((await from('https://evil.example', 'vigil.lan')).status, 403);
      const d = await c.read<any>('GetDiagnostics');
      assert.deepEqual(
        d.core.ignored_settings.map((x: any) => [x.name, x.value]),
        [['VIGIL_PUBLIC_URL', value]],
      );
      assert.match(
        c.output(),
        /VIGIL_PUBLIC_URL: .* is not an http or https address \(as https:\/\/vigil\.example\.com\)\. http:\S+ is used/,
      );
    } finally {
      await c.stop();
    }
  }
});

test('settings: a time takes seconds or a unit; what was valid before still is, and an empty value is one not set', () => {
  const idle = (v: string) => under({ VIGIL_SESSION_IDLE_S: v }, () => readCoreConfig().session_idle_s);
  assert.deepEqual(
    ['1800', '90s', '30m', '12h', '7d', '1.5h', ' 60 ', '0', ''].map(idle),
    [1800, 90, 1800, 43_200, 604_800, 5400, 60, 0, 43_200],
  );
  const c = under(
    {
      VIGIL_PORT: '',
      VIGIL_PUBLIC_URL: ' https://vigil.example.com:8443/ ',
      VIGIL_TRUSTED_PROXIES: 'loopback, 10.0.0.7,172.16.0.0/12, 2001:db8::/32',
      VIGIL_ALLOWED_ORIGINS: 'https://other.example.com, http://10.0.0.7:8460',
      VIGIL_MONITORING_INTERVAL_S: '0.5',
      VIGIL_RESOURCE_POLL_INTERVAL_S: '1d',
    },
    () => readCoreConfig(),
  );
  assert.deepEqual(
    [c.port, c.public_url, c.monitoring_interval_s, c.resource_poll_interval_s],
    [8460, 'https://vigil.example.com:8443/', 0.5, 86_400],
  );
  assert.deepEqual([mcpIdleS(), ldapCheckS()], [1800, 300]);
});

test('settings: the timezone is a name Vigil can read, also from a TZ only the C library reads', () => {
  const zone = (TZ: string | undefined, VIGIL_TIMEZONE?: string) => under({ TZ, VIGIL_TIMEZONE }, timezone);
  assert.equal(zone('Europe/Berlin'), 'Europe/Berlin');
  assert.equal(zone('Asia/Tokyo', 'Europe/Berlin'), 'Europe/Berlin');
  assert.equal(zone('Asia/Tokyo', ''), 'Asia/Tokyo');
  assert.equal(zone(':Asia/Tokyo'), 'Asia/Tokyo');
  assert.equal(zone('/usr/share/zoneinfo/Asia/Tokyo'), 'Asia/Tokyo');
  assert.equal(zone('Nope/Nope'), 'UTC');
  for (const tz of [undefined, '', ':/etc/localtime', 'CET-1CEST']) {
    const z = zone(tz);
    assert.doesNotThrow(() => new Intl.DateTimeFormat('en', { timeZone: z }), `${tz} gave ${z}`);
  }
});

test('metrics token: a bearer of exactly the token, compared as digests in constant time', () => {
  const t = METRICS_TOKEN;
  assert.equal(metricsAllowed(`Bearer ${t}`, t), true);
  for (const h of [
    undefined,
    '',
    'Bearer',
    'Bearer ',
    `bearer ${t}`,
    `Basic ${t}`,
    `Bearer ${t}x`,
    `Bearer ${t.slice(0, -1)}`,
    `Bearer  ${t}`,
    `Bearer ${t} extra`,
    `${t}`,
  ]) {
    assert.equal(metricsAllowed(h, t), false, String(h));
  }
  // off: no token matches anything, not even an empty bearer
  assert.equal(metricsAllowed('Bearer ', ''), false);
  assert.equal(metricsAllowed(`Bearer ${t}`, ''), false);
  // the comparison is timingSafeEqual over SHA-256 digests (fixed length: no early exit on the first byte, no length leak)
  const src = readFileSync(join(ROOT, 'packages/core/src/metrics.ts'), 'utf8');
  assert.match(src, /timingSafeEqual\(digest\(given\), digest\(token\)\)/);
  assert.ok(!/given\s*===\s*token|token\s*===\s*given/.test(src));
});

test('metrics labels are escaped as the format says', () => {
  assert.equal(escapeLabel('a"b\\c\nd'), 'a\\"b\\\\c\\nd');
});

let inProcDir = '';

// ================================================================== settings that cannot be read stop Core
const runMain = (script: string, env: Record<string, string>, args: string[] = [], input?: string) =>
  runHostCommand(
    process.execPath,
    [script, ...args],
    {
      ...process.env,
      VIGIL_DATA_DIR: join(files, 'never'),
      VIGIL_PORT: String(testPort(0)),
      VIGIL_BIND: '127.0.0.1',
      DOCKER_HOST: 'tcp://127.0.0.1:1',
      ...env,
    },
    input,
  );

test('start-up: a *_FILE that cannot be read, a setting given both ways, or a frame origin that is not one stops Core with its name', async () => {
  const tok = secretFile('metrics-token', METRICS_TOKEN);
  const cases: [Record<string, string>, RegExp][] = [
    [
      { VIGIL_METRICS_TOKEN: 'plain-token-value', VIGIL_METRICS_TOKEN_FILE: tok },
      /VIGIL_METRICS_TOKEN and VIGIL_METRICS_TOKEN_FILE are both set/,
    ],
    [
      { VIGIL_WEBHOOK_SECRET_FILE: join(files, 'no-such-secret') },
      /VIGIL_WEBHOOK_SECRET_FILE names .*no-such-secret, which cannot be read \(ENOENT\)/,
    ],
    [{ VIGIL_SECRET_DB_FILE: join(files, 'gone') }, /VIGIL_SECRET_DB_FILE names .*gone/],
    [{ VIGIL_VAULT_KEY_FILE: files }, /VIGIL_VAULT_KEY_FILE names .*not a plain file/],
    [{ VIGIL_FRAME_ANCESTORS: 'https://dash.example.com; script-src *' }, /VIGIL_FRAME_ANCESTORS: .* is not an origin/],
    [{ VIGIL_PORT: '84600', VIGIL_LOCAL_AGENT: 'false' }, /VIGIL_PORT: .*84600.* is not a port from 0 to 65535/],
    [{ VIGIL_SIGN_UPS: 'on' }, /VIGIL_SIGN_UPS is .*on.*: it is off or approval/],
    [{ VIGIL_SECURITY_POLICY: '{"two_step":{"required":"nobody"}}' }, /VIGIL_SECURITY_POLICY: .*two_step.required/],
    [{ VIGIL_BIND: 'no-such-host.invalid', VIGIL_LOCAL_AGENT: 'false' }, /cannot listen on VIGIL_BIND no-such-host.invalid, VIGIL_PORT/],
  ];
  for (const [env, want] of cases) {
    const r = await runMain(MAIN, env);
    assert.equal(r.status, 1, `${JSON.stringify(env)}: ${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /level=ERROR msg="Core did not start: /);
    assert.match(r.stderr, want);
    assert.doesNotMatch(r.stderr, /^\s+at /m, 'one line, no stack');
    assert.ok(
      !`${r.stdout}${r.stderr}`.includes(METRICS_TOKEN) && !`${r.stdout}${r.stderr}`.includes('plain-token-value'),
      'no value is printed',
    );
  }
  // the agent the same way (its onboarding key)
  const a = await runHostCommand(agentBin(), [], {
    ...process.env,
    VIGIL_ONBOARDING_KEY_FILE: join(files, 'no-key'),
    VIGIL_ROOT_DIR: join(files, 'agent-root'),
    VIGIL_PORT: '0',
  });
  assert.equal(a.status, 1, a.stdout + a.stderr);
  assert.match(a.stderr, /The agent did not start: VIGIL_ONBOARDING_KEY_FILE names .*no-key/);
});

// ================================================================== a Core with the settings on
let v: Vigil;
let plainCore: Vigil;
before(async () => {
  v = await startCore({
    port: 22301,
    env: {
      VIGIL_METRICS_TOKEN_FILE: secretFile('metrics', `${METRICS_TOKEN}\n`),
      VIGIL_SECRET_G2_FILE: secretFile('g2', CORE_SECRET),
      VIGIL_FRAME_ANCESTORS: 'https://dash.example.com',
      VIGIL_PASSWORD_MIN_LENGTH: '12',
      VIGIL_SIGN_UPS: 'off',
    },
  });
  plainCore = await startCore({
    port: 22302,
    env: {
      VIGIL_LOCAL_AGENT: 'false',
    },
  });
});
after(async () => {
  await v?.stop();
  await plainCore?.stop();
  if (inProcDir) {
    try {
      chmodSync(inProcDir, 0o700);
    } catch {}
    rmSync(inProcDir, { recursive: true, force: true });
  }
  rmSync(files, { recursive: true, force: true });
});

test('framing: the listed origin in frame-ancestors and no X-Frame-Options; by default DENY and none', async () => {
  const r = await fetch(`${v.url}/health`);
  assert.match(r.headers.get('content-security-policy') ?? '', /frame-ancestors https:\/\/dash\.example\.com;/);
  assert.equal(r.headers.get('x-frame-options'), null);
  const d = await fetch(`${plainCore.url}/health`);
  assert.match(d.headers.get('content-security-policy') ?? '', /frame-ancestors 'none';/);
  assert.equal(d.headers.get('x-frame-options'), 'DENY');
  // the session cookie keeps SameSite=Lax either way
  const s = await fetch(`${v.url}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'test-admin-pw' }),
  });
  assert.match(s.headers.get('set-cookie') ?? '', /SameSite=Lax/i);
});

test('password policy: VIGIL_PASSWORD_MIN_LENGTH holds for admin-made users, admin-set passwords and a person changing theirs', async () => {
  assert.equal((await fetch(`${v.url}/auth/info`).then((r) => r.json() as Promise<any>)).password_min_length, 12);
  await assert.rejects(
    v.write('CreateLocalUser', { username: 'g2-short', password: 'eleven-char' }),
    /400: A password must have at least 12 characters/,
  );
  const u = await v.write('CreateLocalUser', { username: 'g2-rita', password: 'twelve-chars' });
  await assert.rejects(v.write('SetUserPassword', { user: u.id, password: 'eleven-char' }), /at least 12/);
  const login = await fetch(`${v.url}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'g2-rita', password: 'twelve-chars' }),
  });
  const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0];
  const change = (password: string) =>
    fetch(`${v.url}/auth/password`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie, origin: v.url },
      body: JSON.stringify({ current: 'twelve-chars', password }),
    });
  const short = await change('eleven-char');
  assert.equal(short.status, 400);
  assert.match(await short.text(), /at least 12/);
  // the write form of the same change
  const w = await fetch(`${v.url}/api/v1/UpdateUserPassword`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ current: 'twelve-chars', password: 'eleven-char' }),
  });
  assert.equal(w.status, 400);
  // characters, not bytes: twelve of them, some outside ASCII, are enough (and eleven are not)
  assert.equal((await change('ünïcödé-twl')).status, 400);
  assert.equal((await change('ünïcödé-twlv')).status, 200);
});

test("sign-up switch: with the policy's sign-ups off the sign-up form is closed, shown in Core info", async () => {
  const signup = await fetch(`${v.url}/auth/signup`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'g2-new', password: 'a-long-password' }),
  });
  assert.equal(signup.status, 403);
  assert.equal((await fetch(`${v.url}/auth/info`).then((r) => r.json() as Promise<any>)).registration, false);
  const info = await v.read('GetCoreInfo');
  assert.deepEqual([info.local_registration, info.password_min_length], [false, 12]);

  // the other Core: local sign-up open
  const ok = await fetch(`${plainCore.url}/auth/signup`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'g2-local', password: 'a-long-password' }),
  });
  assert.equal(ok.status, 200);
  const pinfo = await plainCore.read('GetCoreInfo');
  assert.equal(pinfo.local_registration, true);
});

test('secrets from files reach Core (a ${{ secrets.NAME }} secret and the metrics token), and no value is shown', async () => {
  const info = await v.read('GetCoreInfo');
  assert.ok(info.secrets.includes('G2'), 'VIGIL_SECRET_G2_FILE is the secret G2');
  assert.ok(!JSON.stringify(info).includes(CORE_SECRET));
});

// ------------------------------------------------------------------ metrics
/** A small reader of Prometheus's text format: comments, then samples of a declared family; label values unescaped. */
function parseProm(text: string) {
  assert.ok(text.endsWith('\n'), 'ends with a new line');
  const types = new Map<string, string>();
  const samples: { name: string; labels: Record<string, string>; value: number }[] = [];
  const NAME = '[a-zA-Z_:][a-zA-Z0-9_:]*';
  for (const line of text.slice(0, -1).split('\n')) {
    let m = new RegExp(`^# HELP (${NAME}) .+$`).exec(line);
    if (m) continue;
    m = new RegExp(`^# TYPE (${NAME}) (counter|gauge|histogram|summary|untyped)$`).exec(line);
    if (m) {
      assert.ok(!types.has(m[1]), `${m[1]} declared twice`);
      types.set(m[1], m[2]);
      continue;
    }
    m = new RegExp(`^(${NAME})(?:\\{(.*)\\})? (\\S+)$`).exec(line);
    assert.ok(m, `not a sample: ${JSON.stringify(line)}`);
    assert.ok(types.has(m[1]), `${m[1]} has no TYPE before it`);
    const labels: Record<string, string> = {};
    if (m[2]) {
      const re = /([a-zA-Z_][a-zA-Z0-9_]*)="((?:[^"\\\n]|\\[\\"n])*)"(?:,|$)/y;
      let at = 0;
      while (at < m[2].length) {
        re.lastIndex = at;
        const l = re.exec(m[2]);
        assert.ok(l, `labels: ${m[2]}`);
        labels[l[1]] = l[2].replace(/\\(.)/g, (_x, c) => (c === 'n' ? '\n' : c));
        at = re.lastIndex;
      }
    }
    const value = m[3] === 'NaN' ? NaN : Number(m[3]);
    assert.ok(m[3] === 'NaN' || Number.isFinite(value), `value ${m[3]}`);
    samples.push({ name: m[1], labels, value });
  }
  return { types, samples };
}

test('metrics: off without a token; 401 without the right bearer; Prometheus text with servers, containers, resources, alerts and Core', async () => {
  assert.equal(
    (await fetch(`${plainCore.url}/metrics`, { headers: { authorization: `Bearer ${METRICS_TOKEN}` } })).status,
    404,
    'off unless a token is set',
  );
  // five wrong tokens in a row from one address are slowed down (429); a right one in between starts over
  const right = async () =>
    assert.equal((await fetch(`${v.url}/metrics`, { headers: { authorization: `Bearer ${METRICS_TOKEN}` } })).status, 200);
  const none = await fetch(`${v.url}/metrics`);
  assert.equal(none.status, 401);
  assert.match(none.headers.get('www-authenticate') ?? '', /^Bearer/);
  for (const h of [`Bearer ${METRICS_TOKEN}x`, `Bearer ${METRICS_TOKEN.slice(1)}`]) {
    assert.equal((await fetch(`${v.url}/metrics`, { headers: { authorization: h } })).status, 401, h);
  }
  await right();
  for (const h of [`Basic ${METRICS_TOKEN}`, 'Bearer ']) {
    assert.equal((await fetch(`${v.url}/metrics`, { headers: { authorization: h } })).status, 401, h);
  }
  // a session (cookie or the admin's own bearer session) is not the metrics token
  assert.equal((await v.fetch('/metrics')).status, 401);
  assert.equal((await fetch(`${v.url}/metrics`, { headers: { authorization: `Bearer ${v.cookie.split('=')[1]}` } })).status, 401);
  await right();

  await v.write('CreateApp', {
    name: 'g2-metrics-app',
    config: { server_id: 'local', compose: 'services:\n  web:\n    image: busybox:1.37\n' },
  });
  const r = await fetch(`${v.url}/metrics`, { headers: { authorization: `Bearer ${METRICS_TOKEN}` } });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type') ?? '', /^text\/plain; version=0\.0\.4/);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  const text = await r.text();
  const { types, samples } = parseProm(text);
  const one = (name: string, labels: Record<string, string> = {}) =>
    samples.find((s) => s.name === name && Object.entries(labels).every(([k, x]) => s.labels[k] === x));
  assert.equal(one('vigil_server_up', { server: 'local' })?.value, 1);
  assert.ok(one('vigil_server_cpu_percent', { server: 'local' }), 'cpu');
  assert.ok((one('vigil_server_memory_total_bytes', { server: 'local' })?.value ?? 0) > 0, 'memory');
  assert.ok(
    samples.some((s) => s.name === 'vigil_server_disk_total_bytes' && s.labels.mount),
    'disk per mount',
  );
  assert.ok(one('vigil_server_load1', { server: 'local' }), 'load');
  assert.ok(
    samples.some((s) => s.name === 'vigil_containers' && s.labels.server === 'local'),
    'containers by state',
  );
  // every state is there, 0 when nothing is in it: an empty Docker keeps its series
  for (const state of ['running', 'exited'])
    assert.ok(one('vigil_containers', { server: 'local', state }), `containers ${state}, even at 0`);
  assert.ok(one('vigil_resources', { type: 'App' }), 'apps by state');
  assert.equal(one('vigil_resources', { type: 'Server', state: 'Ok' })?.value, 1);
  for (const sev of ['Ok', 'Warning', 'Critical']) assert.ok(one('vigil_alerts_open', { level: sev }), sev);
  for (const type of ['ImageVulnerabilities', 'VolumeBackupFailed', 'SandboxStopped', 'AppDeployFailed'])
    assert.ok(one('vigil_alerts_open_by_type', { type }), type);
  assert.equal(one('vigil_build_info')?.labels.version, VERSION);
  assert.equal(types.get('process_cpu_seconds_total'), 'counter');
  assert.ok((one('process_resident_memory_bytes')?.value ?? 0) > 0);
  // names and numbers only: no secret, no token, no password, no config
  for (const s of [METRICS_TOKEN, CORE_SECRET, 'test-admin-pw', 'busybox']) assert.ok(!text.includes(s), s);
});

// ------------------------------------------------------------------ the JSON Schema of sync files
test('schema: /schema/vigil.json is public and cached, covers every kind, and an export names it and fits it', async () => {
  const r = await fetch(`${v.url}/schema/vigil.json`);
  assert.equal(r.status, 200);
  assert.match(r.headers.get('cache-control') ?? '', /public, max-age=\d+/);
  const schema = (await r.json()) as any;
  assert.equal(schema.$schema, 'http://json-schema.org/draft-07/schema#');
  // a document's shape is chosen by its kind
  const byKind = new Map<string, any>(schema.allOf.map((x: any) => [x.if.properties.kind.const, x.then]));
  for (const t of RESOURCE_TYPES) assert.ok(byKind.get(t)?.properties?.config, t);
  for (const k of ['Secret', 'UserGroup', 'Role']) assert.ok(byKind.get(k), k);
  assert.ok(!JSON.stringify(schema).includes('"$ref"'), 'self-contained');
  assert.ok(byKind.get('App').properties.config.properties.server, "resources by name, in the files' word");

  await v.write('CreateUserGroup', { name: 'g2-sso' });
  await v.write('CreateSecret', { name: 'G2_VAR', value: 'x', is_secret: false }).catch(() => {});
  const { yaml } = await v.read('ExportAllResources', { include_secrets: true, manage_user_groups: true });
  assert.ok(yaml.startsWith(`# yaml-language-server: $schema=${v.url}/schema/vigil.json\n`), yaml.slice(0, 80));
  const docs = parseYamlDocs(yaml).docs.map((d) => d.toJS() as any);
  assert.ok(docs.some((d) => d.kind === 'App') && docs.some((d) => d.kind === 'UserGroup'), 'something to check');
  assert.ok(docs.some((d) => d.kind === 'UserGroup' && d.name === 'g2-sso'));
  assert.ok(!yaml.includes('provider_groups'), 'a group names nothing at a sign-in provider');
  assert.ok(
    docs.some((d) => d.kind === 'Secret' && d.name === 'G2_VAR' && d.value === 'x' && d.is_secret === false),
    'a plain value is exported',
  );
  for (const d of docs) {
    const s = byKind.get(d.kind);
    assert.ok(s, `kind ${d.kind} is in the schema`);
    for (const k of Object.keys(d)) assert.ok(k in s.properties, `${d.kind}.${k}`);
    for (const k of Object.keys(d.config ?? {})) assert.ok(k in (s.properties.config.properties ?? {}), `${d.kind}.config.${k}`);
  }
});

// ------------------------------------------------------------------ a password reset from the shell
// run as an operator would, with Core's own environment (docker exec gives it): its password policy holds here too
const reset = (args: string, input?: string, dataDir = v.dataDir) =>
  runMain(MAIN, { VIGIL_DATA_DIR: dataDir, VIGIL_PASSWORD_MIN_LENGTH: '12' }, ['reset-password', ...args.split(' ')], input);
const signIn = (username: string, password: string) =>
  fetch(`${v.url}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });

test('reset-password: on the host, with Core running: a new password once, sessions end, --admin, --stdin, a run', async () => {
  const u = await v.write('CreateLocalUser', { username: 'g2-rex', password: 'rex-first-password' });
  const old = (await signIn('g2-rex', 'rex-first-password')).headers.get('set-cookie')!.split(';')[0];
  assert.equal(
    (await fetch(`${v.url}/auth/me`, { headers: { cookie: old } }).then((r) => r.json() as Promise<any>)).user.username,
    'g2-rex',
  );

  const r = await reset('g2-rex');
  assert.equal(r.status, 0, r.stderr);
  const pw = /^\s{2}(\S+)$/m.exec(r.stdout)?.[1] ?? '';
  assert.ok(pw.length >= 24, r.stdout);
  assert.match(r.stdout, /Change the password after signing in \(Your account › Sign-in\)/);
  assert.equal(
    (await fetch(`${v.url}/auth/me`, { headers: { cookie: old } }).then((x) => x.json() as Promise<any>)).user,
    null,
    'the old session ended',
  );
  assert.equal((await signIn('g2-rex', 'rex-first-password')).status, 401);
  assert.equal((await signIn('g2-rex', pw)).status, 200);
  assert.equal((await v.read('FindUser', { user: 'g2-rex' })).admin, false);

  // --admin also makes them an admin, enabled; --stdin takes the password from a pipe (policy applied)
  await v.write('UpdateUserCreateRights', { user: u.id, enabled: false });
  const short = await reset('g2-rex --stdin', 'too-short\n');
  assert.equal(short.status, 1);
  assert.match(short.stderr, /at least 12 characters/);
  const given = await reset('g2-rex --admin --stdin', 'rex-chosen-password\n');
  assert.equal(given.status, 0, given.stderr);
  assert.ok(!given.stdout.includes('rex-chosen-password'), 'a given password is not printed');
  const rex = await v.read('FindUser', { user: 'g2-rex' });
  assert.deepEqual([rex.admin, rex.enabled], [true, true]);
  assert.equal((await signIn('g2-rex', 'rex-chosen-password')).status, 200);

  const ups = await v.read<any[]>('ListActivity', { limit: 20 });
  const mine = ups.filter((x) => x.operation === 'ResetPasswordFromShell');
  assert.equal(mine.length, 2);
  const one = await v.read('GetRun', { id: mine[0].id });
  assert.match(one.logs[0].stdout, /Reset the password of g2-rex on Core's host .*made an admin and enabled; their sessions ended/);
  assert.ok(!JSON.stringify(one).includes('rex-chosen-password') && !JSON.stringify(one).includes(pw), 'no password in the run');

  // what it refuses: a user who is not there, a service user, options it does not know, no data
  assert.match((await reset('nobody-here')).stderr, /No user nobody-here/);
  await v.write('CreateServiceUser', { username: 'g2-svc', description: 'CI' });
  assert.match((await reset('g2-svc')).stderr, /service user/);
  assert.equal((await reset('g2-rex --role admin')).status, 1);
  const empty = mkdtempSync(join(files, 'empty-'));
  assert.match((await reset('g2-rex', undefined, empty)).stderr, /No Vigil database in/);
});

test('reset-password: there is no network way to it, and it needs file access to the data dir', async () => {
  const r = await v.fetch('/api/v1/ResetPasswordFromShell', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin' }),
  });
  assert.equal(r.status, 404);
  assert.ok(!(await fetch(`${v.url}/openapi.json`).then((r) => r.text())).includes('ResetPasswordFromShell'));

  // an in-process store of its own: its folder closed to this user, the command reads nothing
  if (process.getuid?.() === 0) return;
  inProcDir = testDataDir(0);
  initCore({ data_dir: inProcDir });
  await createUserWithPassword({ username: 'g2-boss', password: 'g2-boss-password' });
  const before = getUserRow(core.db.get<{ id: string }>("SELECT id FROM users WHERE username = 'g2-boss'")!.id)!.password_hash;
  chmodSync(inProcDir, 0o000);
  try {
    const r = await reset('g2-boss', undefined, inProcDir);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /cannot read and write|No Vigil database/);
  } finally {
    chmodSync(inProcDir, 0o700);
  }
  const row = core.db.get<{ password_hash: string }>("SELECT password_hash FROM users WHERE username = 'g2-boss'")!;
  assert.equal(row.password_hash, before, 'nothing changed');
  assert.ok(await verifyPassword('g2-boss-password', row.password_hash));
});
