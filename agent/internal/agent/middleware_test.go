package agent

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/mako-code/vigil/agent/internal/dockerx"
	"github.com/mako-code/vigil/agent/internal/rpc"
)

const S = "we2-s3cr3t-value"
const T = "${{ secrets.WE2_TOKEN }}"

func echo(seen map[string]map[string]any) rpc.Handlers {
	h := rpc.Handlers{}
	for _, m := range []string{"compose.deploy", "compose.run", "compose.run_service", "build.run", "git.ensure", "command.run", "msb.create", "msb.exec", "files.write", "swarm.secret.create", "terminal.execute", "docker.container.create", "system.info", "fails"} {
		h[m] = func(c *rpc.Call) (any, error) {
			var p map[string]any
			_ = json.Unmarshal(c.Params, &p)
			seen[m] = p
			_ = c.Emit(map[string]any{"kind": "out", "text": "printed " + S})
			if m == "fails" {
				return nil, &rpc.Error{Message: "it said " + S, Code: "nope"}
			}
			return map[string]any{"echo": p, "plain": S}, nil
		}
	}
	return h
}

func run(t *testing.T, h rpc.Handlers, m string, p any) (any, []any, error) {
	t.Helper()
	b, _ := json.Marshal(p)
	var events []any
	c := rpc.NewCall(context.Background(), m, b, func(d any) { events = append(events, d) })
	r, err := h[m](c)
	return r, events, err
}

func jsonOf(v any) string { b, _ := json.Marshal(v); return string(b) }

// Agent-local secrets: every field that takes secrets gets the value; nothing that goes back carries it.
func TestLocalSecrets(t *testing.T) {
	t.Setenv("VIGIL_SECRET_WE2_TOKEN", S)
	t.Setenv("VIGIL_SECRET_COMPOSE_COMMAND", "never-this")
	a := newAgent(t, map[string]string{"VIGIL_SECRET_WE2_TOKEN": S, "VIGIL_SECRET_COMPOSE_COMMAND": "never-this"})
	seen := map[string]map[string]any{}
	h := a.withSecrets(echo(seen))
	// a command asks for this agent's own secret as a variable of its process (own_env), never as its text
	const ownCommand = `echo "${VIGIL_SECRET_WE2_TOKEN}"`
	own := map[string]any{"command": ownCommand, "env": map[string]string{"VIGIL_SECRET_WE2_TOKEN": T}, "own_env": map[string]string{"VIGIL_SECRET_WE2_TOKEN": "WE2_TOKEN"}}
	cases := map[string]map[string]any{
		"compose.deploy": {"project": "p", "dir": "d", "files": []string{"compose.yaml"}, "env_files": []string{".env"}, "write": []map[string]string{{"path": "compose.yaml", "contents": "x: " + T}, {"path": ".env", "contents": "A=" + T}}, "extra_args": []string{"--x=" + T}, "wrapper": "w \"${VIGIL_SECRET_WE2_TOKEN}\" [[COMPOSE_COMMAND]]", "wrapper_env": map[string]string{"VIGIL_SECRET_WE2_TOKEN": T}, "wrapper_own_env": map[string]string{"VIGIL_SECRET_WE2_TOKEN": "WE2_TOKEN"}, "before_deploy": own, "verify": map[string]any{"seconds": 5, "health_url": "http://x/?t=" + T}},
		"build.run":      {"build_args": []string{"A=" + T}, "secret_args": []map[string]string{{"id": "s", "value": T}}, "dockerfile_contents": "ARG " + T, "before_build": own},
		"git.ensure":     {"env_file": map[string]string{"path": ".env", "contents": "A=" + T}, "on_clone": own, "on_pull": own},
		"command.run":    {"command": ownCommand, "env": map[string]string{"VIGIL_SECRET_WE2_TOKEN": T}, "own_env": map[string]string{"VIGIL_SECRET_WE2_TOKEN": "WE2_TOKEN"}},
		"msb.create":     {"name": "x", "env": map[string]string{"K": T}, "command": ownCommand, "command_env": map[string]string{"VIGIL_SECRET_WE2_TOKEN": T}, "command_own_env": map[string]string{"VIGIL_SECRET_WE2_TOKEN": "WE2_TOKEN"}, "labels": map[string]string{"l": T}},
	}
	for m, p := range cases {
		r, events, err := run(t, h, m, p)
		if err != nil {
			t.Fatal(m, err)
		}
		got := jsonOf(seen[m])
		if strings.Contains(got, T) && m != "msb.create" {
			t.Errorf("%s: not filled in: %s", m, got)
		}
		if !strings.Contains(got, S) {
			t.Errorf("%s: no value: %s", m, got)
		}
		if strings.Contains(jsonOf(r), S) || !strings.Contains(jsonOf(r), "«secret»") {
			t.Errorf("%s: the result carries it: %s", m, jsonOf(r))
		}
		if strings.Contains(jsonOf(events), S) {
			t.Errorf("%s: an event carries it", m)
		}
		red, _ := seen[m]["redact"].([]any)
		if !strings.Contains(jsonOf(red), S) {
			t.Errorf("%s: no redact list", m)
		}
	}
	if w := seen["compose.deploy"]["wrapper"].(string); !strings.Contains(w, "[[COMPOSE_COMMAND]]") {
		t.Errorf("a secret named COMPOSE_COMMAND replaced the placeholder: %s", w)
	}
	// a sandbox's labels are msb's argv: never filled in
	if !strings.Contains(jsonOf(seen["msb.create"]["labels"]), T) {
		t.Error("labels were filled in")
	}
	// turned off: the text stays, the redaction stays
	_, _, _ = run(t, h, "compose.deploy", map[string]any{"write": []map[string]string{{"path": ".env", "contents": "A=" + T}}, "skip_secret_interp": true})
	if !strings.Contains(jsonOf(seen["compose.deploy"]["write"]), T) {
		t.Error("skip_secret_interp")
	}
	// a one-off command is its executor's own text
	_, _, _ = run(t, h, "msb.exec", map[string]any{"name": "x", "command": "echo " + T})
	if !strings.Contains(jsonOf(seen["msb.exec"]), T) {
		t.Error("msb.exec was filled in")
	}
	for _, m := range []string{"files.write", "swarm.secret.create", "terminal.execute", "docker.container.create"} {
		_, _, _ = run(t, h, m, map[string]any{"contents": T, "data": T, "command": T, "spec": map[string]any{"Env": []string{T}}})
		if strings.Contains(jsonOf(seen[m]), S) {
			t.Errorf("%s was filled in", m)
		}
	}
	_, _, err := run(t, h, "fails", map[string]any{})
	var re *rpc.Error
	if !errors.As(err, &re) || strings.Contains(re.Message, S) || re.Code != "nope" {
		t.Errorf("errors: %v", err)
	}
	r, _, _ := run(t, h, "secrets.list", map[string]any{})
	if jsonOf(r) != `["COMPOSE_COMMAND","WE2_TOKEN"]` {
		t.Errorf("names: %s", jsonOf(r))
	}
}

