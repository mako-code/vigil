package terminals

import (
	"context"
	"encoding/json"
	"os/exec"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/mako-code/vigil/agent/internal/rpc"
)

type events struct {
	mu  sync.Mutex
	all []Data
}

func (e *events) sink(d any) {
	if v, ok := d.(Data); ok {
		e.mu.Lock()
		e.all = append(e.all, v)
		e.mu.Unlock()
	}
}

func (e *events) text(replay bool) string {
	e.mu.Lock()
	defer e.mu.Unlock()
	var b strings.Builder
	for _, d := range e.all {
		if d.Replay == replay {
			b.WriteString(d.Data)
		}
	}
	return b.String()
}

func (e *events) stderr() string {
	e.mu.Lock()
	defer e.mu.Unlock()
	var b strings.Builder
	for _, d := range e.all {
		if d.Stderr {
			b.WriteString(d.Data)
		}
	}
	return b.String()
}

func waitFor(t *testing.T, what string, ok func() bool) {
	t.Helper()
	for end := time.Now().Add(10 * time.Second); time.Now().Before(end); time.Sleep(20 * time.Millisecond) {
		if ok() {
			return
		}
	}
	t.Fatalf("timed out waiting for %s", what)
}

func history(tt *Terminals, name string) string {
	tt.mu.Lock()
	s := tt.sessions[name]
	tt.mu.Unlock()
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.history
}

