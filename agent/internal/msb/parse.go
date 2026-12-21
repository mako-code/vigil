// Package msb is microsandbox on this host: the agent drives the `msb` CLI. Each
// sandbox is a libkrun microVM booted from an OCI image; named sandboxes persist across stop and start. msb's JSON is
// read with tolerance (progress lines before it, one object where a list was expected, fields missing or renamed
// between releases) by the pure parsers in this file. Secrets never go on msb's command line: a
// sandbox's environment goes in a 0600 runtime config file, a command that carries one in a 0600 script or on stdin.
package msb

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/mako-code/vigil/agent/internal/dockerx"
	"github.com/mako-code/vigil/agent/internal/js"
)

var jsonStart = regexp.MustCompile(`(?m)^[\[{]`)

// ParseJSON is msb's JSON (progress or warning lines may come before it), or nil.
func ParseJSON(s string) any {
	t := js.Trim(s)
	if t == "" {
		return nil
	}
	var v any
	if json.Unmarshal([]byte(t), &v) == nil {
		return v
	}
	loc := jsonStart.FindStringIndex(t)
	if loc == nil || loc[0] <= 0 {
		return nil
	}
	if json.Unmarshal([]byte(t[loc[0]:]), &v) == nil {
		return v
	}
	return nil
}

func asArray(v any) []any {
	switch x := v.(type) {
	case nil:
		return nil
	case []any:
		return x
	}
	return []any{v}
}

func num(v any) *float64 {
	switch x := v.(type) {
	case float64:
		if !math.IsInf(x, 0) && !math.IsNaN(x) {
			return &x
		}
	case string:
		if js.Trim(x) != "" {
			if f := js.Number(x); !math.IsNaN(f) && !math.IsInf(f, 0) {
				return &f
			}
		}
	}
	return nil
}

func str(v any) (string, bool) { s, ok := v.(string); return s, ok }

func obj(v any) map[string]any { m, _ := v.(map[string]any); return m }

// DateMs is Date.parse of what msb writes (RFC 3339), or false.
func DateMs(v any) (int64, bool) {
	s, ok := v.(string)
	if !ok {
		return 0, false
	}
	for _, layout := range []string{time.RFC3339Nano, "2006-01-02 15:04:05.999999999Z07:00", "2006-01-02T15:04:05.999999999", "2006-01-02"} {
		if t, err := time.Parse(layout, s); err == nil {
			return t.UnixMilli(), true
		}
	}
	return 0, false
}

// Sandbox is an MsbSandbox.
type Sandbox struct {
	Name         string   `json:"name"`
	Image        string   `json:"image"`
	Status       string   `json:"status"`
	Command      string   `json:"command,omitempty"`
	CPUs         *float64 `json:"cpus,omitempty"`
	MaxCPUs      *float64 `json:"max_cpus,omitempty"`
	MemoryMiB    *float64 `json:"memory_mib,omitempty"`
	MaxMemoryMiB *float64 `json:"max_memory_mib,omitempty"`
	Ports        []string `json:"ports"`
	CreatedAt    *int64   `json:"created_at,omitempty"`
}

var quoted = regexp.MustCompile(`(?s)^"(.*)"$`)
var portSplit = regexp.MustCompile(`,\s*`)

