package tarx

import (
	"strings"

	"github.com/mako-code/vigil/agent/internal/js"
)

// Rules judge an archive's entries one after the other: whether each can be put into a volume with nothing written
// outside it. A restore writes the links last, each where the archive has nothing else, so no entry is written through
// one, whatever it points at.
type Rules struct {
	// at is what the archive has at each path so far: d a folder (its own entry, or one something is in), f what a hard
	// link can be made to, l a link
	at    map[string]byte
	links map[string]string
}

// Judge says why an entry is left out ("" when it is not) and what it is restored as: a hard link to a link is a link of
// its own.
func (r *Rules) Judge(e PickEntry) (PickEntry, string) {
	if r.at == nil {
		r.at, r.links = map[string]byte{}, map[string]string{}
	}
	if e.Why != "" {
		return e, e.Why
	}
	p := e.Path
	if p == "" {
		if e.Type == "dir" {
			return e, ""
		}
		return e, "the top of the volume is a folder"
	}
	var above []string
	for i := 0; i < len(p); i++ {
		if p[i] == '/' {
			above = append(above, p[:i])
		}
	}
	for _, a := range above {
		switch r.at[a] {
		case 'l':
			return e, "it would be written through a link"
		case 'f':
			return e, "it is in what the archive has as a file"
		}
	}
	is := r.at[p]
	if is == 'l' {
		return e, "it would be written through a link"
	}
	kind := byte('f')
	switch e.Type {
	case "dir":
		kind = 'd'
	case "file", "fifo":
	case "symlink":
		kind = 'l'
		if e.Link == "" {
			return e, "a link to nothing"
		}
	case "hardlink":
		to, why := EntryPath(e.Link)
		if why != "" || to == "" {
			return e, "a hard link to " + e.Link + ", outside the volume"
		}
		switch r.at[to] {
		case 'f':
			e.Link = to
		case 'l':
			kind, e.Type, e.Link = 'l', "symlink", r.links[to]
		default:
			return e, "a hard link to " + e.Link + ", which is not a file in the archive"
		}
	default:
		if e.Kind == '3' || e.Kind == '4' {
			return e, "a device file (devices are not restored)"
		}
		q, _ := js.Marshal(string(rune(e.Kind)))
		return e, "an entry of a kind this does not restore (" + string(q) + ")"
	}
	if is != 0 && (is != kind || kind == 'l') {
		return e, "the archive has something else of that name"
	}
	for _, a := range above {
		r.at[a] = 'd'
	}
	r.at[p] = kind
	if kind == 'l' {
		r.links[p] = e.Link
	}
	return e, ""
}

// LeavesVolume says whether a link's target, by its words, is outside the volume.
func LeavesVolume(path, target string) bool {
	if strings.HasPrefix(target, "/") {
		return true
	}
	depth := strings.Count(path, "/")
	for _, p := range strings.Split(target, "/") {
		switch p {
		case "", ".":
		case "..":
			if depth--; depth < 0 {
				return true
			}
		default:
			depth++
		}
	}
	return false
}

// Check reads a whole archive with nothing written: whether it can be read for sure (its error), and which entries a
// restore would leave out.
type Check struct {
	// Entries are the files, folders and links in it (its own top is none)
	Entries int
	Bytes   int64
	// Problems are the first 20 entries left out, Refusals how many there are
	Problems []string
	Refusals int

	r Reader
}

// NewCheck is a check; onEntry (which may be nil) is told each entry as it is restored, and why it is left out ("").
func NewCheck(onEntry func(e PickEntry, why string)) *Check {
	c := &Check{}
	rules := &Rules{}
	c.r.OnEntry = func(e PickEntry) (bool, error) {
		c.Bytes += e.Size
		e, why := rules.Judge(e)
		// the archive's own top (./) is the volume, not something in it
		if e.Path != "" || why != "" {
			c.Entries++
		}
		if why != "" {
			if c.Refusals++; len(c.Problems) < 20 {
				c.Problems = append(c.Problems, leftOut(e, why))
			}
		}
		if onEntry != nil {
			onEntry(e, why)
		}
		return false, nil
	}
	return c
}

func leftOut(e PickEntry, why string) string {
	name := strings.NewReplacer("\n", "?", "\r", "?").Replace(Shown(e.Path))
	if name == "" {
		name = "(the top)"
	}
	return name + ": " + Shown(why)
}

// Write takes the next bytes of the archive.
func (c *Check) Write(p []byte) (int, error) { return c.r.Write(p) }

// Close checks the archive ended where it should.
func (c *Check) Close() error { return c.r.Close() }
