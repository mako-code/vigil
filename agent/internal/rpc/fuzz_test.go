package rpc

import (
	"testing"
)

// FuzzReceive: no frame a connected peer sends ends the agent (one frame from a peer ended the process).
func FuzzReceive(f *testing.F) {
	for _, s := range []string{`{"t":"req","id":1,"m":"x","p":{}}`, `{"t":"req","id":{},"m":{"toString":1}}`, `{"t":"in","id":1,"d":null}`, `{"t":"cancel","id":"1"}`, `{"t":"res","id":1e309,"ok":true}`, `{"t":"evt","id":-0}`, `[1,2]`, `{"t":"ping"}`} {
		f.Add([]byte(s))
	}
	f.Fuzz(func(t *testing.T, b []byte) {
		p := New(func([]byte) error { return nil }, Handlers{"x": func(c *Call) (any, error) { return c.Params, nil }})
		p.Receive(b)
		p.Close("done")
	})
}
