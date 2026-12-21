// Package keys is an agent's Ed25519 identity and the keys it is shown, as packages/shared/src/node/keys.ts keeps
// them: a PKCS#8 PEM file (mode 0600, written to a temp file and renamed), public keys as base64 DER SPKI, and the
// fingerprint people compare by eye.
package keys

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/hex"
	"encoding/pem"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/mako-code/vigil/agent/internal/js"
)

// Identity is a key pair and its public key as it travels.
type Identity struct {
	Private ed25519.PrivateKey
	// Pub is base64 DER SPKI.
	Pub string
}

// FromSeed makes the identity of a 32-byte seed.
func FromSeed(seed []byte) (*Identity, error) {
	if len(seed) != ed25519.SeedSize {
		return nil, errors.New("an Ed25519 seed is 32 bytes")
	}
	priv := ed25519.NewKeyFromSeed(seed)
	return &Identity{Private: priv, Pub: PubString(priv.Public().(ed25519.PublicKey))}, nil
}

// Generate makes a new identity (r: crypto/rand.Reader, or a fixed source in tests).
func Generate(r io.Reader) (*Identity, error) {
	if r == nil {
		r = rand.Reader
	}
	seed := make([]byte, ed25519.SeedSize)
	if _, err := io.ReadFull(r, seed); err != nil {
		return nil, err
	}
	return FromSeed(seed)
}

// PubString is a public key as it travels: base64 of its DER SPKI.
func PubString(k ed25519.PublicKey) string {
	der, err := x509.MarshalPKIXPublicKey(k)
	if err != nil {
		panic(err)
	}
	return js.B64(der)
}

// ParsePEM reads a PKCS#8 PEM private key; only Ed25519 is an identity.
func ParsePEM(data []byte) (*Identity, error) {
	b, _ := pem.Decode(data)
	if b == nil {
		return nil, errors.New("no PEM block in the key file")
	}
	k, err := x509.ParsePKCS8PrivateKey(b.Bytes)
	if err != nil {
		return nil, err
	}
	priv, ok := k.(ed25519.PrivateKey)
	if !ok {
		return nil, errors.New("the key file holds a key that is not Ed25519")
	}
	return &Identity{Private: priv, Pub: PubString(priv.Public().(ed25519.PublicKey))}, nil
}

// PEM is the identity as its file holds it.
func (id *Identity) PEM() []byte {
	der, err := x509.MarshalPKCS8PrivateKey(id.Private)
	if err != nil {
		panic(err)
	}
	return pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der})
}

// Sign signs a message with the identity's key.
func (id *Identity) Sign(msg []byte) []byte { return ed25519.Sign(id.Private, msg) }

// LoadOrCreate reads dir/file, making a key the first time.
func LoadOrCreate(dir, file string) (*Identity, error) {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	p := filepath.Join(dir, file)
	data, err := os.ReadFile(p)
	if err == nil {
		return ParsePEM(data)
	}
	if !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	id, err := Generate(nil)
	if err != nil {
		return nil, err
	}
	return id, Save(dir, file, id)
}

// Save writes dir/file (0600) through a temp file and a rename.
func Save(dir, file string, id *Identity) error {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	return WritePrivate(filepath.Join(dir, file), id.PEM())
}

// WritePrivate writes a file of this user's alone: a temp file beside it (0600), then a rename.
func WritePrivate(path string, data []byte) error {
	tmp := path + ".tmp"
	_ = os.Remove(tmp)
	f, err := os.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	if _, err := f.Write(data); err != nil {
		f.Close()
		os.Remove(tmp)
		return err
	}
	if err := f.Chmod(0o600); err != nil {
		f.Close()
		os.Remove(tmp)
		return err
	}
	if err := f.Close(); err != nil {
		os.Remove(tmp)
		return err
	}
	return os.Rename(tmp, path)
}

// ImportPub reads a public key as it travels; only Ed25519 is a key here.
func ImportPub(pub string) (ed25519.PublicKey, error) {
	k, err := x509.ParsePKIXPublicKey(js.B64Decode(pub))
	if err != nil {
		return nil, err
	}
	e, ok := k.(ed25519.PublicKey)
	if !ok {
		return nil, errors.New("not an Ed25519 key")
	}
	return e, nil
}

// Verify checks a base64 signature over msg by the key pub (false for anything that is not one).
func Verify(pub string, msg []byte, sig string) bool {
	if sig == "" {
		return false
	}
	k, err := ImportPub(pub)
	if err != nil {
		return false
	}
	s := js.B64Decode(sig)
	return len(s) == ed25519.SignatureSize && ed25519.Verify(k, msg, s)
}

// CoreKey is a Core key in the one spelling its bytes give, or "" when it is no Ed25519 public key.
func CoreKey(pub string) string {
	if js.Len(pub) > 200 {
		return ""
	}
	k, err := ImportPub(js.Trim(pub))
	if err != nil {
		return ""
	}
	return PubString(k)
}

// Fingerprint is what people compare by eye: the first 16 bytes of SHA-256 over the raw 32-byte key,
// as eight groups of four hex digits. Something that is no key still gets a stable mark.
func Fingerprint(pub string) string {
	var raw []byte
	if k, err := ImportPub(pub); err == nil {
		raw = k
	} else {
		raw = js.B64Decode(js.Trim(pub))
	}
	sum := sha256.Sum256(raw)
	h := hex.EncodeToString(sum[:16])
	parts := make([]string, 0, 8)
	for i := 0; i < len(h); i += 4 {
		parts = append(parts, h[i:i+4])
	}
	return strings.Join(parts, ":")
}

func rotationMessage(challenge string) []byte { return []byte("vigil-key-rotation\n" + challenge) }

// SignRotation is a key rotation's proof: the new key signs Core's challenge under a fixed prefix, so the
// signature is never one a handshake would take.
func SignRotation(id *Identity, challenge string) string {
	return js.B64(id.Sign(rotationMessage(challenge)))
}

// VerifyRotation checks such a proof.
func VerifyRotation(pub, challenge, sig string) bool {
	return Verify(pub, rotationMessage(challenge), sig)
}
