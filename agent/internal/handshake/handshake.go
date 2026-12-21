// Package handshake is protocol 4's mutual Ed25519 handshake and the sealed channel after it, byte for byte as
// packages/shared/src/node/handshake.ts does them (docs/AGENT_PROTOCOL.md):
//
//	dialer   → hello { role, pub, nonce: n1, eph: E1, name?, enroll?, version, protocol }
//	listener → hello { role, pub, nonce: n2, eph: E2, protocol }             (no signature yet, no version)
//	dialer   → auth  { sig: sign(dialerKey, T('dialer')) }
//	listener   verifies, decides whether to admit the dialer, then
//	listener → ready { sig: sign(listenerKey, T('listener', ready)), server_id?, enroll?, version }
//	dialer     verifies the listener's signature and whether it trusts its key
//
// T is SHA-256 over length-prefixed fields: the label, the side, the dialer's role, key, nonce, ephemeral key,
// protocol, version, name and whether it asked to enrol, the listener's role, key, nonce, ephemeral key, protocol and
// version and, for the listener's signature, what its ready says. Both sides then derive one AES-256-GCM key per
// direction from X25519(E1, E2) with HKDF-SHA256 (salt T('dialer'), an info per direction), and every frame after
// `ready` is base64(counter ‖ ciphertext ‖ tag), its counter exactly the one after the last.
package handshake

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"math"
	"sync"
	"time"

	"github.com/mako-code/vigil/agent/internal/js"
	"github.com/mako-code/vigil/agent/internal/keys"
	"github.com/mako-code/vigil/agent/internal/protocol"
	"github.com/mako-code/vigil/agent/internal/rpc"
)

// Transport is one WebSocket as the handshake needs it.
type Transport interface {
	// Read is the next whole message (text or binary).
	Read(ctx context.Context) ([]byte, error)
	// Write sends one text message.
	Write(ctx context.Context, data []byte) error
	// Close sends a close frame with this code and reason and ends the connection soon; it does not wait.
	Close(code int, reason string)
	// SetReadLimit holds every message from now on to n bytes; a longer one ends the connection.
	SetReadLimit(n int64)
}

// Hello is a peer's hello, once it is known to be well formed.
type Hello struct {
	Role     string
	Pub      string
	Nonce    string
	Eph      string
	Name     string
	Enroll   bool
	Version  string
	Protocol int
}

// Ready is what the listener's ready said (words a peer chose, made plain).
type Ready struct {
	ServerID string
	// Version is the listener's version: said only here, signed, to a dialer it admitted.
	Version string
}

// Session is a proven, sealed connection.
type Session struct {
	Peer      *rpc.Peer
	PeerPub   string
	PeerHello Hello
	Ready     Ready
	// Done ends when the connection does.
	Done <-chan struct{}
}

// ---------------------------------------------------------------- frames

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

func (f frame) t() string { s, _ := f.str("t"); return s }

// protocolOurs says whether `protocol` is the number this side speaks (4.0 is 4; "4" is not).
func (f frame) protocolOurs() bool {
	var n float64
	raw := f["protocol"]
	return len(raw) > 0 && raw[0] != '"' && json.Unmarshal(raw, &n) == nil && n == protocol.Version
}

var errClosed = errors.New("Connection closed during handshake")
var errTimeout = errors.New("Handshake timed out")

// next reads the next frame of the handshake, as frames() does: a frame over 16 KiB ends the connection; one that is
// not JSON, or JSON that is not an object, is passed over; each step waits `step` at most.
func next(ctx context.Context, t Transport, step time.Duration) (frame, error) {
	deadline := time.Now().Add(step)
	for {
		rctx, cancel := context.WithDeadline(ctx, deadline)
		b, err := t.Read(rctx)
		cancel()
		if err != nil {
			if time.Now().After(deadline) && ctx.Err() == nil {
				return nil, errTimeout
			}
			return nil, errClosed
		}
		if len(b) > protocol.HandshakeFrameMax {
			t.Close(4000, "oversized handshake frame")
			return nil, errClosed
		}
		var v any
		if json.Unmarshal(b, &v) != nil {
			continue
		}
		switch v.(type) {
		case map[string]any:
			var f frame
			if json.Unmarshal(b, &f) != nil {
				continue
			}
			return f, nil
		case []any:
			// an array is an object to JavaScript: a frame with no `t`
			return frame{}, nil
		}
	}
}

