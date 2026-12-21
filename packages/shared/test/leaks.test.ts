/**
 * Leak scanning's rule set (leaks.ts): every rule family with something it finds and something it leaves alone,
 * entropy on and off, ${{ secrets.NAME }} never flagged, the mask, and the replacement.
 *
 * Every credential here is made up, and put together from pieces so that no scanner of this repository reads one.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ENTROPY_THRESHOLD,
  LEAK_RULES,
  LEAK_RULE_COUNT,
  leakSecretName,
  maskLeak,
  maskLeakValue,
  replaceLeak,
  scanLeaks,
  shannonEntropy,
} from '../src/index.ts';

const AN = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
/** n characters that look random and are not (the same every run) */
const mix = (n: number, alphabet = AN, seed = 7) => {
  let x = seed;
  let s = '';
  for (let i = 0; i < n; i++) {
    x = (x * 1103515245 + 12345) & 0x7fffffff;
    s += alphabet[x % alphabet.length];
  }
  return s;
};
const HEX = '0123456789abcdef';
const UP = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const j = (...parts: string[]) => parts.join('');

/** rule id → [texts it must find the value in, as [text, value]], [texts it must leave alone] */
const TABLE: Record<string, { hit: [string, string][]; miss: string[] }> = {
  'private-key': {
    hit: [
      [j('-----BEGIN RSA ', 'PRIVATE KEY-----'), j('-----BEGIN RSA ', 'PRIVATE KEY-----')],
      [j('key: "-----BEGIN OPENSSH ', 'PRIVATE KEY-----"'), j('-----BEGIN OPENSSH ', 'PRIVATE KEY-----')],
      [j('-----BEGIN ', 'PRIVATE KEY-----'), j('-----BEGIN ', 'PRIVATE KEY-----')],
    ],
    miss: ['-----BEGIN PUBLIC KEY-----', '-----BEGIN CERTIFICATE-----', 'BEGIN PRIVATE KEY'],
  },
  'aws-access-key-id': {
    hit: [
      [`AWS_ACCESS_KEY_ID=${j('AKIA', mix(16, UP))}`, j('AKIA', mix(16, UP))],
      [`id: ${j('ASIA', mix(16, UP, 3))}`, j('ASIA', mix(16, UP, 3))],
    ],
    miss: [`AKIA${mix(10, UP)}`, `XAKIA${mix(16, UP)}`, `akia${mix(16, UP).toLowerCase()}`],
  },
  'aws-secret-access-key': {
    hit: [
      [`AWS_SECRET_ACCESS_KEY=${mix(40)}`, mix(40)],
      [`aws_secret_access_key: "${mix(40, AN, 9)}"`, mix(40, AN, 9)],
    ],
    miss: [`AWS_SECRET_ACCESS_KEY=${mix(20)}`, `AWS_REGION=${'a'.repeat(40)}`],
  },
  'github-fine-grained-token': {
    hit: [[`T=${j('github', '_pat_', mix(82))}`, j('github', '_pat_', mix(82))]],
    miss: [j('github', '_pat_', mix(10))],
  },
  'github-token': {
    hit: ['p', 'o', 'u', 's', 'r'].map((k, i): [string, string] => [
      `GH=${j('gh', k, '_', mix(36, AN, i + 1))}`,
      j('gh', k, '_', mix(36, AN, i + 1)),
    ]),
    miss: [j('gh', 'x_', mix(36)), j('gh', 'p_', mix(12)), `image: ghcr.io/owner/ghp_app:1`],
  },
  'gitlab-token': {
    hit: [
      [`GL=${j('gl', 'pat-', mix(20))}`, j('gl', 'pat-', mix(20))],
      [`t: ${j('gl', 'rt-', mix(24))}`, j('gl', 'rt-', mix(24))],
    ],
    miss: [j('gl', 'pat-', 'short'), 'glpatch-1.2.3-something-else-here'],
  },
  'slack-token': {
    hit: [[`S=${j('xox', 'b-', '1234567890-', mix(24))}`, j('xox', 'b-', '1234567890-', mix(24))]],
    miss: ['xoxo-love', j('xox', 'z-', mix(20))],
  },
  'slack-app-token': { hit: [[j('xapp', '-1-', mix(30)), j('xapp', '-1-', mix(30))]], miss: ['xapp-store'] },
  'slack-webhook': {
    hit: [
      [
        `url: ${j('https://hooks.slack', '.com/services/', 'T0000AAAA/B0000BBBB/', mix(24))}`,
        j('https://hooks.slack', '.com/services/', 'T0000AAAA/B0000BBBB/', mix(24)),
      ],
    ],
    miss: ['https://hooks.slack.com/', 'https://slack.com/services/T000/B000/abcdefghijklmnopqrstuvwx'],
  },
  'stripe-secret-key': {
    hit: [
      [`STRIPE=${j('sk', '_live_', mix(24))}`, j('sk', '_live_', mix(24))],
      [j('rk', '_live_', mix(30)), j('rk', '_live_', mix(30))],
    ],
    miss: [j('sk', '_test_', mix(24)), j('pk', '_live_', mix(24)), j('sk', '_live_', 'short')],
  },
  'stripe-webhook-secret': { hit: [[j('wh', 'sec_', mix(32)), j('wh', 'sec_', mix(32))]], miss: [j('wh', 'sec_', 'x')] },
  'google-api-key': {
    hit: [[`G=${j('AI', 'za', mix(35))}`, j('AI', 'za', mix(35))]],
    miss: [j('AI', 'za', mix(10)), j('ai', 'za', mix(35))],
  },
  'google-oauth-secret': { hit: [[j('GOC', 'SPX-', mix(28)), j('GOC', 'SPX-', mix(28))]], miss: [j('GOC', 'SPX-', mix(8))] },
  'npm-token': {
    hit: [[`NPM_TOKEN=${j('np', 'm_', mix(36))}`, j('np', 'm_', mix(36))]],
    miss: [j('np', 'm_', mix(12)), 'npm_config_cache=/tmp/cache/a/very/long/path/for/npm'],
  },
  'pypi-token': { hit: [[j('pypi-', 'AgEIcHlwaS5vcmc', mix(60)), j('pypi-', 'AgEIcHlwaS5vcmc', mix(60))]], miss: ['pypi-server-latest'] },
  'sendgrid-key': { hit: [[j('S', 'G.', mix(22), '.', mix(43, AN, 5)), j('S', 'G.', mix(22), '.', mix(43, AN, 5))]], miss: ['SG.short.x'] },
  'twilio-key': {
    hit: [[`TW=${j('S', 'K', mix(32, HEX))}`, j('S', 'K', mix(32, HEX))]],
    miss: [j('S', 'K', mix(12, HEX)), `SKU${mix(32, HEX)}`],
  },
  'mailgun-key': { hit: [[j('ke', 'y-', mix(32, HEX)), j('ke', 'y-', mix(32, HEX))]], miss: ['key-value', `monkey-${mix(32, HEX)}`] },
  'mailchimp-key': { hit: [[j(mix(32, HEX), '-us', '14'), j(mix(32, HEX), '-us', '14')]], miss: [`${mix(32, HEX)}-eu1`] },
  'anthropic-key': { hit: [[j('sk-', 'ant-', 'api03-', mix(40)), j('sk-', 'ant-', 'api03-', mix(40))]], miss: [j('sk-', 'ant-', 'x')] },
  'openai-key': {
    hit: [
      [j('sk-', 'proj-', mix(40)), j('sk-', 'proj-', mix(40))],
      [j('sk-', mix(20), 'T3Blbk', 'FJ', mix(20, AN, 4)), j('sk-', mix(20), 'T3Blbk', 'FJ', mix(20, AN, 4))],
    ],
    miss: ['sk-learn', 'sk-proj-x'],
  },
  'huggingface-token': { hit: [[j('h', 'f_', mix(34)), j('h', 'f_', mix(34))]], miss: [j('h', 'f_', mix(8))] },
  'digitalocean-token': { hit: [[j('do', 'p_v1_', mix(64, HEX)), j('do', 'p_v1_', mix(64, HEX))]], miss: [j('do', 'p_v1_', mix(8, HEX))] },
  'docker-hub-token': { hit: [[j('dckr', '_pat_', mix(27)), j('dckr', '_pat_', mix(27))]], miss: [j('dckr', '_pat_', mix(5))] },
  'vault-token': { hit: [[j('hv', 's.', mix(30)), j('hv', 's.', mix(30))]], miss: ['hvs.x', 'hvs'] },
  'terraform-token': { hit: [[j(mix(14), '.atlas', 'v1.', mix(64)), j(mix(14), '.atlas', 'v1.', mix(64))]], miss: ['x.atlasv1.y'] },
  'shopify-token': { hit: [[j('shp', 'at_', mix(32, HEX)), j('shp', 'at_', mix(32, HEX))]], miss: [j('shp', 'xx_', mix(32, HEX))] },
  'telegram-bot-token': {
    hit: [[`BOT=${j('123456789', ':AA', mix(33))}`, j('123456789', ':AA', mix(33))]],
    miss: ['123456789:AAshort', 'ports: "12345678:8080"'],
  },
  'discord-webhook': {
    hit: [
      [
        j('https://discord', '.com/api/webhooks/', '123456789012345678/', mix(60)),
        j('https://discord', '.com/api/webhooks/', '123456789012345678/', mix(60)),
      ],
    ],
    miss: ['https://discord.com/api/webhooks/', 'https://discord.com/invite/abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyz'],
  },
  'age-secret-key': {
    hit: [
      [
        j('AGE-SECRET', '-KEY-1', mix(58, 'QPZRY9X8GF2TVDW0S3JN54KHCE6MUA7L')),
        j('AGE-SECRET', '-KEY-1', mix(58, 'QPZRY9X8GF2TVDW0S3JN54KHCE6MUA7L')),
      ],
    ],
    miss: ['AGE-SECRET-KEY-1SHORT'],
  },
  'square-token': { hit: [[j('sq0', 'atp-', mix(22)), j('sq0', 'atp-', mix(22))]], miss: [j('sq0', 'xyz-', mix(22))] },
  'new-relic-key': { hit: [[j('NR', 'AK-', mix(27, UP)), j('NR', 'AK-', mix(27, UP))]], miss: [j('NR', 'AK-', mix(5, UP))] },
  'grafana-token': {
    hit: [[j('gl', 'sa_', mix(32), '_', mix(8, HEX)), j('gl', 'sa_', mix(32), '_', mix(8, HEX))]],
    miss: [j('gl', 'sa_', 'x')],
  },
  'sentry-token': { hit: [[j('sntr', 'ys_', mix(60)), j('sntr', 'ys_', mix(60))]], miss: ['sntrys_x'] },
  'linear-key': { hit: [[j('lin', '_api_', mix(40)), j('lin', '_api_', mix(40))]], miss: [j('lin', '_api_', 'x')] },
  'postman-key': {
    hit: [[j('PM', 'AK-', mix(24, HEX), '-', mix(34, HEX)), j('PM', 'AK-', mix(24, HEX), '-', mix(34, HEX))]],
    miss: ['PMAK-x-y'],
  },
  'databricks-token': {
    hit: [[`D=${j('da', 'pi', mix(32, HEX))}`, j('da', 'pi', mix(32, HEX))]],
    miss: [`dapi${mix(8, HEX)}`, `xdapi${mix(32, HEX)}`],
  },
  'doppler-token': { hit: [[j('dp', '.pt.', mix(43)), j('dp', '.pt.', mix(43))]], miss: ['dp.pt.x'] },
  'planetscale-token': { hit: [[j('pscale', '_tkn_', mix(43)), j('pscale', '_tkn_', mix(43))]], miss: ['pscale_tkn_x'] },
  'cloudflare-origin-key': {
    hit: [[j('v1', '.0-', mix(24, HEX), '-', mix(146, HEX)), j('v1', '.0-', mix(24, HEX), '-', mix(146, HEX))]],
    miss: ['v1.0-abc-def'],
  },
  'flyio-token': { hit: [[j('fo', '1_', mix(43)), j('fo', '1_', mix(43))]], miss: ['fo1_x'] },
  'azure-storage-key': {
    hit: [[`DefaultEndpointsProtocol=https;AccountName=a;${j('Account', 'Key=', mix(86), '==')}`, j(mix(86), '==')]],
    miss: ['AccountKey=short=='],
  },
  jwt: {
    hit: [[`JWT=${j('ey', 'J', mix(20), '.ey', 'J', mix(40), '.', mix(43))}`, j('ey', 'J', mix(20), '.ey', 'J', mix(40), '.', mix(43))]],
    miss: ['eyJhbGciOiJIUzI1NiJ9', 'eyJ.eyJ.sig', `eyJ${mix(20)}.${mix(40)}.${mix(43)}`],
  },
  'dsn-password': {
    hit: [
      [`DATABASE_URL=postgres://app:${mix(14)}@db:5432/app`, mix(14)],
      [`      - REDIS_URL=redis://:${mix(12)}@cache:6379/0`, mix(12)],
      [`url: "amqp://guest:hunter2hunter2@mq"`, 'hunter2hunter2'],
      [`mongodb+srv://root:S3cr3tPa55@cluster0.example.net/db`, 'S3cr3tPa55'],
    ],
    miss: [
      'DATABASE_URL=postgres://app@db:5432/app',
      'DATABASE_URL=postgres://db:5432/app',
      'DATABASE_URL=postgres://app:${{ secrets.DB_PASSWORD }}@db:5432/app',
      'DATABASE_URL=postgres://app:${DB_PASSWORD}@db:5432/app',
      'DATABASE_URL=postgres://app:$DB_PASSWORD@db:5432/app',
      'DATABASE_URL=postgres://user:password@db/app',
      'DATABASE_URL=postgres://user:changeme@db/app',
      'image: registry.example.com:5000/team/app:1.2@sha256:abc',
      'http://localhost:8080/path',
      'git@github.com:owner/repo.git',
      'test: ["CMD", "curl", "-f", "http://localhost:3000/health"]',
    ],
  },
};

