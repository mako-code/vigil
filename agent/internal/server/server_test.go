package server

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/mako-code/vigil/agent/internal/agent"
	"github.com/mako-code/vigil/agent/internal/config"
	"github.com/mako-code/vigil/agent/internal/handshake"
	"github.com/mako-code/vigil/agent/internal/keys"
	"github.com/mako-code/vigil/agent/internal/rpc"
	"github.com/mako-code/vigil/agent/internal/wsconn"
)

// logs is what the agent wrote, for assertions.
type logs struct {
	mu sync.Mutex
	b  strings.Builder
}

func (l *logs) Write(p []byte) (int, error) { l.mu.Lock(); defer l.mu.Unlock(); return l.b.Write(p) }
func (l *logs) String() string              { l.mu.Lock(); defer l.mu.Unlock(); return l.b.String() }

type fixture struct {
	t    *testing.T
	core *keys.Identity
	a    *agent.Agent
	srv  *Server
	http *httptest.Server
	url  string
	log  *logs
	ctx  context.Context
}

// start runs an agent's listener (Docker off) that trusts `trusted` (none: the first Core).
func start(t *testing.T, env map[string]string, trusted ...*keys.Identity) *fixture {
	t.Helper()
	dir := t.TempDir()
	base := map[string]string{"VIGIL_ROOT_DIR": dir, "VIGIL_DOCKER": "off", "VIGIL_BIND": "127.0.0.1"}
	var ks []string
	for _, k := range trusted {
		ks = append(ks, k.Pub)
	}
	if len(ks) > 0 {
		base["VIGIL_CORE_PUBLIC_KEYS"] = strings.Join(ks, ",")
	}
	for k, v := range env {
		base[k] = v
	}
	cfg, err := config.Read(func(k string) (string, bool) { v, ok := base[k]; return v, ok })
	if err != nil {
		t.Fatal(err)
	}
	l := &logs{}
	log := slog.New(slog.NewTextHandler(l, nil))
	a, err := agent.New(cfg, log)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	srv := New(a, log)
	hs := httptest.NewServer(srv.Handler(ctx))
	t.Cleanup(func() { cancel(); hs.CloseClientConnections(); hs.Close() })
	core, _ := keys.Generate(nil)
	return &fixture{t: t, core: core, a: a, srv: srv, http: hs, url: "ws" + strings.TrimPrefix(hs.URL, "http"), log: l, ctx: ctx}
}

func (f *fixture) open(h http.Header) (*wsconn.Conn, *http.Response, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	c, res, err := websocket.Dial(ctx, f.url, &websocket.DialOptions{HTTPHeader: h})
	if err != nil {
		return nil, res, err
	}
	return wsconn.New(c), res, nil
}

// dialAs is Core dialling the agent with id (this protocol unless said).
func (f *fixture) dialAs(id *keys.Identity, o handshake.DialOptions) (*handshake.Session, *wsconn.Conn, error) {
	c, _, err := f.open(nil)
	if err != nil {
		return nil, nil, err
	}
	if o.Role == "" {
		o.Role = "core"
	}
	o.Version = "0.1.0"
	if o.Trust == nil {
		o.Trust = func(string) bool { return true }
	}
	s, err := handshake.Dial(context.Background(), c, id, o)
	return s, c, err
}

func TestRefusals(t *testing.T) {
	core, _ := keys.Generate(nil)
	stranger, _ := keys.Generate(nil)
	f := start(t, nil, core)
	cases := []struct {
		name string
		id   *keys.Identity
		o    handshake.DialOptions
		want string
	}{
		{"unknown Core key", stranger, handshake.DialOptions{}, "Rejected: This agent does not trust that Core key"},
		{"old protocol", core, handshake.DialOptions{Protocol: 3}, "Rejected: The Core speaks protocol 3; this side speaks protocol 4 only: upgrade Core to this agent's version"},
		{"newer protocol", core, handshake.DialOptions{Protocol: 5}, "Rejected: The Core speaks protocol 5; this side speaks protocol 4 only: upgrade this agent to Core's version"},
		{"same role", core, handshake.DialOptions{Role: "agent"}, "Rejected: Same role"},
		{"Core does not trust the agent", core, handshake.DialOptions{Trust: func(string) bool { return false }}, "The other side presented a key this side does not trust"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			_, _, err := f.dialAs(c.id, c.o)
			if err == nil || err.Error() != c.want {
				t.Fatalf("got %v, want %q", err, c.want)
			}
		})
	}
	// and the right Core still gets in
	s, _, err := f.dialAs(core, handshake.DialOptions{})
	if err != nil {
		t.Fatal(err)
	}
	r, err := s.Peer.Call(context.Background(), "agent.version", map[string]any{}, rpc.CallOptions{Timeout: 5 * time.Second})
	if err != nil || !strings.Contains(string(r), `"protocol":4`) {
		t.Fatalf("agent.version: %s %v", r, err)
	}
}

