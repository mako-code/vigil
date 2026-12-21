// Package probe is one probe from this server (net.probe): an HTTP(S) request or a TCP connection, for a check or a
// deploy's health URL, and the guard every address the agent fetches goes through (guardHost).
//
// What is refused is what a container usually cannot reach but this agent, a process on the host, can: link-local
// addresses (cloud metadata), the metadata services' other addresses and names (Azure's wire server,
// Google's IPv6 metadata, Oracle's second address), unspecified, multicast, reserved and broadcast addresses, and any of
// those inside an IPv6 address that carries an IPv4 one (mapped, compatible, NAT64, 6to4), in any form it is written
// (read into bytes, checked by subnet). A name is resolved once, every address it gives is checked, and
// the connection goes to the checked address (the Host header and TLS name stay the name). Redirects are never
// followed. At most 256 KB of a body is read, only to look for the keyword.
package probe

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"io"
	"math"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"syscall"
	"time"
)

const bodyMax = 256 * 1024

var metadataNames = regexp.MustCompile(`(?i)^(metadata|metadata\.google\.internal|instance-data|instance-data\.ec2\.internal|metadata\.azure\.internal)\.?$`)
var localhostName = regexp.MustCompile(`(?i)^localhost\.?$|\.localhost\.?$`)

type rule struct {
	p   netip.Prefix
	why string
}

func rules(xs [][2]string) []rule {
	out := make([]rule, len(xs))
	for i, x := range xs {
		out[i] = rule{netip.MustParsePrefix(x[0]), x[1]}
	}
	return out
}

var v4Blocked = rules([][2]string{
	{"169.254.0.0/16", "a link-local address, where cloud metadata answers"},
	{"100.100.100.200/32", "a cloud metadata address"},
	{"168.63.129.16/32", "a cloud metadata address"},
	{"192.0.0.192/32", "a cloud metadata address"},
	{"0.0.0.0/8", "an unspecified address"},
	{"224.0.0.0/4", "a multicast address"},
	{"240.0.0.0/4", "a reserved or broadcast address"},
})
var v6Blocked = rules([][2]string{
	{"::/128", "an unspecified address"},
	{"fe80::/10", "a link-local address"},
	{"ff00::/8", "a multicast address"},
	{"fd00:ec2::/64", "a cloud metadata address"},
	{"fd20:ce::/64", "a cloud metadata address"},
})
var v4Private = rules([][2]string{
	{"127.0.0.0/8", "a loopback address"},
	{"10.0.0.0/8", "a private address"},
	{"172.16.0.0/12", "a private address"},
	{"192.168.0.0/16", "a private address"},
	{"100.64.0.0/10", "a shared (carrier-grade NAT) address"},
	{"198.18.0.0/15", "a benchmarking address"},
	{"192.0.0.0/24", "a protocol assignment address"},
	{"192.0.2.0/24", "a documentation address"},
	{"198.51.100.0/24", "a documentation address"},
	{"203.0.113.0/24", "a documentation address"},
})
var v6Private = rules([][2]string{
	{"::1/128", "a loopback address"},
	{"fc00::/7", "a unique-local (private) address"},
	{"fec0::/10", "a site-local (private) address"},
	{"::ffff:0:0:0/96", "a translated (SIIT) address"},
	{"2001::/32", "a Teredo tunnel address"},
	{"2001:db8::/32", "a documentation address"},
})

var dottedV4 = regexp.MustCompile(`^(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$`)

// IsIPv4 is a dotted-quad IPv4 address, as Node's net.isIPv4 reads one.
func IsIPv4(s string) bool { return dottedV4.MatchString(s) }

// IPv6Bytes is an IPv6 address as its 16 bytes (a zone dropped, a dotted IPv4 tail read too), or false.
func IPv6Bytes(ip string) ([16]byte, bool) {
	t := strings.ToLower(ip)
	if i := strings.IndexByte(t, '%'); i >= 0 {
		t = t[:i]
	}
	if !strings.Contains(t, ":") {
		return [16]byte{}, false
	}
	a, err := netip.ParseAddr(t)
	if err != nil || !a.Is6() {
		return [16]byte{}, false
	}
	return a.As16(), true
}

func zero(b []byte) bool {
	for _, x := range b {
		if x != 0 {
			return false
		}
	}
	return true
}