test(`about forty patterns: ${LEAK_RULE_COUNT}, every one in the table`, () => {
  assert.ok(LEAK_RULE_COUNT >= 38 && LEAK_RULE_COUNT <= 50, String(LEAK_RULE_COUNT));
  assert.deepEqual(LEAK_RULES.map((r) => r.id).sort(), Object.keys(TABLE).sort());
  assert.equal(new Set(LEAK_RULES.map((r) => r.id)).size, LEAK_RULE_COUNT);
});

for (const [id, row] of Object.entries(TABLE)) {
  test(`${id}: finds what it is for, leaves the rest`, () => {
    for (const [text, value] of row.hit) {
      for (const kind of ['env', 'compose'] as const) {
        const found = scanLeaks(text, 'environment', { kind, entropy: false });
        const mine = found.filter((f) => f.rule === id);
        assert.equal(mine.length, 1, `${id} (${kind}) did not find exactly one in: ${text}\n${JSON.stringify(found.map(maskLeak))}`);
        assert.equal(mine[0]!.value, value);
        // where it says the value is, the value is
        assert.equal(text.slice(mine[0]!.start, mine[0]!.end), value);
        assert.equal(text.split('\n')[mine[0]!.line - 1]!.slice(mine[0]!.col - 1, mine[0]!.col - 1 + mine[0]!.length), value);
      }
    }
    for (const text of row.miss) {
      const found = scanLeaks(text, 'environment', { kind: 'compose', entropy: false }).filter((f) => f.rule === id);
      assert.deepEqual(found.map(maskLeak), [], `${id} flagged: ${text}`);
    }
  });
}

