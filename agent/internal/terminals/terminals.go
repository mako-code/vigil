// Package terminals is terminal sessions that outlive the browser tab: a PTY
// per session (a host shell, `docker exec -it` into a container, or `msb exec -t` into a sandbox), its recent output
// kept so a reconnect replays where you were, any number of viewers attached.
package terminals

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
	"unicode/utf8"

	"github.com/creack/pty"

	"github.com/mako-code/vigil/agent/internal/proc"
	"github.com/mako-code/vigil/agent/internal/protocol"
	"github.com/mako-code/vigil/agent/internal/rpc"
	"github.com/mako-code/vigil/agent/internal/safe"
	"github.com/mako-code/vigil/agent/internal/text"
)

const historyBytes = 512 * 1024

// inputMax is how much typed and pasted text waits for a program that is not reading it.
const inputMax = 1024 * 1024

// DefaultShell starts the best shell an image has.
const DefaultShell = `if command -v bash >/dev/null 2>&1; then exec bash; elif command -v ash >/dev/null 2>&1; then exec ash; else exec sh; fi`

// ContainerName is a container's name or id as Docker takes one: never an option of `docker exec`.
var ContainerName = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,254}$`)

func notAContainer(c string) error {
	r := []rune(c)
	if len(r) > 80 {
		r = r[:80]
	}
	return fmt.Errorf("Not a container name: %s", strconv.Quote(string(r)))
}

// SandboxName is a sandbox name msb takes.
var SandboxName = regexp.MustCompile(`^[a-z0-9][a-z0-9_.-]{0,127}$`)

// Spec is a TerminalCreateSpec.
type Spec struct {
	Name      string `json:"name"`
	Kind      string `json:"kind"`
	Container string `json:"container,omitempty"`
	Command   string `json:"command,omitempty"`
	Recreate  string `json:"recreate,omitempty"`
	Cols      int    `json:"cols,omitempty"`
	Rows      int    `json:"rows,omitempty"`
}

// Info is a TerminalInfo.
type Info struct {
	Name         string  `json:"name"`
	Kind         string  `json:"kind"`
	Container    string  `json:"container,omitempty"`
	Command      string  `json:"command"`
	CreatedAt    int64   `json:"created_at"`
	StoredSizeKB float64 `json:"stored_size_kb"`
	Alive        bool    `json:"alive"`
}

type message struct {
	data *string
	exit *int
}

// inputQueue is what viewers typed and pasted, in order, until the program takes it. A PTY takes a few KB and then
// blocks its writer; the goroutine that reads Core's frames writes here instead, so every other call goes on.
type inputQueue struct {
	mu      sync.Mutex
	waiting []string
	bytes   int
	closed  bool
	more    chan struct{}
}

// push takes d whole, or not at all: false when there is no room for it (or the session ended). It never blocks.
func (q *inputQueue) push(d string) bool {
	q.mu.Lock()
	defer q.mu.Unlock()
	// one piece larger than the room is still taken when nothing waits before it
	if q.closed || (q.bytes > 0 && q.bytes+len(d) > inputMax) {
		return false
	}
	q.waiting = append(q.waiting, d)
	q.bytes += len(d)
	select {
	case q.more <- struct{}{}:
	default:
	}
	return true
}

func (q *inputQueue) close() {
	q.mu.Lock()
	defer q.mu.Unlock()
	if !q.closed {
		q.closed, q.waiting = true, nil
		close(q.more)
	}
}

func (q *inputQueue) ended() bool {
	q.mu.Lock()
	defer q.mu.Unlock()
	return q.closed
}

// pump writes the queue to w until the queue is closed.
func (q *inputQueue) pump(w io.Writer) {
	for range q.more {
		for {
			q.mu.Lock()
			if len(q.waiting) == 0 {
				q.mu.Unlock()
				break
			}
			d := q.waiting[0]
			q.waiting = q.waiting[1:]
			q.mu.Unlock()
			_, _ = io.WriteString(w, d)
			q.mu.Lock()
			q.bytes -= len(d)
			q.mu.Unlock()
		}
	}
}

type session struct {
	mu      sync.Mutex
	info    Info
	pty     *os.File
	input   *inputQueue
	cmd     *exec.Cmd
	history string
	viewers map[int]func(message)
	next    int
	exited  *int
	mark    string
	done    chan struct{}
}

// view registers a viewer and answers what came before it: the history, and the exit status of a session that ended.
// One lock covers both, so all the session prints is either in that history or sent to f, never both or neither.
func (s *session) view(f func(message)) (id int, history string, exited *int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.next++
	s.viewers[s.next] = f
	return s.next, s.history, s.exited
}

func (s *session) unview(id int) {
	s.mu.Lock()
	delete(s.viewers, id)
	s.mu.Unlock()
}

// send keeps a message (in the history, or as the exit status) and hands it to every viewer there is at that moment.
func (s *session) send(m message, keep func()) {
	s.mu.Lock()
	if keep != nil {
		keep()
	}
	vs := make([]func(message), 0, len(s.viewers))
	for _, v := range s.viewers {
		vs = append(vs, v)
	}
	s.mu.Unlock()
	for _, v := range vs {
		v(m)
	}
}

// write queues input for the session; false when it was not taken.
func (s *session) write(d string) bool { return s.input.push(d) }

func (s *session) resize(cols, rows int) {
	s.mu.Lock()
	alive := s.exited == nil
	s.mu.Unlock()
	if alive && s.pty != nil && cols > 0 && rows > 0 {
		_ = pty.Setsize(s.pty, &pty.Winsize{Cols: uint16(cols), Rows: uint16(rows)})
	}
}

// Settings are what the agent's config says of terminals.
type Settings struct {
	DefaultCommand            string
	DisableTerminals          bool
	DisableContainerTerminals bool
	Docker                    bool
	// Msb finds the msb binary ("" when none)
	Msb func() string
}

// Terminals are one agent's sessions.
type Terminals struct {
	c        Settings
	mu       sync.Mutex
	sessions map[string]*session
}

// New is an agent's terminals.
func New(c Settings) *Terminals { return &Terminals{c: c, sessions: map[string]*session{}} }

// DockerOff is the refusal of a container's terminal on an agent without Docker.
func DockerOff() error {
	return &rpc.Error{Message: protocol.DockerOffMessage, Code: protocol.DockerOff}
}

// List is every session.
func (t *Terminals) List() []Info {
	t.mu.Lock()
	defer t.mu.Unlock()
	out := []Info{}
	for _, s := range t.sessions {
		s.mu.Lock()
		i := s.info
		i.StoredSizeKB = float64(len(s.history)) / 1024
		i.Alive = s.exited == nil
		s.mu.Unlock()
		out = append(out, i)
	}
	return out
}

func randHex(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func env() []string {
	return append(proc.CleanEnv(), "TERM=xterm-256color", "COLORTERM=truecolor")
}

func home() string {
	if h := os.Getenv("HOME"); h != "" {
		return h
	}
	return "/"
}

func (t *Terminals) start(name, kind, container, command, file string, args []string, cwd string, cols, rows int, mark string) (*session, error) {
	if cols <= 0 {
		cols = 120
	}
	if rows <= 0 {
		rows = 32
	}
	cmd := exec.Command(file, args...)
	cmd.Env = env()
	cmd.Dir = cwd
	f, err := pty.StartWithSize(cmd, &pty.Winsize{Cols: uint16(cols), Rows: uint16(rows)})
	if err != nil {
		return nil, err
	}
	s := &session{info: Info{Name: name, Kind: kind, Container: container, Command: command, CreatedAt: proc.Now(), Alive: true}, pty: f, input: &inputQueue{more: make(chan struct{}, 1)}, cmd: cmd, viewers: map[int]func(message){}, mark: mark, done: make(chan struct{})}
	safe.Go(func() { s.input.pump(f) })
	read := make(chan struct{})
	safe.Go(func() {
		defer close(read)
		buf := make([]byte, 32*1024)
		var whole text.Whole
		for {
			n, err := f.Read(buf)
			if n > 0 {
				d := whole.Next(buf[:n])
				s.send(message{data: &d}, func() { s.history = lastOf(s.history + d) })
			}
			if err != nil {
				return
			}
		}
	})
	safe.Go(func() {
		err := cmd.Wait()
		select {
		case <-read:
		case <-time.After(time.Second):
		}
		code := 0
		var ee *exec.ExitError
		if errors.As(err, &ee) {
			if ws, ok := ee.Sys().(syscall.WaitStatus); ok && ws.Exited() {
				code = ws.ExitStatus()
			}
		}
		s.input.close()
		s.send(message{exit: &code}, func() {
			s.exited = &code
			s.info.Alive = false
		})
		_ = f.Close()
		close(s.done)
	})
	return s, nil
}

// lastOf is the end of h that is kept, from a whole character on.
func lastOf(h string) string {
	at := max(0, len(h)-historyBytes)
	for at > 0 && at < len(h) && !utf8.RuneStart(h[at]) {
		at++
	}
	return h[at:]
}

// Create makes a session (or answers the one of that name, as its recreate rule says).
func (t *Terminals) Create(spec Spec) (Info, error) {
	if spec.Kind == "server" && t.c.DisableTerminals {
		return Info{}, errors.New("Server terminals are disabled on this agent (VIGIL_DISABLE_TERMINALS)")
	}
	if (spec.Kind == "container" || spec.Kind == "sandbox") && t.c.DisableContainerTerminals {
		return Info{}, errors.New("Container terminals are disabled on this agent")
	}
	if spec.Kind == "container" && !t.c.Docker {
		return Info{}, DockerOff()
	}
	command := strings.TrimSpace(spec.Command)
	if command == "" {
		if spec.Kind == "server" {
			command = t.c.DefaultCommand
		} else {
			command = "sh"
		}
	}
	// Keep the name bound to the old session until its replacement starts.
	t.mu.Lock()
	defer t.mu.Unlock()
	existing := t.sessions[spec.Name]
	if existing != nil {
		recreate := spec.Recreate
		if recreate == "" {
			recreate = "Never"
		}
		existing.mu.Lock()
		same := existing.info.Command == command && existing.info.Container == spec.Container
		alive := existing.exited == nil
		info := existing.info
		existing.mu.Unlock()
		if alive && (recreate == "Never" || (recreate == "DifferentCommand" && same)) {
			return info, nil
		}
	}
	var file, cwd, mark string
	var args []string
	shell := func() []string {
		if command == "sh" || command == "auto" {
			return []string{"sh", "-c", DefaultShell}
		}
		return []string{"sh", "-c", command}
	}
	switch spec.Kind {
	case "container":
		if spec.Container == "" {
			return Info{}, errors.New("No container given")
		}
		if !ContainerName.MatchString(spec.Container) {
			return Info{}, notAContainer(spec.Container)
		}
		file = "docker"
		mark = randHex(12)
		args = append([]string{"exec", "-it", "-e", "TERM=xterm-256color", "-e", "VIGIL_TERMINAL=" + mark, spec.Container}, shell()...)
	case "sandbox":
		if spec.Container == "" {
			return Info{}, errors.New("No sandbox given")
		}
		if !SandboxName.MatchString(spec.Container) {
			return Info{}, fmt.Errorf("Not a sandbox name: %s", spec.Container)
		}
		msb := ""
		if t.c.Msb != nil {
			msb = t.c.Msb()
		}
		if msb == "" {
			return Info{}, errors.New("microsandbox is not installed on this host")
		}
		file = msb
		args = append([]string{"exec", "-t", "-e", "TERM=xterm-256color", spec.Container, "--"}, shell()...)
		cwd = home()
	default:
		file = "/bin/sh"
		args = []string{"-c", command}
		cwd = home()
	}
	s, err := t.start(spec.Name, spec.Kind, spec.Container, command, file, args, cwd, spec.Cols, spec.Rows, mark)
	if err != nil {
		return Info{}, fmt.Errorf("Terminals are unavailable on this agent: %w", err)
	}
	t.sessions[spec.Name] = s
	if existing != nil {
		// Reaping can take seconds. Never look up the reused name from this goroutine.
		safe.Go(existing.stop)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.info, nil
}

func reapScript(mark string) string {
	return `m='VIGIL_TERMINAL=` + mark + `'; found() { for p in /proc/[0-9]*; do [ "${p#/proc/}" = "$$" ] && continue; grep -q "$m" "$p/environ" 2>/dev/null && echo "${p#/proc/}"; done; }; ` +
		`l=$(found); [ -z "$l" ] && exit 0; kill -HUP $l 2>/dev/null; i=0; while [ $i -lt 10 ]; do sleep 0.2; l=$(found); [ -z "$l" ] && exit 0; i=$((i+1)); done; kill -KILL $l 2>/dev/null; exit 0`
}

var markRe = regexp.MustCompile(`^[a-f0-9]{16,64}$`)

// Reap ends what a container terminal started there (every process carrying its mark); within 15 s.
func Reap(container, mark string) {
	if !markRe.MatchString(mark) || !ContainerName.MatchString(container) {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "docker", "exec", container, "sh", "-c", reapScript(mark))
	cmd.Env = proc.CleanEnv()
	_ = cmd.Run()
}

// Delete ends a session: its PTY, and in a container what its shell started there.
func (t *Terminals) Delete(name string) error {
	t.mu.Lock()
	s := t.sessions[name]
	delete(t.sessions, name)
	t.mu.Unlock()
	if s != nil {
		s.stop()
	}
	return nil
}

func (s *session) stop() {
	s.input.close()
	if s.cmd != nil && s.cmd.Process != nil {
		_ = s.cmd.Process.Signal(syscall.SIGHUP)
	}
	s.mu.Lock()
	code := 0
	if s.exited != nil {
		code = *s.exited
	}
	s.mu.Unlock()
	s.send(message{exit: &code}, nil)
	if s.mark != "" && s.info.Container != "" {
		Reap(s.info.Container, s.mark)
	}
}

// DeleteAll detaches the current sessions before stopping them, so a new session
// with a reused name cannot be deleted by an outstanding cleanup.
func (t *Terminals) DeleteAll() int {
	t.mu.Lock()
	sessions := t.sessions
	t.sessions = make(map[string]*session)
	t.mu.Unlock()
	var wg sync.WaitGroup
	for _, s := range sessions {
		wg.Go(func() { _ = safe.Do(s.stop) })
	}
	wg.Wait()
	return len(sessions)
}

// Data is a terminal's output event.
type Data struct {
	Data   string `json:"data"`
	Replay bool   `json:"replay,omitempty"`
	Stderr bool   `json:"stderr,omitempty"`
}

// Exit is an attach's answer.
type Exit struct {
	ExitCode *int `json:"exit_code,omitempty"`
}

type input struct {
	Data   *string `json:"data"`
	Resize *struct {
		Cols float64 `json:"cols"`
		Rows float64 `json:"rows"`
	} `json:"resize"`
}

// heldOutput is what a session prints while a viewer is still being sent the history.
type heldOutput struct {
	mu   sync.Mutex
	text strings.Builder
	over bool
}

// keep holds d; false when the replay is over, or when so much is held that the session has to wait for the viewer.
func (h *heldOutput) keep(d string) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.over || h.text.Len() >= historyBytes {
		return false
	}
	h.text.WriteString(d)
	return true
}

// take answers what is held; with nothing left the replay is over and nothing more is held.
func (h *heldOutput) take() string {
	h.mu.Lock()
	defer h.mu.Unlock()
	d := h.text.String()
	h.text.Reset()
	h.over = d == ""
	return d
}

// Attach streams a session to one viewer until it detaches (the call is cancelled) or the session ends.
func (t *Terminals) Attach(c *rpc.Call, name string, cols, rows int) (Exit, error) {
	t.mu.Lock()
	s := t.sessions[name]
	t.mu.Unlock()
	if s == nil {
		return Exit{}, fmt.Errorf("No terminal named %s", name)
	}
	if cols > 0 && rows > 0 {
		s.resize(cols, rows)
	}
	ended := make(chan int, 1)
	// turn is held until the replay went out: the session's end waits behind it. What it prints meanwhile is held, not
	// waited with: a PTY nobody reads stops the program, for every viewer
	var turn sync.Mutex
	turn.Lock()
	var held heldOutput
	id, hist, exited := s.view(func(m message) {
		if m.exit != nil {
			// not waited for here: ending a session does not hang on a viewer whose link is slow
			safe.Go(func() {
				turn.Lock()
				defer turn.Unlock()
				select {
				case ended <- *m.exit:
				default:
				}
			})
			return
		}
		if m.data == nil || held.keep(*m.data) {
			return
		}
		turn.Lock()
		defer turn.Unlock()
		_ = c.Emit(Data{Data: *m.data})
	})
	defer s.unview(id)
	func() {
		defer turn.Unlock()
		if hist != "" {
			_ = c.Emit(Data{Data: hist, Replay: true})
		}
		for d := held.take(); d != ""; d = held.take() {
			_ = c.Emit(Data{Data: d})
		}
	}()
	if exited != nil {
		e := *exited
		return Exit{&e}, nil
	}
	// said from here, not from the reading goroutine: sending can block too
	full := make(chan struct{}, 1)
	var told atomic.Bool
	c.OnInput(func(raw json.RawMessage) {
		var in input
		if json.Unmarshal(raw, &in) != nil {
			return
		}
		if in.Data != nil {
			if s.write(*in.Data) {
				told.Store(false)
			} else if !s.input.ended() && !told.Swap(true) {
				select {
				case full <- struct{}{}:
				default:
				}
			}
		}
		if in.Resize != nil && in.Resize.Cols > 0 && in.Resize.Rows > 0 {
			s.resize(int(min(in.Resize.Cols, 1000)), int(min(in.Resize.Rows, 500)))
		}
	})
	for {
		select {
		case code := <-ended:
			return Exit{&code}, nil
		case <-c.Ctx.Done():
			return Exit{}, nil
		case <-full:
			_ = c.Emit(Data{Data: inputFull})
		}
	}
}

// inputFull is what a viewer reads in the terminal when input was not taken.
const inputFull = "\r\n[Vigil: the program is not reading its input and too much is waiting. What you just typed or pasted was left out.]\r\n"

// Run is one command on this host without a TTY: its output streamed as it comes (stderr marked), its exit status.
func (t *Terminals) Run(c *rpc.Call, command string) (map[string]int, error) {
	if t.c.DisableTerminals {
		return nil, errors.New("Server terminals are disabled on this agent (VIGIL_DISABLE_TERMINALS)")
	}
	if strings.TrimSpace(command) == "" {
		return nil, errors.New("Give a command")
	}
	cmd := exec.Command("/bin/sh", "-c", command)
	cmd.Dir = home()
	cmd.Env = proc.CleanEnv()
	out, _ := cmd.StdoutPipe()
	errp, _ := cmd.StderrPipe()
	proc.OwnGroup(cmd)
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	var mu sync.Mutex
	var wg sync.WaitGroup
	pump := func(r io.Reader, stderr bool) {
		defer wg.Done()
		buf := make([]byte, 32*1024)
		var whole text.Whole
		send := func(t string) {
			if t != "" {
				mu.Lock()
				defer mu.Unlock()
				_ = c.Emit(Data{Data: t, Stderr: stderr})
			}
		}
		for {
			n, err := r.Read(buf)
			send(whole.Next(buf[:n]))
			if err != nil {
				send(whole.Rest())
				return
			}
		}
	}
	wg.Add(2)
	safe.Go(func() { pump(out, false) })
	safe.Go(func() { pump(errp, true) })
	stopped := make(chan struct{})
	stop := context.AfterFunc(c.Ctx, func() {
		defer close(stopped)
		proc.StopGroup(cmd.Process.Pid)
		// a process that left the group may hold the output open for ever
		_ = out.Close()
		_ = errp.Close()
	})
	wg.Wait()
	err := cmd.Wait()
	if !stop() {
		<-stopped
	}
	code := 0
	var ee *exec.ExitError
	if errors.As(err, &ee) {
		ws, _ := ee.Sys().(syscall.WaitStatus)
		switch {
		case ws.Exited():
			code = ws.ExitStatus()
		case ws.Signaled():
			code = 128 + int(ws.Signal())
		default:
			code = 1
		}
	} else if err != nil {
		return nil, err
	}
	return map[string]int{"exit_code": code}, nil
}

// typedCommand is a command as a line the shell of a session takes whole. What a person writes may end in a comment, a &
// or a ;, or not be a command at all (a quote left open): typed as it is it took the end mark behind it along, and the
// call waited for ever. `eval` keeps it apart. `command` before it keeps a syntax error from ending the line in ash and
// dash; zsh's own `command` runs no builtins, its `builtin` does.
const typedEval = `$([ "$ZSH_VERSION" ] && echo builtin || echo command) eval`

func typedCommand(command string) string {
	return typedEval + ` '` + strings.ReplaceAll(command, "'", `'\''`) + "'"
}

