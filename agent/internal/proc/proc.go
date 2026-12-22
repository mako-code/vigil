// Package proc runs commands the way an Update wants them: each a Log (stage,
// command, stdout, stderr, success, times), streamed line by line while it runs, every secret redacted (a long line's
// tail held back until a secret split across chunks is whole), stopped when the call is cancelled.
package proc

import (
	"context"
	"errors"
	"io"
	"os"
	"os/exec"
	"regexp"
	"strings"
	"sync"
	"syscall"
	"time"
	"unicode/utf8"

	"github.com/mako-code/vigil/agent/internal/text"
)

// Log is one step of a run, as Core keeps it in an Update.
type Log struct {
	Stage   string `json:"stage"`
	Command string `json:"command"`
	Stdout  string `json:"stdout"`
	Stderr  string `json:"stderr"`
	Success bool   `json:"success"`
	StartTS int64  `json:"start_ts"`
	EndTS   int64  `json:"end_ts"`
}

// Emit sends one streamed event to the caller (nil sends nothing).
type Emit func(any)

// Stage is the StreamEvent that starts a step.
type Stage struct {
	Kind    string `json:"kind"`
	Stage   string `json:"stage"`
	Command string `json:"command"`
}

// Out is a StreamEvent of output (kind out or err).
type Out struct {
	Kind string `json:"kind"`
	Text string `json:"text"`
}

// End is the StreamEvent that ends a step.
type End struct {
	Kind    string `json:"kind"`
	Success bool   `json:"success"`
}

// StageEvent starts a step.
func StageEvent(stage, command string) Stage { return Stage{"stage", stage, command} }

// OutEvent is output.
func OutEvent(t string) Out { return Out{"out", t} }

// ErrEvent is output on stderr.
func ErrEvent(t string) Out { return Out{"err", t} }

// EndEvent ends a step.
func EndEvent(ok bool) End { return End{"end", ok} }

// Now is the time in ms, as Date.now().
func Now() int64 { return time.Now().UnixMilli() }

// Note is a Log for something that ran no process.
func Note(stage, t string, success bool) Log {
	n := Now()
	l := Log{Stage: stage, Success: success, StartTS: n, EndTS: n}
	if success {
		l.Stdout = t
	} else {
		l.Stderr = t
	}
	return l
}

// Tell streams a log that is already whole, as one that ran would have come: a step only the answer holds moves every
// step after it by one for whoever follows the run.
func Tell(emit Emit, l Log) Log {
	if emit != nil {
		emit(StageEvent(l.Stage, l.Command))
		if l.Stdout != "" {
			emit(OutEvent(l.Stdout + "\n"))
		}
		if l.Stderr != "" {
			emit(ErrEvent(l.Stderr + "\n"))
		}
		emit(EndEvent(l.Success))
	}
	return l
}

// CleanEnv is the process environment without Vigil's own settings and secrets (VIGIL_*), for every child.
func CleanEnv() []string {
	var out []string
	for _, kv := range os.Environ() {
		if !strings.HasPrefix(kv, "VIGIL_") {
			out = append(out, kv)
		}
	}
	return out
}

// Env is CleanEnv with these set over it.
func Env(over map[string]string) []string {
	env := CleanEnv()
	if len(over) == 0 {
		return env
	}
	out := make([]string, 0, len(env)+len(over))
	for _, kv := range env {
		k, _, _ := strings.Cut(kv, "=")
		if _, ok := over[k]; !ok {
			out = append(out, kv)
		}
	}
	for k, v := range over {
		out = append(out, k+"="+v)
	}
	return out
}

var plainArg = regexp.MustCompile(`^[\w@%+=:,./-]+$`)

// Quote is one argument as a shell reads it back.
func Quote(a string) string {
	if plainArg.MatchString(a) {
		return a
	}
	return "'" + strings.ReplaceAll(a, "'", `'\''`) + "'"
}

