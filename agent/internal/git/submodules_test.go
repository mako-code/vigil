package git

import (
	"net/http/cgi"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/mako-code/vigil/agent/internal/proc"
)

// host is a git host on loopback with two repositories, acme/lib and acme/app, and a working copy of each.
type host struct {
	t          *testing.T
	root, addr string
}

func (h *host) git(dir string, args ...string) string {
	h.t.Helper()
	cmd := exec.Command("git", append([]string{"-c", "user.name=t", "-c", "user.email=t@localhost", "-c", "commit.gpgsign=false", "-c", "protocol.file.allow=always"}, args...)...)
	cmd.Dir = dir
	b, err := cmd.CombinedOutput()
	if err != nil {
		h.t.Fatalf("git %v: %v %s", args, err, b)
	}
	return strings.TrimSpace(string(b))
}

func (h *host) work(name string) string { return filepath.Join(h.root, "work", name) }

func (h *host) commit(name, words string) string {
	h.t.Helper()
	if err := os.WriteFile(filepath.Join(h.work(name), "file"), []byte(words), 0o600); err != nil {
		h.t.Fatal(err)
	}
	h.git(h.work(name), "add", "-A")
	h.git(h.work(name), "commit", "-q", "-m", words)
	h.git(h.work(name), "push", "-q", "origin", "HEAD:main")
	return h.git(h.work(name), "rev-parse", "HEAD")
}

func newHost(t *testing.T) *host {
	t.Helper()
	h := &host{t: t, root: t.TempDir()}
	backend := filepath.Join(h.git(h.root, "--exec-path"), "git-http-backend")
	if _, err := os.Stat(backend); err != nil {
		t.Skip("this git has no http-backend")
	}
	srv := httptest.NewServer(&cgi.Handler{Path: backend, Env: []string{"GIT_PROJECT_ROOT=" + filepath.Join(h.root, "srv"), "GIT_HTTP_EXPORT_ALL=1"}})
	t.Cleanup(srv.Close)
	h.addr = strings.TrimPrefix(srv.URL, "http://")
	for _, name := range []string{"lib", "app"} {
		bare := filepath.Join(h.root, "srv", "acme", name+".git")
		if err := os.MkdirAll(bare, 0o755); err != nil {
			t.Fatal(err)
		}
		h.git(bare, "init", "-q", "--bare", "-b", "main")
		h.git(bare, "config", "uploadpack.allowAnySHA1InWant", "true")
		h.git(h.root, "init", "-q", "-b", "main", h.work(name))
		h.git(h.work(name), "remote", "add", "origin", bare)
		h.commit(name, name+" one")
	}
	return h
}

func (h *host) url(name string) string { return "http://" + h.addr + "/acme/" + name + ".git" }

// useLib points app's submodule at lib's head.
func (h *host) useLib() string {
	h.t.Helper()
	app := h.work("app")
	if !exists(filepath.Join(app, ".gitmodules")) {
		h.git(app, "submodule", "add", "-q", h.url("lib"), "lib")
	}
	h.git(filepath.Join(app, "lib"), "fetch", "-q", "origin")
	h.git(filepath.Join(app, "lib"), "checkout", "-q", "origin/main")
	return h.commit("app", "app uses "+h.git(filepath.Join(app, "lib"), "rev-parse", "HEAD"))
}

func (h *host) ensure(dir string, more func(*Ensure)) Result {
	h.t.Helper()
	o := Ensure{Dir: dir, Git: Source{Provider: h.addr, Repo: "acme/app", HTTPS: new(bool)}}
	if more != nil {
		more(&o)
	}
	r, err := EnsureRepo(o)
	if err != nil {
		h.t.Fatal(err)
	}
	return r
}

func failed(r Result) *proc.Log {
	for _, l := range r.Logs {
		if !l.Success {
			return &l
		}
	}
	return nil
}

func (h *host) lib(dir string) string {
	b, _ := os.ReadFile(filepath.Join(dir, "lib", "file"))
	return string(b)
}