// lineMax is how long a line Execute types may be, in bytes: ash's line editor keeps 1023 characters of one, a TTY 4095
// (1024 on macOS, for all that waits to be read).
const lineMax = 500

// typedPieces are the assignments that put a command into a variable of the shell, each short enough for one line. One
// that ends a line of the command is typed as two, the second its closing quote. A control character is never typed (a
// line editor completes a word at a tab, and an escape begins a key): the shell makes it itself, a tab once for all.
func typedPieces(command, variable string) []string {
	var out []string
	if strings.Contains(command, "\t") {
		out = append(out, variable+`_t="$(printf '\011')"`)
	}
	piece := variable + "='"
	next := func() {
		out = append(out, piece+"'")
		piece = variable + "=$" + variable + "'"
	}
	for _, r := range command {
		c := string(r)
		switch {
		case r == '\'':
			c = `'\''`
		case r == '\t':
			c = `'"$` + variable + `_t"'`
		case typedNever(r):
			c = fmt.Sprintf(`'"$(printf '\%03o')"'`, r)
		}
		if len(piece)+len(c) > lineMax {
			next()
		}
		piece += c
		if r == '\n' {
			next()
		}
	}
	next()
	return out
}

// typedNever is a control character, which a shell's line editor takes for a key.
func typedNever(r rune) bool { return r != '\n' && (r < ' ' || r == 0x7f) }

