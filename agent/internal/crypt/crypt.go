// Package crypt is the one format every backup Vigil writes is kept in (packages/shared/src/node/backup-crypt.ts):
//
//	file       = MAGIC "VIGILBK1" | header length (u32 BE) | header (JSON) | chunks
//	wrap       = AES-256-GCM(HKDF-SHA256(X25519(eph, recipient), eph_pub|recipient_pub, "vigil-backup wrap v1"), file key)
//	payload    = HKDF-SHA256(file key, salt, "vigil-backup payload v1")
//	chunk      = AES-256-GCM(payload key, nonce = counter (11 bytes BE) | last, plaintext ≤ 64 KiB), AAD SHA-256(header)
//
// An agent backing a volume up holds only the backup key's public half (it can write, never read); one restoring a
// backup holds the one file key Core unwrapped for it.
package crypt

import (
	"bufio"
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"regexp"
	"strings"
)

// Magic starts every encrypted backup.
var Magic = []byte("VIGILBK1")

const (
	// Chunk is the plaintext of one chunk.
	Chunk     = 64 * 1024
	tag       = 16
	headerMax = 16 * 1024
	alg       = "X25519-HKDF-SHA256/AES-256-GCM-STREAM-64K"
	// Ext ends an encrypted backup's file name.
	Ext = ".vgb"
)

// Error is a backup that does not open, in words.
type Error struct{ Message string }

func (e *Error) Error() string { return e.Message }

func fail(f string, a ...any) error { return &Error{fmt.Sprintf(f, a...)} }

// Header is a file's header.
type Header struct {
	V     int    `json:"v"`
	Alg   string `json:"alg"`
	Kind  string `json:"kind"`
	KeyID string `json:"key_id"`
	Eph   string `json:"eph"`
	Wrap  string `json:"wrap"`
	Salt  string `json:"salt"`
	Chunk int    `json:"chunk"`
}

// Recipient is a backup key's public half.
type Recipient struct {
	ID     string
	Public []byte
}

// Fingerprint is a key id in groups of four.
func Fingerprint(id string) string {
	var parts []string
	for i := 0; i < len(id); i += 4 {
		parts = append(parts, id[i:min(i+4, len(id))])
	}
	if len(parts) == 0 {
		return id
	}
	return strings.Join(parts, " ")
}

func hk(secret, salt []byte, info string) []byte {
	k, err := hkdf.Key(sha256.New, secret, salt, info, 32)
	if err != nil {
		panic(err)
	}
	return k
}

func gcm(key []byte) cipher.AEAD {
	b, err := aes.NewCipher(key)
	if err != nil {
		panic(err)
	}
	g, err := cipher.NewGCM(b)
	if err != nil {
		panic(err)
	}
	return g
}

// MakeHeader wraps a file key to the recipient's public key, with a fresh ephemeral key and salt.
func MakeHeader(r Recipient, fileKey []byte, kind string) (Header, error) {
	if len(fileKey) != 32 {
		return Header{}, fail("A file key is 32 bytes")
	}
	if len(r.Public) != 32 {
		return Header{}, fail("A backup key’s public half is 32 bytes")
	}
	pub, err := ecdh.X25519().NewPublicKey(r.Public)
	if err != nil {
		return Header{}, err
	}
	eph, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		return Header{}, err
	}
	shared, err := eph.ECDH(pub)
	if err != nil {
		return Header{}, err
	}
	ephPub := eph.PublicKey().Bytes()
	wrapKey := hk(shared, append(append([]byte{}, ephPub...), r.Public...), "vigil-backup wrap v1")
	wrap := gcm(wrapKey).Seal(nil, make([]byte, 12), fileKey, nil)
	salt := make([]byte, 16)
	_, _ = rand.Read(salt)
	return Header{V: 1, Alg: alg, Kind: kind, KeyID: r.ID, Eph: base64.StdEncoding.EncodeToString(ephPub), Wrap: base64.StdEncoding.EncodeToString(wrap), Salt: base64.StdEncoding.EncodeToString(salt), Chunk: Chunk}, nil
}

func headerJSON(h Header) []byte {
	var b bytes.Buffer
	enc := json.NewEncoder(&b)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(h)
	return bytes.TrimSuffix(b.Bytes(), []byte("\n"))
}