test('an ordinary compose file and env file have no findings (entropy on)', () => {
  const compose = [
    'services:',
    '  web:',
    '    image: nginx:1.27-alpine@sha256:0f04e4f646a3f14bf31d8bc8d885b6c951fdcf42589d06845f64d18aec6a3c4d',
    '    ports: ["8080:80"]',
    '    environment:',
    '      - NODE_ENV=production',
    '      - API_KEY=${{ secrets.API_KEY }}',
    '      - SESSION_SECRET=${SESSION_SECRET}',
    '      - TOKEN_TTL=3600',
    '      - KEY_FILE=/run/secrets/a-rather-long-file-name-for-a-key.pem',
    '      - PUBLIC_KEY=MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEq1rT8Zx2nV4pL7wK9sD3',
    '      PASSWORD: example',
    '      KEYCLOAK_URL: https://sso.example.com/realms/main/protocol/openid-connect',
    '    healthcheck:',
    '      test: ["CMD", "wget", "-qO-", "http://localhost/health"]',
    '    labels:',
    '      traefik.http.routers.web.rule: Host(`shop.example.com`)',
    'volumes:',
    '  data: {}',
  ].join('\n');
  assert.deepEqual(scanLeaks(compose, 'compose', { kind: 'compose' }).map(maskLeak), []);
  const env =
    'TZ=Europe/Berlin\nLOG_LEVEL=info\nDB_HOST=db\nDB_PASSWORD=${{ secrets.DB_PASSWORD }}\nSECRET_KEY_BASE=${{ secrets.SECRET_KEY_BASE }}\nPASSWORD=short\nAPI_TOKEN=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n';
  assert.deepEqual(scanLeaks(env, 'environment').map(maskLeak), []);
});

