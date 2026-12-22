package volumes

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"os"
	"regexp"
	"strconv"
	"strings"
	"syscall"

	"github.com/mako-code/vigil/agent/internal/dockerx"
	"github.com/mako-code/vigil/agent/internal/proc"
	"github.com/mako-code/vigil/agent/internal/safe"
	"github.com/mako-code/vigil/agent/internal/tarx"
)

var sha256Re = regexp.MustCompile(`^[0-9a-f]{64}$`)

// RestoreSpec is volume.restore's parameters.
type RestoreSpec struct {
	Ref
	SHA256      string            `json:"sha256"`
	Target      string            `json:"target"`
	Create      bool              `json:"create"`
	Labels      map[string]string `json:"labels,omitempty"`
	Stop        bool              `json:"stop,omitempty"`
	ArchiveSize float64           `json:"archive_size,omitempty"`
}

func short(s string) string {
	if len(s) > 12 {
		return s[:12]
	}
	return s
}

func checksumWords(sha, want string) error {
	return fmt.Errorf("The archive's checksum (%s…) is not the one recorded when it was made (%s…): it was changed or damaged. Nothing was restored.", short(sha), short(want))
}

// pipeToHelper streams what pick makes of the archive's tar into a helper's stdin.
func (v *Volumes) pipeToHelper(ctx context.Context, file string, p Ref, target string, script string, pick func(io.Writer) *tarx.Pick) (*tarx.Pick, error) {
	caps := append(append([]string{}, writeCaps...), "--cap-add", "FSETID")
	args, err := HelperArgs(v.Helper, target, helperName(), true, true, caps, []string{"sh", "-c", script})
	if err != nil {
		return nil, err
	}
	f, err := os.Open(file)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	tr, err := toTar(f, p)
	if err != nil {
		return nil, err
	}
	h, err := spawn(ctx, args, true)
	if err != nil {
		return nil, err
	}
	safe.Go(func() { _, _ = io.Copy(io.Discard, h.stdout) })
	w := pick(h.stdin)
	_, cerr := copyCtx(ctx, w, tr)
	if cerr == nil {
		cerr = w.Close()
	}
	// input the helper no longer takes: it ended, and says why (a full disk). Anything else is this side's failure, and
	// the helper would wait for the rest
	ended := errors.Is(cerr, syscall.EPIPE)
	if cerr != nil && !ended {
		h.abort()
	}
	h.stdin.Close()
	code := h.wait()
	if cerr != nil && !(ended && code != 0) {
		return w, cerr
	}
	if code != 0 {
		e := h.errText()
		if e == "" {
			e = "no reason given"
		}
		return w, fmt.Errorf("tar stopped (%d): %s", code, e)
	}
	return w, nil
}

// room refuses a restore the volume has no room for, before anything in it is touched. What goes to make room is
// everything in it (all), or these files.
func (v *Volumes) room(ctx context.Context, volume string, bytes int64, all bool, files []string) error {
	need := bytes/1024 + 1
	got, err := v.lines(ctx, volume, Scripts["room"], nil, false, strconv.FormatInt(need, 10))
	if err != nil || len(got) == 0 {
		// it could not be asked, or there is room: tar says so if it is not
		return ctx.Err()
	}
	var free, used int64
	if n, _ := fmt.Sscan(got[0], &free, &used); n != 2 {
		return nil
	}
	if all {
		free += used
	} else if len(files) > 0 {
		var goes int64
		if got, err = v.lines(ctx, volume, Scripts["held"], files, false); err != nil {
			return err
		}
		if len(got) > 0 {
			_, _ = fmt.Sscan(got[0], &goes)
		}
		free += goes
	}
	if free >= need {
		return nil
	}
	return fmt.Errorf("There is no room for it: it holds %s, and %s has room for %s. Nothing was changed.", mb(bytes), volume, mb(free*1024))
}

// leftOutWords say what a restore left out, the first ten by name.
func leftOutWords(left []string) string {
	more := ""
	if n := len(left); n > 10 {
		more = fmt.Sprintf("; and %d more", n-10)
	}
	return "Left out: " + strings.Join(left[:min(10, len(left))], "; ") + more
}

