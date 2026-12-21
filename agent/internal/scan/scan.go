// Package scan is the agent's pinned scanner (Trivy) in a throwaway container: secrets written out in a repository
// after an app's clone, and an image's vulnerabilities. the scanner parses untrusted input, so it gets
// nothing to escape with: no engine socket, no network, no capabilities, a read-only root, bounded memory and
// processes, and never a bind mount (the agent and the engine may be on different hosts): what it reads is copied in.
package scan

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"

	"github.com/mako-code/vigil/agent/internal/dockerx"
	"github.com/mako-code/vigil/agent/internal/proc"
)

// Sandbox are the flags every scanner container gets.
var Sandbox = []string{"--read-only", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--memory", "2g", "--pids-limit", "256", "--tmpfs", "/tmp:rw,size=1g"}

// Severities are the severities, most severe first.
var Severities = []string{"CRITICAL", "HIGH", "MEDIUM", "LOW", "UNKNOWN"}

func rank(s string) int {
	for i, x := range Severities {
		if x == s {
			return i
		}
	}
	return len(Severities)
}

func severity(v any) string {
	s, _ := v.(string)
	if rank(s) < len(Severities) {
		return s
	}
	return "UNKNOWN"
}

var notPrintable = regexp.MustCompile(`[^\x20-\x7e]`)
var notRule = regexp.MustCompile(`[^A-Za-z0-9._-]`)

func plain(v any, n int) string {
	s := ""
	switch x := v.(type) {
	case string:
		s = x
	case nil:
	default:
		b, _ := json.Marshal(x)
		s = string(b)
	}
	s = notPrintable.ReplaceAllString(s, "?")
	if len(s) > n {
		s = s[:n]
	}
	return s
}

func list(v any) []any {
	a, _ := v.([]any)
	return a
}

func obj(v any) map[string]any {
	m, _ := v.(map[string]any)
	return m
}

// Stage is the repository scan's stage.
const Stage = "Secrets in the repository"

const maxFindings = 200
const maxListed = 50

// SecretFinding is a RepoSecretFinding.
type SecretFinding struct {
	File     string `json:"file"`
	Line     int    `json:"line"`
	Rule     string `json:"rule"`
	Title    string `json:"title,omitempty"`
	Severity string `json:"severity"`
}

// SecretScan is a RepoSecretScan.
type SecretScan struct {
	Scanned   bool            `json:"scanned"`
	Findings  []SecretFinding `json:"findings"`
	Total     int             `json:"total"`
	Truncated bool            `json:"truncated"`
	Scanner   string          `json:"scanner,omitempty"`
}

// SummariseSecrets is Trivy's secret report as findings: the file, the line, the rule; nothing of what the line says.
func SummariseSecrets(report any) SecretScan {
	all := []SecretFinding{}
	seen := map[string]bool{}
	for _, r := range list(obj(report)["Results"]) {
		ro := obj(r)
		file := plain(ro["Target"], 300)
		for _, s := range list(ro["Secrets"]) {
			so := obj(s)
			rule := notRule.ReplaceAllString(plain(so["RuleID"], 100), "-")
			line := 0
			if f, ok := so["StartLine"].(float64); ok && f > 0 && f == float64(int(f)) {
				line = int(f)
			}
			key := fmt.Sprintf("%s|%d|%s", file, line, rule)
			if rule == "" || seen[key] {
				continue
			}
			seen[key] = true
			f := SecretFinding{File: file, Line: line, Rule: rule, Severity: severity(so["Severity"])}
			if t, ok := so["Title"]; ok && t != nil && t != "" && t != false {
				f.Title = plain(t, 200)
			}
			all = append(all, f)
		}
	}
	sort.SliceStable(all, func(i, j int) bool {
		a, b := all[i], all[j]
		if rank(a.Severity) != rank(b.Severity) {
			return rank(a.Severity) < rank(b.Severity)
		}
		if a.File != b.File {
			return dockerx.LocaleLess(a.File, b.File)
		}
		if a.Line != b.Line {
			return a.Line < b.Line
		}
		return dockerx.LocaleLess(a.Rule, b.Rule)
	})
	out := SecretScan{Findings: all, Total: len(all), Truncated: len(all) > maxFindings}
	if len(all) > maxFindings {
		out.Findings = all[:maxFindings]
	}
	return out
}

// SecretWords are the stage's words: how many, then where each is and which kind.
func SecretWords(s SecretScan) string {
	if s.Total == 0 {
		return "No secrets written out in the repository."
	}
	one := s.Total == 1
	pick := func(a, b string) string {
		if one {
			return a
		}
		return b
	}
	head := fmt.Sprintf("%s written out in the repository. Whoever can read it can read %s: renew %s, take %s out and reference a secret instead. The deploy goes on.",
		pick("1 secret is", fmt.Sprintf("%d secrets are", s.Total)), pick("it", "them"), pick("it", "each one"), pick("it", "them"))
	lines := []string{head}
	n := 0
	for _, f := range s.Findings {
		if n >= maxListed {
			break
		}
		n++
		at := f.File
		if f.Line > 0 {
			at += fmt.Sprintf(":%d", f.Line)
		}
		title := f.Title
		if title == "" {
			title = f.Rule
		}
		lines = append(lines, fmt.Sprintf("%s  %s (%s, %s)", at, title, f.Rule, strings.ToLower(f.Severity)))
	}
	if more := s.Total - n; more > 0 {
		lines = append(lines, fmt.Sprintf("and %d more", more))
	}
	return strings.Join(lines, "\n")
}

func lastLine(l proc.Log) string {
	t := strings.TrimSpace(l.Stderr)
	if t == "" {
		t = strings.TrimSpace(l.Stdout)
	}
	parts := strings.Split(t, "\n")
	s := parts[len(parts)-1]
	if len(s) > 300 {
		s = s[:300]
	}
	if s == "" {
		return "no reason given"
	}
	return s
}

// Repo scans the checkout at dir. Always a successful Log: the findings in stdout, a scan that could not run in stderr.
func Repo(ctx context.Context, docker bool, scanner, dir string, emit proc.Emit) (proc.Log, SecretScan) {
	what := "trivy fs --scanners secret /scan (a copy of the clone; no network, no engine socket)"
	start := proc.Now()
	if emit != nil {
		emit(proc.StageEvent(Stage, what))
	}
	done := func(s SecretScan, stdout, stderr string) (proc.Log, SecretScan) {
		if emit != nil {
			if stdout != "" {
				emit(proc.OutEvent(stdout + "\n"))
			}
			if stderr != "" {
				emit(proc.ErrEvent(stderr + "\n"))
			}
			emit(proc.EndEvent(true))
		}
		return proc.Log{Stage: Stage, Command: what, Stdout: stdout, Stderr: stderr, Success: true, StartTS: start, EndTS: proc.Now()}, s
	}
	skipped := func(why string) (proc.Log, SecretScan) {
		return done(SecretScan{Findings: []SecretFinding{}, Scanner: scanner}, "", "The repository was not scanned for secrets: "+why+". The deploy goes on.")
	}
	if !docker {
		return skipped("this agent runs with Docker off")
	}
	container := ""
	defer func() {
		if container != "" {
			_, _ = proc.Docker(context.Background(), "rm", "-f", "-v", container)
		}
	}()
	if _, err := proc.Docker(ctx, "image", "inspect", "--format", "{{.Id}}", scanner); err != nil {
		pull := proc.Run("docker", []string{"pull", scanner}, proc.Options{Stage: "Pull scanner", Ctx: ctx})
		if !pull.Success {
			return skipped("the scanner image could not be pulled (" + lastLine(pull) + ")")
		}
	}
	args := append([]string{"create"}, Sandbox...)
	args = append(args, "--network", "none", "--tmpfs", "/root/.cache:rw,size=256m", "-v", "/scan", scanner, "fs", "--scanners", "secret", "--skip-dirs", ".git", "--cache-backend", "memory", "--format", "json", "--quiet", "--timeout", "10m", "/scan")
	made := proc.Run("docker", args, proc.Options{Stage: "Create scanner", Ctx: ctx})
	container = strings.TrimSpace(made.Stdout)
	if !made.Success || container == "" {
		return skipped("the scanner's container could not be made (" + lastLine(made) + ")")
	}
	cp := proc.Run("docker", []string{"cp", dir + "/.", container + ":/scan/"}, proc.Options{Stage: "Copy the clone to the scanner", Ctx: ctx})
	if !cp.Success {
		return skipped("the clone could not be copied to the scanner (" + lastLine(cp) + ")")
	}
	r := proc.Run("docker", []string{"start", "-a", container}, proc.Options{Stage: Stage, Ctx: ctx, MaxOutput: 64 * 1024 * 1024})
	var report any
	_ = json.Unmarshal([]byte(r.Stdout), &report)
	if !r.Success || report == nil {
		if ctx.Err() != nil {
			return skipped("cancelled")
		}
		return skipped("the scanner gave no report (exit not 0)")
	}
	sum := SummariseSecrets(report)
	sum.Scanned, sum.Scanner = true, scanner
	return done(sum, SecretWords(sum), "")
}

// ---------------------------------------------------------------- images

const maxImageFindings = 2000

// ImageFinding is an ImageScanFinding.
type ImageFinding struct {
	ID        string `json:"id"`
	Pkg       string `json:"pkg"`
	Installed string `json:"installed"`
	Fixed     string `json:"fixed,omitempty"`
	Severity  string `json:"severity"`
	Title     string `json:"title,omitempty"`
	URL       string `json:"url,omitempty"`
	Target    string `json:"target,omitempty"`
	KEV       bool   `json:"kev,omitempty"`
}

// Counts are findings per severity.
type Counts struct {
	CRITICAL int `json:"CRITICAL"`
	HIGH     int `json:"HIGH"`
	MEDIUM   int `json:"MEDIUM"`
	LOW      int `json:"LOW"`
	UNKNOWN  int `json:"UNKNOWN"`
}

func (c *Counts) add(s string) {
	switch s {
	case "CRITICAL":
		c.CRITICAL++
	case "HIGH":
		c.HIGH++
	case "MEDIUM":
		c.MEDIUM++
	case "LOW":
		c.LOW++
	default:
		c.UNKNOWN++
	}
}

func (c Counts) of(s string) int {
	return map[string]int{"CRITICAL": c.CRITICAL, "HIGH": c.HIGH, "MEDIUM": c.MEDIUM, "LOW": c.LOW, "UNKNOWN": c.UNKNOWN}[s]
}

// ImageResult is an ImageScanResult.
type ImageResult struct {
	Image          string         `json:"image"`
	ImageID        string         `json:"image_id,omitempty"`
	Scanner        string         `json:"scanner"`
	ScannerVersion string         `json:"scanner_version,omitempty"`
	DBUpdatedAt    string         `json:"db_updated_at,omitempty"`
	OS             string         `json:"os,omitempty"`
	Counts         Counts         `json:"counts"`
	Findings       []ImageFinding `json:"findings"`
	Truncated      bool           `json:"truncated"`
	Logs           []proc.Log     `json:"logs"`
}

var kevRef = regexp.MustCompile(`^https://www\.cisa\.gov/known-exploited-vulnerabilities-catalog`)

func truthy(v any) bool {
	switch x := v.(type) {
	case nil:
		return false
	case bool:
		return x
	case string:
		return x != ""
	case float64:
		return x != 0
	}
	return true
}

// KnownExploited says whether Trivy's own data marks a finding as known exploited (CISA's KEV list).
func KnownExploited(v map[string]any) bool {
	if v["KEV"] == true || v["KnownExploited"] == true || truthy(v["CisaKnownExploited"]) || truthy(obj(v["VendorSeverity"])["cisa-kev"]) {
		return true
	}
	for _, r := range list(v["References"]) {
		if s, ok := r.(string); ok && kevRef.MatchString(s) {
			return true
		}
	}
	return false
}

func str(v any) string {
	switch x := v.(type) {
	case nil:
		return ""
	case string:
		return x
	case float64:
		b, _ := json.Marshal(x)
		return string(b)
	case bool:
		if x {
			return "true"
		}
		return "false"
	}
	b, _ := json.Marshal(v)
	return string(b)
}

func cutStr(s string, n int) string {
	if len(s) > n {
		return s[:n]
	}
	return s
}

// SummariseTrivy is Trivy's JSON report summarised: counts per severity, the findings (most severe first, capped).
func SummariseTrivy(report any) ImageResult {
	var out ImageResult
	all := []ImageFinding{}
	seen := map[string]bool{}
	for _, r := range list(obj(report)["Results"]) {
		ro := obj(r)
		target := str(ro["Target"])
		for _, vv := range list(ro["Vulnerabilities"]) {
			v := obj(vv)
			sev := severity(v["Severity"])
			id, pkg, inst := str(v["VulnerabilityID"]), str(v["PkgName"]), str(v["InstalledVersion"])
			key := id + "|" + pkg + "|" + inst + "|" + target
			if id == "" || seen[key] {
				continue
			}
			seen[key] = true
			out.Counts.add(sev)
			f := ImageFinding{ID: id, Pkg: pkg, Installed: inst, Severity: sev, KEV: KnownExploited(v)}
			if truthy(v["FixedVersion"]) {
				f.Fixed = str(v["FixedVersion"])
			}
			if truthy(v["Title"]) {
				f.Title = cutStr(str(v["Title"]), 300)
			}
			if u, ok := v["PrimaryURL"].(string); ok && strings.HasPrefix(u, "https://") {
				f.URL = u
			}
			if truthy(ro["Target"]) {
				f.Target = cutStr(target, 200)
			}
			all = append(all, f)
		}
	}
	sort.SliceStable(all, func(i, j int) bool {
		a, b := all[i], all[j]
		if rank(a.Severity) != rank(b.Severity) {
			return rank(a.Severity) < rank(b.Severity)
		}
		af, bf := 1, 1
		if a.Fixed != "" {
			af = 0
		}
		if b.Fixed != "" {
			bf = 0
		}
		if af != bf {
			return af < bf
		}
		if a.ID != b.ID {
			return dockerx.LocaleLess(a.ID, b.ID)
		}
		return dockerx.LocaleLess(a.Pkg, b.Pkg)
	})
	out.Findings = all
	if len(all) > maxImageFindings {
		out.Findings, out.Truncated = all[:maxImageFindings], true
	}
	meta := obj(obj(report)["Metadata"])
	if osm := obj(meta["OS"]); osm != nil {
		var parts []string
		for _, k := range []string{"Family", "Name"} {
			if s := str(osm[k]); s != "" {
				parts = append(parts, s)
			}
		}
		out.OS = strings.Join(parts, " ")
	}
	out.ImageID = str(meta["ImageID"])
	out.ScannerVersion = str(obj(obj(report)["Trivy"])["Version"])
	return out
}

var imageRef = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._\-/:@+]*$`)

// ValidImageRef is an image reference or id a scan may name: no options, no spaces, no shell.
func ValidImageRef(ref string) bool {
	return ref != "" && len(ref) <= 512 && imageRef.MatchString(ref)
}

var ownerID = regexp.MustCompile(`^[0-9a-f]{16,64}$`)
var memoryOwner string
var ownerMu sync.Mutex

func randHex(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

// owner is this agent's own label for its scan copies: a random id kept with its keys.
func owner(keysDir string) string {
	ownerMu.Lock()
	defer ownerMu.Unlock()
	file := filepath.Join(keysDir, "scan-owner")
	if b, err := os.ReadFile(file); err == nil {
		if id := strings.TrimSpace(string(b)); ownerID.MatchString(id) {
			return id
		}
	}
	id := randHex(12)
	if err := os.MkdirAll(keysDir, 0o700); err == nil {
		if err := os.WriteFile(file, []byte(id+"\n"), 0o600); err == nil {
			return id
		}
	}
	if memoryOwner == "" {
		memoryOwner = id
	}
	return memoryOwner
}

// Images is one agent's image scanning: one scan at a time.
type Images struct {
	Docker      *dockerx.Client
	Scanner     string
	CacheVolume string
	Root        string
	Keys        string

	mu       sync.Mutex
	scanning bool
	live     map[string]bool
}

func none() Counts { return Counts{} }

// Scan scans an image that is on this host.
func (s *Images) Scan(ctx context.Context, image string, emit proc.Emit) (ImageResult, error) {
	if !ValidImageRef(image) || strings.HasPrefix(image, "-") {
		return ImageResult{}, errors.New("That is not an image reference")
	}
	s.mu.Lock()
	if s.scanning {
		s.mu.Unlock()
		return ImageResult{}, errors.New("A scan is already running on this server. Try again when it has finished.")
	}
	s.scanning = true
	if s.live == nil {
		s.live = map[string]bool{}
	}
	s.mu.Unlock()
	logs := []proc.Log{}
	scanner := s.Scanner
	cache := []string{"-v", s.CacheVolume + ":/root/.cache/trivy"}
	work, container, snap := "", "", ""
	defer func() {
		bg := context.Background()
		if container != "" {
			_, _ = proc.Docker(bg, "rm", "-f", "-v", container)
		}
		if snap != "" {
			_, _ = proc.Docker(bg, "volume", "rm", "-f", snap)
		}
		s.mu.Lock()
		s.scanning = false
		delete(s.live, snap)
		s.mu.Unlock()
		if work != "" {
			_ = os.RemoveAll(work)
		}
	}()
	var local struct {
		ID string `json:"Id"`
	}
	if err := s.Docker.JSON(ctx, dockerx.Req{Path: "/images/" + dockerx.Esc(image) + "/json", Kind: "image"}, &local); err != nil {
		return ImageResult{}, fmt.Errorf("%s is not on this server. Pull it first.", image)
	}
	empty := func() ImageResult {
		return ImageResult{Image: image, ImageID: local.ID, Scanner: scanner, Counts: none(), Findings: []ImageFinding{}, Logs: logs}
	}
	if !s.Docker.HasImage(ctx, scanner) {
		pull := proc.Run("docker", []string{"pull", scanner}, proc.Options{Stage: "Pull scanner", Emit: emit, Ctx: ctx})
		logs = append(logs, pull)
		if !pull.Success {
			r := empty()
			r.ImageID = ""
			return r, nil
		}
	}
	dbArgs := append(append(append([]string{"run", "--rm"}, Sandbox...), cache...), scanner, "image", "--download-db-only", "--quiet", "--timeout", "15m")
	db := proc.Run("docker", dbArgs, proc.Options{Stage: "Update database", Emit: emit, Ctx: ctx})
	if !db.Success {
		db.Success, db.Stdout = true, ""
		db.Stderr = "Could not update the database (" + lastLine(db) + "); scanning with the one already on this server."
	}
	logs = append(logs, db)
	_ = os.MkdirAll(filepath.Join(s.Root, ".cache"), 0o755)
	w, err := os.MkdirTemp(filepath.Join(s.Root, ".cache"), "scan-")
	if err != nil {
		return ImageResult{}, err
	}
	work = w
	file := filepath.Join(work, "image.tar")
	ref := image
	if local.ID != "" {
		ref = local.ID
	}
	save := proc.Run("docker", []string{"save", "-o", file, "--", ref}, proc.Options{Stage: "Export image", Emit: emit, Ctx: ctx})
	if !save.Success {
		logs = append(logs, save)
		return empty(), nil
	}
	_ = os.Chmod(file, 0o644)
	label := "vigil.scan=" + owner(s.Keys)
	if out, err := proc.Docker(ctx, "volume", "ls", "-q", "--filter", "label="+label); err == nil {
		for _, old := range strings.Split(out, "\n") {
			s.mu.Lock()
			live := s.live[old]
			s.mu.Unlock()
			if strings.HasPrefix(old, "vigil-scan-db-") && !live {
				_, _ = proc.Docker(ctx, "volume", "rm", "-f", old)
			}
		}
	}
	snap = "vigil-scan-db-" + randHex(6)
	s.mu.Lock()
	s.live[snap] = true
	s.mu.Unlock()
	mk := proc.Run("docker", []string{"volume", "create", "--label", label, snap}, proc.Options{Stage: "Copy the database", Ctx: ctx})
	copied := mk
	if mk.Success {
		cpArgs := append(append([]string{"run", "--rm"}, Sandbox...), "--network", "none", "-v", s.CacheVolume+":/src:ro", "-v", snap+":/dst", "--entrypoint", "sh", scanner, "-c", "cp -r /src/. /dst/")
		copied = proc.Run("docker", cpArgs, proc.Options{Stage: "Copy the database", Ctx: ctx})
	}
	if !copied.Success {
		logs = append(logs, copied)
		return empty(), nil
	}
	create := append(append([]string{"create"}, Sandbox...), "--network", "none", "-v", snap+":/root/.cache/trivy", "-v", "/scan", scanner, "image", "--input", "/scan/image.tar", "--scanners", "vuln", "--skip-db-update", "--skip-java-db-update", "--offline-scan", "--cache-backend", "memory", "--format", "json", "--quiet", "--timeout", "15m")
	made := proc.Run("docker", create, proc.Options{Stage: "Create scanner", Ctx: ctx})
	container = strings.TrimSpace(made.Stdout)
	shown := made
	shown.Stdout = ""
	if made.Success && len(container) >= 12 {
		shown.Stdout = "Scanner container " + container[:12]
	}
	logs = append(logs, shown)
	if !made.Success || container == "" {
		return empty(), nil
	}
	cp := proc.Run("docker", []string{"cp", file, container + ":/scan/image.tar"}, proc.Options{Stage: "Copy image to the scanner", Ctx: ctx})
	if !cp.Success {
		logs = append(logs, cp)
		return empty(), nil
	}
	_ = os.RemoveAll(work)
	work = ""
	what := "trivy image --input /scan/image.tar --scanners vuln --offline-scan (" + image + "; no network, no engine socket)"
	if emit != nil {
		emit(proc.StageEvent("Scan", what))
	}
	r := proc.Run("docker", []string{"start", "-a", container}, proc.Options{Stage: "Scan", Ctx: ctx, MaxOutput: 256 * 1024 * 1024})
	r.Command = what
	var report any
	_ = json.Unmarshal([]byte(r.Stdout), &report)
	if !r.Success || report == nil {
		t := strings.TrimSpace(r.Stderr)
		if t == "" {
			t = strings.TrimSpace(r.Stdout)
		}
		ls := strings.Split(t, "\n")
		if len(ls) > 20 {
			ls = ls[len(ls)-20:]
		}
		why := strings.Join(ls, "\n")
		bad := r
		bad.Stdout, bad.Success = "", false
		bad.Stderr = why
		if why == "" {
			bad.Stderr = "The scanner gave no report"
		}
		logs = append(logs, bad)
		if emit != nil {
			emit(proc.ErrEvent(why))
			emit(proc.EndEvent(false))
		}
		return empty(), nil
	}
	sum := SummariseTrivy(report)
	total := sum.Counts.CRITICAL + sum.Counts.HIGH + sum.Counts.MEDIUM + sum.Counts.LOW + sum.Counts.UNKNOWN
	line := "No known vulnerabilities"
	if total > 0 {
		var parts []string
		for _, sv := range Severities {
			if n := sum.Counts.of(sv); n > 0 {
				parts = append(parts, fmt.Sprintf("%d %s", n, strings.ToLower(sv)))
			}
		}
		line = strings.Join(parts, ", ")
	}
	kept := r
	kept.Stdout, kept.Stderr = line+".", ""
	if sum.Truncated {
		kept.Stdout += fmt.Sprintf(" The %d most severe are kept.", maxImageFindings)
	}
	logs = append(logs, kept)
	if emit != nil {
		emit(proc.OutEvent(line + ".\n"))
		emit(proc.EndEvent(true))
	}
	vArgs := append(append([]string{"run", "--rm"}, Sandbox...), "--network", "none", "-v", s.CacheVolume+":/root/.cache/trivy:ro", scanner, "version", "--format", "json")
	if out, err := proc.Docker(ctx, vArgs...); err == nil {
		var v struct {
			Version         string `json:"Version"`
			VulnerabilityDB struct {
				UpdatedAt string `json:"UpdatedAt"`
			} `json:"VulnerabilityDB"`
		}
		if json.Unmarshal([]byte(out), &v) == nil {
			sum.DBUpdatedAt = v.VulnerabilityDB.UpdatedAt
			if sum.ScannerVersion == "" {
				sum.ScannerVersion = v.Version
			}
		}
	}
	sum.Image, sum.Scanner, sum.Logs = image, scanner, logs
	if local.ID != "" {
		sum.ImageID = local.ID
	}
	return sum, nil
}