test('entropy: over 4.0 bits a character under a key with PASS, SECRET, TOKEN or KEY; off when asked', () => {
  const high = mix(40);
  assert.ok(shannonEntropy(high) > ENTROPY_THRESHOLD);
  assert.equal(shannonEntropy(''), 0);
  assert.equal(shannonEntropy('aaaa'), 0);
  assert.equal(shannonEntropy('abcd'), 2);
  for (const key of ['DB_PASSWORD', 'APP_SECRET', 'API_TOKEN', 'ENCRYPTION_KEY', 'session_secret', 'export JWT_SECRET']) {
    const text = `${key}=${high}`;
    const on = scanLeaks(text, 'environment');
    assert.equal(on.length, 1, key);
    assert.equal(on[0]!.rule, 'entropy');
    assert.equal(on[0]!.value, high);
    assert.equal(text.slice(on[0]!.start, on[0]!.end), high);
    assert.equal(on[0]!.suggested_name, key.replace('export ', '').toUpperCase());
    // off: nothing
    assert.deepEqual(scanLeaks(text, 'environment', { entropy: false }), []);
  }
  // a key that does not sound secret, a value that is not random, one too short to tell
  assert.deepEqual(scanLeaks(`HOSTNAME=${high}`, 'environment'), []);
  assert.deepEqual(scanLeaks('DB_PASSWORD=correcthorsecorrecthorse', 'environment'), []);
  assert.deepEqual(scanLeaks('DB_PASSWORD=aB3xK9', 'environment'), []);
  // quotes are not part of the value; a compose file's map and list forms read too
  const q = scanLeaks(`API_TOKEN="${high}"`, 'environment');
  assert.equal(q[0]!.value, high);
  assert.equal(q[0]!.col, 'API_TOKEN="'.length + 1);
  for (const line of [
    `      API_TOKEN: ${high}`,
    `      - API_TOKEN=${high}`,
    `      - "API_TOKEN=${high}"`,
    `      API_TOKEN: '${high}'  # the key`,
  ]) {
    const c = scanLeaks(`services:\n  web:\n    environment:\n${line}`, 'compose', { kind: 'compose' });
    assert.equal(c.length, 1, line);
    assert.equal(c[0]!.value, high, line);
    assert.equal(c[0]!.line, 4);
  }
  // an env text reads KEY=value only
  assert.deepEqual(scanLeaks(`API_TOKEN: ${high}`, 'environment'), []);
});

