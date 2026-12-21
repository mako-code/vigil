package probe

import "testing"

func TestTranslatedAddresses(t *testing.T) {
	t.Run("a metadata address inside an IPv4-translated or ISATAP IPv6 address is refused", func(t *testing.T) {
		for _, ip := range []string{
			"::ffff:0:169.254.169.254", // SIIT (RFC 7915), IPv4-translated
			"::ffff:0:a9fe:a9fe",
			"2001:db8::5efe:169.254.169.254",     // ISATAP
			"2001:db8::200:5efe:169.254.169.254", // ISATAP, the universal bit set
			"::ffff:0:168.63.129.16",
		} {
			if RefusedAddress(ip) == "" {
				t.Errorf("%s is not refused", ip)
			}
		}
		// an address that carries a public IPv4 one is still probed
		for _, ip := range []string{"2001:db8::5efe:8.8.8.8", "2606:4700::1111"} {
			if w := RefusedAddress(ip); w != "" {
				t.Errorf("%s refused: %s", ip, w)
			}
		}
	})
}
