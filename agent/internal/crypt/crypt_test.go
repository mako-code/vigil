package crypt

import (
	"bytes"
	"crypto/ecdh"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"os"
	"strings"
	"testing"
)

type sample struct {
	KeyID         string `json:"key_id"`
	Public        string `json:"public"`
	FileKey       string `json:"file_key"`
	PlainSHA256   string `json:"plain_sha256"`
	PlainSize     int    `json:"plain_size"`
	Archive       string `json:"archive"`
	EmptyManifest string `json:"empty_manifest"`
}

func load(t testing.TB) sample {
	b, err := os.ReadFile("../../testdata/vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var v struct {
		Backup sample `json:"backup"`
	}
	if err := json.Unmarshal(b, &v); err != nil {
		t.Fatal(err)
	}
	return v.Backup
}

func b64(s string) []byte { b, _ := base64.StdEncoding.DecodeString(s); return b }

// What Core writes (two chunks, the last one short; an empty manifest is one empty chunk), the agent opens with the
// one file key Core unwrapped for it.
func TestOpensWhatCoreWrites(t *testing.T) {
	v := load(t)
	fk := b64(v.FileKey)
	plain, err := DecryptBuffer(WithFileKey(fk, v.KeyID), b64(v.Archive), "volume-archive")
	if err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256(plain)
	if len(plain) != v.PlainSize || hex.EncodeToString(sum[:]) != v.PlainSHA256 {
		t.Fatalf("plain: %d bytes", len(plain))
	}
	empty, err := DecryptBuffer(WithFileKey(fk, v.KeyID), b64(v.EmptyManifest), "volume-manifest")
	if err != nil || len(empty) != 0 {
		t.Fatalf("empty manifest: %v %d", err, len(empty))
	}
	if _, err := DecryptBuffer(WithFileKey(fk, v.KeyID), b64(v.Archive), "volume-manifest"); err == nil || !strings.Contains(err.Error(), "That is not volume manifest") {
		t.Errorf("another kind: %v", err)
	}
	if _, err := DecryptBuffer(WithFileKey(fk, "0123456789abcdef"), b64(v.Archive), ""); err == nil || !strings.Contains(err.Error(), "is not the one recorded") {
		t.Errorf("another key id: %v", err)
	}
}

// Anything changed, cut, moved or added is refused, never passed on.
func TestRefusesWhatWasChanged(t *testing.T) {
	v := load(t)
	fk := b64(v.FileKey)
	data := b64(v.Archive)
	open := WithFileKey(fk, v.KeyID)
	cases := map[string][]byte{
		"a flipped bit":          flip(data, len(data)-100),
		"cut short":              data[:len(data)-20],
		"the last chunk dropped": data[:len(data)-(7+16)],
		"bytes after the end":    append(append([]byte{}, data...), 1, 2, 3),
		"no magic":               append([]byte("NOTVIGIL"), data[8:]...),
		"nothing":                {},
	}
	for what, d := range cases {
		if _, err := DecryptBuffer(open, d, ""); err == nil {
			t.Errorf("%s: opened", what)
		}
	}
	if _, err := DecryptBuffer(open, append([]byte{}, data[:12]...), ""); err == nil || !strings.Contains(err.Error(), "cut short") {
		t.Errorf("a header cut short: %v", err)
	}
}

func flip(b []byte, at int) []byte { c := append([]byte{}, b...); c[at] ^= 1; return c }

// What the agent writes opens with the backup key's private half (Core's side), and with the file key.
func TestRoundTrip(t *testing.T) {
	priv, _ := ecdh.X25519().GenerateKey(rand.Reader)
	r := Recipient{ID: "0011223344556677", Public: priv.PublicKey().Bytes()}
	fk := make([]byte, 32)
	_, _ = rand.Read(fk)
	for _, n := range []int{0, 1, Chunk - 1, Chunk, Chunk + 1, 3*Chunk + 5} {
		plain := bytes.Repeat([]byte{'v'}, n)
		var out bytes.Buffer
		e, err := NewEncrypter(&out, r, fk, "volume-archive")
		if err != nil {
			t.Fatal(err)
		}
		// written in odd pieces
		for at := 0; at < n; at += 7777 {
			_, _ = e.Write(plain[at:min(at+7777, n)])
		}
		if err := e.Close(); err != nil {
			t.Fatal(err)
		}
		got, err := DecryptBuffer(WithFileKey(fk, r.ID), out.Bytes(), "volume-archive")
		if err != nil || !bytes.Equal(got, plain) {
			t.Fatalf("%d bytes: %v", n, err)
		}
		// the wrapped file key opens with the private half
		h, _, _, err := ReadHeader(out.Bytes())
		if err != nil {
			t.Fatal(err)
		}
		eph, _ := ecdh.X25519().NewPublicKey(b64(h.Eph))
		shared, _ := priv.ECDH(eph)
		wk := hk(shared, append(b64(h.Eph), r.Public...), "vigil-backup wrap v1")
		got2, err := gcm(wk).Open(nil, make([]byte, 12), b64(h.Wrap), nil)
		if err != nil || !bytes.Equal(got2, fk) {
			t.Fatal("the file key does not unwrap")
		}
		if hb := e.HeaderB64(); !strings.HasPrefix(string(b64(hb)), `{"v":1,"alg":`) {
			t.Fatalf("header: %s", b64(hb))
		}
	}
}

func FuzzDecrypt(f *testing.F) {
	v := load(f)
	f.Add(b64(v.Archive)[:200])
	f.Add(b64(v.EmptyManifest))
	f.Add([]byte("VIGILBK1\x00\x00\x00\x02{}"))
	fk := b64(v.FileKey)
	f.Fuzz(func(t *testing.T, data []byte) {
		_, _ = DecryptBuffer(WithFileKey(fk, ""), data, "")
	})
}
