package volumes

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/mako-code/vigil/agent/internal/dockerx"
)

type box struct {
	running   bool
	startedAt string
	timeout   int
	// autoRemove is --rm
	autoRemove bool
	// policy is its restart policy, vols the volumes it mounts
	policy string
	vols   []string
	// name, label and created are what a list says of it
	name, label string
	created     time.Time
}

// engine is a Docker with some containers, by id; a stop takes stopTakes and goes on when its caller goes away.
type engine struct {
	mu        sync.Mutex
	boxes     map[string]*box
	down      bool
	stopTakes time.Duration
	starts    []string
	// volumes are when each was made, by name
	volumes map[string]string
	// busy are the volumes that cannot be removed
	busy map[string]bool
}

func (e *engine) mounts(b *box) []any {
	out := []any{}
	for _, n := range b.vols {
		out = append(out, map[string]any{"Type": "volume", "Name": n, "RW": b.name == "" || !helperNameRe.MatchString(b.name)})
	}
	return out
}

func (e *engine) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	parts := strings.Split(r.URL.Path, "/")
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.down {
		// no answer at all, as from a socket nobody listens on
		panic(http.ErrAbortHandler)
	}
	if parts[1] == "volumes" {
		made, ok := e.volumes[parts[2]]
		switch {
		case !ok:
			http.Error(w, `{"message":"no such volume"}`, http.StatusNotFound)
		case r.Method == "DELETE" && e.busy[parts[2]]:
			http.Error(w, `{"message":"volume is in use"}`, http.StatusConflict)
		case r.Method == "DELETE":
			delete(e.volumes, parts[2])
			w.WriteHeader(http.StatusNoContent)
		default:
			_ = json.NewEncoder(w).Encode(map[string]any{"Name": parts[2], "CreatedAt": made})
		}
		return
	}
	if parts[2] == "json" {
		list := []any{}
		for id, b := range e.boxes {
			state := "exited"
			if b.running {
				state = "running"
			}
			list = append(list, map[string]any{"Id": id, "Names": []string{"/" + b.name}, "State": state, "Created": b.created.Unix(), "Labels": map[string]string{helperLabel: b.label}, "Mounts": e.mounts(b)})
		}
		_ = json.NewEncoder(w).Encode(list)
		return
	}
	b := e.boxes[parts[2]]
	if b == nil {
		http.Error(w, `{"message":"No such container"}`, http.StatusNotFound)
		return
	}
	if r.Method == "DELETE" {
		delete(e.boxes, parts[2])
		w.WriteHeader(http.StatusNoContent)
		return
	}
	switch parts[3] {
	case "update":
		var x struct{ RestartPolicy restartPolicy }
		_ = json.NewDecoder(r.Body).Decode(&x)
		b.policy = x.RestartPolicy.Name
	case "json":
		_ = json.NewEncoder(w).Encode(map[string]any{"State": map[string]any{"Running": b.running, "StartedAt": b.startedAt}, "Config": map[string]any{"StopTimeout": b.timeout}, "HostConfig": map[string]any{"AutoRemove": b.autoRemove, "RestartPolicy": map[string]any{"Name": b.policy}}, "Mounts": e.mounts(b)})
	case "stop":
		e.mu.Unlock()
		time.Sleep(e.stopTakes)
		e.mu.Lock()
		b.running = false
		w.WriteHeader(http.StatusNoContent)
	case "start":
		if b.running {
			w.WriteHeader(http.StatusNotModified)
			return
		}
		b.running, b.startedAt = true, "later"
		e.starts = append(e.starts, parts[2])
		w.WriteHeader(http.StatusNoContent)
	}
}

func (e *engine) with(f func()) { e.mu.Lock(); defer e.mu.Unlock(); f() }

func (e *engine) runs(id string) bool {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.boxes[id].running
}

func on(t *testing.T, e *engine) *Volumes {
	t.Helper()
	srv := httptest.NewUnstartedServer(e)
	srv.Config.ErrorLog = slog.NewLogLogger(slog.DiscardHandler, slog.LevelError)
	srv.Start()
	t.Cleanup(srv.Close)
	t.Setenv("DOCKER_HOST", "tcp://"+strings.TrimPrefix(srv.URL, "http://"))
	d, err := dockerx.Connect()
	if err != nil {
		t.Fatal(err)
	}
	return New(d, "busybox", t.TempDir(), t.TempDir())
}

func (v *Volumes) noted(t *testing.T) string {
	t.Helper()
	l, err := v.stopped.read()
	if err != nil {
		t.Fatal(err)
	}
	var ids []string
	for _, c := range l {
		ids = append(ids, c.ID)
	}
	return strings.Join(ids, ",")
}

