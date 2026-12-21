// Package server is how the agent meets Core: it listens for Core (inbound) and/or
// dials it (outbound, again with backoff), shakes hands, serves the sealed connection, and keeps it honest with pings.
package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/coder/websocket"

	"github.com/mako-code/vigil/agent/internal/agent"
	"github.com/mako-code/vigil/agent/internal/handshake"
	"github.com/mako-code/vigil/agent/internal/keys"
	"github.com/mako-code/vigil/agent/internal/protocol"
	"github.com/mako-code/vigil/agent/internal/wsconn"
)

// Unproven is how many sockets that have proven nothing an agent holds at once.
const Unproven = 16

// Server is the agent's side of its connections.
type Server struct {
	A   *agent.Agent
	Log *slog.Logger

	unproven atomic.Int32
	wg       sync.WaitGroup
	mu       sync.Mutex
	conns    map[*wsconn.Conn]bool
}

// New is a server for an agent.
func New(a *agent.Agent, log *slog.Logger) *Server {
	return &Server{A: a, Log: log, conns: map[*wsconn.Conn]bool{}}
}

func (s *Server) track(c *wsconn.Conn, on bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if on {
		s.conns[c] = true
	} else {
		delete(s.conns, c)
	}
}

// Trust is whether this side trusts a Core key; with none trusted yet, the first Core is pinned (and said loudly).
func (s *Server) Trust(pub string) bool {
	ok, pinned, err := s.A.Trust.FirstUse(pub)
	if err != nil {
		s.Log.Error("Could not pin the first Core's key: " + err.Error())
		return false
	}
	if pinned {
		s.Log.Warn("WARNING: no VIGIL_CORE_PUBLIC_KEYS given. Trusting the first Core that connected: " + keys.Fingerprint(pub) + " (pinned in " + s.A.Config.KeysDir + ").")
		s.Log.Warn("Set VIGIL_CORE_PUBLIC_KEYS to Core's key (Settings → Core in Vigil) so no other Core can claim this agent.")
	}
	return ok
}

func (s *Server) keepAlive(ctx context.Context, c *wsconn.Conn) {
	every := protocol.PingEvery(s.A.Config.PingSeconds)
	go c.KeepAlive(ctx, every, 2*every, func(silent time.Duration) {
		s.Log.Warn("Core has not answered for " + strconv.Itoa(int(silent.Round(time.Second).Seconds())) + " s: closing the connection")
	})
}

// ---------------------------------------------------------------- inbound

func network(bind string) string {
	if ip := net.ParseIP(bind); ip != nil {
		if ip.To4() != nil {
			return "tcp4"
		}
		return "tcp6"
	}
	return "tcp"
}

func isUpgrade(r *http.Request) bool {
	return strings.EqualFold(r.Header.Get("Upgrade"), "websocket")
}

// Handler is the listener's HTTP side: /health, and a WebSocket on any path (Core dials any).
func (s *Server) Handler(ctx context.Context) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !isUpgrade(r) {
			if r.URL.Path == "/health" {
				w.Header().Set("content-type", "application/json")
				// no version here (anyone who reaches the port may ask); Core learns it in the signed ready
				b, _ := json.Marshal(map[string]any{"ok": true})
				_, _ = w.Write(b)
				return
			}
			http.NotFound(w, r)
			return
		}
		// Core is no browser; a request that names an Origin is a page, refused before the handshake
		if _, page := r.Header["Origin"]; page {
			http.Error(w, "Forbidden", http.StatusForbidden)
			return
		}
		// sockets that have proven nothing are few at a time
		for {
			n := s.unproven.Load()
			if n >= Unproven {
				http.Error(w, "Service Unavailable", http.StatusServiceUnavailable)
				return
			}
			if s.unproven.CompareAndSwap(n, n+1) {
				break
			}
		}
		var once sync.Once
		proven := func() { once.Do(func() { s.unproven.Add(-1) }) }
		c, err := websocket.Accept(w, r, &websocket.AcceptOptions{InsecureSkipVerify: true, CompressionMode: websocket.CompressionDisabled})
		if err != nil {
			proven()
			return
		}
		s.wg.Add(1)
		defer s.wg.Done()
		s.serveInbound(ctx, wsconn.New(c), r.RemoteAddr, proven)
	})
}

