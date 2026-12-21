package probe

import (
	"context"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"sync/atomic"
	"testing"
)

// every written form of a metadata, link-local or unspecified address is refused.
func TestRefusedAddresses(t *testing.T) {
	for _, a := range []string{
		"::ffff:a9fe:a9fe", "0:0:0:0:0:ffff:a9fe:a9fe", "0000:0000:0000:0000:0000:FFFF:A9FE:A9FE", "::ffff:169.254.169.254", "::169.254.169.254",
		"::a9fe:a9fe", "64:ff9b::a9fe:a9fe", "64:ff9b::169.254.169.254", "64:ff9b:1::a9fe:a9fe", "2002:a9fe:a9fe::1", "fd00:ec2::254",
		"fd00:ec2:0:0:0:0:0:254", "FD00:0EC2:0000:0000:0000:0000:0000:0254", "fd00:ec2::23", "::ffff:6464:64c8", "::ffff:100.100.100.200",
		"::ffff:0:0", "::ffff:0.0.0.0", "::", "0:0:0:0:0:0:0:0", "fe80::1%en0", "febf::1", "ff02::1", "::ffff:e000:1", "169.254.169.254",
		"100.100.100.200", "0.0.0.0", "224.0.0.1", "240.0.0.1", "255.255.255.255",
		// Azure's wire server, Google's IPv6 metadata, Oracle's second address, in any spelling
		"168.63.129.16", "::ffff:168.63.129.16", "::ffff:a83f:8110", "fd20:ce::254", "FD20:00CE::0254", "192.0.0.192", "64:ff9b::c000:c0",
	} {
		if RefusedAddress(a) == "" {
			t.Errorf("%s was not refused", a)
		}
	}
	if !strings.Contains(RefusedAddress("::ffff:a9fe:a9fe"), "link-local") || !strings.Contains(RefusedAddress("fd00:ec2:0:0:0:0:0:254"), "metadata") || !strings.Contains(RefusedAddress("::ffff:6464:64c8"), "metadata") {
		t.Error("words")
	}
	for _, a := range []string{"127.0.0.1", "::1", "::ffff:127.0.0.1", "10.0.0.5", "192.168.1.1", "172.17.0.2", "100.64.0.1", "8.8.8.8", "2001:db8::1", "fd00:ec3::1", "fc00::1", "64:ff9b::808:808", "2002:808:808::1"} {
		if w := RefusedAddress(a); w != "" {
			t.Errorf("%s refused: %s", a, w)
		}
	}
	if !strings.Contains(RefusedAddress("not-an-address"), "could not be read") {
		t.Error("garbage")
	}
	b, _ := IPv6Bytes("::ffff:169.254.169.254")
	if b != [16]byte{10: 255, 11: 255, 12: 169, 13: 254, 14: 169, 15: 254} {
		t.Errorf("%v", b)
	}
	if x, ok := EmbeddedIPv4(mustBytes("2002:a9fe:a9fe::")); !ok || x.String() != "169.254.169.254" {
		t.Error("6to4")
	}
	if _, ok := EmbeddedIPv4(mustBytes("::1")); ok {
		t.Error("::1 carries nothing")
	}
	for _, a := range []string{"127.0.0.1", "10.1.2.3", "::1", "fd12::1", "192.0.2.1", "2001:db8::5", "100.64.1.1"} {
		if RefusedPublicAddress(a) == "" {
			t.Errorf("public-only let %s through", a)
		}
	}
	if RefusedPublicAddress("8.8.8.8") != "" {
		t.Error("8.8.8.8 is public")
	}
}

func mustBytes(s string) [16]byte { b, _ := IPv6Bytes(s); return b }

// A name is resolved once and every address it gives is checked; metadata names never resolve.
func TestGuardHost(t *testing.T) {
	was := Lookup
	defer func() { Lookup = was }()
	Lookup = func(_ context.Context, host string) ([]netip.Addr, error) {
		if host == "two.example" {
			return []netip.Addr{netip.MustParseAddr("8.8.8.8"), netip.MustParseAddr("169.254.169.254")}, nil
		}
		return []netip.Addr{netip.MustParseAddr("2001:4860::1"), netip.MustParseAddr("93.184.216.34")}, nil
	}
	if _, err := GuardHost(t.Context(), "two.example", false); err == nil || !strings.Contains(err.Error(), "link-local") {
		t.Errorf("a name with one bad address: %v", err)
	}
	if tg, err := GuardHost(t.Context(), "ok.example", false); err != nil || tg.Address != "93.184.216.34" || tg.Family != 4 {
		t.Errorf("%v %v", tg, err)
	}
	for _, h := range []string{"metadata.google.internal", "metadata", "instance-data.ec2.internal."} {
		if _, err := GuardHost(t.Context(), h, false); err == nil {
			t.Errorf("%s", h)
		}
	}
	if _, err := GuardHost(t.Context(), "localhost", true); err == nil {
		t.Error("public-only localhost")
	}
	if _, err := GuardHost(t.Context(), "[fe80::1]", false); err == nil {
		t.Error("bracketed link-local")
	}
	r := Probe(t.Context(), Spec{Kind: "http", URL: "http://[::ffff:a9fe:a9fe]/latest/meta-data"})
	if r.OK || !strings.HasPrefix(*r.Error, "Not probed: a link-local") {
		t.Errorf("%+v", r)
	}
	r = Probe(t.Context(), Spec{Kind: "tcp", Host: "169.254.169.254", Port: ptr(80)})
	if r.OK || !strings.HasPrefix(*r.Error, "Not probed:") {
		t.Errorf("%+v", r)
	}
}

func ptr(f float64) *float64 { return &f }

func TestStatusPasses(t *testing.T) {
	for _, c := range []struct {
		code   int
		expect string
		ok     bool
	}{{200, "", true}, {399, "", true}, {404, "", false}, {204, "200,204", true}, {201, "200,204", false}, {503, "5xx", true}, {301, "200-299", false}, {250, "299-200", true}, {200, "junk", true}} {
		if StatusPasses(c.code, c.expect) != c.ok {
			t.Errorf("%+v", c)
		}
	}
}

func TestTLSVerificationBeforeRequest(t *testing.T) {
	var requests atomic.Int32
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		requests.Add(1)
		w.WriteHeader(http.StatusNoContent)
	}))
	defer server.Close()
	spec := Spec{URL: strings.Replace(server.URL, "https://", "https://demo:example@", 1), TLSVerify: true}
	strict := Probe(t.Context(), spec)
	if strict.OK || strict.Code != nil || strict.Error == nil || requests.Load() != 0 {
		t.Fatalf("untrusted certificate must stop the request during handshake: requests=%d result=%+v", requests.Load(), strict)
	}
	expiry := server.Certificate().NotAfter.UnixMilli()
	if strict.CertNotAfter == nil || *strict.CertNotAfter != expiry {
		t.Fatal("strict check lost the certificate expiration")
	}
	spec.URL = server.URL
	spec.TLSVerify = false
	unchecked := Probe(t.Context(), spec)
	if !unchecked.OK || requests.Load() != 1 || unchecked.CertNotAfter == nil || *unchecked.CertNotAfter != expiry {
		t.Fatalf("explicit opt-out should still report expiration: %+v", unchecked)
	}
}
