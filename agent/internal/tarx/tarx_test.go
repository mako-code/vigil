package tarx

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"regexp"
	"strings"
	"testing"
)

type e struct {
	name string
	typ  byte
	data string
	link string
	mode int64
	size int64 // a size other than the data's (-1: the data's)
}

func header(x e) []byte {
	h := make([]byte, block)
	copy(h[0:100], x.name)
	mode := x.mode
	if mode == 0 {
		mode = 0o644
	}
	copy(h[100:], fmt.Sprintf("%07o\x00", mode))
	copy(h[108:], "0000000\x00")
	copy(h[116:], "0000000\x00")
	size := int64(len(x.data))
	if x.size > 0 {
		size = x.size
	}
	copy(h[124:], fmt.Sprintf("%011o\x00", size))
	copy(h[136:], fmt.Sprintf("%011o\x00", 1700000000))
	copy(h[148:156], "        ")
	t := x.typ
	if t == 0 && x.name != "" {
		t = '0'
	}
	if x.typ == 1 { // the NUL type, written as such
		t = 0
	}
	h[156] = t
	copy(h[157:257], x.link)
	copy(h[257:], "ustar\x0000")
	sum := 0
	for _, c := range h {
		sum += int(c)
	}
	copy(h[148:], fmt.Sprintf("%06o\x00 ", sum))
	return h
}

func pad(b []byte) []byte { return append(b, make([]byte, (block-len(b)%block)%block)...) }

func archive(entries []e, end bool) []byte {
	var out []byte
	for _, x := range entries {
		out = append(out, header(x)...)
		out = append(out, pad([]byte(x.data))...)
	}
	if end {
		out = append(out, make([]byte, 1024)...)
	}
	return out
}

func paxRec(kv ...string) string {
	var b strings.Builder
	for i := 0; i+1 < len(kv); i += 2 {
		body := " " + kv[i] + "=" + kv[i+1] + "\n"
		n := len(body) + 2
		for len(fmt.Sprintf("%d%s", n, body)) != n {
			n = len(fmt.Sprintf("%d%s", n, body))
		}
		b.WriteString(fmt.Sprintf("%d%s", n, body))
	}
	return b.String()
}

func check(b []byte) (*Check, error) {
	c := NewCheck(true, nil)
	// in odd pieces, as a stream brings them
	for at := 0; at < len(b); at += 333 {
		if _, err := c.Write(b[at:min(at+333, len(b))]); err != nil {
			return c, err
		}
	}
	return c, c.Close()
}

func TestPassesAGoodArchive(t *testing.T) {
	long := "deep/" + strings.Repeat("a", 120) + "/file ü.txt"
	c, err := check(archive([]e{
		{name: "./", typ: '5'},
		{name: "./sub/", typ: '5'},
		{name: "./sub/empty/", typ: '5'},
		{name: "./sub/a file ü.txt", data: "hello\n", mode: 0o640},
		{name: "./sub/link", typ: '2', link: "a file ü.txt"},
		{name: "./up", typ: '2', link: "sub/../sub/empty"},
		{name: "./hard", typ: '1' + 0, link: "./sub/a file ü.txt"},
		{name: "./fifo", typ: '6'},
		{name: "PaxHeader", typ: 'x', data: paxRec("path", long)},
		{name: "placeholder", data: "x"},
	}, true))
	if err != nil {
		t.Fatal(err)
	}
	if c.Entries != 9 || c.Bytes != 7 {
		t.Fatalf("%d entries, %d bytes", c.Entries, c.Bytes)
	}
}