// ParseListing is `msb ls --format json` and `msb ps -a --format json` as one list. Either may be missing (the call
// failed); both missing is no listing (false).
func ParseListing(ls, ps *string) ([]Sandbox, bool) {
	rows := func(p *string) ([]any, bool) {
		if p == nil {
			return nil, false
		}
		if js.Trim(*p) == "" {
			return []any{}, true
		}
		v := ParseJSON(*p)
		if v == nil {
			return nil, false
		}
		return asArray(v), true
	}
	lsRows, lsOK := rows(ls)
	psRows, psOK := rows(ps)
	if !lsOK && !psOK {
		return nil, false
	}
	out := map[string]*Sandbox{}
	for _, r := range lsRows {
		ro := obj(r)
		name, _ := str(ro["name"])
		if name == "" {
			continue
		}
		img, _ := str(ro["image"])
		st, ok := str(ro["status"])
		if !ok {
			st = "Stopped"
		}
		sb := &Sandbox{Name: name, Image: img, Status: st, Ports: []string{}}
		if at, ok := DateMs(ro["created_at"]); ok {
			sb.CreatedAt = &at
		}
		out[name] = sb
	}
	for _, r := range psRows {
		ro := obj(r)
		name, _ := str(ro["name"])
		if name == "" {
			continue
		}
		cur := out[name]
		if cur == nil {
			cur = &Sandbox{Name: name, Status: "Stopped", Ports: []string{}}
			out[name] = cur
		}
		if cur.Image == "" {
			if img, ok := str(ro["image"]); ok && img != "-" {
				cur.Image = img
			}
		}
		if st, ok := str(ro["status"]); ok {
			cur.Status = st
		}
		if c, ok := str(ro["command"]); ok {
			c = quoted.ReplaceAllString(js.Trim(c), "$1")
			if c != "" && c != "-" {
				cur.Command = c
			}
		}
		if v := num(ro["cpus"]); v != nil {
			cur.CPUs = v
		}
		if v := num(ro["max_cpus"]); v != nil {
			cur.MaxCPUs = v
		}
		if v := num(ro["memory_mib"]); v != nil {
			cur.MemoryMiB = v
		}
		if v := num(ro["max_memory_mib"]); v != nil {
			cur.MaxMemoryMiB = v
		}
		switch p := ro["ports"].(type) {
		case []any:
			ports := []string{}
			for _, x := range p {
				if s, ok := x.(string); ok {
					ports = append(ports, s)
				}
			}
			cur.Ports = ports
		case string:
			if p != "-" {
				ports := []string{}
				for _, x := range portSplit.Split(p, -1) {
					if x != "" {
						ports = append(ports, x)
					}
				}
				cur.Ports = ports
			}
		}
	}
	list := make([]Sandbox, 0, len(out))
	for _, s := range out {
		list = append(list, *s)
	}
	sort.Slice(list, func(i, j int) bool { return dockerx.LocaleLess(list[i].Name, list[j].Name) })
	return list, true
}

// Metrics is MsbMetrics.
type Metrics struct {
	Name                    string   `json:"name"`
	State                   string   `json:"state"`
	CPUs                    float64  `json:"cpus"`
	CPUPercent              float64  `json:"cpu_percent"`
	MemoryBytes             float64  `json:"memory_bytes"`
	MemoryLimitBytes        float64  `json:"memory_limit_bytes"`
	MemoryAvailableBytes    *float64 `json:"memory_available_bytes,omitempty"`
	MemoryHostResidentBytes *float64 `json:"memory_host_resident_bytes,omitempty"`
	DiskReadBytes           float64  `json:"disk_read_bytes"`
	DiskWriteBytes          float64  `json:"disk_write_bytes"`
	NetRxBytes              float64  `json:"net_rx_bytes"`
	NetTxBytes              float64  `json:"net_tx_bytes"`
	DiskUsedBytes           *float64 `json:"disk_used_bytes,omitempty"`
	DiskFreeBytes           *float64 `json:"disk_free_bytes,omitempty"`
	UptimeSecs              float64  `json:"uptime_secs"`
	TS                      int64    `json:"ts"`
}

func or(p *float64, d float64) float64 {
	if p == nil {
		return d
	}
	return *p
}

// ParseMetrics is `msb metrics <name> --format json`: one object (a list of one on some releases), or nil.
func ParseMetrics(out, name string, now int64) *Metrics {
	var m map[string]any
	for _, r := range asArray(ParseJSON(out)) {
		ro := obj(r)
		if ro == nil {
			continue
		}
		if n, has := ro["name"]; !has || n == nil || n == name {
			m = ro
			break
		}
	}
	if m == nil {
		return nil
	}
	state, ok := str(m["state"])
	if !ok {
		state = "running"
	}
	ts, ok := DateMs(m["timestamp"])
	if !ok {
		ts = now
	}
	return &Metrics{
		Name: name, State: state, CPUs: or(num(m["cpus"]), 1), CPUPercent: or(num(m["cpu_percent"]), 0),
		MemoryBytes: or(num(m["memory_bytes"]), 0), MemoryLimitBytes: or(num(m["memory_limit_bytes"]), 0),
		MemoryAvailableBytes: num(m["memory_available_bytes"]), MemoryHostResidentBytes: num(m["memory_host_resident_bytes"]),
		DiskReadBytes: or(num(m["disk_read_bytes"]), 0), DiskWriteBytes: or(num(m["disk_write_bytes"]), 0),
		NetRxBytes: or(num(m["net_rx_bytes"]), 0), NetTxBytes: or(num(m["net_tx_bytes"]), 0),
		DiskUsedBytes: num(m["upper_used_bytes"]), DiskFreeBytes: num(m["upper_free_bytes"]),
		UptimeSecs: or(num(m["uptime_secs"]), 0), TS: ts,
	}
}

