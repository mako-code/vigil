// Package volumes is named volumes beyond reading them: backups (a tar made by
// a throwaway helper container, gzipped, optionally encrypted to the backup key's public half, hashed here, to a folder
// on this server or to S3, a manifest beside it), restores (the archive's checksum checked against the one Core
// recorded, every entry checked, then the volume emptied and the archive extracted), single files out of a
// backup, and edits of a volume's files. Every helper runs with no network, every capability dropped but the few its
// job needs, no new privileges, a read-only root, and the named volume as its only mount; names and paths are
// arguments of a fixed script ("$1"), never part of it.
package volumes

import (
	"bytes"
	"compress/gzip"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"hash"
	"io"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/mako-code/vigil/agent/internal/crypt"
	"github.com/mako-code/vigil/agent/internal/dockerx"
	"github.com/mako-code/vigil/agent/internal/proc"
	"github.com/mako-code/vigil/agent/internal/rpc"
	"github.com/mako-code/vigil/agent/internal/s3"
	"github.com/mako-code/vigil/agent/internal/safe"
	"github.com/mako-code/vigil/agent/internal/self"
	"github.com/mako-code/vigil/agent/internal/tarx"
	"github.com/mako-code/vigil/agent/internal/text"
)

// VolumeName is a volume name Docker takes.
var VolumeName = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,254}$`)

// BackupStamp is a backup's own name: when it was made (UTC) and four hex digits.
var BackupStamp = regexp.MustCompile(`^\d{8}T\d{6}Z-[0-9a-f]{4}$`)
var backupID = regexp.MustCompile(`^(local|s3):([a-zA-Z0-9][a-zA-Z0-9_.-]{0,254})/(\d{8}T\d{6}Z-[0-9a-f]{4})$`)

const (
	// TextMax is the largest text file Vigil writes into a volume.
	TextMax = 256 * 1024
	// UploadMax is the largest file uploaded into a volume.
	UploadMax = 512 * 1024 * 1024
	// ManifestFilesMax is the most entries a manifest lists.
	ManifestFilesMax = 200_000
	// ListMax is the most entries a backup's file list read from its archive holds.
	ListMax = 1_000_000
	// FolderMax is the most entries of one folder an answer holds, a volume's or a backup's: 20 000 names of 255
	// characters fit what Core takes, and more is no list anybody reads
	FolderMax = 20_000
	// RestoreSlack is what an S3 restore's download may run past the size recorded for it.
	RestoreSlack = 64 * 1024
)

// ParseID reads a backup's id back.
func ParseID(id string) (dest, volume, stamp string, ok bool) {
	m := backupID.FindStringSubmatch(id)
	if m == nil {
		return "", "", "", false
	}
	return m[1], m[2], m[3], true
}

// StampTime is when a stamp was made (ms).
func StampTime(stamp string) int64 {
	if len(stamp) < 16 {
		return 0
	}
	t, err := time.Parse("20060102T150405Z", stamp[:16])
	if err != nil {
		return 0
	}
	return t.UnixMilli()
}

// Path is a path inside a volume as Vigil writes to it: relative, no `.` or `..` part, no empty part, no NUL or line
// break, at most 4096 bytes. "" is the top (allowTop).
func Path(p string, allowTop bool) (string, error) {
	if strings.ContainsAny(p, "\x00\n\r") {
		return "", errors.New("A path in a volume has no NUL or line break in it")
	}
	rel := strings.TrimRight(strings.TrimLeft(p, "/"), "/")
	if rel == "" {
		if allowTop {
			return "", nil
		}
		return "", errors.New("Name a file or folder in the volume")
	}
	parts := strings.Split(rel, "/")
	for _, x := range parts {
		if x == "" || x == "." || x == ".." {
			return "", errors.New(`Paths may not leave the volume (no "..", "." or empty part)`)
		}
	}
	if len(rel) > 4096 {
		return "", errors.New("That path is too long")
	}
	for _, x := range parts {
		if len(x) > 255 {
			return "", errors.New("That path is too long")
		}
	}
	return rel, nil
}

// Steps are a call's Logs, streamed while they run.
type Steps struct {
	Logs    []proc.Log
	cur     int
	emit    proc.Emit
	secrets []string
}

// NewSteps is a call's steps (secrets of 4 characters or more redacted).
func NewSteps(emit proc.Emit, secrets ...string) *Steps {
	s := &Steps{cur: -1, emit: emit, Logs: []proc.Log{}}
	for _, x := range secrets {
		if len(x) >= 4 {
			s.secrets = append(s.secrets, x)
		}
	}
	return s
}

func (s *Steps) open() bool { return s.cur >= 0 && s.Logs[s.cur].EndTS == 0 }

// Stage starts a step (ending the one before).
func (s *Steps) Stage(stage, command string) {
	if s.open() {
		s.End(true)
	}
	c := text.Redact(command, s.secrets)
	s.Logs = append(s.Logs, proc.Log{Stage: stage, Command: c, Success: true, StartTS: proc.Now()})
	s.cur = len(s.Logs) - 1
	s.emit(proc.StageEvent(stage, c))
}

// Out says a line.
func (s *Steps) Out(t string) {
	t = text.Redact(t, s.secrets) + "\n"
	if s.cur >= 0 {
		s.Logs[s.cur].Stdout += t
	}
	s.emit(proc.OutEvent(t))
}

// Err says a line that went wrong.
func (s *Steps) Err(t string) {
	t = text.Redact(t, s.secrets) + "\n"
	if s.cur >= 0 {
		s.Logs[s.cur].Stderr += t
	}
	s.emit(proc.ErrEvent(t))
}

// End ends the step.
func (s *Steps) End(success bool) {
	if !s.open() {
		return
	}
	s.Logs[s.cur].Success = success
	s.Logs[s.cur].EndTS = proc.Now()
	s.emit(proc.EndEvent(success))
}

// Fail says why the call stopped.
func (s *Steps) Fail(t string) {
	if !s.open() {
		s.Stage("Stopped", "")
	}
	s.Err(t)
	s.End(false)
}

var exitWords = map[int]string{
	3:  "That path leaves the volume through a link",
	4:  "There is no such folder in the volume",
	5:  "Something of that name is already there",
	6:  "That is not a file",
	7:  "That file is too large to edit here (256 KB at most)",
	8:  "That file is not text (it has NUL bytes)",
	9:  "There is nothing of that name in the volume",
	10: "That is a link: links are not written through",
	11: "The upload was cut short; nothing was written",
	13: "There is no room for it: the volume is full. Nothing was written",
}

const parent = `f="$1"; d=$(dirname -- "$f"); b=$(basename -- "$f"); r=$(readlink -f -- "/v/$d") || exit 4; case "$r" in /v|/v/*) ;; *) exit 3;; esac; [ -d "$r" ] || exit 4; p="$r/$b"`

// Scripts are the helper's fixed scripts.
var Scripts = map[string]string{
	"write":  parent + `; if [ -L "$p" ]; then exit 10; fi; if [ -e "$p" ]; then [ -f "$p" ] || exit 6; [ "$(stat -c %s "$p")" -le "$2" ] || exit 7; tr -d '\000' < "$p" | cmp -s - "$p" || exit 8; o=$(stat -c %u:%g "$p"); m=$(stat -c %a "$p"); else o=$(stat -c %u:%g "$r"); m=644; fi; t=$(mktemp "$r/.vigil-edit-XXXXXX") || exit 12; head -c "$3" > "$t" || { n=$(stat -f -c %a "$r"); rm -f -- "$t"; [ "$n" != 0 ] || exit 13; exit 12; }; [ "$(stat -c %s "$t")" = "$3" ] || { rm -f -- "$t"; exit 11; }; chown -h "$o" "$t"; chmod "$m" "$t"; mv -f -- "$t" "$p"`,
	"upload": parent + `; if [ -e "$p" ] || [ -L "$p" ]; then exit 5; fi; t=$(mktemp "$r/.vigil-upload-XXXXXX") || exit 12; head -c "$2" > "$t" || { n=$(stat -f -c %a "$r"); rm -f -- "$t"; [ "$n" != 0 ] || exit 13; exit 12; }; [ "$(stat -c %s "$t")" = "$2" ] || { rm -f -- "$t"; exit 11; }; chown -h "$(stat -c %u:%g "$r")" "$t"; chmod 644 "$t"; mv -n -T -- "$t" "$p" && [ ! -e "$t" ] || { rm -f -- "$t"; exit 5; }`,
	"mkdir":  parent + `; if [ -e "$p" ] || [ -L "$p" ]; then exit 5; fi; mkdir -- "$p" || exit 5; chown -h "$(stat -c %u:%g "$r")" "$p"`,
	"delete": parent + `; if [ ! -e "$p" ] && [ ! -L "$p" ]; then exit 9; fi; rm -rf -- "$p"`,
	"move":   `f="$1"; r1=$(readlink -f -- "/v/$(dirname -- "$f")") || exit 9; case "$r1" in /v|/v/*) ;; *) exit 3;; esac; s="$r1/$(basename -- "$f")"; if [ ! -e "$s" ] && [ ! -L "$s" ]; then exit 9; fi; g="$2"; r2=$(readlink -f -- "/v/$(dirname -- "$g")") || exit 4; case "$r2" in /v|/v/*) ;; *) exit 3;; esac; [ -d "$r2" ] || exit 4; t="$r2/$(basename -- "$g")"; if [ -e "$t" ] || [ -L "$t" ]; then exit 5; fi; mv -n -T -- "$s" "$t" && [ ! -e "$s" ] && [ ! -L "$s" ] || exit 5`,
	// find empties it: with very many files at the top, their names are more than one command line holds
	// it says a line first: from then on the volume is not what it was
	"restore": `set -e; echo; find /v -mindepth 1 -maxdepth 1 -exec rm -rf -- {} +; exec tar -x -f - -C /v --numeric-owner`,
	// the room for a restore, in KB: what is free and, when that is not enough, what the volume holds now. A file system
	// that packs what it holds has more room than it says: it is not asked
	"room": `set -- "$1" $(stat -f -c '%a %S %T' /v); case "$4" in zfs|btrfs) exit 0;; esac; f=$(($2*$3/1024)); [ "$f" -ge "$1" ] || echo "$f $(du -sk /v | cut -f1)"`,
	// what goes when these files do, in KB: one with another name stays
	"held":    `cd /v || exit 4; n=0; while IFS= read -r p; do set -- $(stat -c '%h %b %B' "./$p" 2>/dev/null); [ "$1" = 1 ] && n=$((n+$2*$3)); done; echo $((n/1024))`,
	"look":    `cd /v || exit 4; while IFS= read -r line; do k=${line%% *}; p=${line#* }; case "$k" in a|d) if [ -L "$p" ]; then echo "L $p"; elif [ -e "$p" ] && [ ! -d "$p" ]; then if [ "$k" = a ]; then echo "N $p"; else echo "E $p"; fi; elif [ "$k" = a ] && [ ! -e "$p" ]; then echo "M $p"; fi;; f) if [ -L "$p" ] || [ -e "$p" ]; then if [ -d "$p" ] && [ ! -L "$p" ]; then echo "D $p"; else echo "E $p"; fi; fi;; esac; done`,
	"clear":   `cd /v || exit 4; while IFS= read -r p; do if [ -d "$p" ] && [ ! -L "$p" ]; then continue; fi; rm -f -- "$p" || exit 5; done`,
	"extract": `cd /v || exit 4; exec tar -x -k -f - -C /v --numeric-owner`,
}

var readCaps = []string{"--cap-add", "DAC_READ_SEARCH"}
var writeCaps = []string{"--cap-add", "CHOWN", "--cap-add", "DAC_OVERRIDE", "--cap-add", "FOWNER"}

// HelperArgs are `docker run`'s arguments for a helper on one named volume.
func HelperArgs(image, volume, name string, write, stdin bool, caps []string, cmd []string) ([]string, error) {
	if !VolumeName.MatchString(volume) {
		return nil, fmt.Errorf("%s is not a volume name", volume)
	}
	a := []string{"run", "--rm", "--name", name}
	if stdin {
		a = append(a, "-i")
	}
	a = append(a, "--network", "none", "--log-driver", "none", "--pids-limit", "64", "--cap-drop", "ALL")
	if caps == nil {
		caps = readCaps
		if write {
			caps = writeCaps
		}
	}
	a = append(a, caps...)
	mount := "type=volume,src=" + volume + ",dst=/v"
	if !write {
		mount += ",readonly"
	}
	a = append(a, "--security-opt", "no-new-privileges", "--read-only", "--mount", mount, image)
	return append(a, cmd...), nil
}

type helper struct {
	cmd    *exec.Cmd
	name   string
	stdin  io.WriteCloser
	stdout io.ReadCloser
	mu     sync.Mutex
	stderr bytes.Buffer
	stop   func() bool
	// exited is closed when the docker client is through, removed when a cancelled helper's container is gone
	exited, removed chan struct{}
	// vanished are the files tar found gone when it came to them, wrong what else it said
	line            []byte
	vanished, wrong int
}

var vanishedLine = regexp.MustCompile(`^tar: (.+: No such file or directory|error exit delayed from previous errors)$`)

func (h *helper) Write(p []byte) (int, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.line = append(h.line, p...)
	for {
		nl := bytes.IndexByte(h.line, '\n')
		if nl < 0 {
			break
		}
		if vanishedLine.Match(h.line[:nl]) {
			h.vanished++
		} else {
			h.wrong++
		}
		h.line = h.line[nl+1:]
	}
	if h.stderr.Len() < 8192 {
		h.stderr.Write(p)
	}
	return len(p), nil
}

// gone is how many files went away (tar ends with a line of its own about them).
func (h *helper) gone() int {
	h.mu.Lock()
	defer h.mu.Unlock()
	return max(1, h.vanished-strings.Count(h.stderr.String(), "error exit delayed"))
}

func (h *helper) firstLine() string {
	t := strings.SplitN(h.errText(), "\n", 2)[0]
	return strings.TrimSuffix(strings.TrimPrefix(t, "tar: "), ": No such file or directory")
}

func (h *helper) errText() string {
	h.mu.Lock()
	defer h.mu.Unlock()
	return strings.TrimSpace(h.stderr.String())
}

func rmContainer(name string) {
	cmd := exec.Command("docker", "rm", "-f", name)
	cmd.Env = proc.CleanEnv()
	_ = cmd.Run()
}

// abort ends a helper whose work failed. Its container is removed: a signal does nothing to the first process of one, and
// tar would read the whole volume before anybody heard of the failure.
func (h *helper) abort() {
	_ = h.cmd.Process.Signal(syscall.SIGTERM)
	rmContainer(h.name)
}

// spawn starts a helper; a cancelled call removes it (killing the docker client alone leaves the container running).
func spawn(ctx context.Context, args []string, stdin bool) (*helper, error) {
	name := args[3]
	cmd := exec.Command("docker", args...)
	cmd.Env = proc.CleanEnv()
	h := &helper{cmd: cmd, name: name, exited: make(chan struct{}), removed: make(chan struct{})}
	cmd.Stderr = h
	var err error
	if stdin {
		if h.stdin, err = cmd.StdinPipe(); err != nil {
			return nil, err
		}
	}
	if h.stdout, err = cmd.StdoutPipe(); err != nil {
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	if ctx != nil {
		h.stop = context.AfterFunc(ctx, func() {
			defer close(h.removed)
			// the container may not be made yet, and would be there after its client: the client is left to see it
			// removed, and ends with it
			for end := time.Now().Add(10 * time.Second); time.Now().Before(end); {
				rmContainer(name)
				select {
				case <-h.exited:
					return
				case <-time.After(50 * time.Millisecond):
				}
			}
			_ = cmd.Process.Signal(syscall.SIGTERM)
			<-h.exited
			rmContainer(name)
		})
	}
	return h, nil
}

// helperLabel says whose helper a container is: the agent's mark and its process.
const helperLabel = "vigil.helper"

func (v *Volumes) spawn(ctx context.Context, args []string, stdin bool) (*helper, error) {
	marked := append(slices.Clone(args[:4]), "--label", helperLabel+"="+v.Owner+"."+v.run)
	return spawn(ctx, append(marked, args[4:]...), stdin)
}

var helperNameRe = regexp.MustCompile(`^vigil-(vol|read)-[0-9a-f]{12}$`)

// helperLeftAfter is how old another agent's helper that never ran is taken for left behind: one is started at once.
const helperLeftAfter = 10 * time.Minute

// sweepHelpers removes the helpers an agent that was killed had made and not started: Docker removes one that ran, and
// this one would hold its volume for good. Docker can still be making one as this agent starts, so it looks again.
func (v *Volumes) sweepHelpers(ctx context.Context) {
	for _, after := range []time.Duration{0, 5 * time.Second, time.Minute, helperLeftAfter} {
		select {
		case <-ctx.Done():
			return
		case <-time.After(after):
		}
		_ = safe.Do(func() { v.sweepHelpersOnce(ctx) })
	}
}

func (v *Volumes) sweepHelpersOnce(ctx context.Context) {
	list, err := v.D.List(ctx, true, map[string][]string{"name": {"vigil-vol-", "vigil-read-"}, "status": {"created", "exited", "dead"}})
	if err != nil {
		return
	}
	// one a restore was about to fill a volume with says that the volume was not touched: seeToHalf sees to it
	halves, _ := v.halves.read()
	for _, c := range list {
		if !helperNameRe.MatchString(c.Name()) || slices.ContainsFunc(halves, func(h half) bool { return h.Helper == c.Name() }) {
			continue
		}
		owner, run, _ := strings.Cut(c.Labels[helperLabel], ".")
		mine := v.Owner != "" && owner == v.Owner
		if mine && run != v.run || !mine && time.Since(time.Unix(c.Created, 0)) > helperLeftAfter {
			_ = v.D.JSON(ctx, dockerx.Req{Method: "DELETE", Path: "/containers/" + dockerx.Esc(c.ID), Kind: "container"}, nil)
		}
	}
}

func (h *helper) wait() int {
	err := h.cmd.Wait()
	close(h.exited)
	if h.stop != nil && !h.stop() {
		// the docker client can end before its container: nothing starts on a volume a helper still writes to
		<-h.removed
	}
	var ee *exec.ExitError
	if err == nil {
		return 0
	}
	if errors.As(err, &ee) {
		if c := ee.ExitCode(); c >= 0 {
			return c
		}
	}
	return -1
}

func (h *helper) failure(code int) error {
	if w := exitWords[code]; w != "" {
		return errors.New(w)
	}
	if e := h.errText(); e != "" {
		if code == 12 {
			return errors.New("The file could not be written: " + e)
		}
		return errors.New(e)
	}
	return fmt.Errorf("The helper stopped (%d)", code)
}

func helperName() string {
	b := make([]byte, 6)
	_, _ = rand.Read(b)
	return "vigil-vol-" + hex.EncodeToString(b)
}

// FileRow is a BackupFileRow: [path, kind, size].
type FileRow struct {
	Path string
	Kind string
	Size int64
}

// MarshalJSON writes it as the array it is.
func (r FileRow) MarshalJSON() ([]byte, error) { return json.Marshal([]any{r.Path, r.Kind, r.Size}) }

// UnmarshalJSON reads it back.
func (r *FileRow) UnmarshalJSON(b []byte) error {
	var a []json.RawMessage
	if err := json.Unmarshal(b, &a); err != nil || len(a) < 3 {
		return errors.New("not a file row")
	}
	if err := json.Unmarshal(a[0], &r.Path); err != nil {
		return err
	}
	if err := json.Unmarshal(a[1], &r.Kind); err != nil {
		return err
	}
	var f float64
	if err := json.Unmarshal(a[2], &f); err != nil {
		return err
	}
	r.Size = int64(f)
	return nil
}

var kindChar = map[string]string{"file": "f", "dir": "d", "symlink": "l", "hardlink": "h", "fifo": "p"}
var kindWord = map[string]string{"f": "file", "d": "dir", "l": "link", "h": "hardlink", "p": "pipe"}

// FolderEntry is a BackupFolderEntry.
type FolderEntry struct {
	Name  string `json:"name"`
	Kind  string `json:"kind"`
	Size  int64  `json:"size"`
	Count *int   `json:"count,omitempty"`
}

// FolderOf is one folder of a backup's file list ("" the top): folders first, then by name.
func FolderOf(rows []FileRow, path string) []FolderEntry {
	at := map[string]*FolderEntry{}
	var order []string
	for _, r := range rows {
		if path != "" && !strings.HasPrefix(r.Path, path+"/") {
			continue
		}
		rest := r.Path
		if path != "" {
			rest = r.Path[len(path)+1:]
		}
		if rest == "" {
			continue
		}
		i := strings.IndexByte(rest, '/')
		name := rest
		if i >= 0 {
			name = rest[:i]
		}
		had := at[name]
		if had == nil {
			order = append(order, name)
		}
		if i < 0 {
			if r.Kind == "d" {
				c := 0
				if had != nil && had.Count != nil {
					c = *had.Count
				}
				at[name] = &FolderEntry{Name: name, Kind: "dir", Count: &c}
			} else {
				at[name] = &FolderEntry{Name: name, Kind: kindWord[r.Kind], Size: r.Size}
			}
		} else {
			e := had
			if e == nil || e.Kind != "dir" {
				z := 0
				e = &FolderEntry{Name: name, Kind: "dir", Count: &z}
			}
			if e.Count == nil {
				z := 0
				e.Count = &z
			}
			if !strings.Contains(rest[i+1:], "/") {
				*e.Count++
			}
			at[name] = e
		}
	}
	out := make([]FolderEntry, 0, len(order))
	for _, n := range order {
		out = append(out, *at[n])
	}
	sort.SliceStable(out, func(i, j int) bool {
		di, dj := out[i].Kind == "dir", out[j].Kind == "dir"
		if di != dj {
			return di
		}
		return out[i].Name < out[j].Name
	})
	return out
}

// CleanPicks are the paths a person chose: each inside the volume, none inside another chosen one.
func CleanPicks(paths []string) ([]string, error) {
	if len(paths) == 0 {
		return nil, errors.New("Choose the files or folders to restore")
	}
	if len(paths) > 1000 {
		return nil, errors.New("Choose 1000 paths at most (a folder takes everything in it)")
	}
	seen := map[string]bool{}
	var clean []string
	for _, x := range paths {
		p, err := Path(x, false)
		if err != nil {
			return nil, err
		}
		if !seen[p] {
			seen[p] = true
			clean = append(clean, p)
		}
	}
	sort.Strings(clean)
	var out []string
	for _, p := range clean {
		inside := false
		for _, q := range clean {
			if q != p && strings.HasPrefix(p, q+"/") {
				inside = true
				break
			}
		}
		if !inside {
			out = append(out, p)
		}
	}
	return out, nil
}

// OneLine is a name the helper's line-by-line scripts can take.
func OneLine(p string) bool { return !strings.ContainsAny(p, "\n\r") }

func plural(n int, w string) string {
	if n == 1 {
		return fmt.Sprintf("%d %s", n, w)
	}
	if w == "entry" {
		return fmt.Sprintf("%d entries", n)
	}
	return fmt.Sprintf("%d %ss", n, w)
}

func mb(n int64) string {
	if n < 10*1048576 {
		return fmt.Sprintf("%.2f MB", float64(n)/1048576)
	}
	return fmt.Sprintf("%.1f MB", float64(n)/1048576)
}

// Ref is a BackupRef.
type Ref struct {
	ServerID  string       `json:"server_id"`
	ID        string       `json:"id"`
	S3        *s3.Settings `json:"s3,omitempty"`
	Open      *Open        `json:"open,omitempty"`
	Encrypted bool         `json:"encrypted,omitempty"`
}

// Open is what an agent is handed to open an encrypted backup.
type Open struct {
	FileKey string `json:"file_key"`
	KeyID   string `json:"key_id"`
}

// Volumes is one agent's volume calls.
type Volumes struct {
	D      *dockerx.Client
	Helper string
	Dir    string

	stopped journal[stoppedContainer]
	scaled  journal[scaledService]
	halves  journal[half]
	answers journal[answer]
	// startingLeft is closed when StartLeft is through (nil: it had nothing to do)
	startingLeft chan struct{}

	// Owner marks this agent's helpers; run is this process of it
	Owner string
	run   string
	// life and log are the agent's own
	life context.Context
	log  *slog.Logger

	// gate is held while it is decided what is started, and until it is (down.go)
	gate sync.Mutex

	mu sync.Mutex
	// refused are the containers and services Docker would not start again, filled the helpers whose volumes are whole
	refused, filled map[string]bool
	tending         bool

	busy  map[string]*turn
	calls map[string]chan struct{}
	lists []listEntry
}

// New is an agent's volume calls: backups are kept in dir, what must outlive the agent in data.
func New(d *dockerx.Client, helper, dir, data string) *Volumes {
	return &Volumes{D: d, Helper: helper, Dir: dir, run: helperName(), life: context.Background(), log: slog.Default(),
		stopped: journal[stoppedContainer]{path: filepath.Join(data, StoppedFile)}, scaled: journal[scaledService]{path: filepath.Join(data, ScaledFile)},
		halves: journal[half]{path: filepath.Join(data, HalvesFile)}, answers: journal[answer]{path: filepath.Join(data, AnswersFile), most: answersKept}}
}

type listEntry struct {
	key  string
	rows []FileRow
	from string
}

func (v *Volumes) ensureHelper(ctx context.Context) error { return v.D.EnsureImage(ctx, v.Helper) }

func mustName(n string) (string, error) {
	if !VolumeName.MatchString(n) {
		return "", fmt.Errorf("%s is not a volume name", n)
	}
	return n, nil
}

type user struct {
	ID   string
	Name string
	// Running is whether it can write to the volume: one that runs, one that starts again and again, one that is paused
	Running bool
	Paused  bool
	// Service is the id of the swarm service it is a task of
	Service string
	// scaled is a service scaled to 0 (its replicas before), in place of a container
	scaled *scaledService
	self   bool
	// startedAt is when a container this stopped had last started
	startedAt string
}

// uses says whether a container in a state holds on to its volumes. One that is restarting is between two starts: it
// would come up on a volume half restored.
func uses(state string) bool { return state == "running" || state == "restarting" || state == "paused" }

func (v *Volumes) usersOf(ctx context.Context, name string) ([]user, error) {
	cs, err := v.D.List(ctx, true, map[string][]string{"volume": {name}})
	if err != nil {
		return nil, err
	}
	var out []user
	for _, c := range cs {
		for _, m := range c.Mounts {
			if m.Type == "volume" && m.Name == name {
				n := c.Name()
				if n == "" {
					n = c.ID
				}
				// somebody looking at the volume's files here: it only reads, and is gone in a moment
				if !m.RW && helperNameRe.MatchString(n) {
					break
				}
				out = append(out, user{ID: c.ID, Name: n, Running: uses(c.State), Paused: c.State == "paused", Service: c.Labels["com.docker.swarm.service.id"], self: self.Mine().Is(c.ID, n)})
				break
			}
		}
	}
	return out, nil
}

type place struct {
	local                       bool
	archive, manifest, folder   string
	volume, stamp, dest         string
	encArchive, encManifest     string
	plainArchive, plainManifest string
}

func (v *Volumes) localPaths(volume, stamp string) (place, error) {
	if _, err := mustName(volume); err != nil {
		return place{}, err
	}
	if !BackupStamp.MatchString(stamp) {
		return place{}, errors.New("That is not a backup")
	}
	folder := filepath.Join(v.Dir, volume)
	return place{local: true, folder: folder, plainArchive: filepath.Join(folder, stamp+".tar.gz"), plainManifest: filepath.Join(folder, stamp+".json"), encArchive: filepath.Join(folder, stamp+".tar.gz"+crypt.Ext), encManifest: filepath.Join(folder, stamp+".json"+crypt.Ext)}, nil
}

var serverIDRe = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

func s3Paths(c *s3.Settings, serverID, volume, stamp string) (place, error) {
	if !serverIDRe.MatchString(serverID) {
		return place{}, errors.New("That is not a server id")
	}
	if _, err := mustName(volume); err != nil {
		return place{}, err
	}
	base := c.Key("volumes/" + serverID + "/" + volume + "/" + stamp)
	return place{plainArchive: base + ".tar.gz", plainManifest: base + ".json", encArchive: base + ".tar.gz" + crypt.Ext, encManifest: base + ".json" + crypt.Ext}, nil
}

func (v *Volumes) placeOf(p Ref) (place, error) {
	dest, volume, stamp, ok := ParseID(p.ID)
	if !ok {
		return place{}, errors.New("That is not a backup")
	}
	enc := p.Open != nil || p.Encrypted
	var pl place
	var err error
	if dest == "local" {
		pl, err = v.localPaths(volume, stamp)
	} else {
		if p.S3 == nil {
			return place{}, errors.New("No S3 settings were sent")
		}
		pl, err = s3Paths(p.S3, p.ServerID, volume, stamp)
	}
	if err != nil {
		return place{}, err
	}
	pl.volume, pl.stamp, pl.dest = volume, stamp, dest
	pl.archive, pl.manifest = pl.plainArchive, pl.plainManifest
	if enc {
		pl.archive, pl.manifest = pl.encArchive, pl.encManifest
	}
	return pl, nil
}

func isFile(p string) bool {
	st, err := os.Lstat(p)
	return err == nil && st.Mode().IsRegular()
}

func (v *Volumes) stored(ctx context.Context, p Ref) (io.ReadCloser, error) {
	w, err := v.placeOf(p)
	if err != nil {
		return nil, err
	}
	if w.local {
		if !isFile(w.archive) {
			return nil, errors.New("That backup is not on this server any more")
		}
		return os.Open(w.archive)
	}
	return p.S3.Get(ctx, w.archive)
}

func fileKeyOf(p Ref) ([]byte, error) {
	fk, _ := base64.StdEncoding.DecodeString(p.Open.FileKey)
	if len(fk) != 32 {
		return nil, errors.New("No key to open this backup was sent")
	}
	return fk, nil
}

// toTar is from the stored bytes to the tar: opened with the file key Core sent, then gunzipped.
func toTar(r io.Reader, p Ref) (io.Reader, error) {
	if p.Open != nil {
		fk, err := fileKeyOf(p)
		if err != nil {
			return nil, err
		}
		r = crypt.NewDecrypter(r, crypt.WithFileKey(fk, p.Open.KeyID), "volume-archive")
	}
	return gzip.NewReader(r)
}

// Manifest is the manifest as it is written.
type Manifest struct {
	Format         string            `json:"format"`
	Version        int               `json:"version"`
	ID             string            `json:"id"`
	Volume         string            `json:"volume"`
	Server         map[string]string `json:"server"`
	CreatedAt      int64             `json:"created_at"`
	FinishedAt     int64             `json:"finished_at"`
	Compression    string            `json:"compression"`
	Archive        string            `json:"archive"`
	ArchiveSize    int64             `json:"archive_size"`
	TarSize        int64             `json:"tar_size"`
	SHA256         string            `json:"sha256"`
	Driver         string            `json:"driver,omitempty"`
	Labels         map[string]string `json:"labels"`
	Containers     []string          `json:"containers"`
	Stopped        []string          `json:"stopped"`
	Rule           string            `json:"rule,omitempty"`
	By             string            `json:"by,omitempty"`
	Encryption     *Encryption       `json:"encryption,omitempty"`
	Entries        int               `json:"entries"`
	Files          []FileRow         `json:"files,omitempty"`
	FilesTruncated bool              `json:"files_truncated,omitempty"`
}

// Encryption is how a backup was encrypted.
type Encryption struct {
	KeyID  string `json:"key_id"`
	Header string `json:"header,omitempty"`
}

func (v *Volumes) readManifest(ctx context.Context, p Ref) (*Manifest, error) {
	w, err := v.placeOf(p)
	if err != nil {
		return nil, err
	}
	var data []byte
	if w.local {
		if !isFile(w.manifest) {
			return nil, nil
		}
		if data, err = os.ReadFile(w.manifest); err != nil {
			return nil, err
		}
	} else {
		body, err := p.S3.Get(ctx, w.manifest)
		if err != nil {
			return nil, err
		}
		defer body.Close()
		data, err = io.ReadAll(io.LimitReader(body, 256*1024*1024+1))
		if err != nil {
			return nil, err
		}
		if len(data) > 256*1024*1024 {
			return nil, errors.New("The manifest is too large")
		}
	}
	if p.Open != nil {
		fk, err := fileKeyOf(p)
		if err != nil {
			return nil, err
		}
		if data, err = crypt.DecryptBuffer(crypt.WithFileKey(fk, p.Open.KeyID), data, "volume-manifest"); err != nil {
			return nil, err
		}
	}
	var m Manifest
	if err := json.Unmarshal(data, &m); err != nil {
		return nil, err
	}
	return &m, nil
}

func (v *Volumes) fileList(ctx context.Context, p Ref) ([]FileRow, string, error) {
	key := p.ServerID + ":" + p.ID
	v.mu.Lock()
	for _, l := range v.lists {
		if l.key == key {
			v.mu.Unlock()
			return l.rows, l.from, nil
		}
	}
	v.mu.Unlock()
	m, _ := v.readManifest(ctx, p)
	var rows []FileRow
	from := "manifest"
	if m != nil && m.Files != nil && !m.FilesTruncated && len(m.Files) <= ManifestFilesMax {
		rows = m.Files
	} else {
		from = "archive"
		src, err := v.stored(ctx, p)
		if err != nil {
			return nil, "", err
		}
		defer src.Close()
		tr, err := toTar(src, p)
		if err != nil {
			return nil, "", err
		}
		rd := &tarx.Reader{OnEntry: func(e tarx.PickEntry) (bool, error) {
			if e.Path == "" || e.Why != "" || e.Type == "other" {
				return false, nil
			}
			if len(rows) >= ListMax {
				return false, fmt.Errorf("This backup holds more than %d entries: its files cannot be listed one by one. Restore it whole.", ListMax)
			}
			rows = append(rows, FileRow{tarx.Shown(e.Path), kindChar[e.Type], e.Size})
			return false, nil
		}}
		if _, err := copyCtx(ctx, rd, tr); err != nil {
			return nil, "", err
		}
	}
	v.mu.Lock()
	v.lists = append(v.lists, listEntry{key, rows, from})
	if len(v.lists) > 4 {
		v.lists = v.lists[1:]
	}
	v.mu.Unlock()
	return rows, from, nil
}

type ctxReader struct {
	ctx context.Context
	r   io.Reader
}

func (c ctxReader) Read(p []byte) (int, error) {
	if err := c.ctx.Err(); err != nil {
		return 0, err
	}
	return c.r.Read(p)
}

func copyCtx(ctx context.Context, w io.Writer, r io.Reader) (int64, error) {
	return io.CopyBuffer(w, ctxReader{ctx, r}, make([]byte, 256*1024))
}

func mkPrivateDir(p string) error {
	if err := os.MkdirAll(p, 0o700); err != nil {
		return err
	}
	return os.Chmod(p, 0o700)
}

// archiveHere is a stored archive here as a file: the local one, or an S3 one downloaded (held to the size recorded).
func (v *Volumes) archiveHere(ctx context.Context, p Ref, archiveSize float64, L *Steps) (string, string, error) {
	w, err := v.placeOf(p)
	if err != nil {
		return "", "", err
	}
	if w.local {
		if !isFile(w.archive) {
			return "", "", errors.New("That backup is not on this server any more")
		}
		return w.archive, "", nil
	}
	recorded := int64(archiveSize)
	if archiveSize != float64(recorded) || recorded <= 0 || archiveSize > 1<<53 {
		return "", "", errors.New("No archive size to check the download against")
	}
	L.Stage("Download", "GET s3://"+p.S3.Bucket+"/"+w.archive)
	if err := mkPrivateDir(filepath.Join(v.Dir, ".restore")); err != nil {
		return "", "", err
	}
	b := make([]byte, 8)
	_, _ = rand.Read(b)
	ext := ".tar.gz"
	if p.Open != nil {
		ext += crypt.Ext
	}
	tmp := filepath.Join(v.Dir, ".restore", hex.EncodeToString(b)+ext)
	body, err := p.S3.Get(ctx, w.archive)
	if err != nil {
		return "", "", err
	}
	defer body.Close()
	f, err := os.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return "", "", err
	}
	n, err := copyCtx(ctx, f, io.LimitReader(body, recorded+RestoreSlack+1))
	f.Close()
	if err == nil && n > recorded+RestoreSlack {
		err = fmt.Errorf("The download is larger than the %d bytes recorded when the backup was made: it was changed. Nothing was restored.", recorded)
	}
	if err != nil {
		_ = os.Remove(tmp)
		return "", "", err
	}
	L.End(true)
	return tmp, tmp, nil
}

// linesMax is the most a script's answer may weigh: more is an error, never the part of it that fitted.
var linesMax = 512 * 1024 * 1024

func (v *Volumes) lines(ctx context.Context, volume, script string, input []string, write bool, args ...string) ([]string, error) {
	args, err := HelperArgs(v.Helper, volume, helperName(), write, true, nil, append([]string{"sh", "-c", script, "sh"}, args...))
	if err != nil {
		return nil, err
	}
	h, err := v.spawn(ctx, args, true)
	if err != nil {
		return nil, err
	}
	var out bytes.Buffer
	done := make(chan struct{})
	safe.Go(func() {
		defer close(done)
		_, _ = io.Copy(&out, io.LimitReader(h.stdout, int64(linesMax)+1))
		_, _ = io.Copy(io.Discard, h.stdout)
	})
	in := ""
	if len(input) > 0 {
		in = strings.Join(input, "\n") + "\n"
	}
	_, _ = io.WriteString(h.stdin, in)
	h.stdin.Close()
	<-done
	code := h.wait()
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if code != 0 {
		return nil, h.failure(code)
	}
	if out.Len() > linesMax {
		return nil, errors.New("There are too many files there to look at one by one: choose fewer")
	}
	var res []string
	for _, l := range strings.Split(out.String(), "\n") {
		if l != "" {
			res = append(res, l)
		}
	}
	return res, nil
}

// looked is what is in the way: links, what is no folder where one goes (or the reverse), files; and missing, the folders
// above that are not there.
type looked struct{ links, notDirs, existing, missing []string }

func (v *Volumes) lookIn(ctx context.Context, volume string, writes []struct {
	path string
	dir  bool
}) (looked, error) {
	for _, w := range writes {
		if !OneLine(w.path) {
			return looked{}, errors.New("A name with a line break in it cannot be looked for")
		}
	}
	above := map[string]bool{}
	for _, w := range writes {
		parts := strings.Split(w.path, "/")
		for i := 1; i < len(parts); i++ {
			above[strings.Join(parts[:i], "/")] = true
		}
	}
	var as []string
	for a := range above {
		as = append(as, a)
	}
	sort.Strings(as)
	var input []string
	for _, a := range as {
		input = append(input, "a "+a)
	}
	for _, w := range writes {
		k := "f"
		if w.dir {
			k = "d"
		}
		input = append(input, k+" "+w.path)
	}
	got, err := v.lines(ctx, volume, Scripts["look"], input, false)
	if err != nil {
		return looked{}, err
	}
	of := func(k string) []string {
		seen := map[string]bool{}
		var out []string
		for _, l := range got {
			if strings.HasPrefix(l, k+" ") && !seen[l[2:]] {
				seen[l[2:]] = true
				out = append(out, l[2:])
			}
		}
		return out
	}
	return looked{links: of("L"), notDirs: append(of("N"), of("D")...), existing: of("E"), missing: of("M")}, nil
}

// turn is who works on a volume now.
type turn struct {
	what string
	// down is a call that needs what uses the volume to stay down
	down bool
	over chan struct{}
}

// lock is the volume's turn: one backup or restore of it at a time, the next waits. Two rules due at the same minute are
// two backups, not one and a failure.
func (v *Volumes) lock(ctx context.Context, L *Steps, name, what string, down bool) (func(), error) {
	mine := &turn{what: what, down: down, over: make(chan struct{})}
	said := false
	for {
		// not while another call is starting what it had stopped: this one would not see it run
		v.gate.Lock()
		v.mu.Lock()
		if v.busy == nil {
			v.busy = map[string]*turn{}
		}
		cur := v.busy[name]
		if cur == nil {
			v.busy[name] = mine
		}
		v.mu.Unlock()
		v.gate.Unlock()
		if cur == nil {
			if said {
				L.End(true)
			}
			return func() {
				v.mu.Lock()
				delete(v.busy, name)
				v.mu.Unlock()
				close(mine.over)
			}, nil
		}
		if !said {
			said = true
			L.Stage("Wait", "")
			L.Out(name + " is being " + cur.what + " now: this goes on when that is done")
		}
		select {
		case <-cur.over:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
}

func (v *Volumes) restoring(name string) bool {
	v.mu.Lock()
	defer v.mu.Unlock()
	return v.busy[name] != nil && v.busy[name].what == "restored"
}

func (v *Volumes) inspectVolume(ctx context.Context, name string) (map[string]any, error) {
	var out map[string]any
	err := v.D.JSON(ctx, dockerx.Req{Path: "/volumes/" + dockerx.Esc(name), Kind: "volume"}, &out)
	return out, dockerx.Err(err)
}

// edit runs a fixed edit script on a volume; the exit code in words.
func (v *Volumes) edit(ctx context.Context, name, script string, args []string, stdin []byte) error {
	if _, err := mustName(name); err != nil {
		return err
	}
	if v.restoring(name) {
		return fmt.Errorf("%s is being restored now", name)
	}
	if _, err := v.inspectVolume(ctx, name); err != nil {
		return err
	}
	if err := v.ensureHelper(ctx); err != nil {
		return err
	}
	hargs, err := HelperArgs(v.Helper, name, helperName(), true, stdin != nil, nil, append([]string{"sh", "-c", script, "sh"}, args...))
	if err != nil {
		return err
	}
	h, err := v.spawn(context.Background(), hargs, stdin != nil)
	if err != nil {
		return err
	}
	safe.Go(func() { _, _ = io.Copy(io.Discard, h.stdout) })
	if stdin != nil {
		_, _ = h.stdin.Write(stdin)
		h.stdin.Close()
	}
	if code := h.wait(); code != 0 {
		return h.failure(code)
	}
	return nil
}

// Write is docker.volume.write.
func (v *Volumes) Write(ctx context.Context, name, path, contents string) (map[string]int, error) {
	p, err := Path(path, false)
	if err != nil {
		return nil, err
	}
	body := []byte(contents)
	if len(body) > TextMax {
		return nil, errors.New("A file written here is 256 KB at most")
	}
	if bytes.IndexByte(body, 0) >= 0 {
		return nil, errors.New("Only text is written here (no NUL bytes)")
	}
	if err := v.edit(ctx, name, Scripts["write"], []string{p, strconv.Itoa(TextMax), strconv.Itoa(len(body))}, body); err != nil {
		return nil, err
	}
	return map[string]int{"size": len(body)}, nil
}

// Mkdir is docker.volume.mkdir.
func (v *Volumes) Mkdir(ctx context.Context, name, path string) error {
	p, err := Path(path, false)
	if err != nil {
		return err
	}
	return v.edit(ctx, name, Scripts["mkdir"], []string{p}, nil)
}

// Delete is docker.volume.delete.
func (v *Volumes) Delete(ctx context.Context, name, path string) error {
	p, err := Path(path, false)
	if err != nil {
		return err
	}
	return v.edit(ctx, name, Scripts["delete"], []string{p}, nil)
}

// Move is docker.volume.move.
func (v *Volumes) Move(ctx context.Context, name, from, to string) error {
	f, err := Path(from, false)
	if err != nil {
		return err
	}
	t, err := Path(to, false)
	if err != nil {
		return err
	}
	if t == f || strings.HasPrefix(t, f+"/") {
		return errors.New("A folder cannot move into itself")
	}
	return v.edit(ctx, name, Scripts["move"], []string{f, t}, nil)
}

// Upload is docker.volume.upload: the file comes as input ({seq, data} in base64, then {end}), each piece acked.
func (v *Volumes) Upload(c *rpc.Call, name, path string, size float64) (map[string]int64, error) {
	ctx := c.Ctx
	if _, err := mustName(name); err != nil {
		return nil, err
	}
	p, err := Path(path, false)
	if err != nil {
		return nil, err
	}
	n := int64(size)
	if float64(n) != size || n < 0 || n > UploadMax {
		return nil, errors.New("An upload is 512 MB at most")
	}
	if v.restoring(name) {
		return nil, fmt.Errorf("%s is being restored now", name)
	}
	if _, err := v.inspectVolume(ctx, name); err != nil {
		return nil, err
	}
	if err := v.ensureHelper(ctx); err != nil {
		return nil, err
	}
	args, err := HelperArgs(v.Helper, name, helperName(), true, true, nil, []string{"sh", "-c", Scripts["upload"], "sh", p, strconv.FormatInt(n, 10)})
	if err != nil {
		return nil, err
	}
	// not ended with the call: the script removes the part it wrote when its input ends early
	h, err := v.spawn(context.Background(), args, true)
	if err != nil {
		return nil, err
	}
	safe.Go(func() { _, _ = io.Copy(io.Discard, h.stdout) })
	type piece struct {
		Seq  json.RawMessage `json:"seq"`
		Data string          `json:"data"`
		End  bool            `json:"end"`
	}
	pieces := make(chan piece, 1100)
	c.OnInput(func(raw json.RawMessage) {
		var x piece
		if json.Unmarshal(raw, &x) == nil {
			select {
			case pieces <- x:
			default:
			}
		}
	})
	_ = c.Emit(map[string]bool{"ready": true})
	var got int64
	failed := ""
loop:
	for {
		select {
		case <-ctx.Done():
			failed = "Cancelled"
			break loop
		case x := <-pieces:
			if x.End {
				break loop
			}
			chunk, _ := base64.StdEncoding.DecodeString(x.Data)
			got += int64(len(chunk))
			if got > n {
				failed = "The upload is larger than it said"
				break loop
			}
			if _, err := h.stdin.Write(chunk); err != nil {
				// the script ended: it says why
				break loop
			}
			var seq any
			_ = json.Unmarshal(x.Seq, &seq)
			_ = c.Emit(map[string]any{"ack": seq})
		}
	}
	h.stdin.Close()
	code := h.wait()
	if failed != "" {
		return nil, errors.New(failed)
	}
	if code != 0 {
		return nil, h.failure(code)
	}
	return map[string]int64{"size": got}, nil
}

// ---------------------------------------------------------------- streaming to Core

type acker struct {
	mu    sync.Mutex
	acked float64
	wake  chan struct{}
}

func newAcker(c *rpc.Call) *acker {
	a := &acker{wake: make(chan struct{}, 1)}
	c.OnInput(func(raw json.RawMessage) {
		var x struct {
			Ack *float64 `json:"ack"`
		}
		if json.Unmarshal(raw, &x) == nil && x.Ack != nil {
			a.mu.Lock()
			if *x.Ack > a.acked {
				a.acked = *x.Ack
			}
			a.mu.Unlock()
			select {
			case a.wake <- struct{}{}:
			default:
			}
		}
	})
	return a
}

func (a *acker) wait(ctx context.Context, seq int) {
	for {
		a.mu.Lock()
		ahead := float64(seq) - a.acked
		a.mu.Unlock()
		if ahead <= 8 || ctx.Err() != nil {
			return
		}
		select {
		case <-a.wake:
		case <-ctx.Done():
		}
	}
}

type chunk struct {
	Seq  int    `json:"seq"`
	Data string `json:"data"`
}

// Read is volume.backup.read: the stored archive streamed as it is (8 chunks at most ahead of Core's ack).
func (v *Volumes) Read(c *rpc.Call, p Ref) (map[string]int64, error) {
	src, err := v.stored(c.Ctx, p)
	if err != nil {
		return nil, err
	}
	defer src.Close()
	a := newAcker(c)
	seq := 0
	var size int64
	buf := make([]byte, 256*1024)
	for c.Ctx.Err() == nil {
		n, rerr := src.Read(buf)
		if n > 0 {
			seq++
			size += int64(n)
			_ = c.Emit(chunk{seq, base64.StdEncoding.EncodeToString(buf[:n])})
			a.wait(c.Ctx, seq)
		}
		if rerr != nil {
			if !errors.Is(rerr, io.EOF) {
				return nil, rerr
			}
			break
		}
	}
	if c.Ctx.Err() != nil {
		return nil, errors.New("Cancelled")
	}
	return map[string]int64{"size": size}, nil
}

// File is volume.backup.file: one file's bytes out of a backup, streamed.
func (v *Volumes) File(c *rpc.Call, p Ref, path string) (map[string]int64, error) {
	want, err := Path(path, false)
	if err != nil {
		return nil, err
	}
	src, err := v.stored(c.Ctx, p)
	if err != nil {
		return nil, err
	}
	defer src.Close()
	tr, err := toTar(src, p)
	if err != nil {
		return nil, err
	}
	a := newAcker(c)
	seq := 0
	var size int64
	found := false
	rd := &tarx.Reader{
		OnEntry: func(e tarx.PickEntry) (bool, error) {
			if e.Why != "" || tarx.Shown(e.Path) != want {
				return false, nil
			}
			switch e.Type {
			case "file":
			case "dir":
				return false, errors.New("That is a folder: restore it into the volume instead")
			case "hardlink":
				return false, errors.New("That is a hard link to " + e.Link + ": download that file")
			default:
				return false, errors.New("That is not a file")
			}
			found = true
			if e.Size == 0 {
				return false, tarx.ErrDone
			}
			return true, nil
		},
		OnData: func(b []byte) error {
			for at := 0; at < len(b); at += 256 * 1024 {
				if c.Ctx.Err() != nil {
					return errors.New("Cancelled")
				}
				part := b[at:min(at+256*1024, len(b))]
				seq++
				size += int64(len(part))
				_ = c.Emit(chunk{seq, base64.StdEncoding.EncodeToString(part)})
				a.wait(c.Ctx, seq)
			}
			return nil
		},
		OnEntryEnd: func(tarx.PickEntry) error { return tarx.ErrDone },
	}
	if _, err := copyCtx(c.Ctx, rd, tr); err != nil && !errors.Is(err, tarx.ErrDone) {
		if c.Ctx.Err() != nil {
			return nil, errors.New("Cancelled")
		}
		return nil, err
	}
	if c.Ctx.Err() != nil {
		return nil, errors.New("Cancelled")
	}
	if !found {
		return nil, fmt.Errorf("There is no file %s in this backup", want)
	}
	return map[string]int64{"size": size}, nil
}

// hashing counts and hashes what passes.
type hashing struct {
	w     io.Writer
	h     hash.Hash
	bytes int64
}

func (t *hashing) Write(p []byte) (int, error) {
	t.h.Write(p)
	t.bytes += int64(len(p))
	return t.w.Write(p)
}

func (t *hashing) digest() string { return hex.EncodeToString(t.h.Sum(nil)) }

func fileSHA(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

// BackupSpec is volume.backup's parameters.
type BackupSpec struct {
	Name        string            `json:"name"`
	Server      map[string]string `json:"server"`
	Stamp       string            `json:"stamp"`
	Destination string            `json:"destination"`
	S3          *s3.Settings      `json:"s3,omitempty"`
	Stop        bool              `json:"stop,omitempty"`
	Rule        string            `json:"rule,omitempty"`
	By          string            `json:"by,omitempty"`
	// Run is what Core calls this backup: what it asks after when it could not hear the answer
	Run     string `json:"run,omitempty"`
	Encrypt *struct {
		KeyID   string `json:"key_id"`
		Public  string `json:"public"`
		FileKey string `json:"file_key,omitempty"`
	} `json:"encrypt,omitempty"`
}

// PartsKept is how long a half-written archive nobody writes to is left: the writing of one never pauses that long.
const PartsKept = time.Hour

// SweepParts removes the archives an agent that ended in the middle of a backup left half written. No list names them, so
// nobody else would.
func SweepParts(dir string, now time.Time) {
	found, _ := filepath.Glob(filepath.Join(dir, "*", "*.part"))
	for _, p := range found {
		stamp, _, _ := strings.Cut(filepath.Base(p), ".")
		if st, err := os.Lstat(p); err == nil && st.Mode().IsRegular() && BackupStamp.MatchString(stamp) && now.Sub(st.ModTime()) > PartsKept {
			_ = os.Remove(p)
		}
	}
}

// Backup is a VolumeBackup.
type Backup struct {
	Manifest
	Destination string `json:"destination"`
	Where       string `json:"where"`
}

var keyIDRe = regexp.MustCompile(`^[0-9a-f]{16}$`)

func s3Secrets(c *s3.Settings) []string {
	if c == nil {
		return nil
	}
	return []string{c.SecretAccessKey, c.AccessKeyID}
}

// BackupVolume is volume.backup.
func (v *Volumes) BackupVolume(ctx context.Context, p BackupSpec, emit proc.Emit) (map[string]any, error) {
	name, err := mustName(p.Name)
	if err != nil {
		return nil, err
	}
	if !BackupStamp.MatchString(p.Stamp) {
		return nil, errors.New("That is not a backup name")
	}
	if p.Destination != "local" && p.Destination != "s3" {
		return nil, errors.New("Choose where the backup goes")
	}
	if p.Destination == "s3" && p.S3 == nil {
		return nil, errors.New("No S3 settings were sent")
	}
	return v.tracked(p.Run, func() (map[string]any, error) { return v.backUp(ctx, p, name, emit) })
}

func (v *Volumes) backUp(ctx context.Context, p BackupSpec, name string, emit proc.Emit) (map[string]any, error) {
	L := NewSteps(emit, s3Secrets(p.S3)...)
	unlock, err := v.lock(ctx, L, name, "backed up", p.Stop)
	if err != nil {
		L.Fail("Cancelled")
		return map[string]any{"logs": L.Logs}, nil
	}
	t0 := proc.Now()
	var stopped []user
	partFile := ""
	released := false
	release := func() {
		if !released {
			released = true
			v.release(L, name, stopped)
		}
	}
	defer func() {
		release()
		unlock()
	}()
	backup, err := v.backup(ctx, p, name, L, t0, &stopped, &partFile)
	if err != nil {
		if partFile != "" {
			_ = os.Remove(partFile)
		}
		msg := err.Error()
		if ctx.Err() != nil {
			msg = "Cancelled"
		}
		L.Fail(msg)
	}
	release()
	if err != nil {
		out := map[string]any{"logs": L.Logs}
		var h *halfError
		if errors.As(err, &h) {
			// Core opens the alert about it again, should it have none
			out["half"] = map[string]any{"id": h.id(), "backup": h.Backup, "left_stopped": h.down, "new": h.New}
		}
		return out, nil
	}
	return map[string]any{"backup": backup, "logs": L.Logs}, nil
}

// halfError refuses a backup of a volume that a restore left half filled.
type halfError struct {
	half
	down bool
	says string
}

func (e *halfError) Error() string { return e.says }

func (v *Volumes) backup(ctx context.Context, p BackupSpec, name string, L *Steps, t0 int64, stopped *[]user, partFile *string) (*Backup, error) {
	if err := v.afterLeft(ctx); err != nil {
		return nil, err
	}
	info, err := v.inspectVolume(ctx, name)
	if err != nil {
		return nil, err
	}
	if err := v.ensureHelper(ctx); err != nil {
		return nil, err
	}
	SweepParts(v.Dir, time.Now())
	using, err := v.usersOf(ctx, name)
	if err != nil {
		return nil, err
	}
	var running []string
	for _, c := range using {
		if c.Running {
			running = append(running, c.Name)
		}
	}
	// half a volume in place of a good backup is worse than none: a rule would let the good ones go for it
	if h := v.half(info); h != nil {
		down := v.downFor(ctx, name)
		says := h.words(down, p.Run != "")
		if p.Run == "" {
			says += " (Vigil's Core has to be updated before it can be told that " + name + " is fine as it is.)"
		}
		return nil, &halfError{half: *h, down: len(down) > 0, says: says + " Nothing was backed up."}
	}
	if p.Stop {
		if err := v.besideAHalf(ctx, using); err != nil {
			return nil, err
		}
	}
	if p.Stop {
		s, err := v.stopAll(ctx, L, using)
		*stopped = s
		if err != nil {
			return nil, err
		}
	}
	var rcpt *crypt.Recipient
	var fileKey []byte
	if p.Encrypt != nil {
		pub, _ := base64.StdEncoding.DecodeString(p.Encrypt.Public)
		if !keyIDRe.MatchString(p.Encrypt.KeyID) || len(pub) != 32 {
			return nil, errors.New("The backup key sent is not one")
		}
		rcpt = &crypt.Recipient{ID: p.Encrypt.KeyID, Public: pub}
		if p.Encrypt.FileKey != "" {
			fk, _ := base64.StdEncoding.DecodeString(p.Encrypt.FileKey)
			if len(fk) != 32 {
				return nil, errors.New("The file key sent is not one")
			}
			fileKey = fk
		} else {
			fileKey = make([]byte, 32)
			_, _ = rand.Read(fileKey)
		}
		defer func() {
			for i := range fileKey {
				fileKey[i] = 0
			}
		}()
	}
	var local, remote place
	where := ""
	if p.Destination == "local" {
		local, err = v.localPaths(name, p.Stamp)
		if err != nil {
			return nil, err
		}
		local.archive, local.manifest = local.plainArchive, local.plainManifest
		if rcpt != nil {
			local.archive, local.manifest = local.encArchive, local.encManifest
		}
		where = local.archive
	} else {
		remote, err = s3Paths(p.S3, p.Server["id"], name, p.Stamp)
		if err != nil {
			return nil, err
		}
		remote.archive, remote.manifest = remote.plainArchive, remote.plainManifest
		if rcpt != nil {
			remote.archive, remote.manifest = remote.encArchive, remote.encManifest
		}
		where = "s3://" + p.S3.Bucket + "/" + remote.archive
	}
	enc := ""
	if rcpt != nil {
		enc = " | encrypt (backup key " + rcpt.ID + ")"
	}
	L.Stage("Back up", "tar -c "+name+" | gzip"+enc+" > "+where)
	live := !p.Stop && len(running) > 0
	if live {
		verb := "run"
		if len(running) == 1 {
			verb = "runs"
		}
		L.Out("Copied while " + strings.Join(running, ", ") + " " + verb + ": a database in it may be caught mid-write.")
	}
	open := func() (io.WriteCloser, error) {
		return s3.NewUpload(ctx, p.S3, remote.archive, "application/gzip"), nil
	}
	if p.Destination == "local" {
		if err := mkPrivateDir(v.Dir); err != nil {
			return nil, err
		}
		if err := mkPrivateDir(local.folder); err != nil {
			return nil, err
		}
		open = func() (io.WriteCloser, error) {
			*partFile = local.archive + ".part"
			return os.OpenFile(*partFile, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o600)
		}
	}
	c, err := v.copyOut(ctx, name, live, rcpt, fileKey, open, L)
	if errors.Is(err, errCut) {
		L.Out("A file was cut short while it was copied: copied once more from the start")
		c, err = v.copyOut(ctx, name, live, rcpt, fileKey, open, L)
	}
	if errors.Is(err, errCut) {
		return nil, errors.New("A file was cut short while it was copied, twice (a log that is emptied, for example), and tar cannot go on from there. Stop the containers during the backup, or try again")
	}
	if err != nil {
		return nil, err
	}
	out, check, rows, truncated, sealer := c.out, c.check, c.rows, c.truncated, c.sealer
	if p.Destination == "local" {
		if err := os.Rename(*partFile, local.archive); err != nil {
			return nil, err
		}
		*partFile = ""
	}
	sha := out.digest()
	L.Out(fmt.Sprintf("%d entries, %s of files, %s compressed", check.Entries, mb(check.Bytes), mb(out.bytes)))
	L.Out("sha256 " + sha)
	if check.Refusals > 0 {
		word := "entries"
		if check.Refusals == 1 {
			word = "entry"
		}
		probs := check.Problems
		if len(probs) > 5 {
			probs = probs[:5]
		}
		L.Err(fmt.Sprintf("%d %s a restore leaves out: %s", check.Refusals, word, strings.Join(probs, "; ")))
	}
	L.End(true)
	labels := map[string]string{}
	for k, x := range obj(info["Labels"]) {
		if s, ok := x.(string); ok {
			labels[k] = s
		}
	}
	containers := make([]string, len(using))
	for i, c := range using {
		containers[i] = c.Name
	}
	stoppedNames := make([]string, len(*stopped))
	for i, c := range *stopped {
		stoppedNames[i] = c.Name
	}
	created := StampTime(p.Stamp)
	if created == 0 {
		created = t0
	}
	archiveName := p.Stamp + ".tar.gz"
	if rcpt != nil {
		archiveName += crypt.Ext
	}
	driver, _ := info["Driver"].(string)
	m := Manifest{Format: "vigil-volume-backup", Version: 2, ID: p.Destination + ":" + name + "/" + p.Stamp, Volume: name,
		Server: map[string]string{"id": p.Server["id"], "name": p.Server["name"]}, CreatedAt: created, FinishedAt: proc.Now(), Compression: "gzip",
		Archive: archiveName, ArchiveSize: out.bytes, TarSize: check.Bytes, SHA256: sha, Driver: driver, Labels: labels, Containers: containers,
		Stopped: stoppedNames, Rule: p.Rule, By: p.By, Entries: check.Entries}
	if rcpt != nil {
		m.Encryption = &Encryption{KeyID: rcpt.ID}
	}
	written := m
	if truncated {
		written.FilesTruncated = true
	} else {
		written.Files = rows
		if written.Files == nil {
			written.Files = []FileRow{}
		}
	}
	body, _ := json.Marshal(written)
	body = append(body, '\n')
	if rcpt != nil {
		if body, err = crypt.EncryptBuffer(*rcpt, fileKey, "volume-manifest", body); err != nil {
			return nil, err
		}
	}
	if p.Destination == "local" {
		// with no manifest it is no backup: the archive goes with it when it cannot be written
		*partFile = local.archive
		f, err := os.OpenFile(local.manifest, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
		if err != nil {
			return nil, err
		}
		_, werr := f.Write(body)
		if cerr := f.Close(); werr == nil {
			werr = cerr
		}
		if werr != nil {
			_ = os.Remove(local.manifest)
			return nil, werr
		}
		*partFile = ""
	} else {
		ct := "application/json"
		if rcpt != nil {
			ct = "application/octet-stream"
		}
		if err := p.S3.Put(ctx, remote.manifest, body, ct); err != nil {
			dctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), time.Minute)
			defer cancel()
			_ = p.S3.Delete(dctx, remote.archive)
			return nil, err
		}
	}
	if rcpt != nil {
		L.Out("Encrypted with the backup key " + rcpt.ID)
	}
	b := &Backup{Manifest: m, Destination: p.Destination, Where: where}
	b.Encryption = nil
	if sealer != nil {
		b.Encryption = &Encryption{KeyID: rcpt.ID, Header: sealer.HeaderB64()}
	}
	return b, nil
}

// errCut is a copy tar gave up because a file became shorter than it was when tar came to it.
var errCut = errors.New("a file was cut short while it was copied")

// copied is a volume's archive, written.
type copied struct {
	out       *hashing
	check     *tarx.Check
	rows      []FileRow
	truncated bool
	sealer    *crypt.Encrypter
}

// copyOut writes a volume's archive to what open gives. live: containers write to the volume meanwhile.
func (v *Volumes) copyOut(ctx context.Context, name string, live bool, rcpt *crypt.Recipient, fileKey []byte, open func() (io.WriteCloser, error), L *Steps) (*copied, error) {
	args, err := HelperArgs(v.Helper, name, helperName(), false, false, nil, []string{"tar", "-c", "-f", "-", "-C", "/v", "."})
	if err != nil {
		return nil, err
	}
	c := &copied{}
	c.check = tarx.NewCheck(func(e tarx.PickEntry, why string) {
		if e.Path == "" || why != "" {
			return
		}
		if len(c.rows) < ManifestFilesMax {
			c.rows = append(c.rows, FileRow{tarx.Shown(e.Path), kindChar[e.Type], e.Size})
		} else {
			c.truncated = true
		}
	})
	sink, err := open()
	if err != nil {
		return nil, err
	}
	c.out = &hashing{w: sink, h: sha256.New()}
	var gzTarget io.Writer = c.out
	if rcpt != nil {
		if c.sealer, err = crypt.NewEncrypter(c.out, *rcpt, fileKey, "volume-archive"); err != nil {
			sink.Close()
			return nil, err
		}
		gzTarget = c.sealer
	}
	gz, _ := gzip.NewWriterLevel(gzTarget, 6)
	h, err := v.spawn(ctx, args, false)
	if err != nil {
		sink.Close()
		return nil, err
	}
	_, cerr := copyCtx(ctx, io.MultiWriter(c.check, gz), h.stdout)
	if cerr != nil {
		safe.Go(func() { _, _ = io.Copy(io.Discard, h.stdout) })
		h.abort()
	}
	code := h.wait()
	// a volume in use changes while it is read: a file that was gone when tar came to it is not in the backup, and no
	// reason to have none
	if cerr == nil && code == 1 && h.vanished > 0 && h.wrong == 0 && live {
		L.Out(fmt.Sprintf("%s went away while the volume was copied (tar named %s)", plural(h.gone(), "file"), h.firstLine()))
		code = 0
	}
	if cerr == nil && code != 0 {
		e := h.errText()
		if e == "" {
			e = "no reason given"
		}
		cerr = fmt.Errorf("tar stopped (%d): %s", code, e)
		if live && strings.HasSuffix(e, "tar: short read") {
			cerr = errCut
		}
	}
	if cerr == nil {
		cerr = c.check.Close()
	}
	if cerr == nil {
		cerr = gz.Close()
	}
	if cerr == nil && c.sealer != nil {
		cerr = c.sealer.Close()
	}
	if cerr != nil {
		if u, ok := sink.(*s3.Upload); ok {
			u.Abort()
		} else {
			sink.Close()
		}
		return nil, cerr
	}
	return c, sink.Close()
}

func obj(v any) map[string]any { m, _ := v.(map[string]any); return m }

// DeleteBackup is volume.backup.delete.
func (v *Volumes) DeleteBackup(ctx context.Context, p Ref) error {
	dest, volume, stamp, ok := ParseID(p.ID)
	if !ok {
		return errors.New("That is not a backup")
	}
	if dest == "local" {
		l, err := v.localPaths(volume, stamp)
		if err != nil {
			return err
		}
		for _, f := range []string{l.plainArchive, l.plainManifest, l.encArchive, l.encManifest} {
			if err := os.Remove(f); err != nil && !errors.Is(err, os.ErrNotExist) {
				return err
			}
		}
		_ = syscall.Rmdir(l.folder)
		return nil
	}
	if p.S3 == nil {
		return errors.New("No S3 settings were sent")
	}
	r, err := s3Paths(p.S3, p.ServerID, volume, stamp)
	if err != nil {
		return err
	}
	for _, k := range []string{r.plainArchive, r.plainManifest, r.encArchive, r.encManifest} {
		if err := p.S3.Delete(ctx, k); err != nil {
			return err
		}
	}
	return nil
}
