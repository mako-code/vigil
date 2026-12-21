#!/bin/sh
# Build from the upstream source modules and their lockfiles. The local go.sum
# pins both source trees and the only dependencies we change.
set -eu
root=$PWD
bin=/out/lib/docker/cli-plugins
docs=/out/share/doc/vigil
mkdir -p "$bin" "$docs"
go mod init vigil.local/plugins
go mod edit -require="github.com/docker/buildx@$BUILDX_VERSION" -require="github.com/docker/compose/v5@$COMPOSE_VERSION"
cp go.sum original.sum
go mod download github.com/docker/buildx github.com/docker/compose/v5
cmp original.sum go.sum

source_tree() {
    cd "$root"
    cp -R "$(go env GOMODCACHE)/$1@$2" "$3"
    cd "$3"
    chmod u+w go.mod go.sum
    cat "$root/original.sum" >> go.sum
    # Keep both plugins on the same patched network stack and its minimum dependencies.
    go mod edit -require=golang.org/x/net@v0.64.0 -require=golang.org/x/crypto@v0.60.0 \
        -require=golang.org/x/text@v0.44.0 -require=golang.org/x/sys@v0.50.0 -require=golang.org/x/term@v0.48.0
    cp LICENSE "$docs/$3-LICENSE"
}

source_tree github.com/docker/buildx "$BUILDX_VERSION" buildx
go mod edit -require=github.com/moby/go-archive@v0.3.3 -require=golang.org/x/sync@v0.25.0 -require=golang.org/x/tools@v0.52.0
# Replace Buildx's sole use of the legacy Engine module. Run the store tests
# natively even when cross-compiling the plugin for the other architecture.
git apply "$root/buildx-names.patch"
go mod edit -droprequire=github.com/docker/docker
GOARCH=$(go env GOHOSTARCH) go test -mod=readonly ./store
pkg=github.com/docker/buildx/version
revision=334b63fe2bb0f0e89a8fd067704a0d113f57ec25
go build -mod=readonly -trimpath -ldflags "-s -w -X $pkg.Version=$BUILDX_VERSION+vigil.3 -X $pkg.Revision=$revision" \
    -o "$bin/docker-buildx" ./cmd/buildx

source_tree github.com/docker/compose/v5 "$COMPOSE_VERSION" compose
cp NOTICE "$docs/compose-NOTICE"
for module in otel otel/log otel/metric otel/sdk otel/sdk/metric otel/trace; do
    go mod edit -require="go.opentelemetry.io/$module@v1.47.0"
done
go build -mod=readonly -trimpath -tags e2e \
    -ldflags "-s -w -X github.com/docker/compose/v5/internal.Version=$COMPOSE_VERSION+vigil.2" \
    -o "$bin/docker-compose" ./cmd

# Verify what was linked, including when Go selects a higher transitive version.
for plugin in docker-buildx docker-compose; do
    go version -m "$bin/$plugin" > "$docs/$plugin.modules"
    if grep -Eq '^[[:space:]]*(dep|=>)[[:space:]]+github[.]com/docker/docker([[:space:]]|/|$)' "$docs/$plugin.modules"; then
        echo "Legacy Docker Engine module linked into $plugin" >&2
        exit 1
    fi
    grep -Eq 'dep[[:space:]]+github.com/moby/go-archive[[:space:]]+v0\.3\.3[[:space:]]' "$docs/$plugin.modules"
    grep -Eq 'dep[[:space:]]+golang.org/x/net[[:space:]]+v0\.64\.0[[:space:]]' "$docs/$plugin.modules"
done