test('a ${{ secrets.NAME }} reference is never flagged, whatever stands around it', () => {
  const texts = [
    'GITHUB_TOKEN=${{ secrets.GITHUB_TOKEN }}',
    'API_SECRET=${{ secrets.A_VERY_LONG_NAME_WITH_MANY_DIFFERENT_LETTERS_0123456789 }}',
    "API_SECRET=${{ secrets['/shop/payments/STRIPE_KEY_0123456789abcdefXYZ'] }}",
    'DATABASE_URL=postgres://app:${{ secrets.DB_PASSWORD }}@db/app',
    'DATABASE_URL=postgres://${{ secrets.DB_USER }}:${{ secrets.DB_PASSWORD }}@db/app',
    'AUTH=Bearer ${{ secrets.TOKEN }}',
    `      SECRET_KEY: "\${{ secrets.SECRET_KEY }}"`,
  ];
  for (const t of texts)
    for (const kind of ['env', 'compose'] as const) assert.deepEqual(scanLeaks(t, 'environment', { kind }).map(maskLeak), [], t);
  // a reference beside a real credential: the credential is found, the reference is not
  const tok = j('gh', 'p_', mix(36));
  const found = scanLeaks(`A=\${{ secrets.A }}\nB=${tok}\nC=\${{ secrets.C }}`, 'environment');
  assert.deepEqual(
    found.map((f) => [f.line, f.rule]),
    [[2, 'github-token']],
  );
});

