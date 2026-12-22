package volumes

import (
	"context"
	"log/slog"
	"strings"
	"testing"
	"time"

	"github.com/mako-code/vigil/agent/internal/proc"
)

// An agent killed while a restore filled a volume starts none of what the restore had stopped: that would run on half a
// volume. It starts what a backup had stopped, and Core is told what became of the restore.
func TestNothingStartsOnHalfAVolume(t *testing.T) {
	e := &engine{boxes: map[string]*box{"db": {startedAt: "first"}, "web": {startedAt: "first"}}}
	v := on(t, e)
	for _, id := range []string{"db", "web"} {
		if err := v.stopped.change(id, &stoppedContainer{ID: id, Name: id, StartedAt: "first"}); err != nil {
			t.Fatal(err)
		}
	}
	h := half{Volume: "data", Backup: "local:data/20261221T120000Z-abcd", Run: "r1", Helper: "gone", Containers: []stoppedContainer{{ID: "db", Name: "db", StartedAt: "first"}}}
	if err := v.halves.change("data", &h); err != nil {
		t.Fatal(err)
	}
	v.StartLeft(context.Background(), slog.New(slog.DiscardHandler))
	r, err := v.Outcome(context.Background(), "r1")
	if err != nil {
		t.Fatal(err)
	}
	if e.runs("db") || !e.runs("web") || v.noted(t) != "" {
		t.Errorf("db %v, web %v, noted %q", e.runs("db"), e.runs("web"), v.noted(t))
	}
	logs, _ := r["logs"].([]any)
	if r["found"] != true || r["incomplete"] != true || len(logs) != 1 || !strings.Contains(logs[0].(map[string]any)["stderr"].(string), "data was cleared and holds only part of the backup") {
		t.Errorf("%v", r)
	}
	// a volume made again under the name is another one
	if v.half(map[string]any{"Name": "data"}) == nil || v.half(map[string]any{"Name": "data", "CreatedAt": "later"}) != nil {
		t.Error("the note is not the volume's")
	}
	// the next restore starts it again, unless somebody did meanwhile
	if left := v.leftBy(context.Background(), v.halves.of("data")); len(left) != 1 || left[0].Name != "db" {
		t.Errorf("%v", left)
	}
	e.with(func() { e.boxes["db"].startedAt = "by hand" })
	if left := v.leftBy(context.Background(), v.halves.of("data")); len(left) != 0 {
		t.Errorf("%v", left)
	}
}

// How a call ended is kept for a Core that did not hear it; one still at work is waited for.
func TestOutcome(t *testing.T) {
	v := on(t, &engine{})
	goOn := make(chan struct{})
	started := make(chan struct{})
	go func() {
		_, _ = v.tracked("a", func() (map[string]any, error) {
			close(started)
			<-goOn
			return map[string]any{"logs": []proc.Log{}, "backup": &Backup{Where: "here"}}, nil
		})
	}()
	<-started
	short, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	if _, err := v.Outcome(short, "a"); err == nil {
		t.Error("it did not wait")
	}
	close(goOn)
	r, err := v.Outcome(context.Background(), "a")
	if err != nil || r["found"] != true || r["backup"].(map[string]any)["where"] != "here" {
		t.Errorf("%v %v", r, err)
	}
	if r, _ := v.Outcome(context.Background(), "b"); r["found"] != false {
		t.Errorf("%v", r)
	}
	for i := range answersKept + 5 {
		_, _ = v.tracked(strings.Repeat("x", i+2), func() (map[string]any, error) { return map[string]any{}, nil })
	}
	if list, _ := v.answers.read(); len(list) != answersKept || v.answers.of("a") != nil {
		t.Errorf("%d kept", len(list))
	}
}
