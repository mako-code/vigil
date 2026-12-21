package msb

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
	"unicode/utf8"

	"github.com/mako-code/vigil/agent/internal/js"
	"github.com/mako-code/vigil/agent/internal/proc"
	"github.com/mako-code/vigil/agent/internal/text"
)

func isExec(p string) bool {
	st, err := os.Stat(p)
	return err == nil && !st.IsDir() && st.Mode()&0o111 != 0 && syscall.Access(p, 1) == nil
}

func msbHome() string {
	if h := os.Getenv("MSB_HOME"); h != "" {
		return h
	}
	home := os.Getenv("HOME")
	if home == "" {
		home, _ = os.UserHomeDir()
	}
	return filepath.Join(home, ".microsandbox")
}

// Find is where msb is: VIGIL_MSB_BIN, then PATH, then msb's own install ("" when none answers).
func Find(bin string) string {
	if bin != "" {
		if isExec(bin) {
			return bin
		}
		return ""
	}
	for _, dir := range filepath.SplitList(os.Getenv("PATH")) {
		if dir == "" {
			continue
		}
		if p := filepath.Join(dir, "msb"); isExec(p) {
			return p
		}
	}
	if own := filepath.Join(msbHome(), "bin", "msb"); isExec(own) {
		return own
	}
	return ""
}

// SecureHome makes MSB_HOME 0700 when it is this user's; nothing is made when it is not there.
func SecureHome() {
	home := msbHome()
	st, err := os.Stat(home)
	if err != nil || !st.IsDir() {
		return
	}
	if sys, ok := st.Sys().(*syscall.Stat_t); ok && int(sys.Uid) != os.Getuid() {
		return
	}
	if st.Mode().Perm()&0o077 != 0 {
		_ = os.Chmod(home, 0o700)
	}
}

// Ran is what msb did.
type Ran struct {
	Code int
	Out  string
	Err  string
}

func tail(s string, n int) string {
	if len(s) > n {
		return s[len(s)-n:]
	}
	return s
}

// Run runs msb; it never fails (a failure to start is code -1).
func Run(ctx context.Context, bin string, args []string, timeout time.Duration, input *string) Ran {
	if ctx == nil {
		ctx = context.Background()
	}
	if timeout > 0 {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, timeout)
		defer cancel()
	}
	cmd := exec.CommandContext(ctx, bin, args...)
	cmd.Env = proc.CleanEnv()
	cmd.Cancel = func() error { return cmd.Process.Signal(syscall.SIGTERM) }
	cmd.WaitDelay = 3 * time.Second
	if input != nil {
		cmd.Stdin = strings.NewReader(*input)
	}
	var out, errb strings.Builder
	cmd.Stdout, cmd.Stderr = &out, &errb
	err := cmd.Run()
	r := Ran{Out: tail(out.String(), 8*1024*1024), Err: tail(errb.String(), 1024*1024)}
	var ee *exec.ExitError
	switch {
	case err == nil:
	case errors.As(err, &ee):
		r.Code = ee.ExitCode()
	default:
		r.Code = -1
		r.Err += err.Error()
	}
	return r
}

var errorWord = regexp.MustCompile(`(?i)^\s*error:\s*`)

// Said is msb's own words for a failure, without colours or the "Error:" in front.
func Said(r Ran) string {
	t := r.Err
	if t == "" {
		t = r.Out
	}
	t = js.Trim(errorWord.ReplaceAllString(StripANSI(t), ""))
	if t == "" {
		return fmt.Sprintf("msb exited with %d", r.Code)
	}
	return t
}

// CheckName refuses what is not a sandbox name.
func CheckName(name string) error {
	if !SandboxName.MatchString(name) {
		return fmt.Errorf("Not a sandbox name: %s", name)
	}
	return nil
}

// NotInstalled is what an msb call says on a host without msb.
const NotInstalled = "microsandbox is not installed on this host: install it (curl -fsSL https://install.microsandbox.dev | sh) or set VIGIL_MSB_BIN on the agent."

