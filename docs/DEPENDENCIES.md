# What Vigil is built from

What runs in production and why each part is there, how each is pinned, and how to move a pin. Their licences are in
`THIRD_PARTY_NOTICES.md` (`node scripts/notices.mjs` writes it). `node scripts/supply-chain.mjs` (a CI step) keeps
this page and the pins true: it fails when a production dependency has no row here, when a row names one that is gone,
when the Dockerfile takes an image without a digest or a download without a checksum, when a workflow uses an action
by tag, or when the lockfile holds a package without an integrity hash. `npm audit --omit=dev --audit-level=high` (the
next CI step) fails on a high or critical advisory in production npm dependencies. Container package checks are separate.

## What runs in production

Core's image runs the `shared`, `core`, `client` and `cli` workspaces. The CLI and web app use the client's
JSON response decoder. The agent runs as a Go binary. Its image has no Node runtime.

The table covers direct runtime dependencies. The release check compares it with the workspace manifests.
`package-lock.json` pins the full dependency tree, including packages used only to build or test Vigil.

| Package | Used by | Why it is needed |
|---|---|---|
| `zod` | shared, core, cli | the contract: every resource's config schema (`resources.ts`), the MCP tools' inputs |
| `yaml` | shared, core | compose files and resource files are YAML: read, checked and written back with their comments |
| `croner` | shared, core | schedules: when a cron line next fires, in a timezone |
| `ws` | core, cli | the WebSockets: Core and its agents, the browser's live socket, terminals |
| `hono` | core | the HTTP router for the API, sign-in, webhooks and the docs |
| `@hono/node-server` | core | serves that router on Node's http server, and the web app's static files |
| `@simplewebauthn/server` | core | passkeys and security keys: checks a WebAuthn registration and sign-in |
| `jose` | core | sign-in providers and CI trust: checks an OpenID Connect ID token's signature against the issuer's keys (JWS, JWK) |
| `@noble/hashes` | shared (core, cli) | the sealed box GitHub asks for an Actions secret in, and CI jobs seal values to Vigil in: BLAKE2b with a 24-byte output for its nonce, which Node does not have |
| `@noble/ciphers` | shared (core, cli) | the same sealed box: XSalsa20-Poly1305 and HSalsa20, which Node does not have |
| `ldapts` | core | directory sign-in (LDAP and Active Directory) |
| `negotiator` | core | selects an encoding for the public API reference using the client's preferences |
| `nodemailer` | core | email alerters, over SMTP |
| `@modelcontextprotocol/sdk` | core, cli | the MCP server Core offers at `/mcp` and the CLI's `vigil mcp` |

What Vigil does without a package, on purpose: the SQLite store (`node:sqlite`), every cipher and signature
(`node:crypto`: the agent handshake, the vault, backups, cosign signatures in `shared/src/node/cosign.ts`), registry
and S3 requests (`node:http`/`node:https`), TypeScript (Node runs it; nothing is compiled).

The web app's packages (React, Base UI, Motion, Tailwind, CodeMirror, xterm, the fonts) are bundled into static files
when the image is built; none of them runs in Node. Etro's items are source in `packages/web/src/etro/`, written by
`scripts/etro.mjs` from Etro's registry (`scripts/etro.mjs --check` compares them).
The repository holds these files, so the registry is needed only to update them or check where they came from.

The CLI image (`vigil-cli`, for CI pipelines) runs no `node_modules` at all: the CLI and its dependencies (`ws`,
`zod`, `@modelcontextprotocol/sdk`, `@vigil/shared` and what they bring) are bundled into one file,
`packages/cli/dist/vigil.mjs`, by `packages/cli/build.mjs`. The same file is the release download and the copy the
`vigil/deploy` Action runs (`actions/deploy/vigil.mjs`, checked against the source by `node packages/cli/build.mjs
--check`, a CI step).

### Development only, with a reason

