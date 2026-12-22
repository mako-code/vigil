// Package rpc is the RPC both ends speak once a connection is sealed (packages/shared/src/rpc.ts): calls, streamed
// events, answers, cancel, input for a running call, and the RPC's own ping. It is transport-agnostic: give it a
// function that sends one text frame, and feed it the frames that arrive.
package rpc

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strconv"
	"sync"
	"sync/atomic"
	"time"

	"github.com/mako-code/vigil/agent/internal/js"
	"github.com/mako-code/vigil/agent/internal/protocol"
	"github.com/mako-code/vigil/agent/internal/safe"
)

// Error is a call's failure as it travels: words and, when there is one, a code Core acts on.
type Error struct {
	Message string
	Code    string
}

func (e *Error) Error() string { return e.Message }

// Call is one running call, as its handler sees it.
type Call struct {
	// Ctx ends when the caller cancels, the connection drops, or an event was too large to send.
	Ctx    context.Context
	Method string
	// Params is the call's `p` ({} when it gave none).
	Params json.RawMessage

	peer     *Peer
	id       json.RawMessage
	cancel   context.CancelCauseFunc
	handler  Handler
	key      string
	inputsMu sync.Mutex
	inputs   []func(json.RawMessage)
	// input that came before the handler said what to do with it (it starts on its own goroutine)
	early []json.RawMessage
	// early is being handed to its first handler
	catchingUp bool
	// filter, when set, is applied to every event before it is sent (an agent's own secrets are hidden there)
	filter func(any) any
	emitMu sync.Mutex
	// sink takes the events of a call made in process (NewCall), in place of a peer
	sink func(any)
}

// NewCall is a call made in process (a test, or one handler calling another): its events go to sink.
func NewCall(ctx context.Context, method string, params json.RawMessage, sink func(any)) *Call {
	if len(params) == 0 {
		params = json.RawMessage("{}")
	}
	ctx, cancel := context.WithCancelCause(ctx)
	return &Call{Ctx: ctx, Method: method, Params: params, cancel: cancel, sink: sink}
}

// Input hands a call made in process an input frame, as the caller's `in` would.
func (c *Call) Input(d json.RawMessage) { c.input(d) }

// SetEventFilter makes every event this call emits pass through f first.
func (c *Call) SetEventFilter(f func(any) any) { c.filter = f }

// maxEarly is how much input a call keeps before its handler takes it.
const maxEarly = 1024

var errEventTooLarge = errors.New("an event was too large to send")

// Emit streams an event back to the caller. One over EventMax is not sent: the call ends with too_large.
func (c *Call) Emit(d any) error {
	if c.filter != nil {
		d = c.filter(d)
	}
	c.emitMu.Lock()
	defer c.emitMu.Unlock()
	if c.peer == nil {
		if c.sink != nil {
			c.sink(d)
		}
		return nil
	}
	b, err := js.Marshal(evtFrame{T: "evt", ID: c.id, D: d})
	if err != nil {
		return err
	}
	if len(b) > protocol.EventMax {
		c.cancel(errEventTooLarge)
		return &Error{Message: fmt.Sprintf("One event of %s is %s, more than the %s that call may take: not sent", c.Method, mib(len(b)), mib(protocol.EventMax)), Code: "too_large"}
	}
	c.peer.write(b)
	return nil
}

// OnInput registers what to do with input the caller sends while the call runs (called on the reading goroutine:
// it must not block). What came before is handed over first, and what comes meanwhile waits behind it: a terminal's
// keys stay in the order they were typed.
func (c *Call) OnInput(cb func(json.RawMessage)) {
	c.inputsMu.Lock()
	defer c.inputsMu.Unlock()
	c.inputs = append(c.inputs, cb)
	if c.catchingUp {
		return
	}
	c.catchingUp = true
	for len(c.early) > 0 {
		early := c.early
		c.early = nil
		c.inputsMu.Unlock()
		for _, d := range early {
			c.hand(cb, d)
		}
		c.inputsMu.Lock()
	}
	c.catchingUp = false
}

func (c *Call) input(d json.RawMessage) {
	c.inputsMu.Lock()
	if len(c.inputs) == 0 || c.catchingUp {
		if len(c.early) < maxEarly {
			c.early = append(c.early, d)
		}
		c.inputsMu.Unlock()
		return
	}
	cbs := append([]func(json.RawMessage){}, c.inputs...)
	c.inputsMu.Unlock()
	for _, cb := range cbs {
		c.hand(cb, d)
	}
}