// Restore is volume.restore.
func (v *Volumes) Restore(ctx context.Context, p RestoreSpec, emit proc.Emit) (map[string]any, error) {
	if _, _, _, ok := ParseID(p.ID); !ok {
		return nil, errors.New("That is not a backup")
	}
	target, err := mustName(p.Target)
	if err != nil {
		return nil, err
	}
	if !sha256Re.MatchString(p.SHA256) {
		return nil, errors.New("No checksum to check the backup against")
	}
	L := NewSteps(emit, s3Secrets(p.S3)...)
	unlock, err := v.lock(ctx, L, target, "restored")
	if err != nil {
		L.Fail("Cancelled")
		return map[string]any{"logs": L.Logs}, nil
	}
	defer unlock()
	made := false
	var stopped []user
	tmp := ""
	err = func() error {
		if err := v.afterLeft(ctx); err != nil {
			return err
		}
		_, ierr := v.inspectVolume(ctx, target)
		exists := ierr == nil
		if p.Create && exists {
			return fmt.Errorf("A volume named %s is already there: name a new one", target)
		}
		if !p.Create && !exists {
			return fmt.Errorf("There is no volume named %s", target)
		}
		var using []user
		if exists {
			if using, err = v.usersOf(ctx, target); err != nil {
				return err
			}
		}
		var running []string
		for _, c := range using {
			if c.Running {
				running = append(running, c.Name)
			}
		}
		if len(running) > 0 && !p.Stop {
			one := len(running) == 1
			pick := func(a, b string) string {
				if one {
					return a
				}
				return b
			}
			return fmt.Errorf("%s %s %s and %s running. Choose to stop %s during the restore, or stop %s first.", strings.Join(running, ", "), pick("uses", "use"), target, pick("is", "are"), pick("it", "them"), pick("it", "them"))
		}
		if err := v.ensureHelper(ctx); err != nil {
			return err
		}
		file, t, err := v.archiveHere(ctx, p.Ref, p.ArchiveSize, L)
		tmp = t
		if err != nil {
			return err
		}
		L.Stage("Check the checksum", "sha256 "+p.ID)
		sha, err := fileSHA(file)
		if err != nil {
			return err
		}
		if sha != p.SHA256 {
			return checksumWords(sha, p.SHA256)
		}
		L.Out("sha256 " + sha + " matches")
		L.Stage("Check every entry", "tar -t")
		check := tarx.NewCheck(nil)
		if err := func() error {
			f, err := os.Open(file)
			if err != nil {
				return err
			}
			defer f.Close()
			tr, err := toTar(f, p.Ref)
			if err != nil {
				return err
			}
			if _, err := copyCtx(ctx, check, tr); err != nil {
				return err
			}
			return check.Close()
		}(); err != nil {
			return fmt.Errorf("%w. Nothing was restored.", err)
		}
		L.Out(fmt.Sprintf("%d entries, %s, each one stays inside the volume", check.Entries-check.Refusals, mb(check.Bytes)))
		if check.Refusals > 0 {
			L.Err(plural(check.Refusals, "entry") + " will be left out: " + strings.Join(check.Problems[:min(5, len(check.Problems))], "; "))
		}
		if p.Create {
			L.Stage("Create volume", "docker volume create "+target)
			labels := p.Labels
			if labels == nil {
				labels = map[string]string{}
			}
			if err := v.D.JSON(ctx, dockerx.Req{Method: "POST", Path: "/volumes/create", Body: map[string]any{"Name": target, "Labels": labels}, Kind: "volume"}, nil); err != nil {
				return err
			}
			made = true
			L.Out("Created " + target)
		}
		if err := v.room(ctx, target, check.Bytes, true, nil); err != nil {
			return err
		}
		if p.Stop {
			s, err := v.stopAll(ctx, L, using)
			stopped = s
			if err != nil {
				return err
			}
		}
		dec := ""
		if p.Open != nil {
			dec = "decrypt | "
		}
		L.Stage("Restore", dec+"gunzip | tar -x into "+target)
		done, err := v.pipeToHelper(ctx, file, p.Ref, target, Scripts["restore"], tarx.NewRestore)
		if err != nil {
			return err
		}
		L.Out("Restored " + p.ID + " into " + target)
		if len(done.LeftOut) > 0 {
			L.Err(leftOutWords(done.LeftOut))
		}
		L.End(true)
		return nil
	}()
	if err != nil {
		msg := err.Error()
		if ctx.Err() != nil {
			msg = "Cancelled"
		}
		L.Fail(msg)
	}
	v.startAll(L, stopped)
	if err != nil && made {
		// a new volume that is not the backup is nothing to keep, and its name would be taken for the next try
		_ = v.D.JSON(context.Background(), dockerx.Req{Method: "DELETE", Path: "/volumes/" + dockerx.Esc(target), Kind: "volume"}, nil)
	}
	if tmp != "" {
		_ = os.Remove(tmp)
	}
	return map[string]any{"logs": L.Logs}, nil
}

