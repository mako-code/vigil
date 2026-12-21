package handshake

import (
	"bytes"
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"sync"
	"testing"
	"time"

	"github.com/mako-code/vigil/agent/internal/js"
	"github.com/mako-code/vigil/agent/internal/keys"
	"github.com/mako-code/vigil/agent/internal/protocol"
	"github.com/mako-code/vigil/agent/internal/rpc"
)

// The golden vectors scripts/agent-vectors.mts made from the TypeScript implementation.
type wireFrame struct {
	From  string `json:"from"`
	Data  string `json:"data"`
	Close *struct {
		Code   int    `json:"code"`
		Reason string `json:"reason"`
	} `json:"close"`
	Sealed *struct {
		Counter uint64 `json:"counter"`
		Plain   string `json:"plain"`
	} `json:"sealed"`
}
type side struct {
	Role          string   `json:"role"`
	Identity      string   `json:"identity"`
	EphPrivate    string   `json:"eph_private"`
	Nonce         string   `json:"nonce"`
	Version       string   `json:"version"`
	Name          string   `json:"name"`
	OnboardingKey string   `json:"onboarding_key"`
	Trusts        []string `json:"trusts"`
}
type sealedCase struct {
	Name   string      `json:"name"`
	What   string      `json:"what"`
	Inject []string    `json:"inject"`
	Served int         `json:"served"`
	After  []wireFrame `json:"after"`
	Closed bool        `json:"closed"`
}
type scenario struct {
	Name               string       `json:"name"`
	What               string       `json:"what"`
	Dialer             side         `json:"dialer"`
	Listener           side         `json:"listener"`
	TranscriptDialer   string       `json:"transcript_dialer"`
	TranscriptListener string       `json:"transcript_listener"`
	SharedSecret       string       `json:"shared_secret"`
	KeyD2L             string       `json:"key_d2l"`
	KeyL2D             string       `json:"key_l2d"`
	ReadyServerID      string       `json:"ready_server_id"`
	Outcome            string       `json:"outcome"`
	Error              string       `json:"error"`
	Frames             []wireFrame  `json:"frames"`
	Cases              []sealedCase `json:"cases"`
}
type identityVec struct {
	Seed        string `json:"seed"`
	PEM         string `json:"pem"`
	Pub         string `json:"pub"`
	Fingerprint string `json:"fingerprint"`
}
type vectors struct {
	Label      string                 `json:"label"`
	Version    string                 `json:"version"`
	Identities map[string]identityVec `json:"identities"`
	Scenarios  []scenario             `json:"scenarios"`
}

func load(t *testing.T) *vectors {
	t.Helper()
	b, err := os.ReadFile("../../testdata/vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var v vectors
	if err := json.Unmarshal(b, &v); err != nil {
		t.Fatal(err)
	}
	return &v
}

func (v *vectors) id(t *testing.T, name string) *keys.Identity {
	seed, _ := hex.DecodeString(v.Identities[name].Seed)
	id, err := keys.FromSeed(seed)
	if err != nil {
		t.Fatal(err)
	}
	return id
}

func (v *vectors) scenario(t *testing.T, name string) scenario {
	for _, s := range v.Scenarios {
		if s.Name == name {
			return s
		}
	}
	t.Fatalf("no scenario %s", name)
	return scenario{}
}

// randOf is the fixed randomness a side used: its ephemeral key, then its nonce (the order both sides make them).
func randOf(t *testing.T, s side) *bytes.Reader {
	eph, _ := hex.DecodeString(s.EphPrivate)
	nonce := mustB64(t, s.Nonce)
	return bytes.NewReader(append(eph, nonce...))
}

func mustB64(t *testing.T, s string) []byte {
	t.Helper()
	b := make([]byte, 0, 32)
	for _, c := range []byte(s) {
		_ = c
	}
	b = append(b, js.B64Decode(s)...)
	return b
}

// replay is a Transport that plays the other side of a recorded exchange: it hands this side the other side's
// frames in the recorded order, each only once this side has written what it wrote before that frame.
type replay struct {
	mu      sync.Mutex
	cond    *sync.Cond
	me      string
	script  []wireFrame
	pos     int
	written []wireFrame
	limit   int64
	closed  bool
	extra   [][]byte
}

func newReplay(me string, script []wireFrame) *replay {
	r := &replay{me: me, script: script}
	r.cond = sync.NewCond(&r.mu)
	return r
}

// mineBefore counts this side's frames in the script before index i.
func (r *replay) mineBefore(i int) int {
	n := 0
	for _, f := range r.script[:i] {
		if f.From == r.me {
			n++
		}
	}
	return n
}

func (r *replay) Read(ctx context.Context) ([]byte, error) {
	stop := context.AfterFunc(ctx, func() { r.mu.Lock(); r.cond.Broadcast(); r.mu.Unlock() })
	defer stop()
	r.mu.Lock()
	defer r.mu.Unlock()
	for {
		if r.closed || ctx.Err() != nil {
			return nil, errors.New("closed")
		}
		if len(r.extra) > 0 {
			b := r.extra[0]
			r.extra = r.extra[1:]
			return b, nil
		}
		// the next frame of the other side's, once this side has written all it wrote before it
		for r.pos < len(r.script) && (r.script[r.pos].From == r.me || r.script[r.pos].Close != nil) {
			r.pos++
		}
		if r.pos < len(r.script) && len(r.written) >= r.mineBefore(r.pos) {
			f := r.script[r.pos]
			r.pos++
			if int64(len(f.Data)) > r.limit && r.limit > 0 {
				r.closed = true
				return nil, errors.New("message too big")
			}
			return []byte(f.Data), nil
		}
		r.cond.Wait()
	}
}

func (r *replay) Write(_ context.Context, data []byte) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.closed {
		return errors.New("closed")
	}
	r.written = append(r.written, wireFrame{From: r.me, Data: string(data)})
	r.cond.Broadcast()
	return nil
}

