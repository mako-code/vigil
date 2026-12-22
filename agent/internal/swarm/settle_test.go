package swarm

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/mako-code/vigil/agent/internal/dockerx"
)

// The swarm waits for ever with a task it has no node for: an update that waits for one is not waited for.
func TestAnUpdateWithATaskThatHasNoNodeEnds(t *testing.T) {
	var placed atomic.Bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/tasks" {
			status := M{"State": "running"}
			if !placed.Load() {
				status = M{"State": "pending", "Err": "no suitable node (max replicas per node limit exceed)"}
			}
			_ = json.NewEncoder(w).Encode([]M{{"Status": M{"State": "running"}}, {"Status": status}})
			return
		}
		state := "updating"
		if placed.Load() {
			state = "completed"
		}
		_ = json.NewEncoder(w).Encode(M{"UpdateStatus": M{"State": state}, "Spec": M{"TaskTemplate": M{"ContainerSpec": M{"StopGracePeriod": 1e8}}}})
	}))
	defer srv.Close()
	t.Setenv("DOCKER_HOST", "tcp://"+strings.TrimPrefix(srv.URL, "http://"))
	d, err := dockerx.Connect()
	if err != nil {
		t.Fatal(err)
	}
	was := settleNowhere
	defer func() { settleNowhere = was }()
	settleNowhere = 600 * time.Millisecond
	w := &Swarm{D: d}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if why, err := w.settle(ctx, "rr"); err != nil || why != "a task of it has no node to run on: no suitable node (max replicas per node limit exceed)" {
		t.Errorf("%q %v", why, err)
	}
	// one that waits a moment for the task before it is no such one
	time.AfterFunc(300*time.Millisecond, func() { placed.Store(true) })
	if why, err := w.settle(ctx, "rr"); err != nil || why != "" {
		t.Errorf("%q %v", why, err)
	}
}
