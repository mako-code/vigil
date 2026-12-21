package msb

import (
	"encoding/base64"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

// what msb 0.7.11 printed (macOS, measured)
const ls0711 = `[
  {
    "created_at": "2026-11-18T17:05:29.657672+00:00",
    "image": "alpine",
    "name": "vigil-test-probe",
    "status": "Running"
  }
]`
const ps0711 = `{
  "command": "\"sh -c i=0; while true; do echo tick; sleep 2; done\"",
  "cpus": 1,
  "image": "alpine",
  "max_cpus": 1,
  "max_memory_mib": 256,
  "memory_mib": 256,
  "name": "vigil-test-probe",
  "ports": ["127.0.0.1:18089->80/tcp"],
  "status": "Running",
  "thp": "madvise"
}`
const metrics0711 = `{
  "cpu_percent": 0.26430168747901917, "cpus": 1, "disk_read_bytes": 1803264, "disk_write_bytes": 118784,
  "memory_available_bytes": 217575424, "memory_bytes": 50860032, "memory_host_resident_bytes": 29212672,
  "memory_limit_bytes": 268435456, "name": "vigil-test-probe", "net_rx_bytes": 0, "net_tx_bytes": 666, "state": "running",
  "timestamp": "2026-11-18T17:05:36.033+00:00", "upper_free_bytes": 4135198720, "upper_host_allocated_bytes": 3915776,
  "upper_used_bytes": 57344, "uptime_secs": 6.354, "vcpu_time_ns": 89960000
}`

func ms(s string) int64   { t, _ := time.Parse(time.RFC3339Nano, s); return t.UnixMilli() }
func sp(s string) *string { return &s }

func TestListing(t *testing.T) {
	l, ok := ParseListing(sp(ls0711), sp(ps0711))
	if !ok || len(l) != 1 {
		t.Fatalf("%v %v", ok, l)
	}
	x := l[0]
	if x.Name != "vigil-test-probe" || x.Status != "Running" || x.Image != "alpine" || x.Command != "sh -c i=0; while true; do echo tick; sleep 2; done" || *x.MemoryMiB != 256 || !reflect.DeepEqual(x.Ports, []string{"127.0.0.1:18089->80/tcp"}) || *x.CreatedAt != ms("2026-11-18T17:05:29.657672+00:00") {
		t.Fatalf("%+v", x)
	}
	// a warning before the JSON
	if l, _ := ParseListing(sp("warn: MSB_HOME does not support reflink clones\n"+ls0711), nil); l[0].Name != "vigil-test-probe" {
		t.Fatal("warning line")
	}
	// ps alone (ls failed): still a listing; sorted; '-' means none
	ps, _ := ParseListing(nil, sp(`[{"name":"b","status":"Stopped","image":"python:3.12","command":"-","ports":"-"},{"name":"a","status":"Crashed"}]`))
	if ps[0].Name != "a" || ps[1].Name != "b" || ps[1].Command != "" || len(ps[1].Ports) != 0 || ps[0].Image != "" {
		t.Fatalf("%+v", ps)
	}
	if l, ok := ParseListing(sp(""), sp("")); !ok || len(l) != 0 {
		t.Fatal("no sandboxes")
	}
	if _, ok := ParseListing(nil, nil); ok {
		t.Fatal("both failed")
	}
	if l, ok := ParseListing(sp(`[{"status":"Running"}]`), sp("garbage")); !ok || len(l) != 0 {
		t.Fatal("rows without names")
	}
	if ParseJSON(`{"a":1`) != nil {
		t.Fatal("broken JSON")
	}
}

func TestMetrics(t *testing.T) {
	m := ParseMetrics(metrics0711, "vigil-test-probe", 1)
	if m == nil || m.MemoryLimitBytes != 268435456 || m.MemoryBytes != 50860032 || *m.DiskUsedBytes != 57344 || m.UptimeSecs != 6.354 || m.TS != ms("2026-11-18T17:05:36.033+00:00") {
		t.Fatalf("%+v", m)
	}
	if ParseMetrics("["+metrics0711+"]", "vigil-test-probe", 1).CPUs != 1 || ParseMetrics("[]", "x", 1) != nil {
		t.Fatal("list forms")
	}
	if z := ParseMetrics(`{"name":"x"}`, "x", 1); z.CPUPercent != 0 || z.State != "running" || z.TS != 1 {
		t.Fatalf("%+v", z)
	}
}

func TestLogLines(t *testing.T) {
	logs := strings.Join([]string{
		`{"d":"tick 2 bar\n","e":null,"id":1,"s":"stdout","t":"2026-11-18T17:05:32.005Z"}`,
		`{"d":"exit\r\n","e":null,"id":2,"s":"output","t":"2026-11-18T17:06:41.831Z"}`,
		`{"d":"a\nb\n","e":null,"id":3,"s":"stderr","t":"2026-11-18T17:06:46.912Z"}`,
		`{"d":"` + base64.StdEncoding.EncodeToString([]byte("bytes\n")) + `","e":"b64","id":3,"s":"stdout","t":"2026-11-18T17:06:47.000Z"}`,
		`{"d":"--- sandbox started ---\n","s":"system","t":"2026-11-18T17:06:48.000Z"}`,
		`not json at all`,
	}, "\n")
	l := ParseLogLines(logs, true)
	var texts []string
	for _, x := range l {
		texts = append(texts, x.Text)
	}
	if strings.Join(texts, "|") != "tick 2 bar|exit|a|b|bytes|--- sandbox started ---|not json at all" {
		t.Fatalf("%v", texts)
	}
	if l[2].Stream != "stderr" || l[1].Source != "session" || l[5].Source != "system" || *l[0].TS != ms("2026-11-18T17:05:32.005Z") || l[6].TS != nil {
		t.Fatalf("%+v", l)
	}
	// a terminal session is no part of the logs unless asked for
	plain := ParseLogLines(`{"s":"output","id":2,"d":"export TOKEN=pasted-hunter2"}`+"\n"+`{"s":"stdout","id":null,"d":"app"}`, false)
	if len(plain) != 1 || plain[0].Text != "app" {
		t.Fatalf("%+v", plain)
	}
}

func TestDoctor(t *testing.T) {
	rows := ParseDoctor(`  • Platform            macOS aarch64
  • Version             v0.7.11
  • MSB_HOME            /Users/someone/.microsandbox
  ✓ msb                 /Users/someone/.microsandbox/bin/msb
  ✓ libkrunfw           /Users/someone/.microsandbox/bin/../lib/libkrunfw.5.dylib
  ✓ Root clone          reflink supported
  ✓ Architecture        Apple silicon (arm64)
  ✓ Host setup is ready.`)
	if len(rows) != 8 || rows[0].Status != "info" || rows[0].Label != "Platform" || rows[0].Value != "macOS aarch64" {
		t.Fatalf("%+v", rows)
	}
	for _, r := range rows[3:] {
		if r.Status != "pass" {
			t.Fatalf("%+v", r)
		}
	}
	w := ParseDoctor("\x1b[32m  ✓ KVM device          /dev/kvm\x1b[0m\nwarn: MSB_HOME does not support reflink clones\n  → clone=auto will use copies\n  ✗ libkrunfw           missing")
	if w[0].Value != "/dev/kvm" || !reflect.DeepEqual(w[1], DoctorRow{Status: "warn", Label: "MSB_HOME does not support reflink clones", Detail: []string{"clone=auto will use copies"}}) || w[2].Status != "fail" {
		t.Fatalf("%+v", w)
	}
	k := ParseDoctor("  ✗ KVM device          missing\nerror: /dev/kvm is not present\n  → the KVM kernel module is not loaded\n  → in containers or CI, the host must expose /dev/kvm to this environment")
	if !reflect.DeepEqual(k[0], DoctorRow{Status: "fail", Label: "KVM device", Value: "missing", Detail: []string{}}) || len(k[1].Detail) != 2 {
		t.Fatalf("%+v", k)
	}
	if VersionOf("msb 0.7.11") != "0.7.11" || VersionOf("v0.7.16") != "0.7.16" || VersionOf("nothing") != "" {
		t.Fatal("versions")
	}
}

func spec(f func(*CreateSpec)) CreateSpec {
	s := CreateSpec{Name: "vigil-test-a", Image: "alpine", CPUs: 1, MemoryMiB: 512, RootDiskMiB: 4096, Env: map[string]string{}, Network: Network{Enabled: true}}
	if f != nil {
		f(&s)
	}
	return s
}

func TestCreateArgs(t *testing.T) {
	a, _ := CreateArgs(spec(nil), "", "")
	if strings.Join(a, " ") != "create --name vigil-test-a -c 1 -m 512M --root-disk 4096M alpine" {
		t.Fatal(a)
	}
	var labels Labels
	_ = json.Unmarshal([]byte(`{"vigil.sandbox":"abc","team":""}`), &labels)
	full, err := CreateArgs(spec(func(s *CreateSpec) {
		s.Command, s.CPUs, s.MemoryMiB, s.RootDiskMiB, s.Workdir, s.Labels = "python -m http.server 8000", 2, 1024, 0, "/app", labels
		s.Ports, s.Mounts = []string{"8000:8000", "0.0.0.0:53:53/udp"}, []string{"/srv/src:/app:ro", "data:/data"}
		s.IdleTimeoutMinutes, s.MaxDurationMinutes, s.Replace = 10, 120, true
		s.Env = map[string]string{"SECRET": "never-on-the-command-line"}
	}), "/tmp/x/runtime.yaml", "")
	want := "run -d --name vigil-test-a -c 2 -m 1024M -w /app --label vigil.sandbox=abc --label team -p 8000:8000 -p 0.0.0.0:53:53/udp -v /srv/src:/app:ro -v data:/data --idle-timeout 10m --max-duration 120m --replace --runtime-conf /tmp/x/runtime.yaml alpine -- sh -c python -m http.server 8000"
	if err != nil || strings.Join(full, " ") != want {
		t.Fatalf("%v\n%s", err, strings.Join(full, " "))
	}
	tail := func(f func(*CreateSpec), n int) string {
		a, err := CreateArgs(spec(f), "", "")
		if err != nil {
			return err.Error()
		}
		return strings.Join(a[len(a)-n:], " ")
	}
	if got := tail(func(s *CreateSpec) { s.Network = Network{Allow: []string{"example.com", "*.github.com", "10.0.0.0/8"}} }, 5); got != "--net-default-egress deny --net-rule allow@dns,allow@example.com,allow@*.github.com,allow@10.0.0.0/8 alpine" {
		t.Error(got)
	}
	if got := tail(func(s *CreateSpec) {
		s.Network = Network{Enabled: true, Allow: []string{"ignored"}, Deny: []string{"ads.example.com"}}
	}, 3); got != "--net-rule deny@ads.example.com alpine" {
		t.Error(got)
	}
	for what, f := range map[string]func(*CreateSpec){
		"not a sandbox name":                     func(s *CreateSpec) { s.Name = "has space" },
		"Not a network destination":              func(s *CreateSpec) { s.Network = Network{Allow: []string{"a.com,allow@any"}} },
		"No image":                               func(s *CreateSpec) { s.Image = " " },
		"is not an image reference":              func(s *CreateSpec) { s.Image = "--privileged" },
		"only an admin's sandbox may allow them": func(s *CreateSpec) { s.Network = Network{Allow: []string{"meta"}} },
		"A secret cannot go in the ports":        func(s *CreateSpec) { s.Ports, s.Redact = []string{"80:80-s3cret"}, []string{"s3cret"} },
		"A secret cannot go in the labels":       func(s *CreateSpec) { s.Labels, s.Redact = Labels{{"k", "s3cret"}}, []string{"s3cret"} },
	} {
		if _, err := CreateArgs(spec(f), "", ""); err == nil || !strings.Contains(err.Error(), what) {
			t.Errorf("%s: %v", what, err)
		}
	}
	// a command that carries a secret runs from a script msb copies in, never from argv
	sc, _ := CreateArgs(spec(func(s *CreateSpec) { s.Command, s.Redact = "echo s3cret", []string{"s3cret"} }), "", "/tmp/m.sh")
	if strings.Contains(strings.Join(sc, " "), "s3cret") || !strings.Contains(strings.Join(sc, " "), "--script-path vigil-main:/tmp/m.sh") {
		t.Fatal(sc)
	}
	var env map[string]map[string]string
	_ = json.Unmarshal([]byte(EnvConfig(map[string]string{"A": "with \"quotes\" and $dollar\nnewline"})), &env)
	if env["env"]["A"] != "with \"quotes\" and $dollar\nnewline" {
		t.Fatal(env)
	}
	if strings.Join(RelaunchArgs("x", "sleep 1", "/w"), " ") != "exec -d --no-stdin -w /w x -- sh -c sleep 1" {
		t.Fatal("relaunch")
	}
}

func TestHypervisor(t *testing.T) {
	h := func(platform, arch, kvm string, hv bool) Hypervisor {
		return HypervisorOf(platform, arch, func() string { return kvm }, func() bool { return hv })
	}
	if x := h("linux", "x64", "ok", true); !x.OK || x.Kind != "kvm" {
		t.Fatal(x)
	}
	for _, c := range []struct {
		platform, arch, kvm string
		hv                  bool
		code                string
	}{
		{"linux", "x64", "missing", true, "noKvm"}, {"linux", "arm64", "denied", true, "kvmDenied"}, {"darwin", "x64", "", true, "intelMac"},
		{"darwin", "arm64", "", false, "macNoHypervisor"}, {"windows", "x64", "", true, "unsupportedPlatform"},
	} {
		if x := h(c.platform, c.arch, c.kvm, c.hv); x.OK || x.Code != c.code {
			t.Errorf("%+v: %+v", c, x)
		}
	}
	if h("darwin", "arm64", "", true).Kind != "hvf" {
		t.Fatal("hvf")
	}
}

func TestFind(t *testing.T) {
	d := t.TempDir()
	onPath, home := filepath.Join(d, "path"), filepath.Join(d, "home")
	_ = os.MkdirAll(onPath, 0o755)
	_ = os.MkdirAll(filepath.Join(home, ".microsandbox", "bin"), 0o755)
	for _, p := range []string{filepath.Join(onPath, "msb"), filepath.Join(home, ".microsandbox", "bin", "msb")} {
		_ = os.WriteFile(p, []byte("#!/bin/sh\n"), 0o755)
	}
	t.Setenv("MSB_HOME", "")
	t.Setenv("PATH", onPath)
	t.Setenv("HOME", home)
	if Find("") != filepath.Join(onPath, "msb") {
		t.Fatal("PATH")
	}
	t.Setenv("PATH", "/nowhere")
	if Find("") != filepath.Join(home, ".microsandbox", "bin", "msb") {
		t.Fatal("own install")
	}
	t.Setenv("HOME", d)
	if Find("") != "" {
		t.Fatal("none")
	}
	// a setting that names nothing is not quietly replaced by another msb
	t.Setenv("PATH", onPath)
	if Find(filepath.Join(d, "missing")) != "" || Find(filepath.Join(onPath, "msb")) != filepath.Join(onPath, "msb") {
		t.Fatal("setting")
	}
}

func FuzzParsers(f *testing.F) {
	f.Add(ls0711, ps0711)
	f.Add(metrics0711, "warn: x\n[{\"name\":1}]")
	f.Fuzz(func(t *testing.T, a, b string) {
		_, _ = ParseListing(&a, &b)
		_ = ParseMetrics(a, "x", 0)
		_ = ParseLogLines(a, true)
		_ = ParseDoctor(b)
		var l Labels
		_ = json.Unmarshal([]byte(a), &l)
	})
}

// runScript runs a sandbox command's script as the sandbox would (sh on a 0600 file) and answers what it printed.
func runScript(t testing.TB, script string) (string, error) {
	t.Helper()
	f := filepath.Join(t.TempDir(), "main.sh")
	if err := os.WriteFile(f, []byte("#!/bin/sh\n"+script+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command("sh", f)
	cmd.Env = []string{"PATH=" + os.Getenv("PATH")}
	out, err := cmd.Output()
	return string(out), err
}

// a sandbox command's secrets are variables set at the head of its script, each value quoted whole: one
// with quotes, $( ), backticks, ; or line breaks is what the command reads, and runs nothing.
func TestScriptSetsACommandsSecretsAsQuotedVariables(t *testing.T) {
	ran := filepath.Join(t.TempDir(), "RAN")
	for _, v := range []string{
		"plain", "", "'", "''", `'\''`, "x'; touch " + ran + "; '", `x"; touch ` + ran + `; "`, "$(touch " + ran + ")", "`touch " + ran + "`",
		"x\ntouch " + ran + "\n", "x\\", "\\'; touch " + ran + " #", "a b  c\t*", "é ü 日本", "\r\n",
	} {
		s, err := Script(`printf %s "${VIGIL_SECRET_A}${VIGIL_SECRET_B}"`, map[string]string{"VIGIL_SECRET_A": v, "VIGIL_SECRET_B": "|" + v})
		if err != nil {
			t.Fatal(err)
		}
		out, err := runScript(t, s)
		if err != nil || out != v+"|"+v {
			t.Errorf("%q came out as %q (%v)\n%s", v, out, err, s)
		}
		if _, err := os.Stat(ran); err == nil {
			t.Fatalf("%q ran as code\n%s", v, s)
		}
	}
	// only a variable Core names for a secret, and no value an environment cannot hold
	for _, n := range []string{"PATH", "VIGIL_SECRET_", "VIGIL_SECRET_A B", "VIGIL_SECRET_A=x", "VIGIL_SECRET_A;id", "X\nVIGIL_SECRET_A"} {
		if _, err := Script("true", map[string]string{n: "v"}); err == nil {
			t.Errorf("the variable name %q was taken", n)
		}
	}
	if _, err := Script("true", map[string]string{"VIGIL_SECRET_A": "a\x00b"}); err == nil {
		t.Error("a NUL was taken")
	}
	if s, _ := Script("echo hi", nil); s != "echo hi" {
		t.Errorf("no variables: %q", s)
	}
	// such a command never goes on msb's command line: without its file there are no arguments at all
	if _, err := CreateArgs(CreateSpec{Name: "x", Image: "alpine", Command: "echo", CommandEnv: map[string]string{"VIGIL_SECRET_A": "v"}}, "", ""); err == nil {
		t.Error("a command with secrets was put on msb's command line")
	}
}

// FuzzScript: whatever a value holds, the script sets it and the command reads it back whole.
func FuzzScript(f *testing.F) {
	for _, s := range []string{"", "'", "a'b", `\'`, "$(id)", "`id`", "x\ny", "'\\''", "\\", "a\\\nb", "$'x'", "\"", "#", "!"} {
		f.Add(s)
	}
	f.Fuzz(func(t *testing.T, v string) {
		s, err := Script(`printf %s "$VIGIL_SECRET_F"`, map[string]string{"VIGIL_SECRET_F": v})
		if strings.ContainsRune(v, 0) {
			if err == nil {
				t.Fatal("a NUL was taken")
			}
			return
		}
		if err != nil {
			t.Fatal(err)
		}
		// a shell keeps a variable's bytes as they are, whatever they are
		out, err := runScript(t, s)
		if err != nil || out != v {
			t.Fatalf("%q came out as %q (%v)", v, out, err)
		}
	})
}
