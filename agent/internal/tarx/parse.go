// Package tarx reads tar archives as they stream by (ustar, GNU long names, pax), judges what a restore may put into a
// volume, and writes the archive the restore's tar reads. The source's own bytes never reach that tar: every entry is
// read here and written again (pick.go), so there is one reading of a header, not two. An archive that cannot be read for
// sure (a header's checksum is wrong, two sizes for one entry, a file named like a folder, cut short) is refused whole;
// anything else is judged entry by entry (check.go).
package tarx

import (
	"bytes"
	"math"
	"strconv"
	"strings"

	"github.com/mako-code/vigil/agent/internal/js"
)

const block = 512

// MetaMax is the largest header extension (long name, pax records) held.
const MetaMax = 1024 * 1024

// Refused is an archive a restore may not extract.
type Refused struct{ Message string }

func (e *Refused) Error() string { return e.Message }

func refusedf(s string) error { return &Refused{"The archive is refused: " + s} }

// Octal reads a numeric header field (GNU base-256 for what octal cannot hold); -1 when it is no number.
func Octal(b []byte) int64 {
	if len(b) > 0 && b[0]&0x80 != 0 {
		var n float64
		for _, c := range b[1:] {
			n = n*256 + float64(c)
		}
		if n > 1<<53 {
			return -1
		}
		return int64(n)
	}
	s := string(b)
	if i := strings.IndexByte(s, 0); i >= 0 {
		s = s[:i]
	}
	s = strings.TrimSpace(s)
	if s == "" {
		return 0
	}
	// parseInt reads the octal digits it can and stops at the first other one
	end := 0
	for end < len(s) && s[end] >= '0' && s[end] <= '7' {
		end++
	}
	if end == 0 {
		if len(s) > 0 && (s[0] == '-' || s[0] == '+') {
			return -1
		}
		return -1
	}
	n, err := strconv.ParseInt(s[:end], 8, 64)
	if err != nil {
		return -1
	}
	return n
}

// Str is a NUL-ended text field, its bytes as they are: a name in a volume need not be UTF-8, and is put back as it was.
func Str(b []byte) string {
	if i := bytes.IndexByte(b, 0); i >= 0 {
		b = b[:i]
	}
	return string(b)
}

// Shown is a name as a person reads and chooses it: what is not UTF-8 in it is U+FFFD.
func Shown(name string) string { return strings.ToValidUTF8(name, "�") }

// ownerID is an entry's user or group id. busybox's tar has eight octal digits for one and drops the higher digits of a
// larger number, but where it knows no name for the id it writes the whole number in place of the name: that one is
// taken when it ends in the digits that are left.
func ownerID(id, name []byte) int64 {
	n := max(0, Octal(id))
	if whole, err := strconv.ParseInt(Str(name), 10, 64); err == nil && whole >= 1<<24 && whole <= math.MaxUint32 && whole%(1<<24) == n {
		return whole
	}
	return n
}

func checksumOK(h []byte) bool {
	var sum int64
	for i := 0; i < block; i++ {
		if i >= 148 && i < 156 {
			sum += 32
		} else {
			sum += int64(h[i])
		}
	}
	return sum == Octal(h[148:156])
}

// EntryPath is an entry's path as a clean relative one ("" is the top), or why it is refused.
func EntryPath(raw string) (string, string) {
	if strings.HasPrefix(raw, "/") {
		return "", "an absolute path"
	}
	var parts []string
	for _, p := range strings.Split(raw, "/") {
		if p == "" || p == "." {
			continue
		}
		if p == ".." {
			return "", `a path with ".." in it`
		}
		parts = append(parts, p)
	}
	return strings.Join(parts, "/"), ""
}

// ParsePax reads pax records ("<len> key=value\n").
func ParsePax(data []byte) map[string]string {
	out := map[string]string{}
	i := 0
	for i < len(data) {
		sp := bytes.IndexByte(data[i:], ' ')
		if sp < 0 {
			break
		}
		sp += i
		n, err := strconv.Atoi(string(data[i:sp]))
		if err != nil || n <= 0 || i+n > len(data) || sp+1 > i+n-1 {
			break
		}
		rec := string(data[sp+1 : i+n-1])
		if eq := strings.IndexByte(rec, '='); eq > 0 {
			out[rec[:eq]] = rec[eq+1:]
		}
		i += n
	}
	return out
}

