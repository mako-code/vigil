import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  englishToCron,
  nextRuns,
  waitMs,
  inMaintenance,
  nextWindowStart,
  updateWaitsForWindow,
  DeployOnSchema,
  pollEvery,
  interpolate,
  interpolateForCompose,
  compareGitTags,
  redact,
  parseEnv,
  matchesPattern,
  patternProblem,
  linearRegex,
  AppConfigSchema,
  CONFIG_SCHEMAS,
  loopback,
  joinCommand,
} from '../src/index.ts';
import { generateIdentity, nonce, signRotation, verifyRotation } from '../src/node/keys.ts';

test('english schedules', () => {
  assert.equal(englishToCron('Every day at 03:00'), '0 0 3 * * *');
  assert.equal(englishToCron('every monday at 9am'), '0 0 9 * * 1');
  assert.equal(englishToCron('every 15 minutes'), '0 */15 * * * *');
  assert.equal(englishToCron('weekdays at 6:30 pm'), '0 30 18 * * 1-5');
  assert.equal(englishToCron('every monday, wednesday and friday at noon'), '0 0 12 * * 1,3,5');
  assert.equal(englishToCron('monthly on the 15th at 01:00'), '0 0 1 15 * *');
  assert.throws(() => englishToCron('whenever you feel like it'));
  const r = nextRuns('English', 'every day at 03:00', 'UTC', 2, new Date('2026-01-01T00:00:00Z'));
  assert.equal(r.runs[0].toISOString(), '2026-01-01T03:00:00.000Z');
  assert.equal(
    nextRuns('Cron', '0 0 3 * * ?', 'UTC', 1, new Date('2026-01-01T00:00:00Z')).runs[0].toISOString(),
    '2026-01-01T03:00:00.000Z',
  );
  assert.deepEqual(
    nextRuns('Cron', '0 5/15 * * * *', 'UTC', 2, new Date('2026-01-01T00:00:00Z')).runs.map((d) => d.toISOString()),
    ['2026-01-01T00:05:00.000Z', '2026-01-01T00:20:00.000Z'],
    'a step that starts at a number',
  );
  assert.match(nextRuns('Cron', '0 61 * * * *', 'UTC').error ?? '', /./, 'a schedule nothing can read says so');
  const at = (cron: string) => nextRuns('Cron', cron, 'UTC', 2, new Date('2026-01-01T00:00:00Z'));
  // what the workflow docs offer: a step from a number, so 30/30 is minute 30 of every hour
  assert.deepEqual(
    at('0 30/30 * * * *').runs.map((d) => d.toISOString()),
    ['2026-01-01T00:30:00.000Z', '2026-01-01T01:30:00.000Z'],
  );
  // what they do not: a step with no start, in any field, five fields or six
  for (const cron of ['0 /10 * * * *', '/10 * * * *', '0 0 9 * * 1,/2', '0 0 0 * * +/3'])
    assert.match(at(cron).error ?? '', /A step needs a start/, cron);
  // its hint is right for every field: */N, never 0/N, which a day or a month cannot start at
  assert.equal(at('0 0 1 /3 *').error, 'A step needs a start: write */3, not /3');
  // a step from a number starts inside its field, as the number alone would have to
  for (const [cron, field] of [
    ['60/5 * * * *', 'minutes'],
    ['0 0 24/1 * * *', 'hours'],
    ['0 0 0 32/1 * 1', 'day of the month'],
    ['0 0 0 1 13/1 *', 'months'],
    ['0 0 0 1 * 7/1', 'weekdays'],
  ])
    assert.match(at(cron).error ?? '', new RegExp(`starts outside the ${field}`), cron);
  for (const cron of ['0 0 9 1/5 * *', '0 0 9 * * 1/2', '0 0 0 * * MON/2', '0 0 1 JAN/3 *', '0 0 0 * * 0/1'])
    assert.equal(at(cron).error, undefined, cron);
  // a schedule no date matches reads, and is still an error: it would never run
  for (const cron of ['0 0 0 31 2 *', '0 0 31 2 *', '0 0 0 30 2 *', '0 0 0 31 4,6,9,11 *'])
    assert.match(at(cron).error ?? '', /would never run/, cron);
  assert.equal(at('0 0 0 29 2 *').runs[0].toISOString(), '2028-02-29T00:00:00.000Z', 'a leap day is far, not never');
});

