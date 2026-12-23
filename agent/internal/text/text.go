// Package text is what the agent shares with Core's packages/shared/src/text.ts: `${{ secrets.NAME }}` interpolation (plain, and
// into compose and env files with `$` doubled), redaction of secret values in every form they travel in, the forms a
// value comes back in from compose and YAML, and the command convention (lines joined with &&).
package text

import (
	"encoding/base64"
	"encoding/hex"
	"regexp"
	"sort"
	"strings"
	"sync"
	"unicode"
	"unicode/utf16"
	"unicode/utf8"

	"github.com/mako-code/vigil/agent/internal/js"
)

// Secret is what redaction writes in place of a value.
const Secret = "«secret»"

const (
	plainFloor   = 3
	encodedFloor = 8
	lineFloor    = 8
	hexFloor     = 6
	wrapMaxBytes = 512
	wrapMin      = 16
)

var wrapWidths = []int{76, 64}

// JSONInner is JSON.stringify(s) without its quotes.
func JSONInner(s string) string {
	var b strings.Builder
	for _, r := range s {
		switch r {
		case '"':
			b.WriteString(`\"`)
		case '\\':
			b.WriteString(`\\`)
		case '\b':
			b.WriteString(`\b`)
		case '\f':
			b.WriteString(`\f`)
		case '\n':
			b.WriteString(`\n`)
		case '\r':
			b.WriteString(`\r`)
		case '\t':
			b.WriteString(`\t`)
		default:
			if r < 0x20 {
				b.WriteString(`\u00`)
				b.WriteString(hex.EncodeToString([]byte{byte(r)}))
			} else {
				b.WriteRune(r)
			}
		}
	}
	return b.String()
}

// EncodeURIComponent is JavaScript's encodeURIComponent.
func EncodeURIComponent(s string) string {
	const unreserved = "-_.!~*'()"
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		c := s[i]
		if c >= 'A' && c <= 'Z' || c >= 'a' && c <= 'z' || c >= '0' && c <= '9' || strings.IndexByte(unreserved, c) >= 0 {
			b.WriteByte(c)
			continue
		}
		b.WriteByte('%')
		b.WriteString(strings.ToUpper(hex.EncodeToString([]byte{c})))
	}
	return b.String()
}

var pctHex = regexp.MustCompile(`%[0-9A-F]{2}`)

// unicodeEscape writes \uXXXX for each UTF-16 unit of the runes `which` picks (JavaScript's replace without the u flag).
func unicodeEscape(s string, which func(rune) bool, upper bool) string {
	var b strings.Builder
	for _, r := range s {
		if !which(r) {
			b.WriteRune(r)
			continue
		}
		units := []uint16{uint16(r)}
		if r >= 0x10000 {
			a, c := utf16.EncodeRune(r)
			units = []uint16{uint16(a), uint16(c)}
		}
		for _, u := range units {
			h := hex.EncodeToString([]byte{byte(u >> 8), byte(u)})
			if upper {
				h = strings.ToUpper(h)
			}
			b.WriteString(`\u` + h)
		}
	}
	return b.String()
}

func nonASCII(r rune) bool   { return r > 0x7f }
func goHTML(r rune) bool     { return r == '&' || r == '<' || r == '>' || r == 0x2028 || r == 0x2029 }
func anyEscaped(r rune) bool { return r > 0x7f || r == '&' || r == '<' || r == '>' }

func wrappedParts(piece string) []string {
	if len(piece) <= wrapMin {
		return nil
	}
	seen := map[string]bool{}
	var out []string
	add := func(s string) {
		if !seen[s] {
			seen[s] = true
			out = append(out, s)
		}
	}
	for _, w := range wrapWidths {
		for k := 4; k < len(piece); k += 4 {
			if k <= w && k >= wrapMin {
				add(piece[:k])
			}
			tail := len(piece) - k
			if tail <= w && tail >= wrapMin {
				add(piece[k:])
			}
		}
		for g := 4; g+w < len(piece); g += 4 {
			add(piece[g : g+w])
		}
	}
	return out
}

func base64Pieces(b []byte) []string {
	whole := base64.StdEncoding.EncodeToString(b)
	out := []string{whole, strings.TrimRight(whole, "=")}
	for shift := 0; shift < 3; shift++ {
		padded := make([]byte, shift+len(b))
		copy(padded[shift:], b)
		enc := base64.StdEncoding.EncodeToString(padded)
		from := 0
		if shift > 0 {
			from = 4
		}
		to := ((shift + len(b)) / 3) * 4
		if to > from {
			out = append(out, enc[from:to])
		}
	}
	return out
}