// Capability is an MsbCapability.
type Capability struct {
	Installed    bool              `json:"installed"`
	Available    bool              `json:"available"`
	Bin          string            `json:"bin,omitempty"`
	Version      string            `json:"version,omitempty"`
	Hypervisor   Hypervisor        `json:"hypervisor"`
	Doctor       *Doctor           `json:"doctor,omitempty"`
	Reason       string            `json:"reason,omitempty"`
	ReasonCode   string            `json:"reason_code,omitempty"`
	ReasonParams map[string]string `json:"reason_params,omitempty"`
	Platform     string            `json:"platform"`
	Arch         string            `json:"arch"`
	CheckedAt    int64             `json:"checked_at"`
}

// Doctor is msb doctor's summary.
type Doctor struct {
	OK   bool        `json:"ok"`
	Rows []DoctorRow `json:"rows"`
}

// List is an MsbList.
type List struct {
	Available bool      `json:"available"`
	Sandboxes []Sandbox `json:"sandboxes"`
	Error     string    `json:"error,omitempty"`
	At        int64     `json:"at"`
}

// NodeArch is os.arch()'s name for GOARCH.
func NodeArch() string {
	switch runtime.GOARCH {
	case "amd64":
		return "x64"
	case "386":
		return "ia32"
	}
	return runtime.GOARCH
}

// Host is one agent's msb.
type Host struct {
	Bin        string
	Hypervisor string

	mu      sync.Mutex
	status  *Capability
	listAt  time.Time
	listing *List
}

// Need is msb's binary, or the words for a host without it.
func (h *Host) Need() (string, error) {
	b := Find(h.Bin)
	if b == "" {
		return "", errors.New(NotInstalled)
	}
	return b, nil
}

func kvm() string {
	if err := syscall.Access("/dev/kvm", 6); err == nil {
		return "ok"
	} else if errors.Is(err, syscall.ENOENT) {
		return "missing"
	}
	return "denied"
}

func hvSupport() bool {
	out, err := exec.Command("/usr/sbin/sysctl", "-n", "kern.hv_support").Output()
	return err == nil && strings.TrimSpace(string(out)) == "1"
}

// Status is msb.status: msb's version, the hypervisor, a doctor summary (cached for a minute unless fresh).
func (h *Host) Status(ctx context.Context, fresh bool) Capability {
	h.mu.Lock()
	if !fresh && h.status != nil && proc.Now()-h.status.CheckedAt < 60_000 {
		s := *h.status
		h.mu.Unlock()
		return s
	}
	h.mu.Unlock()
	var hyp Hypervisor
	if h.Hypervisor == "assume" {
		hyp = Hypervisor{OK: true, Kind: "kvm", Detail: "assumed (VIGIL_MSB_HYPERVISOR=assume)"}
	} else {
		hyp = HypervisorOf(runtime.GOOS, NodeArch(), kvm, hvSupport)
	}
	base := Capability{Hypervisor: hyp, Platform: runtime.GOOS, Arch: NodeArch(), CheckedAt: proc.Now()}
	set := func(c Capability) Capability {
		h.mu.Lock()
		h.status = &c
		h.mu.Unlock()
		return c
	}
	bin := Find(h.Bin)
	if bin == "" {
		c := base
		if h.Bin != "" {
			c.Reason = "VIGIL_MSB_BIN names " + h.Bin + ", which is not an executable here."
			c.ReasonCode, c.ReasonParams = "binNotExecutable", map[string]string{"bin": h.Bin}
		} else {
			c.Reason, c.ReasonCode = NotInstalled, "notInstalled"
		}
		return set(c)
	}
	v := Run(ctx, bin, []string{"--version"}, 10*time.Second, nil)
	version := ""
	if v.Code == 0 {
		version = VersionOf(v.Out)
	}
	if version == "" {
		c := base
		c.Bin = bin
		c.Reason = "msb at " + bin + " did not answer: " + Said(v)
		c.ReasonCode, c.ReasonParams = "noAnswer", map[string]string{"bin": bin, "said": Said(v)}
		return set(c)
	}
	d := Run(ctx, bin, []string{"doctor"}, 30*time.Second, nil)
	joined := d.Out
	if d.Out != "" && d.Err != "" {
		joined += "\n"
	}
	rows := ParseDoctor(joined + d.Err)
	var doctor *Doctor
	var failed *DoctorRow
	for i := range rows {
		if rows[i].Status == "fail" {
			failed = &rows[i]
			break
		}
	}
	if len(rows) > 0 {
		doctor = &Doctor{OK: d.Code == 0 && failed == nil, Rows: rows}
	}
	check := ""
	if failed != nil {
		check = failed.Label
		if failed.Value != "" {
			check += " (" + failed.Value + ")"
		}
		if len(failed.Detail) > 0 {
			check += ": " + strings.Join(failed.Detail, " ")
		}
	}
	c := base
	c.Installed, c.Available, c.Bin, c.Version, c.Doctor = true, hyp.OK, bin, version, doctor
	switch {
	case !hyp.OK:
		c.Reason, c.ReasonCode, c.ReasonParams = hyp.Detail, hyp.Code, hyp.Params
	case doctor != nil && !doctor.OK:
		if check != "" {
			c.Reason = "msb doctor: " + check
			c.ReasonCode, c.ReasonParams = "doctorCheckFailed", map[string]string{"check": check}
		} else {
			c.Reason, c.ReasonCode = "msb doctor: a check failed", "doctorFailed"
		}
	}
	return set(c)
}