test('maintenance windows', () => {
  const w = {
    name: 'n',
    description: '',
    schedule_type: 'Daily' as const,
    day_of_week: 'Monday',
    date: '',
    hour: 2,
    minute: 0,
    duration_minutes: 60,
    timezone: 'UTC',
    enabled: true,
  };
  assert.equal(inMaintenance(w, new Date('2026-01-05T02:30:00Z')), true);
  assert.equal(inMaintenance(w, new Date('2026-01-05T03:30:00Z')), false);
  assert.equal(inMaintenance({ ...w, schedule_type: 'Weekly', day_of_week: 'Tuesday' }, new Date('2026-01-05T02:30:00Z')), false);
});

test("an app's update windows: when the next opens, and whether an auto update waits for one now", () => {
  const w = {
    name: 'n',
    description: '',
    schedule_type: 'Weekly' as const,
    day_of_week: 'Sunday',
    date: '',
    hour: 3,
    minute: 30,
    duration_minutes: 60,
    timezone: 'Europe/Berlin',
    enabled: true,
  };
  // Monday 2026-01-05 12:00 UTC: the next Sunday 03:30 in Berlin (UTC+1) is 2026-01-11T02:30Z
  const mon = new Date('2026-01-05T12:00:00Z');
  assert.equal(nextWindowStart([w], mon)?.toISOString(), '2026-01-11T02:30:00.000Z');
  // the earliest of several; a window that is off never opens; a one-off only on its date (and year)
  const daily = { ...w, schedule_type: 'Daily' as const, hour: 20, minute: 0, timezone: 'UTC' };
  assert.equal(nextWindowStart([w, daily], mon)?.toISOString(), '2026-01-05T20:00:00.000Z');
  assert.equal(nextWindowStart([{ ...daily, enabled: false }], mon), undefined);
  const once = { ...daily, schedule_type: 'OneTime' as const, date: '2026-02-01' };
  assert.equal(nextWindowStart([once], mon)?.toISOString(), '2026-02-01T20:00:00.000Z');
  assert.equal(nextWindowStart([{ ...once, date: '2025-02-01' }], mon), undefined, 'a one-off in the past opens never');
  // no windows (or none on): an auto update never waits; outside every window it waits; inside one it does not
  assert.equal(updateWaitsForWindow([], mon), false);
  assert.equal(updateWaitsForWindow([{ ...daily, enabled: false }], mon), false);
  assert.equal(updateWaitsForWindow([daily], mon), true);
  assert.equal(updateWaitsForWindow([daily], new Date('2026-01-05T20:30:00Z')), false);
});

test('Check for new commits: off by default; its interval 0 (Core’s) or a minute to a day', () => {
  assert.deepEqual([DeployOnSchema.parse({}).poll, DeployOnSchema.parse({}).poll_interval_s], [false, 0]);
  assert.equal(DeployOnSchema.safeParse({ poll_interval_s: 59 }).success, false);
  assert.equal(DeployOnSchema.safeParse({ poll_interval_s: 86_401 }).success, false);
  assert.equal(DeployOnSchema.safeParse({ poll_interval_s: 60 }).success, true);
  assert.equal(pollEvery({ poll_interval_s: 0 }, 300), 300, "Core's interval");
  assert.equal(pollEvery({ poll_interval_s: 120 }, 300), 120);
  assert.equal(pollEvery(undefined, 10), 60, 'never under a minute');
});

test('interpolation and redaction', () => {
  const vars = new Map([
    ['DB_PASS', { value: 's3cr3t!', is_secret: true }],
    ['HOST', { value: 'db', is_secret: false }],
  ]);
  const r = interpolate('PASS=${{ secrets.DB_PASS }}\nHOST=${{ secrets.HOST }}\nX=${{ secrets.NOPE }}', vars);
  assert.equal(r.text, 'PASS=s3cr3t!\nHOST=db\nX=${{ secrets.NOPE }}');
  assert.deepEqual(r.missing, ['NOPE']);
  assert.equal(redact('password is s3cr3t! ok', r.secrets), 'password is «secret» ok');
});

test('env, patterns, commands', () => {
  assert.deepEqual(parseEnv('# c\nA=1\nexport B="two"\n- C=3 # note\nD: four'), [
    { key: 'A', value: '1' },
    { key: 'B', value: '"two"' },
    { key: 'C', value: '3' },
    { key: 'D', value: 'four' },
  ]);
  assert.equal(matchesPattern('foo-api', 'foo-*'), true);
  assert.equal(matchesPattern('bar-1', 'foo-*, \\\\^bar-\\d$\\\\'), true);
  assert.equal(matchesPattern('baz', 'foo-*'), false);
  // a comma inside a regular expression is part of it; one beside it parts two patterns, as before
  for (const p of ['\\^web-[0-9]{1,2}$\\', '\\\\^web-[0-9]{1,2}$\\\\', 'x, \\^[a,w]eb-1{1,3}2$\\', '\\^x\\, web-*'])
    assert.equal(matchesPattern('web-12', p), true, p);
  assert.equal(matchesPattern('web-1', '\\a, web-*, b\\'), true);
  assert.equal(joinCommand('# setup\nnpm ci\n\nnpm run build'), 'npm ci && npm run build');
});

