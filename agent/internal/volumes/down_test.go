package volumes

import (
	"context"
	"log/slog"
	"strings"
	"testing"
	"time"
)

var quiet = slog.New(slog.DiscardHandler)

// noting puts containers Vigil stopped, and volumes a restore left half filled, on the notes.
func (v *Volumes) noting(t *testing.T, stopped []string, halves ...string) {
	t.Helper()
	for _, id := range stopped {
		if err := v.stopped.change(id, &stoppedContainer{ID: id, Name: id, StartedAt: "first"}); err != nil {
			t.Fatal(err)
		}
	}
	for _, n := range halves {
		if err := v.halves.change(n, &half{Volume: n, Backup: "local:" + n + "/20261221T120000Z-abcd", Run: "run-" + n, Helper: "gone-" + n}); err != nil {
			t.Fatal(err)
		}
	}
}

func said(L *Steps) string {
	t := ""
	for _, l := range L.Logs {
		t += "[" + l.Stage + "] " + l.Stdout + l.Stderr
	}
	return t
}

func steps() *Steps { return NewSteps(func(any) {}) }

// An agent killed while a restore filled a volume starts none of what the restore had stopped: that would run on half a
// volume. It starts what a backup had stopped, and Core is told what became of the restore.
func TestNothingStartsOnHalfAVolume(t *testing.T) {
	e := &engine{volumes: map[string]string{"data": ""}, boxes: map[string]*box{"db": {startedAt: "first", vols: []string{"data"}}, "web": {startedAt: "first"}}}
	v := on(t, e)
	v.noting(t, []string{"db", "web"}, "data")
	v.StartLeft(t.Context(), quiet)
	r, err := v.Outcome(context.Background(), "run-data")
	if err != nil {
		t.Fatal(err)
	}
	if e.runs("db") || !e.runs("web") || v.noted(t) != "db" {
		t.Errorf("db %v, web %v, noted %q", e.runs("db"), e.runs("web"), v.noted(t))
	}
	logs, _ := r["logs"].([]any)
	if r["found"] != true || r["incomplete"] != true || r["left_stopped"] != true || len(logs) != 1 || !strings.Contains(logs[0].(map[string]any)["stderr"].(string), "Left stopped until then: db.") {
		t.Errorf("%v", r)
	}
	// a volume made again under the name is another one
	if v.half(map[string]any{"Name": "data"}) == nil || v.half(map[string]any{"Name": "data", "CreatedAt": "later"}) != nil {
		t.Error("the note is not the volume's")
	}
	// a person says that it is fine as it is: only of this half, and what was down for it starts
	if r, _ := v.Keep(context.Background(), "another"); r["found"] != false || e.runs("db") {
		t.Errorf("%v", r)
	}
	if r, err := v.Keep(context.Background(), "run-data"); err != nil || r["found"] != true || !e.runs("db") || v.noted(t) != "" || v.halves.of("data") != nil {
		t.Errorf("%v %v, noted %q", r, err, v.noted(t))
	}
}

// A container that uses two half volumes starts when both are whole, whichever is restored first.
func TestAContainerWaitsForAllItsVolumes(t *testing.T) {
	e := &engine{volumes: map[string]string{"a": "", "b": ""}, boxes: map[string]*box{"x": {startedAt: "first", vols: []string{"a", "b"}}}}
	v := on(t, e)
	v.noting(t, []string{"x"}, "a", "b")
	if err := v.whole(*v.halves.of("a")); err != nil {
		t.Fatal(err)
	}
	L := steps()
	v.release(L, "a", nil)
	if e.runs("x") || v.noted(t) != "x" || !strings.Contains(said(L), "x stays stopped: b holds only part of a backup") {
		t.Fatalf("runs %v: %s", e.runs("x"), said(L))
	}
	if err := v.whole(*v.halves.of("b")); err != nil {
		t.Fatal(err)
	}
	v.release(steps(), "b", nil)
	if !e.runs("x") || v.noted(t) != "" {
		t.Errorf("runs %v, noted %q", e.runs("x"), v.noted(t))
	}
}

// Two calls that need one container down: the last one to end starts it.
func TestTheLastCallStartsTheContainer(t *testing.T) {
	e := &engine{volumes: map[string]string{"a": "", "b": ""}, boxes: map[string]*box{"x": {running: true, startedAt: "first", vols: []string{"a", "b"}}}}
	v := on(t, e)
	ctx := context.Background()
	L := steps()
	doneA, err := v.lock(ctx, L, "a", "restored", true)
	if err != nil {
		t.Fatal(err)
	}
	stopped, err := v.stopAll(ctx, L, []user{{ID: "x", Name: "x", Running: true}})
	if err != nil {
		t.Fatal(err)
	}
	// the other one finds it stopped already
	doneB, err := v.lock(ctx, L, "b", "restored", true)
	if err != nil {
		t.Fatal(err)
	}
	v.release(L, "a", stopped)
	doneA()
	if e.runs("x") || !strings.Contains(said(L), "x stays stopped: b is being restored now") {
		t.Fatalf("runs %v: %s", e.runs("x"), said(L))
	}
	v.release(L, "b", nil)
	doneB()
	if !e.runs("x") || v.noted(t) != "" {
		t.Errorf("runs %v, noted %q", e.runs("x"), v.noted(t))
	}
}