func TestSessionReplaysItsHistoryAndTakesInput(t *testing.T) {
	tt := New(Settings{DefaultCommand: "sh", Docker: true})
	defer tt.DeleteAll()
	info, err := tt.Create(Spec{Name: "one", Kind: "server", Command: "echo first-line; exec cat"})
	if err != nil {
		t.Fatal(err)
	}
	if info.Name != "one" || info.Kind != "server" || info.Command != "echo first-line; exec cat" {
		t.Fatalf("info: %+v", info)
	}
	waitFor(t, "the first line in the history", func() bool { return strings.Contains(history(tt, "one"), "first-line") })

	// the same name again with Never keeps the session
	again, err := tt.Create(Spec{Name: "one", Kind: "server", Command: "something else"})
	if err != nil || again.Command != info.Command {
		t.Fatalf("a second create replaced the session: %+v %v", again, err)
	}

	var ev events
	ctx, cancel := context.WithCancel(context.Background())
	call := rpc.NewCall(ctx, "terminal.attach", nil, ev.sink)
	done := make(chan Exit, 1)
	go func() {
		e, err := tt.Attach(call, "one", 100, 30)
		if err != nil {
			t.Error(err)
		}
		done <- e
	}()
	waitFor(t, "the replay", func() bool { return strings.Contains(ev.text(true), "first-line") })
	in, _ := json.Marshal(map[string]any{"data": "typed-here\n"})
	call.Input(in)
	waitFor(t, "the typed line back", func() bool { return strings.Contains(ev.text(false), "typed-here") })

	list := tt.List()
	if len(list) != 1 || !list[0].Alive || list[0].StoredSizeKB <= 0 {
		t.Fatalf("list: %+v", list)
	}

	cancel() // the viewer leaves; the session stays
	select {
	case e := <-done:
		if e.ExitCode != nil {
			t.Fatalf("a detach is no exit: %v", *e.ExitCode)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("attach did not end on detach")
	}
	if len(tt.List()) != 1 {
		t.Fatal("the session went with its viewer")
	}
	if n := tt.DeleteAll(); n != 1 || len(tt.List()) != 0 {
		t.Fatalf("delete all: %d, left %d", n, len(tt.List()))
	}
}

func TestRunKeepsStreamsApartAndTheExitStatus(t *testing.T) {
	tt := New(Settings{DefaultCommand: "sh", Docker: true})
	var ev events
	call := rpc.NewCall(context.Background(), "terminal.run", nil, ev.sink)
	r, err := tt.Run(call, "echo to-out; echo to-err >&2; exit 3")
	if err != nil {
		t.Fatal(err)
	}
	if r["exit_code"] != 3 {
		t.Fatalf("exit code: %v", r)
	}
	if !strings.Contains(ev.text(false), "to-out") || !strings.Contains(ev.stderr(), "to-err") || strings.Contains(ev.stderr(), "to-out") {
		t.Fatalf("streams: %+v", ev.all)
	}
}

func TestRefusals(t *testing.T) {
	off := New(Settings{DisableTerminals: true, DisableContainerTerminals: true, Docker: true})
	if _, err := off.Create(Spec{Name: "s", Kind: "server"}); err == nil || !strings.Contains(err.Error(), "VIGIL_DISABLE_TERMINALS") {
		t.Fatalf("server terminal on a disabled agent: %v", err)
	}
	if _, err := off.Create(Spec{Name: "c", Kind: "container", Container: "x"}); err == nil || !strings.Contains(err.Error(), "disabled") {
		t.Fatalf("container terminal on a disabled agent: %v", err)
	}
	if _, err := off.Run(rpc.NewCall(context.Background(), "terminal.run", nil, nil), "true"); err == nil {
		t.Fatal("run on a disabled agent")
	}
	noDocker := New(Settings{DefaultCommand: "sh"})
	if _, err := noDocker.Create(Spec{Name: "c", Kind: "container", Container: "x"}); err == nil {
		t.Fatal("container terminal with Docker off")
	}
	on := New(Settings{DefaultCommand: "sh", Docker: true, Msb: func() string { return "/nonexistent/msb" }})
	for _, name := range []string{"", "-rf", "a b", "../x", strings.Repeat("a", 129)} {
		if _, err := on.Create(Spec{Name: "x", Kind: "sandbox", Container: name}); err == nil {
			t.Fatalf("sandbox name %q taken", name)
		}
	}
	if _, err := on.Create(Spec{Name: "x", Kind: "container"}); err == nil {
		t.Fatal("container terminal with no container")
	}
	if _, err := on.Attach(rpc.NewCall(context.Background(), "terminal.attach", nil, nil), "nobody", 0, 0); err == nil {
		t.Fatal("attach to a session that is not there")
	}
	if markRe.MatchString("abc; rm -rf /") || !markRe.MatchString(randHex(12)) {
		t.Fatal("the reap mark check")
	}
}

func TestRecreateRetiresOnlyThePreviousSession(t *testing.T) {
	tt := New(Settings{})
	defer tt.DeleteAll()
	spec := Spec{Name: "shell", Kind: "server", Command: "exec sh"}
	if _, err := tt.Create(spec); err != nil {
		t.Fatal(err)
	}
	old := tt.sessions[spec.Name]
	// Also clean up the old process if a regression orphaned it.
	defer old.cmd.Process.Kill()
	spec.Recreate = "Always"
	if _, err := tt.Create(spec); err != nil {
		t.Fatal(err)
	}
	select {
	case <-old.done:
	case <-time.After(3 * time.Second):
		t.Fatal("old session still running after replacement")
	}
	tt.mu.Lock()
	current := tt.sessions[spec.Name]
	tt.mu.Unlock()
	if current == nil || current == old {
		t.Fatal("replacement session missing")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	var ev events
	call := rpc.NewCall(ctx, "terminal.execute", nil, ev.sink)
	result, err := tt.Execute(call, spec.Name, "echo replacement-$((6*7))", nil)
	if err != nil || result["exit_code"] != 0 || !strings.Contains(ev.text(false), "replacement-42") {
		t.Fatalf("replacement failed: %v, %v, %q", err, result, ev.text(false))
	}
}

// Whatever a command ends in, the call ends when the command does.
func TestExecuteEndsWhateverTheCommandIs(t *testing.T) {
	for _, shell := range []string{"sh", "bash", "zsh", "dash"} {
		path, err := exec.LookPath(shell)
		if err != nil {
			continue
		}
		tt := New(Settings{})
		if _, err := tt.Create(Spec{Name: "s", Kind: "server", Command: "PS1='> ' exec " + path}); err != nil {
			t.Fatal(err)
		}
		for _, c := range []struct {
			command, out string
			code         int
		}{
			{"echo hi # a comment", "hi", 0}, {"sleep 0 &", "", 0}, {"echo a;", "a", 0}, {"echo it's", "", -1}, {"echo 'one\ntwo'", "one\r\ntwo", 0},
			{"cd /; X=kept", "", 0}, {"echo $PWD-$X", "/-kept", 0}, {"(exit 7)", "", 7}, {"cat <<E\nin here\nE", "in here", 0},
			// longer than a line of the terminal holds, parted at a quote, between lines and inside a letter's bytes
			{"echo '" + strings.Repeat("x é ! $HOME ", 900) + "' | wc -c; (exit 5)", "11701", 5},
			{"X=long; cat <<'E' | tail -n 1\n" + strings.Repeat("!no it's a \\line\n", 400) + "end $X\nE", "end $X", 0}, {"echo $X; set | grep -c vigil_", "long\r\n0", 1},
			// what a line editor takes for a key: a tab at the start of a line and in it, an escape, an erase, an interrupt
			{"if true; then\n\tfor i in 1 2; do\n\t\techo \"n $i\"\n\tdone\nfi", "n 1\r\nn 2", 0},
			{"cat <<E | od -An -c | tr -d ' \\n'\nall:\n\tone\n\t\ttwo\nE", `all:\n\tone\n\t\ttwo\n`, 0},
			{"printf %s 'a\x1b[Ab\x7f\x03\x04\x15\r\t' | od -An -tx1 | tr -d ' \\n'", "611b5b41627f0304150d09", 0},
			{"cat <<'E' | wc -c\n" + strings.Repeat("\t\tit's x\n", 300) + "E", "2700", 0}, {"set | grep -c vigil_", "0", 1},
			{"echo " + strings.Repeat("y ", 900) + "; echo it's", "", -1}, {"echo after", "after", 0},
		} {
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			var ev events
			r, err := tt.Execute(rpc.NewCall(ctx, "terminal.execute", nil, ev.sink), "s", c.command, nil)
			hung := ctx.Err() != nil
			cancel()
			if err != nil || hung || (c.code >= 0 && r["exit_code"] != c.code) || (c.code < 0 && r["exit_code"] == 0) || !strings.Contains(ev.text(false), c.out) {
				t.Errorf("%s: %q: hung %v, %v %v, %q", shell, c.command, hung, r, err, ev.text(false))
			}
		}
		tt.DeleteAll()
	}
}