// ArgvString is a command and its arguments as one shell line.
func ArgvString(cmd string, args []string) string {
	parts := make([]string, 0, len(args)+1)
	parts = append(parts, Quote(cmd))
	for _, a := range args {
		parts = append(parts, Quote(a))
	}
	return strings.Join(parts, " ")
}

// Options are how a command runs.
type Options struct {
	Stage string
	Cwd   string
	Env   map[string]string
	Emit  Emit
	// Ctx stops the command and all it started (SIGTERM, then SIGKILL 5 s later) when it ends
	Ctx    context.Context
	Redact []string
	// Display is what the log shows as the command (the joined argv by default)
	Display string
	// Input is written to stdin, then closed (nil: an empty stdin)
	Input *string
	// MaxOutput is what each stream keeps (4 MiB by default; what streamed is not cut)
	MaxOutput int
	// Stdout, when set, also gets stdout's raw bytes (never redacted: for a caller that parses them)
	Stdout io.Writer
}

type pump struct {
	mu      *sync.Mutex
	emit    Emit
	kind    string
	secrets []string
	hold    int
	max     int
	carry   string
	partial []byte
	kept    strings.Builder
	raw     io.Writer
}

func (p *pump) keep(t string) {
	p.kept.WriteString(t)
	if p.kept.Len() > p.max*2 {
		s := p.kept.String()
		p.kept.Reset()
		p.kept.WriteString(s[len(s)-p.max:])
	}
}

func (p *pump) send(t string) {
	if t == "" {
		return
	}
	p.mu.Lock()
	if p.emit != nil {
		p.emit(Out{p.kind, t})
	}
	p.mu.Unlock()
	p.keep(t)
}

func (p *pump) Write(b []byte) (int, error) {
	if p.raw != nil {
		_, _ = p.raw.Write(b)
	}
	data := append(p.partial, b...)
	// a multi-byte character cut by the chunk waits for its rest
	cut := len(data)
	for i := 0; i < 3 && i < len(data); i++ {
		c := data[len(data)-1-i]
		if c&0xc0 != 0x80 {
			if !utf8.FullRune(data[len(data)-1-i:]) {
				cut = len(data) - 1 - i
			}
			break
		}
	}
	p.partial = append([]byte(nil), data[cut:]...)
	t := text.Redact(p.carry+strings.ToValidUTF8(string(data[:cut]), "�"), p.secrets)
	nl := strings.LastIndexByte(t, '\n')
	ready := ""
	if nl >= 0 {
		ready, p.carry = t[:nl+1], t[nl+1:]
	} else {
		p.carry = t
	}
	if len(p.carry) > 8192 {
		at := len(p.carry) - p.hold
		if at < 0 {
			at = 0
		}
		for at > 0 && !utf8.RuneStart(p.carry[at]) {
			at--
		}
		p.send(p.carry[:at])
		p.carry = p.carry[at:]
	}
	p.send(ready)
	return len(b), nil
}

func (p *pump) flush() {
	if len(p.partial) > 0 {
		p.carry = text.Redact(p.carry+strings.ToValidUTF8(string(p.partial), "�"), p.secrets)
		p.partial = nil
	}
	p.send(p.carry)
	p.carry = ""
}

func (p *pump) result() string {
	s := p.kept.String()
	if len(s) > p.max {
		s = s[len(s)-p.max:]
	}
	return s
}

// grace is how long a stopped command has to end by itself before it is killed.
const grace = 5 * time.Second

// OwnGroup has a command start in a process group of its own, so StopGroup reaches what it starts too: a signal to
// `sh` alone leaves the command it runs going on the host.
func OwnGroup(cmd *exec.Cmd) { cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true} }

// StopGroup ends a group OwnGroup made (pid is its first process): SIGTERM, then SIGKILL to what is left 5 s later. It
// answers when none of it runs any more. The number stays the group's while a process is in it, so it is asked again
// and again, not kept for later: 5 s after the last one ended it may be another program's.
func StopGroup(pid int) {
	if syscall.Kill(-pid, syscall.SIGTERM) != nil {
		return
	}
	for end := time.Now().Add(grace); time.Now().Before(end); {
		time.Sleep(20 * time.Millisecond)
		// macOS says EPERM, not ESRCH, of a group whose last process has ended and is not yet waited for
		if syscall.Kill(-pid, 0) != nil {
			return
		}
	}
	_ = syscall.Kill(-pid, syscall.SIGKILL)
}

