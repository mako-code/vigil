# syntax=docker/dockerfile:1.7@sha256:a57df69d0ea827fb7266491f2813635de6f17269be881f696fbfdf2d83dda33e
# Vigil: one Dockerfile, three images. `core` (the default target) runs Core, serving the built web app, with its own
# agent (the Go binary, a child process) for its own host; `agent` is the Go agent for other hosts, with the tools it
# shells out to and no Node; `cli` is the CLI for CI pipelines. All build for linux/amd64 and linux/arm64.
#
#   docker build -t vigil-core .
#   docker build --target agent -t vigil-agent .
#   docker build --target cli -t vigil-cli .
#   docker buildx build --platform linux/amd64,linux/arm64 --build-arg VERSION=1.0.0 --build-arg REVISION=$(git rev-parse HEAD) .
#
# Core and the agent run as root (the CLI image runs as `node`). They drive the host's Docker through its socket, whose
# group differs from host to host, and the
# data directory holds stack folders the host's Docker writes into (a stack's ./data bind mounts are made by the
# daemon, as root); a user of our own could neither use the socket without the host's group id nor write into those
# folders. Access to the socket is root on the host in any case.
#
# Everything this build takes from outside is pinned to its content: the Dockerfile
# frontend above, the Node, Go and Wolfi bases and microsandbox by digest, the Go agent's modules by go.sum, the Docker
# CLI by SHA-256 and the plugin sources by Go module checksums. A tag can be moved and a download swapped; a digest cannot. `node scripts/supply-chain.mjs` (a CI step)
# fails on a FROM without a digest or a download without its checksum. To move a pin: docs/DEPENDENCIES.md › Updating.

# node:26-trixie-slim, the index for linux/amd64 and linux/arm64, read on 2026-12-14
ARG NODE_IMAGE=node:26-trixie-slim@sha256:d1bc497dd8ceb2b022365a924f667bca16d1cfe64079911ede70f426a8346818
# golang:1.27.5-trixie, the index for linux/amd64 and linux/arm64, read on 2026-12-14: builds the agent (agent/)
ARG GO_IMAGE=golang:1.27.5-trixie@sha256:0927a69e8e51ee2a7c8a9eebd81faf0dc9b363f3192a7e84f8c9b41635565f3c
# Wolfi glibc runtime and CLI root filesystem builder, amd64 + arm64 index, 2026-12-15
ARG WOLFI_IMAGE=cgr.dev/chainguard/wolfi-base:latest@sha256:cfff18f50a493b2187d38f35387a4ba2c906ecbc9fc80c3434fdb526837ed063
# microsandbox (msb and libkrunfw), for sandboxes: from its official image (msb is Apache-2.0; libkrunfw is LGPL-2.1
# and embeds a GPL-2.0 Linux kernel: THIRD_PARTY_NOTICES.md says where their source is), pinned by digest (the 0.7.16
# index, read from ghcr.io on 2026-11-18; a tag can be moved, a digest cannot). Change both together, then
# `node scripts/notices.mjs` (it asks for the new libkrunfw's and kernel's versions).
ARG MSB_VERSION=0.7.16
ARG MSB_DIGEST=sha256:34379c6920480387a0c45470743da0fb9d1920be5eb1b7709cef5a6f2ea2ab0e

# ---------------------------------------------------------------- microsandbox, copied from its own image
FROM ghcr.io/superradcompany/microsandbox:${MSB_VERSION}@${MSB_DIGEST} AS msb

# Rebuild the released plugins with patched libraries until upstream ships them.
FROM --platform=$BUILDPLATFORM ${GO_IMAGE} AS plugins
WORKDIR /plugins
ENV GOTOOLCHAIN=local CGO_ENABLED=0
ARG BUILDX_VERSION=v0.39.1
ARG COMPOSE_VERSION=v5.8.1
ARG TARGETARCH
COPY deploy/docker-plugins/ ./
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build \
    GOOS=linux GOARCH=$TARGETARCH sh build.sh

# ---------------------------------------------------------------- the Go agent, for the platform being built
# Cross-compiled on the builder's own platform (no emulation), static (no cgo), its modules checked against go.sum and
# never another Go toolchain fetched. The version is the release's.
FROM --platform=$BUILDPLATFORM ${GO_IMAGE} AS agent-build
WORKDIR /src
COPY agent/go.mod agent/go.sum ./
ENV GOTOOLCHAIN=local GOFLAGS=-mod=readonly CGO_ENABLED=0
RUN go mod download && go mod verify
COPY agent ./
ARG TARGETOS TARGETARCH
ARG VERSION=0.0.0-dev
RUN GOOS=$TARGETOS GOARCH=$TARGETARCH go build -trimpath -ldflags "-s -w -X github.com/mako-code/vigil/agent/internal/version.Version=${VERSION}" -o /out/vigil-agent ./cmd/vigil-agent