func TestBrowserPageRefused(t *testing.T) {
	// even on loopback with no Core key, a request with an Origin never reaches the handshake
	f := start(t, nil)
	_, res, err := f.open(http.Header{"Origin": {"http://evil.example"}})
	if err == nil || res == nil || res.StatusCode != http.StatusForbidden {
		t.Fatalf("a page was let in: %v %v", res, err)
	}
	if len(f.a.Trust.Trusted()) != 0 {
		t.Fatal("a page's key was pinned")
	}
}

func TestUnprovenSocketsAreFew(t *testing.T) {
	f := start(t, nil, func() *keys.Identity { k, _ := keys.Generate(nil); return k }())
	var held []*wsconn.Conn
	for i := 0; i < Unproven; i++ {
		c, _, err := f.open(nil)
		if err != nil {
			t.Fatalf("socket %d: %v", i, err)
		}
		held = append(held, c)
	}
	_, res, err := f.open(nil)
	if err == nil || res == nil || res.StatusCode != http.StatusServiceUnavailable {
		t.Fatalf("socket %d was taken: %v %v", Unproven+1, res, err)
	}
	for _, c := range held {
		c.Terminate()
	}
	// once they are gone, a socket is taken again
	deadline := time.Now().Add(5 * time.Second)
	for {
		c, _, err := f.open(nil)
		if err == nil {
			c.Terminate()
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("no socket after the others went: %v", err)
		}
		time.Sleep(50 * time.Millisecond)
	}
}

// raw is a WebSocket upgrade by hand, for bytes no client library would send.
func raw(t *testing.T, f *fixture) (net.Conn, *bufio.Reader) {
	t.Helper()
	c, err := net.Dial("tcp", strings.TrimPrefix(f.http.URL, "http://"))
	if err != nil {
		t.Fatal(err)
	}
	_, _ = io.WriteString(c, "GET / HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n")
	r := bufio.NewReader(c)
	res, err := http.ReadResponse(r, nil)
	if err != nil || res.StatusCode != http.StatusSwitchingProtocols {
		t.Fatalf("upgrade: %v %v", res, err)
	}
	return c, r
}

func TestCrashShapedFrames(t *testing.T) {
	// two bytes that are no WebSocket frame, from someone who proved nothing, do not end the agent
	core, _ := keys.Generate(nil)
	f := start(t, nil, core)
	for _, b := range [][]byte{{0xf1, 0x00}, {0x81}, {0x81, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff}, {0x88, 0x80, 0, 0, 0, 0}, {0x0f, 0x80, 1, 2, 3, 4}} {
		c, _ := raw(t, f)
		_, _ = c.Write(b)
		_ = c.SetReadDeadline(time.Now().Add(2 * time.Second))
		_, _ = io.ReadAll(c)
		c.Close()
	}
	if _, _, err := f.dialAs(core, handshake.DialOptions{}); err != nil {
		t.Fatalf("the agent is gone after crash-shaped frames: %v", err)
	}
}

func TestOversizedAndPiledFrames(t *testing.T) {
	core, _ := keys.Generate(nil)
	f := start(t, nil, core)
	ctx := context.Background()
	readClose := func(c *wsconn.Conn) websocket.StatusCode {
		rctx, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()
		for {
			if _, err := c.Read(rctx); err != nil {
				return websocket.CloseStatus(err)
			}
		}
	}
	// a first message over 64 KiB: the socket's own limit (1009)
	c, _, _ := f.open(nil)
	_ = c.Write(ctx, []byte(`{"t":"hello","name":"`+strings.Repeat("n", 70*1024)+`"}`))
	if code := readClose(c); code != websocket.StatusMessageTooBig {
		t.Errorf("a 70 KiB first message: closed with %v", code)
	}
	// a frame over 16 KiB: the handshake's (4000)
	c, _, _ = f.open(nil)
	_ = c.Write(ctx, []byte(`{"t":"hello","name":"`+strings.Repeat("n", 17*1024)+`"}`))
	if code := readClose(c); code != 4000 {
		t.Errorf("a 17 KiB frame: closed with %v", code)
	}
	// a pile of hellos: the second is no auth, and the agent refuses
	c, _, _ = f.open(nil)
	for i := 0; i < 8; i++ {
		_ = c.Write(ctx, []byte(`{"t":"hello","role":"core","pub":"`+core.Pub+`","nonce":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=","eph":"MCowBQYDK2VuAyEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=","version":"x","protocol":4}`))
	}
	if code := readClose(c); code != 4001 {
		t.Errorf("a pile of hellos: closed with %v", code)
	}
	if _, _, err := f.dialAs(core, handshake.DialOptions{}); err != nil {
		t.Fatalf("the agent is gone: %v", err)
	}
}

