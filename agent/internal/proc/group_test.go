package proc

import (
	"context"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

// cancelled runs a script that writes its child's pid to $OUT, cancels it, and answers that pid.
func cancelled(t *testing.T, script string) (int, Log) {
	t.Helper()
	out := filepath.Join(t.TempDir(), "pid")
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	pid := 0
	go func() {
		defer cancel()
		for end := time.Now().Add(10 * time.Second); time.Now().Before(end); time.Sleep(10 * time.Millisecond) {
			if b, _ := os.ReadFile(out); strings.HasSuffix(string(b), "\n") {
				return
			}
		}
	}()
	l := Run("sh", []string{"-c", script}, Options{Stage: "x", Ctx: ctx, Env: map[string]string{"OUT": out}})
	b, _ := os.ReadFile(out)
	pid, err := strconv.Atoi(strings.TrimSpace(string(b)))
	if err != nil {
		t.Fatalf("no child: %q %+v", b, l)
	}
	t.Cleanup(func() { _ = syscall.Kill(pid, syscall.SIGKILL) })
	return pid, l
}

func gone(pid int) bool {
	for end := time.Now().Add(2 * time.Second); time.Now().Before(end); time.Sleep(10 * time.Millisecond) {
		if syscall.Kill(pid, 0) != nil {
			return true
		}
	}
	return false
}

func TestCancelStopsWhatTheCommandStarted(t *testing.T) {
	t.Run("a child ends with the shell", func(t *testing.T) {
		t.Parallel()
		start := time.Now()
		pid, l := cancelled(t, `sleep 60 & echo $! > "$OUT"; wait`)
		if !gone(pid) {
			t.Error("the shell's child still runs")
		}
		if l.Success || !strings.HasSuffix(l.Stderr, "Cancelled\n") || time.Since(start) > 4*time.Second {
			t.Errorf("after %s: %+v", time.Since(start), l)
		}
	})
	t.Run("one that ignores SIGTERM is killed, though the shell ended", func(t *testing.T) {
		t.Parallel()
		pid, _ := cancelled(t, `sh -c 'trap "" TERM; echo $$ > "$OUT"; while :; do sleep 0.1; done' > /dev/null 2>&1 & wait`)
		if !gone(pid) {
			t.Error("it still runs")
		}
	})
	t.Run("a command has its time to stop by itself", func(t *testing.T) {
		t.Parallel()
		_, l := cancelled(t, `trap 'sleep 0.5; echo put away; exit 0' TERM; echo $$ > "$OUT"; while :; do sleep 0.1; done`)
		if !strings.Contains(l.Stdout, "put away") {
			t.Errorf("%+v", l)
		}
	})
}

// A script that did its work and left something running in the background has not failed.
func TestABackgroundProcessIsNoFailure(t *testing.T) {
	for name, c := range map[string]struct {
		script string
		ok     bool
	}{
		"exit 0": {`sleep 30 & echo $! > "$OUT"; echo done`, true},
		"exit 3": {`sleep 30 & echo $! > "$OUT"; echo done; exit 3`, false},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			out := filepath.Join(t.TempDir(), "pid")
			l := Run("sh", []string{"-c", c.script}, Options{Stage: "x", Env: map[string]string{"OUT": out}})
			b, _ := os.ReadFile(out)
			if pid, err := strconv.Atoi(strings.TrimSpace(string(b))); err == nil {
				defer func() { _ = syscall.Kill(pid, syscall.SIGKILL) }()
			}
			if l.Success != c.ok || l.Stdout != "done\n" || l.Stderr != "" {
				t.Errorf("%+v", l)
			}
		})
	}
}
