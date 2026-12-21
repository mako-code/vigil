// Package wsconn is a WebSocket (github.com/coder/websocket) as the handshake reads and writes it, and the liveness
// both sides keep: a ping every interval, and a connection that brought nothing for twice that ended.
package wsconn

import (
	"context"
	"sync"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"
)

// Conn is one WebSocket.
type Conn struct {
	c       *websocket.Conn
	heard   atomic.Int64
	once    sync.Once
	closing atomic.Bool
	pinging atomic.Bool
}

// New wraps an accepted or dialled connection.
func New(c *websocket.Conn) *Conn {
	w := &Conn{c: c}
	w.heard.Store(time.Now().UnixNano())
	return w
}

// Read is the next whole message; anything that arrives counts as heard.
func (w *Conn) Read(ctx context.Context) ([]byte, error) {
	_, b, err := w.c.Read(ctx)
	if err == nil {
		w.heard.Store(time.Now().UnixNano())
	}
	return b, err
}

// Write sends one text message (Core reads text).
func (w *Conn) Write(ctx context.Context, b []byte) error {
	return w.c.Write(ctx, websocket.MessageText, b)
}

// Close sends a close frame and ends the connection within two seconds, whether or not the peer answers.
func (w *Conn) Close(code int, reason string) {
	w.once.Do(func() {
		w.closing.Store(true)
		go func() { _ = w.c.Close(websocket.StatusCode(code), reason) }()
		time.AfterFunc(2*time.Second, func() { _ = w.c.CloseNow() })
	})
}

// Terminate ends the connection at once, with no closing handshake (a peer that failed the handshake, a dead one). A
// close already on its way is left to finish: it ends the connection within two seconds by itself.
func (w *Conn) Terminate() {
	if w.closing.Load() {
		return
	}
	_ = w.c.CloseNow()
}

// Dead ends the connection at once, close or no close (a peer that stopped answering).
func (w *Conn) Dead() { _ = w.c.CloseNow() }

// SetReadLimit holds each message from now on to n bytes; a longer one ends the connection (1009).
func (w *Conn) SetReadLimit(n int64) { w.c.SetReadLimit(n) }

// Silent is how long nothing came.
func (w *Conn) Silent() time.Duration { return time.Since(time.Unix(0, w.heard.Load())) }

// KeepAlive pings every `every` and ends the connection once nothing came for `within` (no closing handshake a dead
// peer would never answer); onDead is told how long it was silent. It stops when ctx does.
func (w *Conn) KeepAlive(ctx context.Context, every, within time.Duration, onDead func(silent time.Duration)) {
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
		if s := w.Silent(); s > within {
			if onDead != nil {
				onDead(s)
			}
			w.Dead()
			return
		}
		if w.pinging.CompareAndSwap(false, true) {
			go func() {
				defer w.pinging.Store(false)
				pctx, cancel := context.WithTimeout(ctx, within)
				defer cancel()
				if w.c.Ping(pctx) == nil {
					w.heard.Store(time.Now().UnixNano())
				}
			}()
		}
	}
}