// hand gives one input to its callback. It runs on the goroutine that reads the connection: a panic there ends this
// call, as one in its handler does, never the agent.
func (c *Call) hand(cb func(json.RawMessage), d json.RawMessage) {
	if err := safe.Do(func() { cb(d) }); err != nil {
		c.cancel(&inputFailed{err})
	}
}

type inputFailed struct{ error }

func failedIn(method string, err error) error {
	var p *safe.Panic
	if errors.As(err, &p) {
		return fmt.Errorf("the agent failed in %s: %v", method, p.Value)
	}
	return err
}

// Handler answers one call: a result to send as JSON (nil is null) or an error.
type Handler func(c *Call) (any, error)

// Handlers is a peer's table of calls it answers.
type Handlers map[string]Handler

type pending struct {
	m       string
	done    chan struct{}
	result  json.RawMessage
	err     error
	onEvent func(json.RawMessage)
}

// Peer is one side of a sealed connection.
type Peer struct {
	send     func([]byte) error
	handlers atomic.Pointer[Handlers]

	mu      sync.Mutex
	closed  bool
	nextID  int64
	pending map[int64]*pending
	running map[string]*Call
	ctx     context.Context
	stop    context.CancelFunc
}

// New is a peer that sends with send and answers with handlers.
func New(send func([]byte) error, handlers Handlers) *Peer {
	ctx, stop := context.WithCancel(context.Background())
	p := &Peer{send: send, pending: map[int64]*pending{}, running: map[string]*Call{}, nextID: 1, ctx: ctx, stop: stop}
	p.SetHandlers(handlers)
	return p
}

// SetHandlers replaces the table of calls this peer answers.
func (p *Peer) SetHandlers(h Handlers) {
	if h == nil {
		h = Handlers{}
	}
	p.handlers.Store(&h)
}

// Closed says whether the transport went away.
func (p *Peer) Closed() bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.closed
}

// Done ends when the peer is closed.
func (p *Peer) Done() <-chan struct{} { return p.ctx.Done() }

func (p *Peer) write(b []byte) {
	p.mu.Lock()
	closed := p.closed
	p.mu.Unlock()
	if closed {
		return
	}
	// the transport is closing when this fails; Close settles everything
	_ = p.send(b)
}

func (p *Peer) writeFrame(f any) {
	b, err := js.Marshal(f)
	if err != nil {
		return
	}
	p.write(b)
}

type reqFrame struct {
	T  string          `json:"t"`
	ID int64           `json:"id"`
	M  string          `json:"m"`
	P  json.RawMessage `json:"p"`
}
type evtFrame struct {
	T  string          `json:"t"`
	ID json.RawMessage `json:"id,omitempty"`
	D  any             `json:"d"`
}
type resOK struct {
	T  string          `json:"t"`
	ID json.RawMessage `json:"id,omitempty"`
	OK bool            `json:"ok"`
	R  json.RawMessage `json:"r"`
}
type errBody struct {
	Message string `json:"message"`
	Code    string `json:"code,omitempty"`
}
type resErr struct {
	T  string          `json:"t"`
	ID json.RawMessage `json:"id,omitempty"`
	OK bool            `json:"ok"`
	E  errBody         `json:"e"`
}
type idFrame struct {
	T  string `json:"t"`
	ID int64  `json:"id"`
}
type tFrame struct {
	T string `json:"t"`
}

// CallOptions are a call's timeout (0 waits for ever) and what to do with its events.
type CallOptions struct {
	Timeout time.Duration
	OnEvent func(json.RawMessage)
}