func (s *Server) serveInbound(ctx context.Context, c *wsconn.Conn, from string, proven func()) {
	s.track(c, true)
	defer s.track(c, false)
	cctx, cancel := context.WithCancel(ctx)
	defer cancel()
	sess, err := handshake.Listen(cctx, c, s.A.Identity(), handshake.ListenOptions{
		Role:    "agent",
		Version: s.A.Config.Version,
		Admit: func(h handshake.Hello) handshake.Verdict {
			if h.Role != "core" {
				return handshake.Verdict{Reason: "Only Core may connect"}
			}
			if !s.Trust(h.Pub) {
				return handshake.Verdict{Reason: "This agent does not trust that Core key"}
			}
			return handshake.Verdict{OK: true, Handlers: s.A.Handlers()}
		},
	})
	if err != nil {
		s.Log.Info("Refused a connection: " + handshake.PlainWords(err.Error(), 300))
		// a peer that failed the handshake (timed out, sent garbage) is cut off at once; one that was refused
		// is sent the reject and the close frame, and the socket goes within two seconds
		c.Terminate()
		time.AfterFunc(2*time.Second, proven)
		return
	}
	proven()
	// on the local socket (Core's own agent) there is no host to name
	if host, _, _ := net.SplitHostPort(from); host != "" {
		s.Log.Info("Core connected from " + host + " (" + keys.Fingerprint(sess.PeerPub) + ")")
	} else {
		s.Log.Info("Core connected on the local socket (" + keys.Fingerprint(sess.PeerPub) + ")")
	}
	s.keepAlive(cctx, c)
	select {
	case <-sess.Done:
	case <-ctx.Done():
		sess.Peer.Close("The agent is stopping")
		c.Close(1001, "The agent is stopping")
		<-sess.Done
	}
	c.Terminate()
	s.Log.Info("Core disconnected")
}

// listener is where the agent listens: a unix socket only this user reaches (VIGIL_SOCKET, Core's own agent), or the
// bind address and port.
func (s *Server) listener() (net.Listener, string, error) {
	cfg := s.A.Config
	if cfg.Socket != "" {
		if err := os.MkdirAll(filepath.Dir(cfg.Socket), 0o700); err != nil {
			return nil, "", err
		}
		// a socket a stopped agent left is gone first; anything else of that name is not ours to remove
		if st, err := os.Lstat(cfg.Socket); err == nil {
			if st.Mode()&os.ModeSocket == 0 {
				return nil, "", fmt.Errorf("%s is there and is no socket", cfg.Socket)
			}
			_ = os.Remove(cfg.Socket)
		}
		old := syscall.Umask(0o177)
		ln, err := net.Listen("unix", cfg.Socket)
		syscall.Umask(old)
		if err != nil {
			return nil, "", err
		}
		_ = os.Chmod(cfg.Socket, 0o600)
		return ln, cfg.Socket, nil
	}
	ln, err := net.Listen(network(cfg.Bind), net.JoinHostPort(cfg.Bind, strconv.Itoa(cfg.Port)))
	return ln, cfg.Bind + ":" + strconv.Itoa(cfg.Port), err
}

// Listen serves Core's connections on the agent's bind address and port (or its socket) until ctx ends.
func (s *Server) Listen(ctx context.Context) error {
	ln, where, err := s.listener()
	if err != nil {
		return err
	}
	srv := &http.Server{
		Handler:           s.Handler(ctx),
		ReadHeaderTimeout: 10 * time.Second,
		MaxHeaderBytes:    16 * 1024,
		ErrorLog:          slog.NewLogLogger(s.Log.Handler(), slog.LevelDebug),
	}
	s.Log.Info("Listening for Core on " + where)
	go func() {
		<-ctx.Done()
		sctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		_ = srv.Shutdown(sctx)
	}()
	if err := srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}