func urlSafe(s string) string { return strings.NewReplacer("+", "-", "/", "_").Replace(s) }

var formsMu sync.Mutex
var formsCache = map[string][]string{}

var lineSplit = regexp.MustCompile(`\r?\n|\r`)

type ordered struct {
	seen map[string]bool
	list []string
}

func (o *ordered) add(s string) {
	if o.seen == nil {
		o.seen = map[string]bool{}
	}
	if !o.seen[s] {
		o.seen[s] = true
		o.list = append(o.list, s)
	}
}

// encodedForms is one secret's forms (cached: logs are redacted line by line).
func encodedForms(s string) []string {
	if js.Len(s) < plainFloor {
		return nil
	}
	formsMu.Lock()
	hit, ok := formsCache[s]
	formsMu.Unlock()
	if ok {
		return hit
	}
	var out ordered
	out.add(s)
	url := EncodeURIComponent(s)
	if url != s {
		out.add(url)
		out.add(pctHex.ReplaceAllStringFunc(url, strings.ToLower))
		out.add(strings.ReplaceAll(url, "%20", "+"))
	}
	j := JSONInner(s)
	if j != s {
		out.add(j)
		out.add(strings.ReplaceAll(j, "/", `\/`))
	}
	for _, which := range []func(rune) bool{nonASCII, goHTML, anyEscaped} {
		for _, upper := range []bool{false, true} {
			if u := unicodeEscape(j, which, upper); u != j {
				out.add(u)
			}
		}
	}
	b := []byte(s)
	if len(b) >= hexFloor {
		h := hex.EncodeToString(b)
		pairs := make([]string, len(b))
		for i := range b {
			pairs[i] = h[i*2 : i*2+2]
		}
		for _, x := range []string{h, strings.Join(pairs, " ")} {
			out.add(x)
			out.add(strings.ToUpper(x))
		}
	}
	for _, piece := range base64Pieces(b) {
		if len(piece) < encodedFloor {
			continue
		}
		out.add(piece)
		out.add(urlSafe(piece))
		if len(b) <= wrapMaxBytes {
			for _, part := range wrappedParts(piece) {
				out.add(part)
				out.add(urlSafe(part))
			}
		}
	}
	if strings.ContainsAny(s, "\r\n") {
		for _, line := range lineSplit.Split(s, -1) {
			t := js.Trim(line)
			if js.Len(t) >= lineFloor && t != s {
				for _, f := range encodedForms(t) {
					out.add(f)
				}
			}
		}
	}
	forms := make([]string, 0, len(out.list))
	for _, f := range out.list {
		if js.Len(f) >= plainFloor {
			forms = append(forms, f)
		}
	}
	formsMu.Lock()
	if len(formsCache) > 5000 {
		formsCache = map[string][]string{}
	}
	formsCache[s] = forms
	formsMu.Unlock()
	return forms
}

// RedactionForms is every form of these secrets to hide, longest first (what Redact replaces).
func RedactionForms(secrets []string) []string {
	var all ordered
	for _, s := range secrets {
		for _, f := range encodedForms(s) {
			all.add(f)
		}
	}
	out := all.list
	sort.SliceStable(out, func(i, j int) bool { return js.Len(out[i]) > js.Len(out[j]) })
	return out
}

// LongestForm is the longest form of these secrets: a stream holds back one character less.
func LongestForm(secrets []string) int {
	n := 0
	for _, f := range RedactionForms(secrets) {
		if l := js.Len(f); l > n {
			n = l
		}
	}
	return n
}

// Redact hides every secret value in text, in the forms it travels in too.
func Redact(t string, secrets []string) string {
	if t == "" || len(secrets) == 0 {
		return t
	}
	for _, f := range RedactionForms(secrets) {
		if strings.Contains(t, f) {
			t = strings.ReplaceAll(t, f, Secret)
		}
	}
	return t
}

// ------------------------------------------------------------------ interpolation

// Var is one value a reference stands for.
type Var struct {
	Value    string
	IsSecret bool
}

// Interpolated is what filling in the references gave.
type Interpolated struct {
	Text    string
	Used    []string
	Missing []string
	Secrets []string
}

const jsSpace = `\t\n\v\f\r \x{a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}`