// Execute types one command into a session and streams until it prints its sentinel with the exit code.
func (t *Terminals) Execute(c *rpc.Call, name, command string, init *Spec) (map[string]int, error) {
	t.mu.Lock()
	s := t.sessions[name]
	t.mu.Unlock()
	if s == nil {
		if init == nil {
			return nil, fmt.Errorf("No terminal named %s", name)
		}
		sp := *init
		sp.Name = name
		if _, err := t.Create(sp); err != nil {
			return nil, err
		}
		t.mu.Lock()
		s = t.sessions[name]
		t.mu.Unlock()
		if s == nil {
			return nil, fmt.Errorf("No terminal named %s", name)
		}
	}
	id := randHex(4)
	start := "__VIGIL_START_" + id + "__"
	end := "__VIGIL_END_" + id + "__"
	endRe := regexp.MustCompile(regexp.QuoteMeta(end) + `:(\d+)`)
	s.mu.Lock()
	before := s.history
	s.mu.Unlock()
	captured := ""
	scrub := func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		at := strings.LastIndex(s.history, end)
		after := ""
		if at >= 0 {
			if nl := strings.IndexByte(s.history[at:], '\n'); nl >= 0 {
				after = s.history[at+nl+1:]
			}
		}
		s.history = before + captured + after
	}
	result := make(chan int, 1)
	// a long command goes in piece by piece, each once the shell has taken the one before: what a TTY holds of input
	// nobody reads yet is little, and on some systems the rest is dropped
	next := "__vigil_next_" + id + "__"
	taken := make(chan struct{}, 1)
	var mu sync.Mutex
	buf := ""
	started := false
	finished := false
	vid, _, _ := s.view(func(m message) {
		mu.Lock()
		defer mu.Unlock()
		if finished {
			return
		}
		if m.exit != nil {
			finished = true
			result <- *m.exit
			return
		}
		if m.data != nil {
			buf += *m.data
		}
		if !started {
			for _, nl := range []string{"\r\n", "\n"} {
				if i := strings.Index(buf, next+nl); i >= 0 {
					buf = buf[i+len(next+nl):]
					taken <- struct{}{}
				}
			}
			i := strings.Index(buf, start+"\r\n")
			if i < 0 {
				i = strings.Index(buf, start+"\n")
			}
			if i < 0 || strings.LastIndex(buf, start) != i {
				return
			}
			started = true
			buf = strings.TrimPrefix(strings.TrimPrefix(buf[i+len(start):], "\r"), "\n")
		}
		if loc := endRe.FindStringSubmatchIndex(buf); loc != nil {
			_ = c.Emit(Data{Data: buf[:loc[0]]})
			captured += buf[:loc[0]]
			code, _ := strconv.Atoi(buf[loc[2]:loc[3]])
			finished = true
			time.AfterFunc(80*time.Millisecond, scrub)
			result <- code
			return
		}
		if keep := strings.LastIndexByte(buf, '\n'); keep >= 0 {
			_ = c.Emit(Data{Data: buf[:keep+1]})
			captured += buf[:keep+1]
			buf = buf[keep+1:]
		}
	})
	defer s.unview(vid)
	noInput := fmt.Errorf("%s takes no input now: it ended, or its program is not reading what was sent before", name)
	typed, forget := typedCommand(command), ""
	if len(typed) > lineMax || strings.ContainsFunc(command, typedNever) {
		variable := "vigil_" + id
		for _, piece := range typedPieces(command, variable) {
			if !s.write(piece + "; printf '%s\\n' '" + next + "'\n") {
				return nil, noInput
			}
			select {
			case <-taken:
			case code := <-result:
				return map[string]int{"exit_code": code}, nil
			case <-c.Ctx.Done():
				s.write("\x03")
				return map[string]int{"exit_code": 130}, nil
			}
		}
		typed, forget = typedEval+` "$`+variable+`"`, "; unset "+variable+" "+variable+"_t"
	}
	if !s.write("printf '%s\\n' '" + start + "'; " + typed + "; printf '%s:%s\\n' '" + end + "' \"$?\"" + forget + "\n") {
		return nil, noInput
	}
	select {
	case code := <-result:
		return map[string]int{"exit_code": code}, nil
	case <-c.Ctx.Done():
		s.write("\x03")
		return map[string]int{"exit_code": 130}, nil
	}
}