// LinkWalk walks a relative link target from the folder its link is in, by its words: whether it climbs above the
// top, and every name it passes through on the way.
func LinkWalk(path, target string) (bool, []string) {
	at := strings.Split(path, "/")
	at = at[:len(at)-1]
	seen := map[string]bool{}
	var through []string
	add := func(s string) {
		if !seen[s] {
			seen[s] = true
			through = append(through, s)
		}
	}
	for i := 1; i <= len(at); i++ {
		add(strings.Join(at[:i], "/"))
	}
	var parts []string
	for _, p := range strings.Split(target, "/") {
		if p != "" && p != "." {
			parts = append(parts, p)
		}
	}
	for i, part := range parts {
		if part == ".." {
			if len(at) == 0 {
				return true, through
			}
			at = at[:len(at)-1]
		} else {
			at = append(at, part)
			if i < len(parts)-1 {
				add(strings.Join(at, "/"))
			}
		}
	}
	return false, through
}

// PickEntry is one entry as it was read.
type PickEntry struct {
	// Path is its clean path ("" is the top); its name as it came when Why says the path is refused
	Path string
	Why  string
	// Type is file, dir, symlink, hardlink, fifo or other (Kind is the header's own letter)
	Type  string
	Kind  byte
	Size  int64
	Mode  int64
	UID   int64
	GID   int64
	MTime int64
	Link  string
}

var pickTypes = map[byte]string{'0': "file", 0: "file", '7': "file", '5': "dir", '2': "symlink", '1': "hardlink", '6': "fifo"}

type meta struct {
	kind byte
	data []byte
	left int64
}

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
	zeros    int
	ended    bool
	want     bool
	cur      *PickEntry
	err      error
}

func isZero(b []byte) bool {
	for _, x := range b {
		if x != 0 {
			return false
		}
	}
	return true
}

// cutOf says whether a header's name field is only the start of the entry's long name, as tar writes it there: it is
// then no name of its own.
func cutOf(own, name string) bool { return len(own) >= 98 && strings.HasPrefix(name, own) }

func (r *Reader) header(h []byte) error {
	if isZero(h) {
		r.zeros++
		r.ended = r.zeros >= 2
		return nil
	}
	if r.zeros > 0 {
		return refusedf("an empty block inside the archive")
	}
	if !checksumOK(h) {
		return refusedf("a header is damaged (its checksum does not match)")
	}
	t := h[156]
	size := Octal(h[124:136])
	if ps, ok := r.pax["size"]; ok && js.Number(ps) != float64(size) {
		return refusedf("an entry gives two different sizes (its header and a pax record)")
	}
	if size < 0 {
		return refusedf("an entry has no size that can be read")
	}
	if t == 'g' {
		return refusedf("it has a global header, which is not restored")
	}
	if t == 'L' || t == 'K' || t == 'x' {
		if size > MetaMax {
			return refusedf("a header extension is too large")
		}
		r.meta = &meta{kind: t, left: size}
		r.pad = (block - size%block) % block
		return nil
	}
	posix := string(h[257:263]) == "ustar\x00"
	prefix := Str(h[345:500])
	_, paxPath := r.pax["path"]
	if !posix && prefix != "" && r.longName == nil && !paxPath {
		return refusedf("a header that could be read two ways")
	}
	own := Str(h[0:100])
	if posix && prefix != "" {
		own = prefix + "/" + own
	}
	name := own
	if r.longName != nil {
		name = *r.longName
	} else if p, ok := r.pax["path"]; ok {
		name = p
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
	kind := pickTypes[t]
	if kind == "" {
		kind = "other"
	}
	ownName := own != name && !cutOf(own, name)
	if kind == "file" && (strings.HasSuffix(name, "/") || (ownName && strings.HasSuffix(own, "/"))) {
		return refusedf(Shown(name) + ": a file whose name ends in a slash, which tar reads as a folder")
	}
	e := PickEntry{Path: name, Type: kind, Kind: t, Mode: max(0, Octal(h[100:108])) & 0o7777, UID: ownerID(h[108:116], h[265:297]), GID: ownerID(h[116:124], h[297:329]), MTime: mtime, Link: link}
	p, why := EntryPath(name)
	if why == "" {
		e.Path = p
		if ownName {
			_, why = EntryPath(own)
		}
	}
	e.Why = why
	r.left, r.pad = 0, 0
	if kind == "file" {
		e.Size, r.left = size, size
		r.pad = (block - size%block) % block
	}
	r.cur = &e
	want, err := r.OnEntry(e)
	if err != nil {
		return err
	}
	r.want = want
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

// Close checks the archive ended where it should.
func (r *Reader) Close() error {
	if r.err != nil {
		return r.err
	}
	if r.zeros < 1 {
		return refusedf("it ends before its end marker (cut short)")
	}
	if r.left > 0 || r.meta != nil {
		return refusedf("it ends inside an entry (cut short)")
	}
	return nil
}