// Files is volume.backup.files: one folder of a backup.
func (v *Volumes) Files(ctx context.Context, p Ref, path string) (map[string]any, error) {
	dir, err := Path(path, true)
	if err != nil {
		return nil, err
	}
	rows, from, err := v.fileList(ctx, p)
	if err != nil {
		return nil, err
	}
	out := map[string]any{"total": len(rows), "from": from}
	entries := FolderOf(rows, dir)
	if len(entries) > FolderMax {
		out["here"] = len(entries)
		entries = entries[:FolderMax]
	}
	out["entries"] = entries
	return out, nil
}

type write = struct {
	path string
	dir  bool
}

// PlanSpec is volume.backup.plan's parameters.
type PlanSpec struct {
	Ref
	Paths  []string `json:"paths"`
	Into   string   `json:"into"`
	Target string   `json:"target"`
}

// Plan is volume.backup.plan: what restoring these paths would write and meet.
func (v *Volumes) Plan(ctx context.Context, p PlanSpec) (map[string]any, error) {
	target, err := mustName(p.Target)
	if err != nil {
		return nil, err
	}
	picks, err := CleanPicks(p.Paths)
	if err != nil {
		return nil, err
	}
	into, err := Path(p.Into, true)
	if err != nil {
		return nil, err
	}
	if _, err := v.inspectVolume(ctx, target); err != nil {
		return nil, err
	}
	rows, _, err := v.fileList(ctx, p.Ref)
	if err != nil {
		return nil, err
	}
	var sel []FileRow
	for _, r := range rows {
		if tarx.Chosen(r.Path, picks) && OneLine(r.Path) {
			sel = append(sel, r)
		}
	}
	if len(sel) == 0 {
		return nil, errors.New("None of the chosen paths is in this backup")
	}
	if err := v.ensureHelper(ctx); err != nil {
		return nil, err
	}
	at := func(x string) string {
		if into != "" {
			return into + "/" + x
		}
		return x
	}
	var ws []write
	if into != "" {
		ws = append(ws, write{into, true})
	}
	files, dirs, links := 0, 0, 0
	var bytes int64
	for _, r := range sel {
		ws = append(ws, write{at(r.Path), r.Kind == "d"})
		switch r.Kind {
		case "f":
			files++
		case "d":
			dirs++
		case "l", "h":
			links++
		}
		bytes += r.Size
	}
	lk, err := v.lookIn(ctx, target, ws)
	if err != nil {
		return nil, err
	}
	cut := func(xs []string) []string {
		if xs == nil {
			return []string{}
		}
		if len(xs) > 50 {
			return xs[:50]
		}
		return xs
	}
	return map[string]any{"files": files, "dirs": dirs, "links": links, "bytes": bytes, "existing": cut(lk.existing), "existing_count": len(lk.existing), "links_in_the_way": cut(append(append([]string{}, lk.links...), lk.notDirs...))}, nil
}

// ExtractSpec is volume.backup.extract's parameters.
type ExtractSpec struct {
	Ref
	SHA256      string   `json:"sha256"`
	ArchiveSize float64  `json:"archive_size,omitempty"`
	Paths       []string `json:"paths"`
	Into        string   `json:"into"`
	Target      string   `json:"target"`
	Overwrite   bool     `json:"overwrite"`
}

func listed(xs []string, n int) string {
	if len(xs) > n {
		return strings.Join(xs[:n], ", ")
	}
	return strings.Join(xs, ", ")
}