test('the mask: at most four characters and a quarter of the value; a finding that leaves Core has no value', () => {
  assert.equal(maskLeakValue('ghp_abcdefghijklmnop'), 'ghp_…');
  assert.equal(maskLeakValue('abcdefgh'), 'ab…');
  assert.equal(maskLeakValue('abc'), '…');
  assert.equal(maskLeakValue(''), '…');
  const tok = j('gh', 'p_', mix(36));
  const [m] = scanLeaks(`GH_TOKEN=${tok}`, 'environment');
  const out = maskLeak(m!);
  assert.deepEqual(out, {
    field: 'environment',
    line: 1,
    col: 10,
    length: 40,
    rule: 'github-token',
    kind: 'credential',
    provider: 'GitHub',
    excerpt: 'ghp_…',
    suggested_name: 'GH_TOKEN',
    can_fix: true,
  });
  assert.ok(!JSON.stringify(out).includes(tok.slice(0, 5)));
  for (const row of Object.values(TABLE)) {
    for (const [text, value] of row.hit) {
      for (const f of scanLeaks(text, 'f', { kind: 'compose' })) {
        const s = JSON.stringify(maskLeak(f));
        assert.ok(!s.includes(f.value), `the masked finding holds the value: ${s}`);
        assert.ok(f.excerpt.length <= 5 && value.startsWith(f.excerpt.slice(0, -1)) ? true : f.value !== value, s);
        assert.ok(f.excerpt.length - 1 <= Math.floor(f.value.length / 4));
      }
    }
  }
});