// Run runs a command and answers its Log. It never fails: what went wrong is in the Log.
func Run(name string, args []string, o Options) Log {
	command := o.Display
	if command == "" {
		command = ArgvString(name, args)
	}
	command = text.Redact(command, o.Redact)
	start := Now()
	var mu sync.Mutex
	if o.Emit != nil {
		o.Emit(StageEvent(o.Stage, command))
	}
	ctx := o.Ctx
	if ctx == nil {
		ctx = context.Background()
	}
	max := o.MaxOutput
	if max <= 0 {
		max = 4 * 1024 * 1024
	}
	hold := text.LongestForm(o.Redact) - 1
	if hold < 0 {
		hold = 0
	}
	out := &pump{mu: &mu, emit: o.Emit, kind: "out", secrets: o.Redact, hold: hold, max: max, raw: o.Stdout}
	errp := &pump{mu: &mu, emit: o.Emit, kind: "err", secrets: o.Redact, hold: hold, max: max}
	cmd := exec.CommandContext(ctx, name, args...)
	cmd.Dir = o.Cwd
	cmd.Env = Env(o.Env)
	cmd.Stdout = out
	cmd.Stderr = errp
	if o.Input != nil {
		cmd.Stdin = strings.NewReader(*o.Input)
	}
	OwnGroup(cmd)
	var stopped chan struct{}
	cmd.Cancel = func() error {
		stopped = make(chan struct{})
		go func() {
			defer close(stopped)
			StopGroup(cmd.Process.Pid)
		}()
		return nil
	}
	cmd.WaitDelay = grace
	err := cmd.Run()
	if stopped != nil {
		// a cancelled step is over when nothing of it still writes to the checkout or talks to Docker
		<-stopped
	}
	out.flush()
	errp.flush()
	stdout, stderr := out.result(), errp.result()
	aborted := ctx.Err() != nil
	if errors.Is(err, exec.ErrWaitDelay) && !aborted && cmd.ProcessState.Success() {
		// the command did its work; something it left in the background only held its output open
		err = nil
	}
	var exitErr *exec.ExitError
	if err != nil && !errors.As(err, &exitErr) && !aborted {
		stderr += text.Redact(err.Error()+"\n", o.Redact)
	}
	if aborted {
		stderr += "Cancelled\n"
	}
	success := err == nil && !aborted
	if o.Emit != nil {
		mu.Lock()
		o.Emit(EndEvent(success))
		mu.Unlock()
	}
	return Log{Stage: o.Stage, Command: command, Stdout: stdout, Stderr: stderr, Success: success, StartTS: start, EndTS: Now()}
}

// RunShell runs a shell command as resources write them (lines joined with &&, comments dropped, or a whole script).
func RunShell(command string, shellMode bool, o Options) Log {
	script := text.JoinCommand(command, shellMode)
	if o.Display == "" {
		o.Display = script
	}
	return Run("sh", []string{"-c", script}, o)
}

// Capture is a command's output, or an error with its stderr.
func Capture(ctx context.Context, name string, args []string, cwd string, env map[string]string) (string, error) {
	l := Run(name, args, Options{Stage: "capture", Ctx: ctx, Cwd: cwd, Env: env, MaxOutput: 64 * 1024 * 1024})
	if !l.Success {
		msg := strings.TrimSpace(l.Stderr)
		if msg == "" {
			msg = name + " failed"
		}
		return l.Stdout, errors.New(msg)
	}
	return l.Stdout, nil
}

// Docker runs the docker CLI and answers its output (an error with its stderr).
func Docker(ctx context.Context, args ...string) (string, error) {
	return Capture(ctx, "docker", args, "", nil)
}
