package dockerx

import (
	"encoding/binary"
	"strings"
	"testing"
	"time"
)

func frame(stream byte, s string) []byte {
	b := make([]byte, 8, 8+len(s))
	b[0] = stream
	binary.BigEndian.PutUint32(b[4:], uint32(len(s)))
	return append(b, s...)
}

func TestDemux(t *testing.T) {
	buf := append(frame(1, "2026-11-25T10:00:00.5Z hel"), frame(1, "2026-11-25T10:00:01.5Z lo\nworld\r\n")...)
	buf = append(buf, frame(2, "oops ü\n")...)
	l := Demux(buf, false, true)
	if len(l) != 3 || l[0].Text != "hello" || *l[0].TS != time.Date(2026, 11, 25, 10, 0, 0, 5e8, time.UTC).UnixMilli() || l[1].Text != "world" || l[1].TS != nil || l[2].Stream != "stderr" || l[2].Text != "oops ü" {
		t.Fatalf("%+v", l)
	}
	if l := Demux([]byte("a\nb\n"), true, true); len(l) != 2 || l[1].Text != "b" {
		t.Fatalf("tty: %+v", l)
	}
	// a frame cut short is taken as far as it goes; what is not a whole frame waits for a follower
	cut := frame(1, "partial line\n")[:12]
	if l := Demux(cut, false, false); len(l) != 1 || l[0].Text != "part" {
		t.Fatalf("%+v", l)
	}
}

func TestComputeStats(t *testing.T) {
	var s RawStats
	s.CPU.Usage.Total, s.PreCPU.Usage.Total = 2e9, 1e9
	sys, pre, online := 20e9, 10e9, 4.0
	s.CPU.System, s.PreCPU.System, s.CPU.Online = &sys, &pre, &online
	s.Memory.Usage, s.Memory.Limit, s.Memory.Stats = 300*1048576, 1024*1048576, map[string]float64{"inactive_file": 100 * 1048576}
	x := ComputeStats("idX", "n", s, time.Now())
	if x.CPUPerc != 40 || x.MemUsedMB != 200 || x.MemPerc < 19.5 || x.NetRxBps != 0 {
		t.Fatalf("%+v", x)
	}
	if r, tag := RepoTag("ghcr.io/a/b:1.2"); r != "ghcr.io/a/b" || tag != "1.2" {
		t.Fatal(r, tag)
	}
	if r, tag := RepoTag("localhost:5000/x"); r != "localhost:5000/x" || tag != "latest" {
		t.Fatal(r, tag)
	}
	if r, tag := RepoTag("x@sha256:ab"); r != "x" || tag != "sha256:ab" {
		t.Fatal(r, tag)
	}
	if a := AuthOf(&RegistryAuth{Username: "u", Token: "t"}); a.ServerAddress != "https://index.docker.io/v1/" || AuthOf(&RegistryAuth{}) != nil {
		t.Fatal("auth")
	}
	if !strings.Contains((&EngineError{Status: 404, What: "no such container", Message: "No such container: x"}).Error(), "(HTTP code 404) no such container - No such container: x") {
		t.Fatal("words")
	}
}

// Lines come out exactly as they were written, however Docker cuts them: in messages of 16 KB, in frames, in reads of any
// size; and a line that starts with a time of its own keeps it.
func TestLogLinesAreExact(t *testing.T) {
	const at = "2026-11-25T10:00:00.123456789Z "
	want := []string{strings.Repeat("ä", 20_000), "2026-01-01T00:00:00.000Z my own", "", "   indented", "x" + strings.Repeat("y", messageMax-1), "last, with no end"}
	docker := func(stamps, tty bool) []byte {
		var out []byte
		for i, l := range want {
			if i < len(want)-1 {
				l += map[bool]string{true: "\r\n", false: "\n"}[tty]
			}
			for l != "" {
				n := min(len(l), messageMax)
				m := l[:n]
				if stamps {
					m = at + m
				}
				if l = l[n:]; tty {
					out = append(out, m...)
				} else {
					out = append(out, frame(1, m)...)
				}
			}
		}
		return out
	}
	for _, tty := range []bool{false, true} {
		for _, stamps := range []bool{false, true} {
			src := docker(stamps, tty)
			for _, step := range []int{1, 7, 4096, len(src)} {
				var got []LogLine
				r := NewLogReader(tty, stamps, 0, func(l LogLine) { got = append(got, l) })
				for i := 0; i < len(src); i += step {
					_, _ = r.Write(src[i:min(i+step, len(src))])
				}
				r.End()
				if len(got) != len(want) {
					t.Fatalf("tty %v stamps %v step %d: %d lines", tty, stamps, step, len(got))
				}
				for i, l := range got {
					if l.Text != want[i] || (l.TS != nil) != stamps {
						t.Fatalf("tty %v stamps %v step %d line %d: %d bytes of %d, ts %v", tty, stamps, step, i, len(l.Text), len(want[i]), l.TS)
					}
				}
			}
		}
	}
	// followed, a line longer than an event may be goes on in pieces, none of it lost
	var pieces strings.Builder
	n := 0
	r := NewLogReader(false, false, 1000, func(l LogLine) { n++; pieces.WriteString(l.Text) })
	_, _ = r.Write(frame(1, strings.Repeat("ä", 2000)+"\n"))
	if n < 4 || pieces.String() != strings.Repeat("ä", 2000) {
		t.Fatalf("%d pieces, %d bytes", n, pieces.Len())
	}
}

// Docker reads the login in base64's alphabet for URLs only.
func TestRegistryLoginHeader(t *testing.T) {
	h := AuthOf(&RegistryAuth{Domain: "r.example", Username: "u", Token: "a~~~???b~?~?~?x"}).Header()
	if strings.ContainsAny(h, "+/") || !strings.ContainsAny(h, "-_") {
		t.Fatal(h)
	}
}

func FuzzDemux(f *testing.F) {
	f.Add(append(frame(1, "a\n"), frame(2, "b")...), false, true)
	f.Add([]byte{1, 0, 0, 0, 0xff, 0xff, 0xff, 0xff, 'x'}, false, false)
	f.Fuzz(func(t *testing.T, b []byte, tty, stamps bool) { _ = Demux(b, tty, stamps) })
}