var crlfEnd = regexp.MustCompile(`\r?\n$`)
var crlf = regexp.MustCompile(`\r?\n`)

// ParseLogLines reads `msb logs --json` lines ({t, s, d, id, e}) as log lines: a body holding several lines split, a
// base64 body decoded, system lines keeping their source. terminal transcripts (source `output`) are
// dropped unless sessions (the reader holds Terminal). A line that is not JSON is kept as text.
func ParseLogLines(out string, sessions bool) []dockerx.LogLine {
	lines := []dockerx.LogLine{}
	for _, raw := range strings.Split(out, "\n") {
		if js.Trim(raw) == "" {
			continue
		}
		var v any
		_ = json.Unmarshal([]byte(raw), &v)
		e, ok := v.(map[string]any)
		if !ok {
			lines = append(lines, dockerx.LogLine{Stream: "stdout", Text: strings.TrimSuffix(raw, "\r")})
			continue
		}
		ts, hasTS := DateMs(e["t"])
		body, _ := str(e["d"])
		if e["e"] == "b64" {
			body = js.ValidUTF8(js.B64Decode(body))
		}
		source, ok := str(e["s"])
		if !ok {
			source = "stdout"
		}
		if source == "output" && !sessions {
			continue
		}
		for _, p := range crlf.Split(crlfEnd.ReplaceAllString(body, ""), -1) {
			l := dockerx.LogLine{Stream: "stdout", Text: strings.TrimSuffix(p, "\r")}
			if source == "stderr" {
				l.Stream = "stderr"
			}
			if hasTS {
				t := ts
				l.TS = &t
			}
			switch source {
			case "system":
				l.Source = "system"
			case "output":
				l.Source = "session"
			}
			lines = append(lines, l)
		}
	}
	return lines
}

// DoctorRow is an MsbDoctorRow.
type DoctorRow struct {
	Status string   `json:"status"`
	Label  string   `json:"label"`
	Value  string   `json:"value"`
	Detail []string `json:"detail"`
}

var doctorMark = map[string]string{"✓": "pass", "✔": "pass", "•": "info", "✗": "fail", "✘": "fail", "×": "fail", "!": "warn", "⚠": "warn"}
var ansi = regexp.MustCompile(`\x1b\[[0-9;]*m`)
var doctorLead = regexp.MustCompile(`(?i)^\s*(warn|warning|error|fail(?:ed)?):\s*(.+)$`)
var doctorMore = regexp.MustCompile(`^\s+(?:→|->)\s*(.+)$`)
var doctorRow = regexp.MustCompile(`^\s*(\S)\s+(.+)$`)
var twoSpaces = regexp.MustCompile(`\s{2,}`)
var warnWord = regexp.MustCompile(`(?i)^warn`)

// StripANSI takes colours out of msb's output.
func StripANSI(s string) string { return ansi.ReplaceAllString(s, "") }

// ParseDoctor reads `msb doctor`'s lines as rows.
func ParseDoctor(out string) []DoctorRow {
	rows := []DoctorRow{}
	for _, raw := range strings.Split(StripANSI(out), "\n") {
		line := strings.TrimRightFunc(raw, func(r rune) bool { return strings.ContainsRune(" \t\r\n\v\f\u00a0\ufeff", r) })
		if js.Trim(line) == "" {
			continue
		}
		if m := doctorLead.FindStringSubmatch(line); m != nil {
			st := "fail"
			if warnWord.MatchString(m[1]) {
				st = "warn"
			}
			rows = append(rows, DoctorRow{Status: st, Label: js.Trim(m[2]), Detail: []string{}})
			continue
		}
		if m := doctorMore.FindStringSubmatch(line); m != nil && len(rows) > 0 {
			rows[len(rows)-1].Detail = append(rows[len(rows)-1].Detail, js.Trim(m[1]))
			continue
		}
		if m := doctorRow.FindStringSubmatch(line); m != nil && doctorMark[m[1]] != "" {
			parts := twoSpaces.Split(m[2], -1)
			rows = append(rows, DoctorRow{Status: doctorMark[m[1]], Label: js.Trim(parts[0]), Value: js.Trim(strings.Join(parts[1:], "  ")), Detail: []string{}})
			continue
		}
		rows = append(rows, DoctorRow{Status: "info", Label: js.Trim(line), Detail: []string{}})
	}
	return rows
}

var versionRe = regexp.MustCompile(`(\d+\.\d+\.\d+(?:-[\w.]+)?)`)

