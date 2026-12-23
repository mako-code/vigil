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
	c := NewCheck(nil)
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
	// (its own top, ./, is none of them)
	if c.Entries != 8 || c.Bytes != 7 || c.Refusals != 0 {
		t.Fatalf("%d entries, %d bytes, %v", c.Entries, c.Bytes, c.Problems)
	}
}

// restored is what a full restore gives tar of a hostile archive: read back, and checked to hold nothing that could be
// written outside the volume, whatever order tar takes it in.
func restored(t *testing.T, entries []e) ([]got, []string) {
	t.Helper()
	var out bytes.Buffer
	p := NewRestore(&out)
	if _, err := p.Write(archive(entries, true)); err != nil {
		t.Fatal(err)
	}
	if err := p.Close(); err != nil {
		t.Fatal(err)
	}
	list := readAll(t, out.Bytes())
	links := map[string]bool{}
	for _, x := range list {
		if x.path != "" && (strings.HasPrefix(x.path, "/") || strings.Contains("/"+x.path+"/", "/../")) {
			t.Errorf("written outside: %+v", x)
		}
		for at := x.path; at != ""; at = at[:max(0, strings.LastIndexByte(at, '/'))] {
			if links[at] {
				t.Errorf("written through the link %s: %+v", at, x)
			}
		}
		if x.typ == "symlink" {
			links[x.path] = true
		}
	}
	return list, p.LeftOut
}

