---
title: Contribution guide
---

# Contribution guide

Vigil is one repository: Core, the agent, the web app, the CLI, a client library and these docs. This page is for people changing Vigil itself: how to set up, check and send a change, and how a release is made. The repository's `CLAUDE.md` holds every convention in full (it is written for coding agents, and reads as well for people); this page and `CONTRIBUTING.md` at the repository's root never contradict it.

## Before you start

- **A bug**: open an issue with the bug template: what you did, what you expected, what happened, and Vigil's version (**Settings › Core**, or `GET /health`).
- **A feature**: open an issue first and say what you want to do with Vigil, not only the feature. A change that adds a setting or a page is easier to agree on before it is written.
- **A vulnerability**: never in an issue. Report it privately, as `SECURITY.md` in the repository says.

## The layout

| Path | What |
|---|---|
| `packages/shared` | the contract: config schemas (`resources.ts`), entities, the Core↔agent protocol, schedules, every execution's meta |
| `packages/core` | Core: the database, auth, permissions, runs and Activity, the API registry, the HTTP and WebSocket server; features in `src/modules` |
| `packages/web` | the web app: React, Vite and Tailwind on Etro's components (`docs/DESIGN_SYSTEM.md` in the repository is its system) |
| `agent/` | the agent, in Go (`cmd/vigil-agent`): Docker, compose, git, builds, swarm, terminals, host stats, sandboxes; the same binary is Core's own agent. `npm run agent:go` builds it, `cd agent && go test ./...` |
| `packages/cli` | the `vigil` CLI |
| `packages/client` | `@vigil/client`, the TypeScript API client and the response decoder used by the CLI and web app |
| `docs/site` | these docs |
| `e2e/` | browser tests and screenshot scripts (a fresh Core has no open sign-up: the seeds claim its admin through `e2e/first-admin.mjs`, so start Core with `VIGIL_INIT_ADMIN_USERNAME`/`VIGIL_INIT_ADMIN_PASSWORD` or give the seed `VIGIL_DATA_DIR`) |

## Running it

You need Node 26 or later, Go (the version in `agent/go.mod`), git and Docker. After `npm ci`, build the agent Core starts for its own host with `npm run agent:go`.

Tests and development use a Docker of their own, never the host's containers:

```sh
docker run -d --privileged --name vigil-dev-dind -p 127.0.0.1:23750:2375 \
  -e DOCKER_TLS_CERTDIR= docker:29-dind --tls=false

DOCKER_HOST=tcp://127.0.0.1:23750 VIGIL_DATA_DIR=/tmp/vigil-dev VIGIL_PORT=8460 VIGIL_BIND=127.0.0.1 \
  VIGIL_INIT_ADMIN_USERNAME=admin VIGIL_INIT_ADMIN_PASSWORD=vigil-admin-pw node packages/core/src/main.ts

cd packages/web && npx vite     # the web app on :5480, the API proxied to Core on :8460
npm run docs:dev                # these docs on :5490
```

`VIGIL_INIT_ADMIN_*` makes the first admin with that password (the browser checks and seeds sign in as `admin` / `vigil-admin-pw`); without them Core writes a random password to `initial-admin-password` in its data folder.

TypeScript runs natively in Node 26: use only erasable syntax (no enums, no parameter properties, no namespaces), and import with `.ts` extensions.

The web app's components are Etro's items, held as source in `packages/web/src/etro/` and installed by `node scripts/etro.mjs` from Etro's public registry (`packages/web/etro.json` lists the items and Etro's version). They are under the Etro Attribution License 1.0 (`packages/web/src/etro/LICENSE`), not MIT: never edit them by hand, and keep the "Built with Etro" credit Vigil shows. `docs/DESIGN_SYSTEM.md` says how to add one and how to build and check a page: tokens only, one filled button per view, motion with a Reduce-motion form.

Use a disposable daemon for the suite. Tests create and remove containers, start Swarm and prune unused
images. Set `VIGIL_TEST_DOCKER_HOST` for `npm test` or `VIGIL_CI_DIND` for `npm run ci -- --job suite`
if your test daemon listens somewhere other than `tcp://127.0.0.1:23750`.

One test leaves Swarm, controls every container and prunes unused resources. CI gives it a separate
empty daemon. Local runs skip it unless you provide one. Wait for both daemons to start before testing.