| Package | Used by | Why it is needed |
|---|---|---|
| `esbuild` (0.28.2, exactly) | cli (devDependency) | bundles the CLI into one file for Node 20 or later. Vite 8 itself bundles with Rolldown and brings no esbuild; the docs site's builder brings its own through Vite 6. Its install script is not allowed and not needed (the platform binary comes as an optional package) |
| `libsodium-wrappers` (0.8.4, exactly) | shared tests | Generates independent sealed-box reference values from fixed test seeds. The test compares the deterministic fields and opens a fresh box on every run. Production packages omit this dependency. |
| `prettier` (3.10.3, exactly) | the repository (root devDependency) | formats the TypeScript, JavaScript, CSS, JSON and YAML (`npm run format`; `npm run format:check` is a CI step). No dependencies of its own and no install script; it runs on a developer's machine and in CI, never in an image |
| `typescript` (7.0.2, exactly) and `@typescript/typescript6` (6.0.2, exactly) | the repository (root devDependencies; web names `typescript` too) | `typescript` is the native compiler: it checks the types of every package (`tsc`). It has no JavaScript compiler API, so the scripts and tests that read the source as a syntax tree (the i18n checks, the effect lint, the API reference and the standalone client) import the classic compiler from `@typescript/typescript6`. Neither is in an image. |

## The Go agent

