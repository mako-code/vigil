package agent

import (
	"encoding/json"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/mako-code/vigil/agent/internal/config"
	"github.com/mako-code/vigil/agent/internal/keys"
	"github.com/mako-code/vigil/agent/internal/protocol"
	"github.com/mako-code/vigil/agent/internal/rpc"
)

func newAgent(t *testing.T, env map[string]string) *Agent {
	t.Helper()
	m := map[string]string{"VIGIL_ROOT_DIR": t.TempDir(), "VIGIL_DOCKER": "off"}
	for k, v := range env {
		m[k] = v
	}
	c, err := config.Read(func(k string) (string, bool) { v, ok := m[k]; return v, ok })
	if err != nil {
		t.Fatal(err)
	}
	a, err := New(c, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatal(err)
	}
	return a
}

func call(t *testing.T, h rpc.Handlers, m string, p any) (any, error) {
	t.Helper()
	b, _ := json.Marshal(p)
	f := h[m]
	if f == nil {
		t.Fatalf("no %s", m)
	}
	return f(&rpc.Call{Method: m, Params: b})
}

func TestDockerOffAnswersEveryDockerCall(t *testing.T) {
	a := newAgent(t, nil)
	h := a.Handlers()
	for _, m := range protocol.Methods {
		if protocol.WorksWithoutDocker(m) {
			continue
		}
		_, err := call(t, h, m, map[string]any{})
		var re *rpc.Error
		if e, ok := err.(*rpc.Error); ok {
			re = e
		}
		if re == nil || re.Code != protocol.DockerOff || re.Message != protocol.DockerOffMessage {
			t.Errorf("%s: %v", m, err)
		}
	}
	r, err := call(t, h, "system.info", map[string]any{})
	if err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(r)
	if !strings.Contains(string(b), `"docker":false`) {
		t.Errorf("system.info: %s", b)
	}
	if _, err := call(t, h, "system.stats", map[string]any{}); err != nil {
		t.Fatal(err)
	}
}

func TestKeyRotation(t *testing.T) {
	// the new key is kept beside the one in use until Core, having pinned it, says to switch
	a := newAgent(t, nil)
	h := a.Handlers()
	before := a.Identity().Pub
	if _, err := call(t, h, "keys.propose", map[string]any{"challenge": "short"}); err == nil {
		t.Fatal("a short challenge was taken")
	}
	r, err := call(t, h, "keys.propose", map[string]any{"challenge": strings.Repeat("c", 32)})
	if err != nil {
		t.Fatal(err)
	}
	prop := r.(map[string]string)
	if !keys.VerifyRotation(prop["public_key"], strings.Repeat("c", 32), prop["proof"]) {
		t.Fatal("the proof does not verify")
	}
	if a.Identity().Pub != before {
		t.Fatal("the agent switched before Core said so")
	}
	// a restart keeps the proposal
	b := newAgentIn(t, a.Config)
	if _, err := call(t, b.Handlers(), "keys.commit", map[string]any{"public_key": "someone else's"}); err == nil {
		t.Fatal("committed a key nobody proposed")
	}
	if _, err := call(t, b.Handlers(), "keys.commit", map[string]any{"public_key": " " + prop["public_key"] + " "}); err != nil {
		t.Fatal(err)
	}
	if b.Identity().Pub != prop["public_key"] {
		t.Fatal("not switched")
	}
	if _, err := os.Stat(filepath.Join(b.Config.KeysDir, "agent.pending.pem")); !os.IsNotExist(err) {
		t.Error("the pending key stayed")
	}
}

func newAgentIn(t *testing.T, c *config.Config) *Agent {
	a, err := New(c, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatal(err)
	}
	return a
}

func TestTrustAndRetireCalls(t *testing.T) {
	core, _ := keys.Generate(nil)
	next, _ := keys.Generate(nil)
	a := newAgent(t, map[string]string{"VIGIL_CORE_PUBLIC_KEYS": core.Pub})
	h := a.Handlers()
	if _, err := call(t, h, "keys.trust_core", map[string]any{"public_key": 5}); err == nil {
		t.Fatal("trusted a number")
	}
	if _, err := call(t, h, "keys.trust_core", map[string]any{"public_key": next.Pub}); err != nil {
		t.Fatal(err)
	}
	r, err := call(t, h, "keys.retire_core", map[string]any{"public_key": core.Pub})
	if err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(r)
	if string(b) != `{"ok":true,"in_setting":true,"trusted":1}` {
		t.Errorf("retire: %s", b)
	}
	if slices.Contains(a.Trust.Trusted(), keys.CoreKey(core.Pub)) {
		t.Error("the retired key is trusted")
	}
}