func text(s string, ok bool, max int) bool {
	if !ok || js.Len(s) > max {
		return false
	}
	for i := 0; i < len(s); i++ {
		if s[i] < 0x20 || s[i] == 0x7f {
			return false
		}
	}
	return true
}

// wellFormed is a hello this side will work with: every field the type it says, short, free of
// control characters, and no onboarding key. A dialer's hello says its version; a listener's says none (it goes
// to whoever reaches the port).
func wellFormed(f frame, fromDialer bool) (Hello, bool) {
	var h Hello
	if f.t() != "hello" {
		return h, false
	}
	if _, has := f["onboarding_key"]; has {
		return h, false
	}
	role, _ := f.str("role")
	if role != "core" && role != "agent" {
		return h, false
	}
	pub, okp := f.str("pub")
	if !text(pub, okp, 200) || js.Len(pub) < 40 {
		return h, false
	}
	nonce, okn := f.str("nonce")
	if !okn || len(js.B64Decode(nonce)) != protocol.NonceBytes {
		return h, false
	}
	eph, oke := f.str("eph")
	if !text(eph, oke, 200) {
		return h, false
	}
	name := ""
	if raw, has := f["name"]; has && string(raw) != "null" {
		n, okName := f.str("name")
		if !text(n, okName, 128) {
			return h, false
		}
		name = n
	}
	version := ""
	if _, has := f["version"]; has != fromDialer {
		return h, false
	}
	if fromDialer {
		v, okv := f.str("version")
		if !text(v, okv, 64) {
			return h, false
		}
		version = v
	}
	var pn float64
	if raw := f["protocol"]; len(raw) == 0 || raw[0] == '"' || json.Unmarshal(raw, &pn) != nil || pn != math.Trunc(pn) || math.IsInf(pn, 0) {
		return h, false
	}
	enroll := false
	if raw, has := f["enroll"]; has {
		switch string(raw) {
		case "true":
			enroll = true
		case "false":
		default:
			return h, false
		}
	}
	return Hello{Role: role, Pub: pub, Nonce: nonce, Eph: eph, Name: name, Enroll: enroll, Version: version, Protocol: int(pn)}, true
}

// ---------------------------------------------------------------- the transcript and the channel keys

// readySaid is what a ready says beside its signature: part of what the listener signs. Absent and
// empty are the same.
type readySaid struct {
	ServerID string
	Enroll   bool
	Version  string
}

// transcript is what a side signs: every field its UTF-8 length (four bytes, big-endian) and its bytes, so no two
// exchanges encode alike whatever a field holds. ready is part of the listener's only.
func transcript(side string, a, b Hello, ready *readySaid) []byte {
	said := func(h Hello) []string {
		return []string{h.Role, h.Pub, h.Nonce, h.Eph, js.NumberString(float64(h.Protocol)), h.Version}
	}
	flag := func(on bool) string {
		if on {
			return "1"
		}
		return "0"
	}
	parts := []string{protocol.Label, side}
	parts = append(parts, said(a)...)
	parts = append(parts, a.Name, flag(a.Enroll))
	parts = append(parts, said(b)...)
	if side == "listener" {
		r := readySaid{}
		if ready != nil {
			r = *ready
		}
		parts = append(parts, r.ServerID, flag(r.Enroll), r.Version)
	}
	h := sha256.New()
	var n [4]byte
	for _, p := range parts {
		binary.BigEndian.PutUint32(n[:], uint32(len(p)))
		h.Write(n[:])
		h.Write([]byte(p))
	}
	return h.Sum(nil)
}

