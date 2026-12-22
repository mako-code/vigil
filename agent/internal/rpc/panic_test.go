package rpc

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

// Input is handed over on the goroutine that reads the connection: a panic there fails that call, and the next one is
// still answered.
func TestAPanicOnInputFailsItsCallOnly(t *testing.T) {
	sent := make(chan string, 8)
	p := New(func(b []byte) error { sent <- string(b); return nil }, Handlers{
		"typed": func(c *Call) (any, error) {
			c.OnInput(func(json.RawMessage) { panic("oh no") })
			<-c.Ctx.Done()
			return "ended", nil
		},
		"next": func(*Call) (any, error) { return "fine", nil },
	})
	defer p.Close("done")
	p.Receive([]byte(`{"t":"req","id":1,"m":"typed"}`))
	p.Receive([]byte(`{"t":"in","id":1,"d":{}}`))
	p.Receive([]byte(`{"t":"req","id":2,"m":"next"}`))
	got := ""
	for i := 0; i < 2; i++ {
		select {
		case s := <-sent:
			got += s
		case <-time.After(3 * time.Second):
			t.Fatalf("no answer after %s", got)
		}
	}
	if !strings.Contains(got, "the agent failed in typed: oh no") || !strings.Contains(got, `"r":"fine"`) {
		t.Fatal(got)
	}
}
