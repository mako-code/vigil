// Package trust is which Core keys an agent trusts: those VIGIL_CORE_PUBLIC_KEYS names
// and those pinned in keys/trusted_core_keys (first use, a rotation), less those Core retired, kept in
// keys/retired_core_keys (a rotated-away key is trusted by nobody, whichever of the two it came from).
// Both files are one key a line, mode 0600, written through a temp file and a rename.
package trust

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"

	"github.com/mako-code/vigil/agent/internal/keys"
)

const (
	TrustFile   = "trusted_core_keys"
	RetiredFile = "retired_core_keys"
)

// set is keys in the order they came.
type set []string

func (s set) has(k string) bool {
	for _, x := range s {
		if x == k {
			return true
		}
	}
	return false
}
func (s set) add(k string) set {
	if s.has(k) {
		return s
	}
	return append(s, k)
}
func (s set) without(k string) set {
	out := set{}
	for _, x := range s {
		if x != k {
			out = append(out, x)
		}
	}
	return out
}

// Store is an agent's trusted and retired Core keys.
type Store struct {
	mu          sync.Mutex
	dir         string
	fromSetting set
	pinned      set
	retired     set
}

// ErrNotAKey is what trusting or retiring something that is no key says.
var ErrNotAKey = errors.New("That is not a Core key (an Ed25519 public key, base64)")

func lines(path string) set {
	b, err := os.ReadFile(path)
	if err != nil {
		return set{}
	}
	out := set{}
	for _, l := range strings.Split(string(b), "\n") {
		if k := keys.CoreKey(l); k != "" {
			out = out.add(k)
		}
	}
	return out
}

// Load reads the keys folder's files beside the setting. A key the setting names counts in the spelling its bytes give;
// one that is no key is kept as written (it matches nothing).
func Load(keysDir string, setting []string) *Store {
	s := &Store{dir: keysDir, fromSetting: set{}}
	for _, k := range setting {
		if c := keys.CoreKey(k); c != "" {
			s.fromSetting = s.fromSetting.add(c)
		} else {
			s.fromSetting = s.fromSetting.add(k)
		}
	}
	s.pinned = lines(filepath.Join(keysDir, TrustFile))
	s.retired = lines(filepath.Join(keysDir, RetiredFile))
	return s
}

func (s *Store) keep(file string, ks set) error {
	if err := os.MkdirAll(s.dir, 0o700); err != nil {
		return err
	}
	return keys.WritePrivate(filepath.Join(s.dir, file), []byte(strings.Join(ks, "\n")+"\n"))
}

func (s *Store) trusted() []string {
	out := set{}
	for _, k := range append(append(set{}, s.fromSetting...), s.pinned...) {
		if !s.retired.has(k) {
			out = out.add(k)
		}
	}
	return out
}

// Trusted is every Core key trusted now.
func (s *Store) Trusted() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.trusted()
}

// FirstUse trusts pub when no key is trusted yet (pins it and answers pinned) or when it is trusted already. One
// decision at a time: of two Cores that arrive together with no key pinned, only the first is pinned.
func (s *Store) FirstUse(pub string) (ok, pinned bool, err error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.trusted()) == 0 {
		if err := s.trust(pub); err != nil {
			return false, false, err
		}
		return true, true, nil
	}
	k := keys.CoreKey(pub)
	return k != "" && set(s.trusted()).has(k), false, nil
}

// Trust pins a Core key (keys.trust_core); trusting a key again is saying so: it is no longer retired.
func (s *Store) Trust(pub string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.trust(pub)
}

func (s *Store) trust(pub string) error {
	k := keys.CoreKey(pub)
	if k == "" {
		return ErrNotAKey
	}
	if s.retired.has(k) {
		s.retired = s.retired.without(k)
		if err := s.keep(RetiredFile, s.retired); err != nil {
			return err
		}
	}
	s.pinned = s.pinned.add(k)
	return s.keep(TrustFile, s.pinned)
}

// Retire stops trusting a Core key, kept across restarts (keys.retire_core). Never the last one: an agent nobody can
// reach is no safer.
func (s *Store) Retire(pub string) (inSetting bool, trusted int, err error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	k := keys.CoreKey(pub)
	if k == "" {
		return false, 0, ErrNotAKey
	}
	left := set(s.trusted()).without(k)
	if len(left) == 0 {
		return false, 0, errors.New("That is the only Core key this agent trusts: it keeps it")
	}
	inSetting = s.fromSetting.has(k)
	s.retired = s.retired.add(k)
	if err := s.keep(RetiredFile, s.retired); err != nil {
		return false, 0, err
	}
	if s.pinned.has(k) {
		s.pinned = s.pinned.without(k)
		if err := s.keep(TrustFile, s.pinned); err != nil {
			return false, 0, err
		}
	}
	return inSetting, len(left), nil
}

func plural(n int, one, many string) string {
	if n == 1 {
		return one
	}
	return many
}

func fingerprints(ks []string) string {
	out := make([]string, len(ks))
	for i, k := range ks {
		out[i] = keys.Fingerprint(k)
	}
	return strings.Join(out, ", ")
}

// Report is what the agent says at start of the Core keys it trusts beyond its setting, and of those it was told to
// stop trusting.
func (s *Store) Report() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []string
	trustFile := filepath.Join(s.dir, TrustFile)
	retiredFile := filepath.Join(s.dir, RetiredFile)
	var extra []string
	for _, k := range s.pinned {
		if !s.fromSetting.has(k) && !s.retired.has(k) {
			extra = append(extra, k)
		}
	}
	if len(s.fromSetting) > 0 && len(extra) > 0 {
		out = append(out, fmt.Sprintf("Also trusting %d Core %s pinned in %s (%s): a first Core, or a key Core rotated to. Remove the file to trust only VIGIL_CORE_PUBLIC_KEYS.", len(extra), plural(len(extra), "key", "keys"), trustFile, fingerprints(extra)))
	}
	var named []string
	for _, k := range s.fromSetting {
		if s.retired.has(k) {
			named = append(named, k)
		}
	}
	if len(named) > 0 {
		n := len(named)
		out = append(out, fmt.Sprintf("VIGIL_CORE_PUBLIC_KEYS names %s Core retired (%s): not trusted. Take %s out of the setting, or delete %s to trust %s again.", plural(n, "a key", "keys"), fingerprints(named), plural(n, "it", "them"), retiredFile, plural(n, "it", "them")))
	}
	return out
}