```sh
docker run --rm -d --privileged --name vigil-empty-dind -p 127.0.0.1:23751:2375 \
  -e DOCKER_TLS_CERTDIR= docker:29-dind --tls=false --label vigil.test=disposable
VIGIL_TEST_EMPTY_DOCKER_HOST=tcp://127.0.0.1:23751 npm test
docker stop vigil-empty-dind
```

Every word the app shows is a message, in English and German: `t('area.key')` from the web app's `i18n`, with the English in `packages/web/src/i18n/en/<area>.ts` and the German in `de/<area>.ts`, in the same change. `docs/i18n/GLOSSARY.de.md` says which words stay English.

## Checks

```sh
npm run format                   # Prettier lays out the code; CI fails on code it would change (npm run format:check)
npm run typecheck                # every package, including unused locals and parameters in Vigil
npm run agent:go                 # the Go agent → agent/bin/vigil-agent (npm test builds it first; cd agent && go test ./...)
npm test                         # shared, Core, client, web and CLI tests with the sandboxed Docker above
node scripts/features.mjs        # every registered call is in docs/FEATURES.md
npm run test:api                 # run the suite and record HTTP coverage by call
node scripts/i18n-check.mjs      # every word on screen a message, in English and German
node scripts/supply-chain.mjs    # everything from outside pinned, new dependencies in docs/DEPENDENCIES.md
npm run lint:motion
npm run lint:css                 # no CSS rule for a class no code names
npm run lint:exports             # unused exports and files, missing imports and undeclared packages (Knip)
npm run docs:check               # these docs agree with the code
npm run ci                       # all of the above and the images, as CI runs them (below)
```

Keep local settings, databases, signing files and test reports out of commits: `npm run release -- --check-files` lists tracked paths that match the repository's `.gitignore`. Review the staged diff for anything private too.

