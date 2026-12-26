/**
 * images.ts lists every Docker Hub image the suite runs: this reads every test file and fails on a Hub image it names
 * that is neither in IMAGES (made sure of before the suite) nor in NAMED_ONLY (named, never pulled). So a test that
 * starts deploying a new image cannot slip it past the list, and the suite never reaches Docker Hub for it.
 * No Docker needed.
 *
 *   node --test packages/core/test/images.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { join } from 'node:path';
import { HELPER_IMAGE, IMAGES, NAMED_ONLY, SCANNER_IMAGE } from './images.ts';

const ROOT = join(import.meta.dirname, '../../..');
const DIRS = ['packages/shared/test', 'packages/core/test', 'packages/web/test', 'packages/cli/test', 'packages/client/test'];

// an image reference: [namespace/]name[:tag]
const REF = String.raw`([a-z0-9][a-z0-9._-]*(?:/[a-z0-9][a-z0-9._-]*)?(?::[A-Za-z0-9][A-Za-z0-9._-]*)?)`;
const END = String.raw`(?![A-Za-z0-9.$\{/:@-])`;
const FORMS = {
  /** image: 'x' / Image: "x" / image = `x` (an object, a spec, compose text in a string) */
  quoted: new RegExp(String.raw`\b[Ii]mage['"]?\s*[:=]\s*['"\x60]` + REF + END, 'g'),
  /** image: x:tag inside compose text */
  bare: new RegExp(String.raw`\b[Ii]mage['"]?:[ \t]+` + REF + END, 'g'),
  /** FROM x in a Dockerfile written in a string (a line of its own: never SQL's FROM) */
  from: new RegExp(String.raw`(?:['"\x60]|\\n)FROM[ \t]+` + REF + String.raw`(?=\\n|\\\\n|['"\x60])`, 'g'),
  /** any string that is a tagged reference ('busybox:1.37' passed to docker run, pull, tag …) */
  literal: new RegExp(String.raw`['"\x60]` + REF + String.raw`['"\x60]`, 'g'),
};
const TAG = /^[a-z0-9._/-]+:(\d[\w.-]*|v\d[\w.-]*|latest|stable|alpine|[\w.]*-(alpine|slim))$/;

/** Whether a reference is on Docker Hub: no registry host first (a dot, a port or localhost), not Node's or a digest. */
const onHub = (ref: string): boolean => {
  const [repo] = ref.split(':');
  const first = repo.split('/')[0];
  if (first.includes('.') || first === 'localhost') return false;
  if (repo === 'node' && isBuiltin(ref)) return false;
  if (/^(sha256|rsa|vault|https?)$/.test(repo)) return false;
  if (/^[\d-]+$/.test(repo)) return false; // a port mapping
  return true;
};

/** The Hub image references a source names, in the forms a test deploys, builds from or pulls them. */
function hubImagesIn(src: string): string[] {
  const out = new Set<string>();
  for (const m of src.matchAll(FORMS.quoted)) out.add(m[1]);
  for (const m of src.matchAll(FORMS.bare)) if (m[1].includes(':')) out.add(m[1]);
  for (const m of src.matchAll(FORMS.from)) out.add(m[1]);
  for (const m of src.matchAll(FORMS.literal)) if (TAG.test(m[1])) out.add(m[1]);
  return [...out].filter(onHub);
}

test('hubImagesIn finds the forms tests use, and leaves registries of their own, ports and Node modules out', () => {
  const src = [
    `const c = 'services:\\n  web:\\n    image: traefik/whoami:v1.11\\n';`,
    `{ image: 'busybox:1.37', name: 'x' }`,
    `docker('run', '-d', 'registry:2'); docker('pull', 'debian:12-slim'); docker('run', 'node:22-bookworm-slim');`,
    `const df = 'FROM busybox:1.36\\nRUN true';`,
    `{ image: '127.0.0.1:5999/sx4/app:1' }, { image: 'localhost:5000/app:2' }, 'ghcr.io/acme/app:2.0'`,
    `import { serialize } from 'node:v8'; const p = '8080:80'; db.prepare('SELECT * FROM users WHERE id = ?')`,
  ].join('\n');
  assert.deepEqual(hubImagesIn(src).sort(), [
    'busybox:1.36',
    'busybox:1.37',
    'debian:12-slim',
    'node:22-bookworm-slim',
    'registry:2',
    'traefik/whoami:v1.11',
  ]);
});

test('every Docker Hub image a test names is in images.ts (IMAGES, made sure of before the suite, or NAMED_ONLY)', () => {
  const listed = new Set([...IMAGES, ...Object.keys(NAMED_ONLY), SCANNER_IMAGE.split('@')[0]]);
  const unlisted = new Map<string, string[]>();
  for (const dir of DIRS) {
    for (const f of readdirSync(join(ROOT, dir))) {
      if (!f.endsWith('.ts') || f === 'images.ts' || f === 'images.test.ts') continue;
      for (const ref of hubImagesIn(readFileSync(join(ROOT, dir, f), 'utf8'))) {
        if (!listed.has(ref)) unlisted.set(ref, [...(unlisted.get(ref) ?? []), `${dir}/${f}`]);
      }
    }
  }
  assert.deepEqual(
    Object.fromEntries(unlisted),
    {},
    'a test names a Docker Hub image packages/core/test/images.ts does not list: add it to IMAGES (the suite runs it; it is pulled into the dind before the suite) or to NAMED_ONLY (named, never pulled, with why)',
  );
});

test('the lists do not overlap, and NAMED_ONLY says why each is there', () => {
  for (const i of IMAGES) assert.ok(!(i in NAMED_ONLY), `${i} is in both lists`);
  for (const [i, why] of Object.entries(NAMED_ONLY)) assert.ok(why.trim().length > 3, `${i} has no reason`);
  assert.equal(new Set(IMAGES).size, IMAGES.length, 'IMAGES has a duplicate');
});

test("the pinned images here are the agent's own defaults, so the suite never pulls what the agent asks for", () => {
  const config = readFileSync(join(ROOT, 'agent/internal/config/config.go'), 'utf8');
  const byDefault = (env: string) => new RegExp(String.raw`orNonEmpty\("${env}", "([^"]+)"\)`).exec(config)?.[1];
  assert.equal(byDefault('HELPER_IMAGE'), HELPER_IMAGE);
  assert.equal(byDefault('SCANNER_IMAGE'), SCANNER_IMAGE);
  for (const i of [HELPER_IMAGE, SCANNER_IMAGE]) assert.match(i, /@sha256:[0-9a-f]{64}$/, `${i} is not pinned by digest`);
});
