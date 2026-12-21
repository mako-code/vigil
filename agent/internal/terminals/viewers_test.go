package terminals

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/mako-code/vigil/agent/internal/rpc"
)

func typed(s string) json.RawMessage {
	b, _ := json.Marshal(map[string]string{"data": s})
	return b
}

// attached is a viewer of a new session, once the session printed "ready".
func attached(t *testing.T, tt *Terminals, command string) (*rpc.Call, *events, chan Exit) {
	t.Helper()
	if _, err := tt.Create(Spec{Name: "one", Kind: "server", Command: command}); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "ready", func() bool { return strings.Contains(history(tt, "one"), "ready") })
	ev := &events{}
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	c := rpc.NewCall(ctx, "terminal.attach", nil, ev.sink)
	done := make(chan Exit, 1)
	go func() {
		e, _ := tt.Attach(c, "one", 0, 0)
		done <- e
	}()
	waitFor(t, "the replay", func() bool { return strings.Contains(ev.text(true), "ready") })
	return c, ev, done
}

// The goroutine that reads Core's frames hands input over: it must go on whatever the program does.
func TestAPasteIntoABusyTerminalNeverBlocks(t *testing.T) {
	tt := New(Settings{})
	defer tt.DeleteAll()
	c, ev, _ := attached(t, tt, "stty raw -echo; echo ready; exec sleep 60")
	sent := make(chan struct{})
	go func() {
		defer close(sent)
		for range 6 {
			c.Input(typed(strings.Repeat("x", 400*1024)))
		}
	}()
	select {
	case <-sent:
	case <-time.After(3 * time.Second):
		t.Fatal("the reading goroutine is blocked by a paste")
	}
	waitFor(t, "the words in the terminal", func() bool { return strings.Contains(ev.text(false), "left out") })
	if n := strings.Count(ev.text(false), "left out"); n != 1 {
		t.Errorf("said %d times", n)
	}
}

func TestInputKeepsItsOrder(t *testing.T) {
	tt := New(Settings{})
	defer tt.DeleteAll()
	c, ev, _ := attached(t, tt, "stty raw -echo; echo ready; exec cat")
	var want strings.Builder
	for i := range 300 {
		s := fmt.Sprintf("%d:%s;", i, strings.Repeat("y", i))
		want.WriteString(s)
		c.Input(typed(s))
	}
	waitFor(t, "all of it back", func() bool { return len(ev.text(false)) >= want.Len() })
	if ev.text(false) != want.String() {
		t.Error("what came back is not what was typed")
	}
}

// What a session prints, and its end, while a viewer is sent the history.
func TestAttachMissesNothingDuringTheReplay(t *testing.T) {
	tt := New(Settings{})
	defer tt.DeleteAll()
	if _, err := tt.Create(Spec{Name: "one", Kind: "server", Command: "echo ready; read x; echo in-between; exit 7"}); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "ready", func() bool { return strings.Contains(history(tt, "one"), "ready") })
	s := tt.sessions["one"]
	var ev events
	ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
	defer cancel()
	c := rpc.NewCall(ctx, "terminal.attach", nil, func(d any) {
		if v, ok := d.(Data); ok && v.Replay {
			_, _ = s.pty.Write([]byte("\n"))
			waitFor(t, "the session's end", func() bool {
				s.mu.Lock()
				defer s.mu.Unlock()
				return s.exited != nil
			})
		}
		ev.sink(d)
	})
	e, err := tt.Attach(c, "one", 0, 0)
	if err != nil || e.ExitCode == nil || *e.ExitCode != 7 {
		t.Errorf("exit: %+v %v", e, err)
	}
	if !strings.Contains(ev.text(false), "in-between") {
		t.Errorf("output during the replay is lost: replay %q, live %q", ev.text(true), ev.text(false))
	}
}

func TestAttachToABusySessionSeesEachLineOnce(t *testing.T) {
	tt := New(Settings{})
	defer tt.DeleteAll()
	if _, err := tt.Create(Spec{Name: "one", Kind: "server", Command: "stty -opost; i=0; while [ $i -lt 4000 ]; do echo $i; i=$((i+1)); done; read x"}); err != nil {
		t.Fatal(err)
	}
	var want strings.Builder
	for i := range 4000 {
		fmt.Fprintln(&want, i)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	var evs []*events
	for range 20 {
		ev := &events{}
		evs = append(evs, ev)
		go func() { _, _ = tt.Attach(rpc.NewCall(ctx, "terminal.attach", nil, ev.sink), "one", 0, 0) }()
		time.Sleep(time.Millisecond)
	}
	waitFor(t, "the last line", func() bool { return strings.Contains(history(tt, "one"), "3999\n") })
	for i, ev := range evs {
		waitFor(t, "the viewer's last line", func() bool { return strings.Contains(ev.text(true)+ev.text(false), "3999\n") })
		if ev.text(true)+ev.text(false) != want.String() {
			t.Errorf("viewer %d missed or repeated output", i)
		}
	}
}

func TestCancellingARunStopsWhatItStarted(t *testing.T) {
	out := filepath.Join(t.TempDir(), "pid")
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan struct{})
	go func() {
		defer close(done)
		_, _ = New(Settings{}).Run(rpc.NewCall(ctx, "terminal.run", nil, nil), "sleep 60 & echo $! > "+out+"; wait")
	}()
	pid := 0
	waitFor(t, "the child", func() bool {
		b, _ := os.ReadFile(out)
		pid, _ = strconv.Atoi(strings.TrimSpace(string(b)))
		return pid > 0
	})
	defer func() { _ = syscall.Kill(pid, syscall.SIGKILL) }()
	cancel()
	select {
	case <-done:
	case <-time.After(8 * time.Second):
		t.Error("the call did not end")
	}
	for end := time.Now().Add(2 * time.Second); syscall.Kill(pid, 0) == nil; time.Sleep(10 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatal("the command's child still runs on the host")
		}
	}
}
