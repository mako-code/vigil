/**
 * Every image from Docker Hub the suite runs, in one place. `npm test` runs this file first (`pretest`): each image the
 * dind (tcp://127.0.0.1:23750) does not have is pulled once; one it has is left alone. The suite itself runs with
 * VIGIL_PULL_POLICY=missing, so a deploy uses the dind's copy and never asks Docker Hub (anonymous pulls are rate
 * limited: a few suites on one address used them up, and deploys failed with "429 Too Many Requests").
 *
 * A test that names a new Hub image adds it here; images.test.ts reads every test file and fails on a Hub image that
 * is neither in IMAGES nor in NAMED_ONLY (named in a test, never pulled: a pure test's data, a stand-in's argument).
 * A test about pulling itself pulls from a registry of its own on the dind (registry:2, `127.0.0.1:<port>/…`), never
 * from Docker Hub, and sets VIGIL_PULL_POLICY=always on the Core or agent it starts.
 *
 *   node packages/core/test/images.ts            pull what the dind lacks (exit 1 when one cannot be pulled)
 *   node packages/core/test/images.ts --check    only say what is missing (exit 1 when any is)
 */
import { DIND } from './dind.ts';
import { execFileSync } from 'node:child_process';

/** The scanner image the agent runs by default (agent/internal/config/config.go ScannerImage), pinned by digest. */
export const SCANNER_IMAGE = 'aquasec/trivy:0.77.0@sha256:6c905f47039ccead7e05e9c452b9a880e02d5a410d7eb6b70fa71fd9f7f54a36';

/** The image the agent runs volume helpers in by default (agent/internal/config/config.go HelperImage), pinned by digest. */
export const HELPER_IMAGE = 'busybox:1.37@sha256:a7dbc319b1438115a207e11930dc4bb3e643dcb3ec0bdd694bb36cd8fad289ec';

/** The Hub images the suite runs, deploys, builds from or scans. */
export const IMAGES: readonly string[] = [
  'busybox:1.37', // most apps
  HELPER_IMAGE, // what volume backups, restores and file edits run in
  'busybox:1.36', // a second image: updates, tags, a newer image under the same tag
  'alpine', // sandboxes that reach a real msb, compose builds' base
  'nginx:alpine', // apps with a web service (mcp, safety-checks)
  'traefik/whoami:v1.11', // a service that answers HTTP
  'registry:2', // the tests' own registries on the dind
  'debian:12-slim', // ScanImage against the real scanner (fleet-engine), Bash for long commands
  SCANNER_IMAGE,
];

/**
 * Hub images a test names but never pulls, and why. images.test.ts accepts these; anything else it finds must be in
 * IMAGES.
 */
