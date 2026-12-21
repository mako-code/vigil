package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/mako-code/vigil/agent/internal/handshake"
	"github.com/mako-code/vigil/agent/internal/keys"
	"github.com/mako-code/vigil/agent/internal/rpc"
	"github.com/mako-code/vigil/agent/internal/wsconn"
)

// The test's own binary is the agent when it is started with this set: a signal then ends a real process.
func TestMain(m *testing.M) {
	if os.Getenv("AGENT_UNDER_TEST") == "1" {
		os.Exit(run())
	}
	os.Exit(m.Run())
}

// docker is an engine with one container, app, that uses the volume data.
type docker struct {
	mu      sync.Mutex
	running bool
	started int
}

func (d *docker) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	d.mu.Lock()
	defer d.mu.Unlock()
	answer := func(v any) { _ = json.NewEncoder(w).Encode(v) }
	state := map[bool]string{true: "running", false: "exited"}[d.running]
	switch r.URL.Path {
	case "/volumes/data":
		answer(map[string]any{"Name": "data", "Driver": "local"})
	case "/containers/json":
		answer([]any{map[string]any{"Id": "app-id", "Names": []string{"/app"}, "State": state, "Mounts": []any{map[string]any{"Type": "volume", "Name": "data"}}}})
	case "/containers/app-id/json":
		answer(map[string]any{"State": map[string]any{"Running": d.running, "StartedAt": fmt.Sprint("start ", d.started)}})
	case "/containers/app-id/stop":
		d.running = false
		w.WriteHeader(http.StatusNoContent)
	case "/containers/app-id/start":
		if d.running {
			w.WriteHeader(http.StatusNotModified)
			return
		}
		d.running = true
		d.started++
		w.WriteHeader(http.StatusNoContent)
	default:
		answer(map[string]any{})
	}
}

func (d *docker) up() bool { d.mu.Lock(); defer d.mu.Unlock(); return d.running }

// The docker command: a helper that runs until it is removed, which takes a moment, as Docker does.
const dockerCLI = `#!/bin/sh
case "$1" in
run) trap '' TERM; echo $$ > "$FAKE/$4.tmp"; mv "$FAKE/$4.tmp" "$FAKE/$4"; while :; do sleep 0.1; done;;
rm) sleep 1; [ -e "$FAKE/$3" ] && kill -9 "$(cat "$FAKE/$3")"; exit 0;;
esac
`

type stand struct {
	t    *testing.T
	d    *docker
	root string
	port int
	env  []string
	out  *bytes.Buffer
	cmd  *exec.Cmd
	core *keys.Identity
}

func newStand(t *testing.T) *stand {
	t.Helper()
	s := &stand{t: t, d: &docker{running: true}, root: t.TempDir()}
	srv := httptest.NewServer(s.d)
	t.Cleanup(srv.Close)
	bin := t.TempDir()
	if err := os.WriteFile(filepath.Join(bin, "docker"), []byte(dockerCLI), 0o755); err != nil {
		t.Fatal(err)
	}
	fake := t.TempDir()
	t.Cleanup(func() {
		// a helper whose agent was killed
		names, _ := filepath.Glob(filepath.Join(fake, "vigil-vol-*"))
		for _, f := range names {
			b, _ := os.ReadFile(f)
			_ = exec.Command("kill", "-9", strings.TrimSpace(string(b))).Run()
		}
	})
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	s.port = l.Addr().(*net.TCPAddr).Port
	l.Close()
	s.core, _ = keys.Generate(nil)
	s.env = append(os.Environ(), "AGENT_UNDER_TEST=1", "FAKE="+fake, "PATH="+bin+":"+os.Getenv("PATH"),
		"DOCKER_HOST=tcp://"+strings.TrimPrefix(srv.URL, "http://"), "VIGIL_ROOT_DIR="+s.root, "VIGIL_BIND=127.0.0.1",
		fmt.Sprintf("VIGIL_PORT=%d", s.port), "VIGIL_CORE_PUBLIC_KEYS="+s.core.Pub)
	return s
}

func (s *stand) start() {
	s.t.Helper()
	s.out = &bytes.Buffer{}
	s.cmd = exec.Command(os.Args[0])
	s.cmd.Env, s.cmd.Stdout, s.cmd.Stderr = s.env, s.out, s.out
	// what the agent leaves running holds no pipe of ours open
	s.cmd.WaitDelay = time.Second
	if err := s.cmd.Start(); err != nil {
		s.t.Fatal(err)
	}
	p := s.cmd.Process
	s.t.Cleanup(func() { _ = p.Kill() })
}