test('names and replacing: the line names the secret; a password inside an address is named for it; the text gets ${{ secrets.NAME }}', () => {
  const pw = mix(14);
  const text = `LOG=info\nDATABASE_URL=postgres://app:${pw}@db:5432/app\nSTRIPE=${j('sk', '_live_', mix(24))}\n`;
  const found = scanLeaks(text, 'environment');
  assert.deepEqual(
    found.map((f) => [f.rule, f.suggested_name, f.can_fix]),
    [
      ['dsn-password', 'DATABASE_PASSWORD', true],
      ['stripe-secret-key', 'STRIPE', true],
    ],
  );
  const replaced = replaceLeak(text, found[0]!, 'DATABASE_PASSWORD');
  assert.equal(replaced.split('\n')[1], 'DATABASE_URL=postgres://app:${{ secrets.DATABASE_PASSWORD }}@db:5432/app');
  // what is left has one finding fewer, and the reference is not one
  assert.deepEqual(
    scanLeaks(replaced, 'environment').map((f) => f.rule),
    ['stripe-secret-key'],
  );
  // no key on the line: the rule's own name; a bare address: its scheme
  assert.equal(scanLeaks(`  command: run --token ${j('gh', 'p_', mix(36))}`, 'c', { kind: 'compose' })[0]!.suggested_name, 'GITHUB_TOKEN');
  assert.equal(scanLeaks(`    command: migrate redis://:${pw}@cache:6379`, 'c', { kind: 'compose' })[0]!.suggested_name, 'REDIS_PASSWORD');
  assert.equal(leakSecretName('db.password-1'), 'DB_PASSWORD_1');
  assert.equal(leakSecretName('9lives'), '_9LIVES');
  assert.equal(leakSecretName('---'), 'SECRET');
  // what compose reads specially, or a key of many lines, is found and not replaced in place
  assert.equal(scanLeaks(`DATABASE_URL=postgres://app:pa$$w0rd1234@db/app`, 'environment')[0]!.can_fix, false);
  assert.equal(scanLeaks(j('-----BEGIN ', 'PRIVATE KEY-----'), 'environment')[0]!.can_fix, false);
});

test('bounds: a very long line and a very long text are read in time, findings capped at 50', () => {
  const t0 = Date.now();
  assert.deepEqual(scanLeaks(`X=${'a:'.repeat(200_000)}`, 'environment'), []);
  assert.deepEqual(scanLeaks(`postgres://${'a'.repeat(100_000)}:${'b'.repeat(100_000)}`, 'environment'), []);
  assert.deepEqual(scanLeaks(`${'eyJ'.repeat(50_000)}.`, 'environment'), []);
  const many = Array.from({ length: 400 }, (_, i) => `T${i}=${j('gh', 'p_', mix(36, AN, i + 1))}`).join('\n');
  assert.equal(scanLeaks(many, 'environment').length, 50);
  assert.ok(Date.now() - t0 < 5_000, `took ${Date.now() - t0} ms`);
  // not a text: nothing
  assert.deepEqual(scanLeaks(undefined as never, 'x'), []);
});

test('a save of long lines of blanks costs the leak scan its length, not its square: whoever may save an app does not hold Core for seconds', () => {
  // an unquoted value, then blanks to the line's end (no comment): 32 lines of 16 KiB, as much as one scan reads
  const line = `API_KEY=a${' '.repeat(16000 - 12)}b`;
  const text = Array(32).fill(line).join('\n');
  for (const kind of ['env', 'compose'] as const) {
    const t = performance.now();
    scanLeaks(text, 'environment', { kind });
    const ms = performance.now() - t;
    // a scan quadratic in the line's length takes about 3 s here (a quarter of a billion steps); one pass reads 512 KiB once
    assert.ok(ms < 1000, `the ${kind} scan of ${text.length} characters took ${Math.round(ms)} ms`);
  }
  // what the cut is for still holds: a comment after an unquoted value is not part of it, a # inside one is
  const found = (t: string) => scanLeaks(t, 'environment').map((m) => m.value);
  assert.deepEqual(found('STRIPE=sk_live_abcdefghijklmnopqrstuv   # the live key'), ['sk_live_abcdefghijklmnopqrstuv']);
  assert.deepEqual(found('DB_PASSWORD=Zx9#Qw7!Lm3$Vb6^Np2&Hd8*   \t# rotate me'), ['Zx9#Qw7!Lm3$Vb6^Np2&Hd8*']);
  assert.deepEqual(found('DB_PASSWORD=Zx9#Qw7!Lm3$Vb6^Np2&Hd8*'), ['Zx9#Qw7!Lm3$Vb6^Np2&Hd8*']);
});
