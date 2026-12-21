package agent

import (
	"path"
	"strings"
	"testing"
)

// FuzzRefPath: whatever passes as an image reference becomes a path of the engine's API that names nothing else: no dot
// segment, no query, no fragment, and clean as written.
func FuzzRefPath(f *testing.F) {
	for _, s := range []string{"alpine", "ghcr.io/acme/web:1.2", "localhost:5000/a/b@sha256:" + strings.Repeat("a", 64), "../containers/x/export?x=:1", "a/../b:1", "a/./b", "a//b", "a%2f..%2fb:1", "x#:1"} {
		f.Add(s)
	}
	f.Fuzz(func(t *testing.T, ref string) {
		if _, ok := SplitImageRef(ref); !ok || strings.HasPrefix(ref, "-") || ref != strings.TrimSpace(ref) {
			return
		}
		p := "/distribution/" + refPath(ref) + "/json"
		if strings.ContainsAny(p, "?#\\ \t\r\n") || path.Clean(p) != p {
			t.Fatalf("%q became %q", ref, p)
		}
		for _, seg := range strings.Split(p, "/") {
			if seg == ".." || seg == "." {
				t.Fatalf("%q has a dot segment: %q", ref, p)
			}
		}
	})
}
