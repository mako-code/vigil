#!/usr/bin/env bash
# Only on a disposable GitHub runner. Exercise the shipped Compose file, including its real bind mount.
set -euo pipefail
candidate=${1:?candidate image}
version=${2:?candidate version}
# Check the requested platform independently of what Docker can run via emulation.
case "${INSTALL_ARCH:?expected architecture}" in
  amd64) runner=X64; machine=x86_64 ;;
  arm64) runner=ARM64; machine=aarch64 ;;
  *) echo "Unsupported platform: $INSTALL_ARCH"; exit 1 ;;
esac
[[ ${INSTALL_RUNNER:-} == github-hosted && ${RUNNER_ARCH:-} == "$runner" && $(uname -sm) == "Linux $machine" ]] ||
  { echo "A native Linux $INSTALL_ARCH GitHub runner is required"; exit 1; }
[[ $(docker info --format '{{.Architecture}}') == "$machine" ]] ||
  { echo "Expected a native $machine Docker daemon"; exit 1; }
check_image() {
  local platform
  platform=$(docker image inspect -f '{{.Os}}/{{.Architecture}}' "$1")
  echo "$1: $platform on $machine"
  [[ $platform == "linux/$INSTALL_ARCH" ]]
}
check_image "$candidate"
[[ $(docker image inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$candidate") == "$GITHUB_SHA" ]]
if [[ -e /var/lib/vigil ]] || docker inspect vigil &>/dev/null; then
  echo 'Expected a clean host'
  exit 1
fi

# Resolve the stable release once. Verify and start the same digest even if a tag moves.
tag=$(gh release view --repo mako-code/vigil --json tagName --jq .tagName)
[[ $tag =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]
repo=ghcr.io/mako-code/vigil-core
docker pull --platform "linux/$INSTALL_ARCH" "$repo:${tag#v}"
baseline=$(docker image inspect -f '{{index .RepoDigests 0}}' "$repo:${tag#v}")
[[ $baseline == "$repo"@sha256:* ]]
check_image "$baseline"
cosign verify --key cosign.pub --insecure-ignore-tlog=true "$baseline" >/dev/null

export COMPOSE_PROJECT_NAME=vigil-install-check
start() {
  export VIGIL_IMAGE=$1
  docker compose -f compose.yaml up -d --no-build --pull never --wait --wait-timeout 120
  [[ $(docker inspect -f '{{.Image}}' vigil) == "$(docker image inspect -f '{{.Id}}' "$1")" ]]
  curl -fsS --max-time 10 http://127.0.0.1:8460/health >/dev/null
  docker exec -i vigil node --input-type=module - "$2" "$3" <scripts/verify-install.mjs
}
trap 'docker compose -f compose.yaml down' EXIT
start "$candidate" fresh "$version"
docker compose -f compose.yaml down
# Leave the fresh data separate on this ephemeral VM. Only the next two starts share a database.
sudo mv /var/lib/vigil "$RUNNER_TEMP/vigil-fresh"
start "$baseline" seed "${tag#v}"
start "$candidate" upgraded "$version"
echo "Native $INSTALL_ARCH Compose install and upgrade from $tag ($baseline) to $version passed." >> "$GITHUB_STEP_SUMMARY"