// EmbeddedIPv4 is the IPv4 address an IPv6 one carries (mapped, compatible, NAT64, 6to4), or false.
func EmbeddedIPv4(b [16]byte) (netip.Addr, bool) {
	v4 := func(at int) (netip.Addr, bool) {
		return netip.AddrFrom4([4]byte{b[at], b[at+1], b[at+2], b[at+3]}), true
	}
	if zero(b[0:10]) && b[10] == 0xff && b[11] == 0xff {
		return v4(12)
	}
	if zero(b[0:12]) && !(zero(b[12:15]) && (b[15] == 0 || b[15] == 1)) {
		return v4(12)
	}
	if b[0] == 0 && b[1] == 0x64 && b[2] == 0xff && b[3] == 0x9b && (zero(b[4:12]) || (b[4] == 0 && b[5] == 1)) {
		return v4(12)
	}
	if b[0] == 0x20 && b[1] == 0x02 {
		return v4(2)
	}
	// IPv4-translated (::ffff:0:a.b.c.d, RFC 7915) and ISATAP (…:0:5efe:a.b.c.d, RFC 5214)
	if zero(b[0:8]) && b[8] == 0xff && b[9] == 0xff && b[10] == 0 && b[11] == 0 {
		return v4(12)
	}
	if b[8]&0xfd == 0 && b[9] == 0 && b[10] == 0x5e && b[11] == 0xfe {
		return v4(12)
	}
	return netip.Addr{}, false
}

func match(rs []rule, a netip.Addr) string {
	for _, r := range rs {
		if r.p.Contains(a) {
			return r.why
		}
	}
	return ""
}

func refused(ip string, v4 []rule, v6 []rule, base func(string) string) string {
	if base != nil {
		if why := base(ip); why != "" {
			return why
		}
	}
	if IsIPv4(ip) {
		return match(v4, netip.MustParseAddr(ip))
	}
	b, ok := IPv6Bytes(ip)
	if !ok {
		return "an address that could not be read"
	}
	if why := match(v6, netip.AddrFrom16(b)); why != "" {
		return why
	}
	if inner, ok := EmbeddedIPv4(b); ok {
		return match(v4, inner)
	}
	return ""
}

// RefusedAddress is why an address may not be probed, or "" when it may. Every textual form is read.
func RefusedAddress(ip string) string { return refused(ip, v4Blocked, v6Blocked, nil) }

// RefusedPublicAddress is why an address is not a public one (RefusedAddress's rules, then private ranges).
func RefusedPublicAddress(ip string) string {
	return refused(ip, v4Private, v6Private, RefusedAddress)
}

// Refused is a guard's refusal.
type Refused struct{ Why string }

func (r *Refused) Error() string { return r.Why }

// Lookup is how names resolve (tests replace it).
var Lookup = func(ctx context.Context, host string) ([]netip.Addr, error) {
	ips, err := net.DefaultResolver.LookupNetIP(ctx, "ip", host)
	return ips, err
}

// Target is a checked address to connect to.
type Target struct {
	Address string
	Family  int
}

func isIP(s string) bool {
	if IsIPv4(s) {
		return true
	}
	_, ok := IPv6Bytes(s)
	return ok
}

// GuardHost is the checked address to connect to for a host; publicOnly refuses private and loopback ones too.
func GuardHost(ctx context.Context, host string, publicOnly bool) (Target, error) {
	why := RefusedAddress
	if publicOnly {
		why = RefusedPublicAddress
	}
	bare := strings.TrimSuffix(strings.TrimPrefix(host, "["), "]")
	if isIP(bare) {
		if w := why(bare); w != "" {
			return Target{}, &Refused{w}
		}
		fam := 4
		if !IsIPv4(bare) {
			fam = 6
		}
		return Target{bare, fam}, nil
	}
	if metadataNames.MatchString(bare) {
		return Target{}, &Refused{"a cloud metadata name"}
	}
	if publicOnly && localhostName.MatchString(bare) {
		return Target{}, &Refused{"a loopback name"}
	}
	found, err := Lookup(ctx, strings.TrimSuffix(bare, "."))
	if err != nil {
		return Target{}, err
	}
	if len(found) == 0 {
		return Target{}, &net.DNSError{Err: "not found", Name: bare, IsNotFound: true}
	}
	for _, a := range found {
		if w := why(a.Unmap().String()); w != "" {
			return Target{}, &Refused{w}
		}
	}
	first := found[0]
	for _, a := range found {
		if a.Unmap().Is4() {
			first = a
			break
		}
	}
	fam := 6
	if first.Unmap().Is4() {
		fam = 4
	}
	return Target{first.Unmap().String(), fam}, nil
}