export const NAMED_ONLY: Readonly<Record<string, string>> = {
  'node:latest': 'text inside a Dockerfile heredoc (supply-chain), never built',
  'a/b:1': 'image reference parsing (cicd-unit)',
  'nginx:1.30': "a release's image in a page's logic (web app-release), never run",
  'redis:8': "a release's image in a page's logic (web app-release), never run",
  'acme/api:main': "a release's image in a page's logic (web app-release), never run",
  'minio:9000': 'an S3 address without https:// (operator-settings), no image at all',
  'nas:8460': 'an address of Core without http:// (operator-settings), no image at all',
  'x/shop:1': "a file's image in a blueprint that is only read (sync-format)",
  v9: 'an image a person without Write may not choose (ci-bodies-templates-channels), refused before any pull',
  'app:0': "a compose file's images planned for an app deploy (cicd-unit), never run",
  'app:1': "a compose file's images planned for an app deploy (cicd-unit), never run",
  'app:2': "a compose file's images planned for an app deploy (cicd-unit), never run",
  'busybox:1': "a compose file's images planned for an app deploy (cicd-unit), never run",
  'postgres:16': "a compose file's images planned for an app deploy (cicd-unit), never run",
  'postgres:17': "a compose file's images planned for an app deploy (cicd-unit), never run",
  'w:1': "a compose file's images planned for an app deploy (cicd-unit), never run",
  'alpine:3.20': 'image reference parsing (checks-and-sandboxes-attacks)',
  'python:3.12-slim': 'image reference parsing (checks-and-sandboxes-attacks)',
  'python:3.12': 'the stand-in msb (msb.test)',
  'nginx:1': 'a config value, never deployed (deploy.test)',
  'nginx:1.0.0': 'registry address parsing (registry-and-names-unit)',
  'nginx:1.28': 'tag comparison (public-guard-and-bodies-unit)',
  'nginx:1.27': 'tag comparison and compose text (fleet-engine, public-guard-and-bodies-unit)',
  'nginx:1.29': 'tag comparison (follow-tags-unit, ci-bodies-templates-channels)',
  'acme/app:2': 'image reference parsing (public-guard-and-bodies-unit)',
  'app:1.9.0': 'tag comparison (follow-tags-unit)',
  'app:1.10.0': 'tag comparison (follow-tags-unit)',
  'g1-saved:1': 'a saved config value (follow-tags-unit)',
  'shop-api:latest': "an alert's words (alert-words)",
  'whoami:v1.10': 'tag comparison (ci-bodies-templates-channels)',
  'redis:7.4': 'a Komodo deployment the importer reads, never run (fake-komodo)',
  'ghost:5': "a Komodo stack's file the importer reads, never run (fake-komodo)",
  'portainer/portainer-ce:2.45.4': "Portainer's own container, which the importer leaves out, never run (fake-portainer)",
  'whoami:v1.11': 'tag comparison (ci-bodies-templates-channels)',
  'traefik/whoami': "a template's text (git-search-and-not-found)",
  i: 'a stand-in image name (agent fleet-engine)',
  x: 'a stand-in image name (fleet, follow-tags-unit, core-platform)',
  v1: 'a tag in a CI body (ci-body-apps)',
  v2: 'a tag in a CI body (ci-body-apps, ci-bodies-templates-channels)',
  v4: 'a tag (ci-bodies-templates-channels)',
  v5: 'a tag (ci-bodies-templates-channels)',
};

const docker = (...a: string[]) =>
  execFileSync('docker', ['-H', DIND, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 600_000 });

/** Whether the dind has the image (by name, or by digest for a pinned one). */
const has = (image: string): boolean => {
  try {
    docker('image', 'inspect', '--format', '{{.Id}}', image);
    return true;
  } catch {
    return false;
  }
};

/** Pull the image into the dind unless it is there already; true when it is there after. */
export const ensure = (image: string): boolean => {
  if (has(image)) return true;
  try {
    docker('pull', image);
    return true;
  } catch (e) {
    process.stderr.write(
      `could not pull ${image}: ${String((e as { stderr?: string }).stderr ?? (e as Error).message)
        .trim()
        .split('\n')
        .pop()}\n`,
    );
    return false;
  }
};

if (import.meta.main) {
  const check = process.argv.includes('--check');
  try {
    docker('version', '--format', '{{.Server.Version}}');
  } catch {
    console.error(`images: no Docker answers at ${DIND} (start the dind as CLAUDE.md › Running says)`);
    process.exit(1);
  }
  const missing = IMAGES.filter((i) => !has(i));
  if (check) {
    console.log(
      missing.length ? `images: the dind lacks ${missing.join(', ')}` : `images: the dind has all ${IMAGES.length} of the suite's images`,
    );
    process.exit(missing.length ? 1 : 0);
  }
  const failed = missing.filter((i) => !ensure(i));
  console.log(
    `images: ${IMAGES.length} the suite runs; ${IMAGES.length - missing.length} already in the dind, ${missing.length - failed.length} pulled${failed.length ? `, ${failed.length} could not be pulled (${failed.join(', ')})` : ''}`,
  );
  process.exit(failed.length ? 1 : 0);
}
