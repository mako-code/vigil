package git

import (
	"path/filepath"
	"testing"
)

// A branch or tag deleted since: its whole commit is enough, in a new checkout and in one that is there.
func TestACommitWithoutItsBranch(t *testing.T) {
	h := newHost(t)
	want := h.commit("app", "on a branch of its own")
	h.commit("app", "main goes on")
	dir := filepath.Join(t.TempDir(), "checkout")
	https := false
	from := func(g Source) Source {
		g.Provider, g.Repo, g.HTTPS = h.addr, "acme/app", &https
		return g
	}
	for _, g := range []Source{{Branch: "gone", Commit: want}, {Branch: "gone", Commit: want}, {Tag: "v9", Commit: want}} {
		r, err := EnsureRepo(Ensure{Dir: dir, Git: from(g)})
		if err != nil {
			t.Fatal(err)
		}
		for _, l := range r.Logs {
			if !l.Success {
				t.Fatalf("%+v: %s: %s", g, l.Stage, l.Stderr)
			}
		}
		if r.Hash != want {
			t.Fatalf("%+v: checked out %s, not %s", g, r.Hash, want)
		}
	}
	// a branch that is not there, with no commit to go by, is a failure as before
	r, err := EnsureRepo(Ensure{Dir: dir, Git: from(Source{Branch: "gone"})})
	if err != nil {
		t.Fatal(err)
	}
	if r.Logs[len(r.Logs)-1].Success {
		t.Fatal("a branch that is not there was taken for one that is")
	}
}
