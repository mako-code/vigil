package handshake

import (
	"bytes"
	"crypto/rand"
	"encoding/json"
	"testing"

	"github.com/mako-code/vigil/agent/internal/js"
)

// FuzzOpen: a sealed frame of any bytes is refused or opened, never a panic; and only the sender's frames open.
func FuzzOpen(f *testing.F) {
	k1 := make([]byte, 32)
	k2 := make([]byte, 32)
	_, _ = rand.Read(k1)
	_, _ = rand.Read(k2)
	send, _ := newChannel(k1, k2)
	good := send.seal([]byte(`{"t":"req","id":1,"m":"agent.version","p":{}}`))
	f.Add([]byte(good))
	f.Add([]byte("AA"))
	f.Add([]byte{0xf1, 0x00})
	f.Add([]byte(js.B64(make([]byte, 27))))
	f.Add([]byte(js.B64(make([]byte, 28))))
	f.Fuzz(func(t *testing.T, b []byte) {
		recv, _ := newChannel(k2, k1)
		plain, err := recv.open(b)
		if err == nil && !bytes.Equal(b, []byte(good)) && js.B64(js.B64Decode(string(b))) != good {
			t.Fatalf("a frame nobody sealed opened: %q → %q", b, plain)
		}
	})
}

// FuzzHello: a first frame of any bytes is either a well-formed hello or refused, never a panic; and a hello Go
// takes has no control characters in what the transcript joins.
func FuzzHello(f *testing.F) {
	for _, s := range []string{
		`{"t":"hello","role":"core","pub":"MCowBQYDK2VwAyEAMZawu3J4oK+tV+DyDmCQvL3ECttHXYVzS/dGBd0W7JA=","nonce":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=","eph":"MCowBQYDK2VuAyEA","version":"1","protocol":4}`,
		`{"t":"hello","name":null,"enroll":null}`, `{"t":"hello","onboarding_key":null}`, `[]`, `null`, `{"protocol":"4"}`,
	} {
		f.Add([]byte(s))
	}
	f.Fuzz(func(t *testing.T, b []byte) {
		var fr frame
		if json.Unmarshal(b, &fr) != nil {
			return
		}
		h, ok := wellFormed(fr, true)
		if l, lok := wellFormed(fr, false); lok && l.Version != "" {
			t.Fatalf("a listener's hello with a version was taken: %q", b)
		}
		_ = fr.protocolOurs()
		if !ok {
			return
		}
		for _, s := range []string{h.Role, h.Pub, h.Nonce, h.Eph, h.Name, h.Version} {
			for i := 0; i < len(s); i++ {
				if s[i] < 0x20 || s[i] == 0x7f {
					t.Fatalf("a hello with a control character was taken: %q", b)
				}
			}
		}
		_ = transcript("dialer", h, h, nil)
	})
}

// FuzzB64: Node's lenient base64 never panics and reads what it wrote.
func FuzzB64(f *testing.F) {
	f.Add([]byte("hello"))
	f.Fuzz(func(t *testing.T, b []byte) {
		if got := js.B64Decode(js.B64(b)); !bytes.Equal(got, b) {
			t.Fatalf("%x → %x", b, got)
		}
		_ = js.B64Decode(string(b))
	})
}

// FuzzReady: a ready of any bytes is taken or refused, never a panic; one Go takes says a version and has no control
// character in what the listener's transcript holds; and the transcript of two readies that differ differs.
func FuzzReady(f *testing.F) {
	for _, s := range []string{
		`{"t":"ready","sig":"AAAA","version":"1.0.0"}`, `{"t":"ready","sig":"AAAA","server_id":"web-1","enroll":true,"version":"1.0.0"}`,
		`{"t":"ready"}`, `{"t":"ready","version":""}`, `{"t":"ready","server_id":null,"version":"1"}`, `{"t":"ready","enroll":null,"version":"1"}`, `[]`,
	} {
		f.Add([]byte(s), []byte(s))
	}
	h := Hello{Role: "core", Pub: "p", Nonce: "n", Eph: "e", Version: "1", Protocol: 4}
	f.Fuzz(func(t *testing.T, a, b []byte) {
		var fa, fb frame
		if json.Unmarshal(a, &fa) != nil || json.Unmarshal(b, &fb) != nil {
			return
		}
		ra, oka := heardReady(fa)
		rb, okb := heardReady(fb)
		if !oka || !okb {
			return
		}
		for _, r := range []readySaid{ra, rb} {
			if r.Version == "" {
				t.Fatalf("a ready without a version was taken")
			}
			for _, s := range []string{r.ServerID, r.Version} {
				for i := 0; i < len(s); i++ {
					if s[i] < 0x20 || s[i] == 0x7f {
						t.Fatalf("a ready with a control character was taken: %q", s)
					}
				}
			}
		}
		if (ra != rb) == bytes.Equal(transcript("listener", h, h, &ra), transcript("listener", h, h, &rb)) {
			t.Fatalf("two readies and their transcripts disagree: %+v %+v", ra, rb)
		}
	})
}

// FuzzTranscript: no two different sets of fields encode alike (the transcript is length-prefixed).
func FuzzTranscript(f *testing.F) {
	f.Add("a", "b", "c", "d", "a", "b", "c", "d")
	f.Add("a\x00b", "", "", "", "a", "b", "", "")
	f.Add("ab", "c", "", "", "a", "bc", "", "")
	f.Fuzz(func(t *testing.T, pub1, name1, ver1, sid1, pub2, name2, ver2, sid2 string) {
		h1 := Hello{Role: "agent", Pub: pub1, Name: name1, Version: ver1, Protocol: 4}
		h2 := Hello{Role: "agent", Pub: pub2, Name: name2, Version: ver2, Protocol: 4}
		l := Hello{Role: "core", Protocol: 4}
		same := h1 == h2 && sid1 == sid2
		if bytes.Equal(transcript("listener", h1, l, &readySaid{ServerID: sid1}), transcript("listener", h2, l, &readySaid{ServerID: sid2})) != same {
			t.Fatalf("%+v %q and %+v %q", h1, sid1, h2, sid2)
		}
		if bytes.Equal(transcript("dialer", h1, l, nil), transcript("listener", h1, l, nil)) {
			t.Fatal("the two sides sign alike")
		}
	})
}