test('a long pattern, env line or git tag costs its length to read, not its square: whoever may send one does not hold Core', () => {
  const quick = (what: string, run: () => unknown) => {
    const t0 = performance.now();
    run();
    const ms = performance.now() - t0;
    assert.ok(ms < 500, `${what} took ${Math.round(ms)} ms`);
  };
  // each part opens a regular expression that takes in the commas after it, and none, or only the last, is closed
  quick('a pattern of parts never closed', () => matchesPattern('web-1', '\\[,'.repeat(4000)));
  quick('a pattern of parts closed at its end', () => matchesPattern('web-1', `${'\\[,'.repeat(4000)}],a,b\\`));
  quick('a pattern of open brackets', () => matchesPattern('web-1', `\\${'['.repeat(100_000)}],a,b\\`));
  const vars = new Map([['S', { value: 'a #b', is_secret: true }]]);
  quick('an env line of tabs', () => interpolateForCompose(`A=x${'\t'.repeat(200_000)}y`, vars, 'env'));
  quick('a tag of numbers', () => compareGitTags(`0${'-0'.repeat(100_000)}\n`, 'v1'));
  // what they are for still holds: blanks after a secret are not part of it, and an expression over the length that
  // runs is refused as one, never read as the names between its commas
  assert.equal(interpolateForCompose('A=${{ secrets.S }} \t', vars, 'env').text, "A='a #b'");
  const long = `\\^[${'a,'.repeat(150)}]$, web-*\\`;
  assert.match(patternProblem(long) ?? '', /at most 200 characters/);
  assert.equal(matchesPattern('web-1', long), false);
  assert.equal(matchesPattern('a', '\\^[a,b,c]$\\'), true);
  assert.equal(matchesPattern('b', '\\[a]x, b, c\\'), true);
});

test('batch patterns run in linear time, and a regex means what RegExp says it means', () => {
  // the review's pattern, and a wildcard one that backtracks in RegExp, against long names
  const slow: [string, string][] = [
    ['\\^([a-z0-9-]+)+!$\\', 'a'.repeat(120)],
    ['\\\\^(a|aa)*$b\\\\', 'a'.repeat(120)],
    ['*a*a*a*a*a*a*a*a*a*b', 'a'.repeat(120)],
  ];
  for (const [p, name] of slow) {
    const t0 = performance.now();
    assert.equal(matchesPattern(name, p), false);
    const ms = performance.now() - t0;
    assert.ok(ms < 50, `${p} took ${Math.round(ms)} ms`);
  }
  // Check nested repetition without feeding it to the backtracking engine.
  const nested = linearRegex('^(a*)*b$');
  assert.equal(nested.test('a'.repeat(1024)), false);
  assert.equal(nested.test('aaab'), true);
  // against RegExp itself, on what people write (a comma separates patterns, so none has one)
  const pats = [
    '^web-.*$',
    '^bar-\\d$',
    'api',
    '^(web|api)-\\d+$',
    '^a{3}$',
    '^a{2}b?$',
    '[a-c]x',
    '[^a-c]x',
    '^[\\w-]+$',
    '\\bfoo\\b',
    'x|y',
    '^(?:ab)+$',
    '^(?<n>ab)*c$',
    '^$',
    'a.c',
    '\\.',
    '^[]$',
    '^[^]$',
    'a{',
    '^(a|)b$',

    '\\x41',
    '[\\d-z]',
    '[a-]',
    '(a|ab)(c|bcd)(d*)',
    'a*?b',
    '^(a?){3}a{3}$',
  ];
  const names = [
    'web-1',
    'bar-1',
    'bar-12',
    'api-2',
    'aa',
    'aaa',
    'aaaa',
    'aab',
    'bx',
    'dx',
    'a foo',
    'foo',
    'x',
    'abab',
    'ababc',
    'c',
    '',
    'a',
    'abc',
    'a.c',
    'a{',
    'b',
    'ab',
    'aaab',
    'A',
    '-',
    'z',
    'abcd',
    'aaaaaa',
    'web-api',
  ];
  for (const p of pats) for (const n of names) assert.equal(matchesPattern(n, `\\${p}\\`), new RegExp(p).test(n), `${p} against ${n}`);
  assert.equal(linearRegex('^a{2,3}$').test('aaa'), true);
  assert.equal(linearRegex('^a{2,3}$').test('aaaa'), false);
  assert.equal(linearRegex('^a{2,}$').test('a'), false);
  assert.equal(linearRegex('^a{2,}$').test('aaaaa'), true);
  // what has no linear form is refused, and says why
  assert.match(patternProblem('web-*, \\(a)\\1\\') ?? '', /backreferences/);
  assert.match(patternProblem('\\(?=a)\\') ?? '', /lookarounds/);
  assert.equal(patternProblem('web-*, \\^api-\\d+$\\'), undefined);
  assert.equal(linearRegex('^a+$').test('aaa'), true);
});

