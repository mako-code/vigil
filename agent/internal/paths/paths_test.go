package paths

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestInside(t *testing.T) {
	base := t.TempDir()
	out := t.TempDir()
	_ = os.MkdirAll(filepath.Join(base, "sub"), 0o755)
	_ = os.Symlink(out, filepath.Join(base, "out"))
	_ = os.Symlink("sub", filepath.Join(base, "in"))
	for _, rel := range []string{"../x", "a/../../x", "/etc/passwd"} {
		if _, err := Inside(base, rel); err == nil || !strings.Contains(err.Error(), "leaves its directory") {
			t.Errorf("%s: %v", rel, err)
		}
	}
	if _, err := Inside(base, "out/file"); err == nil || !strings.Contains(err.Error(), "through a link") {
		t.Errorf("a link out: %v", err)
	}
	if p, err := Inside(base, "in/file"); err != nil || p != filepath.Join(base, "in/file") {
		t.Errorf("a link that stays: %v", err)
	}
	_ = os.Symlink(filepath.Join(base, "nothing"), filepath.Join(base, "dangling"))
	if _, err := Inside(base, "dangling/x"); err == nil {
		t.Error("a link to nothing")
	}
}

// no call reads, writes, clones into or removes the keys folder; a checkout is never the root or a folder
// that holds the keys.
func TestKeysFolderAndRoot(t *testing.T) {
	root := t.TempDir()
	keys := filepath.Join(root, "keys")
	_ = os.MkdirAll(keys, 0o700)
	Protect(keys)
	g := &Guard{Root: root, Keys: keys}
	for _, d := range []string{"keys", "keys/sub", keys} {
		if _, err := g.Dir(d); err == nil || !strings.Contains(err.Error(), "keys folder") {
			t.Errorf("%s: %v", d, err)
		}
	}
	if _, err := Inside(root, "keys/trusted_core_keys"); err == nil {
		t.Error("a file in the keys folder")
	}
	for _, d := range []string{".", root} {
		if _, err := g.OwnedDir(d); err == nil || !strings.Contains(err.Error(), "agent's root") {
			t.Errorf("%s: %v", d, err)
		}
	}
	_ = os.Symlink(root, filepath.Join(root, "apps-link"))
	if _, err := g.OwnedDir("apps-link"); err == nil {
		t.Error("a link to the root")
	}
	if _, err := g.Dir("../outside"); err == nil || !strings.Contains(err.Error(), "leaves the agent's root") {
		t.Errorf("%v", err)
	}
	if p, err := g.OwnedDir("apps/x"); err != nil || p != filepath.Join(root, "apps/x") {
		t.Errorf("%v", err)
	}
	g.Allowed = []string{"/srv/apps"}
	if _, err := g.Dir("/etc"); err == nil || !strings.Contains(err.Error(), "VIGIL_ALLOWED_PATHS") {
		t.Errorf("%v", err)
	}
	if _, err := g.Dir("/srv/apps/one"); err != nil {
		t.Error(err)
	}
}