// VersionOf is "0.7.11" from "msb 0.7.11" or "v0.7.16" ("" when none).
func VersionOf(s string) string {
	if m := versionRe.FindStringSubmatch(s); m != nil {
		return m[1]
	}
	return ""
}

// AdminGroups reach the host itself or cloud metadata: only an admin's sandbox may allow them.
var AdminGroups = []string{"meta", "link-local", "host"}

var dest = regexp.MustCompile(`^(?:\*\.)?[a-zA-Z0-9][a-zA-Z0-9.-]*(?:/\d{1,3})?$|^\[[0-9a-fA-F:]+\](?:/\d{1,3})?$|^(?:public|private|loopback|link-local|meta|multicast|host|any)$`)

// SandboxName is a name msb takes.
var SandboxName = regexp.MustCompile(`^[a-z0-9][a-z0-9_.-]{0,127}$`)

// SandboxImage is an OCI reference msb takes (never a flag or a host path).
var SandboxImage = regexp.MustCompile(`^[a-z0-9]+(?:[._-]+[a-z0-9]+)*(?::[0-9]{1,5})?(?:/[a-z0-9]+(?:[._-]+[a-z0-9]+)*)*(?::[A-Za-z0-9_][A-Za-z0-9_.-]{0,127})?(?:@[a-z0-9]+(?:[+._-][a-z0-9]+)*:[a-f0-9]{32,})?$`)

// Network is a sandbox's network rules.
type Network struct {
	Enabled bool     `json:"enabled"`
	Allow   []string `json:"allow"`
	Deny    []string `json:"deny"`
}

// CreateSpec is a SandboxCreateSpec.
type CreateSpec struct {
	Name        string            `json:"name"`
	Image       string            `json:"image"`
	CPUs        float64           `json:"cpus"`
	MemoryMiB   float64           `json:"memory_mib"`
	RootDiskMiB float64           `json:"root_disk_mib"`
	Env         map[string]string `json:"env"`
	Ports       []string          `json:"ports"`
	Mounts      []string          `json:"mounts"`
	Network     Network           `json:"network"`
	Workdir     string            `json:"workdir"`
	Command     string            `json:"command"`
	// CommandEnv is what the command's secrets are read from (variable → value): never text in Command
	CommandEnv         map[string]string `json:"command_env,omitempty"`
	IdleTimeoutMinutes float64           `json:"idle_timeout_minutes"`
	MaxDurationMinutes float64           `json:"max_duration_minutes"`
	Labels             Labels            `json:"labels"`
	Replace            bool              `json:"replace"`
	Redact             []string          `json:"redact,omitempty"`
	AdminGroups        bool              `json:"admin_groups,omitempty"`
}

// ScriptName is the script a command that carries a secret becomes (msb puts it at /.msb/scripts/<name>).
const ScriptName = "vigil-main"

// Carries says whether any of the texts holds a value to keep out of argv.
func Carries(xs []string, secrets []string) bool {
	var values []string
	for _, v := range secrets {
		if js.Len(v) >= 3 {
			values = append(values, v)
		}
	}
	for _, x := range xs {
		for _, v := range values {
			if strings.Contains(x, v) {
				return true
			}
		}
	}
	return false
}

var commandEnvName = regexp.MustCompile(`^VIGIL_SECRET_[A-Za-z0-9_]+$`)

// Script is a command with the variables its secrets are read from set before it: each value in single quotes, which
// a shell reads as it stands whatever it holds (a quote in it closed, escaped and opened again), so a value is never
// a part of the script. It goes into the sandbox as a 0600 file, never on a command line.
func Script(command string, env map[string]string) (string, error) {
	if len(env) == 0 {
		return command, nil
	}
	names := make([]string, 0, len(env))
	for n := range env {
		names = append(names, n)
	}
	sort.Strings(names)
	var b strings.Builder
	for _, n := range names {
		if !commandEnvName.MatchString(n) {
			return "", fmt.Errorf("%q is no variable a command's secret goes in", n)
		}
		if strings.ContainsRune(env[n], 0) {
			return "", fmt.Errorf("The value for %s contains a NUL character, which no environment variable can hold", n)
		}
		b.WriteString("export " + n + "='" + strings.ReplaceAll(env[n], "'", `'\''`) + "'\n")
	}
	b.WriteString(command)
	return b.String(), nil
}

// StdinCommand is a one-off command read from stdin and run with an empty stdin: no secret on argv.
var StdinCommand = []string{"sh", "-c", `c=$(cat); exec sh -c "$c" </dev/null`}