// Call makes a call and waits for its answer (an agent makes one: agent.enroll, while it enrols).
func (p *Peer) Call(ctx context.Context, m string, params any, o CallOptions) (json.RawMessage, error) {
	pb, err := js.Marshal(params)
	if err != nil {
		return nil, err
	}
	p.mu.Lock()
	if p.closed {
		p.mu.Unlock()
		return nil, &Error{Message: "Not connected", Code: "disconnected"}
	}
	id := p.nextID
	p.nextID++
	e := &pending{m: m, done: make(chan struct{}), onEvent: o.OnEvent}
	p.pending[id] = e
	p.mu.Unlock()
	p.writeFrame(reqFrame{T: "req", ID: id, M: m, P: pb})
	var timeout <-chan time.Time
	if o.Timeout > 0 {
		t := time.NewTimer(o.Timeout)
		defer t.Stop()
		timeout = t.C
	}
	select {
	case <-e.done:
		return e.result, e.err
	case <-timeout:
		p.forget(id)
		p.writeFrame(idFrame{T: "cancel", ID: id})
		return nil, &Error{Message: fmt.Sprintf("%s timed out after %d s", m, int(math.Round(o.Timeout.Seconds()))), Code: "timeout"}
	case <-ctx.Done():
		p.forget(id)
		p.writeFrame(idFrame{T: "cancel", ID: id})
		return nil, &Error{Message: "Cancelled", Code: "cancelled"}
	}
}

func (p *Peer) forget(id int64) {
	p.mu.Lock()
	delete(p.pending, id)
	p.mu.Unlock()
}

// frame is a received frame's fields, each as it came.
type frame map[string]json.RawMessage

func (f frame) str(k string) (string, bool) {
	raw, ok := f[k]
	if !ok || len(raw) == 0 || raw[0] != '"' {
		return "", false
	}
	var s string
	if json.Unmarshal(raw, &s) != nil {
		return "", false
	}
	return s, true
}

// key is how a call's id is found again, as JavaScript's Map would: numbers by value, strings by text, true, false and
// null by themselves; an object or array is a new key each time (it matches nothing).
func key(raw json.RawMessage) (string, bool) {
	var v any
	if len(raw) == 0 {
		return "u", true
	}
	if json.Unmarshal(raw, &v) != nil {
		return "", false
	}
	switch x := v.(type) {
	case nil:
		return "null", true
	case bool:
		return strconv.FormatBool(x), true
	case float64:
		return "n" + js.NumberString(x), true
	case string:
		return "s" + x, true
	}
	return "", false
}

// echo is the id as JSON.stringify would write it back (an absent id: none, as undefined is left out).
func echo(raw json.RawMessage) json.RawMessage {
	var v any
	if len(raw) == 0 || json.Unmarshal(raw, &v) != nil {
		return nil
	}
	b, err := js.Marshal(v)
	if err != nil {
		return nil
	}
	return b
}

func ownNumber(raw json.RawMessage) (int64, bool) {
	var f float64
	if len(raw) == 0 || json.Unmarshal(raw, &f) != nil || f != math.Trunc(f) {
		return 0, false
	}
	return int64(f), true
}

// Receive takes one frame that arrived (already opened by the sealed channel).
func (p *Peer) Receive(text []byte) { _ = safe.Do(func() { p.receive(text) }) }

func (p *Peer) receive(text []byte) {
	var f frame
	if json.Unmarshal(text, &f) != nil || f == nil {
		return
	}
	t, _ := f.str("t")
	switch t {
	case "req":
		// the call is known (to cancel and to input) before the next frame is read, as the TypeScript side has it
		if c := p.start(f["id"], f["m"], f["p"]); c != nil {
			go p.serve(c)
		}
	case "evt":
		id, ok := ownNumber(f["id"])
		if !ok {
			return
		}
		p.mu.Lock()
		e := p.pending[id]
		p.mu.Unlock()
		if e != nil && e.onEvent != nil {
			e.onEvent(f["d"])
		}
	case "res":
		id, ok := ownNumber(f["id"])
		if !ok {
			return
		}
		p.mu.Lock()
		e := p.pending[id]
		delete(p.pending, id)
		p.mu.Unlock()
		if e == nil {
			return
		}
		if string(f["ok"]) == "true" {
			e.result = f["r"]
			if len(e.result) == 0 {
				e.result = json.RawMessage("null")
			}
		} else {
			var body struct {
				Message any `json:"message"`
				Code    any `json:"code"`
			}
			_ = json.Unmarshal(f["e"], &body)
			msg, isStr := body.Message.(string)
			if !isStr {
				msg = "The call failed"
			}
			code, _ := body.Code.(string)
			e.err = &Error{Message: msg, Code: code}
		}
		close(e.done)
	case "cancel":
		if k, ok := key(f["id"]); ok {
			p.mu.Lock()
			c := p.running[k]
			p.mu.Unlock()
			if c != nil {
				c.cancel(context.Canceled)
			}
		}
	case "in":
		if k, ok := key(f["id"]); ok {
			p.mu.Lock()
			c := p.running[k]
			p.mu.Unlock()
			if c != nil {
				c.input(f["d"])
			}
		}
	case "ping":
		p.writeFrame(tFrame{T: "pong"})
	}
}