// A reference: `${{ secrets.NAME }}`, or by its key `${{ secrets['/shop/NAME'] }}` (double quotes too). `$${{ … }}`
// is compose's escaped `$`: text, never a reference (RE2 has no look-behind, so the `$` before it is matched and kept).
const refKey = `((?:/[A-Za-z0-9_.-]+)*/?[A-Za-z_][A-Za-z0-9_.-]*)`
const refSp = `[` + jsSpace + `]*`

var varRe = regexp.MustCompile(`(\$?)\$\{\{` + refSp + `secrets` + refSp + `(?:\.` + refSp + `([A-Za-z_][A-Za-z0-9_]*)|\[` + refSp + `(?:'` + refKey + `'|"` + refKey + `")` + refSp + `\])` + refSp + `\}\}`)

// refName is a match's name or key, or "" for compose's escaped `$${{ … }}`.
func refName(m []string) string {
	if m[1] != "" {
		return ""
	}
	for _, x := range m[2:] {
		if x != "" {
			return x
		}
	}
	return ""
}

// SecretRef is the reference Vigil writes for a name or key (as text.ts secretRef).
func SecretRef(ref string) string {
	if plainRefName.MatchString(ref) {
		return "${{ secrets." + ref + " }}"
	}
	return "${{ secrets['" + ref + "'] }}"
}

var plainRefName = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*$`)

// maskRefs blanks each reference to as many `x`, so the quotes inside `secrets['/a/B']` are no line's quotes.
func maskRefs(line string) string {
	return varRe.ReplaceAllStringFunc(line, func(whole string) string {
		if refName(varRe.FindStringSubmatch(whole)) == "" {
			return whole
		}
		return strings.Repeat("x", len(whole))
	})
}

// Interpolate replaces each reference with its value; unknown names are left as written and reported.
func Interpolate(t string, vars map[string]Var) Interpolated {
	var used, missing, secrets ordered
	out := varRe.ReplaceAllStringFunc(t, func(whole string) string {
		name := refName(varRe.FindStringSubmatch(whole))
		if name == "" {
			return whole
		}
		v, ok := vars[name]
		if !ok {
			missing.add(name)
			return whole
		}
		used.add(name)
		if v.IsSecret && v.Value != "" {
			secrets.add(v.Value)
		}
		return v.Value
	})
	return Interpolated{Text: out, Used: used.list, Missing: missing.list, Secrets: secrets.list}
}

// ComposeEscape writes `$` as `$$`, so compose reads a value whole.
func ComposeEscape(v string) string { return strings.ReplaceAll(v, "$", "$$") }

const sp = `[ \t\v\f\r\x{85}\x{a0}]*`

// envName is a variable's name in an env file, as compose takes it
const envName = `[\p{L}\p{N}_.\-\[\]]+`

var (
	singleQuoted        = regexp.MustCompile(`^` + sp + `(?:export[ \t]+)?` + envName + sp + `[=:]` + sp + `'`)
	oneLineSingleQuoted = regexp.MustCompile(`^` + sp + `(?:export[ \t]+)?` + envName + sp + `[=:]` + sp + `'[^'\n]*'[ \t]*$`)
	oneLineDoubleQuoted = regexp.MustCompile(`^` + sp + `(?:export[ \t]+)?` + envName + sp + `[=:]` + sp + `"(?:[^"\\\n]|\\[^\n])*"[ \t]*$`)
	assignment          = regexp.MustCompile(`^` + sp + `(?:export[ \t]+)?` + envName + sp + `[=:]` + sp)
	quotedValue         = regexp.MustCompile(`^` + sp + `(?:export[ \t]+)?` + envName + sp + `[=:]` + sp + `['"]`)
	blankOrComment      = regexp.MustCompile(`^` + sp + `(?:#.*)?$`)
	afterQuote          = regexp.MustCompile(`^[ \t]*(?:#.*)?$`)
	endsBackslashQuote  = regexp.MustCompile(`\\'\s*$`)
)

func isJSSpaceRune(r rune) bool {
	return strings.ContainsRune("\t\n\v\f\r \u00a0\u1680\u2028\u2029\u202f\u205f\u3000\ufeff", r) || (r >= 0x2000 && r <= 0x200a)
}

// otherOrSeparator is \p{Z} or \p{C} (unassigned code points count as C, as JavaScript's tables have them).
func otherOrSeparator(r rune) bool {
	if unicode.Is(unicode.Z, r) || unicode.Is(unicode.C, r) {
		return true
	}
	return !unicode.In(r, unicode.L, unicode.M, unicode.N, unicode.P, unicode.S)
}