// Exec is a one-off TTY that is not kept as a session (it closes with the viewer): a container's shell, a sandbox's,
// or `docker attach` to a container's main process.
func (t *Terminals) Exec(c *rpc.Call, container, shell string, cols, rows int, attach, sandbox bool) (Exit, error) {
	name := "__ephemeral_" + randHex(6)
	if attach && !t.c.Docker {
		return Exit{}, DockerOff()
	}
	if attach {
		if !ContainerName.MatchString(container) {
			return Exit{}, notAContainer(container)
		}
		s, err := t.start(name, "container", container, "attach", "docker", []string{"attach", "--sig-proxy=false", container}, "", cols, rows, "")
		if err != nil {
			return Exit{}, fmt.Errorf("Terminals are unavailable on this agent: %w", err)
		}
		t.mu.Lock()
		t.sessions[name] = s
		t.mu.Unlock()
	} else {
		kind := "container"
		if sandbox {
			kind = "sandbox"
		}
		if shell == "" {
			shell = "sh"
		}
		if _, err := t.Create(Spec{Name: name, Kind: kind, Container: container, Command: shell, Cols: cols, Rows: rows}); err != nil {
			return Exit{}, err
		}
	}
	defer func() { _ = t.Delete(name) }()
	return t.Attach(c, name, cols, rows)
}
