package version

import (
	"os"
	"regexp"
	"testing"
)

func TestSameAsShared(t *testing.T) {
	b, err := os.ReadFile("../../../packages/shared/src/index.ts")
	if err != nil {
		t.Fatal(err)
	}
	m := regexp.MustCompile(`export const VERSION = '([^']+)'`).FindSubmatch(b)
	if m == nil || string(m[1]) != Version {
		t.Fatalf("the Go agent says %s; packages/shared/src/index.ts says %s", Version, m)
	}
}

func TestRunning(t *testing.T) {
	for in, want := range map[string]string{"": Version, "0.0.0-dev": Version, "v1.2.3": "1.2.3", " 1.0.0-rc.1 ": "1.0.0-rc.1", "latest": Version, "1.2": Version} {
		if got := Running(in); got != want {
			t.Errorf("Running(%q) = %q, want %q", in, got, want)
		}
	}
}