func (s *stand) until(what string, ok func() bool) {
	s.t.Helper()
	for end := time.Now().Add(15 * time.Second); time.Now().Before(end); time.Sleep(20 * time.Millisecond) {
		if ok() {
			return
		}
	}
	s.t.Fatalf("timed out waiting for %s", what)
}

// backup asks for a backup that stops app, and comes back once app is stopped and the volume is being read.
func (s *stand) backup() {
	s.t.Helper()
	var ws *websocket.Conn
	s.until("the agent", func() bool {
		var err error
		ws, _, err = websocket.Dial(context.Background(), fmt.Sprintf("ws://127.0.0.1:%d/", s.port), nil)
		return err == nil
	})
	sess, err := handshake.Dial(context.Background(), wsconn.New(ws), s.core, handshake.DialOptions{Role: "core", Version: "0.1.0", Trust: func(string) bool { return true }})
	if err != nil {
		s.t.Fatal(err)
	}
	reading := make(chan struct{})
	var once sync.Once
	go func() {
		_, _ = sess.Peer.Call(context.Background(), "volume.backup", map[string]any{"name": "data", "server": map[string]string{"id": "s"}, "stamp": "20261221T120000Z-abcd", "destination": "local", "stop": true},
			rpc.CallOptions{OnEvent: func(b json.RawMessage) {
				if strings.Contains(string(b), `"Back up"`) {
					once.Do(func() { close(reading) })
				}
			}})
	}()
	select {
	case <-reading:
	case <-time.After(10 * time.Second):
		s.t.Fatal("no backup")
	}
	if s.d.up() {
		s.t.Fatal("app was not stopped")
	}
}

func (s *stand) note() string { return filepath.Join(s.root, "stopped-containers.json") }

func TestAnAgentToldToStopStartsWhatABackupStopped(t *testing.T) {
	s := newStand(t)
	s.start()
	s.backup()
	at := time.Now()
	_ = s.cmd.Process.Signal(syscall.SIGTERM)
	_ = s.cmd.Wait()
	if !s.d.up() {
		t.Errorf("app is still stopped after the agent ended\n%s", s.out)
	}
	if took := time.Since(at); took > 9*time.Second {
		t.Errorf("it took %s; Docker kills after 10 s", took)
	}
	if _, err := os.Stat(s.note()); !os.IsNotExist(err) {
		t.Errorf("the note is still there: %v", err)
	}
}

// Core's own agent ends with Core, whose end closes the agent's log too: a line written then must not end the agent
// before it put things right.
func TestAnAgentWhoseCoreDiedStartsWhatABackupStopped(t *testing.T) {
	s := newStand(t)
	s.env = append(s.env, "VIGIL_EXIT_WITH_STDIN=1")
	r, w, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	s.cmd = exec.Command(os.Args[0])
	s.cmd.Env, s.cmd.Stdout, s.cmd.Stderr = s.env, w, w
	in, err := s.cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := s.cmd.Start(); err != nil {
		t.Fatal(err)
	}
	p := s.cmd.Process
	t.Cleanup(func() { _ = p.Kill() })
	w.Close()
	s.backup()
	r.Close()
	in.Close()
	if err := s.cmd.Wait(); err != nil {
		t.Errorf("the agent ended with %v", err)
	}
	if !s.d.up() {
		t.Error("app is still stopped")
	}
}

func TestAKilledAgentStartsWhatABackupStoppedWhenItIsBack(t *testing.T) {
	s := newStand(t)
	s.start()
	s.backup()
	_ = s.cmd.Process.Kill()
	_ = s.cmd.Wait()
	if s.d.up() {
		t.Fatal("app runs already")
	}
	if st, err := os.Stat(s.note()); err != nil || st.Mode().Perm() != 0o600 {
		t.Errorf("the note: %v %v", st, err)
	}
	s.start()
	s.until("app to run again", s.d.up)
	s.until("the note to go", func() bool { _, err := os.Stat(s.note()); return os.IsNotExist(err) })
	_ = s.cmd.Process.Signal(syscall.SIGTERM)
	_ = s.cmd.Wait()
	if !strings.Contains(s.out.String(), "Started app again") {
		t.Errorf("not logged:\n%s", s.out)
	}
}