// StageCommand writes a command started again after a boot into the sandbox (0600), from stdin.
var StageCommand = []string{"sh", "-c", `umask 077; f="${TMPDIR:-/tmp}/.vigil-main.sh"; rm -f "$f" && cat > "$f"`}

// StagedRun runs it.
const StagedRun = `exec sh "${TMPDIR:-/tmp}/.vigil-main.sh"`

// EnvConfig is the runtime config holding the environment: JSON, which YAML reads as it is.
func EnvConfig(env map[string]string) string {
	b, _ := js.Marshal(map[string]any{"env": env})
	return string(b)
}

// RelaunchArgs start a sandbox's command again as a job after a boot (msb runs it only at creation).
func RelaunchArgs(name, command, workdir string) []string {
	a := []string{"exec", "-d", "--no-stdin"}
	if w := js.Trim(workdir); w != "" {
		a = append(a, "-w", w)
	}
	return append(a, name, "--", "sh", "-c", command)
}

// Labels are a sandbox's labels in the order Core wrote them (msb gets them in that order).
type Labels []Label

// Label is one label.
type Label struct{ Key, Value string }

// UnmarshalJSON reads an object keeping its keys' order.
func (l *Labels) UnmarshalJSON(b []byte) error {
	dec := json.NewDecoder(strings.NewReader(string(b)))
	t, err := dec.Token()
	if err != nil {
		return err
	}
	if t == nil {
		*l = nil
		return nil
	}
	if t != json.Delim('{') {
		return fmt.Errorf("labels are an object")
	}
	var out Labels
	for dec.More() {
		k, err := dec.Token()
		if err != nil {
			return err
		}
		var v string
		if err := dec.Decode(&v); err != nil {
			return err
		}
		out = append(out, Label{fmt.Sprint(k), v})
	}
	*l = out
	return nil
}

func flatLabels(ls Labels) []string {
	var out []string
	for _, x := range ls {
		out = append(out, x.Key, x.Value)
	}
	return out
}