The sandboxed Docker is shared by everything on your machine that tests against it, and a full `npm test` makes networks on it. Before a full run, look at `docker -H tcp://127.0.0.1:23750 network ls` and remove only the networks your own tests or apps made (by their project's prefix); `node scripts/dind-networks.mjs` says how many there are. On a busy machine a few tests can fail and then pass alone: the ones with a time bound (a plan that must finish within a second, a half-open agent shown unreachable within three ping intervals, readings that must keep growing) and the ones that wait for an auto update or a sandbox's state. Run a failed test again by itself before looking for a fault in it.

### Browser checks

The browser checks run by hand, in Chromium and WebKit; `e2e/README.md` in the repository lists every script and what it checks.

```sh
npm run test:browser             # interactions in both engines, one-time sharing, Tailscale setup, typed work is kept, the installed app
npm run test:routes              # every route and tab in both themes, on a temporary Core
npm run test:docs                # the built docs at phone and tablet widths
```

For a change to a page, also look at it in English and German, light and dark, at 390, 1440 and 1920 pixels wide (`node e2e/look.mjs`), with no console error.

### Check API coverage

`npm run test:api` runs the full suite and records HTTP response codes from each temporary Core.
The Core upgrade test records them from its client because Core runs inside a release container.
After a successful run, `.reports/api/coverage.json` lists the test files and response codes for each
registered call. The test clients check parsed JSON responses against OpenAPI in memory. The companion
`.reports/api/contracts.json` lists the operations checked, any missing results and additional replies by
status. Both reports omit headers, parameters and response bodies.

When adding a result field, declare it on the type that produces the record. The test checks for
undocumented fields, even when an older client would ignore them. Use a map for data whose keys a user
chooses and an index signature for extra fields supplied by another system, such as a Docker engine.

Use `npm run test:api -- --write` to refresh the first three tables in `docs/FEATURES.md`.
For a full report, set up both the [second Docker daemon](#running-it) and a [local release](#test-a-local-upgrade).
Without the release fixtures, the report covers the tests that ran. When you select a release with
`VIGIL_TEST_RELEASE_VERSION`, the command fails if any registered operation lacks a successful HTTP
response or a matching result. A mismatch fails either run.

Core derives most response types from the read and write handlers. Declare a result in
`packages/core/src/openapi-results.ts` for dynamic handlers or when the public JSON shape differs
from the internal type. After changing a call, run `npm run api:calls`, `npm run docs:gen` and
`npm run typecheck`. Commit the generated files with the handler and its test.

An HTTP 202 can mean the operation is waiting for approval. A 200 on an execution means Core returned
a run. Check the test's assertions to see what happened when the run finished. Calls made directly
inside Core or through a separate browser test are outside this report.

## Running CI locally

CI runs on GitHub for pull requests and pushes to `main` (`.github/workflows/ci.yml`). `npm run ci` runs the workflow locally before you push. It marks the Cosign installer and native AMD64 and ARM64 install and upgrade checks as skipped. These require a disposable GitHub runner because the shipped Compose file uses the host Docker socket and `/var/lib/vigil`. It needs Node 26 and the sandboxed Docker from [Running it](#running-it) answering on `tcp://127.0.0.1:23750`; it never starts, stops or restarts that Docker.

```sh
npm run ci                          # every job on the commit you have checked out (HEAD)
npm run ci -- --job checks          # one job: checks, suite, go or images (repeat the flag for two)
npm run ci -- --ref origin/main     # another commit: a branch, a tag or a hash
npm run ci -- --check               # only check that the runner knows every step of ci.yml
npm run ci -- --keep                # leave the checkout in place afterwards
```

The commit is checked out into a fresh temporary git worktree, so edits you have not committed never change the result. `npm ci` runs there once, and the worktree is removed at the end. The four jobs:

| Job | What runs |
|---|---|
| `checks` | type checks of every package, `scripts/features.mjs`, the deploy Action's CLI against `packages/cli`, the runner's own check, `scripts/supply-chain.mjs`, `npm audit`, the motion lint, the unused CSS and export checks, `scripts/i18n-check.mjs`, the web build and its download budget, `docs:check` and `docs:build` |
| `suite` | the sandboxed Docker's networks counted (`scripts/dind-networks.mjs`), the suite's images put in it, then `npm test` against it (its log is shown when the suite fails) |
| `go` | the Go agent: `go mod verify`, `go vet`, `go test`, staticcheck, govulncheck, and builds for Linux (amd64, arm64) and macOS |
| `images` | Core's, the agent's and the CLI's images built in the sandboxed Docker, then Core and the agent started there until healthy, Core's app and docs fetched; the containers (`lci-core-<sha>`, `lci-agent-<sha>`, Core on the Docker's port 9380, or `VIGIL_CI_PORT`) and images are removed afterwards |

Each finished step prints one line. The report goes to `.reports/ci/<short sha>.md` (not committed): every step with its command, result and duration, and the end of its output when it failed; the full output of every step stays in the log directory the report names. The command exits with 1 when a step failed, and with 2 when `ci.yml` has a step the runner does not know (or the other way round): change the step table in `scripts/ci-local.mjs` together with `ci.yml`.

### The suite and Docker Hub

The suite never pulls from Docker Hub while it runs: anonymous pulls are rate limited (a few runs from one address use them up, and deploys fail with "429 Too Many Requests"). Every Hub image it runs is listed in `packages/core/test/images.ts`; `npm test` first pulls into the sandboxed Docker each one it lacks (once, `pretest`), then runs with `VIGIL_PULL_POLICY=missing`, so a deploy uses the copy that is there. `node packages/core/test/images.ts --check` says what is missing. A test that names a new Hub image adds it to that list (`images.test.ts` fails otherwise); a test about pulling pulls from a registry of its own in the sandboxed Docker.

Before `npm test` the suite job counts the sandboxed Docker's networks besides its own and stops when there are more than 25 (`VIGIL_DIND_NETWORKS_MAX`), naming their prefixes: networks left behind use up its address pools, and tests would otherwise fail deep into the run with "all predefined address pools have been fully subnetted". It never removes a network; whoever made them removes their own (`docker -H tcp://127.0.0.1:23750 network ls --filter name=<prefix>`).

::: tip
The images job fetches Core from the sandboxed Docker's own address. It finds that address from the host's Docker; where that is not possible, set `VIGIL_CI_DIND_ADDR` to an address the published port answers on.
:::

## Releasing

Run `npm run release -- --check-files` to check the Git index before you prepare a release. The command lists tracked files that match the repository's `.gitignore` rules, even if someone added them by force. CI, the release command, and the tag workflow run the same check. It checks paths only. Review the content and any Git history you plan to publish separately.

Run `npm run release -- 1.0.1 --dry-run` to preview a version change. An unknown option or a second version stops the command before it changes files.

`npm run release -- 1.0.1` sets the version everywhere, also in the commands the docs, `README.md` and `compose.yaml` give to copy (a pre-release leaves those at the last release), commits and tags it; pushing the tag runs the Release workflow (`.github/workflows/release.yml`), which publishes the images to GHCR and makes the GitHub release. It signs the images, the CLI file and the agent's files with the project's key (`cosign.pub` is its public half).

Before anything is published, separate Linux runners build Core from the tag on native AMD64 and ARM64 hardware. Each runner starts Core with the shipped `compose.yaml` and checks a clean install, then creates accounts on the latest stable GitHub release and upgrades that installation to the candidate. The runner verifies the previous image’s signature and runs it by digest. Both paths check sign-in, the embedded agent through terminal commands, the web app and the docs. The upgrade must preserve the rotated admin password and both account IDs.

If the baseline cannot be verified or either path fails, the image and GitHub release jobs stay blocked. Check the **Native amd64 install and upgrade** and **Native arm64 install and upgrade** jobs in the release run. Before merge, **Images build and start** requires the same checks to pass on both architectures. The publication job builds the multi-platform images separately, so still verify the published digests after release.

A release is protected three ways. The publishing workflow refuses a private repository and checks the release environment before signing.

- **The tag must be on `main`.** The workflow's first job refuses a tag on any other commit, before anything is built: push `main` first, then the tag.
- **The key belongs to the environment `release`.** The two jobs that sign run in that GitHub environment. Keep `COSIGN_PRIVATE_KEY` and `COSIGN_PASSWORD` as secrets of the environment (**Settings › Environments › release**), not of the repository, and give the environment **Required reviewers**: a tag then signs nothing until a reviewer approves the run. Set **Deployment branches and tags** to the tags `v*`.
- **Who may make a tag.** Add a tag ruleset for `v*` (**Settings › Rules › Rulesets**) that only maintainers may create. Enable the ruleset and verify its bypass list before pushing a tag.

After a release, check that all three packages are public. From a machine signed out of GHCR, pull each published image by version and run the [quick start](../start/installation). Verify the signatures before announcing the release.

`node scripts/supply-chain.mjs` (a CI step) fails when a workflow names a stored secret in a job without an environment, when a workflow a tag starts does not check the tagged commit is on the default branch, and when a release's files are not signed.

To make the same images on your own machine, without publishing anything:

```sh
npm run release:local -- 1.0.1-local            # build, push to a local registry, sign, verify
npm run release:local -- 1.0.1-local --dry-run  # only build all three images for both platforms
npm run release:local -- 1.0.1 --registry host  # to this machine's own Docker and registry, for a Vigil here to upgrade from
```

It builds `vigil-core`, `vigil-agent` and `vigil-cli` for linux/amd64 and linux/arm64 with an SBOM and provenance, tags them as a release would be, pushes them to a local registry (`lci-release-registry`, started in the sandboxed Docker on its port 9389, or `VIGIL_RELEASE_REGISTRY_PORT`), signs them with cosign, and checks every signature with the repository's `cosign.pub`, or with your own key's public half when `VIGIL_COSIGN_PUB` names it:

```sh
cosign verify --key cosign.pub --insecure-ignore-tlog=true --allow-http-registry <registry>/vigil-core@<digest>
```

It never pushes to GHCR, never makes a git tag and never changes a version in the repository. The key is read from `~/.vigil-release/cosign/cosign.key` and `cosign.password` (the folder readable only by you, the files mode 600), or from `VIGIL_COSIGN_DIR`, or `VIGIL_COSIGN_KEY` and `VIGIL_COSIGN_PASSWORD_FILE`. Use a key of your own (`cosign generate-key-pair`) for trials: [A private release channel](/operations/private-release-channel) shows how. The report, with the digests, platforms, attestations and the verify output, goes to `.reports/release/<version>.md`.

### Test a local upgrade

Keep the sandboxed registry running after `npm run release:local`. Use the same version and public key for the tests.
For example, after building `1.0.1-local` with your own key, run the following command.

```sh
VIGIL_TEST_RELEASE_VERSION=1.0.1-local VIGIL_COSIGN_PUB=/path/to/cosign.pub npm test
```

The test harness pulls Core and agent images from the local registry inside the sandbox. It checks the selected
tag's signatures and exercises upgrades and rollbacks on disposable containers. Omit `VIGIL_COSIGN_PUB` to use
the repository's public key. If the requested image or registry is missing, the check fails. Without a requested
version or a local fixture, the test summary counts each skipped upgrade test. The same variables work with
`npm run test:api` and `npm run ci -- --job suite`.

To remove the default sandbox registry after testing, run the commands below. Removing the volume deletes every local release stored in that registry.

```sh
docker -H tcp://127.0.0.1:23750 rm -f lci-release-registry
docker -H tcp://127.0.0.1:23750 volume rm lci-release-registry-data
```

### Use the host registry

With `--registry host`, the images are built by your own Docker instead (its current context) and pushed to `vigil-registry` on `localhost:5000`, which `npm run registry:local -- start` makes and `release:local` starts when it isn't running. That registry stays, and a Vigil on the same machine can read it as its release channel: see [A private release channel](/operations/private-release-channel). `--platforms linux/arm64` builds one platform only.

## Adding an API call

Register a handler with `read(name, fn)`, `write(name, fn)` or `execute(name, fn)` from `api.ts`. A name, once released, changes only in a major release ([Compatibility](/reference/compatibility)).

1. Add the handler to the module’s `registerX()` function. Give it typed parameters, a typed or inferred result and a `summary` for the reference. For dynamic handlers, add a result in `packages/core/src/openapi-results.ts`.
2. Keep registration offline. The docs, language checks and route inventory all load the registry. Start any recurring work from `startModuleJobs()` in `packages/core/src/modules/index.ts`.
3. Give writes and executions an Activity label. Run `node scripts/i18n/ops.mjs`, review the English text and add the German label in `packages/web/src/i18n/de/op.ts`.
4. Run `npm run api:calls` and `npm run docs:gen` to update the clients and reference. Add a test that calls Core over HTTP and checks the result.
5. Update `docs/FEATURES.md` and run `npm run test:api -- --write` to verify the response and record the covering test.

## The docs change with the code

Every change a person could notice updates these docs in the same branch: a feature, a setting, a default, an environment variable, a permission, a limit, an error message, a page name, an API call, a CLI command or an MCP tool. Removed things leave the docs too, with a line in the [Release notes](./release-notes) and the [Upgrade guide](./upgrade) when they change an existing install.

The references are generated, never edited by hand:

```sh
npm run docs:gen     # API from Core's registry, CLI from its command table, configuration, resource fields
npm run docs:check   # broken links and anchors, a call or a VIGIL_ variable missing, a generated page out of date
npm run docs:build   # the site, into docs/site/.vitepress/dist (Core serves it at /docs)
```

`docs:check` also parses fenced YAML and JSON. For a blueprint walkthrough, put each filename in backticks
on its own line, then a blank line and the YAML block. Vigil validates those files together, just as
`vigil validate` would. Unnamed examples are independent. Label a JSON alert body with
`json [alert-template]` so Vigil fills in the placeholders before parsing it.

### How the docs are written

- **Plain, warm and precise.** Second person, sentence case, short paragraphs. Say what happens, with numbers: "a deploy waits 20 seconds", not "a deploy waits a while".
- **One topic a page**, starting with a short introduction, then sections a reader can link to.
- **A real example for every idea**: a compose file, a CLI command, an API call, a blueprint's YAML. Where the same thing can be done several ways, show them side by side as tabs.
- **The app's own words.** A button is called what the app calls it, in bold: **Deploy an app**. API names in code: `DeployApp`.
- **Callouts sparingly**: a tip, a note, a warning, where a reader would otherwise get hurt or lost.
- **Verify every claim against the code**: defaults, limits, names. When unsure, read the code.
- **No other product named as a comparison**, and no marketing. A product Vigil works with is named where you use it (GitHub, Tailscale, a notification service), and so are the tools the importer reads from and the AI clients Settings › AI clients configures.

## Sending a change

- **Small commits**, each about one thing, with a subject like `fix(web): keep the filter when a list reloads` and a body in plain English that says what changed for a person using Vigil.
- **One pull request per change**, with what it fixes or adds, how you checked it, and screenshots in both themes when the interface changes.
- By contributing you agree that your contribution is licensed under the MIT licence, as Vigil is.
- Everyone taking part follows the code of conduct (`CODE_OF_CONDUCT.md`).
