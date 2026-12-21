/** The vulnerability policy's pure parts: the ignore list, the verdict, the ranking and the CSV (scan-policy.ts). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  blockingWords,
  DEFAULT_SCAN_POLICY,
  effectivePolicy,
  findingsCsv,
  idsWords,
  judgeFindings,
  parseIgnoreList,
  rankFindings,
  AppConfigSchema,
  type ImageScanFinding,
} from '../src/index.ts';

const f = (id: string, severity: ImageScanFinding['severity'], fixed?: string, kev?: boolean): ImageScanFinding => ({
  id,
  pkg: `p-${id}`,
  installed: '1',
  severity,
  ...(fixed ? { fixed } : {}),
  ...(kev ? { kev } : {}),
});
const DAY = Date.parse('2026-11-23T12:00:00Z');

test('the ignore list reads like a .trivyignore: an id, exp:day, a reason after # or on the line above', () => {
  const r = parseIgnoreList(
    '# upstream has no fix\nCVE-2026-1 exp:2026-12-31\ncve-2026-2   # ours is not reachable\n\nGHSA-abcd-1234-xyz9 2027-01-01\nnot-an-id! exp:2026-01-01\nCVE-2026-3 soon',
  );
  assert.deepEqual(r.entries, [
    { id: 'CVE-2026-1', until: '2026-12-31', reason: 'upstream has no fix', line: 2 },
    { id: 'CVE-2026-2', reason: 'ours is not reachable', line: 3 },
    { id: 'GHSA-ABCD-1234-XYZ9', until: '2027-01-01', line: 5 },
  ]);
  assert.equal(r.problems.length, 2);
  assert.match(r.problems[0]!, /Line 6: "not-an-id!" is not a vulnerability id/);
  assert.match(r.problems[1]!, /Line 7: "soon" is not a date/);
  // an app's field refuses a list that does not read
  assert.throws(() => AppConfigSchema.parse({ scan_ignore: 'CVE-1 tomorrow' }));
  assert.equal(AppConfigSchema.parse({}).scan_block_severity, 'none');
});

test('the verdict: severity and worse, fixable only, ignored until the day, expired entries count again', () => {
  const all = [
    f('CVE-A', 'CRITICAL', '2'),
    f('CVE-B', 'CRITICAL'),
    f('CVE-C', 'HIGH', '2'),
    f('CVE-D', 'MEDIUM', '2'),
    f('CVE-E', 'UNKNOWN', '2'),
  ];
  const pol = { ...DEFAULT_SCAN_POLICY, block_at: 'HIGH' as const };
  assert.deepEqual(
    judgeFindings(all, pol, DAY).blocking.map((x) => x.id),
    ['CVE-A', 'CVE-B', 'CVE-C'],
  );
  assert.deepEqual(
    judgeFindings(all, { ...pol, fixable_only: true }, DAY).blocking.map((x) => x.id),
    ['CVE-A', 'CVE-C'],
  );
  assert.deepEqual(
    judgeFindings(all, { ...pol, block_at: 'MEDIUM' }, DAY).blocking.map((x) => x.id),
    ['CVE-A', 'CVE-B', 'CVE-C', 'CVE-D'],
  );
  assert.deepEqual(judgeFindings(all, { ...pol, block_at: 'none' }, DAY).blocking, []);
  // through its day (the whole day), then not
  const v = judgeFindings(all, { ...pol, ignore: 'CVE-A exp:2026-11-23 # today\nCVE-C exp:2026-11-22' }, DAY);
  assert.deepEqual(
    v.blocking.map((x) => x.id),
    ['CVE-B', 'CVE-C'],
  );
  assert.deepEqual(
    v.ignored.map((x) => [x.id, x.reason, x.until]),
    [['CVE-A', 'today', '2026-11-23']],
  );
  assert.deepEqual(
    v.expired.map((x) => x.id),
    ['CVE-C'],
  );
  assert.equal(blockingWords(v.blocking, pol), '2 high or critical vulnerabilities');
  assert.equal(blockingWords([all[0]!, all[1]!], { block_at: 'CRITICAL', fixable_only: true }), '2 critical vulnerabilities with fixes');
  assert.equal(blockingWords([all[2]!], { block_at: 'HIGH', fixable_only: true }), '1 high vulnerability with a fix');
  assert.equal(idsWords([f('1', 'LOW'), f('2', 'LOW'), f('3', 'LOW')], 2), '1, 2 and 1 more');
});

test("a resource's own policy replaces Core's; the ignore lists add up", () => {
  const global = { block_at: 'CRITICAL' as const, fixable_only: true, every_deploy: false, ignore: 'CVE-G' };
  assert.deepEqual(effectivePolicy(global, { scan_policy_own: false, scan_block_severity: 'MEDIUM' }), { ...global, own: false });
  assert.deepEqual(
    effectivePolicy(global, {
      scan_policy_own: true,
      scan_block_severity: 'HIGH',
      scan_fixable_only: false,
      scan_every_deploy: true,
      scan_ignore: 'CVE-R',
    }),
    { block_at: 'HIGH', fixable_only: false, every_deploy: true, ignore: 'CVE-G\nCVE-R', own: true },
  );
});

test('ranking: severity, then a fix, then known exploited; the CSV is ranked and safe in a spreadsheet', () => {
  const r = rankFindings([
    f('CVE-3', 'HIGH'),
    f('CVE-1', 'LOW', '2'),
    f('CVE-2', 'HIGH', '2'),
    f('CVE-4', 'HIGH', undefined, true),
    f('CVE-5', 'CRITICAL'),
  ]);
  assert.deepEqual(
    r.map((x) => x.id),
    ['CVE-5', 'CVE-2', 'CVE-4', 'CVE-3', 'CVE-1'],
  );
  const csv = findingsCsv([{ ...f('CVE-9', 'LOW'), title: '=cmd|"x", y' }, f('CVE-8', 'HIGH', '2', true)]);
  assert.equal(
    csv,
    'severity,id,known_exploited,package,installed,fixed_in,target,title,url\r\nHIGH,CVE-8,yes,p-CVE-8,1,2,,,\r\nLOW,CVE-9,,p-CVE-9,1,,,"\'=cmd|""x"", y",\r\n',
  );
});