func TestSealedChannelEndsOnABadFrame(t *testing.T) {
	core, _ := keys.Generate(nil)
	f := start(t, nil, core)
	for _, bad := range []string{"not base64 at all", "AAAA", `{"t":"req","id":1,"m":"agent.version","p":{}}`, strings.Repeat("A", 40)} {
		s, c, err := f.dialAs(core, handshake.DialOptions{})
		if err != nil {
			t.Fatal(err)
		}
		_ = c.Write(context.Background(), []byte(bad))
		select {
		case <-s.Done:
		case <-time.After(5 * time.Second):
			t.Fatalf("the agent kept a connection that sent %q", bad)
		}
	}
}

func TestHalfOpenConnectionEnds(t *testing.T) {
	// Core stops answering (a relay that passes nothing more, closes nothing): the agent ends it
	core, _ := keys.Generate(nil)
	f := start(t, map[string]string{"VIGIL_PING_SECONDS": "1"}, core)
	ln, _ := net.Listen("tcp", "127.0.0.1:0")
	defer ln.Close()
	var frozen sync.WaitGroup
	frozen.Add(1)
	freeze := make(chan struct{})
	upClosed := make(chan struct{})
	go func() {
		down, err := ln.Accept()
		if err != nil {
			return
		}
		up, _ := net.Dial("tcp", strings.TrimPrefix(f.http.URL, "http://"))
		pipe := func(dst, src net.Conn, closeUp bool) {
			buf := make([]byte, 32*1024)
			for {
				n, err := src.Read(buf)
				if err != nil {
					if closeUp {
						close(upClosed)
					}
					return
				}
				select {
				case <-freeze:
					continue // swallowed
				default:
				}
				_, _ = dst.Write(buf[:n])
			}
		}
		go pipe(up, down, false)
		pipe(down, up, true)
	}()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	wc, _, err := websocket.Dial(ctx, "ws://"+ln.Addr().String(), nil)
	if err != nil {
		t.Fatal(err)
	}
	c := wsconn.New(wc)
	if _, err := handshake.Dial(context.Background(), c, core, handshake.DialOptions{Role: "core", Version: "x", Trust: func(string) bool { return true }}); err != nil {
		t.Fatal(err)
	}
	close(freeze)
	t0 := time.Now()
	select {
	case <-upClosed:
		if d := time.Since(t0); d > 4*time.Second {
			t.Errorf("ended after %v, more than three intervals", d)
		}
	case <-time.After(8 * time.Second):
		t.Fatal("the agent kept a connection whose Core stopped answering")
	}
	if !strings.Contains(f.log.String(), "Core has not answered for") {
		t.Errorf("the agent did not say why: %s", f.log.String())
	}
}

func TestFirstCoreIsPinnedOnLoopbackOnly(t *testing.T) {
	f := start(t, nil)
	first, _ := keys.Generate(nil)
	second, _ := keys.Generate(nil)
	if _, _, err := f.dialAs(first, handshake.DialOptions{}); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(f.log.String(), "Trusting the first Core that connected: "+keys.Fingerprint(first.Pub)) {
		t.Errorf("no warning: %s", f.log.String())
	}
	if _, _, err := f.dialAs(second, handshake.DialOptions{}); err == nil || !strings.Contains(err.Error(), "does not trust that Core key") {
		t.Fatalf("a second Core got in: %v", err)
	}
	b, err := os.ReadFile(filepath.Join(f.a.Config.KeysDir, "trusted_core_keys"))
	if err != nil || strings.TrimSpace(string(b)) != first.Pub {
		t.Fatalf("pinned %q %v", b, err)
	}
	st, _ := os.Stat(filepath.Join(f.a.Config.KeysDir, "trusted_core_keys"))
	if st.Mode().Perm() != 0o600 {
		t.Errorf("trusted_core_keys is %v", st.Mode().Perm())
	}
}

func TestHealthAndNotFound(t *testing.T) {
	f := start(t, nil)
	res, err := http.Get(f.http.URL + "/health")
	if err != nil {
		t.Fatal(err)
	}
	var h map[string]any
	_ = json.NewDecoder(res.Body).Decode(&h)
	res.Body.Close()
	// ok and nothing else (no version for whoever reaches the port)
	if h["ok"] != true || len(h) != 1 {
		t.Errorf("/health: %v", h)
	}
	res, _ = http.Get(f.http.URL + "/anything")
	if res.StatusCode != http.StatusNotFound {
		t.Errorf("/anything: %d", res.StatusCode)
	}
}

func TestDialsPlain(t *testing.T) {
	for addr, want := range map[string]bool{"ws://vigil.internal:9120": true, "wss://vigil.example.com": false, "ws://127.0.0.1:9120": false, "ws://[::1]:9120": false, "ws://localhost:9120": false, "http://vigil.internal": true, "https://vigil.internal": true} {
		if got := DialsPlain(addr); got != want {
			t.Errorf("DialsPlain(%q) = %v, want %v", addr, got, want)
		}
	}
}
