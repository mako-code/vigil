package proc

import (
	"context"
	"strings"
	"testing"
	"time"
)

// a secret split across two chunks of a long line is still hidden; output streams as it comes.
func TestRedactsAcrossChunks(t *testing.T) {
	const s = "sx4-l10-s3cr3t-value"
	script := "printf '%s' \"$(head -c 9000 /dev/zero | tr '\\0' x)\"" + s[:6] + "; sleep 0.3; printf '%s done\\n' " + s[6:]
	var texts []string
	l := Run("sh", []string{"-c", script}, Options{Stage: "sx4", Emit: func(e any) {
		if o, ok := e.(Out); ok {
			texts = append(texts, o.Text)
		}
	}, Redact: []string{s}})
	if strings.Contains(strings.Join(texts, ""), s) || strings.Contains(l.Stdout, s) || !strings.Contains(l.Stdout, "«secret» done") || !l.Success {
		t.Fatalf("%+v", l)
	}
	if strings.Contains(l.Command, s) {
		t.Fatal("command")
	}
}

func TestCancelAndFailure(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer cancel()
	l := Run("sleep", []string{"5"}, Options{Stage: "x", Ctx: ctx})
	if l.Success || !strings.HasSuffix(l.Stderr, "Cancelled\n") {
		t.Fatalf("%+v", l)
	}
	if l := Run("sh", []string{"-c", "echo out; echo err >&2; exit 3"}, Options{Stage: "x"}); l.Success || l.Stdout != "out\n" || l.Stderr != "err\n" {
		t.Fatalf("%+v", l)
	}
	if l := Run("no-such-command-here", nil, Options{Stage: "x"}); l.Success || l.Stderr == "" {
		t.Fatalf("%+v", l)
	}
	t.Setenv("VIGIL_SECRET_LEAK", "x")
	if l := Run("sh", []string{"-c", "env"}, Options{Stage: "x"}); strings.Contains(l.Stdout, "VIGIL_") {
		t.Fatal("a child saw VIGIL_*")
	}
	if ArgvString("docker", []string{"run", "a b", "it's"}) != `docker run 'a b' 'it'\''s'` {
		t.Fatal(ArgvString("docker", []string{"run", "a b", "it's"}))
	}
}
