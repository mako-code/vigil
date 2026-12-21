// Package js holds the few JavaScript semantics the protocol depends on, so the Go agent reads and writes exactly
// what the TypeScript Core does: string lengths in UTF-16 units, Node's lenient base64, String() of a JSON value,
// Number() of a setting, trim, and JSON written as JSON.stringify writes it (no HTML escaping).
package js

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"math"
	"strconv"
	"strings"
	"unicode/utf16"
	"unicode/utf8"
)

// Len is a string's length as JavaScript counts it (UTF-16 code units).
func Len(s string) int {
	n := 0
	for _, r := range s {
		if r >= 0x10000 {
			n += 2
		} else {
			n++
		}
	}
	return n
}

// Slice is s.slice(0, n) in UTF-16 units (a pair cut in half becomes U+FFFD, as it would once written as UTF-8).
func Slice(s string, n int) string {
	if Len(s) <= n {
		return s
	}
	u := utf16.Encode([]rune(s))
	return string(utf16.Decode(u[:n]))
}

// isSpace is JavaScript's WhiteSpace and LineTerminator set (what String.prototype.trim removes).
func isSpace(r rune) bool {
	switch r {
	case '\t', '\n', '\v', '\f', '\r', ' ', 0xa0, 0x1680, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff:
		return true
	}
	return r >= 0x2000 && r <= 0x200a
}

// Trim is String.prototype.trim.
func Trim(s string) string { return strings.TrimFunc(s, isSpace) }

// B64Decode reads base64 the way Node's Buffer.from(s, 'base64') does: either alphabet, padding optional, and any
// character outside the alphabet skipped; it stops at the first '='. Trailing bits that make no whole byte are dropped.
func B64Decode(s string) []byte {
	out := make([]byte, 0, len(s)*3/4+1)
	var acc uint32
	bits := 0
	for i := 0; i < len(s); i++ {
		c := s[i]
		var v byte
		switch {
		case c >= 'A' && c <= 'Z':
			v = c - 'A'
		case c >= 'a' && c <= 'z':
			v = c - 'a' + 26
		case c >= '0' && c <= '9':
			v = c - '0' + 52
		case c == '+' || c == '-':
			v = 62
		case c == '/' || c == '_':
			v = 63
		case c == '=':
			return out
		default:
			continue
		}
		acc = acc<<6 | uint32(v)
		bits += 6
		if bits >= 8 {
			bits -= 8
			out = append(out, byte(acc>>uint(bits)))
			acc &= (1 << uint(bits)) - 1
		}
	}
	return out
}

// B64 is Buffer.toString('base64'): the standard alphabet, padded.
func B64(b []byte) string { return base64.StdEncoding.EncodeToString(b) }

// NumberString is String(n) for a number JSON can hold.
func NumberString(f float64) string {
	if f == 0 {
		return "0"
	}
	if math.Abs(f) >= 1e21 || (math.Abs(f) < 1e-6) {
		s := strconv.FormatFloat(f, 'e', -1, 64)
		// Go writes 1e-07 where JavaScript writes 1e-7
		s = strings.Replace(s, "e-0", "e-", 1)
		s = strings.Replace(s, "e+0", "e+", 1)
		return s
	}
	return strconv.FormatFloat(f, 'f', -1, 64)
}

// String is String(v ?? ”) of a JSON value: what plainWords makes of whatever a peer sent.
func String(raw json.RawMessage) string {
	var v any
	if len(raw) == 0 || json.Unmarshal(raw, &v) != nil {
		return ""
	}
	return stringOf(v, true)
}

func stringOf(v any, top bool) string {
	switch x := v.(type) {
	case nil:
		if top {
			return ""
		}
		return ""
	case string:
		return x
	case bool:
		if x {
			return "true"
		}
		return "false"
	case float64:
		return NumberString(x)
	case []any:
		parts := make([]string, len(x))
		for i, e := range x {
			parts[i] = stringOf(e, false)
		}
		return strings.Join(parts, ",")
	default:
		return "[object Object]"
	}
}

// Number is Number(s) for a setting: ” and blanks are 0; decimal, 0x/0o/0b and Infinity; anything else NaN.
func Number(s string) float64 {
	t := Trim(s)
	if t == "" {
		return 0
	}
	switch t {
	case "Infinity", "+Infinity":
		return math.Inf(1)
	case "-Infinity":
		return math.Inf(-1)
	}
	if len(t) > 2 && t[0] == '0' {
		base := 0
		switch t[1] {
		case 'x', 'X':
			base = 16
		case 'o', 'O':
			base = 8
		case 'b', 'B':
			base = 2
		}
		if base != 0 {
			n, err := strconv.ParseUint(t[2:], base, 64)
			if err != nil || strings.Contains(t[2:], "_") {
				return math.NaN()
			}
			return float64(n)
		}
	}
	for i := 0; i < len(t); i++ {
		c := t[i]
		if !(c >= '0' && c <= '9' || c == '.' || c == 'e' || c == 'E' || c == '+' || c == '-') {
			return math.NaN()
		}
	}
	f, err := strconv.ParseFloat(t, 64)
	if err != nil {
		return math.NaN()
	}
	return f
}

// Marshal is JSON.stringify for what the agent sends: no HTML escaping, no trailing newline.
func Marshal(v any) ([]byte, error) {
	var b bytes.Buffer
	enc := json.NewEncoder(&b)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		return nil, err
	}
	out := b.Bytes()
	return out[:len(out)-1], nil
}

// ValidUTF8 replaces what is not UTF-8 the way Buffer.toString('utf8') does (each bad sequence is U+FFFD).
func ValidUTF8(b []byte) string {
	if utf8.Valid(b) {
		return string(b)
	}
	return strings.ToValidUTF8(string(b), "�")
}