func plainlyWhole(line string) bool {
	l := strings.TrimSuffix(line, "\r")
	if blankOrComment.MatchString(l) {
		return true
	}
	m := assignment.FindString(l)
	if m == "" && !assignment.MatchString(l) {
		return false
	}
	v := l[len(m):]
	if v == "" {
		return true
	}
	if v[0] != '"' && v[0] != '\'' {
		r, _ := utf8.DecodeRuneInString(v)
		return !(isJSSpaceRune(r) || otherOrSeparator(r))
	}
	q := v[0]
	i := 1
	for ; i < len(v); i++ {
		if v[i] == '\\' {
			i++
		} else if v[i] == q {
			break
		}
	}
	return i < len(v) && afterQuote.MatchString(v[i+1:])
}

func merge(rs []Interpolated) Interpolated {
	var used, missing, secrets ordered
	var b strings.Builder
	for _, r := range rs {
		b.WriteString(r.Text)
		for _, x := range r.Used {
			used.add(x)
		}
		for _, x := range r.Missing {
			missing.add(x)
		}
		for _, x := range r.Secrets {
			secrets.add(x)
		}
	}
	return Interpolated{Text: b.String(), Used: used.list, Missing: missing.list, Secrets: secrets.list}
}

// envQuoted is a value inside an env file's double quotes. A backslash at its end is written by its number: before the
// closing quote, compose releases of 2024 and earlier read `\\"` as a quote that does not close.
func envQuoted(v string) string {
	v = strings.NewReplacer(`"`, `\"`, `\`, `\\`).Replace(ComposeEscape(v))
	if strings.HasSuffix(v, `\\`) {
		v = v[:len(v)-2] + `\0134`
	}
	return v
}

func isEnvSpace(r rune) bool { return r == 0x85 || isJSSpaceRune(r) }

// envReadsBare is whether an unquoted env value, quotes and backslashes aside, is read whole: no comment begins in it,
// no end goes.
func envReadsBare(v string) bool {
	if strings.TrimFunc(v, isEnvSpace) != v {
		return false
	}
	return !strings.Contains(v, " #")
}

// quotedForItsSecret is `KEY=${{ secrets.S }}` and nothing else on the line, where compose would cut the secret or change
// it: the same line with its value in quotes, which give it back whole (as text.ts quotedForItsSecret).
func quotedForItsSecret(line string, vars map[string]Var) string {
	at := assignment.FindStringIndex(maskRefs(line))
	if at == nil {
		return line
	}
	value := strings.TrimRight(line[at[1]:], " \t\r")
	r := Interpolate(value, vars)
	if len(r.Used) != 1 {
		return line
	}
	v := vars[r.Used[0]]
	if !v.IsSecret || r.Text != v.Value {
		return line
	}
	if envReadsBare(v.Value) && !strings.ContainsAny(v.Value, `"'\`) {
		return line
	}
	q := "'"
	if strings.Contains(v.Value, "'") || strings.HasSuffix(v.Value, `\`) {
		q = `"`
	}
	return line[:at[1]] + q + value + q
}

// unslotted is a text with the values of its slots written in.
func unslotted(t string, slots []slot, mark string) string {
	var b strings.Builder
	for i, part := range strings.Split(t, mark) {
		if i > 0 {
			b.WriteString(slots[i-1].value)
		}
		b.WriteString(part)
	}
	return b.String()
}

// bareLineWhole is whether a line's unquoted value, with its own comment aside, is still whole once its references are
// filled in.
func bareLineWhole(line string, vars map[string]Var) bool {
	if !strings.Contains(line, "${{") {
		return true
	}
	t, slots, mark := slotted(line, vars)
	if blankOrComment.MatchString(t) {
		return true
	}
	at := assignment.FindStringIndex(t)
	if at == nil {
		// how a line that is no assignment is read nobody knows
		for _, s := range slots {
			if strings.Contains(s.value, " #") {
				return false
			}
		}
		return true
	}
	own := t[at[1]:]
	own, _, _ = strings.Cut(own, " #")
	own = strings.TrimRight(own, " \t\r")
	return envReadsBare(unslotted(own, slots[strings.Count(t[:at[1]], mark):], mark))
}

func fillSingleQuotedLine(line string, vars, escaped map[string]Var) Interpolated {
	masked := maskRefs(line)
	open := len(singleQuoted.FindString(masked))
	close := strings.IndexByte(masked[open:], '\'')
	var a, b, c string
	a = line[:open]
	if close < 0 {
		b = line[open:]
	} else {
		b = line[open : open+close]
		c = line[open+close:]
	}
	return merge([]Interpolated{Interpolate(a, escaped), Interpolate(b, vars), Interpolate(c, escaped)})
}