The agent is Go, a module of its own: `agent/` (`go.mod`, `go.sum`), one static binary
(`vigil-agent`) that the agent image runs and Core starts for its own host. The standard library does nearly
everything on purpose: the Docker Engine API (`net/http` over the socket: no Docker client and none of the
OpenTelemetry modules it brought), every cipher and signature (`crypto/ed25519`, `crypto/ecdh` X25519, `crypto/hkdf`,
AES-GCM, SigV4's HMAC), JSON, HTTP, tar headers, gzip, logs (`log/slog`), `/proc` and statfs.
`node scripts/supply-chain.mjs` fails when `agent/go.mod` requires a module this section has no row for, at another
version than its row says, or with a hash missing from `go.sum`, and when a row names a module that is gone; it also
refuses any `replace`. The Go CI step runs `go mod verify` (the module cache against `go.sum`) and `govulncheck`; the
image's build stage runs `go mod verify` too, and never fetches another Go toolchain (`GOTOOLCHAIN=local`).

What it requires (it brings nothing else):

| Module | Version | Why it is needed |
|---|---|---|
| `github.com/coder/websocket` | v1.8.17 | the WebSocket to Core, both ways. Chosen over `gorilla/websocket`: no dependencies of its own, writes safe from many goroutines (the sealed channel writes from every call), a context on every read, write and ping, a read limit that can change per message (the handshake's 64 KiB, then 64 MiB), and maintained by Coder (it is `nhooyr.io/websocket`, moved) |
| `github.com/creack/pty` | v1.1.24 | terminals: a real PTY for a server, container or sandbox shell, and its size. The PTY package the Go ecosystem uses (Docker's own CLI, containerd tools), no dependencies, MIT; opening `/dev/ptmx` and its ioctls by hand would be the same code again |
| `golang.org/x/sys` | v0.51.0 | macOS only: sysctl for memory, load and boot time (the standard library's `syscall.Sysctl` cuts binary answers). The Go team's own |

## Install scripts

The root `package.json` disables the install scripts for `esbuild` and `fsevents`, both development dependencies.
No production dependency has an install script. Run `npm install-scripts ls` to see the decisions on your platform.

When a dependency adds an install script, review it and update `allowScripts`. Use `false` to disable a script
by package name. An exception requires the exact package version. `node scripts/supply-chain.mjs` checks the
entire lockfile for missing or stale decisions, including optional and development dependencies.

## How each thing is pinned

| What | Pinned by | Where |
|---|---|---|
| npm packages | version and SHA-512 in `package-lock.json`; every install is `npm ci`, which refuses a tarball that does not match | `package-lock.json` |
| Etro's items | the files themselves, as Etro's registry gives them (`scripts/etro.mjs --check`) | `packages/web/src/etro/`, `packages/web/etro.json` |
| the Dockerfile frontend | digest | `Dockerfile`, line 1 |
| the Node base image (Debian trixie, slim) | digest of the index for both platforms | `Dockerfile`, `NODE_IMAGE` |
| the Go toolchain image the agent is built in | digest of the index for both platforms | `Dockerfile`, `GO_IMAGE` |
| Wolfi root filesystem builder for all three runtimes | digest of the index for both platforms | `Dockerfile`, `WOLFI_IMAGE` |
| microsandbox (`msb`, `libkrunfw`) | digest | `Dockerfile`, `MSB_DIGEST` |
| Expat source and upstream fix for Git | SHA-256 for each download, with an exact Wolfi package revision check | `Dockerfile`, `expat` and `host-root` |
| Docker CLI | version and SHA-256 per platform | `Dockerfile` (`docker-cli`), `DOCKER_SHA256_*` |
| Compose and Buildx | upstream Go module sums, upstream lockfiles and checksums for dependency updates | `Dockerfile`, `deploy/docker-plugins/` |
| Wolfi runtime packages | APK verifies signatures against the pinned builder’s keys. Release builds refresh the host and CLI package layers. | `Dockerfile`, `host-root` and `cli-root` |
| GitHub Actions | full commit, the version beside it in a comment | `.github/workflows/*.yml` |
| the Trivy scanner Vigil runs for image scans | digest | `agent/internal/config/config.go`, `ScannerImage` |
| the busybox image the agent runs volume backups, restores and file edits in | digest of the index for every platform | `agent/internal/config/config.go`, `HelperImage` |
| the Go agent's modules | version in `agent/go.mod`, two hashes each in `agent/go.sum` (the Go checksum database's), no `replace` | `agent/` |

Ranges in a `package.json` (`^4.10.0`) say what an update may move to; they never decide what is installed. The
lockfile does.

## Updating

Dependabot (`.github/dependabot.yml`) opens a pull request when an npm package, a Go module of the agent, an action or
the Dockerfile's base image has a security fix, and once a week for newer releases. Its pull requests change
the lockfile or a pin only: what each kind of update needs besides that is below, and `ci.yml` checks it.

- **An npm package**: `npm update <name>` (or `npm install <name>@<version> -w <workspace>`), read the lockfile's diff,
  run the suite. Never add a second `react` (the web app's 19.3.1; the root `overrides` pin the docs site's search to it).
- **The build images**. Use `docker buildx imagetools inspect` to refresh the multi-platform index digests
  for `node:26-trixie-slim` (`NODE_IMAGE`), `golang:<version>-trixie` (`GO_IMAGE`, matching the agent's Go version)
  and `cgr.dev/chainguard/wolfi-base:latest` (`WOLFI_IMAGE`). Check both amd64 and arm64. Core and the CLI
  copy the Node executable and licence from the Node image. All three final images start from scratch with
  signed Wolfi packages. The CLI keeps BusyBox for CI scripts and runs as the unprivileged node user.
  For a local refresh pass `--no-cache-filter host-root,cli-root` to `docker buildx build`.
- **Docker CLI**. Update the version and both SHA-256 values for
  `https://download.docker.com/linux/static/stable/<x86_64|aarch64>/docker-<version>.tgz`. Docker publishes
  no checksum file for this download. Compare independent downloads before accepting a new pin.
- **Compose and Buildx**. Update the version in the Dockerfile and the Buildx revision in
  [build.sh](../deploy/docker-plugins/build.sh). Use `go mod download -json <module>@<version>` to verify the
  source revision and refresh both checksums in [go.sum](../deploy/docker-plugins/go.sum). The same file
  pins the libraries we update over the upstream lockfiles. Review the overrides, module checks and
  build metadata (`+vigil.3` for Buildx, `+vigil.2` for Compose) when updating. Run `node scripts/notices.mjs`, rebuild both platforms and
  check `docker compose config` and `docker buildx bake --print` inside the images.
- **microsandbox**: `MSB_VERSION` and `MSB_DIGEST` together, then `node scripts/notices.mjs`, which asks for the
  libkrunfw and kernel versions the new image carries.
- **An action**: the commit of the release's tag, with the tag in the comment.
- **An image the agent pulls by itself** (the scanner, the volume helper): `docker buildx imagetools inspect
  busybox:1.37` prints the index digest; put `<name>:<tag>@<digest>` in `agent/internal/config/config.go` and in
  `packages/core/test/images.ts` (`HELPER_IMAGE`, `SCANNER_IMAGE`), which a test holds to the agent's default.
- **A Go module of the agent**: `cd agent && go get <module>@<version> && go mod tidy`, then the row's version here,
  `go mod verify`, `govulncheck ./...` and `go test ./...`.
- Then rebuild all three images (Core, agent and CLI) without cached package layers and scan each one. For example, `docker build --no-cache --target core -t vigil-core:scan .`, then run Trivy
  (`trivy image --scanners vuln vigil-core:scan`), and compare the counts with the last release's.

## Dependency review

- `npm audit` (with development packages) reports nothing. To keep it so, the root `package.json` overrides the Vite
  that `vitepress` 1.6.4 brings (it asks for Vite 5, whose development server has advisories with no fixed 5.x) with
  Vite 6.4.6; the docs build the same pages with it. Take the override out once a vitepress release asks for a fixed
  Vite itself.

### Container package review, 2026-12-15

The release builds refresh runtime package layers. The following decisions apply to the versions in this
checkout. Recheck the finished images on each release. Keep the raw scanner output, including duplicate
package rows. Check the scanner’s OS package list against every `P:` entry in `/lib/apk/db/installed`.
Trivy 0.58.1 missed packages in these images. The default scanner is now pinned to 0.77.0.

- **Docker plugins**. Vigil builds Buildx v0.39.1 and Compose v5.8.1 from source. Both now link
  `github.com/moby/go-archive` v0.3.3 ([CVE-2026-17106](https://github.com/advisories/GHSA-hfg8-hc9c-6c3h))
  and `golang.org/x/net` v0.64.0 with `golang.org/x/crypto` v0.60.0. Compose also uses OpenTelemetry v1.47.0.
  The build checks the linked versions. The module inventories and plugin licences ship under
  `/usr/local/share/doc/vigil/` in Core and agent.
- **Buildx names**. The [local patch](../deploy/docker-plugins/buildx-names.patch) replaces the only use
  of `github.com/docker/docker` with Go's `crypto/rand`. New unnamed builders get a `builder-` prefix
  and 16 random lowercase letters or digits. Buildx still checks its store and tries up to six names.
  The build runs the store tests natively and rejects either plugin if its linked modules include the
  legacy Engine module. When upstream removes that dependency, retire the patch and its application
  and update the third-party notices. Keep the module check and update the host engine independently.
- **Expat**. Wolfi's `libexpat1` 2.11.0-r0 still matches [CVE-2026-137992](https://www.cve.org/CVERecord?id=CVE-2026-137992)
  even though the scanner did not flag it. Core and agent use the same release rebuilt with the
  [upstream patch](https://github.com/libexpat/libexpat/pull/1537) for Git's HTTP push helper.
  The APK inventory describes the original package. The Dockerfile and third-party notices record the override.
  When the package revision changes, check the upstream fix is included before removing the build stage,
  its mount and file copies, the revision check and the extra notice in `scripts/notices.mjs`.
- **Runtime inventory**. The amd64 and arm64 images contained 55 Wolfi packages in Core and agent
  and 11 in the CLI. Trivy 0.77.0 reported no Wolfi package advisories with the 2026-12-15 database.
  Check the language packages separately, including both Docker plugins. The package database and
  individual SPDX files under `/var/lib/db/sbom` remain in the images even though APK itself is absent.

## Bundled data

- `packages/core/assets/common-passwords.txt.gz` (the security policy's common-passwords list): 20,000 lines of text,
  made once from the SecLists copy of the UK NCSC's 100,000 most used passwords (MIT licence), as
  `packages/core/assets/README.md` says. It is data Core reads, not code, and nothing fetches it at build or run time.
