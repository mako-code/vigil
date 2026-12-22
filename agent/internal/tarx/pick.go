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
	// lent are entries that were not chosen, by path, and the chosen hard link to each that gets its contents
	lent map[string]string
	// above are the folders to make before what is put into them, by the path they have in the new archive
	above map[string]PickEntry
}

// Look is what a first reading of an archive finds for a pick: the entries it writes, and what the pick has to know
// before it comes to them.
type Look struct {
	// Entries are what is written, each with the path it had; a hard link that gets its contents is a file
	Entries []PickEntry
	Bytes   int64
	// Left is why one of the chosen was left out ("" when none was)
	Left string

	pick    *Pick
	written map[string]bool
	// of is the entry each hard link is a name of
	of map[string]string
	// sizes are of what a hard link can name; -1 is a pipe
	sizes map[string]int64
	// above are the folders above the chosen ones, once the archive named them
	above map[string]PickEntry
	lent  map[string]string
}

// NewLook looks for what a pick of these paths would write.
func NewLook(picks []string, into string) *Look {
	l := &Look{pick: NewPick(io.Discard, picks, into), written: map[string]bool{}, of: map[string]string{}, sizes: map[string]int64{}, above: map[string]PickEntry{}, lent: map[string]string{}}
	for _, p := range picks {
		for i := range p {
			if p[i] == '/' {
				l.above[p[:i]] = PickEntry{}
			}
		}
	}
	return l
}

// Entry takes the next entry of the archive (a check's onEntry).
func (l *Look) Entry(e PickEntry, why string) {
	wanted := l.pick.Wants(e)
	if why == "" {
		switch e.Type {
		case "dir":
			if _, ok := l.above[Shown(e.Path)]; ok {
				l.above[Shown(e.Path)] = e
			}
		case "hardlink":
			l.of[e.Path] = firstOf(l.of, e.Link)
		case "file":
			l.sizes[e.Path] = e.Size
		case "fifo":
			l.sizes[e.Path] = -1
		}
	}
	if !wanted {
		return
	}
	if why == "" {
		why = l.pick.Refuses(e)
	}
	if why != "" {
		l.Left = why
		return
	}
	if e.Type == "hardlink" && !l.written[e.Link] {
		root := l.of[e.Path]
		if l.lent[root] == "" && !l.written[root] {
			l.lent[root] = e.Path
			if e.Type, e.Size = "file", l.sizes[root]; e.Size < 0 {
				e.Type, e.Size = "fifo", 0
			}
		}
	}
	l.written[e.Path] = true
	l.Bytes += e.Size
	l.Entries = append(l.Entries, e)
}

// firstOf is what the archive has the contents under, of the names a hard link can give.
func firstOf(of map[string]string, link string) string {
	if first, ok := of[link]; ok {
		return first
	}
	return link
}

// Pick is the pick that writes what was found into w. missing are the folders above it that the volume lacks (as the
// new archive names them): they come back with the owner and mode the archive has for them.
func (l *Look) Pick(w io.Writer, missing []string) *Pick {
	p := NewPick(w, l.pick.picks, l.pick.into)
	p.lent = l.lent
	p.above = map[string]PickEntry{}
	for _, m := range missing {
		from := m
		if p.into != "" {
			from = strings.TrimPrefix(m, p.into+"/")
		}
		if e := l.above[from]; e.Type == "dir" && (p.into == "" || from != m) {
			e.Path = m
			p.above[m] = e
		}
	}
	return p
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
	// the entry each hard link is a name of
	of := map[string]string{}
	p.r = &Reader{
		OnEntry: func(e PickEntry) (bool, error) {
			e, why := rules.Judge(e)
			if e.Type == "hardlink" && why == "" {
				of[e.Path] = firstOf(of, e.Link)
			}
			wanted := p.all || p.Wants(e)
			if wanted && why == "" {
				why = p.Refuses(e)
			}
			if wanted && why == "" && e.Type == "hardlink" && !p.written[e.Link] {
				first := of[e.Path]
				switch to := p.lent[first]; {
				case to == e.Path:
					// it was written where the archive has its contents
					return false, nil
				case to != "":
					e.Link = to
				case p.written[first]:
					e.Link = first
				default:
					why = "a hard link to " + e.Link + ", which was not chosen"
				}
			}
			if wanted && why != "" {
				p.LeftOut = append(p.LeftOut, leftOut(e, why))
			}
			if !wanted || why != "" {
				// not one that is restored, but a hard link to it may be
				to := p.lent[e.Path]
				if to == "" || (e.Type != "file" && e.Type != "fifo") {
					return false, nil
				}
				e.Path = to
			}
			p.written[e.Path] = true
			e.Path = p.at(e.Path)
			if err := p.foldersAbove(e.Path); err != nil {
				return false, err
			}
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
				delete(p.above, e.Path)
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

// foldersAbove writes the missing folders above a path, the outermost first.
func (p *Pick) foldersAbove(path string) error {
	for i := 0; i < len(path) && len(p.above) > 0; i++ {
		if path[i] != '/' {
			continue
		}
		if e, ok := p.above[path[:i]]; ok {
			delete(p.above, path[:i])
			p.Dirs++
			if err := p.put(e); err != nil {
				return err
			}
		}
	}
	return nil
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