func mib(n int) string { return fmt.Sprintf("%.1f MiB", float64(n)/protocol.MiB) }

// start registers a call that arrived; nil when the peer is closed. An unknown method is answered at once.
func (p *Peer) start(idRaw, mRaw, params json.RawMessage) *Call {
	id := echo(idRaw)
	m, isString := frame{"m": mRaw}.str("m")
	hs := *p.handlers.Load()
	var h Handler
	if isString {
		h = hs[m]
	}
	p.mu.Lock()
	closed := p.closed
	p.mu.Unlock()
	if closed {
		return nil
	}
	if h == nil {
		name := ""
		if isString {
			name = js.Slice(m, 80)
		}
		p.writeFrame(resErr{T: "res", ID: id, OK: false, E: errBody{Message: "Unknown method " + name, Code: "unknown_method"}})
		return nil
	}
	ctx, cancel := context.WithCancelCause(p.ctx)
	if len(params) == 0 || string(params) == "null" {
		params = json.RawMessage("{}")
	}
	c := &Call{Ctx: ctx, Method: m, Params: params, peer: p, id: id, cancel: cancel, handler: h}
	if k, keyed := key(idRaw); keyed {
		c.key = k
		p.mu.Lock()
		p.running[k] = c
		p.mu.Unlock()
	}
	return c
}

func (p *Peer) serve(c *Call) {
	m, id, ctx := c.Method, c.id, c.Ctx
	defer c.cancel(nil)
	if c.key != "" {
		defer func() {
			p.mu.Lock()
			if p.running[c.key] == c {
				delete(p.running, c.key)
			}
			p.mu.Unlock()
		}()
	}
	r, err := run(c.handler, c)
	if errors.Is(context.Cause(ctx), errEventTooLarge) && err == nil {
		err = &Error{Message: fmt.Sprintf("One event of %s was more than the %s that call may take: the call stopped", m, mib(protocol.EventMax)), Code: "too_large"}
	}
	var broke *inputFailed
	if errors.As(context.Cause(ctx), &broke) {
		err = failedIn(m, broke.error)
	}
	if err != nil {
		var re *Error
		body := errBody{Message: err.Error()}
		if errors.As(err, &re) {
			body.Code = re.Code
		}
		p.writeFrame(resErr{T: "res", ID: id, OK: false, E: body})
		return
	}
	rb, merr := js.Marshal(r)
	if merr != nil {
		p.writeFrame(resErr{T: "res", ID: id, OK: false, E: errBody{Message: "The answer could not be written: " + merr.Error()}})
		return
	}
	b, _ := js.Marshal(resOK{T: "res", ID: id, OK: true, R: rb})
	// Core drops an answer over what its call may take; the agent says so in words instead of sending it
	if max := protocol.AnswerMaxOf(m); len(b) > max {
		p.writeFrame(resErr{T: "res", ID: id, OK: false, E: errBody{Message: fmt.Sprintf("The agent's answer to %s is %s, more than the %s that call may take: not sent", m, mib(len(b)), mib(max)), Code: "too_large"}})
		return
	}
	p.write(b)
}

// run calls a handler; a panic in one is that call's failure, never the agent's end.
func run(h Handler, c *Call) (r any, err error) {
	if e := safe.Do(func() { r, err = h(c) }); e != nil {
		return nil, failedIn(c.Method, e)
	}
	return r, err
}

// Close is the transport gone: every call this side made fails, every handler's context ends.
func (p *Peer) Close(reason string) {
	p.mu.Lock()
	if p.closed {
		p.mu.Unlock()
		return
	}
	p.closed = true
	pend := p.pending
	p.pending = map[int64]*pending{}
	run := p.running
	p.running = map[string]*Call{}
	p.mu.Unlock()
	for _, e := range pend {
		e.err = &Error{Message: reason, Code: "disconnected"}
		close(e.done)
	}
	for _, c := range run {
		c.cancel(context.Canceled)
	}
	p.stop()
}

// SendPing sends the RPC's own ping frame (the other side answers {t:'pong'}); WebSocket pings are the transport's.
func (p *Peer) SendPing() { p.writeFrame(tFrame{T: "ping"}) }
