package handshake

import (
	"context"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/mako-code/vigil/agent/internal/keys"
	"github.com/mako-code/vigil/agent/internal/rpc"
)

// pipe is one end of an in-memory connection; change is someone between the two (it rewrites what this end sends,
// or drops it: ok false).
type pipe struct {
	in     chan []byte
	out    chan []byte
	change func(b []byte) ([]byte, bool)
	mu     sync.Mutex
	sent   [][]byte
	code   int
	done   chan struct{}
	other  *pipe
	once   sync.Once
}

func pipes() (*pipe, *pipe) {
	a2b, b2a := make(chan []byte, 64), make(chan []byte, 64)
	a := &pipe{in: b2a, out: a2b, done: make(chan struct{})}
	b := &pipe{in: a2b, out: b2a, done: make(chan struct{})}
	a.other, b.other = b, a
	return a, b
}

func (p *pipe) Read(ctx context.Context) ([]byte, error) {
	select {
	case b := <-p.in:
		return b, nil
	case <-p.done:
		return nil, errors.New("closed")
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

func (p *pipe) Write(_ context.Context, b []byte) error {
	p.mu.Lock()
	p.sent = append(p.sent, append([]byte{}, b...))
	change := p.change
	p.mu.Unlock()
	if change != nil {
		var ok bool
		if b, ok = change(b); !ok {
			return nil
		}
	}
	select {
	case p.out <- b:
		return nil
	case <-p.done:
		return errors.New("closed")
	}
}

func (p *pipe) end(code int) {
	p.once.Do(func() {
		p.mu.Lock()
		p.code = code
		p.mu.Unlock()
		close(p.done)
	})
}

func (p *pipe) Close(code int, _ string) {
	p.end(code)
	// the other end sees the close a moment later, as on a socket
	go func() { time.Sleep(20 * time.Millisecond); p.other.end(0) }()
}
func (p *pipe) SetReadLimit(int64) {}
func (p *pipe) closedWith() int    { p.mu.Lock(); defer p.mu.Unlock(); return p.code }
func (p *pipe) setChange(f func([]byte) ([]byte, bool)) {
	p.mu.Lock()
	p.change = f
	p.mu.Unlock()
}

func ids(t *testing.T) (*keys.Identity, *keys.Identity) {
	t.Helper()
	a, err := keys.Generate(nil)
	if err != nil {
		t.Fatal(err)
	}
	b, _ := keys.Generate(nil)
	return a, b
}

// an agent that dials a Core (both Go here; the TypeScript Core's bytes are the vectors')
func dialCore(t *testing.T, change func([]byte) ([]byte, bool), verdict Verdict, onboarding string) (*Session, *pipe, error) {
	t.Helper()
	agentID, coreID := ids(t)
	d, l := pipes()
	l.setChange(change)
	go func() {
		_, _ = Listen(context.Background(), l, coreID, ListenOptions{Role: "core", Version: "1.0.0", Step: 2 * time.Second, Admit: func(Hello) Verdict { return verdict }})
	}()
	s, err := Dial(context.Background(), d, agentID, DialOptions{Role: "agent", Version: "1.0.0", Name: "web-1", OnboardingKey: onboarding, Step: 2 * time.Second, EnrollTimeout: time.Second, Trust: func(p string) bool { return p == coreID.Pub }})
	return s, d, err
}

func onReady(f func(string) string) func([]byte) ([]byte, bool) {
	return func(b []byte) ([]byte, bool) {
		if strings.Contains(string(b), `"t":"ready"`) {
			return []byte(f(string(b))), true
		}
		return b, true
	}
}

// what ready says is signed; changed on the way, the agent does not take it.
func TestReadyIsSigned(t *testing.T) {
	ok := Verdict{OK: true, ServerID: "web-1"}
	s, _, err := dialCore(t, nil, ok, "")
	if err != nil || s.Ready.ServerID != "web-1" || s.Ready.Version != "1.0.0" {
		t.Fatalf("untouched: %+v %v", s, err)
	}
	enrolled := make(chan bool, 4)
	enroll := Verdict{OK: true, Enroll: true, Handlers: rpc.Handlers{"agent.enroll": func(*rpc.Call) (any, error) {
		enrolled <- true
		return map[string]string{"server_id": "web-1"}, nil
	}}}
	if _, _, err := dialCore(t, nil, enroll, "ok_a.b"); err != nil || len(enrolled) != 1 {
		t.Fatalf("an untouched enrolment: %v, asked %d times", err, len(enrolled))
	}
	cases := []struct {
		name    string
		verdict Verdict
		key     string
		change  func(string) string
	}{
		{"another server name", ok, "", func(s string) string { return strings.Replace(s, `"server_id":"web-1"`, `"server_id":"db-9"`, 1) }},
		{"the name taken out", ok, "", func(s string) string { return strings.Replace(s, `"server_id":"web-1",`, ``, 1) }},
		{"enroll taken out", enroll, "ok_a.b", func(s string) string { return strings.Replace(s, `"enroll":true,`, ``, 1) }},
		{"enroll put in", ok, "ok_a.b", func(s string) string { return strings.Replace(s, `"version"`, `"enroll":true,"version"`, 1) }},
		{"another version", ok, "", func(s string) string { return strings.Replace(s, `"version":"1.0.0"`, `"version":"0.0.1"`, 1) }},
		{"no version", ok, "", func(s string) string { return strings.Replace(s, `,"version":"1.0.0"`, ``, 1) }},
		{"a control character in the name", ok, "", func(s string) string { return strings.Replace(s, `web-1`, `web\u0000-1`, 1) }},
		{"a name that is no string", ok, "", func(s string) string { return strings.Replace(s, `"server_id":"web-1"`, `"server_id":7`, 1) }},
		{"enroll that is null", ok, "", func(s string) string { return strings.Replace(s, `"version"`, `"enroll":null,"version"`, 1) }},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			before := len(enrolled)
			s, d, err := dialCore(t, onReady(c.change), c.verdict, c.key)
			if err == nil {
				t.Fatalf("the agent took a ready Core never signed: %+v", s.Ready)
			}
			if err.Error() != "The other side failed to prove its key" || d.closedWith() != 4001 {
				t.Errorf("got %q, closed %d", err, d.closedWith())
			}
			if len(enrolled) != before {
				t.Error("the onboarding key was sent")
			}
		})
	}
}

