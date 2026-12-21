package probe

import (
	"net/netip"
	"testing"
)

// FuzzRefusedAddress: reading an address never panics, and an IPv6 address that carries a refused IPv4 one (in any of
// the forms EmbeddedIPv4 reads) is refused itself.
func FuzzRefusedAddress(f *testing.F) {
	for _, s := range []string{"169.254.169.254", "::ffff:169.254.169.254", "::ffff:0:169.254.169.254", "64:ff9b::a9fe:a9fe", "2002:a9fe:a9fe::", "2001:db8::5efe:a9fe:a9fe", "fe80::1%eth0", "::", "::1", "1.2.3.4", "0x7f.1", "[::1]"} {
		f.Add(s)
	}
	f.Fuzz(func(t *testing.T, ip string) {
		why := RefusedAddress(ip)
		pub := RefusedPublicAddress(ip)
		if why != "" && pub == "" {
			t.Fatalf("%q refused for a probe (%s) and taken as public", ip, why)
		}
		b, ok := IPv6Bytes(ip)
		if !ok {
			return
		}
		if inner, ok := EmbeddedIPv4(b); ok && RefusedAddress(inner.String()) != "" && why == "" {
			t.Fatalf("%q carries %s and is not refused", ip, inner)
		}
		if a := netip.AddrFrom16(b); a.IsLinkLocalUnicast() && why == "" {
			t.Fatalf("%q is link-local and is not refused", ip)
		}
	})
}