// Every hostile entry is left out by itself, named with why; what is beside it is restored.
func TestRefusals(t *testing.T) {
	cases := []struct {
		what    string
		entries []e
		why     string
	}{
		{"an absolute path", []e{{name: "/etc/cron.d/x", data: "x"}}, "absolute path"},
		{"a ../ path", []e{{name: "../../etc/passwd", data: "x"}}, `".."`},
		{"a ../ inside a path", []e{{name: "a/../../x", data: "x"}}, `".."`},
		{"a file through a link", []e{{name: "l", typ: '2', link: "/etc"}, {name: "l/x", data: "x"}}, "through a link"},
		{"a link where files are", []e{{name: "l/x", data: "x"}, {name: "l", typ: '2', link: "/etc"}}, "something else of that name"},
		{"a link replaced by a file", []e{{name: "l", typ: '2', link: "sub"}, {name: "l", data: "x"}}, "through a link"},
		{"a file where a folder is", []e{{name: "d/", typ: '5'}, {name: "d", data: "x"}}, "something else of that name"},
		{"a file in a file", []e{{name: "f", data: "x"}, {name: "f/x", data: "x"}}, "as a file"},
		{"a hard link out", []e{{name: "h", typ: '1', link: "../etc/shadow"}}, "outside the volume"},
		{"a hard link to an absolute path", []e{{name: "h", typ: '1', link: "/etc/shadow"}}, "outside the volume"},
		{"a hard link to nothing", []e{{name: "h", typ: '1', link: "not-here"}}, "not a file in the archive"},
		{"a hard link through a link", []e{{name: "l", typ: '2', link: "/etc"}, {name: "h", typ: '1', link: "l/shadow"}}, "not a file in the archive"},
		{"a device", []e{{name: "dev", typ: '3'}}, "device"},
		{"a pax path that leaves", []e{{name: "PaxHeader", typ: 'x', data: paxRec("path", "../escape")}, {name: "innocent", data: "x"}}, `".."`},
		{"a GNU long name that leaves", []e{{name: "././@LongLink", typ: 'L', data: "/abs/name\x00"}, {name: "innocent", data: "x"}}, "absolute"},
		{"a header name that leaves under a pax name that stays", []e{{name: "PaxHeader", typ: 'x', data: paxRec("path", "fine.txt")}, {name: "../evil", data: "x"}}, `".."`},
		{"a kind it does not know", []e{{name: "odd", typ: 'Z'}}, `("Z")`},
	}
	for _, c := range cases {
		entries := append(append([]e{{name: "before", data: "1"}}, c.entries...), e{name: "after", data: "2"})
		k, err := check(archive(entries, true))
		if err != nil || k.Refusals != 1 || !strings.Contains(k.Problems[0], c.why) {
			t.Errorf("%s: %v %v", c.what, err, k.Problems)
		}
		list, left := restored(t, entries)
		if len(left) != 1 || !strings.Contains(left[0], c.why) || list[0].path != "before" {
			t.Errorf("%s: restored %+v, left out %v", c.what, list, left)
		}
	}
	if _, err := check(archive([]e{{name: "g", typ: 'g', data: paxRec("comment", "x")}}, true)); err == nil || !strings.Contains(err.Error(), "global header") || !isRefused(err) {
		t.Errorf("a global header: %v", err)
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

// A link is restored as the link it was, wherever it points: written after everything else, nothing goes through it.
func TestLinksAreRestoredLast(t *testing.T) {
	list, left := restored(t, []e{
		{name: "web", typ: '2', link: "current/public"}, {name: "log", typ: '2', link: "/var/log/app.log"}, {name: "up", typ: '2', link: "../../x"},
		{name: "current", typ: '2', link: "releases/1"}, {name: "same", typ: '1', link: "log"},
		{name: "releases/", typ: '5'}, {name: "releases/1/", typ: '5', mode: 0o555}, {name: "releases/1/i.html", data: "page"},
	})
	var s []string
	for _, x := range list {
		s = append(s, x.path+">"+x.link)
	}
	if want := "releases> releases/1> releases/1/i.html> web>current/public log>/var/log/app.log up>../../x current>releases/1 same>/var/log/app.log releases/1> releases>"; strings.Join(s, " ") != want || len(left) != 0 {
		t.Fatalf("%s\nleft out %v", strings.Join(s, " "), left)
	}
	for target, leaves := range map[string]bool{"/etc": true, "../../etc": true, "../x": false, "../../x/../y": true, "a/../../..": true, ".": false} {
		if LeavesVolume("sub/l", target) != leaves {
			t.Errorf("sub/l -> %s", target)
		}
	}
}

// tar writes the start of a long name into the header too: wherever it is cut (at a slash, after a "..", inside a
// character), the entry is the one the long name says.
func TestALongNameIsNotJudgedByItsStart(t *testing.T) {
	for _, name := range []string{
		strings.Repeat("d", 97) + "/sub/x", strings.Repeat("d", 98) + "/sub/x", strings.Repeat("d", 99) + "/sub/x",
		strings.Repeat("d", 95) + "/..data", strings.Repeat("d", 96) + "/..data", strings.Repeat("d", 98) + "ü/x", strings.Repeat("d", 120) + "/\xfc.txt",
	} {
		for _, n := range []int{99, 100} {
			entries := []e{{name: "././@LongLink", typ: 'L', data: name + "\x00"}, {name: name[:n], data: "hi"}}
			list, left := restored(t, entries)
			if len(left) != 0 || len(list) != 1 || list[0].path != name || list[0].data != "hi" {
				t.Errorf("%q cut at %d: %+v, left out %v", name, n, list, left)
			}
		}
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
		c := NewCheck(func(x PickEntry, _ string) { seen = append(seen, x.Type+":"+x.Path) })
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
	c := NewCheck(func(x PickEntry, _ string) { seen = append(seen, x.Type+":"+x.Path) })
	if _, err := c.Write(fine); err != nil || c.Close() != nil || strings.Join(seen, ",") != "dir:a,file:a/b" {
		t.Fatalf("%v %v", err, seen)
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
	// what Pick writes passes the check
	if c, err := check(out.Bytes()); err != nil || c.Refusals != 0 {
		t.Fatalf("the picked archive does not pass: %v %v", err, c.Problems)
	}
	return readAll(t, out.Bytes()), p
}

func TestPick(t *testing.T) {
	at, _ := pick(t, []string{"app"}, "")
	var names []string
	for _, x := range at {
		names = append(names, x.path+":"+x.typ)
	}
	if strings.Join(names, ",") != "app:dir,app/a.env:file,app/hard:hardlink,app/cur:symlink" || at[1].data != "A=1\n" || at[1].mode != 0o640 {
		t.Fatalf("%v %+v", names, at)
	}
	under, p := pick(t, []string{"app", long}, "restored/x")
	if len(under) != 5 || under[0].path != "restored/x/app" || under[2].link != "restored/x/app/a.env" || under[4].link != "a.env" || under[3].path != "restored/x/"+long || under[3].data != "long name" || p.Files != 2 {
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
		c := NewCheck(func(PickEntry, string) {})
		_, _ = c.Write(b)
		_ = c.Close()
		p := NewRestore(io.Discard)
		_, _ = p.Write(b)
		_ = p.Close()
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

// Of a chosen folder, what cannot go into a volume in use is left out by itself.
func TestPickLeavesOutByEntry(t *testing.T) {
	var out bytes.Buffer
	p := NewPick(&out, []string{"app"}, "")
	if _, err := p.Write(archive([]e{{name: "bad", typ: '2', link: "/etc"}, {name: "app/data", data: "1"}, {name: "app/web", typ: '2', link: "cur/public"}, {name: "app/log", typ: '2', link: "/var/log"}, {name: "app/a\nb", data: "x"}, {name: "app/dev", typ: '4'}}, true)); err != nil {
		t.Fatal(err)
	}
	if err := p.Close(); err != nil {
		t.Fatal(err)
	}
	list := readAll(t, out.Bytes())
	if len(list) != 2 || list[0].path != "app/data" || list[1].path != "app/web" || strings.Join(p.LeftOut, "|") != "app/log: a link to /var/log, outside the volume|app/a?b: a line break in its name|app/dev: a device file (devices are not restored)" {
		t.Fatalf("%+v %v", list, p.LeftOut)
	}
}

// isRefused says whether an error is an archive's refusal.
func isRefused(err error) bool {
	var r *Refused
	return errors.As(err, &r)
}

// A chosen hard link comes back with its contents, wherever the archive has them, and the folders above what was chosen
// as the archive has them where the volume lacks them.
func TestPickLooksFirst(t *testing.T) {
	src := archive([]e{{name: "./", typ: '5', mode: 0o755}, {name: "a", data: "contents"}, {name: "app/", typ: '5', mode: 0o700}, {name: "app/b", typ: '1', link: "a"}, {name: "app/up/", typ: '5', mode: 0o750}, {name: "app/up/c", typ: '1', link: "a"}, {name: "app/up/f", data: "f"}, {name: "d", typ: '1', link: "app/b"}}, true)
	run := func(picks []string, into string, missing ...string) string {
		t.Helper()
		l := NewLook(picks, into)
		c := NewCheck(l.Entry)
		if _, err := c.Write(src); err != nil {
			t.Fatal(err)
		}
		var out bytes.Buffer
		p := l.Pick(&out, missing)
		if _, err := p.Write(src); err != nil {
			t.Fatal(err)
		}
		if err := p.Close(); err != nil {
			t.Fatal(err)
		}
		if len(p.LeftOut) > 0 || p.Bytes != l.Bytes || p.Files+p.Links+p.Dirs < len(l.Entries) {
			t.Errorf("%v: %v, %d of %d bytes", picks, p.LeftOut, p.Bytes, l.Bytes)
		}
		var said []string
		for _, x := range readAll(t, out.Bytes()) {
			s := fmt.Sprintf("%s %s %o", x.path, x.typ, x.mode)
			if x.typ == "hardlink" {
				s += " " + x.link
			}
			said = append(said, s+" "+x.data)
		}
		return strings.Join(said, "|")
	}
	for _, c := range []struct {
		picks   []string
		into    string
		missing []string
		want    string
	}{
		{[]string{"app/b"}, "", nil, "app/b file 644 contents"},
		{[]string{"app/b", "app/up/c"}, "", nil, "app/b file 644 contents|app/up/c hardlink 644 app/b "},
		{[]string{"a", "d"}, "", nil, "a file 644 contents|d hardlink 644 a "},
		{[]string{"app/up/f"}, "", []string{"app", "app/up"}, "app dir 700 |app/up dir 750 |app/up/f file 644 f"},
		{[]string{"app/up/f"}, "", []string{"app/up"}, "app/up dir 750 |app/up/f file 644 f"},
		{[]string{"app/up/f"}, "new", []string{"new", "new/app", "new/app/up"}, "new/app dir 700 |new/app/up dir 750 |new/app/up/f file 644 f"},
		{[]string{"app/up/c"}, "", []string{"app", "app/up"}, "app dir 700 |app/up dir 750 |app/up/c file 644 contents"},
		{[]string{"app"}, "", []string{"app", "app/up"}, "app/b file 644 contents|app dir 700 |app/up dir 750 |app/up/c hardlink 644 app/b |app/up/f file 644 f"},
	} {
		if got := run(c.picks, c.into, c.missing...); got != c.want {
			t.Errorf("%v into %q:\n%s\nnot\n%s", c.picks, c.into, got, c.want)
		}
	}
}

// busybox's tar cuts a large owner to eight octal digits and leaves the whole number where a name would be.
func TestLargeOwners(t *testing.T) {
	for _, c := range []struct {
		id, name string
		want     int64
	}{
		{"72741000", "200000000", 200000000},
		{"77777777", "4294967295", 4294967295},
		{"0001747\x00", "999", 999},
		{"0000000\x00", "root", 0},
		{"0000000\x00", "33554432", 33554432},
		{"0001747\x00", "200000000", 999},
		{"0000001\x00", "99999999999999999999", 1},
	} {
		if got := ownerID([]byte(c.id), []byte(c.name)); got != c.want {
			t.Errorf("%q %q: %d", c.id, c.name, got)
		}
	}
}
