#!/bin/bash
# podman's API service on the socket Docker's CLI and Vigil use; then Core with DOCKER_HOST pointing at it
set -e
# cgroup v2 nesting (as docker:dind does): move this container's processes into a leaf, then hand every controller
# to the subtree, or crun cannot set a container's limits ("the requested cgroup controller `pids` is not available")
if [ -f /sys/fs/cgroup/cgroup.controllers ]; then
  mkdir -p /sys/fs/cgroup/init
  xargs -rn1 < /sys/fs/cgroup/cgroup.procs > /sys/fs/cgroup/init/cgroup.procs 2>/dev/null || true
  sed -e 's/ / +/g' -e 's/^/+/' < /sys/fs/cgroup/cgroup.controllers > /sys/fs/cgroup/cgroup.subtree_control
fi
mkdir -p /run/podman
podman system service --time=0 unix:///run/podman/podman.sock > /var/log/podman-service.log 2>&1 &
for _ in $(seq 1 30); do [ -S /run/podman/podman.sock ] && break; sleep 0.5; done
export DOCKER_HOST=unix:///run/podman/podman.sock
docker version --format 'docker CLI {{.Client.Version}}, engine {{.Server.Version}}' || true
cd /vigil
exec node packages/core/src/main.ts