// this agent's own secrets are never written into a command's text (before: `echo ${{ secrets.X }}` was
// filled in as text, so the value was shell). A command gets one as a variable Core named for it, a name this agent
// does not hold keeps what Core put there, and nothing but a VIGIL_SECRET_ variable is ever set from own_env.
func TestOwnSecretsAreACommandsVariablesNeverItsText(t *testing.T) {
	hostile := "x'; touch /tmp/p27-ran; $(touch /tmp/p27-ran) `id`"
	t.Setenv("VIGIL_SECRET_P27", hostile)
	a := newAgent(t, map[string]string{"VIGIL_SECRET_P27": hostile})
	seen := map[string]map[string]any{}
	h := a.withSecrets(echo(seen))
	ref := "${{ secrets.P27 }}"
	texts := map[string]map[string]any{
		"command.run":    {"command": "echo " + ref},
		"git.ensure":     {"on_clone": map[string]any{"command": "echo " + ref}, "on_pull": map[string]any{"command": "echo " + ref}},
		"build.run":      {"before_build": map[string]any{"command": "echo " + ref}},
		"compose.deploy": {"wrapper": "w " + ref + " [[COMPOSE_COMMAND]]", "before_deploy": map[string]any{"command": "echo " + ref}, "after_deploy": map[string]any{"command": "echo " + ref}},
		"msb.create":     {"name": "x", "command": "echo " + ref},
	}
	texts["compose.run_service"] = map[string]any{"service": "app", "command": "echo " + ref}
	for m, p := range texts {
		if _, _, err := run(t, h, m, p); err != nil {
			t.Fatal(m, err)
		}
		delete(seen[m], "redact")
		if got := jsonOf(seen[m]); strings.Contains(got, "touch") || !strings.Contains(got, ref) {
			t.Errorf("%s: this agent's own secret was written into a command's text: %s", m, got)
		}
	}
	_, _, err := run(t, h, "command.run", map[string]any{
		"command": `echo "${VIGIL_SECRET_P27}" "${VIGIL_SECRET_NOT_HERE}"`,
		"env":     map[string]string{"VIGIL_SECRET_P27": ref, "VIGIL_SECRET_NOT_HERE": "${{ secrets.NOT_HERE }}", "PATH": "/kept"},
		"own_env": map[string]any{"VIGIL_SECRET_P27": "P27", "VIGIL_SECRET_NOT_HERE": "NOT_HERE", "PATH": "P27", "LD_PRELOAD": "P27", "VIGIL_SECRET_BAD": 7},
	})
	if err != nil {
		t.Fatal(err)
	}
	got := seen["command.run"]
	env, _ := got["env"].(map[string]any)
	if env["VIGIL_SECRET_P27"] != hostile || env["VIGIL_SECRET_NOT_HERE"] != "${{ secrets.NOT_HERE }}" {
		t.Errorf("env: %v", env)
	}
	if env["PATH"] != "/kept" || env["LD_PRELOAD"] != nil || env["VIGIL_SECRET_BAD"] != nil {
		t.Errorf("own_env set a variable that is no secret's: %v", env)
	}
	if _, left := got["own_env"]; left {
		t.Error("own_env went on to the handler")
	}
	if c, _ := got["command"].(string); c != `echo "${VIGIL_SECRET_P27}" "${VIGIL_SECRET_NOT_HERE}"` {
		t.Errorf("the command's text changed: %s", c)
	}
	// turned off: nothing of this agent's is handed over
	_, _, _ = run(t, h, "command.run", map[string]any{"command": "true", "own_env": map[string]string{"VIGIL_SECRET_P27": "P27"}, "skip_secret_interp": true})
	if strings.Contains(jsonOf(seen["command.run"]["env"]), "touch") {
		t.Error("skip_secret_interp")
	}
}

