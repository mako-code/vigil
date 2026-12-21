package keys

import (
	"os"
	"path/filepath"
	"testing"
)

func TestLoadOrCreate(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "keys")
	a, err := LoadOrCreate(dir, "agent.pem")
	if err != nil {
		t.Fatal(err)
	}
	st, err := os.Stat(filepath.Join(dir, "agent.pem"))
	if err != nil || st.Mode().Perm() != 0o600 {
		t.Fatalf("agent.pem: %v %v", st, err)
	}
	b, err := LoadOrCreate(dir, "agent.pem")
	if err != nil || b.Pub != a.Pub {
		t.Fatalf("a second start made another key: %v", err)
	}
	if _, err := os.Stat(filepath.Join(dir, "agent.pem.tmp")); !os.IsNotExist(err) {
		t.Error("the temp file stayed")
	}
	// a file that is no Ed25519 key is an error, never a new key over it
	_ = os.WriteFile(filepath.Join(dir, "bad.pem"), []byte("-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----\n"), 0o600)
	if _, err := LoadOrCreate(dir, "bad.pem"); err == nil {
		t.Error("a broken key file was taken")
	}
}

func TestVerify(t *testing.T) {
	a, _ := Generate(nil)
	b, _ := Generate(nil)
	sig := SignRotation(a, "challenge-of-16-chars")
	if !VerifyRotation(a.Pub, "challenge-of-16-chars", sig) || VerifyRotation(b.Pub, "challenge-of-16-chars", sig) {
		t.Fatal("rotation proofs")
	}
	if Verify(a.Pub, []byte("x"), "") || Verify("nope", []byte("x"), sig) {
		t.Fatal("verified nothing")
	}
}
