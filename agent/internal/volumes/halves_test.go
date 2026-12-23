package volumes

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/mako-code/vigil/agent/internal/proc"
)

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