func headerBytes(h Header) []byte {
	j := headerJSON(h)
	out := append([]byte{}, Magic...)
	out = binary.BigEndian.AppendUint32(out, uint32(len(j)))
	return append(out, j...)
}

func nonce(n uint64, last bool) []byte {
	b := make([]byte, 12)
	hi := n >> 32
	b[3], b[4], b[5] = byte(hi>>16), byte(hi>>8), byte(hi)
	binary.BigEndian.PutUint32(b[6:10], uint32(n))
	if last {
		b[11] = 1
	}
	return b
}

// Encrypter encrypts what is written to it into w: the header first, then 64 KiB chunks, the last one marked at Close.
type Encrypter struct {
	Header  Header
	w       io.Writer
	head    []byte
	aead    cipher.AEAD
	aad     []byte
	pending []byte
	n       uint64
	started bool
	// BytesIn is the plaintext written
	BytesIn int64
}

// NewEncrypter is an encrypter to r with fileKey, writing into w.
func NewEncrypter(w io.Writer, r Recipient, fileKey []byte, kind string) (*Encrypter, error) {
	h, err := MakeHeader(r, fileKey, kind)
	if err != nil {
		return nil, err
	}
	head := headerBytes(h)
	aad := sha256.Sum256(head)
	salt, _ := base64.StdEncoding.DecodeString(h.Salt)
	return &Encrypter{Header: h, w: w, head: head, aead: gcm(hk(fileKey, salt, "vigil-backup payload v1")), aad: aad[:]}, nil
}

// HeaderB64 is the header as Core keeps it (base64 of its JSON).
func (e *Encrypter) HeaderB64() string {
	return base64.StdEncoding.EncodeToString(headerJSON(e.Header))
}

func (e *Encrypter) start() error {
	if e.started {
		return nil
	}
	e.started = true
	_, err := e.w.Write(e.head)
	return err
}

func (e *Encrypter) seal(p []byte, last bool) error {
	c := e.aead.Seal(nil, nonce(e.n, last), p, e.aad)
	e.n++
	_, err := e.w.Write(c)
	return err
}

func (e *Encrypter) Write(p []byte) (int, error) {
	if err := e.start(); err != nil {
		return 0, err
	}
	e.BytesIn += int64(len(p))
	e.pending = append(e.pending, p...)
	for len(e.pending) > Chunk {
		if err := e.seal(e.pending[:Chunk], false); err != nil {
			return 0, err
		}
		e.pending = e.pending[Chunk:]
	}
	if cap(e.pending) > 4*Chunk {
		e.pending = append([]byte(nil), e.pending...)
	}
	return len(p), nil
}

// Close seals the last chunk (an empty input is one empty last chunk).
func (e *Encrypter) Close() error {
	if err := e.start(); err != nil {
		return err
	}
	err := e.seal(e.pending, true)
	e.pending = nil
	return err
}

var keyID = regexp.MustCompile(`^[0-9a-f]{16}$`)

// ReadHeader reads a header off the start of a file; false when it does not start with the magic.
func ReadHeader(head []byte) (Header, int, bool, error) {
	if len(head) < 12 || !bytes.Equal(head[:8], Magic) {
		return Header{}, 0, false, nil
	}
	n := int(binary.BigEndian.Uint32(head[8:12]))
	if n > headerMax {
		return Header{}, 0, true, fail("The backup’s header is damaged (too long)")
	}
	if len(head) < 12+n {
		return Header{}, 0, true, fail("The backup’s header is cut short")
	}
	var h Header
	if json.Unmarshal(head[12:12+n], &h) != nil {
		return Header{}, 0, true, fail("The backup’s header is damaged (not JSON)")
	}
	if h.V != 1 || h.Alg != alg || h.Chunk != Chunk || !keyID.MatchString(h.KeyID) {
		return Header{}, 0, true, fail("The backup was written in a form this Vigil does not read")
	}
	return h, 12 + n, true, nil
}

// WithFileKey is the opener with one file key at hand (refusing a header of another key).
func WithFileKey(fileKey []byte, wantID string) func(Header) ([]byte, error) {
	return func(h Header) ([]byte, error) {
		if wantID != "" && h.KeyID != wantID {
			return nil, fail("This backup's key (%s) is not the one recorded for it (%s)", Fingerprint(h.KeyID), Fingerprint(wantID))
		}
		return fileKey, nil
	}
}