// Extract is volume.backup.extract: the chosen entries, checked, restored into a volume.
func (v *Volumes) Extract(ctx context.Context, p ExtractSpec, emit proc.Emit) (map[string]any, error) {
	target, err := mustName(p.Target)
	if err != nil {
		return nil, err
	}
	if !sha256Re.MatchString(p.SHA256) {
		return nil, errors.New("No checksum to check the backup against")
	}
	L := NewSteps(emit, s3Secrets(p.S3)...)
	tmp := ""
	unlock := func() {}
	err = func() error {
		picks, err := CleanPicks(p.Paths)
		if err != nil {
			return err
		}
		into, err := Path(p.Into, true)
		if err != nil {
			return err
		}
		if unlock, err = v.lock(ctx, L, target, "restored"); err != nil {
			unlock = func() {}
			return err
		}
		if _, err := v.inspectVolume(ctx, target); err != nil {
			return fmt.Errorf("There is no volume named %s", target)
		}
		if err := v.ensureHelper(ctx); err != nil {
			return err
		}
		file, t, err := v.archiveHere(ctx, p.Ref, p.ArchiveSize, L)
		tmp = t
		if err != nil {
			return err
		}
		L.Stage("Check the backup", "sha256 "+p.ID+"; tar -t")
		found := tarx.NewLook(picks, into)
		check := tarx.NewCheck(found.Entry)
		sum := &hashing{w: io.Discard, h: sha256.New()}
		if err := func() error {
			f, err := os.Open(file)
			if err != nil {
				return err
			}
			defer f.Close()
			tr, err := toTar(io.TeeReader(f, sum), p.Ref)
			if err != nil {
				return err
			}
			if _, err := copyCtx(ctx, check, tr); err != nil {
				return err
			}
			if err := check.Close(); err != nil {
				return err
			}
			_, err = io.Copy(sum, f)
			return err
		}(); err != nil {
			return fmt.Errorf("%w. Nothing was restored.", err)
		}
		sha := sum.digest()
		if sha != p.SHA256 {
			return checksumWords(sha, p.SHA256)
		}
		L.Out(fmt.Sprintf("sha256 %s matches; %d entries read", sha, check.Entries))
		rows := found.Entries
		if len(rows) == 0 && found.Left != "" {
			return fmt.Errorf("Nothing that was chosen can be restored: %s. Nothing was restored.", tarx.Shown(found.Left))
		}
		if len(rows) == 0 {
			return errors.New("None of the chosen paths is in this backup. Nothing was restored.")
		}
		L.End(true)
		at := func(x string) string {
			if into != "" {
				return into + "/" + x
			}
			return x
		}
		intoWords := ""
		if into != "" {
			intoWords = "/" + into
		}
		word := "entries"
		if len(rows) == 1 {
			word = "entry"
		}
		L.Stage("Look in the volume", fmt.Sprintf("%d %s into %s%s", len(rows), word, target, intoWords))
		var ws []write
		if into != "" {
			ws = append(ws, write{into, true})
		}
		for _, r := range rows {
			ws = append(ws, write{at(r.Path), r.Type == "dir"})
		}
		lk, err := v.lookIn(ctx, target, ws)
		if err != nil {
			return err
		}
		if n := len(lk.links); n > 0 {
			more := ""
			if n > 5 {
				more = fmt.Sprintf(" and %d more", n-5)
			}
			verb := "are links"
			if n == 1 {
				verb = "is a link"
			}
			return fmt.Errorf("%s%s in %s %s: files are never restored through a link. Restore into a new folder instead. Nothing was restored.", listed(lk.links, 5), more, target, verb)
		}
		if n := len(lk.notDirs); n > 0 {
			verb := "are"
			if n == 1 {
				verb = "is"
			}
			return fmt.Errorf("%s in %s %s not what the backup has there (a file where a folder goes, or a folder where a file goes). Restore into a new folder instead. Nothing was restored.", listed(lk.notDirs, 5), target, verb)
		}
		if n := len(lk.existing); n > 0 && !p.Overwrite {
			what := "files are"
			if n == 1 {
				what = "file is"
			}
			more := ""
			if n > 5 {
				more = ", …"
			}
			return fmt.Errorf("%d %s already there (%s%s): choose to replace them, or restore into a new folder. Nothing was restored.", n, what, listed(lk.existing, 5), more)
		}
		if n := len(lk.existing); n > 0 {
			L.Out(fmt.Sprintf("%d already there, replaced as asked", n))
		} else {
			L.Out("Nothing is in the way")
		}
		L.End(true)
		if err := v.room(ctx, target, found.Bytes, false, lk.existing); err != nil {
			return err
		}
		if n := len(lk.existing); n > 0 {
			w := "files"
			if n == 1 {
				w = "file"
			}
			L.Stage("Replace", fmt.Sprintf("rm %d %s", n, w))
			var clear []string
			for _, e := range lk.existing {
				if OneLine(e) {
					clear = append(clear, e)
				}
			}
			if _, err := v.lines(ctx, target, Scripts["clear"], clear, true); err != nil {
				return err
			}
			L.End(true)
		}
		dec := ""
		if p.Open != nil {
			dec = "decrypt | "
		}
		L.Stage("Restore files", fmt.Sprintf("%sgunzip | pick %d | tar -x into %s%s", dec, len(picks), target, intoWords))
		pick, err := v.pipeToHelper(ctx, file, p.Ref, target, Scripts["extract"], func(w io.Writer) *tarx.Pick { return found.Pick(w, lk.missing) })
		if err != nil {
			return err
		}
		L.Out(fmt.Sprintf("%s, %s, %s (%s) into %s%s", plural(pick.Files, "file"), plural(pick.Dirs, "folder"), plural(pick.Links, "link"), mb(pick.Bytes), target, intoWords))
		if len(pick.LeftOut) > 0 {
			L.Err(leftOutWords(pick.LeftOut))
		}
		L.End(true)
		return nil
	}()
	if err != nil {
		msg := err.Error()
		if ctx.Err() != nil {
			msg = "Cancelled"
		}
		L.Fail(msg)
	}
	if tmp != "" {
		_ = os.Remove(tmp)
	}
	unlock()
	return map[string]any{"logs": L.Logs}, nil
}