func (r *replay) Close(code int, reason string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.closed {
		return
	}
	c := wireFrame{From: r.me}
	c.Close = &struct {
		Code   int    `json:"code"`
		Reason string `json:"reason"`
	}{code, reason}
	r.written = append(r.written, c)
	r.closed = true
	r.cond.Broadcast()
}

func (r *replay) SetReadLimit(n int64) { r.mu.Lock(); r.limit = n; r.mu.Unlock() }

func (r *replay) inject(b []byte) {
	r.mu.Lock()
	r.extra = append(r.extra, b)
	r.cond.Broadcast()
	r.mu.Unlock()
}

func (r *replay) wait(t *testing.T, n int) []wireFrame {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for {
		r.mu.Lock()
		got := append([]wireFrame{}, r.written...)
		r.mu.Unlock()
		if len(got) >= n || time.Now().After(deadline) {
			return got
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func mine(script []wireFrame, me string) []wireFrame {
	var out []wireFrame
	for _, f := range script {
		if f.From == me {
			out = append(out, f)
		}
	}
	return out
}

func same(t *testing.T, what string, got, want []wireFrame) {
	t.Helper()
	if len(got) != len(want) {
		t.Errorf("%s: wrote %d frames, the TypeScript side %d", what, len(got), len(want))
	}
	for i := 0; i < len(got) && i < len(want); i++ {
		g, w := got[i], want[i]
		switch {
		case w.Close != nil:
			if g.Close == nil || g.Close.Code != w.Close.Code || g.Close.Reason != w.Close.Reason {
				t.Errorf("%s frame %d: want close %d %q, got %+v", what, i, w.Close.Code, w.Close.Reason, g)
			}
		case g.Data != w.Data:
			t.Errorf("%s frame %d:\n got %s\nwant %s", what, i, g.Data, w.Data)
		}
	}
}

// the agent's handlers the vectors' agent had
func vectorHandlers(version string, inputs *[]string, mu *sync.Mutex) rpc.Handlers {
	type ver struct {
		Version  string `json:"version"`
		Protocol int    `json:"protocol"`
	}
	type ev struct {
		Kind  string `json:"kind"`
		Stage string `json:"stage,omitempty"`
		Text  string `json:"text,omitempty"`
	}
	return rpc.Handlers{
		"agent.version": func(c *rpc.Call) (any, error) { return ver{version, protocol.Version}, nil },
		"vectors.stream": func(c *rpc.Call) (any, error) {
			_ = c.Emit(ev{Kind: "stage", Stage: "one"})
			_ = c.Emit(ev{Kind: "out", Text: "a line"})
			return map[string]bool{"ok": true}, nil
		},
		"vectors.hold": func(c *rpc.Call) (any, error) {
			c.OnInput(func(d json.RawMessage) { mu.Lock(); *inputs = append(*inputs, string(d)); mu.Unlock() })
			<-c.Ctx.Done()
			return map[string]bool{"stopped": true}, nil
		},
		"vectors.fail": func(c *rpc.Call) (any, error) {
			return nil, &rpc.Error{Message: "It failed on purpose", Code: "on_purpose"}
		},
	}
}

func TestVectorsIdentities(t *testing.T) {
	v := load(t)
	for name, iv := range v.Identities {
		id := v.id(t, name)
		if id.Pub != iv.Pub {
			t.Errorf("%s: pub %s, want %s", name, id.Pub, iv.Pub)
		}
		if string(id.PEM()) != iv.PEM {
			t.Errorf("%s: PEM\n%s\nwant\n%s", name, id.PEM(), iv.PEM)
		}
		back, err := keys.ParsePEM([]byte(iv.PEM))
		if err != nil || back.Pub != iv.Pub {
			t.Errorf("%s: the TypeScript PEM reads as %v %v", name, back, err)
		}
		if f := keys.Fingerprint(iv.Pub); f != iv.Fingerprint {
			t.Errorf("%s: fingerprint %s, want %s", name, f, iv.Fingerprint)
		}
	}
}

func TestVectorsTranscriptAndKeys(t *testing.T) {
	v := load(t)
	for _, name := range []string{"inbound", "outbound-enroll", "outbound-plain"} {
		s := v.scenario(t, name)
		var dh, lh Hello
		var ok bool
		var f frame
		_ = json.Unmarshal([]byte(s.Frames[0].Data), &f)
		if dh, ok = wellFormed(f, true); !ok {
			t.Fatalf("%s: the dialer's hello is not well formed to Go", name)
		}
		f = frame{}
		_ = json.Unmarshal([]byte(s.Frames[1].Data), &f)
		if lh, ok = wellFormed(f, false); !ok {
			t.Fatalf("%s: the listener's hello is not well formed to Go", name)
		}
		if got := hex.EncodeToString(transcript("dialer", dh, lh, nil)); got != s.TranscriptDialer {
			t.Errorf("%s: T(dialer) %s, want %s", name, got, s.TranscriptDialer)
		}
		f = frame{}
		_ = json.Unmarshal([]byte(s.Frames[3].Data), &f)
		ready, ok := heardReady(f)
		if !ok {
			t.Fatalf("%s: the listener's ready is not well formed to Go", name)
		}
		if got := hex.EncodeToString(transcript("listener", dh, lh, &ready)); got != s.TranscriptListener {
			t.Errorf("%s: T(listener) %s, want %s", name, got, s.TranscriptListener)
		}
		eph, err := newEphemeral(randOf(t, s.Dialer))
		if err != nil {
			t.Fatal(err)
		}
		if eph.pub != dh.Eph {
			t.Errorf("%s: the dialer's ephemeral key %s, want %s", name, eph.pub, dh.Eph)
		}
		d2l, l2d, err := channelKeys(eph, lh.Eph, transcript("dialer", dh, lh, nil))
		if err != nil {
			t.Fatal(err)
		}
		if hex.EncodeToString(d2l) != s.KeyD2L || hex.EncodeToString(l2d) != s.KeyL2D {
			t.Errorf("%s: channel keys differ", name)
		}
		// and every sealed frame opens, in order, with them
		dc, _ := newChannel(d2l, l2d)
		lc, _ := newChannel(l2d, d2l)
		for i, w := range s.Frames {
			if w.Sealed == nil {
				continue
			}
			c := lc
			if w.From == "d" {
				c = dc
			}
			// seal what it said: the same bytes
			if got := c.seal([]byte(w.Sealed.Plain)); got != w.Data {
				t.Errorf("%s frame %d: sealed %s, want %s", name, i, got, w.Data)
			}
		}
	}
}

func TestVectorsInboundAgentListens(t *testing.T) {
	v := load(t)
	s := v.scenario(t, "inbound")
	r := newReplay("l", s.Frames)
	var inputs []string
	var mu sync.Mutex
	core := v.Identities["core"].Pub
	sess, err := Listen(context.Background(), r, v.id(t, "agent"), ListenOptions{
		Role: "agent", Version: s.Listener.Version, Rand: randOf(t, s.Listener),
		Admit: func(h Hello) Verdict {
			if h.Pub != core {
				return Verdict{Reason: "This agent does not trust that Core key"}
			}
			return Verdict{OK: true, Handlers: vectorHandlers(s.Listener.Version, &inputs, &mu)}
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	want := mine(s.Frames, "l")
	// the recorded agent sent one ping of its own at the end (the RPC's): so does this one, once it got there
	r.wait(t, len(want)-1)
	sess.Peer.SendPing()
	got := r.wait(t, len(want))
	same(t, "inbound", got, want)
	mu.Lock()
	if len(inputs) != 1 || inputs[0] != `{"data":"ls\r"}` {
		t.Errorf("input reached the call as %v", inputs)
	}
	mu.Unlock()
}

func TestVectorsOutboundAgentDials(t *testing.T) {
	v := load(t)
	for _, name := range []string{"outbound-enroll", "outbound-plain"} {
		t.Run(name, func(t *testing.T) {
			s := v.scenario(t, name)
			r := newReplay("d", s.Frames)
			core := v.Identities["core"].Pub
			sess, err := Dial(context.Background(), r, v.id(t, "agent"), DialOptions{
				Role: "agent", Version: s.Dialer.Version, Name: s.Dialer.Name, OnboardingKey: s.Dialer.OnboardingKey,
				Rand: randOf(t, s.Dialer), Trust: func(p string) bool { return p == core },
				Handlers: vectorHandlers(s.Dialer.Version, new([]string), new(sync.Mutex)),
			})
			if err != nil {
				t.Fatal(err)
			}
			if sess.Ready.ServerID != s.ReadyServerID {
				t.Errorf("server id %q, want %q", sess.Ready.ServerID, s.ReadyServerID)
			}
			want := mine(s.Frames, "d")
			same(t, name, r.wait(t, len(want)), want)
		})
	}
}

func TestVectorsRefusals(t *testing.T) {
	v := load(t)
	for _, s := range v.Scenarios {
		if len(s.Name) < 8 || s.Name[:8] != "refusal:" {
			continue
		}
		t.Run(s.Name[8:], func(t *testing.T) {
			r := newReplay("l", s.Frames)
			trusted := map[string]bool{}
			for _, n := range s.Listener.Trusts {
				trusted[v.Identities[n].Pub] = true
			}
			_, err := Listen(context.Background(), r, v.id(t, "agent"), ListenOptions{
				Role: "agent", Version: s.Listener.Version, Rand: randOf(t, s.Listener), Step: 500 * time.Millisecond,
				Admit: func(h Hello) Verdict {
					if !trusted[h.Pub] {
						return Verdict{Reason: "This agent does not trust that Core key"}
					}
					return Verdict{OK: true}
				},
			})
			if err == nil {
				t.Fatal("admitted")
			}
			if err.Error() != s.Error {
				t.Errorf("error %q, want %q", err, s.Error)
			}
			want := mine(s.Frames, "l")
			same(t, s.Name, r.wait(t, len(want)), want)
		})
	}
}

func TestVectorsSealedRefusals(t *testing.T) {
	v := load(t)
	in := v.scenario(t, "inbound")
	sr := v.scenario(t, "sealed-refusals")
	// the handshake part of the inbound exchange: the same keys as the TypeScript session the frames were injected into
	hs := in.Frames[:4]
	for _, c := range sr.Cases {
		t.Run(c.Name, func(t *testing.T) {
			r := newReplay("l", hs)
			served := 0
			var mu sync.Mutex
			sess, err := Listen(context.Background(), r, v.id(t, "agent"), ListenOptions{
				Role: "agent", Version: in.Listener.Version, Rand: randOf(t, in.Listener),
				Admit: func(Hello) Verdict {
					return Verdict{OK: true, Handlers: rpc.Handlers{"agent.version": func(*rpc.Call) (any, error) {
						mu.Lock()
						served++
						mu.Unlock()
						return struct {
							Version  string `json:"version"`
							Protocol int    `json:"protocol"`
						}{in.Listener.Version, protocol.Version}, nil
					}}}
				},
			})
			if err != nil {
				t.Fatal(err)
			}
			base := len(r.wait(t, 2))
			for _, f := range c.Inject {
				r.inject([]byte(f))
				time.Sleep(20 * time.Millisecond)
			}
			time.Sleep(50 * time.Millisecond)
			got := r.wait(t, base)[base:]
			mu.Lock()
			n := served
			mu.Unlock()
			wantServed, wantAfter := c.Served, c.After
			if n != wantServed {
				t.Errorf("served %d calls, want %d", n, wantServed)
			}
			same(t, c.Name, got, wantAfter)
			if closed := sess.Peer.Closed(); closed != c.Closed {
				t.Errorf("closed %v, want %v", closed, c.Closed)
			}
		})
	}
}
