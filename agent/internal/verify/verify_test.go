package verify

import (
	"strings"
	"testing"
)

func TestJudge(t *testing.T) {
	now := int64(100_000)
	cases := []struct {
		c    Seen
		base int
		kind string
		why  string
	}{
		{Seen{Service: "web", Status: "running", Restarting: true, ExitCode: 1, Restarts: 2}, 0, "fail", "web is restarting (exit code 1, restarted 2 times)"},
		{Seen{Service: "web", Status: "running", Restarts: 1}, 0, "fail", "restarting"},
		{Seen{Service: "job", Status: "exited", ExitCode: 0}, 0, "ok", "job ran and exited 0"},
		{Seen{Service: "job", Status: "exited", ExitCode: 3}, 0, "fail", "job exited with code 3"},
		{Seen{Service: "web", Status: "running", Health: "unhealthy"}, 0, "fail", "unhealthy"},
		{Seen{Service: "web", Status: "created"}, 0, "wait", "has not started"},
		{Seen{Service: "web", Status: "running", Health: "starting"}, 0, "wait", "its health check has not passed yet"},
		{Seen{Service: "web", Status: "running", Health: "healthy", StartedAt: now}, 0, "ok", "healthy"},
		{Seen{Service: "web", Status: "running", StartedAt: now - 2000}, 0, "wait", "has run 2 s"},
		{Seen{Service: "web", Status: "running", StartedAt: now - 6000}, 0, "ok", "is running"},
		{Seen{Service: "web", Status: "running", Restarts: 4, StartedAt: now - 6000}, 4, "ok", "is running"},
	}
	for _, c := range cases {
		v := judge(c.c, c.base, now, SettleMS)
		if v.kind != c.kind || !strings.Contains(v.why, c.why) {
			t.Errorf("%+v: %+v", c.c, v)
		}
	}
}

func TestPsIDs(t *testing.T) {
	for _, in := range []string{`[{"ID":"a","Service":"web"},{"Id":"b","Service":"db"},{"Service":"none"}]`, "{\"ID\":\"a\",\"Service\":\"web\"}\n{\"Id\":\"b\",\"Service\":\"db\"}\n"} {
		r, err := PsIDs(in)
		if err != nil || len(r) != 2 || r[0] != (PsRow{"a", "web"}) || r[1] != (PsRow{"b", "db"}) {
			t.Errorf("%q: %+v %v", in, r, err)
		}
	}
	if r, err := PsIDs("  "); err != nil || r != nil {
		t.Error("empty")
	}
}

func FuzzPsIDs(f *testing.F) {
	f.Add(`[{"ID":"a","Service":"web"}]`)
	f.Add("{\"Id\":\"b\"}\n{}")
	f.Fuzz(func(t *testing.T, s string) { _, _ = PsIDs(s) })
}
