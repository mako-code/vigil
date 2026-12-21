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
	buf := append(frame(1, "2026-11-25T10:00:00.5Z hel"), frame(1, "lo\nworld\r\n")...)
	buf = append(buf, frame(2, "oops ü\n")...)
	l := Demux(buf, false)
	if len(l) != 3 || l[0].Text != "hello" || *l[0].TS != time.Date(2026, 11, 25, 10, 0, 0, 5e8, time.UTC).UnixMilli() || l[1].Text != "world" || l[1].TS != nil || l[2].Stream != "stderr" || l[2].Text != "oops ü" {
		t.Fatalf("%+v", l)
	}
	if l := Demux([]byte("a\nb\n"), true); len(l) != 2 || l[1].Text != "b" {
		t.Fatalf("tty: %+v", l)
	}
	// a frame cut short is taken as far as it goes; what is not a whole frame waits for a follower
	cut := frame(1, "partial line\n")[:12]
	if l := Demux(cut, false); len(l) != 1 || l[0].Text != "part" {
		t.Fatalf("%+v", l)
	}
	if FrameEnd(append(frame(1, "x\n"), cut...)) != 10 {
		t.Fatal("frame end")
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

func FuzzDemux(f *testing.F) {
	f.Add(append(frame(1, "a\n"), frame(2, "b")...), false)
	f.Add([]byte{1, 0, 0, 0, 0xff, 0xff, 0xff, 0xff, 'x'}, false)
	f.Fuzz(func(t *testing.T, b []byte, tty bool) {
		_ = Demux(b, tty)
		if e := FrameEnd(b); e > len(b) {
			t.Fatal(e)
		}
	})
}