// CreateArgs are msb's arguments for a new sandbox: `msb run -d … -- sh -c <command>` with a command, `msb create`
// without one. The environment is not here (envFile).
func CreateArgs(s CreateSpec, envFile, scriptFile string) ([]string, error) {
	if !SandboxName.MatchString(s.Name) {
		return nil, fmt.Errorf(`"%s" is not a sandbox name msb takes: lower-case letters, digits, dots, dashes and underscores`, s.Name)
	}
	img := js.Trim(s.Image)
	if img == "" {
		return nil, fmt.Errorf("No image given")
	}
	if !SandboxImage.MatchString(img) {
		return nil, fmt.Errorf(`"%s" is not an image reference: a registry path such as alpine, alpine:3.20 or ghcr.io/owner/name@sha256:…`, img)
	}
	onArgv := []struct {
		what string
		xs   []string
	}{
		{"the workdir", []string{s.Workdir}},
		{"the image", []string{s.Image}},
		{"the labels", flatLabels(s.Labels)},
		{"the ports", s.Ports},
		{"the mounts", s.Mounts},
		{"the network rules", append(append([]string{}, s.Network.Allow...), s.Network.Deny...)},
	}
	for _, x := range onArgv {
		if Carries(x.xs, s.Redact) {
			return nil, fmt.Errorf("A secret cannot go in %s: msb takes them on its command line, where every user of the host can read them. Put it in the environment.", x.what)
		}
	}
	detached := js.Trim(s.Command) != ""
	a := []string{"create"}
	if detached {
		a = []string{"run", "-d"}
	}
	a = append(a, "--name", s.Name, "-c", strconv.Itoa(int(math.Max(1, math.Floor(s.CPUs)))), "-m", strconv.Itoa(int(math.Max(128, math.Floor(s.MemoryMiB))))+"M")
	if s.RootDiskMiB > 0 {
		a = append(a, "--root-disk", strconv.Itoa(int(math.Floor(s.RootDiskMiB)))+"M")
	}
	if w := js.Trim(s.Workdir); w != "" {
		a = append(a, "-w", w)
	}
	for _, x := range s.Labels {
		if x.Value == "" {
			a = append(a, "--label", x.Key)
		} else {
			a = append(a, "--label", x.Key+"="+x.Value)
		}
	}
	for _, p := range s.Ports {
		a = append(a, "-p", p)
	}
	for _, m := range s.Mounts {
		a = append(a, "-v", m)
	}
	var bad []string
	for _, d := range append(append([]string{}, s.Network.Allow...), s.Network.Deny...) {
		if !dest.MatchString(js.Trim(d)) {
			bad = append(bad, d)
		}
	}
	if len(bad) > 0 {
		return nil, fmt.Errorf("Not a network destination: %s. Use a domain, *.domain, an IP or a CIDR.", strings.Join(bad, ", "))
	}
	var held []string
	for _, d := range s.Network.Allow {
		for _, g := range AdminGroups {
			if strings.ToLower(js.Trim(d)) == g {
				held = append(held, d)
			}
		}
	}
	if len(held) > 0 && !s.AdminGroups {
		return nil, fmt.Errorf("%s reach the host itself or cloud metadata: only an admin's sandbox may allow them.", strings.Join(held, ", "))
	}
	if !s.Network.Enabled {
		a = append(a, "--net-default-egress", "deny")
		if len(s.Network.Allow) > 0 {
			rules := []string{"allow@dns"}
			for _, d := range s.Network.Allow {
				rules = append(rules, "allow@"+js.Trim(d))
			}
			a = append(a, "--net-rule", strings.Join(rules, ","))
		}
	} else if len(s.Network.Deny) > 0 {
		var rules []string
		for _, d := range s.Network.Deny {
			rules = append(rules, "deny@"+js.Trim(d))
		}
		a = append(a, "--net-rule", strings.Join(rules, ","))
	}
	if s.IdleTimeoutMinutes > 0 {
		a = append(a, "--idle-timeout", strconv.Itoa(int(math.Floor(s.IdleTimeoutMinutes)))+"m")
	}
	if s.MaxDurationMinutes > 0 {
		a = append(a, "--max-duration", strconv.Itoa(int(math.Floor(s.MaxDurationMinutes)))+"m")
	}
	if s.Replace {
		a = append(a, "--replace")
	}
	if envFile != "" {
		a = append(a, "--runtime-conf", envFile)
	}
	if detached && scriptFile != "" {
		a = append(a, "--script-path", ScriptName+":"+scriptFile)
	}
	a = append(a, img)
	if detached && scriptFile == "" && len(s.CommandEnv) > 0 {
		return nil, errors.New("A command with secrets goes in as a file")
	}
	if detached {
		if scriptFile != "" {
			a = append(a, "--", "sh", "/.msb/scripts/"+ScriptName)
		} else {
			a = append(a, "--", "sh", "-c", s.Command)
		}
	}
	return a, nil
}

// Hypervisor is a host's hypervisor as MsbCapability says it.
type Hypervisor struct {
	OK     bool              `json:"ok"`
	Kind   string            `json:"kind"`
	Detail string            `json:"detail"`
	Code   string            `json:"code,omitempty"`
	Params map[string]string `json:"params,omitempty"`
}

// HypervisorOf says whether this host can run microVMs: /dev/kvm on Linux, Hypervisor.framework on Apple Silicon.
func HypervisorOf(platform, arch string, kvm func() string, hv func() bool) Hypervisor {
	switch platform {
	case "linux":
		switch kvm() {
		case "ok":
			return Hypervisor{OK: true, Kind: "kvm", Detail: "/dev/kvm"}
		case "denied":
			return Hypervisor{Kind: "none", Code: "kvmDenied", Detail: "The agent cannot open /dev/kvm: add its user to the kvm group, or run its container with --device /dev/kvm."}
		}
		return Hypervisor{Kind: "none", Code: "noKvm", Detail: "This host has no KVM: sandboxes need /dev/kvm or a Mac with Apple Silicon. In a virtual machine, turn on nested virtualization; in a container, pass --device /dev/kvm."}
	case "darwin":
		if arch != "arm64" {
			return Hypervisor{Kind: "none", Code: "intelMac", Detail: "This Mac has an Intel processor: sandboxes need a Mac with Apple Silicon."}
		}
		if hv() {
			return Hypervisor{OK: true, Kind: "hvf", Detail: "Hypervisor.framework"}
		}
		return Hypervisor{Kind: "none", Code: "macNoHypervisor", Detail: "macOS says this Mac has no hypervisor (kern.hv_support is 0). Sandboxes cannot run inside a virtual Mac."}
	}
	return Hypervisor{Kind: "none", Code: "unsupportedPlatform", Params: map[string]string{"platform": platform}, Detail: "Sandboxes need Linux with /dev/kvm or a Mac with Apple Silicon; this host runs " + platform + "."}
}
