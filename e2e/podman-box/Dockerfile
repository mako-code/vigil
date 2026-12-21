# A Podman host for e2e/podman-check.mjs: Ubuntu 24.04, podman (its Docker-compatible socket), the Docker CLI and
# its compose plugin from Docker's apt repo, no Docker daemon; Node 26, Vigil's shared and core, and the Go agent
# built from the same source. Runs nested
# in the dind (privileged; podman on overlay, cgroups v2 handed down by start.sh). e2e/README.md › Podman has the steps:
#   git archive --format=tar HEAD > e2e/podman-box/src.tar      (the source it installs; removed again after the build)
#   docker -H tcp://127.0.0.1:23750 build -t e2es-podman-box:1 e2e/podman-box
#   docker -H tcp://127.0.0.1:23750 run -d --privileged --name e2es-podman -e VIGIL_DATA_DIR=/var/lib/vigil \
#     -e VIGIL_INIT_ADMIN_USERNAME=admin -e VIGIL_INIT_ADMIN_PASSWORD=image-test-pw e2es-podman-box:1
ARG GO_IMAGE=golang:1.27.5-trixie@sha256:0927a69e8e51ee2a7c8a9eebd81faf0dc9b363f3192a7e84f8c9b41635565f3c
FROM ${GO_IMAGE} AS agent
WORKDIR /src
COPY src.tar /tmp/src.tar
RUN tar -xf /tmp/src.tar agent && cd agent && GOTOOLCHAIN=local CGO_ENABLED=0 go build -trimpath -o /vigil-agent ./cmd/vigil-agent

FROM ubuntu:24.04
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends podman fuse-overlayfs uidmap iptables ca-certificates curl gnupg xz-utils git procps \
 && install -m 0755 -d /etc/apt/keyrings \
 && curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc \
 && echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu noble stable" > /etc/apt/sources.list.d/docker.list \
 && apt-get update && apt-get install -y --no-install-recommends docker-ce-cli docker-compose-plugin \
 && rm -rf /var/lib/apt/lists/*
RUN ARCH=$(dpkg --print-architecture | sed 's/amd64/x64/') \
 && F=$(curl -fsSL https://nodejs.org/dist/latest-v26.x/SHASUMS256.txt | grep -o "node-v26[0-9.]*-linux-${ARCH}.tar.xz" | head -1) \
 && curl -fsSL "https://nodejs.org/dist/latest-v26.x/$F" | tar -xJ -C /usr/local --strip-components=1 \
 && node --version
# podman without systemd, inside a container: cgroupfs, file events, the socket Docker's CLI is pointed at
RUN mkdir -p /etc/containers && printf '[engine]\ncgroup_manager = "cgroupfs"\nevents_logger = "file"\n[containers]\ncgroupns = "host"\n' > /etc/containers/containers.conf
WORKDIR /vigil
COPY src.tar /tmp/src.tar
RUN tar -xf /tmp/src.tar && rm /tmp/src.tar \
 && npm ci --omit=dev --no-audit --no-fund -w packages/shared -w packages/core
COPY --from=agent /vigil-agent /usr/local/bin/vigil-agent
COPY start.sh /usr/local/bin/start.sh
CMD ["/usr/local/bin/start.sh"]