// ComposeFillError is a secret an env file line cannot hold whole (its words name the variable, never the value).
type ComposeFillError struct{ Message string }

func (e *ComposeFillError) Error() string { return e.Message }

// InterpolateForCompose fills the references into a compose file (kind "compose") or an env file (kind "env"), so that
// compose reads each secret's value back exactly, or answers an error that names the secret (as text.ts).
func InterpolateForCompose(t string, vars map[string]Var, kind string) (Interpolated, error) {
	where := "an env file"
	if kind == "compose" {
		where = "a compose file"
	}
	all := Interpolate(t, vars)
	for _, name := range all.Used {
		if strings.ContainsAny(vars[name].Value, "\n\r") {
			return Interpolated{}, &ComposeFillError{"The value of " + SecretRef(name) + " contains a line break, which " + where + " cannot hold where a reference stands (it would add lines of its own there): keep the value to one line, or hand it over another way (base64 in one line, or a file the container reads)"}
		}
	}
	if kind == "compose" {
		return fillYaml(t, vars)
	}
	escaped, inDouble := map[string]Var{}, map[string]Var{}
	for k, v := range vars {
		escaped[k], inDouble[k] = v, v
		if v.IsSecret {
			escaped[k], inDouble[k] = Var{ComposeEscape(v.Value), true}, Var{envQuoted(v.Value), true}
		}
	}
	untrusted := false
	// the quote that such a line left open: up to the line that closes it, everything is inside
	open := ""
	// compose takes a byte order mark off the file's start
	bom := ""
	if strings.HasPrefix(t, "\ufeff") {
		bom = "\ufeff"
	}
	lines := strings.Split(t[len(bom):], "\n")
	for i, line := range lines {
		inside := untrusted
		if !inside {
			line = quotedForItsSecret(line, vars)
		}
		masked := maskRefs(line)
		opensSingle := singleQuoted.MatchString(masked)
		single := !inside && opensSingle
		var r Interpolated
		switch {
		case single:
			r = fillSingleQuotedLine(line, vars, escaped)
		case !inside && oneLineDoubleQuoted.MatchString(masked):
			r = Interpolate(line, inDouble)
		default:
			r = Interpolate(line, escaped)
		}
		inSingles := !inside && oneLineSingleQuoted.MatchString(masked) && oneLineSingleQuoted.MatchString(r.Text)
		inDoubles := !inside && oneLineDoubleQuoted.MatchString(masked) && oneLineDoubleQuoted.MatchString(r.Text)
		if open != "" && strings.Contains(r.Text, open) {
			open = ""
		}
		bare := open != "" || quotedValue.MatchString(masked) || bareLineWhole(line, vars)
		if !inside && !plainlyWhole(r.Text) {
			if at := quotedValue.FindString(r.Text); at != "" && strings.IndexByte(r.Text[len(at):], at[len(at)-1]) < 0 {
				open = at[len(at)-1:]
			}
		}
		for _, l := range strings.Split(r.Text, "\n") {
			if !plainlyWhole(l) {
				untrusted = true
				break
			}
		}
		if !single {
			read, at := variableReader(), 0
			refs, lastBrace := varRe.FindAllStringSubmatchIndex(line, -1), strings.LastIndex(masked, "${")
			for _, m := range refs {
				name := refName(varRe.FindStringSubmatch(line[m[0]:m[1]]))
				inside := read(masked[at:m[0]])
				at = m[0]
				if v, ok := vars[name]; ok && v.IsSecret && inside > 0 && bentInVariable(v.Value, inside == 1 && m[0] > lastBrace && len(refs) == 1 && strings.HasPrefix(line[m[1]:], "}")) {
					return Interpolated{}, variableRefusal(name)
				}
			}
		}
		for _, name := range r.Used {
			v, ok := vars[name]
			if !ok || !v.IsSecret || inDoubles {
				continue
			}
			ref := SecretRef(name)
			var cannot bool
			if inSingles {
				cannot = strings.Contains(v.Value, "'") || endsBackslashQuote.MatchString(r.Text)
			} else {
				cannot = strings.ContainsAny(v.Value, `'"\`) || (!bare && (strings.Contains(v.Value, "#") || strings.TrimFunc(v.Value, isEnvSpace) != v.Value))
			}
			dollar := opensSingle && strings.Contains(v.Value, "$")
			if inside && (cannot || dollar) {
				what := "quote, a backslash or a # after a space"
				if dollar {
					what = "$"
				}
				return Interpolated{}, &ComposeFillError{"The secret " + ref + " contains a " + what + ", and an earlier line of this env file is not one Vigil reads exactly as compose does, so it cannot tell how compose reads this one: simplify the lines above it (one KEY=value a line, each quote closed)"}
			}
			if cannot && inSingles {
				return Interpolated{}, &ComposeFillError{"The secret " + ref + " contains a single quote, or ends with a backslash, which a value in single quotes cannot hold: write the line's value in double quotes (KEY=\"" + ref + "\")"}
			}
			if cannot {
				return Interpolated{}, &ComposeFillError{"The secret " + ref + " contains a quote, a backslash or a # after a space, or begins or ends with a space, which this env file line cannot hold whole: write the line's value in double quotes (KEY=\"" + ref + "\"), with nothing after it"}
			}
		}
		lines[i] = r.Text
	}
	return Interpolated{Text: bom + strings.Join(lines, "\n"), Used: all.Used, Missing: all.Missing, Secrets: all.Secrets}, nil
}

// GoQuoted is text as Go's %q prints it, without the quotes (compose names what it could not read so).
func GoQuoted(s string) string {
	named := map[rune]string{'\\': `\\`, '"': `\"`, '\n': `\n`, '\t': `\t`, '\r': `\r`, '\a': `\a`, '\b': `\b`, '\f': `\f`, '\v': `\v`}
	var b strings.Builder
	for _, r := range s {
		switch {
		case named[r] != "":
			b.WriteString(named[r])
		case r < 0x20 || r == 0x7f:
			b.WriteString(`\x` + hex.EncodeToString([]byte{byte(r)}))
		case r != ' ' && (otherOrSeparator(r) || (r >= 0x80 && r <= 0xa0) || r == 0xad):
			if r > 0xffff {
				b.WriteString(`\U` + leftPad(strings.ToLower(hexRune(r)), 8))
			} else {
				b.WriteString(`\u` + leftPad(strings.ToLower(hexRune(r)), 4))
			}
		default:
			b.WriteRune(r)
		}
	}
	return b.String()
}

func hexRune(r rune) string {
	const digits = "0123456789abcdef"
	if r == 0 {
		return "0"
	}
	var out []byte
	for v := uint32(r); v > 0; v >>= 4 {
		out = append([]byte{digits[v&15]}, out...)
	}
	return string(out)
}

func leftPad(s string, n int) string {
	for len(s) < n {
		s = "0" + s
	}
	return s
}

var notPrintableASCII = regexp.MustCompile(`[^\x20-\x7e]`)
var quoteSplit = regexp.MustCompile(`['"]`)

// SecretForms is every form a secret comes back in from compose and YAML: as it is, with `$` doubled, and YAML's
// single- and double-quoted escapes of both, and its pieces (for redact lists).
func SecretForms(v string) []string {
	var out ordered
	out.add(v)
	for _, x := range []string{v, ComposeEscape(v)} {
		out.add(x)
		out.add(strings.ReplaceAll(x, "'", "''"))
		out.add(JSONInner(x))
		out.add(GoQuoted(x))
		out.add(envQuoted(v))
		for _, piece := range notPrintableASCII.Split(x, -1) {
			if len(piece) < 3 || piece == x {
				continue
			}
			out.add(piece)
			out.add(GoQuoted(piece))
		}
		for _, piece := range quoteSplit.Split(x, -1) {
			if js.Len(piece) < 3 || piece == x {
				continue
			}
			out.add(piece)
			out.add(JSONInner(piece))
			out.add(GoQuoted(piece))
		}
	}
	return out.list
}

// ------------------------------------------------------------------ commands

// Lines are the non-empty, non-comment lines, trimmed.
func Lines(t string) []string {
	var out []string
	for _, l := range regexp.MustCompile(`\r?\n`).Split(t, -1) {
		l = js.Trim(l)
		if l != "" && !strings.HasPrefix(l, "#") {
			out = append(out, l)
		}
	}
	return out
}

// JoinCommand is the command convention: comment lines dropped, the rest joined with && (shell mode keeps the script).
func JoinCommand(command string, shellMode bool) string {
	if shellMode {
		return command
	}
	return strings.Join(Lines(command), " && ")
}