func TestSubmodules(t *testing.T) {
	h := newHost(t)
	dir := filepath.Join(h.root, "checkout")

	t.Run("a repository with none has no step", func(t *testing.T) {
		for range 2 {
			stages := []string{}
			r := h.ensure(dir, func(o *Ensure) {
				o.Emit = func(e any) {
					if s, ok := e.(proc.Stage); ok {
						stages = append(stages, s.Stage)
					}
				}
			})
			if l := failed(r); l != nil {
				t.Fatalf("%+v", l)
			}
			if strings.Contains(strings.Join(stages, ","), "Submodules") {
				t.Errorf("stages: %v", stages)
			}
		}
	})
	pinned := h.useLib()
	if l := failed(h.ensure(dir, nil)); l != nil || h.lib(dir) != "lib one" {
		t.Fatalf("%+v, lib says %q", l, h.lib(dir))
	}
	h.commit("lib", "lib two")
	h.useLib()
	r := h.ensure(dir, nil)
	if l := failed(r); l != nil || h.lib(dir) != "lib two" {
		t.Fatalf("%+v, lib says %q", l, h.lib(dir))
	}
	if r.Logs[len(r.Logs)-1].Stage != "Submodules" {
		t.Errorf("the step is not in the logs: %+v", r.Logs)
	}

	t.Run("a pinned commit has that commit's submodules", func(t *testing.T) {
		r := h.ensure(dir, func(o *Ensure) { o.Git.Commit = pinned })
		if l := failed(r); l != nil || h.lib(dir) != "lib one" {
			t.Errorf("%+v, lib says %q", l, h.lib(dir))
		}
	})
	t.Run("one that cannot be fetched fails the run, before its commands", func(t *testing.T) {
		// a new one: a fetch follows only those the checkout has already
		h.git(h.work("app"), "submodule", "add", "-q", h.url("lib"), "more")
		h.git(h.work("app"), "config", "-f", ".gitmodules", "submodule.more.url", h.url("not-there"))
		h.commit("app", "app uses more")
		ran := filepath.Join(h.root, "RAN")
		r := h.ensure(dir, func(o *Ensure) { o.OnPull = &Command{Command: "touch " + ran} })
		if l := failed(r); l == nil || l.Stage != "Submodules" || l.Stderr == "" {
			t.Errorf("green with old submodule code: %+v", r.Logs)
		}
		if exists(ran) {
			t.Error("the commands ran on old submodule code")
		}
	})
}

// The library moved to another address and .gitmodules says so: a checkout made before takes it from there.
func TestASubmoduleThatMoved(t *testing.T) {
	h := newHost(t)
	h.useLib()
	dir, https := filepath.Join(t.TempDir(), "checkout"), false
	g := Source{Provider: h.addr, Repo: "acme/app", Branch: "main", HTTPS: &https}
	ensure := func() Result {
		t.Helper()
		r, err := EnsureRepo(Ensure{Dir: dir, Git: g})
		if err != nil {
			t.Fatal(err)
		}
		for _, l := range r.Logs {
			if !l.Success {
				t.Fatalf("%s: %s", l.Stage, l.Stderr)
			}
		}
		return r
	}
	ensure()
	if err := os.Rename(filepath.Join(h.root, "srv", "acme", "lib.git"), filepath.Join(h.root, "srv", "acme", "moved.git")); err != nil {
		t.Fatal(err)
	}
	h.git(h.work("lib"), "remote", "set-url", "origin", filepath.Join(h.root, "srv", "acme", "moved.git"))
	h.commit("lib", "lib two")
	app := h.work("app")
	h.git(app, "submodule", "set-url", "lib", h.url("moved"))
	h.useLib()
	ensure()
	b, err := os.ReadFile(filepath.Join(dir, "lib", "file"))
	if err != nil || string(b) != "lib two" {
		t.Fatalf("the checkout has %q (%v)", b, err)
	}
}