// List is msb.list (kept for 1.5 s).
func (h *Host) List(ctx context.Context) List {
	h.mu.Lock()
	if h.listing != nil && time.Since(h.listAt) < 1500*time.Millisecond {
		l := *h.listing
		h.mu.Unlock()
		return l
	}
	h.mu.Unlock()
	l := h.list(ctx)
	h.mu.Lock()
	h.listing, h.listAt = &l, time.Now()
	h.mu.Unlock()
	return l
}

func (h *Host) list(ctx context.Context) List {
	b := Find(h.Bin)
	if b == "" {
		return List{Sandboxes: []Sandbox{}, Error: "microsandbox is not installed on this host", At: proc.Now()}
	}
	var ls, ps Ran
	var wg sync.WaitGroup
	wg.Add(2)
	go func() { defer wg.Done(); ls = Run(ctx, b, []string{"ls", "--format", "json"}, 20*time.Second, nil) }()
	go func() {
		defer wg.Done()
		ps = Run(ctx, b, []string{"ps", "-a", "--format", "json"}, 20*time.Second, nil)
	}()
	wg.Wait()
	var lsOut, psOut *string
	if ls.Code == 0 {
		lsOut = &ls.Out
	}
	if ps.Code == 0 {
		psOut = &ps.Out
	}
	sbs, ok := ParseListing(lsOut, psOut)
	if !ok {
		bad := ps
		if ls.Code != 0 {
			bad = ls
		}
		return List{Available: true, Sandboxes: []Sandbox{}, Error: "msb could not list its sandboxes: " + Said(bad), At: proc.Now()}
	}
	return List{Available: true, Sandboxes: sbs, At: proc.Now()}
}

// Forget drops the kept listing (after a change).
func (h *Host) Forget() {
	h.mu.Lock()
	h.listing = nil
	h.mu.Unlock()
}

// Log runs msb as a step of a run.
func (h *Host) Log(ctx context.Context, stage string, args []string, emit proc.Emit, redact []string) proc.Log {
	b, err := h.Need()
	if err != nil {
		return proc.Note(stage, err.Error(), false)
	}
	shown := make([]string, len(args))
	for i, a := range args {
		shown[i] = proc.Quote(a)
	}
	return proc.Run(b, args, proc.Options{Stage: stage, Emit: emit, Ctx: ctx, Redact: redact, Display: "msb " + strings.Join(shown, " ")})
}