// ErrorWords is a socket, DNS or TLS failure in plain words.
func ErrorWords(err error, timeoutS int) string {
	var r *Refused
	if errors.As(err, &r) {
		return "Not probed: " + r.Why
	}
	var ne net.Error
	if errors.Is(err, context.DeadlineExceeded) || (errors.As(err, &ne) && ne.Timeout()) {
		return fmt.Sprintf("No answer in %d s", timeoutS)
	}
	switch {
	case errors.Is(err, syscall.ECONNREFUSED):
		return "Connection refused"
	case errors.Is(err, syscall.ECONNRESET), errors.Is(err, syscall.EPIPE), errors.Is(err, io.EOF), errors.Is(err, io.ErrUnexpectedEOF):
		return "The connection was closed before an answer"
	case errors.Is(err, syscall.EHOSTUNREACH), errors.Is(err, syscall.ENETUNREACH), errors.Is(err, syscall.EADDRNOTAVAIL):
		return "The address cannot be reached"
	}
	var dns *net.DNSError
	if errors.As(err, &dns) {
		return "The name is not in DNS"
	}
	var inv x509.CertificateInvalidError
	if errors.As(err, &inv) {
		if inv.Reason == x509.Expired {
			return "The certificate has expired"
		}
		return "TLS: " + strings.ToLower(inv.Error())
	}
	var ua x509.UnknownAuthorityError
	if errors.As(err, &ua) {
		return "The certificate is self-signed"
	}
	var hn x509.HostnameError
	if errors.As(err, &hn) {
		return "The certificate is for another name"
	}
	msg := err.Error()
	if len(msg) > 160 {
		msg = msg[:160]
	}
	return msg
}

// Spec is a ProbeSpec.
type Spec struct {
	Kind          string   `json:"kind"`
	URL           string   `json:"url,omitempty"`
	Host          string   `json:"host,omitempty"`
	Port          *float64 `json:"port,omitempty"`
	Expect        string   `json:"expect,omitempty"`
	Keyword       string   `json:"keyword,omitempty"`
	KeywordAbsent bool     `json:"keyword_absent,omitempty"`
	TimeoutS      *float64 `json:"timeout_s,omitempty"`
	TLSVerify     bool     `json:"tls_verify,omitempty"`
}

// Result is a ProbeResult.
type Result struct {
	OK           bool    `json:"ok"`
	MS           *int64  `json:"ms"`
	Code         *int    `json:"code"`
	Error        *string `json:"error"`
	CertNotAfter *int64  `json:"cert_not_after"`
}

func fail(e string, ms *int64, code *int, cert *int64) Result {
	return Result{OK: false, MS: ms, Code: code, Error: &e, CertNotAfter: cert}
}

var xx = regexp.MustCompile(`(?i)^([1-5])xx$`)
var rng = regexp.MustCompile(`^(\d{3})(?:-(\d{3}))?$`)

// StatusPasses says whether a status is one `expect` takes (200-399, 2xx, 200,204; empty or unreadable: 200-399).
func StatusPasses(code int, expect string) bool {
	var ranges [][2]int
	for _, part := range regexp.MustCompile(`[,\s]+`).Split(expect, -1) {
		if part == "" {
			continue
		}
		if m := xx.FindStringSubmatch(part); m != nil {
			n, _ := strconv.Atoi(m[1])
			ranges = append(ranges, [2]int{n * 100, n*100 + 99})
			continue
		}
		if m := rng.FindStringSubmatch(part); m != nil {
			lo, _ := strconv.Atoi(m[1])
			hi := lo
			if m[2] != "" {
				hi, _ = strconv.Atoi(m[2])
			}
			ranges = append(ranges, [2]int{min(lo, hi), max(lo, hi)})
		}
	}
	if len(ranges) == 0 {
		ranges = [][2]int{{200, 399}}
	}
	for _, r := range ranges {
		if code >= r[0] && code <= r[1] {
			return true
		}
	}
	return false
}

// Probe is one probe. It never fails: what went wrong is in Error.
func Probe(ctx context.Context, p Spec) Result {
	t := 10.0
	if p.TimeoutS != nil {
		t = *p.TimeoutS
	}
	timeoutS := int(math.Max(1, math.Min(120, math.Round(t))))
	if math.IsNaN(t) {
		timeoutS = 1
	}
	if p.Kind == "tcp" {
		return probeTCP(ctx, p, timeoutS)
	}
	return probeHTTP(ctx, p, timeoutS)
}

func since(t0 time.Time) *int64 { ms := time.Since(t0).Milliseconds(); return &ms }