// heardReady is a ready this side will work with: a version, and a server's name that is absent or short plain text.
func heardReady(f frame) (readySaid, bool) {
	var r readySaid
	if f.t() != "ready" {
		return r, false
	}
	opt := func(k string, max int) (string, bool) {
		if _, has := f[k]; !has {
			return "", true
		}
		s, ok := f.str(k)
		return s, text(s, ok, max)
	}
	var ok bool
	if r.ServerID, ok = opt("server_id", 128); !ok {
		return r, false
	}
	if _, has := f["version"]; !has {
		return r, false
	}
	if r.Version, ok = opt("version", 64); !ok || r.Version == "" {
		return r, false
	}
	if raw, has := f["enroll"]; has {
		switch string(raw) {
		case "true":
			r.Enroll = true
		case "false":
		default:
			return r, false
		}
	}
	return r, true
}

type ephemeral struct {
	priv *ecdh.PrivateKey
	pub  string
}

func newEphemeral(r io.Reader) (*ephemeral, error) {
	raw := make([]byte, 32)
	if _, err := io.ReadFull(r, raw); err != nil {
		return nil, err
	}
	priv, err := ecdh.X25519().NewPrivateKey(raw)
	if err != nil {
		return nil, err
	}
	der, err := x509.MarshalPKIXPublicKey(priv.PublicKey())
	if err != nil {
		return nil, err
	}
	return &ephemeral{priv: priv, pub: js.B64(der)}, nil
}

func newNonce(r io.Reader) (string, error) {
	b := make([]byte, protocol.NonceBytes)
	if _, err := io.ReadFull(r, b); err != nil {
		return "", err
	}
	return js.B64(b), nil
}

// channelKeys derives the two directions' keys: HKDF-SHA256(X25519(mine, theirs), salt T('dialer')), each with its
// own info (the label and the direction).
func channelKeys(mine *ephemeral, peerEph string, t []byte) (d2l, l2d []byte, err error) {
	k, err := x509.ParsePKIXPublicKey(js.B64Decode(peerEph))
	if err != nil {
		return nil, nil, err
	}
	pub, ok := k.(*ecdh.PublicKey)
	if !ok || pub.Curve() != ecdh.X25519() {
		return nil, nil, errors.New("the ephemeral key is not an X25519 key")
	}
	shared, err := mine.priv.ECDH(pub)
	if err != nil {
		return nil, nil, err
	}
	if d2l, err = hkdf.Key(sha256.New, shared, t, protocol.Label+" d2l", 32); err != nil {
		return nil, nil, err
	}
	if l2d, err = hkdf.Key(sha256.New, shared, t, protocol.Label+" l2d", 32); err != nil {
		return nil, nil, err
	}
	return d2l, l2d, nil
}

// ---------------------------------------------------------------- the sealed channel

type channel struct {
	send, recv cipher.AEAD
	mu         sync.Mutex
	out        uint64
	in         uint64
}

func newChannel(sendKey, recvKey []byte) (*channel, error) {
	mk := func(k []byte) (cipher.AEAD, error) {
		b, err := aes.NewCipher(k)
		if err != nil {
			return nil, err
		}
		return cipher.NewGCM(b)
	}
	s, err := mk(sendKey)
	if err != nil {
		return nil, err
	}
	r, err := mk(recvKey)
	if err != nil {
		return nil, err
	}
	return &channel{send: s, recv: r}, nil
}

// seal is base64(iv ‖ ciphertext ‖ tag), the iv four zero bytes and the frame's counter (from 1), big-endian. The
// caller holds mu so that counters go on the wire in order.
func (c *channel) seal(plain []byte) string {
	c.out++
	iv := make([]byte, 12)
	binary.BigEndian.PutUint64(iv[4:], c.out)
	return js.B64(c.send.Seal(iv, iv, plain, nil))
}

var errBadFrame = errors.New("bad frame")

// open reads one sealed frame. Its counter must be the one after the last (the first is 1): a frame replayed,
// reordered or dropped on the way ends the connection (docs/AGENT_PROTOCOL.md › The sealed channel).
func (c *channel) open(text []byte) ([]byte, error) {
	raw := js.B64Decode(string(text))
	if len(raw) < 28 {
		return nil, errBadFrame
	}
	iv := raw[:12]
	n := binary.BigEndian.Uint64(iv[4:])
	if n != c.in+1 {
		return nil, errBadFrame
	}
	plain, err := c.recv.Open(nil, iv, raw[12:], nil)
	if err != nil {
		return nil, errBadFrame
	}
	c.in = n
	return plain, nil
}

