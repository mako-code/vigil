// Package version is the agent's version: VERSION of packages/shared/src/index.ts (a test holds the two together),
// or VIGIL_VERSION when it reads like a version (a release image sets it), or what the build stamped.
package version

import (
	"regexp"
	"strings"

	"github.com/mako-code/vigil/agent/internal/js"
)

// Version is set at build time with -ldflags "-X github.com/mako-code/vigil/agent/internal/version.Version=…".
var Version = "1.1.4"

var semver = regexp.MustCompile(`^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$`)

// Running is runningVersion(): VIGIL_VERSION when it is a version other than 0.0.0-dev, else the built-in one.
func Running(env string) string {
	v := js.Trim(env)
	if v != "" && v != "0.0.0-dev" && semver.MatchString(v) {
		return strings.TrimPrefix(v, "v")
	}
	return Version
}