func TestRefusals(t *testing.T) {
	cases := []struct {
		what    string
		entries []e
		why     string
	}{
		{"an absolute path", []e{{name: "/etc/cron.d/x", data: "x"}}, "absolute path"},
		{"a ../ path", []e{{name: "../../etc/passwd", data: "x"}}, `".."`},
		{"a ../ inside a path", []e{{name: "a/../../x", data: "x"}}, `".."`},
		{"a link to an absolute path", []e{{name: "l", typ: '2', link: "/etc"}}, "outside the volume"},
		{"a link that climbs out", []e{{name: "sub/l", typ: '2', link: "../../etc"}}, "outside the volume"},
		{"a file through a link", []e{{name: "l", typ: '2', link: "sub"}, {name: "l/x", data: "x"}}, "through a link"},
		{"a link replaced by a file", []e{{name: "l", typ: '2', link: "sub"}, {name: "l", data: "x"}}, "through a link"},
		{"a hard link out", []e{{name: "h", typ: '1', link: "../etc/shadow"}}, "outside the volume"},
		{"a hard link to nothing", []e{{name: "h", typ: '1', link: "not-here"}}, "not a file in the archive"},
		{"a device", []e{{name: "dev", typ: '3'}}, "device"},
		{"a pax path that leaves", []e{{name: "PaxHeader", typ: 'x', data: paxRec("path", "../escape")}, {name: "innocent", data: "x"}}, `".."`},
		{"a GNU long name that leaves", []e{{name: "././@LongLink", typ: 'L', data: "/abs/name\x00"}, {name: "innocent", data: "x"}}, "absolute"},
		{"a header name that leaves under a pax name that stays", []e{{name: "PaxHeader", typ: 'x', data: paxRec("path", "fine.txt")}, {name: "../evil", data: "x"}}, `".."`},
		{"a header link that leaves under a pax link that stays", []e{{name: "PaxHeader", typ: 'x', data: paxRec("linkpath", "fine")}, {name: "l", typ: '2', link: "/etc"}}, "outside the volume"},
		{"a global header", []e{{name: "g", typ: 'g', data: paxRec("comment", "x")}}, "global header"},
		{"a kind it does not know", []e{{name: "odd", typ: 'Z'}}, `("Z")`},
	}
	for _, c := range cases {
		_, err := check(archive(c.entries, true))
		if err == nil || !strings.Contains(err.Error(), c.why) || !isRefused(err) {
			t.Errorf("%s: %v", c.what, err)
		}
	}
	bad := archive([]e{{name: "a", data: "x"}}, true)
	bad[0]++
	if _, err := check(bad); err == nil || !strings.Contains(err.Error(), "checksum") {
		t.Errorf("damaged: %v", err)
	}
	if _, err := check(archive([]e{{name: "a", data: strings.Repeat("x", 2000)}}, true)[:1024]); err == nil || !strings.Contains(err.Error(), "cut short") {
		t.Errorf("cut short: %v", err)
	}
	if _, err := check(archive([]e{{name: "a", data: "x"}}, false)); err == nil || !strings.Contains(err.Error(), "before its end marker") {
		t.Errorf("no end: %v", err)
	}
}

// busybox reads the header's size and ignores a pax size: two sizes are refused.
func TestPaxSizeMustAgree(t *testing.T) {
	hidden := header(e{name: "up", typ: '2', link: "/"})
	tar := append(append([]byte{}, header(e{name: "PaxHeader", typ: 'x', data: paxRec("size", fmt.Sprint(len(hidden)))})...), pad([]byte(paxRec("size", fmt.Sprint(len(hidden)))))...)
	tar = append(tar, header(e{name: "cover"})...)
	tar = append(tar, hidden...)
	tar = append(tar, make([]byte, 1024)...)
	if _, err := check(tar); err == nil || !strings.Contains(err.Error(), "two different sizes") {
		t.Fatalf("%v", err)
	}
	ok := archive([]e{{name: "PaxHeader", typ: 'x', data: paxRec("size", "6")}, {name: "f", data: "sr14a\n"}}, true)
	if _, err := check(ok); err != nil {
		t.Fatal(err)
	}
}

// a link through another link is refused, in either order.
func TestLinkThroughLink(t *testing.T) {
	if climbs, _ := LinkWalk("l2", "l1/.."); climbs {
		t.Fatal("by its words l1/.. stays at the top")
	}
	l1, l2 := e{name: "l1", typ: '2', link: "."}, e{name: "l2", typ: '2', link: "l1/.."}
	if _, err := check(archive([]e{l1, l2}, true)); err == nil || !strings.Contains(err.Error(), "l2: a link to l1/.., which goes through the link l1") {
		t.Errorf("l1 then l2: %v", err)
	}
	if _, err := check(archive([]e{l2, l1}, true)); err == nil || !strings.Contains(err.Error(), "l1: a link at a name an earlier link’s target goes through") {
		t.Errorf("l2 then l1: %v", err)
	}
	fine := archive([]e{{name: "d/", typ: '5', mode: 0o755}, {name: "d/e/", typ: '5', mode: 0o755}, {name: "d/e/up", typ: '2', link: "../f"}, {name: "top", typ: '2', link: "d/e"}}, true)
	if c, err := check(fine); err != nil || c.Entries != 4 {
		t.Fatalf("%v", err)
	}
}

// a FILE entry whose name ends in a slash is read by tar as a folder, and its data as headers this check
// would skip unread: refused, whatever else the archive holds.
func TestFileNamedLikeAFolder(t *testing.T) {
	hidden := header(e{name: "out", typ: '2', link: "/etc"})
	for _, typ := range []byte{'0', 1} {
		tar := append(header(e{name: "a/", typ: typ, size: int64(len(hidden))}), hidden...)
		tar = append(tar, make([]byte, 1024)...)
		seen := []string{}
		c := NewCheck(true, func(x Entry) { seen = append(seen, x.Type+":"+x.Path) })
		_, err := c.Write(tar)
		if err == nil {
			err = c.Close()
		}
		if err == nil || !strings.Contains(err.Error(), "a file whose name ends in a slash") {
			t.Errorf("type %q: %v (saw %v)", typ, err, seen)
		}
	}
	fine := append(header(e{name: "a/", typ: '5'}), header(e{name: "a/b", data: "hey"})...)
	fine = append(append(fine, pad([]byte("hey"))...), make([]byte, 1024)...)
	seen := []string{}
	c := NewCheck(true, func(x Entry) { seen = append(seen, x.Type+":"+x.Path) })
	if _, err := c.Write(fine); err != nil || c.Close() != nil || strings.Join(seen, ",") != "dir:a,file:a/b" {
		t.Fatalf("%v %v", err, seen)
	}
}