// Relaunch starts a sandbox's command again as a job after a boot; one that carries a secret goes through a 0600 file.
func (h *Host) Relaunch(ctx context.Context, name, command, workdir string, env map[string]string, emit proc.Emit, secrets []string) []proc.Log {
	if js.Trim(command) == "" {
		return nil
	}
	shown := command
	command, err := Script(command, env)
	if err != nil {
		return []proc.Log{proc.Note("Start its command", text.Redact(err.Error(), secrets), false)}
	}
	if workdir != "" && Carries([]string{workdir}, secrets) {
		return []proc.Log{proc.Note("Start its command", "A secret cannot go in the workdir: msb takes it on its command line.", false)}
	}
	if len(env) == 0 && !Carries([]string{command}, secrets) {
		return []proc.Log{h.Log(ctx, "Start its command", RelaunchArgs(name, command, workdir), emit, secrets)}
	}
	b, err := h.Need()
	if err != nil {
		return []proc.Log{proc.Note("Start its command", err.Error(), false)}
	}
	staged := Run(ctx, b, append([]string{"exec", name, "--"}, StageCommand...), 60*time.Second, &command)
	if staged.Code != 0 {
		return []proc.Log{proc.Note("Start its command", text.Redact("Could not write its command into the sandbox: "+Said(staged), secrets), false)}
	}
	l := h.Log(ctx, "Start its command", RelaunchArgs(name, StagedRun, workdir), emit, secrets)
	l.Command = text.Redact("msb exec -d "+name+" -- sh -c "+shown, secrets)
	return []proc.Log{l}
}

// Create is msb.create.
func (h *Host) Create(ctx context.Context, s CreateSpec, emit proc.Emit) []proc.Log {
	defer h.Forget()
	if err := CheckName(s.Name); err != nil {
		return []proc.Log{proc.Note("Create", text.Redact(err.Error(), s.Redact), false)}
	}
	dir := ""
	defer func() {
		if dir != "" {
			_ = os.RemoveAll(dir)
		}
	}()
	mk := func() error {
		if dir != "" {
			return nil
		}
		d, err := os.MkdirTemp("", "vigil-msb-")
		dir = d
		return err
	}
	envFile, scriptFile := "", ""
	if len(s.Env) > 0 {
		if err := mk(); err != nil {
			return []proc.Log{proc.Note("Create", err.Error(), false)}
		}
		envFile = filepath.Join(dir, "runtime.yaml")
		if err := os.WriteFile(envFile, []byte(EnvConfig(s.Env)), 0o600); err != nil {
			return []proc.Log{proc.Note("Create", err.Error(), false)}
		}
	}
	if js.Trim(s.Command) != "" && (len(s.CommandEnv) > 0 || Carries([]string{s.Command}, s.Redact)) {
		script, err := Script(s.Command, s.CommandEnv)
		if err != nil {
			return []proc.Log{proc.Note("Create", text.Redact(err.Error(), s.Redact), false)}
		}
		if err := mk(); err != nil {
			return []proc.Log{proc.Note("Create", err.Error(), false)}
		}
		scriptFile = filepath.Join(dir, "main.sh")
		if err := os.WriteFile(scriptFile, []byte("#!/bin/sh\n"+script+"\n"), 0o600); err != nil {
			return []proc.Log{proc.Note("Create", err.Error(), false)}
		}
	}
	args, err := CreateArgs(s, envFile, scriptFile)
	if err != nil {
		return []proc.Log{proc.Note("Create", text.Redact(err.Error(), s.Redact), false)}
	}
	stage := "Create"
	if js.Trim(s.Command) != "" {
		stage = "Create and run"
	}
	return []proc.Log{h.Log(ctx, stage, args, emit, s.Redact)}
}

var alreadyRunning = regexp.MustCompile(`(?i)already running`)
var notRunning = regexp.MustCompile(`(?i)not running|already stopped|is stopped`)
var gone = regexp.MustCompile(`(?i)not found|no such sandbox|does not exist`)

