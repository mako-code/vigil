package rpc

import (
	"context"
	"encoding/json"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/mako-code/vigil/agent/internal/protocol"
)

// sink collects what a peer sends.
type sink struct {
	mu   sync.Mutex
	f    []string
	read int
	ch   chan struct{}
}

func newSink() *sink { return &sink{ch: make(chan struct{}, 1024)} }
func (s *sink) send(b []byte) error {
	s.mu.Lock()
	s.f = append(s.f, string(b))
	s.mu.Unlock()
	s.ch <- struct{}{}
	return nil
}
func (s *sink) next(t *testing.T) string {
	t.Helper()
	select {
	case <-s.ch:
	case <-time.After(3 * time.Second):
		t.Fatal("nothing was sent")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.read++
	return s.f[s.read-1]
}

func TestUnknownAndOddMethods(t *testing.T) {
	s := newSink()
	p := New(s.send, Handlers{"ok": func(*Call) (any, error) { return 1, nil }})
	for in, want := range map[string]string{
		`{"t":"req","id":1,"m":"constructor","p":{}}`:              `{"t":"res","id":1,"ok":false,"e":{"message":"Unknown method constructor","code":"unknown_method"}}`,
		`{"t":"req","id":2,"m":{"toString":1},"p":{}}`:             `{"t":"res","id":2,"ok":false,"e":{"message":"Unknown method ","code":"unknown_method"}}`,
		`{"t":"req","id":3,"m":"__proto__"}`:                       `{"t":"res","id":3,"ok":false,"e":{"message":"Unknown method __proto__","code":"unknown_method"}}`,
		`{"t":"req","id":4,"m":"` + strings.Repeat("x", 90) + `"}`: `{"t":"res","id":4,"ok":false,"e":{"message":"Unknown method ` + strings.Repeat("x", 80) + `","code":"unknown_method"}}`,
		`{"t":"req","id":5,"m":"ok"}`:                              `{"t":"res","id":5,"ok":true,"r":1}`,
		`{"t":"ping"}`:                                             `{"t":"pong"}`,
	} {
		p.Receive([]byte(in))
		if got := s.next(t); got != want {
			t.Errorf("%s\n got %s\nwant %s", in, got, want)
		}
	}
	// frames that are no frames are dropped
	for _, in := range []string{`null`, `[]`, `"x"`, `{"t":5}`, `{"t":"evt","id":9,"d":1}`, `{"t":"res","id":9,"ok":true}`, `not json`} {
		p.Receive([]byte(in))
	}
	select {
	case <-s.ch:
		t.Fatalf("answered a frame that is none: %v", s.f[len(s.f)-1])
	case <-time.After(100 * time.Millisecond):
	}
}

func TestAHandlerThatPanicsFailsItsCallOnly(t *testing.T) {
	s := newSink()
	p := New(s.send, Handlers{"boom": func(*Call) (any, error) { panic("oh no") }})
	p.Receive([]byte(`{"t":"req","id":1,"m":"boom","p":{}}`))
	if got := s.next(t); !strings.Contains(got, `"ok":false`) || !strings.Contains(got, "the agent failed in boom") {
		t.Fatalf("got %s", got)
	}
}

func TestAnswerAndEventCaps(t *testing.T) {
	// what Core would drop, the agent does not send; it says so in words
	s := newSink()
	big := strings.Repeat("x", protocol.AnswerMax)
	p := New(s.send, Handlers{
		"system.stats": func(*Call) (any, error) { return big, nil },
		"files.read":   func(*Call) (any, error) { return big, nil },
		"stream.big": func(c *Call) (any, error) {
			err := c.Emit(strings.Repeat("y", protocol.EventMax))
			<-c.Ctx.Done()
			return nil, err
		},
		"stream.ok": func(c *Call) (any, error) { _ = c.Emit("small"); return "done", nil },
	})
	p.Receive([]byte(`{"t":"req","id":1,"m":"system.stats"}`))
	if got := s.next(t); !strings.Contains(got, `"code":"too_large"`) || !strings.Contains(got, "more than the 8.0 MiB that call may take") {
		t.Errorf("system.stats: %.200s", got)
	}
	p.Receive([]byte(`{"t":"req","id":2,"m":"files.read"}`))
	if got := s.next(t); !strings.HasPrefix(got, `{"t":"res","id":2,"ok":true`) {
		t.Errorf("files.read (16 MiB): %.100s", got)
	}
	p.Receive([]byte(`{"t":"req","id":3,"m":"stream.big"}`))
	if got := s.next(t); !strings.Contains(got, `"code":"too_large"`) {
		t.Errorf("stream.big: %.200s", got)
	}
	p.Receive([]byte(`{"t":"req","id":4,"m":"stream.ok"}`))
	if a, b := s.next(t), s.next(t); a != `{"t":"evt","id":4,"d":"small"}` || b != `{"t":"res","id":4,"ok":true,"r":"done"}` {
		t.Errorf("stream.ok: %s %s", a, b)
	}
}

func TestCancelInputAndClose(t *testing.T) {
	s := newSink()
	got := make(chan string, 4)
	p := New(s.send, Handlers{"hold": func(c *Call) (any, error) {
		c.OnInput(func(d json.RawMessage) { got <- string(d) })
		<-c.Ctx.Done()
		return "stopped", nil
	}})
	p.Receive([]byte(`{"t":"req","id":7,"m":"hold"}`))
	// input that arrives before the handler is ready is kept for it
	p.Receive([]byte(`{"t":"in","id":7,"d":{"data":"a"}}`))
	if d := <-got; d != `{"data":"a"}` {
		t.Errorf("input %s", d)
	}
	p.Receive([]byte(`{"t":"cancel","id":7}`))
	if r := s.next(t); r != `{"t":"res","id":7,"ok":true,"r":"stopped"}` {
		t.Errorf("after cancel: %s", r)
	}
	// a call this side makes fails when the transport goes
	done := make(chan error, 1)
	go func() {
		_, err := p.Call(context.Background(), "agent.enroll", map[string]string{"onboarding_key": "k"}, CallOptions{})
		done <- err
	}()
	if f := s.next(t); f != `{"t":"req","id":1,"m":"agent.enroll","p":{"onboarding_key":"k"}}` {
		t.Errorf("the call went as %s", f)
	}
	p.Close("gone")
	if err := <-done; err == nil || err.(*Error).Code != "disconnected" {
		t.Errorf("after close: %v", err)
	}
}

func TestCallTimesOutAndCancels(t *testing.T) {
	s := newSink()
	p := New(s.send, nil)
	_, err := p.Call(context.Background(), "agent.enroll", map[string]any{}, CallOptions{Timeout: 50 * time.Millisecond})
	if err == nil || err.(*Error).Code != "timeout" {
		t.Fatalf("got %v", err)
	}
	s.next(t)
	if f := s.next(t); f != `{"t":"cancel","id":1}` {
		t.Errorf("no cancel: %s", f)
	}
	// the answer that comes late is dropped
	p.Receive([]byte(`{"t":"res","id":1,"ok":true,"r":1}`))
}

func TestFailedAnswer(t *testing.T) {
	s := newSink()
	p := New(s.send, nil)
	done := make(chan error, 1)
	go func() { _, err := p.Call(context.Background(), "x", nil, CallOptions{}); done <- err }()
	s.next(t)
	p.Receive([]byte(`{"t":"res","id":1,"ok":false}`))
	if err := <-done; err == nil || err.Error() != "The call failed" {
		t.Errorf("got %v", err)
	}
}
