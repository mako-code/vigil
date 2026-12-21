package agent

import (
	"net/http"
	"net/http/httptest"
	"path"
	"strings"
	"sync"
	"testing"
)

// engine is a stand-in Docker engine: it answers a path with dot segments as Docker does (301 to the cleaned path),
// and keeps every path it was asked.
type engine struct {
	mu    sync.Mutex
	asked []string
	srv   *httptest.Server
}

func newEngine(t *testing.T) *engine {
	t.Helper()
	e := &engine{}
	e.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		e.mu.Lock()
		e.asked = append(e.asked, r.URL.Path)
		e.mu.Unlock()
		if clean := path.Clean(r.URL.Path); clean != r.URL.Path {
			u := *r.URL
			u.Path = clean
			http.Redirect(w, r, u.String(), http.StatusMovedPermanently)
			return
		}
		switch {
		case strings.HasSuffix(r.URL.Path, "/export"):
			// a container's whole filesystem, as a tar
			w.Header().Set("Content-Type", "application/x-tar")
			_, _ = w.Write([]byte(strings.Repeat("x", 1<<20)))
		case strings.HasPrefix(r.URL.Path, "/distribution/"):
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"Descriptor":{"digest":"sha256:` + strings.Repeat("a", 64) + `"}}`))
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(e.srv.Close)
	t.Setenv("DOCKER_HOST", "tcp://"+strings.TrimPrefix(e.srv.URL, "http://"))
	return e
}

func (e *engine) saw(suffix string) bool {
	e.mu.Lock()
	defer e.mu.Unlock()
	for _, p := range e.asked {
		if strings.HasSuffix(p, suffix) {
			return true
		}
	}
	return false
}

func TestImageUpdateCheck(t *testing.T) {
	t.Run("an image update check asks the engine about an image, never for another path of its API", func(t *testing.T) {
		e := newEngine(t)
		a := newAgent(t, map[string]string{"VIGIL_DOCKER": "on"})
		h := a.Handlers()
		for _, image := range []string{
			"../containers/victim/export?x=:1",
			"x/../../containers/victim/export?x=:1",
			"../containers/victim/export#:1",
			"library/alpine:3?all=1",
			"a b:1",
		} {
			r, err := call(t, h, "docker.image.check_update", map[string]any{"image": image})
			if e.saw("/containers/victim/export") {
				t.Fatalf("%q: the engine was asked for a container's export", image)
			}
			m, _ := r.(map[string]any)
			if err == nil && (m == nil || m["error"] == nil || m["update_available"] != false) {
				t.Errorf("%q: not refused: %v", image, r)
			}
		}
		// an image is still asked about
		r, err := call(t, h, "docker.image.check_update", map[string]any{"image": "ghcr.io/acme/web:1.2"})
		if err != nil || !e.saw("/distribution/ghcr.io/acme/web:1.2/json") {
			t.Fatalf("a real reference was not asked about: %v %v %v", r, err, e.asked)
		}
		if m := r.(map[string]any); m["remote"] != "sha256:"+strings.Repeat("a", 64) {
			t.Errorf("remote digest: %v", m)
		}
	})
}

func TestNamesAreNeverFlags(t *testing.T) {
	t.Run("a service of compose.logs is a name, never a flag", func(t *testing.T) {
		newEngine(t)
		a := newAgent(t, map[string]string{"VIGIL_DOCKER": "on"})
		_, err := call(t, a.Handlers(), "compose.logs", map[string]any{"project": "p26", "dir": "p26", "services": []string{"--follow"}})
		if err == nil || !strings.Contains(err.Error(), "is not a service name") {
			t.Fatalf("not refused: %v", err)
		}
	})
}