// bind starts the sealed channel over t: what goes out is sealed with one key, what comes in opened with the other.
// Its reader runs until the connection ends; then the peer closes.
func bind(ctx context.Context, t Transport, handlers rpc.Handlers, sendKey, recvKey []byte, enrolling bool) (*rpc.Peer, <-chan struct{}, error) {
	ch, err := newChannel(sendKey, recvKey)
	if err != nil {
		return nil, nil, err
	}
	// a dialer that is only enrolling has proven a key nobody knows: its messages stay small
	if !enrolling {
		t.SetReadLimit(protocol.SocketPayloadMax)
	}
	cctx, stop := context.WithCancel(ctx)
	peer := rpc.New(func(b []byte) error {
		ch.mu.Lock()
		defer ch.mu.Unlock()
		return t.Write(cctx, []byte(ch.seal(b)))
	}, handlers)
	done := make(chan struct{})
	go func() {
		defer close(done)
		defer stop()
		for {
			b, err := t.Read(cctx)
			if err != nil {
				peer.Close("Connection closed")
				return
			}
			plain, err := ch.open(b)
			if err != nil {
				// a frame that does not open is an attack or a broken link: the connection ends
				t.Close(4004, "bad frame")
				peer.Close("Connection closed")
				return
			}
			peer.Receive(plain)
		}
	}()
	go func() {
		// the peer closed on its own (the owner ended it): the reader stops too
		<-peer.Done()
		stop()
	}()
	return peer, done, nil
}

// ---------------------------------------------------------------- the two sides

type helloOut struct {
	T        string `json:"t"`
	Role     string `json:"role"`
	Pub      string `json:"pub"`
	Nonce    string `json:"nonce"`
	Eph      string `json:"eph"`
	Name     string `json:"name,omitempty"`
	Enroll   *bool  `json:"enroll,omitempty"`
	Version  string `json:"version,omitempty"`
	Protocol int    `json:"protocol"`
}
type authOut struct {
	T   string `json:"t"`
	Sig string `json:"sig"`
}
type readyOut struct {
	T        string `json:"t"`
	Sig      string `json:"sig"`
	ServerID string `json:"server_id,omitempty"`
	Enroll   *bool  `json:"enroll,omitempty"`
	Version  string `json:"version"`
}
type rejectOut struct {
	T      string `json:"t"`
	Reason string `json:"reason"`
}

func send(ctx context.Context, t Transport, v any) error {
	b, err := js.Marshal(v)
	if err != nil {
		return err
	}
	return t.Write(ctx, b)
}

func otherRole(role string) string {
	if role == "core" {
		return "agent"
	}
	return "core"
}

func rejected(f frame) error {
	return errors.New("Rejected: " + PlainWords(js.String(f["reason"]), 300))
}

// DialOptions are the dialing side's: who it is and whom it trusts.
type DialOptions struct {
	Role    string
	Version string
	Name    string
	// OnboardingKey is sent only over the sealed channel, to a listener whose key this side trusts, and only when it
	// asks.
	OnboardingKey string
	Trust         func(pub string) bool
	Handlers      rpc.Handlers
	// Rand is where the ephemeral key and the nonce come from (crypto/rand unless a test fixes them).
	Rand io.Reader
	// Protocol is the number this side says (tests only: what a peer of another protocol would).
	Protocol int
	// Step is how long each step waits (10 s).
	Step time.Duration
	// EnrollTimeout is how long agent.enroll may take (20 s).
	EnrollTimeout time.Duration
}