# ---------------------------------------------------------------- the tools the agent shells out to (both images run it)
FROM --platform=$BUILDPLATFORM ${WOLFI_IMAGE} AS docker-cli
ARG TARGETARCH
RUN <<'TOOLS'
set -e
apk add --no-cache curl
DOCKER_VERSION=29.10.2
DOCKER_SHA256_AMD64=6813af07af22b513006ef8c5a06ce9de8e19342274fdd300999ebd11ef5501d9
DOCKER_SHA256_ARM64=99b00c61e432feedd1c723fb95c9d8b639e7d46948d527346764f467611d205f
case "$TARGETARCH" in
  arm64) DARCH=aarch64 DOCKER_SHA256=$DOCKER_SHA256_ARM64 ;;
  amd64) DARCH=x86_64 DOCKER_SHA256=$DOCKER_SHA256_AMD64 ;;
  *) exit 1 ;;
esac
curl -fsSL -o /tmp/docker.tgz "https://download.docker.com/linux/static/stable/${DARCH}/docker-${DOCKER_VERSION}.tgz"
echo "${DOCKER_SHA256}  /tmp/docker.tgz" | sha256sum -c -
tar -xz -C /tmp -f /tmp/docker.tgz docker/docker
TOOLS

# ---------------------------------------------------------------- the build toolchain and the workspace's manifests
# Always on the builder's own processor, never emulated: what comes out (the web app, the docs, the CLI and the production
# node_modules) is JavaScript, the same for every platform. Node under QEMU can crash halfway (exit code 132), and takes
# several times as long. A dependency with native code would come out for the wrong platform: core-deps refuses one.
FROM ${NODE_IMAGE} AS node-dist
FROM --platform=$BUILDPLATFORM ${NODE_IMAGE} AS toolchain
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/core/package.json packages/core/
COPY packages/web/package.json packages/web/
COPY packages/cli/package.json packages/cli/
COPY packages/client/package.json packages/client/
COPY docs/site/package.json docs/site/
# What a production node_modules carries that nothing loads at run time: type declarations, source maps.
COPY <<'PRUNE' /usr/local/bin/prune-deps
#!/bin/sh
set -e
cd /app/node_modules
rm -rf @types
find . \( -name '*.d.ts' -o -name '*.d.cts' -o -name '*.d.mts' -o -name '*.map' -o -name '*.tsbuildinfo' \) -type f -delete
PRUNE
RUN chmod +x /usr/local/bin/prune-deps

# ---------------------------------------------------------------- the web app (every dependency, dev ones too)
FROM toolchain AS web
RUN npm ci --no-audit --no-fund --ignore-scripts
# the packages' tsconfigs extend it, and the bundler reads them when it transforms shared code
COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY packages/client packages/client
COPY packages/web packages/web
COPY LICENSE ./
COPY scripts/build-ui.mjs scripts/standalone-client.mts scripts/
RUN npm run build -w web

# ---------------------------------------------------------------- the user documentation, served by Core at /docs
# Built from its Markdown (the generated references are committed: npm run docs:gen), offline: the site bundles
# Vigil's faces (the font packages the web app uses, from the web stage) and its search index, and fetches nothing.
FROM web AS docs
COPY docs/site docs/site
RUN npm run build -w @vigil/docs

# ---------------------------------------------------------------- the CLI as one file (esbuild, a dev dependency of the CLI)
FROM toolchain AS cli-build
RUN npm ci --no-audit --no-fund --ignore-scripts -w packages/shared -w packages/client -w packages/cli
COPY packages/shared packages/shared
COPY packages/client packages/client
COPY packages/cli packages/cli
ARG VERSION=0.0.0-dev
RUN VIGIL_VERSION=${VERSION} node packages/cli/build.mjs && node packages/cli/dist/vigil.mjs --version

# ---------------------------------------------------------------- production dependencies only
# Only the workspaces Core runs: no web dependencies, no bundler, no type packages of our own.
FROM toolchain AS core-deps
RUN npm ci --omit=dev --no-audit --no-fund --foreground-scripts \
     -w packages/shared -w packages/core -w packages/client -w packages/cli \
  && prune-deps \
  && native="$(find node_modules -type f \( -name '*.node' -o -name '*.so' -o -name '*.so.*' -o -name binding.gyp \))" \
  && if [ -n "$native" ]; then echo "native code, built for this machine only:"; echo "$native"; exit 1; fi