// a listener's hello says no version (anyone who reaches the port gets it); one that does is refused.
func TestListenerHelloHasNoVersion(t *testing.T) {
	agentID, stranger := ids(t)
	d, l := pipes()
	go func() {
		_, _ = Dial(context.Background(), d, stranger, DialOptions{Role: "core", Version: "9.9.9", Step: time.Second, Trust: func(string) bool { return true }})
	}()
	_, err := Listen(context.Background(), l, agentID, ListenOptions{Role: "agent", Version: "1.2.3", Step: time.Second, Admit: func(Hello) Verdict {
		return Verdict{Reason: "This agent does not trust that Core key"}
	}})
	if err == nil {
		t.Fatal("admitted")
	}
	l.mu.Lock()
	for _, b := range l.sent {
		if strings.Contains(string(b), "1.2.3") {
			t.Errorf("the agent told a dialer it never admitted its version: %s", b)
		}
	}
	l.mu.Unlock()
	// a dialer does not take a listener's hello that says one
	d2, l2 := pipes()
	l2.setChange(func(b []byte) ([]byte, bool) {
		if strings.Contains(string(b), `"t":"hello"`) {
			return []byte(strings.Replace(string(b), `"protocol"`, `"version":"1.0.0","protocol"`, 1)), true
		}
		return b, true
	})
	go func() {
		_, _ = Listen(context.Background(), l2, agentID, ListenOptions{Role: "agent", Version: "1.0.0", Step: time.Second, Admit: func(Hello) Verdict { return Verdict{OK: true} }})
	}()
	if _, err := Dial(context.Background(), d2, stranger, DialOptions{Role: "core", Version: "1.0.0", Step: time.Second, Trust: func(string) bool { return true }}); err == nil || err.Error() != "Unexpected handshake frame" {
		t.Fatalf("got %v", err)
	}
}

// a frame dropped on the way ends the connection, on the side that would have received it.
func TestADroppedFrameEndsTheConnection(t *testing.T) {
	agentID, coreID := ids(t)
	d, l := pipes()
	served := make(chan string, 8)
	go func() {
		_, _ = Listen(context.Background(), l, agentID, ListenOptions{Role: "agent", Version: "1.0.0", Admit: func(Hello) Verdict {
			return Verdict{OK: true, Handlers: rpc.Handlers{
				"one": func(*rpc.Call) (any, error) { served <- "one"; return 1, nil },
				"two": func(*rpc.Call) (any, error) { served <- "two"; return 2, nil },
			}}
		}})
	}()
	s, err := Dial(context.Background(), d, coreID, DialOptions{Role: "core", Version: "1.0.0", Trust: func(string) bool { return true }})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.Peer.Call(context.Background(), "one", nil, rpc.CallOptions{Timeout: time.Second}); err != nil {
		t.Fatal(err)
	}
	<-served
	// Core's next frame never arrives; the one after it does
	dropped := false
	d.setChange(func(b []byte) ([]byte, bool) {
		if !dropped {
			dropped = true
			return nil, false
		}
		return b, true
	})
	go func() {
		_, _ = s.Peer.Call(context.Background(), "one", nil, rpc.CallOptions{Timeout: 300 * time.Millisecond})
	}()
	time.Sleep(50 * time.Millisecond)
	if _, err := s.Peer.Call(context.Background(), "two", nil, rpc.CallOptions{Timeout: time.Second}); err == nil {
		t.Fatal("the frame after a dropped one was served")
	}
	select {
	case m := <-served:
		t.Fatalf("%s was served after a frame went missing", m)
	case <-time.After(100 * time.Millisecond):
	}
	if l.closedWith() != 4004 {
		t.Errorf("the agent closed with %d, want 4004", l.closedWith())
	}
}

// the two directions' keys are not one key (both count from 1: one key would be one nonce used twice).
func TestAKeyPerDirection(t *testing.T) {
	eph, err := newEphemeral(strings.NewReader(strings.Repeat("k", 32)))
	if err != nil {
		t.Fatal(err)
	}
	other, _ := newEphemeral(strings.NewReader(strings.Repeat("j", 32)))
	d2l, l2d, err := channelKeys(eph, other.pub, make([]byte, 32))
	if err != nil {
		t.Fatal(err)
	}
	if string(d2l) == string(l2d) || len(d2l) != 32 || len(l2d) != 32 {
		t.Fatal("one key both ways")
	}
	a, _ := newChannel(d2l, l2d)
	b, _ := newChannel(d2l, l2d) // the same direction's keys: what a reflected frame would meet
	if _, err := b.open([]byte(a.seal([]byte("x")))); err == nil {
		t.Fatal("a frame opened with the key of the direction it was sent in, on the sending side")
	}
}