type decrypter struct {
	r    *bufio.Reader
	open func(Header) ([]byte, error)
	kind string
	aead cipher.AEAD
	aad  []byte
	n    uint64
	out  []byte
	done bool
	err  error
}

// NewDecrypter reads an encrypted backup from r and gives its plaintext; every chunk is checked before its bytes go on.
func NewDecrypter(r io.Reader, open func(Header) ([]byte, error), kind string) io.Reader {
	return &decrypter{r: bufio.NewReaderSize(r, Chunk+tag+1), open: open, kind: kind}
}

func (d *decrypter) header() error {
	pre := make([]byte, 12)
	if k, err := io.ReadFull(d.r, pre); err != nil {
		if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) {
			if k >= 8 && !bytes.Equal(pre[:8], Magic) {
				return fail("That is not an encrypted Vigil backup")
			}
			return fail("The backup is cut short (no header)")
		}
		return err
	}
	if !bytes.Equal(pre[:8], Magic) {
		return fail("That is not an encrypted Vigil backup")
	}
	n := int(binary.BigEndian.Uint32(pre[8:12]))
	if n > headerMax {
		return fail("The backup’s header is damaged (too long)")
	}
	rest := make([]byte, n)
	if _, err := io.ReadFull(d.r, rest); err != nil {
		return fail("The backup is cut short (no header)")
	}
	all := append(pre, rest...)
	h, _, _, err := ReadHeader(all)
	if err != nil {
		return err
	}
	if d.kind != "" && h.Kind != d.kind {
		return fail("That is not %s (it is a %s)", strings.Replace(d.kind, "-", " ", 1), strings.Replace(h.Kind, "-", " ", 1))
	}
	fileKey, err := d.open(h)
	if err != nil {
		return err
	}
	aad := sha256.Sum256(all)
	salt, _ := base64.StdEncoding.DecodeString(h.Salt)
	d.aad, d.aead = aad[:], gcm(hk(fileKey, salt, "vigil-backup payload v1"))
	return nil
}

func (d *decrypter) chunk() error {
	full := Chunk + tag
	buf := make([]byte, full)
	k, err := io.ReadFull(d.r, buf)
	last := false
	switch {
	case err == nil:
		if _, perr := d.r.Peek(1); perr != nil {
			last = true
		}
	case errors.Is(err, io.ErrUnexpectedEOF), errors.Is(err, io.EOF):
		last = true
		buf = buf[:k]
	default:
		return err
	}
	if last && len(buf) < tag {
		return fail("The backup is cut short: its last chunk is missing")
	}
	plain, oerr := d.aead.Open(nil, nonce(d.n, last), buf, d.aad)
	d.n++
	if oerr != nil {
		return fail("The backup is damaged or was changed: chunk %d does not pass its check", d.n)
	}
	d.out = plain
	d.done = last
	return nil
}

func (d *decrypter) Read(p []byte) (int, error) {
	for len(d.out) == 0 {
		if d.err != nil {
			return 0, d.err
		}
		if d.done {
			return 0, io.EOF
		}
		if d.aead == nil {
			if err := d.header(); err != nil {
				d.err = err
				return 0, err
			}
			continue
		}
		if err := d.chunk(); err != nil {
			d.err = err
			return 0, err
		}
	}
	n := copy(p, d.out)
	d.out = d.out[n:]
	return n, nil
}

// EncryptBuffer encrypts a whole buffer (a manifest).
func EncryptBuffer(r Recipient, fileKey []byte, kind string, plain []byte) ([]byte, error) {
	var out bytes.Buffer
	e, err := NewEncrypter(&out, r, fileKey, kind)
	if err != nil {
		return nil, err
	}
	if _, err := e.Write(plain); err != nil {
		return nil, err
	}
	if err := e.Close(); err != nil {
		return nil, err
	}
	return out.Bytes(), nil
}

// DecryptBuffer decrypts a whole buffer.
func DecryptBuffer(open func(Header) ([]byte, error), data []byte, kind string) ([]byte, error) {
	return io.ReadAll(NewDecrypter(bytes.NewReader(data), open, kind))
}