func probeTCP(ctx context.Context, p Spec, timeoutS int) Result {
	if p.Host == "" {
		return fail("No host to connect to", nil, nil, nil)
	}
	if p.Port == nil || *p.Port != math.Trunc(*p.Port) || *p.Port < 1 || *p.Port > 65535 {
		return fail("No port to connect to (1 to 65535)", nil, nil, nil)
	}
	ctx, cancel := context.WithTimeout(ctx, time.Duration(timeoutS)*time.Second)
	defer cancel()
	target, err := GuardHost(ctx, p.Host, false)
	if err != nil {
		return fail(ErrorWords(err, timeoutS), nil, nil, nil)
	}
	t0 := time.Now()
	c, err := (&net.Dialer{}).DialContext(ctx, "tcp", net.JoinHostPort(target.Address, strconv.Itoa(int(*p.Port))))
	if err != nil {
		return fail(ErrorWords(err, timeoutS), nil, nil, nil)
	}
	c.Close()
	return Result{OK: true, MS: since(t0)}
}

func probeHTTP(ctx context.Context, p Spec, timeoutS int) Result {
	u, err := url.Parse(strings.TrimSpace(p.URL))
	if err != nil || u.Scheme == "" || u.Host == "" {
		return fail("Not a URL", nil, nil, nil)
	}
	if u.Scheme != "http" && u.Scheme != "https" {
		return fail("Only http and https URLs are probed", nil, nil, nil)
	}
	ctx, cancel := context.WithTimeout(ctx, time.Duration(timeoutS)*time.Second)
	defer cancel()
	target, err := GuardHost(ctx, u.Hostname(), false)
	if err != nil {
		return fail(ErrorWords(err, timeoutS), nil, nil, nil)
	}
	secure := u.Scheme == "https"
	port := u.Port()
	if port == "" {
		port = "80"
		if secure {
			port = "443"
		}
	}
	var cert *int64
	var verifyErr error
	tr := &http.Transport{
		Proxy:             nil,
		DisableKeepAlives: true,
		DialContext: func(ctx context.Context, network, _ string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(ctx, "tcp", net.JoinHostPort(target.Address, port))
		},
		TLSClientConfig: &tls.Config{
			InsecureSkipVerify: true, //nolint:gosec // the chain and the name are checked below when asked; the end date is read either way
			ServerName:         serverName(u.Hostname()),
			VerifyConnection: func(cs tls.ConnectionState) error {
				if len(cs.PeerCertificates) == 0 {
					return nil
				}
				end := cs.PeerCertificates[0].NotAfter.UnixMilli()
				cert = &end
				if p.TLSVerify {
					opts := x509.VerifyOptions{DNSName: u.Hostname(), Intermediates: x509.NewCertPool()}
					for _, c := range cs.PeerCertificates[1:] {
						opts.Intermediates.AddCert(c)
					}
					_, verifyErr = cs.PeerCertificates[0].Verify(opts)
				}
				return nil
			},
		},
	}
	client := &http.Client{Transport: tr, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	req, err := http.NewRequestWithContext(ctx, "GET", u.String(), nil)
	if err != nil {
		return fail("Not a URL", nil, nil, nil)
	}
	req.Header.Set("user-agent", "vigil-check/1")
	req.Header.Set("accept", "*/*")
	req.Close = true
	if u.User != nil {
		pw, _ := u.User.Password()
		req.SetBasicAuth(u.User.Username(), pw)
	}
	t0 := time.Now()
	res, err := client.Do(req)
	if err != nil {
		return fail(ErrorWords(err, timeoutS), nil, nil, cert)
	}
	defer res.Body.Close()
	ms := since(t0)
	code := res.StatusCode
	if secure && p.TLSVerify && verifyErr != nil {
		return fail(ErrorWords(verifyErr, timeoutS), ms, &code, cert)
	}
	if !StatusPasses(code, p.Expect) {
		e := p.Expect
		if e == "" {
			e = "200-399"
		}
		return fail(fmt.Sprintf("Answered %d, expected %s", code, e), ms, &code, cert)
	}
	if p.Keyword == "" {
		return Result{OK: true, MS: ms, Code: &code, CertNotAfter: cert}
	}
	body, _ := io.ReadAll(io.LimitReader(res.Body, bodyMax))
	has := strings.Contains(string(body), p.Keyword)
	if p.KeywordAbsent {
		if has {
			return fail(`The page contains "`+p.Keyword+`"`, ms, &code, cert)
		}
		return Result{OK: true, MS: ms, Code: &code, CertNotAfter: cert}
	}
	if !has {
		return fail(`"`+p.Keyword+`" is not on the page`, ms, &code, cert)
	}
	return Result{OK: true, MS: ms, Code: &code, CertNotAfter: cert}
}

func serverName(host string) string {
	if isIP(strings.Trim(host, "[]")) {
		return ""
	}
	return host
}
