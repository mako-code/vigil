package agent

import (
	"sort"
	"testing"

	"github.com/mako-code/vigil/agent/internal/protocol"
)

// Every call the protocol table names is answered, and nothing else is (part 2: the Go agent does everything).
func TestEveryMethodIsAnswered(t *testing.T) {
	a := newAgent(t, map[string]string{"VIGIL_DOCKER": "on"})
	h := a.Handlers()
	want := map[string]bool{}
	for _, m := range protocol.Methods {
		want[m] = true
		if h[m] == nil {
			t.Errorf("no handler for %s", m)
		}
	}
	var extra []string
	for m := range h {
		if !want[m] {
			extra = append(extra, m)
		}
	}
	sort.Strings(extra)
	if len(extra) > 0 {
		t.Errorf("handlers the protocol table does not name: %v", extra)
	}
}