// A backup's check (not strict) keeps the refusals and passes the bytes on.
func TestLenientKeepsProblems(t *testing.T) {
	c := NewCheck(false, nil)
	if _, err := c.Write(archive([]e{{name: "dev", typ: '3'}, {name: "l", typ: '2', link: "/x"}, {name: "ok", data: "1"}}, true)); err != nil {
		t.Fatal(err)
	}
	if err := c.Close(); err != nil || c.Refusals != 2 || len(c.Problems) != 2 {
		t.Fatalf("%v %d %v", err, c.Refusals, c.Problems)
	}
}

// ---------------------------------------------------------------- picking entries

type got struct {
	path, typ, link, data string
	mode                  int64
}

func readAll(t *testing.T, b []byte) []got {
	var out []got
	var cur *got
	r := &Reader{
		OnEntry: func(x PickEntry) (bool, error) {
			out = append(out, got{path: x.Path, typ: x.Type, link: x.Link, mode: x.Mode})
			cur = &out[len(out)-1]
			return x.Type == "file", nil
		},
		OnData: func(d []byte) error { cur.data += string(d); return nil },
	}
	if _, err := r.Write(b); err != nil {
		t.Fatal(err)
	}
	return out
}

var long = "deep/" + strings.Repeat("n", 130) + "/name.txt"

func source() []byte {
	return archive([]e{
		{name: "app/", typ: '5', mode: 0o755},
		{name: "app/a.env", data: "A=1\n", mode: 0o640},
		{name: "app/cur", typ: '2', link: "a.env"},
		{name: "app/hard", typ: '1', link: "app/a.env"},
		{name: "apples.txt", data: "no"},
		{name: "././@LongLink", typ: 'L', data: long + "\x00"},
		{name: "placeholder", data: "long name"},
	}, true)
}

func pick(t *testing.T, picks []string, into string) ([]got, *Pick) {
	var out bytes.Buffer
	p := NewPick(&out, picks, into)
	src := source()
	for at := 0; at < len(src); at += 100 {
		if _, err := p.Write(src[at:min(at+100, len(src))]); err != nil {
			t.Fatal(err)
		}
	}
	if err := p.Close(); err != nil {
		t.Fatal(err)
	}
	// what Pick writes passes the strict check
	if _, err := check(out.Bytes()); err != nil {
		t.Fatalf("the picked archive does not pass: %v", err)
	}
	return readAll(t, out.Bytes()), p
}

func TestPick(t *testing.T) {
	at, _ := pick(t, []string{"app"}, "")
	var names []string
	for _, x := range at {
		names = append(names, x.path+":"+x.typ)
	}
	if strings.Join(names, ",") != "app:dir,app/a.env:file,app/cur:symlink,app/hard:hardlink" || at[1].data != "A=1\n" || at[1].mode != 0o640 {
		t.Fatalf("%v %+v", names, at)
	}
	under, p := pick(t, []string{"app", long}, "restored/x")
	if len(under) != 5 || under[0].path != "restored/x/app" || under[3].link != "restored/x/app/a.env" || under[2].link != "a.env" || under[4].path != "restored/x/"+long || under[4].data != "long name" || p.Files != 2 {
		t.Fatalf("%+v", under)
	}
	left, lp := pick(t, []string{"app/hard", "app/cur"}, "")
	if len(left) != 1 || left[0].path != "app/cur" || !regexp.MustCompile(`hard link to app/a.env, which was not chosen`).MatchString(lp.LeftOut[0]) {
		t.Fatalf("%+v %v", left, lp.LeftOut)
	}
}

// a long-name extension larger than the check takes is refused, not gathered.
func TestReaderRefusesHugeMeta(t *testing.T) {
	h := header(e{name: "././@LongLink", typ: 'L', size: MetaMax + 1})
	r := &Reader{OnEntry: func(PickEntry) (bool, error) { return false, nil }}
	if _, err := r.Write(h); err == nil || !strings.Contains(err.Error(), "too large") {
		t.Fatalf("%v", err)
	}
}

func FuzzCheck(f *testing.F) {
	f.Add(source())
	f.Add(archive([]e{{name: "PaxHeader", typ: 'x', data: paxRec("path", "x", "size", "1")}, {name: "a/", typ: '0', data: "y"}}, true))
	f.Fuzz(func(t *testing.T, b []byte) {
		c := NewCheck(false, func(Entry) {})
		_, _ = c.Write(b)
		_ = c.Close()
		s := NewCheck(true, nil)
		_, _ = s.Write(b)
		_ = s.Close()
	})
}

func FuzzPick(f *testing.F) {
	f.Add(source(), "app")
	f.Fuzz(func(t *testing.T, b []byte, choose string) {
		p := NewPick(io.Discard, []string{choose}, "into")
		_, _ = p.Write(b)
		_ = p.Close()
	})
}

// isRefused says whether an error is an archive's refusal.
func isRefused(err error) bool {
	var r *Refused
	return errors.As(err, &r)
}