// A line a secret cannot be written whole into, of an env file or a compose file, refuses the deploy, naming the variable,
// never the value; any other call goes on without the file (the last deploy's is there).
func TestLocalSecretsRefuseWhatComposeMisreads(t *testing.T) {
	t.Setenv("VIGIL_SECRET_Q", `it's "q"`)
	a := newAgent(t, map[string]string{"VIGIL_SECRET_Q": `it's "q"`})
	h := a.withSecrets(echo(map[string]map[string]any{}))
	for path, contents := range map[string]string{".env": "A=x${{ secrets.Q }}", "compose.yaml": "services: !t${{ secrets.Q }} {}"} {
		p := func() map[string]any {
			return map[string]any{"env_files": []string{".env"}, "write": []map[string]string{{"path": path, "contents": contents}}}
		}
		_, _, err := run(t, h, "compose.deploy", p())
		if err == nil || !strings.Contains(err.Error(), "The secret ${{ secrets.Q }} ") || strings.Contains(err.Error(), `it's`) {
			t.Fatalf("%s: %v", path, err)
		}
		if _, _, err := run(t, h, "compose.run", p()); err != nil {
			t.Fatalf("%s: a stop is refused: %v", path, err)
		}
	}
}

// The agent's own accounts fill the token Core did not send, for its own host only; a registry with no token is dropped.
func TestProviders(t *testing.T) {
	a := newAgent(t, map[string]string{
		"VIGIL_GIT_PROVIDERS":    `[{"domain":"github.com","accounts":[{"username":"bot","token":"ghp_agent"}]}]`,
		"VIGIL_IMAGE_REGISTRIES": `[{"domain":"ghcr.io","accounts":[{"username":"me","token":"reg_agent"}]}]`,
	})
	seen := map[string]map[string]any{}
	h := a.withProviders(echo(seen))
	_, _, _ = run(t, h, "build.run", map[string]any{"git": map[string]any{"repo": "acme/app", "username": "bot"}, "registries": []map[string]any{{"domain": "ghcr.io", "username": "me"}, {"domain": "docker.io", "username": "nobody"}}})
	p := jsonOf(seen["build.run"])
	if !strings.Contains(p, "ghp_agent") || !strings.Contains(p, "reg_agent") || strings.Contains(p, "nobody") {
		t.Fatalf("%s", p)
	}
	_, _, _ = run(t, h, "git.ensure", map[string]any{"git": map[string]any{"repo": "https://evil.example/acme/app", "username": "bot"}})
	if strings.Contains(jsonOf(seen["git.ensure"]), "ghp_agent") {
		t.Fatal("a token went to another host")
	}
	r, _, _ := run(t, h, "providers.list", map[string]any{})
	if strings.Contains(jsonOf(r), "ghp_agent") || !strings.Contains(jsonOf(r), `"username":"bot"`) {
		t.Fatalf("%s", jsonOf(r))
	}
}