// ---------------------------------------------------------------- outbound

// DialsPlain says whether the Core address is not wss:// and not this host (with no Core key, whoever answers there
// would be trusted as Core for good).
func DialsPlain(address string) bool {
	u, err := url.Parse(address)
	if err != nil {
		return false
	}
	switch u.Hostname() {
	case "127.0.0.1", "::1", "localhost":
		return false
	}
	return u.Scheme != "wss"
}

func dialClient() *http.Client {
	return &http.Client{
		// a redirect is never followed, and no proxy is used (the dial goes to the address as given)
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		Transport: &http.Transport{
			Proxy:               nil,
			DialContext:         (&net.Dialer{Timeout: 20 * time.Second, KeepAlive: 30 * time.Second}).DialContext,
			TLSHandshakeTimeout: 20 * time.Second,
		},
	}
}

// Dial connects to Core again and again (backoff 1 s to 30 s) until ctx ends.
func (s *Server) Dial(ctx context.Context) {
	cfg := s.A.Config
	target := strings.TrimRight(cfg.CoreAddress, "/") + "/agent/ws"
	delay := time.Second
	hc := dialClient()
	for ctx.Err() == nil {
		opened := s.dialOnce(ctx, target, hc, &delay)
		if ctx.Err() != nil {
			return
		}
		if opened {
			s.Log.Info("Lost Core; reconnecting")
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(delay):
		}
		delay = min(delay*2, 30*time.Second)
	}
}

func (s *Server) dialOnce(ctx context.Context, target string, hc *http.Client, delay *time.Duration) bool {
	cfg := s.A.Config
	dctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	ws, _, err := websocket.Dial(dctx, target, &websocket.DialOptions{HTTPClient: hc, CompressionMode: websocket.CompressionDisabled})
	cancel()
	if err != nil {
		if ctx.Err() == nil {
			s.Log.Info("Cannot reach Core at " + target + ": " + err.Error())
		}
		return false
	}
	s.wg.Add(1)
	defer s.wg.Done()
	c := wsconn.New(ws)
	s.track(c, true)
	defer s.track(c, false)
	cctx, stop := context.WithCancel(ctx)
	defer stop()
	sess, err := handshake.Dial(cctx, c, s.A.Identity(), handshake.DialOptions{
		Role:          "agent",
		Version:       cfg.Version,
		Name:          cfg.ConnectAs,
		OnboardingKey: cfg.OnboardingKey,
		Trust:         s.Trust,
		Handlers:      s.A.Handlers(),
	})
	if err != nil {
		s.Log.Info("Core refused: " + handshake.PlainWords(err.Error(), 300))
		c.Close(1000, "")
		return true
	}
	*delay = time.Second
	as := sess.Ready.ServerID
	if as == "" {
		as = cfg.ConnectAs
	}
	s.Log.Info("Connected to Core at " + cfg.CoreAddress + " as " + handshake.PlainWords(as, 128))
	s.keepAlive(cctx, c)
	select {
	case <-sess.Done:
	case <-ctx.Done():
		sess.Peer.Close("The agent is stopping")
		c.Close(1001, "The agent is stopping")
		<-sess.Done
	}
	c.Terminate()
	return true
}

// Wait waits (at most `within`) for every connection to end, closing those still open.
func (s *Server) Wait(within time.Duration) {
	s.mu.Lock()
	for c := range s.conns {
		c.Close(1001, "The agent is stopping")
	}
	s.mu.Unlock()
	done := make(chan struct{})
	go func() { s.wg.Wait(); close(done) }()
	select {
	case <-done:
	case <-time.After(within):
	}
}