# Git's HTTP push helper links Expat. Rebuild Wolfi's 2.11.0 source with upstream's
# CVE-2026-137992 fix until a fixed package ships. Fail on package changes for re-review.
FROM ${WOLFI_IMAGE} AS expat
RUN apk add --no-cache build-base cmake patch bash
WORKDIR /src
ADD --checksum=sha256:e869215a7fa5c14fa018ae0a7810d14aa22ad4b68e6278e7f1ff37911f824ce1 https://codeload.github.com/libexpat/libexpat/tar.gz/bbdb35e85b68284cb20ad8876c56e9b80175babb source.tar.gz
ADD --checksum=sha256:d6d8de93a4a3796eb45f7485e3782060fbd50678ca845d084c36d206c6792319 https://github.com/libexpat/libexpat/commit/ae1ada35c87169f48202ac37b007c27c92cc5a61.diff fix.diff
RUN tar xzf source.tar.gz --strip-components=1 && patch -p1 --fuzz=0 < fix.diff \
  && cmake -S expat -B build -DCMAKE_BUILD_TYPE=Release -DEXPAT_BUILD_TESTS=ON \
  && cmake --build build -j4 && ctest --test-dir build --output-on-failure --no-tests=error \
  && strip --strip-unneeded build/libexpat.so.1.14.0

# ---------------------------------------------------------------- the agent (default for other hosts): Go and its tools
# No Node and no npm: the Go binary, the Docker CLI with compose and buildx, git and ssh, tini, msb.
# Assemble signed Wolfi packages in an empty root. Keep the APK database and SBOMs for
# scanners and licence review, but leave the package manager in the build stage.
FROM ${WOLFI_IMAGE} AS rootfs
RUN mkdir -p /rootfs/etc/apk && cp -r /etc/apk/keys /etc/apk/repositories /rootfs/etc/apk/
FROM rootfs AS host-root
RUN --mount=from=expat,source=/src,target=/expat \
    apk --root /rootfs --initdb --no-cache add wolfi-baselayout busybox ca-certificates bash procps git \
    openssh-keygen openssh-keyscan 'openssh-client>=10.6_p1' 'libcurl-openssl4>=8.21.0' tini libstdc++ libatomic \
  && test -f /rootfs/var/lib/db/sbom/libexpat1-2.11.0-r0.spdx.json \
  && cp /expat/build/libexpat.so.1.14.0 /rootfs/usr/lib/libexpat.so.1.14.0 \
  && mkdir -p /rootfs/usr/share/doc/expat && cp /expat/expat/COPYING /rootfs/usr/share/doc/expat/ \
  && find /rootfs -type f -perm /6000 -exec chmod a-s {} +

FROM scratch AS host-tools
COPY --from=host-root /rootfs/ /
RUN git --version && ssh -V && test -x /usr/bin/ssh-keygen
COPY --from=docker-cli /tmp/docker/docker /usr/local/bin/docker
COPY --from=plugins /out/ /usr/local/
RUN docker compose version && docker buildx version
# sandboxes: msb drives microVMs on the host's KVM. Run with --device /dev/kvm (and keep MSB_HOME in a volume); a host
# without KVM says so on its server page and runs no sandboxes. Both are glibc builds, as this image is. Only msb's own
# files: its two binaries and libkrunfw (never its whole /usr/local/lib over this image's docker plugins).
COPY --from=msb /usr/local/bin/msb /usr/local/bin/msb-metrics /usr/local/bin/
COPY --from=msb /usr/local/lib/libkrunfw.so* /usr/local/lib/
RUN ldconfig /usr/local/lib && msb --version
COPY --from=agent-build /out/vigil-agent /usr/local/bin/vigil-agent
RUN vigil-agent version
COPY LICENSE THIRD_PARTY_NOTICES.md /usr/share/doc/vigil/
FROM host-tools AS agent
ENTRYPOINT ["/usr/bin/tini", "--"]
ARG VERSION=0.0.0-dev
ARG REVISION=unknown
ARG SOURCE=https://github.com/mako-code/vigil
# the version the agent reports (and an upgrade from the app waits for): the release's, given at build time
ENV VIGIL_VERSION=${VERSION}
ENV MSB_HOME=/var/lib/microsandbox
ENV VIGIL_ROOT_DIR=/etc/vigil VIGIL_PORT=8461
LABEL org.opencontainers.image.version=${VERSION} \
      org.opencontainers.image.revision=${REVISION} \
      org.opencontainers.image.source=${SOURCE} \
      org.opencontainers.image.url=${SOURCE} \
      org.opencontainers.image.vendor="Vigil" \
      org.opencontainers.image.title="vigil-agent" \
      org.opencontainers.image.description="Vigil's agent: runs on each Docker host Vigil manages and dials Core (or listens on 8461)."
