package protocol_test

import (
	"encoding/json"
	"os"
	"sort"
	"testing"
	"time"

	"github.com/mako-code/vigil/agent/internal/handshake"
	"github.com/mako-code/vigil/agent/internal/keys"
	"github.com/mako-code/vigil/agent/internal/protocol"
)

type pure struct {
	Identities map[string]struct {
		Pub string `json:"pub"`
	} `json:"identities"`
	CoreKeySpellings map[string]string `json:"core_key_spellings"`
	Fingerprints     map[string]string `json:"fingerprints"`
	Rotation         struct {
		Identity  string `json:"identity"`
		Challenge string `json:"challenge"`
		Proof     string `json:"proof"`
	} `json:"rotation"`
	PlainWords       map[string]string  `json:"plain_words"`
	ProtocolRefusals map[string]string  `json:"protocol_refusals"`
	PingEveryMs      map[string]float64 `json:"ping_every_ms"`
	CloseReasons     map[string]string  `json:"close_reasons"`
	AnswerMax        map[string]int     `json:"answer_max"`
	Limits           map[string]int     `json:"limits"`
	DockerOff        struct {
		Code    string   `json:"code"`
		Message string   `json:"message"`
		Kept    []string `json:"kept"`
	} `json:"docker_off"`
	Methods []string `json:"methods"`
}

func load(t *testing.T) pure {
	b, err := os.ReadFile("../../testdata/vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var p pure
	if err := json.Unmarshal(b, &p); err != nil {
		t.Fatal(err)
	}
	return p
}

func TestCoreKeySpellings(t *testing.T) {
	for in, want := range load(t).CoreKeySpellings {
		if got := keys.CoreKey(in); got != want {
			t.Errorf("CoreKey(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestFingerprints(t *testing.T) {
	for in, want := range load(t).Fingerprints {
		if got := keys.Fingerprint(in); got != want {
			t.Errorf("Fingerprint(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestRotationProof(t *testing.T) {
	p := load(t)
	pub := p.Identities[p.Rotation.Identity].Pub
	if !keys.VerifyRotation(pub, p.Rotation.Challenge, p.Rotation.Proof) {
		t.Fatal("the TypeScript proof does not verify in Go")
	}
	if keys.VerifyRotation(pub, p.Rotation.Challenge+"x", p.Rotation.Proof) {
		t.Fatal("a proof verifies over another challenge")
	}
}

func TestPlainWords(t *testing.T) {
	for in, want := range load(t).PlainWords {
		if got := handshake.PlainWords(in, 300); got != want {
			t.Errorf("PlainWords(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestProtocolRefusals(t *testing.T) {
	for k, want := range load(t).ProtocolRefusals {
		// "<theirs as JSON>:<role>"
		i := len(k) - 1
		for k[i] != ':' {
			i--
		}
		theirs, role := k[:i], k[i+1:]
		raw := json.RawMessage(theirs)
		if theirs == "null" {
			raw = nil
		}
		if got := protocol.Refusal(raw, role); got != want {
			t.Errorf("Refusal(%s, %s) = %q, want %q", theirs, role, got, want)
		}
	}
}

func TestPingEvery(t *testing.T) {
	for in, ms := range load(t).PingEveryMs {
		if got := protocol.PingEvery(in); got != time.Duration(ms*float64(time.Millisecond)) {
			t.Errorf("PingEvery(%q) = %v, want %v ms", in, got, ms)
		}
	}
}

func TestCloseReasons(t *testing.T) {
	for in, want := range load(t).CloseReasons {
		if got := protocol.CloseReason(in); got != want {
			t.Errorf("CloseReason(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestAnswerMax(t *testing.T) {
	p := load(t)
	for m, want := range p.AnswerMax {
		if got := protocol.AnswerMaxOf(m); got != want {
			t.Errorf("AnswerMaxOf(%q) = %d, want %d", m, got, want)
		}
	}
	l := p.Limits
	if l["ANSWER_MAX"] != protocol.AnswerMax || l["EVENT_MAX"] != protocol.EventMax || l["HANDSHAKE_FRAME_MAX"] != protocol.HandshakeFrameMax || l["HANDSHAKE_PAYLOAD_MAX"] != protocol.HandshakePayloadMax || l["PROTOCOL_VERSION"] != protocol.Version {
		t.Errorf("limits differ: %v", l)
	}
}

func TestDockerOff(t *testing.T) {
	p := load(t)
	if p.DockerOff.Code != protocol.DockerOff || p.DockerOff.Message != protocol.DockerOffMessage {
		t.Errorf("docker off: %q %q", p.DockerOff.Code, p.DockerOff.Message)
	}
	var kept []string
	for _, m := range p.Methods {
		if protocol.WorksWithoutDocker(m) {
			kept = append(kept, m)
		}
	}
	sort.Strings(kept)
	want := append([]string{}, p.DockerOff.Kept...)
	sort.Strings(want)
	if len(kept) != len(want) {
		t.Fatalf("kept without Docker: %v\nwant %v", kept, want)
	}
	for i := range kept {
		if kept[i] != want[i] {
			t.Fatalf("kept without Docker: %v\nwant %v", kept, want)
		}
	}
}

func TestMethodsAsTheVectors(t *testing.T) {
	want := load(t).Methods
	if len(want) != len(protocol.Methods) {
		t.Fatalf("%d methods, vectors.json %d (run node scripts/agent-vectors.mts)", len(protocol.Methods), len(want))
	}
	for i := range want {
		if want[i] != protocol.Methods[i] {
			t.Fatalf("method %d is %s, vectors.json's %s", i, protocol.Methods[i], want[i])
		}
	}
}