// what a killed agent left in temp goes at start, once a day old; links and fresh ones stay.
func TestSweepTemp(t *testing.T) {
	root := t.TempDir()
	old := filepath.Join(os.TempDir(), "vigil-docker-SWEEP1")
	fresh := filepath.Join(os.TempDir(), "vigil-env-SWEEP2")
	other := filepath.Join(os.TempDir(), "something-SWEEP3")
	for _, d := range []string{old, fresh, other} {
		_ = os.MkdirAll(d, 0o700)
		defer os.RemoveAll(d)
	}
	past := time.Now().Add(-25 * time.Hour)
	_ = os.Chtimes(old, past, past)
	_ = os.Chtimes(other, past, past)
	restore := filepath.Join(root, "volume-backups", ".restore", "x.tar.gz")
	_ = os.MkdirAll(filepath.Dir(restore), 0o700)
	_ = os.WriteFile(restore, []byte("s"), 0o600)
	_ = os.Chtimes(restore, past, past)
	gone := SweepTemp(root, "", 24*time.Hour, time.Now())
	if _, err := os.Stat(old); err == nil {
		t.Error("an old one stayed")
	}
	if _, err := os.Stat(fresh); err != nil {
		t.Error("a fresh one went")
	}
	if _, err := os.Stat(other); err != nil {
		t.Error("another name went")
	}
	if _, err := os.Stat(restore); err == nil {
		t.Error("an old restore stayed")
	}
	if len(gone) < 2 {
		t.Errorf("%v", gone)
	}
}

// a run's logs are fitted to one answer; a small answer is left alone; a log tail keeps the newest lines.
func TestFitting(t *testing.T) {
	small := map[string]any{"logs": []map[string]any{{"stage": "x", "stdout": "a"}}}
	if jsonOf(fitLogs(small)) != jsonOf(small) {
		t.Error("a small answer changed")
	}
	big := strings.Repeat("x", 20*1024*1024)
	r := fitLogs(map[string]any{"logs": []map[string]any{{"stage": "a", "stdout": big + "END-A"}, {"stage": "b", "stderr": big + "END-B"}}, "hash": "h"})
	b := jsonOf(r)
	if len(b) > RunAnswer || !strings.Contains(b, "END-A") || !strings.Contains(b, "END-B") || !strings.Contains(b, "the start of this output is not kept") || !strings.Contains(b, `"hash":"h"`) {
		t.Fatalf("%d bytes", len(b))
	}
	ts := int64(1)
	lines := []dockerx.LogLine{{TS: &ts, Stream: "stdout", Text: "old"}, {Stream: "stdout", Text: "new"}}
	if f := FitFrame(lines, 40); len(f) != 1 || f[0].Text != "new" {
		t.Errorf("%+v", f)
	}
	if f := FitFrame([]dockerx.LogLine{{Stream: "stdout", Text: strings.Repeat("y", 100) + "tail"}}, 60); len(f) != 1 || !strings.HasPrefix(f[0].Text, "…") || !strings.HasSuffix(f[0].Text, "tail") {
		t.Errorf("%+v", f)
	}
}

func TestEngineDetection(t *testing.T) {
	cases := []struct {
		info, version map[string]any
		want          string
	}{
		{map[string]any{"ServerVersion": "29.1.0"}, map[string]any{"Version": "29.1.0", "Components": []any{map[string]any{"Name": "Engine"}}}, "docker"},
		{map[string]any{"ServerVersion": "5.2.0"}, map[string]any{"Version": "5.2.0", "Components": []any{map[string]any{"Name": "Podman Engine"}}}, "podman"},
		{map[string]any{"ServerVersion": "4.9.3"}, map[string]any{"Platform": map[string]any{"Name": "Podman Engine"}}, "podman"},
		{map[string]any{}, map[string]any{}, "unknown"},
	}
	for _, c := range cases {
		if got := DetectEngine(c.info, c.version); got != c.want {
			t.Errorf("%v: %s", c, got)
		}
	}
	for ref, ok := range map[string]bool{"nginx": true, "ghcr.io/a/b:1.2": true, "localhost:5000/x:y": true, "Nginx": false, "-x": false, "a@sha256:" + strings.Repeat("a", 64): false} {
		if ValidImageReference(ref) != ok {
			t.Errorf("%s", ref)
		}
	}
	if r, tag := repoAndTag("ghcr.io/a/b"); r != "ghcr.io/a/b" || tag != "latest" {
		t.Error(r, tag)
	}
}