// What a person starts by hand is theirs: it is on no note any more, also when they stop it again.
func TestWhatAPersonStartsIsTheirs(t *testing.T) {
	tendEvery = 20 * time.Millisecond
	t.Cleanup(func() { tendEvery = 10 * time.Second })
	e := &engine{volumes: map[string]string{"a": ""}, boxes: map[string]*box{"x": {startedAt: "first", vols: []string{"a"}, policy: "always"}, "y": {startedAt: "first", vols: []string{"a"}}}}
	v := on(t, e)
	v.noting(t, []string{"x", "y"}, "a")
	if down := v.freeze(context.Background(), steps(), "a"); len(down) != 2 || e.boxes["x"].policy != "unless-stopped" {
		t.Fatalf("%v, %s", down, e.boxes["x"].policy)
	}
	// a second restore of it changes nothing about what the first one noted
	v.freeze(context.Background(), steps(), "a")
	v.StartLeft(t.Context(), quiet)
	if err := v.afterLeft(context.Background()); err != nil {
		t.Fatal(err)
	}
	e.with(func() { e.boxes["x"].running, e.boxes["x"].startedAt = true, "by hand" })
	for end := time.Now().Add(3 * time.Second); v.noted(t) != "y" && time.Now().Before(end); time.Sleep(10 * time.Millisecond) {
	}
	e.with(func() {
		if e.boxes["x"].policy != "always" {
			t.Errorf("its restart policy is %s", e.boxes["x"].policy)
		}
		e.boxes["x"].running = false
	})
	if err := v.whole(*v.halves.of("a")); err != nil {
		t.Fatal(err)
	}
	v.release(steps(), "a", nil)
	if e.runs("x") || !e.runs("y") || v.noted(t) != "" {
		t.Errorf("x %v, y %v, noted %q", e.runs("x"), e.runs("y"), v.noted(t))
	}
}

// A backup of a half is refused also while something runs on it, and one that would stop what also uses a half, which
// could not be started again.
func TestAHalfIsNotBackedUp(t *testing.T) {
	e := &engine{volumes: map[string]string{"a": "", "b": ""}, boxes: map[string]*box{"x": {running: true, startedAt: "by hand", vols: []string{"a", "b"}}}}
	v := on(t, e)
	v.noting(t, nil, "a")
	h, err := v.halfOf(context.Background(), []string{"b", "a"})
	if err != nil || h == nil || h.Volume != "a" {
		t.Fatalf("%v %v", h, err)
	}
	if err := v.besideAHalf(context.Background(), []user{{ID: "x", Name: "x", Running: true}}); err == nil || !strings.Contains(err.Error(), "x also uses a, which holds only part") {
		t.Errorf("%v", err)
	}
	if t2 := h.words([]string{"x"}, true); !strings.Contains(t2, "restore it again") || !strings.Contains(t2, "dismiss its alert") {
		t.Error(t2)
	}
	if t2 := h.words(nil, false); strings.Contains(t2, "alert") {
		t.Error(t2)
	}
}

// A new volume a killed agent had not filled goes, as it does when a restore fails; one something uses by now stays noted.
func TestANewVolumeCutOffIsRemoved(t *testing.T) {
	for _, used := range []bool{false, true} {
		e := &engine{volumes: map[string]string{"fresh": "now"}, busy: map[string]bool{"fresh": used}}
		v := on(t, e)
		if err := v.halves.change("fresh", &half{Volume: "fresh", Made: "now", Backup: "local:data/20261221T120000Z-abcd", Run: "r", Helper: "gone", New: true}); err != nil {
			t.Fatal(err)
		}
		v.StartLeft(t.Context(), quiet)
		r, err := v.Outcome(context.Background(), "r")
		if err != nil {
			t.Fatal(err)
		}
		text := r["logs"].([]any)[0].(map[string]any)["stderr"].(string)
		_, there := e.volumes["fresh"]
		if there != used || (r["incomplete"] == true) != used || (v.halves.of("fresh") != nil) != used || r["left_stopped"] == true {
			t.Errorf("used %v: there %v, %v", used, there, r)
		}
		if used != strings.Contains(text, "delete it, and restore into a new volume again") || used == strings.Contains(text, "was removed again") {
			t.Error(text)
		}
	}
}

// The helpers a killed agent had made and not started go; those of this process, and young ones of others, stay.
func TestHelpersLeftBehindAreRemoved(t *testing.T) {
	now := time.Now()
	e := &engine{boxes: map[string]*box{
		"left":   {name: "vigil-vol-0123456789ab", label: "me.before", created: now},
		"old":    {name: "vigil-read-0123456789ac", created: now.Add(-time.Hour)},
		"own":    {name: "vigil-vol-0123456789ad", created: now},
		"others": {name: "vigil-vol-0123456789ae", label: "you.x", created: now},
		"app":    {name: "my-vigil-vol-0123456789af", created: now.Add(-time.Hour)},
	}}
	v := on(t, e)
	v.Owner = "me"
	e.boxes["own"].label = "me." + v.run
	v.sweepHelpersOnce(context.Background())
	if len(e.boxes) != 3 || e.boxes["own"] == nil || e.boxes["others"] == nil || e.boxes["app"] == nil {
		t.Errorf("%v", e.boxes)
	}
}

// Somebody looking at a volume's files uses it no more than its page does.
func TestAReadingHelperIsNoUser(t *testing.T) {
	e := &engine{boxes: map[string]*box{"r": {name: "vigil-read-0123456789ab", running: true, vols: []string{"a"}}, "x": {name: "x", running: true, vols: []string{"a"}}}}
	v := on(t, e)
	if list, err := v.usersOf(context.Background(), "a"); err != nil || len(list) != 1 || list[0].Name != "x" {
		t.Errorf("%v %v", list, err)
	}
}