// Dial is the side that opened the socket.
func Dial(ctx context.Context, t Transport, me *keys.Identity, o DialOptions) (*Session, error) {
	if o.Rand == nil {
		o.Rand = rand.Reader
	}
	if o.Step == 0 {
		o.Step = protocol.HandshakeStep
	}
	if o.EnrollTimeout == 0 {
		o.EnrollTimeout = 20 * time.Second
	}
	if o.Protocol == 0 {
		o.Protocol = protocol.Version
	}
	t.SetReadLimit(protocol.HandshakePayloadMax)
	eph, err := newEphemeral(o.Rand)
	if err != nil {
		return nil, err
	}
	nonce, err := newNonce(o.Rand)
	if err != nil {
		return nil, err
	}
	mine := Hello{Role: o.Role, Pub: me.Pub, Nonce: nonce, Eph: eph.pub, Name: o.Name, Enroll: o.OnboardingKey != "", Version: o.Version, Protocol: o.Protocol}
	out := helloOut{T: "hello", Role: mine.Role, Pub: mine.Pub, Nonce: mine.Nonce, Eph: mine.Eph, Name: mine.Name, Version: mine.Version, Protocol: mine.Protocol}
	if mine.Enroll {
		out.Enroll = &mine.Enroll
	}
	if err := send(ctx, t, out); err != nil {
		return nil, errClosed
	}
	f, err := next(ctx, t, o.Step)
	if err != nil {
		return nil, err
	}
	if f.t() == "reject" {
		return nil, rejected(f)
	}
	if f.t() == "hello" && !f.protocolOurs() {
		t.Close(4002, "protocol")
		return nil, errors.New(protocol.Refusal(f["protocol"], otherRole(o.Role)))
	}
	hello, ok := wellFormed(f, false)
	if !ok {
		return nil, errors.New("Unexpected handshake frame")
	}
	if hello.Role == o.Role {
		return nil, errors.New("The other side claims the same role")
	}
	if err := send(ctx, t, authOut{T: "auth", Sig: js.B64(me.Sign(transcript("dialer", mine, hello, nil)))}); err != nil {
		return nil, errClosed
	}
	r, err := next(ctx, t, o.Step)
	if err != nil {
		return nil, err
	}
	if r.t() == "reject" {
		return nil, rejected(r)
	}
	// what ready says is part of what the listener signed
	sig, _ := r.str("sig")
	heard, okReady := heardReady(r)
	if !okReady || !keys.Verify(hello.Pub, transcript("listener", mine, hello, &heard), sig) {
		t.Close(4001, "bad signature")
		return nil, errors.New("The other side failed to prove its key")
	}
	if o.Trust == nil || !o.Trust(hello.Pub) {
		t.Close(4003, "untrusted key")
		return nil, errors.New("The other side presented a key this side does not trust")
	}
	d2l, l2d, err := channelKeys(eph, hello.Eph, transcript("dialer", mine, hello, nil))
	if err != nil {
		return nil, err
	}
	peer, done, err := bind(ctx, t, o.Handlers, d2l, l2d, false)
	if err != nil {
		return nil, err
	}
	said := Ready{ServerID: PlainWords(heard.ServerID, 128), Version: PlainWords(heard.Version, 64)}
	if heard.Enroll && o.OnboardingKey != "" {
		// the listener is proven and trusted, the channel sealed: now, and only now, the onboarding key
		res, err := peer.Call(ctx, "agent.enroll", map[string]string{"onboarding_key": o.OnboardingKey}, rpc.CallOptions{Timeout: o.EnrollTimeout})
		if err != nil {
			peer.Close("Not enrolled")
			t.Close(4003, "not enrolled")
			return nil, errors.New("Rejected: " + PlainWords(err.Error(), 300))
		}
		var got struct {
			ServerID any `json:"server_id"`
		}
		if json.Unmarshal(res, &got) == nil {
			if s, ok := got.ServerID.(string); ok {
				said.ServerID = PlainWords(s, 128)
			}
		}
	}
	return &Session{Peer: peer, PeerPub: hello.Pub, PeerHello: hello, Ready: said, Done: done}, nil
}

// Verdict is what the listener's owner decides about a proven dialer.
type Verdict struct {
	OK       bool
	Reason   string
	ServerID string
	// Enroll: the dialer's key is proven but unknown and it says it holds an onboarding key; the session opens with
	// Handlers (one call, agent.enroll) and its messages held small.
	Enroll   bool
	Handlers rpc.Handlers
}

