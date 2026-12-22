package agent

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/mako-code/vigil/agent/internal/config"
	"github.com/mako-code/vigil/agent/internal/proc"
	"github.com/mako-code/vigil/agent/internal/rpc"
	"github.com/mako-code/vigil/agent/internal/self"
)

// Stopping (or restarting, or pausing) every container never touches the one Vigil runs in, and says so; and many
// containers that take their time do not take it one after the other.
func TestAnActionOnEveryContainerLeavesVigilAlone(t *testing.T) {
	var mu sync.Mutex
	var asked []string
	names := []string{"vigil"}
	for _, c := range "abcdefghijklmnop" {
		names = append(names, "app-"+string(c))
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/containers/json" {
			var list []map[string]any
			for _, n := range names {
				list = append(list, map[string]any{"Id": n, "Names": []string{"/" + n}, "State": "running"})
			}
			_ = json.NewEncoder(w).Encode(list)
			return
		}
		time.Sleep(100 * time.Millisecond)
		mu.Lock()
		asked = append(asked, r.URL.Path)
		mu.Unlock()
		w.WriteHeader(http.StatusNoContent)
	}))
	defer srv.Close()
	t.Setenv("DOCKER_HOST", "tcp://"+strings.TrimPrefix(srv.URL, "http://"))
	self.Set(self.Marks{Said: "vigil"})
	defer self.Set(self.Marks{})
	a, err := New(&config.Config{Docker: true, RootDir: t.TempDir(), KeysDir: t.TempDir()}, slog.New(slog.DiscardHandler))
	if err != nil {
		t.Fatal(err)
	}
	for _, action := range []string{"stop", "restart", "pause"} {
		asked = nil
		t0 := time.Now()
		r, err := a.Handlers()["docker.containers.action"](rpc.NewCall(context.Background(), "docker.containers.action", json.RawMessage(`{"action":"`+action+`"}`), nil))
		if err != nil {
			t.Fatal(err)
		}
		logs := r.([]proc.Log)
		if len(asked) != 16 || strings.Contains(strings.Join(asked, " "), "vigil") || len(logs) != 17 || !strings.Contains(logs[16].Stdout, "vigil is Vigil's own container") || logs[0].Command != "docker "+action+" app-a" {
			t.Fatalf("%s: %v\n%+v", action, asked, logs)
		}
		if took := time.Since(t0); took > time.Second {
			t.Errorf("%s: one after the other (%s)", action, took)
		}
	}
}

// "Every container" is one between two starts of a restart loop too, and a paused one when they are stopped.
func TestStoppingEveryContainerStopsRestartLoops(t *testing.T) {
	var mu sync.Mutex
	var asked []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/containers/json" {
			var list []map[string]any
			for _, state := range []string{"running", "restarting", "paused", "exited", "created"} {
				list = append(list, map[string]any{"Id": state, "Names": []string{"/" + state}, "State": state})
			}
			_ = json.NewEncoder(w).Encode(list)
			return
		}
		mu.Lock()
		asked = append(asked, r.URL.Path)
		mu.Unlock()
		w.WriteHeader(http.StatusNoContent)
	}))
	defer srv.Close()
	t.Setenv("DOCKER_HOST", "tcp://"+strings.TrimPrefix(srv.URL, "http://"))
	a, err := New(&config.Config{Docker: true, RootDir: t.TempDir(), KeysDir: t.TempDir()}, slog.New(slog.DiscardHandler))
	if err != nil {
		t.Fatal(err)
	}
	for action, want := range map[string]string{"stop": "paused restarting running", "restart": "restarting running", "pause": "running", "unpause": "paused"} {
		asked = nil
		if _, err := a.containersAction(context.Background(), namesParams{Action: action}); err != nil {
			t.Fatal(err)
		}
		slices.Sort(asked)
		var got []string
		for _, p := range asked {
			got = append(got, strings.Split(p, "/")[2])
		}
		if strings.Join(got, " ") != want {
			t.Errorf("%s: %v", action, got)
		}
	}
}
