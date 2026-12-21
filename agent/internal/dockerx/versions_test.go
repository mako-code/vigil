package dockerx

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
)

func TestVersionsAreAskedAgainUntilDockerAnswers(t *testing.T) {
	versions = Versions{} // kept for the process's life
	var ready atomic.Bool
	var asked atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		asked.Add(1)
		if !ready.Load() {
			http.Error(w, "starting", http.StatusServiceUnavailable)
			return
		}
		_, _ = w.Write([]byte(`{"Version":"29.0.0"}`))
	}))
	defer srv.Close()
	bin := t.TempDir()
	if err := os.WriteFile(filepath.Join(bin, "docker"), []byte("#!/bin/sh\n[ -e "+bin+"/ready ] && echo 5.0.0\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin+":"+os.Getenv("PATH"))
	t.Setenv("DOCKER_HOST", "tcp://"+strings.TrimPrefix(srv.URL, "http://"))
	d, err := Connect()
	if err != nil {
		t.Fatal(err)
	}
	if v := d.Versions(context.Background()); v != (Versions{}) {
		t.Fatalf("before Docker is ready: %+v", v)
	}
	ready.Store(true)
	if err := os.WriteFile(filepath.Join(bin, "ready"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	n := asked.Load()
	for range 3 {
		if v := d.Versions(context.Background()); v != (Versions{"29.0.0", "5.0.0"}) {
			t.Fatalf("once it is: %+v", v)
		}
	}
	if asked.Load() != n+1 {
		t.Errorf("a good answer was asked for %d times", asked.Load()-n)
	}
}
