/** CI/CD's pure parts: where a CI's images go in an app, the release a rollback goes back to, what a promotion hands on. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  compareGitTags,
  composeImageAt,
  envValue,
  planAppImages,
  previousRelease,
  promotionOf,
  refLine,
  setEnvValue,
} from '../src/index.ts';

const ui = (compose: string, environment = '') => ({ ui: true, files: [{ path: 'compose.yaml', contents: compose }], environment });
const git = (compose: string, environment = '') => ({ ui: false, files: [{ path: 'compose.yaml', contents: compose }], environment });

test("planAppImages: a literal line in the app's own compose text, comments and quotes kept", () => {
  const c = 'services:\n  web:\n    # the site\n    image: "ghcr.io/acme/web:1.4"\n  db:\n    image: postgres:16\n';
  const p = planAppImages({ ...ui(c), images: { web: 'sha256:' + 'a'.repeat(64) } });
  assert.deepEqual(p.problems, []);
  assert.equal(
    p.compose,
    `services:\n  web:\n    # the site\n    image: "ghcr.io/acme/web@sha256:${'a'.repeat(64)}"\n  db:\n    image: postgres:16\n`,
  );
  assert.deepEqual(p.changes, [
    { service: 'web', from: 'ghcr.io/acme/web:1.4', to: `ghcr.io/acme/web@sha256:${'a'.repeat(64)}`, where: 'compose' },
  ]);
  // a whole reference of the same repository, as Docker reads it (docker.io/library/…)
  assert.deepEqual(planAppImages({ ...ui(c), images: { db: 'docker.io/library/postgres:17' } }).changes[0]?.to, 'postgres:17');
});

test('planAppImages: never another repository, never a service that is not there', () => {
  const c = 'services:\n  web:\n    image: ghcr.io/acme/web:1.4\n';
  for (const bad of ['ghcr.io/evil/web:1.4', 'ghcr.io/acme/web-other:1', 'evil.example/acme/web:1.4', '1.4 --privileged']) {
    const p = planAppImages({ ...ui(c), images: { web: bad } });
    assert.equal(p.changes.length, 0, bad);
    assert.equal(p.problems.length, 1, bad);
    assert.equal(p.compose, c, 'nothing written');
  }
  assert.match(planAppImages({ ...ui(c), images: { api: '1.0' } }).problems[0]!.why, /api has no image line/);
});

test('planAppImages: a tag variable takes a tag; a whole-image variable a digest too; a git file is never rewritten', () => {
  const tagged = 'services:\n  web:\n    image: ghcr.io/acme/web:${WEB_TAG}\n';
  let p = planAppImages({ ...git(tagged, 'WEB_TAG=1.4 # pinned\nOTHER=x\n'), images: { web: 'ghcr.io/acme/web:1.5' } });
  assert.deepEqual(p.problems, []);
  assert.equal(p.environment, 'WEB_TAG=1.5 # pinned\nOTHER=x\n');
  assert.equal(p.compose, undefined, "a git app's compose is not written");
  // not set yet: added
  assert.equal(planAppImages({ ...git(tagged, 'OTHER=x'), images: { web: '1.5' } }).environment, 'OTHER=x\nWEB_TAG=1.5\n');
  // a digest does not fit a tag variable
  assert.match(
    planAppImages({ ...git(tagged, 'WEB_TAG=1.4'), images: { web: 'sha256:' + 'b'.repeat(64) } }).problems[0]!.why,
    /holds only a tag/,
  );
  const whole = 'services:\n  web:\n    image: ${WEB_IMAGE}\n';
  p = planAppImages({ ...git(whole, 'WEB_IMAGE=ghcr.io/acme/web:1.4\n'), images: { web: 'sha256:' + 'c'.repeat(64) } });
  assert.equal(envValue(p.environment, 'WEB_IMAGE'), `ghcr.io/acme/web@sha256:${'c'.repeat(64)}`);
  // its repository comes from its value: unset, it cannot be checked, so it is refused
  assert.match(
    planAppImages({ ...git(whole), images: { web: 'ghcr.io/acme/web:1.5' } }).problems[0]!.why,
    /set WEB_IMAGE in the app's environment first/,
  );
  assert.match(
    planAppImages({ ...git(whole, 'WEB_IMAGE=ghcr.io/acme/web:1.4'), images: { web: 'ghcr.io/evil/web:1.5' } }).problems[0]!.why,
    /is not the image the service web runs/,
  );
  // a literal line in a git file: refused, with how to write it instead
  assert.match(
    planAppImages({ ...git('services:\n  web:\n    image: ghcr.io/acme/web:1.4\n'), images: { web: '1.5' } }).problems[0]!.why,
    /Vigil does not rewrite: write it there as ghcr\.io\/acme\/web:\$\{WEB_TAG\}/,
  );
});

test('setEnvValue: one line changed, none added, two refused; secrets in a value are never rewritten blindly', () => {
  assert.deepEqual(setEnvValue('A=1\nB="2"\n', 'B', '3'), { text: 'A=1\nB="3"\n' });
  assert.deepEqual(setEnvValue('A=1', 'B', '3'), { text: 'A=1\nB=3\n' });
  assert.match(setEnvValue('B=1\nB=2\n', 'B', '3').why!, /more than once/);
  assert.match(setEnvValue('B=1 2\n', 'B', '3').why!, /form Vigil does not change/);
  assert.match(setEnvValue('', 'B', 'x\ny').why!, /cannot be set/);
  // the variable a whole image is read from must not carry a secret's placeholder into a check
  assert.match(
    planAppImages({ ...git('services:\n  web:\n    image: ${IMG}\n', 'IMG=${{ secrets.REGISTRY }}/web:1\n'), images: { web: '2' } })
      .problems[0]!.why,
    /variable/,
  );
});

test('previousRelease: the newest success before the current one that ran something else', () => {
  const h = [
    { id: 'c2', ts: 5, image: 'app:2' },
    { id: 'c1', ts: 4, image: 'app:2' },
    { id: 'b', ts: 3, image: 'app:1' },
    { id: 'a', ts: 2, image: 'app:0' },
  ];
  assert.equal(previousRelease(h)?.id, 'b');
  assert.equal(previousRelease([h[0]!]), undefined);
  assert.equal(previousRelease([]), undefined);
  const apps = [
    { id: 's3', ts: 3, commit: 'bbb', files: [{ path: 'compose.yaml', contents: 'x' }], environment: 'A=1' },
    { id: 's2', ts: 2, commit: 'bbb', files: [{ path: 'compose.yaml', contents: 'x' }], environment: 'A=0' },
  ];
  assert.equal(previousRelease(apps)?.id, 's2', 'another environment is another release');
});

test('promotionOf: an image app by its digest, an app by its commit and CI images', () => {
  assert.deepEqual(promotionOf({ id: 'x', ts: 1, image: 'ghcr.io/acme/api:1.4', digest: 'sha256:' + 'd'.repeat(64) }), {
    image: `ghcr.io/acme/api@sha256:${'d'.repeat(64)}`,
  });
  assert.deepEqual(promotionOf({ id: 'x', ts: 1, image: 'localhost:5000/api:1.4' }), { image: 'localhost:5000/api:1.4' });
  assert.deepEqual(
    promotionOf({ id: 'x', ts: 1, image: 'localhost:5000/api@sha256:' + 'e'.repeat(64), digest: 'sha256:' + 'e'.repeat(64) }),
    { image: `localhost:5000/api@sha256:${'e'.repeat(64)}` },
  );
  assert.deepEqual(promotionOf({ id: 'x', ts: 1, commit: 'abc1234', images: { web: 'w:1' } }), {
    commit: 'abc1234',
    images: { web: 'w:1' },
  });
  assert.equal(promotionOf(undefined), undefined);
});

test('refLine: an exact commit is said once, short', () => {
  assert.equal(refLine({ kind: 'commit', name: 'a'.repeat(40) }, 'a'.repeat(40)), 'aaaaaaa');
  assert.equal(refLine({ kind: 'tag', name: 'v1' }, 'b'.repeat(40)), 'v1 · bbbbbbb');
});

test('git tags in the order they were released: a release after its pre-releases, numbers as numbers, names of their own', () => {
  const sorted = (...xs: string[]) => [...xs].sort(compareGitTags);
  assert.deepEqual(sorted('v1.10.0', 'v1.9.0', 'v1.10.0-rc.1', 'v1.10.0-beta.2'), ['v1.9.0', 'v1.10.0-beta.2', 'v1.10.0-rc.1', 'v1.10.0']);
  assert.deepEqual(sorted('api/v1.2.0', 'api/v1.2.0-rc1', 'api/v1.10.0'), ['api/v1.2.0-rc1', 'api/v1.2.0', 'api/v1.10.0']);
  assert.deepEqual(sorted('build-10', 'build-9'), ['build-9', 'build-10']);
});

test('a tag or a whole image in a variable with a default is set in the environment', () => {
  const plan = (image: string, environment: string, given: string) =>
    planAppImages({
      ui: false,
      files: [{ path: 'compose.yaml', contents: `services:\n  web:\n    image: ${image}\n` }],
      environment,
      images: { web: given },
    });
  const tag = plan('ghcr.io/acme/web:${WEB_TAG:-main}', '', 'ghcr.io/acme/web:pr-123');
  assert.deepEqual(tag.problems, []);
  assert.equal(tag.environment, 'WEB_TAG=pr-123\n');
  assert.equal(tag.changes[0]!.from, 'ghcr.io/acme/web:main');
  assert.equal(plan('ghcr.io/acme/web:${WEB_TAG-main}', 'WEB_TAG=1\n', '2').environment, 'WEB_TAG=2\n');
  assert.equal(plan('${IMG:-ghcr.io/acme/web:1}', '', '2').environment, 'IMG=ghcr.io/acme/web:2\n');
  assert.equal(plan('${IMG:-ghcr.io/acme/web:1}', '', 'evil.example/x:2').problems.length, 1);
  assert.equal(plan('ghcr.io/acme/${NAME}:${TAG:-1}', '', '2').problems.length, 1, 'only the tag may be a variable');
  assert.deepEqual(composeImageAt('services:\n  web:\n    image: a/b:${T:-1}\n', 'web'), { kind: 'variable', name: 'T', repo: 'a/b' });
});

test('previousRelease: the same files under a tag that moved are another release; an entry from before images were kept is not', () => {
  const ran = (id: string) => ({ web: { image: 'a/b:1', id } });
  const files = [{ path: 'compose.yaml', contents: 'x' }];
  const h = [
    { id: 'c', ts: 3, files, ran: ran('sha256:2') },
    { id: 'b', ts: 2, files, ran: ran('sha256:2') },
    { id: 'old', ts: 1.5, files },
    { id: 'a', ts: 1, files, ran: ran('sha256:1') },
  ];
  assert.equal(previousRelease(h)?.id, 'a');
});
