package tarx

import (
	"errors"
	"fmt"
	"io"
	"math"
	"strconv"
	"strings"
)

// PickEntry is one entry as a reader sees it.
type PickEntry struct {
	Path  string
	Type  string
	Size  int64
	Mode  int64
	UID   int64
	GID   int64
	MTime int64
	Link  string
}

// ErrDone stops a reader once its callback has what it wanted.
var ErrDone = errors.New("done")

var pickTypes = map[byte]string{'0': "file", 0: "file", '7': "file", '5': "dir", '2': "symlink", '1': "hardlink", '6': "fifo"}

// Reader reads a tar stream (written to it in any pieces) and calls OnEntry for each entry; OnData gets the bytes of
// the entries OnEntry answered true for; OnEntryEnd follows each of those.
type Reader struct {
	OnEntry    func(PickEntry) (bool, error)
	OnData     func([]byte) error
	OnEntryEnd func(PickEntry) error

	buf      []byte
	left     int64
	pad      int64
	meta     *meta
	longName *string
	longLink *string
	pax      map[string]string
	ended    bool
	want     bool
	cur      *PickEntry
	err      error
}

func (r *Reader) header(h []byte) error {
	if isZero(h) {
		r.ended = true
		return nil
	}
	t := h[156]
	size := Octal(h[124:136])
	if t == 'L' || t == 'K' || t == 'x' || t == 'g' {
		if size < 0 || size > MetaMax {
			return refusedf("a header extension is too large")
		}
		r.meta = &meta{kind: t, left: size}
		r.pad = (block - size%block) % block
		return nil
	}
	posix := string(h[257:263]) == "ustar\x00"
	prefix := ""
	if posix {
		prefix = Str(h[345:500])
	}
	own := Str(h[0:100])
	if prefix != "" {
		own = prefix + "/" + own
	}
	raw := own
	if r.longName != nil {
		raw = *r.longName
	} else if p, ok := r.pax["path"]; ok {
		raw = p
	}
	link := Str(h[157:257])
	if r.longLink != nil {
		link = *r.longLink
	} else if p, ok := r.pax["linkpath"]; ok {
		link = p
	}
	mtime := Octal(h[136:148])
	if m, ok := r.pax["mtime"]; ok && m != "" {
		if f, err := strconv.ParseFloat(m, 64); err == nil {
			mtime = int64(math.Floor(f))
		}
	}
	r.longName, r.longLink = nil, nil
	r.pax = map[string]string{}
	p, why := EntryPath(raw)
	kind := pickTypes[t]
	if kind == "" {
		kind = "other"
	}
	e := PickEntry{Path: raw, Type: kind, Mode: Octal(h[100:108]) & 0o7777, UID: Octal(h[108:116]), GID: Octal(h[116:124]), MTime: mtime, Link: link}
	if why == "" {
		e.Path = p
	}
	if kind == "file" {
		e.Size = size
	}
	if e.Size < 0 {
		return refusedf("an entry has no size that can be read")
	}
	r.left = e.Size
	r.pad = 0
	if r.left > 0 {
		r.pad = (block - r.left%block) % block
	}
	r.cur = &e
	want, err := r.OnEntry(e)
	if err != nil {
		return err
	}
	r.want = want && why == ""
	if r.left == 0 {
		return r.finish()
	}
	return nil
}

func (r *Reader) finish() error {
	cur, want := r.cur, r.want
	r.cur, r.want = nil, false
	if cur != nil && want && r.OnEntryEnd != nil {
		return r.OnEntryEnd(*cur)
	}
	return nil
}

func (r *Reader) consume() error {
	for {
		if r.meta != nil {
			if r.meta.left > 0 {
				if len(r.buf) == 0 {
					return nil
				}
				n := min(r.meta.left, int64(len(r.buf)))
				r.meta.data = append(r.meta.data, r.buf[:n]...)
				r.buf = r.buf[n:]
				r.meta.left -= n
				continue
			}
			if r.pad > 0 {
				n := min(r.pad, int64(len(r.buf)))
				r.buf = r.buf[n:]
				r.pad -= n
				if r.pad > 0 {
					return nil
				}
				continue
			}
			switch r.meta.kind {
			case 'L':
				s := Str(r.meta.data)
				r.longName = &s
			case 'K':
				s := Str(r.meta.data)
				r.longLink = &s
			case 'x':
				for k, v := range ParsePax(r.meta.data) {
					r.pax[k] = v
				}
			}
			r.meta = nil
			continue
		}
		if r.left > 0 {
			if len(r.buf) == 0 {
				return nil
			}
			n := min(r.left, int64(len(r.buf)))
			if r.want && r.OnData != nil {
				part := make([]byte, n)
				copy(part, r.buf[:n])
				if err := r.OnData(part); err != nil {
					return err
				}
			}
			r.buf = r.buf[n:]
			r.left -= n
			if r.left > 0 {
				return nil
			}
			if err := r.finish(); err != nil {
				return err
			}
			continue
		}
		if r.pad > 0 {
			n := min(r.pad, int64(len(r.buf)))
			r.buf = r.buf[n:]
			r.pad -= n
			if r.pad > 0 {
				return nil
			}
			continue
		}
		if r.ended {
			r.buf = nil
			return nil
		}
		if len(r.buf) < block {
			return nil
		}
		h := make([]byte, block)
		copy(h, r.buf[:block])
		r.buf = r.buf[block:]
		if err := r.header(h); err != nil {
			return err
		}
	}
}

