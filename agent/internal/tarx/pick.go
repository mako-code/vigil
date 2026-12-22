package tarx

import (
	"errors"
	"fmt"
	"io"
	"strconv"
	"strings"
)

// ErrDone stops a reader once its callback has what it wanted.
var ErrDone = errors.New("done")

// ---------------------------------------------------------------- writing

func field(h []byte, at, n int, v int64) {
	s := strconv.FormatInt(v, 8)
	if len(s) < n {
		pad := strings.Repeat("0", n-1-len(s)) + s
		copy(h[at:], pad)
		h[at+n-1] = 0
		return
	}
	h[at] = 0x80
	for i := at + n - 1; i > at; i-- {
		h[i] = byte(v % 256)
		v /= 256
	}
}

var typeChar = map[string]byte{"file": '0', "dir": '5', "symlink": '2', "hardlink": '1', "fifo": '6', "other": '0'}

func writeText(h []byte, at, n int, s string) {
	b := []byte(s)
	if len(b) > n {
		b = b[:n]
	}
	copy(h[at:], b)
}

func rawHeader(name string, t byte, size int64, mode, uid, gid, mtime int64, link string) []byte {
	h := make([]byte, block)
	writeText(h, 0, 100, name)
	field(h, 100, 8, mode)
	field(h, 108, 8, uid)
	field(h, 116, 8, gid)
	field(h, 124, 12, size)
	field(h, 136, 12, max(0, mtime))
	copy(h[148:156], "        ")
	h[156] = t
	writeText(h, 157, 100, link)
	copy(h[257:265], "ustar  \x00")
	sum := 0
	for _, c := range h {
		sum += int(c)
	}
	copy(h[148:156], fmt.Sprintf("%06o\x00 ", sum))
	return h
}

func padTo(n int64) []byte { return make([]byte, (block-n%block)%block) }

// HeaderBlocks are one entry's header (with ././@LongLink entries before it for a long name or link), as busybox
// writes GNU tar.
func HeaderBlocks(e PickEntry) [][]byte {
	var out [][]byte
	name := e.Path
	if e.Type == "dir" {
		name += "/"
	}
	if e.Path == "" {
		name = "./"
	}
	long := func(kind byte, t string) {
		data := append([]byte(t), 0)
		out = append(out, rawHeader("././@LongLink", kind, int64(len(data)), 0, 0, 0, 0, ""), data, padTo(int64(len(data))))
	}
	if len(name) > 99 {
		long('L', name)
	}
	if len(e.Link) > 99 {
		long('K', e.Link)
	}
	short := name
	if len(name) > 99 {
		short = name[:99]
	}
	link := e.Link
	if len(e.Link) > 99 {
		link = ""
	}
	size := int64(0)
	if e.Type == "file" {
		size = e.Size
	}
	out = append(out, rawHeader(short, typeChar[e.Type], size, e.Mode, e.UID, e.GID, e.MTime, link))
	return out
}

// Chosen says whether a path is one of the chosen ones or inside one.
func Chosen(p string, picks []string) bool {
	for _, s := range picks {
		if p == s || strings.HasPrefix(p, s+"/") {
			return true
		}
	}
	return false
}

// Pick reads an archive and writes the entries a restore puts into a volume into w as a new one: every entry, or the
// chosen ones, each at into/<its path>. Links come last: whatever one points at, nothing is written through it.
type Pick struct {
	Files, Dirs, Links int
	Bytes              int64
	// LeftOut are the entries left out, each with why
	LeftOut []string

	w       io.Writer
	r       *Reader
	picks   []string
	all     bool
	into    string
	written map[string]bool
	links   []PickEntry
	folders []PickEntry
}

// NewRestore is a pick of everything, links that point outside the volume as the links they were.
func NewRestore(w io.Writer) *Pick {
	p := NewPick(w, nil, "")
	p.all = true
	return p
}

// NewPick is a pick of the chosen entries; a link that points outside the volume is not one of them.
func NewPick(w io.Writer, picks []string, into string) *Pick {
	p := &Pick{w: w, picks: picks, into: into, written: map[string]bool{}}
	rules := &Rules{}
	p.r = &Reader{
		OnEntry: func(e PickEntry) (bool, error) {
			e, why := rules.Judge(e)
			if !p.all && !p.Wants(e) {
				return false, nil
			}
			if why == "" {
				why = p.Refuses(e)
			}
			if why == "" && e.Type == "hardlink" && !p.written[e.Link] {
				why = "a hard link to " + e.Link + ", which was not chosen"
			}
			if why != "" {
				p.LeftOut = append(p.LeftOut, leftOut(e, why))
				return false, nil
			}
			p.written[e.Path] = true
			e.Path = p.at(e.Path)
			switch e.Type {
			case "symlink":
				p.Links++
				p.links = append(p.links, e)
				return false, nil
			case "hardlink":
				p.Links++
				e.Link = p.at(e.Link)
			case "dir":
				p.Dirs++
				if p.all {
					p.folders = append(p.folders, e)
				}
			default:
				p.Files++
			}
			return e.Type == "file" && e.Size > 0, p.put(e)
		},
		OnData: func(b []byte) error {
			p.Bytes += int64(len(b))
			_, err := p.w.Write(b)
			return err
		},
		OnEntryEnd: func(e PickEntry) error {
			_, err := p.w.Write(padTo(e.Size))
			return err
		},
	}
	return p
}

// Wants says whether an entry is one of the chosen ones, or in one.
func (p *Pick) Wants(e PickEntry) bool { return e.Path != "" && Chosen(Shown(e.Path), p.picks) }

// Refuses is why a chosen entry is left out though the archive may hold it: single files go into a volume in use, where a
// link out of it is not made, and through scripts that take a name a line.
func (p *Pick) Refuses(e PickEntry) string {
	switch {
	case p.all:
		return ""
	case strings.ContainsAny(e.Path, "\n\r"):
		return "a line break in its name"
	case e.Type == "symlink" && LeavesVolume(e.Path, e.Link):
		return "a link to " + e.Link + ", outside the volume"
	}
	return ""
}

func (p *Pick) at(x string) string {
	if p.into != "" {
		return p.into + "/" + x
	}
	return x
}

func (p *Pick) put(e PickEntry) error {
	for _, b := range HeaderBlocks(e) {
		if _, err := p.w.Write(b); err != nil {
			return err
		}
	}
	return nil
}

// Write takes the next bytes of the source archive.
func (p *Pick) Write(b []byte) (int, error) { return p.r.Write(b) }

// Close writes the links, then the folders once more, the innermost first (what was put into one changed its time), and
// ends the new archive.
func (p *Pick) Close() error {
	if err := p.r.Close(); err != nil {
		return err
	}
	for _, e := range p.links {
		if err := p.put(e); err != nil {
			return err
		}
	}
	for i := len(p.folders) - 1; i >= 0; i-- {
		if err := p.put(p.folders[i]); err != nil {
			return err
		}
	}
	_, err := p.w.Write(make([]byte, block*2))
	return err
}
