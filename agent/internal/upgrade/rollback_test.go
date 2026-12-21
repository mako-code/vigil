package upgrade

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/mako-code/vigil/agent/internal/dockerx"
)

// engine is a Docker with one container on it, the one being upgraded; refuse names the calls that fail (each once).
type engine struct {
	mu      sync.Mutex
	name    string
	running bool
	refuse  map[string]bool
}

func (e *engine) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	e.mu.Lock()
	defer e.mu.Unlock()
	what := r.URL.Path[strings.LastIndex(r.URL.Path, "/")+1:]
	if e.refuse[what] {
		delete(e.refuse, what)
		http.Error(w, `{"message":"refused by the test"}`, http.StatusInternalServerError)
		return
	}
	switch {
	case what == "json" && r.URL.Path == "/containers/"+id+"/json":
		_ = json.NewEncoder(w).Encode(map[string]any{"Id": id, "Name": "/" + e.name, "Image": "sha256:old", "Config": map[string]any{}, "HostConfig": map[string]any{}, "State": map[string]any{"Running": e.running}})
	case what == "stop":
		e.running = false
		w.WriteHeader(http.StatusNoContent)
	case what == "start":
		e.running = true
		w.WriteHeader(http.StatusNoContent)
	case what == "rename":
		to := r.URL.Query().Get("name")
		if to == e.name {
			// as Docker does
			http.Error(w, `{"message":"Renaming a container with the same name as its current name"}`, http.StatusBadRequest)
			return
		}
		e.name = to
		w.WriteHeader(http.StatusNoContent)
	default:
		http.Error(w, `{"message":"no such thing"}`, http.StatusNotFound)
	}
}

// A new Core that can be neither stopped nor removed still has the database open: nothing is put back under it, and no
// second Core is started beside it.
func TestNoRollbackUnderACoreThatStillRuns(t *testing.T) {
	data := t.TempDir()
	db := filepath.Join(data, "vigil.db")
	if err := os.WriteFile(db, []byte("before"), 0o600); err != nil {
		t.Fatal(err)
	}
	e := &engine{name: "vigil-core", running: true, refuse: map[string]bool{}}
	stuck := false
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/containers/create":
			_, _ = w.Write([]byte(`{"Id":"new"}`))
		case r.URL.Path == "/containers/new/start":
			_ = os.WriteFile(db, []byte("the new Core's"), 0o600)
			stuck = true
			http.Error(w, "{}", http.StatusInternalServerError)
		case r.URL.Path == "/containers/new/json":
			_, _ = w.Write([]byte(`{"Id":"new","State":{"Running":true}}`))
		case strings.HasPrefix(r.URL.Path, "/containers/new"):
			http.Error(w, "{}", http.StatusInternalServerError)
		default:
			e.ServeHTTP(w, r)
		}
	}))
	defer srv.Close()
	t.Setenv("DOCKER_HOST", "tcp://"+strings.TrimPrefix(srv.URL, "http://"))
	d, err := dockerx.Connect()
	if err != nil {
		t.Fatal(err)
	}
	if code := helper(context.Background(), d, Plan{Container: id, Name: "vigil-core", Image: "img", Version: "2.0.0", Kind: "core", DataDir: data, GraceMS: 1, TimeoutS: 1}); code != 1 || !stuck {
		t.Fatalf("exit code %d", code)
	}
	if b, _ := os.ReadFile(db); string(b) != "the new Core's" || e.running {
		t.Errorf("database %q, old container running %v", b, e.running)
	}
	if b, _ := os.ReadFile(filepath.Join(data, "upgrade", "before", "vigil.db")); string(b) != "before" {
		t.Errorf("the copy: %q", b)
	}
}

// Whatever goes wrong after the old container was stopped, it runs again under its own name, and the database is as
// it was.
func TestEveryErrorAfterTheStopBringsTheOldContainerBack(t *testing.T) {
	for name, set := range map[string]func(t *testing.T, e *engine, data string){
		"the stop is refused":   func(_ *testing.T, e *engine, _ string) { e.refuse["stop"] = true },
		"the rename is refused": func(_ *testing.T, e *engine, _ string) { e.refuse["rename"] = true },
		"no folder for the copy": func(t *testing.T, _ *engine, data string) {
			if err := os.WriteFile(filepath.Join(data, "upgrade"), nil, 0o600); err != nil {
				t.Fatal(err)
			}
		},
		"the copy is cut short": func(t *testing.T, _ *engine, data string) {
			// a folder of that name opens and does not read: vigil.db is copied, the next file fails
			if err := os.Mkdir(filepath.Join(data, "vigil.db-wal"), 0o700); err != nil {
				t.Fatal(err)
			}
		},
		"the new container is refused": func(_ *testing.T, e *engine, _ string) { e.refuse["create"] = true },
	} {
		t.Run(name, func(t *testing.T) {
			data := t.TempDir()
			for f, words := range map[string]string{"vigil.db": "the database", "vigil.db-shm": "shared"} {
				if err := os.WriteFile(filepath.Join(data, f), []byte(words), 0o600); err != nil {
					t.Fatal(err)
				}
			}
			e := &engine{name: "vigil-core", running: true, refuse: map[string]bool{}}
			set(t, e, data)
			_, walErr := os.Stat(filepath.Join(data, "vigil.db-wal"))
			srv := httptest.NewServer(e)
			defer srv.Close()
			t.Setenv("DOCKER_HOST", "tcp://"+strings.TrimPrefix(srv.URL, "http://"))
			d, err := dockerx.Connect()
			if err != nil {
				t.Fatal(err)
			}
			code := helper(context.Background(), d, Plan{Container: id, Name: "vigil-core", Image: "img", Version: "2.0.0", Kind: "core", DataDir: data, GraceMS: 1, TimeoutS: 1})
			if code != 1 {
				t.Errorf("exit code %d", code)
			}
			if !e.running || e.name != "vigil-core" {
				t.Errorf("the old container: running %v, named %s", e.running, e.name)
			}
			for f, words := range map[string]string{"vigil.db": "the database", "vigil.db-shm": "shared"} {
				if b, err := os.ReadFile(filepath.Join(data, f)); err != nil || string(b) != words {
					t.Errorf("%s: %q %v", f, b, err)
				}
			}
			if _, err := os.Stat(filepath.Join(data, "vigil.db-wal")); os.IsNotExist(err) != os.IsNotExist(walErr) {
				t.Errorf("vigil.db-wal was %v and is %v", walErr, err)
			}
			if b, err := os.ReadFile(filepath.Join(data, "upgrade", "result.json")); err == nil {
				var r Result
				if json.Unmarshal(b, &r) != nil || r.OK || r.RolledBack == nil || !*r.RolledBack {
					t.Errorf("result: %s", b)
				}
			}
		})
	}
}