// Write takes the next bytes of the archive.
func (r *Reader) Write(p []byte) (int, error) {
	if r.err != nil {
		return 0, r.err
	}
	if r.pax == nil {
		r.pax = map[string]string{}
	}
	r.buf = append(r.buf, p...)
	if err := r.consume(); err != nil {
		r.err = err
		return 0, err
	}
	if cap(r.buf) > 4*1024*1024 && len(r.buf) < 1024*1024 {
		r.buf = append([]byte(nil), r.buf...)
	}
	return len(p), nil
}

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

// cutUTF16 is s.slice(0, n) as JavaScript cuts it (a long name's head; the whole name goes in the long-name entry).
func cutUTF16(s string, n int) string {
	units := 0
	for i, r := range s {
		w := 1
		if r >= 0x10000 {
			w = 2
		}
		if units+w > n {
			return s[:i]
		}
		units += w
	}
	return s
}

// HeaderBlocks are one entry's header (with ././@LongLink entries before it for a long name or link), as busybox
// writes GNU tar.
func HeaderBlocks(e PickEntry) [][]byte {
	var out [][]byte
	name := e.Path
	if e.Type == "dir" {
		name += "/"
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
		short = cutUTF16(name, 99)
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

// Pick writes the chosen entries of a tar stream into w as a new tar, each at into/<its path> (or its own path).
type Pick struct {
	Files, Dirs, Links int
	Bytes              int64
	LeftOut            []string

	w       io.Writer
	r       *Reader
	written map[string]bool
}

// NewPick is a pick into w.
func NewPick(w io.Writer, picks []string, into string) *Pick {
	p := &Pick{w: w, written: map[string]bool{}}
	at := func(x string) string {
		if into != "" {
			return into + "/" + x
		}
		return x
	}
	var cur *PickEntry
	p.r = &Reader{
		OnEntry: func(e PickEntry) (bool, error) {
			if e.Path == "" || !Chosen(e.Path, picks) {
				return false, nil
			}
			if strings.ContainsAny(e.Path, "\n\r") {
				p.LeftOut = append(p.LeftOut, strings.NewReplacer("\n", "?", "\r", "?").Replace(e.Path)+" (a line break in its name)")
				return false, nil
			}
			link := e.Link
			if e.Type == "hardlink" {
				to, why := EntryPath(e.Link)
				if why != "" || !p.written[to] {
					p.LeftOut = append(p.LeftOut, e.Path+" (a hard link to "+e.Link+", which was not chosen)")
					return false, nil
				}
				link = at(to)
			}
			if e.Type == "other" {
				p.LeftOut = append(p.LeftOut, e.Path+" (a kind of entry that is not restored)")
				return false, nil
			}
			x := e
			x.Path, x.Link = at(e.Path), link
			for _, b := range HeaderBlocks(x) {
				if _, err := p.w.Write(b); err != nil {
					return false, err
				}
			}
			p.written[e.Path] = true
			switch e.Type {
			case "dir":
				p.Dirs++
			case "symlink", "hardlink":
				p.Links++
			default:
				p.Files++
			}
			c := e
			cur = &c
			return e.Type == "file" && e.Size > 0, nil
		},
		OnData: func(b []byte) error {
			p.Bytes += int64(len(b))
			_, err := p.w.Write(b)
			return err
		},
		OnEntryEnd: func(e PickEntry) error {
			if cur != nil && cur.Path == e.Path && e.Type == "file" && e.Size > 0 {
				if _, err := p.w.Write(padTo(e.Size)); err != nil {
					return err
				}
			}
			cur = nil
			return nil
		},
	}
	return p
}

// Write takes the next bytes of the source archive.
func (p *Pick) Write(b []byte) (int, error) { return p.r.Write(b) }

// Close ends the new archive.
func (p *Pick) Close() error {
	_, err := p.w.Write(make([]byte, block*2))
	return err
}