// A call cancelled while Docker is stopping a container still starts it again: a start asked before the stop is
// through would do nothing.
func TestACancelDuringTheStopStillStartsTheContainer(t *testing.T) {
	e := &engine{boxes: map[string]*box{"a": {running: true, startedAt: "first"}, "b": {running: true, startedAt: "first"}}, stopTakes: 300 * time.Millisecond}
	v := on(t, e)
	ctx, cancel := context.WithCancel(context.Background())
	time.AfterFunc(100*time.Millisecond, cancel)
	L := NewSteps(func(any) {})
	stopped, err := v.stopAll(ctx, L, []user{{ID: "a", Name: "a", Running: true}, {ID: "b", Name: "b", Running: true}})
	if err == nil || len(stopped) != 1 {
		t.Fatalf("%v %v", stopped, err)
	}
	if got := v.noted(t); got != "a" {
		t.Errorf("noted %q", got)
	}
	v.release(L, "data", stopped)
	time.Sleep(400 * time.Millisecond)
	if !e.runs("a") || !e.runs("b") || v.noted(t) != "" {
		t.Errorf("a %v, b %v, noted %q", e.runs("a"), e.runs("b"), v.noted(t))
	}
}

func TestNothingIsStoppedThatCannotBeNoted(t *testing.T) {
	e := &engine{boxes: map[string]*box{"a": {running: true}}}
	v := on(t, e)
	v.stopped.path = filepath.Join(os.DevNull, StoppedFile)
	if _, err := v.stopAll(context.Background(), NewSteps(func(any) {}), []user{{ID: "a", Name: "app", Running: true}}); err == nil || !strings.Contains(err.Error(), "app was not stopped") {
		t.Errorf("%v", err)
	}
	if !e.runs("a") {
		t.Error("stopped with no note of it")
	}
}

func TestStartLeft(t *testing.T) {
	e := &engine{down: true, boxes: map[string]*box{
		"stopped":  {startedAt: "first"},
		"by-hand":  {running: true, startedAt: "second"},
		"put-down": {startedAt: "second"}, // started by a person, and stopped again: it stays so
		"stopping": {running: true, startedAt: "first", timeout: 5},
	}}
	v := on(t, e)
	for _, id := range []string{"stopped", "by-hand", "put-down", "stopping", "removed"} {
		if err := v.stopped.change(id, &stoppedContainer{ID: id, Name: id, StartedAt: "first"}); err != nil {
			t.Fatal(err)
		}
	}
	var log strings.Builder
	v.StartLeft(context.Background(), slog.New(slog.NewTextHandler(&log, nil)))
	time.Sleep(200 * time.Millisecond)
	if got := v.noted(t); got != "stopped,by-hand,put-down,stopping,removed" {
		t.Fatalf("with no Docker: %q", got)
	}
	short, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	if v.afterLeft(short) == nil {
		t.Error("a backup did not wait for it")
	}
	e.with(func() { e.down = false })
	time.AfterFunc(3*time.Second, func() { e.with(func() { e.boxes["stopping"].running = false }) })
	if err := v.afterLeft(context.Background()); err != nil {
		t.Fatal(err)
	}
	if !e.runs("stopped") || !e.runs("by-hand") || !e.runs("stopping") || v.noted(t) != "" {
		t.Errorf("%+v, noted %q", e.starts, v.noted(t))
	}
	if e.with(func() {}); len(e.starts) != 2 {
		t.Errorf("started %v", e.starts)
	}
	if strings.Count(log.String(), "again") != 2 || strings.Contains(log.String(), "removed") {
		t.Errorf("log:\n%s", log.String())
	}
}

// Stopping what uses a volume never stops the container Vigil runs in: that would end the backup with everything else.
func TestVigilsOwnContainerIsNotStopped(t *testing.T) {
	e := &engine{boxes: map[string]*box{"a": {running: true}}}
	v := on(t, e)
	stopped, err := v.stopAll(context.Background(), NewSteps(func(any) {}), []user{{ID: "a", Name: "a", Running: true}, {ID: "v", Name: "vigil", Running: true, self: true}})
	if err == nil || !strings.Contains(err.Error(), "vigil is Vigil's own container") || len(stopped) != 0 || !e.runs("a") {
		t.Fatalf("%v %v", stopped, err)
	}
}

// What Docker removes as it stops cannot be started again: nothing is stopped then.
func TestAContainerWithRmIsNotStopped(t *testing.T) {
	e := &engine{boxes: map[string]*box{"a": {running: true}, "once": {running: true, autoRemove: true}}}
	v := on(t, e)
	stopped, err := v.stopAll(context.Background(), NewSteps(func(any) {}), []user{{ID: "a", Name: "a", Running: true}, {ID: "once", Name: "once", Running: true}})
	if err == nil || !strings.Contains(err.Error(), "once was started with --rm") || len(stopped) != 0 || !e.runs("a") || !e.runs("once") {
		t.Fatalf("%v %v", stopped, err)
	}
}