// Start is msb.start (and its command again).
func (h *Host) Start(ctx context.Context, name, command, workdir string, env map[string]string, redact []string, emit proc.Emit) ([]proc.Log, error) {
	if err := CheckName(name); err != nil {
		return nil, err
	}
	logs := []proc.Log{h.Log(ctx, "Start", []string{"start", name}, emit, nil)}
	h.Forget()
	if !logs[0].Success && alreadyRunning.MatchString(logs[0].Stderr+logs[0].Stdout) {
		logs[0].Success = true
	} else if logs[0].Success {
		logs = append(logs, h.Relaunch(ctx, name, command, workdir, env, emit, redact)...)
	}
	return logs, nil
}

// Stop is msb.stop.
func (h *Host) Stop(ctx context.Context, name string, force bool, timeoutS float64, emit proc.Emit) (proc.Log, error) {
	if err := CheckName(name); err != nil {
		return proc.Log{}, err
	}
	args := []string{"stop"}
	if force {
		args = append(args, "--force")
	}
	if timeoutS > 0 {
		args = append(args, "-t", strconv.Itoa(int(timeoutS)))
	}
	stage := "Stop"
	if force {
		stage = "Force stop"
	}
	l := h.Log(ctx, stage, append(args, name), emit, nil)
	h.Forget()
	if !l.Success && notRunning.MatchString(l.Stderr+l.Stdout) {
		l.Success = true
	}
	return l, nil
}

// Restart is msb.restart.
func (h *Host) Restart(ctx context.Context, name, command, workdir string, env map[string]string, redact []string, emit proc.Emit) ([]proc.Log, error) {
	if err := CheckName(name); err != nil {
		return nil, err
	}
	logs := []proc.Log{h.Log(ctx, "Restart", []string{"restart", name}, emit, nil)}
	h.Forget()
	if logs[0].Success {
		logs = append(logs, h.Relaunch(ctx, name, command, workdir, env, emit, redact)...)
	}
	return logs, nil
}

// Remove is msb.remove.
func (h *Host) Remove(ctx context.Context, name string, emit proc.Emit) (proc.Log, error) {
	if err := CheckName(name); err != nil {
		return proc.Log{}, err
	}
	l := h.Log(ctx, "Remove", []string{"rm", "--force", name}, emit, nil)
	h.Forget()
	if !l.Success && gone.MatchString(l.Stderr+l.Stdout) {
		l.Success, l.Stdout, l.Stderr = true, name+" was already gone", ""
	}
	return l, nil
}

// ExecResult is msb.exec's answer.
type ExecResult struct {
	proc.Log
	ExitCode int `json:"exit_code"`
}

type streamPump struct {
	mu     *sync.Mutex
	kind   string
	emit   proc.Emit
	redact []string
	carry  string
	kept   strings.Builder
	// hold is what a long line keeps back when it is flushed: one character less than the longest form
	// of a secret, so one cut by the flush is whole, and hidden, when its rest comes
	hold  int
	sized bool
}

func (p *streamPump) flush(t string) {
	if t == "" {
		return
	}
	shown := text.Redact(t, p.redact)
	p.kept.WriteString(shown)
	p.mu.Lock()
	p.emit(proc.Out{Kind: p.kind, Text: shown})
	p.mu.Unlock()
}

func (p *streamPump) Write(b []byte) (int, error) {
	t := p.carry + js.ValidUTF8(b)
	cut := strings.LastIndexByte(t, '\n')
	if cut >= 0 {
		p.carry = t[cut+1:]
		p.flush(t[:cut+1])
	} else {
		p.carry = t
	}
	if len(p.carry) > 8192 {
		if !p.sized {
			p.sized = true
			p.hold = max(0, text.LongestForm(p.redact)-1)
		}
		// redacted before it is cut: what is flushed holds no whole secret, what is kept may hold the start of one
		shown := text.Redact(p.carry, p.redact)
		at := max(0, len(shown)-p.hold)
		for at > 0 && !utf8.RuneStart(shown[at]) {
			at--
		}
		p.flush(shown[:at])
		p.carry = shown[at:]
	}
	return len(b), nil
}