test('config defaults are complete', () => {
  const s = AppConfigSchema.parse({});
  assert.equal(s.branch, 'main');
  assert.equal(s.before_deploy.command, '');
  for (const [k, schema] of Object.entries(CONFIG_SCHEMAS)) {
    assert.ok((schema as any).parse({}), k);
  }
});

test('rpc loopback with streams and cancel', async () => {
  const [core] = loopback({
    'agent.version': () => ({ version: 'x', protocol: 1 }),
    stream: async (_p: unknown, ctx) => {
      ctx.emit(1);
      ctx.emit(2);
      return 3;
    },
    hang: (_p: unknown, ctx) => new Promise((_, rej) => ctx.signal.addEventListener('abort', () => rej(new Error('aborted')))),
  });
  assert.deepEqual(await core.call('agent.version', {}), { version: 'x', protocol: 1 });
  const seen: number[] = [];
  assert.equal(await core.call('stream', {}, { onEvent: (d) => seen.push(d) }), 3);
  assert.deepEqual(seen, [1, 2]);
  const h = core.open('hang', {});
  h.cancel();
  await assert.rejects(h.result, /Cancelled/);
});

test('ed25519 identities', () => {
  const a = generateIdentity();
  const n = nonce();
  // a rotation proof verifies only for its key and its challenge (no raw signature over a bare nonce exists)
  assert.ok(verifyRotation(a.pub, n, signRotation(a, n)));
  assert.ok(!verifyRotation(generateIdentity().pub, n, signRotation(a, n)));
  assert.ok(!verifyRotation(a.pub, nonce(), signRotation(a, n)));
});

test("reachWords and plainError say a dialer's error in plain words", async () => {
  const { reachWords, plainError } = await import('../src/text.ts');
  assert.equal(reachWords('connect ECONNREFUSED 10.0.0.5:8461'), 'Nothing answers at 10.0.0.5:8461');
  assert.equal(reachWords('connect ETIMEDOUT 10.0.0.5:8461'), 'No answer in time at 10.0.0.5:8461');
  assert.equal(reachWords('getaddrinfo ENOTFOUND agent.example'), 'No address is known for agent.example');
  assert.equal(reachWords('getaddrinfo ENOTFOUND'), 'Its address is not known');
  assert.equal(reachWords('something else'), 'something else');
  assert.equal(reachWords(undefined), '');
  assert.equal(plainError('Core cannot reach its agent: connect ECONNREFUSED 127.0.0.1:23549'), 'Nothing answers at 127.0.0.1:23549');
  assert.equal(plainError('The build failed at step 3'), 'The build failed at step 3');
});

test('plainErrorsIn says a raw network error in plain words where it stands, keeping what leads up to it', async () => {
  const { plainErrorsIn } = await import('../src/text.ts');
  assert.equal(
    plainErrorsIn('edge is not connected: connect ECONNREFUSED 127.0.0.1:23249'),
    'edge is not connected: nothing answers at 127.0.0.1:23249',
  );
  assert.equal(plainErrorsIn('connect ETIMEDOUT 10.0.0.5:8461'), 'No answer in time at 10.0.0.5:8461');
  assert.equal(
    plainErrorsIn('Pull failed: getaddrinfo ENOTFOUND registry.example.com. Try again.'),
    'Pull failed: no address is known for registry.example.com. Try again.',
  );
  assert.equal(plainErrorsIn('EPERM: operation not permitted'), 'EPERM: operation not permitted');
  assert.equal(plainErrorsIn(undefined), '');
});

test('a wait is whatever reads as a number of milliseconds, or a time', () => {
  for (const [v, ms] of [
    [1500, 1500],
    ['1500', 1500],
    ['1e3', 1000],
    ['+5', 5],
    ['0x10', 16],
    [' 1000.0 ', 1000],
    ['-5', 0],
    ['', 0],
    [null, 0],
    [undefined, 0],
    ['1.5s', 1500],
    ['5 M', 300_000],
    ['1h', 3_600_000],
  ] as const)
    assert.equal(waitMs(v), ms, String(v));
  for (const v of ['soon', '5min', '1,000', 'Infinity', 's', {}, []]) assert.equal(waitMs(v), undefined, String(v));
});
