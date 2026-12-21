// Package tarx reads tar archives' headers as they stream by (ustar, GNU long names, pax) to decide whether a restore
// may extract one into a volume, and picks single entries out of one. Nothing is extracted here. An archive is refused
// when any entry has an absolute path or a `..` part; would be written through a link an earlier entry made; is a
// symbolic link pointing outside the volume, one whose target passes through another link, or one made at a name an
// earlier link's target passes through; gives a pax `size` other than its header's; is a
// hard link to anything but a file an earlier entry made; is a file whose name ends in a slash (tar reads
// that as a folder and the entry's data as headers); is a device file or a type this does not know; and when a header's
// checksum is wrong or the archive ends early.
package tarx

import (
	"bytes"

	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/mako-code/vigil/agent/internal/js"
)

const block = 512

// MetaMax is the largest header extension (long name, pax records) held.
const MetaMax = 1024 * 1024

// Entry is one entry as a check sees it.
type Entry struct {
	Path string
	Type string
	Size int64
	Link string
}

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

// Str is a NUL-ended text field.
func Str(b []byte) string {
	if i := bytes.IndexByte(b, 0); i >= 0 {
		b = b[:i]
	}
	return toUTF8(b)
}

func toUTF8(b []byte) string {
	if utf8.Valid(b) {
		return string(b)
	}
	return strings.ToValidUTF8(string(b), "�")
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
		rec := toUTF8(data[sp+1 : i+n-1])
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

var kinds = map[byte]string{'0': "file", 0: "file", '7': "file", '5': "dir", '2': "symlink", '1': "hardlink", '6': "fifo"}

type meta struct {
	kind byte
	data []byte
	left int64
}

// Check checks every header as the archive passes (Write takes it in any pieces). Strict fails at the first
// refusal; otherwise refusals are kept (the first 20) and the bytes go on.
type Check struct {
	Strict   bool
	Entries  int
	Bytes    int64
	Problems []string
	Refusals int
	OnEntry  func(Entry)

	buf      []byte
	skip     int64
	pad      int64
	meta     *meta
	longName *string
	longLink *string
	pax      map[string]string
	zeros    int
	ended    bool
	links    map[string]bool
	through  map[string]bool
	files    map[string]bool
	err      error
}

// NewCheck is a check (strict or not).
func NewCheck(strict bool, onEntry func(Entry)) *Check {
	return &Check{Strict: strict, OnEntry: onEntry, pax: map[string]string{}, links: map[string]bool{}, through: map[string]bool{}, files: map[string]bool{}}
}

func (c *Check) refuse(path, why string) error {
	c.Refusals++
	if path == "" {
		path = "(the top)"
	}
	line := path + ": " + why
	if c.Strict {
		return refusedf(line)
	}
	if len(c.Problems) < 20 {
		c.Problems = append(c.Problems, line)
	}
	return nil
}

func isZero(b []byte) bool {
	for _, x := range b {
		if x != 0 {
			return false
		}
	}
	return true
}

func (c *Check) header(h []byte) error {
	if isZero(h) {
		c.zeros++
		if c.zeros >= 2 {
			c.ended = true
		}
		return nil
	}
	if c.zeros > 0 {
		if err := c.refuse("", "an empty block inside the archive"); err != nil {
			return err
		}
	}
	if !checksumOK(h) {
		return refusedf("a header is damaged (its checksum does not match)")
	}
	t := h[156]
	size := Octal(h[124:136])
	if ps, ok := c.pax["size"]; ok && js.Number(ps) != float64(size) {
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
		c.meta = &meta{kind: t, left: size}
		c.pad = (block - size%block) % block
		return nil
	}
	posix := string(h[257:263]) == "ustar\x00"
	prefixRaw := Str(h[345:500])
	_, paxPath := c.pax["path"]
	if !posix && prefixRaw != "" && c.longName == nil && !paxPath {
		return refusedf("a header that could be read two ways")
	}
	own := Str(h[0:100])
	if posix && prefixRaw != "" {
		own = prefixRaw + "/" + own
	}
	ownLink := Str(h[157:257])
	name := own
	if c.longName != nil {
		name = *c.longName
	} else if p, ok := c.pax["path"]; ok {
		name = p
	}
	linkRaw := ownLink
	if c.longLink != nil {
		linkRaw = *c.longLink
	} else if p, ok := c.pax["linkpath"]; ok {
		linkRaw = p
	}
	c.longName, c.longLink = nil, nil
	c.pax = map[string]string{}
	c.Entries++
	isFile := t == '0' || t == 0 || t == '7'
	if isFile && (strings.HasSuffix(own, "/") || strings.HasSuffix(name, "/")) {
		n := name
		if n == "" {
			n = own
		}
		return refusedf(n + ": a file whose name ends in a slash, which tar reads as a folder")
	}
	c.skip = 0
	if isFile {
		c.skip = size
	}
	c.pad = 0
	if c.skip > 0 {
		c.pad = (block - size%block) % block
	}
	c.Bytes += c.skip
	if own != name {
		if _, why := EntryPath(own); why != "" {
			return c.refuse(own, why)
		}
	}
	p, why := EntryPath(name)
	if c.OnEntry != nil && why == "" && p != "" {
		if kind := kinds[t]; kind != "" {
			e := Entry{Path: p, Type: kind}
			if kind == "file" {
				e.Size = size
			}
			if linkRaw != "" && (kind == "symlink" || kind == "hardlink") {
				e.Link = linkRaw
			}
			c.OnEntry(e)
		}
	}
	if why != "" {
		return c.refuse(name, why)
	}
	parts := strings.Split(p, "/")
	for i := 1; i <= len(parts); i++ {
		if c.links[strings.Join(parts[:i], "/")] {
			return c.refuse(p, "it would be written through a link")
		}
	}
	switch t {
	case '0', 0, '7':
		if p == "" {
			return c.refuse(p, "a file at the top")
		}
		c.files[p] = true
		return nil
	case '5':
		return nil
	case '6':
		if p == "" {
			return c.refuse(p, "a pipe at the top")
		}
		return nil
	case '2':
		if p == "" {
			return c.refuse(p, "a link at the top")
		}
		if linkRaw == "" {
			return c.refuse(p, "a link to nothing")
		}
		if c.through[p] {
			return c.refuse(p, "a link at a name an earlier link’s target goes through")
		}
		targets := []string{linkRaw}
		if ownLink != linkRaw && ownLink != "" {
			targets = []string{ownLink, linkRaw}
		}
		var walks []string
		for _, target := range targets {
			climbs, through := LinkWalk(p, target)
			if strings.HasPrefix(target, "/") || climbs {
				return c.refuse(p, "a link to "+target+", outside the volume")
			}
			for _, n := range through {
				if c.links[n] {
					return c.refuse(p, "a link to "+target+", which goes through the link "+n)
				}
			}
			walks = append(walks, through...)
		}
		for _, n := range walks {
			c.through[n] = true
		}
		c.links[p] = true
		return nil
	case '1':
		to, why := EntryPath(linkRaw)
		if why != "" || to == "" {
			return c.refuse(p, "a hard link to "+linkRaw+", outside the volume")
		}
		if !c.files[to] {
			return c.refuse(p, "a hard link to "+linkRaw+", which is not a file in the archive")
		}
		c.files[p] = true
		return nil
	case '3', '4':
		return c.refuse(p, "a device file (devices are not restored)")
	}
	qb, _ := js.Marshal(string(rune(t)))
	q := string(qb)
	return c.refuse(p, "an entry of a kind this does not restore ("+q+")")
}

func (c *Check) consume() error {
	for {
		if c.meta != nil {
			if c.meta.left > 0 {
				if len(c.buf) == 0 {
					return nil
				}
				n := min(c.meta.left, int64(len(c.buf)))
				c.meta.data = append(c.meta.data, c.buf[:n]...)
				c.buf = c.buf[n:]
				c.meta.left -= n
				continue
			}
			switch c.meta.kind {
			case 'L':
				s := Str(c.meta.data)
				c.longName = &s
			case 'K':
				s := Str(c.meta.data)
				c.longLink = &s
			case 'x':
				for k, v := range ParsePax(c.meta.data) {
					c.pax[k] = v
				}
			}
			c.meta = nil
			continue
		}
		if c.skip > 0 {
			n := min(c.skip, int64(len(c.buf)))
			c.buf = c.buf[n:]
			c.skip -= n
			if c.skip > 0 {
				return nil
			}
			continue
		}
		if c.pad > 0 {
			n := min(c.pad, int64(len(c.buf)))
			c.buf = c.buf[n:]
			c.pad -= n
			if c.pad > 0 {
				return nil
			}
			continue
		}
		if c.ended {
			c.buf = nil
			return nil
		}
		if len(c.buf) < block {
			return nil
		}
		h := make([]byte, block)
		copy(h, c.buf[:block])
		c.buf = c.buf[block:]
		if err := c.header(h); err != nil {
			return err
		}
	}
}

// Write takes the next bytes of the archive.
func (c *Check) Write(p []byte) (int, error) {
	if c.err != nil {
		return 0, c.err
	}
	c.buf = append(c.buf, p...)
	if err := c.consume(); err != nil {
		c.err = err
		return 0, err
	}
	if cap(c.buf) > 4*1024*1024 && len(c.buf) < 1024*1024 {
		c.buf = append([]byte(nil), c.buf...)
	}
	return len(p), nil
}

// Close checks the archive ended where it should.
func (c *Check) Close() error {
	if c.err != nil {
		return c.err
	}
	if !c.ended && c.zeros < 1 {
		return refusedf("it ends before its end marker (cut short)")
	}
	if c.skip > 0 || c.meta != nil {
		return refusedf("it ends inside an entry (cut short)")
	}
	return nil
}