// ListenOptions are the listening side's.
type ListenOptions struct {
	Role    string
	Version string
	// Admit sees the dialer's proven hello and decides.
	Admit func(Hello) Verdict
	Rand  io.Reader
	Step  time.Duration
}

// RefusedError is a handshake this side refused, with the close code it sent.
type RefusedError struct {
	Code   int
	Reason string
}

func (e *RefusedError) Error() string { return e.Reason }

// Listen is the side that accepted the socket.
func Listen(ctx context.Context, t Transport, me *keys.Identity, o ListenOptions) (*Session, error) {
	if o.Rand == nil {
		o.Rand = rand.Reader
	}
	if o.Step == 0 {
		o.Step = protocol.HandshakeStep
	}
	t.SetReadLimit(protocol.HandshakePayloadMax)
	f, err := next(ctx, t, o.Step)
	if err != nil {
		return nil, err
	}
	refuse := func(code int, reason string) error {
		_ = send(ctx, t, rejectOut{T: "reject", Reason: reason})
		t.Close(code, protocol.CloseReason(reason))
		return &RefusedError{Code: code, Reason: reason}
	}
	if f.t() != "hello" {
		return nil, refuse(4000, "Expected hello")
	}
	// one protocol is spoken; another is refused before anything is signed, saying which side to upgrade
	if !f.protocolOurs() {
		return nil, refuse(4002, protocol.Refusal(f["protocol"], otherRole(o.Role)))
	}
	hello, ok := wellFormed(f, true)
	if !ok {
		return nil, refuse(4000, "Malformed hello")
	}
	if hello.Role == o.Role {
		return nil, refuse(4000, "Same role")
	}
	eph, err := newEphemeral(o.Rand)
	if err != nil {
		return nil, err
	}
	nonce, err := newNonce(o.Rand)
	if err != nil {
		return nil, err
	}
	mine := Hello{Role: o.Role, Pub: me.Pub, Nonce: nonce, Eph: eph.pub, Protocol: protocol.Version}
	if err := send(ctx, t, helloOut{T: "hello", Role: mine.Role, Pub: mine.Pub, Nonce: mine.Nonce, Eph: mine.Eph, Protocol: mine.Protocol}); err != nil {
		return nil, errClosed
	}
	a, err := next(ctx, t, o.Step)
	if err != nil {
		return nil, err
	}
	if a.t() == "reject" {
		return nil, rejected(a)
	}
	// the dialer proves itself before this side signs anything
	sig, _ := a.str("sig")
	if a.t() != "auth" || !keys.Verify(hello.Pub, transcript("dialer", hello, mine, nil), sig) {
		return nil, refuse(4001, "bad signature")
	}
	v := o.Admit(hello)
	if !v.OK {
		return nil, refuse(4003, v.Reason)
	}
	// the channel's keys before `ready` goes: an ephemeral key that is no key refuses the dialer
	d2l, l2d, err := channelKeys(eph, hello.Eph, transcript("dialer", hello, mine, nil))
	if err != nil {
		return nil, refuse(4000, "Malformed hello")
	}
	says := readySaid{ServerID: v.ServerID, Enroll: v.Enroll, Version: o.Version}
	if !text(says.ServerID, true, 128) || !text(says.Version, says.Version != "", 64) {
		return nil, refuse(4003, "The server's name cannot be said in a handshake")
	}
	ready := readyOut{T: "ready", Sig: js.B64(me.Sign(transcript("listener", hello, mine, &says))), ServerID: says.ServerID, Version: says.Version}
	if v.Enroll {
		yes := true
		ready.Enroll = &yes
	}
	if err := send(ctx, t, ready); err != nil {
		return nil, errClosed
	}
	peer, done, err := bind(ctx, t, v.Handlers, l2d, d2l, v.Enroll)
	if err != nil {
		return nil, err
	}
	return &Session{Peer: peer, PeerPub: hello.Pub, PeerHello: hello, Ready: Ready{ServerID: v.ServerID, Version: ready.Version}, Done: done}, nil
}
