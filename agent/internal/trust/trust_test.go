package trust

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/mako-code/vigil/agent/internal/keys"
)

func key(t *testing.T) string {
	k, err := keys.Generate(nil)
	if err != nil {
		t.Fatal(err)
	}
	return k.Pub
}

func TestRetiredKeysStayRetired(t *testing.T) {
	// a Core key Core retired is trusted no more, across restarts and whatever the setting says; never the last one
	dir := t.TempDir()
	old, now := key(t), key(t)
	s := Load(dir, []string{old})
	if err := s.Trust(now); err != nil {
		t.Fatal(err)
	}
	inSetting, left, err := s.Retire(old)
	if err != nil || !inSetting || left != 1 {
		t.Fatalf("retire: %v %v %v", inSetting, left, err)
	}
	if trusts(s, old) || !trusts(s, now) {
		t.Fatal("the old key is still trusted")
	}
	// restarted with the old setting
	s = Load(dir, []string{old})
	if trusts(s, old) {
		t.Fatal("the old key is trusted again after a restart")
	}
	if r := strings.Join(s.Report(), "\n"); !strings.Contains(r, "VIGIL_CORE_PUBLIC_KEYS names a key Core retired") {
		t.Errorf("report: %s", r)
	}
	if _, _, err := s.Retire(now); err == nil || !strings.Contains(err.Error(), "only Core key") {
		t.Fatalf("the last key was retired: %v", err)
	}
	// trusting a retired key again un-retires it
	if err := s.Trust(old); err != nil || !trusts(s, old) {
		t.Fatalf("trust again: %v", err)
	}
	for _, f := range []string{TrustFile, RetiredFile} {
		st, err := os.Stat(filepath.Join(dir, f))
		if err != nil || st.Mode().Perm() != 0o600 {
			t.Errorf("%s: %v %v", f, st, err)
		}
	}
}

func TestNotAKey(t *testing.T) {
	// keys.trust_core pins only an Ed25519 public key, in one spelling
	s := Load(t.TempDir(), nil)
	for _, v := range []string{"", "not a key", strings.Repeat("A", 1<<20), "MCowBQYDK2VuAyEA" + strings.Repeat("A", 43) + "="} {
		if err := s.Trust(v); err != ErrNotAKey {
			t.Errorf("Trust(%.40q) = %v", v, err)
		}
	}
	k := key(t)
	if err := s.Trust(" " + strings.TrimRight(k, "=") + "\n"); err != nil {
		t.Fatal(err)
	}
	if got := s.Trusted(); len(got) != 1 || got[0] != k {
		t.Errorf("kept %v", got)
	}
}

func TestFirstUsePinsOnce(t *testing.T) {
	s := Load(t.TempDir(), nil)
	a, b := key(t), key(t)
	if ok, pinned, _ := s.FirstUse(a); !ok || !pinned {
		t.Fatal("the first Core was not pinned")
	}
	if ok, pinned, _ := s.FirstUse(b); ok || pinned {
		t.Fatal("a second Core was trusted")
	}
	if ok, pinned, _ := s.FirstUse(a); !ok || pinned {
		t.Fatal("the first Core is not trusted")
	}
}

func TestReportSaysPinnedBesideSetting(t *testing.T) {
	dir := t.TempDir()
	set, extra := key(t), key(t)
	s := Load(dir, []string{set})
	_ = s.Trust(extra)
	r := strings.Join(Load(dir, []string{set}).Report(), "\n")
	if !strings.Contains(r, "Also trusting 1 Core key pinned in") || !strings.Contains(r, keys.Fingerprint(extra)) {
		t.Errorf("report: %s", r)
	}
}

// trusts says whether this Core key is one the store trusts.
func trusts(s *Store, pub string) bool {
	return slices.Contains(s.Trusted(), keys.CoreKey(pub))
}
