package build

import (
	"os"
	"path/filepath"
	"testing"
)

func TestAWrittenDockerfileNeverFollowsALink(t *testing.T) {
	dir := t.TempDir()
	victim, p := filepath.Join(dir, "victim"), filepath.Join(dir, "Dockerfile.vigil")
	if err := os.WriteFile(victim, []byte("keep"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(victim, p); err != nil {
		t.Fatal(err)
	}
	for range 2 { // over a link, then over its own file
		if err := writeNew(p, "FROM scratch\n"); err != nil {
			t.Fatal(err)
		}
	}
	if b, _ := os.ReadFile(victim); string(b) != "keep" {
		t.Errorf("the link's target now holds %q", b)
	}
	st, err := os.Lstat(p)
	if err != nil || !st.Mode().IsRegular() || st.Mode().Perm() != 0o600 {
		t.Errorf("%v %v", st, err)
	}
}