// Exec is msb.exec: a one-off command on stdin (never on argv), its output streamed.
func (h *Host) Exec(ctx context.Context, name, command, workdir string, timeoutS float64, redact []string, emit proc.Emit) (ExecResult, error) {
	if err := CheckName(name); err != nil {
		return ExecResult{}, err
	}
	if js.Trim(command) == "" {
		return ExecResult{}, errors.New("Give a command")
	}
	args := []string{"exec", "--stream"}
	if w := js.Trim(workdir); w != "" {
		args = append(args, "-w", w)
	}
	if timeoutS > 0 {
		args = append(args, "--timeout", strconv.Itoa(int(timeoutS))+"s")
	}
	args = append(append(args, name, "--"), StdinCommand...)
	b, err := h.Need()
	if err != nil {
		return ExecResult{}, err
	}
	start := proc.Now()
	shownCmd := text.Redact(command, redact)
	emit(proc.StageEvent("Run", shownCmd))
	var mu sync.Mutex
	out := &streamPump{mu: &mu, kind: "out", emit: emit, redact: redact}
	errp := &streamPump{mu: &mu, kind: "err", emit: emit, redact: redact}
	cmd := exec.CommandContext(ctx, b, args...)
	cmd.Env = proc.CleanEnv()
	cmd.Stdin = strings.NewReader(command)
	cmd.Stdout, cmd.Stderr = out, errp
	cmd.Cancel = func() error { return cmd.Process.Signal(syscall.SIGTERM) }
	cmd.WaitDelay = 3 * time.Second
	runErr := cmd.Run()
	out.flush(out.carry)
	errp.flush(errp.carry)
	code := 0
	extra := ""
	var ee *exec.ExitError
	switch {
	case runErr == nil:
	case errors.As(runErr, &ee):
		code = ee.ExitCode()
	default:
		code = -1
		extra = runErr.Error()
	}
	stdout, stderr := tail(out.kept.String(), 4*1024*1024), tail(errp.kept.String(), 4*1024*1024)+extra
	aborted := ctx.Err() != nil
	if aborted {
		stderr += "Cancelled\n"
	}
	success := code == 0 && !aborted
	emit(proc.EndEvent(success))
	if !success && stderr == "" {
		stderr = fmt.Sprintf("exit code %d\n", code)
	}
	return ExecResult{Log: proc.Log{Stage: "Run", Command: shownCmd, Stdout: stdout, Stderr: stderr, Success: success, StartTS: start, EndTS: proc.Now()}, ExitCode: code}, nil
}

// LogSource is msb's --source for a read.
func LogSource(source string, sessions bool) string {
	switch {
	case source == "system":
		return "system"
	case source == "all" && sessions:
		return "all"
	case source == "all":
		return "stdout,stderr,system"
	case sessions:
		return "stdout,stderr,output"
	}
	return "stdout,stderr"
}

// Follow is msb.logs.follow: lines as they come until the call is cancelled.
func (h *Host) Follow(ctx context.Context, name string, tailN int, sessions bool, emit func(any)) error {
	if err := CheckName(name); err != nil {
		return err
	}
	b, err := h.Need()
	if err != nil {
		return err
	}
	src := "stdout,stderr"
	if sessions {
		src = "stdout,stderr,output"
	}
	cmd := exec.CommandContext(ctx, b, "logs", name, "-f", "--json", "--tail", strconv.Itoa(max(0, min(tailN, 20000))), "--source", src)
	cmd.Env = proc.CleanEnv()
	cmd.Cancel = func() error { return cmd.Process.Signal(syscall.SIGTERM) }
	pipe, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	if err := cmd.Start(); err != nil {
		return nil
	}
	buf := make([]byte, 64*1024)
	carry := ""
	for {
		n, rerr := pipe.Read(buf)
		if n > 0 {
			t := carry + js.ValidUTF8(buf[:n])
			cut := strings.LastIndexByte(t, '\n')
			if cut >= 0 {
				for _, l := range ParseLogLines(t[:cut], sessions) {
					emit(l)
				}
				carry = t[cut+1:]
			} else {
				carry = t
			}
		}
		if rerr != nil {
			if !errors.Is(rerr, io.EOF) {
				break
			}
			break
		}
	}
	_ = cmd.Wait()
	return nil
}