EXPOSE 8461
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD ["vigil-agent", "health"]
CMD ["vigil-agent"]

# ---------------------------------------------------------------- Core's runtime base: Node, the agent's tools, msb
FROM host-tools AS runtime
COPY --from=node-dist /usr/local/bin/node /usr/local/bin/node
COPY --from=node-dist /usr/local/LICENSE /usr/local/LICENSE
RUN node --version
WORKDIR /app
COPY package.json ./
COPY packages/shared packages/shared
ENV NODE_ENV=production
ENTRYPOINT ["/usr/bin/tini", "--"]
ARG VERSION=0.0.0-dev
ARG REVISION=unknown
ARG SOURCE=https://github.com/mako-code/vigil
# the version Core and its agent report (and an upgrade from the app waits for): the release's, given at build time
ENV VIGIL_VERSION=${VERSION}
LABEL org.opencontainers.image.version=${VERSION} \
      org.opencontainers.image.revision=${REVISION} \
      org.opencontainers.image.source=${SOURCE} \
      org.opencontainers.image.url=${SOURCE} \
      org.opencontainers.image.vendor="Vigil"

# ---------------------------------------------------------------- the CLI for CI (GitLab CI's `image:`, any pipeline)
# Node and the bundled CLI, nothing else: no npm, no Docker tools, nothing setuid. A shell stays (a CI job's script
# runs in it), and there is no entrypoint, so `image: …/vigil-cli` takes `script: vigil app deploy …` as it is.
FROM rootfs AS cli-root
RUN apk --root /rootfs --initdb --no-cache add wolfi-baselayout busybox ca-certificates-bundle libstdc++ libatomic \
  && chroot /rootfs /bin/busybox addgroup -g 1000 node \
  && chroot /rootfs /bin/busybox adduser -D -u 1000 -G node node \
  && find /rootfs -type f -perm /6000 -exec chmod a-s {} +
FROM scratch AS cli
COPY --from=cli-root /rootfs/ /
COPY --from=node-dist /usr/local/bin/node /usr/local/bin/node
COPY --from=node-dist /usr/local/LICENSE /usr/local/LICENSE
COPY --from=cli-build /app/packages/cli/dist/vigil.mjs /usr/local/lib/vigil/vigil.mjs
RUN printf '#!/bin/sh\nexec node /usr/local/lib/vigil/vigil.mjs "$@"\n' > /usr/local/bin/vigil && chmod +x /usr/local/bin/vigil && vigil --version
COPY LICENSE THIRD_PARTY_NOTICES.md /usr/share/doc/vigil/
ARG VERSION=0.0.0-dev
ARG REVISION=unknown
ARG SOURCE=https://github.com/mako-code/vigil
LABEL org.opencontainers.image.version=${VERSION} \
      org.opencontainers.image.revision=${REVISION} \
      org.opencontainers.image.source=${SOURCE} \
      org.opencontainers.image.url=${SOURCE} \
      org.opencontainers.image.vendor="Vigil" \
      org.opencontainers.image.title="vigil-cli" \
      org.opencontainers.image.description="The Vigil CLI for CI: vigil app deploy, rollback, promote and the rest, on Node."
USER node
CMD ["vigil", "--help"]

# ---------------------------------------------------------------- Core (default)
FROM runtime AS core
COPY --from=core-deps /app/node_modules ./node_modules
# its own agent runs sandboxes on Core's own host too, given --device /dev/kvm (see the agent above)
ENV MSB_HOME=/var/lib/vigil/microsandbox
COPY packages/core packages/core
# the release key an upgrade from the app checks the new images' signatures against (modules/upgrades.ts)
COPY cosign.pub ./cosign.pub
COPY packages/client packages/client
COPY packages/cli packages/cli
COPY --from=web /app/packages/web/dist packages/web/dist
COPY --from=docs /app/docs/site/.vitepress/dist docs/site/.vitepress/dist
# the CLI as `vigil` (reset-password, reset-two-step and the rest: docker exec vigil vigil …)
RUN printf '#!/bin/sh\nexec node /app/packages/cli/src/main.ts "$@"\n' > /usr/local/bin/vigil && chmod +x /usr/local/bin/vigil
ENV VIGIL_DATA_DIR=/var/lib/vigil VIGIL_PORT=8460 VIGIL_WEB_DIR=/app/packages/web/dist VIGIL_DOCS_DIR=/app/docs/site/.vitepress/dist
LABEL org.opencontainers.image.title="vigil-core" \
      org.opencontainers.image.description="Vigil Core: the web app, the API and its own agent for its own Docker host."
EXPOSE 8460
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s CMD node -e "fetch('http://127.0.0.1:'+(process.env.VIGIL_PORT||8460)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "packages/core/src/main.ts"]
