package text

import (
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"
)

// yamlScalar is where a scalar of a YAML text stands (as shared yaml-scalars.ts has it, whose test holds it beside a
// parser): style is plain, single, double, block, comment or other (a tag, an anchor, an alias).
type yamlScalar struct {
	start, end int
	style      string
	// key: a mapping's key; value: what a key maps to (an item of a list is not); flow: inside […] or {…}
	key, value, flow bool
	// at is the key it stands at (for a key: the one around it)
	at *yamlPlace
	// folded: a `>` block; indented: a block that says how far it is indented (`|2`)
	folded, indented bool
}

var (
	blockHeader = regexp.MustCompile(`^[|>][-+0-9]*(?:[ \t]*|[ \t]+#[^\n]*)\r?$`)
	blockDigit  = regexp.MustCompile(`[1-9]`)
)

func yamlScalars(t string) []yamlScalar {
	var out []yamlScalar
	n := len(t)
	gap := func(i int) bool { return i >= n || t[i] == ' ' || t[i] == '\t' || t[i] == '\n' || t[i] == '\r' }
	isFlow := func(i int) bool { return i < n && strings.IndexByte(",[]{}", t[i]) >= 0 }
	lineEnd := func(i int) int {
		if i < n {
			if e := strings.IndexByte(t[i:], '\n'); e >= 0 {
				return i + e
			}
		}
		return n
	}
	// nextLine is the next line from i on that is not blank: where it starts, and its first character
	nextLine := func(i int) (at, first int, ok bool) {
		for at := i; at < n; at = lineEnd(at) + 1 {
			c := at
			for c < n && t[c] == ' ' {
				c++
			}
			d := c
			for d < n && t[d] != '\n' && gap(d) {
				d++
			}
			if d < n && t[d] != '\n' {
				return at, c, true
			}
		}
		return 0, 0, false
	}
	i, line, depth := 0, 0, 0
	// (a byte order mark is no part of the first key)
	if strings.HasPrefix(t, "\ufeff") {
		i, line = len("\ufeff"), len("\ufeff")
	}
	// the column of the key or the dash whose value comes next; of the tag or anchor before the scalar that comes next
	parent, props := -1, -1
	value := false
	// the keys and list items above this place, each with its column; and for each open flow collection its own place and
	// the one it is at. Never copied for a scalar: the time this takes grows with the text, however deep it is
	type level struct {
		column int
		at     *yamlPlace
		item   bool
	}
	var keys []level
	var flows []struct{ self, at *yamlPlace }
	root := &yamlPlace{}
	here := func() *yamlPlace {
		switch {
		case depth > 0:
			return flows[depth-1].at
		case len(keys) > 0:
			return keys[len(keys)-1].at
		}
		return root
	}
	anchors := map[string]*yamlPlace{}
	// an anchor on this line whose node has not come yet
	anchor, anchorLine := "", -1
	push := func(x yamlScalar) {
		x.flow, x.at = depth > 0, here()
		out = append(out, x)
	}
	for i < n {
		c := t[i]
		if c == '\n' {
			i++
			line = i
			props = -1
			continue
		}
		if gap(i) {
			i++
			continue
		}
		if c == '#' && (i == line || gap(i-1)) {
			end := lineEnd(i)
			push(yamlScalar{start: i, end: end, style: "comment", value: value})
			i = end
			continue
		}
		if i == line && depth == 0 && (c == '%' || ((strings.HasPrefix(t[i:], "---") || strings.HasPrefix(t[i:], "...")) && gap(i+3))) {
			if c == '%' {
				i = lineEnd(i)
			} else {
				i += 3
			}
			parent = -1
			keys = nil
			continue
		}
		if depth == 0 && (c == '-' || c == '?') && gap(i+1) {
			parent = i - line
			if c == '-' {
				for n := len(keys); n > 0 && (keys[n-1].column > parent || (keys[n-1].item && keys[n-1].column == parent)); n-- {
					keys = keys[:n-1]
				}
				keys = append(keys, level{parent, &yamlPlace{up: here()}, true})
			}
			value = false
			i++
			continue
		}
		afterQuote := len(out) > 0 && out[len(out)-1].end == i && (out[len(out)-1].style == "double" || out[len(out)-1].style == "single")
		if c == ':' && (gap(i+1) || (depth > 0 && (isFlow(i+1) || afterQuote))) {
			value = true
			i++
			continue
		}
		if (depth > 0 && isFlow(i)) || c == '[' || c == '{' {
			self := here()
			props = -1
			switch c {
			case '[', '{':
				flows = append(flows, struct{ self, at *yamlPlace }{self, &yamlPlace{up: self}})
			case ']', '}':
				flows = flows[:len(flows)-1]
			default:
				flows[depth-1].at = &yamlPlace{up: flows[depth-1].self}
			}
			depth = len(flows)
			value = false
			i++
			continue
		}
		start := i
		if c == '&' || c == '*' || c == '!' {
			for !gap(i) && (depth == 0 || !isFlow(i)) {
				i++
			}
			push(yamlScalar{start: start, end: i, style: "other", value: value})
			switch name := t[start+1 : i]; c {
			case '&':
				anchors[name] = here()
				anchor, anchorLine = name, line
			case '*':
				use := here()
				// what is merged stands where the "<<" does, one of a list of them too
				if use.name == "" && use.up != nil && use.up.name == "<<" {
					use = use.up
				}
				if use.name == "<<" {
					use = use.up
				}
				if node := anchors[name]; node != nil && node != use {
					node.uses = append(node.uses, use)
				}
			}
			if props < 0 {
				props = start - line
			}
			continue
		}
		if eol := lineEnd(i); depth == 0 && (c == '|' || c == '>') && blockHeader.MatchString(t[i:eol]) {
			header, _, hasComment := strings.Cut(t[i:eol], "#")
			if hasComment {
				push(yamlScalar{start: i + len(header), end: eol, style: "comment", value: value})
			}
			digit := blockDigit.FindString(header)
			at, first, ok := nextLine(eol + 1)
			indent := 0
			if digit != "" {
				indent = max(parent, 0) + int(digit[0]-'0')
			} else if ok {
				indent = first - at
			}
			end := min(eol+1, n)
			if indent > parent {
				for at, first, ok := nextLine(end); ok && first-at >= indent; at, first, ok = nextLine(end) {
					end = min(lineEnd(at)+1, n)
				}
			}
			if end > eol+1 {
				push(yamlScalar{start: eol + 1, end: end, style: "block", value: value, folded: c == '>', indented: digit != ""})
				value = false
			}
			i, line, props = end, end, -1
			continue
		}
		style, from, several := "plain", line, false
		if c == '"' || c == '\'' {
			style = "single"
			if c == '"' {
				style = "double"
			}
			for i++; i < n; i++ {
				if c == '"' && t[i] == '\\' {
					i++
				} else if t[i] == c {
					if c == '\'' && i+1 < n && t[i+1] == '\'' {
						i++
					} else {
						break
					}
				}
			}
			several = strings.IndexByte(t[start:min(i, n)], '\n') >= 0
			if i >= n {
				style = "other"
			}
			i = min(i+1, n)
		} else {
			for ; i < n; i++ {
				if (t[i] == ':' && (gap(i+1) || (depth > 0 && isFlow(i+1)))) || (t[i] == '#' && gap(i-1)) || (depth > 0 && isFlow(i)) {
					break
				}
				if t[i] == '\n' {
					at, k, ok := nextLine(i + 1)
					indent := k - at
					for ok && k < n && gap(k) {
						k++
					}
					if !ok || t[k] == '#' || (depth == 0 && indent <= parent) {
						break
					}
					i = k - 1
					several = true
				}
			}
			for i > start+1 && gap(i-1) {
				i--
			}
		}
		end := i
		if several {
			line = start + strings.LastIndexByte(t[start:end], '\n') + 1
		}
		k := end
		for k < n && (t[k] == ' ' || t[k] == '\t') {
			k++
		}
		key := k < n && t[k] == ':' && (gap(k+1) || (depth > 0 && (style != "plain" || isFlow(k+1))))
		push(yamlScalar{start: start, end: end, style: style, key: key, value: value && !key})
		value = false
		if key {
			name := t[start:end]
			if style != "plain" {
				name = t[start+1 : end-1]
			}
			// (an anchor before a key is the key's own)
			if props >= 0 && anchorLine == from {
				delete(anchors, anchor)
			}
			if depth > 0 {
				flows[depth-1].at = &yamlPlace{up: flows[depth-1].self, name: name}
			} else {
				parent = start - from
				if props >= 0 {
					parent = props
				}
				for len(keys) > 0 && keys[len(keys)-1].column >= parent {
					keys = keys[:len(keys)-1]
				}
				keys = append(keys, level{parent, &yamlPlace{up: here(), name: name}, false})
			}
		}
		props = -1
	}
	return out
}

// slot is one reference that stays a unit while the text around it is read: a secret, or one nothing here knows (its
// value is then the reference as written).
type slot struct {
	name, value string
	known       bool
}

// slotted is a text with its plain values filled in, and one character that is nowhere else in it for each other
// reference.
func slotted(t string, vars map[string]Var) (string, []slot, string) {
	taken := map[rune]bool{}
	take := func(s string) {
		for _, r := range s {
			if r >= 0xe000 {
				taken[r] = true
			}
		}
	}
	take(t)
	for _, m := range varRe.FindAllStringSubmatch(t, -1) {
		if v, ok := vars[refName(m)]; ok && !v.IsSecret {
			take(v.Value)
		}
	}
	mark := rune(0xe000)
	for taken[mark] {
		mark++
	}
	var slots []slot
	out := varRe.ReplaceAllStringFunc(t, func(whole string) string {
		name := refName(varRe.FindStringSubmatch(whole))
		if name == "" {
			return whole
		}
		v, ok := vars[name]
		if ok && !v.IsSecret {
			return v.Value
		}
		if !ok {
			v.Value = whole
		}
		slots = append(slots, slot{name, v.Value, ok})
		return string(mark)
	})
	return out, slots, string(mark)
}

var (
	yamlUnprintable = regexp.MustCompile(`[\x00-\x08\x0a-\x1f\x7f\x{80}-\x{9f}\x{2028}\x{2029}\x{feff}\x{fffe}\x{ffff}]`)
	yamlSame        = regexp.MustCompile(`^(?:0|-?[1-9][0-9]{0,14}|-?(?:0|[1-9][0-9]{0,5})\.[0-9]{0,3}[1-9]|true|false)$`)
	yamlWord        = regexp.MustCompile(`^(?i:null|true|false|yes|no|on|off|y|n)$`)
	otherSafe       = regexp.MustCompile(`^[A-Za-z0-9_./+-]*$`)
	flowBad         = `,[]{}?`
)

func firstIs(v string, ok func(rune) bool) bool {
	r, size := utf8.DecodeRuneInString(v)
	return size > 0 && ok(r)
}

func lastIsSpace(v string) bool {
	r, size := utf8.DecodeLastRuneInString(v)
	return size > 0 && isJSSpaceRune(r)
}

// colonOrComment is whether YAML would find a key (`: `, or `:` at the end when end is set) or a comment (` #`) in v.
func colonOrComment(v string, end bool) bool {
	var prev rune
	for _, r := range v {
		if (prev == ':' && isJSSpaceRune(r)) || (r == '#' && prev != 0 && isJSSpaceRune(prev)) {
			return true
		}
		prev = r
	}
	return end && prev == ':'
}

// plainYaml is whether a plain scalar reads as this very text; as what a key maps to, a number that is written the same
// is as good.
func plainYaml(v string, flow, value bool) bool {
	if value && yamlSame.MatchString(v) {
		return true
	}
	if !firstIs(v, func(r rune) bool { return r == '/' || r == '_' || unicode.IsLetter(r) }) || yamlWord.MatchString(v) {
		return false
	}
	return !yamlUnprintable.MatchString(v) && !colonOrComment(v, true) && !lastIsSpace(v) && !(flow && strings.ContainsAny(v, flowBad))
}

// variableReader reads a text piece by piece, and says how many `${…}` of compose's own it is inside of then (`${NAME:-`
// and no `}` yet).
func variableReader() func(piece string) int {
	open, dollar := 0, false
	return func(piece string) int {
		for i := 0; i < len(piece); i++ {
			c := piece[i]
			if dollar && (c == '$' || c == '{') {
				if c == '{' {
					open++
				}
				dollar = false
				continue
			}
			dollar = c == '$'
			if open > 0 && c == '}' {
				open--
			}
		}
		return open
	}
}

var bracePair = regexp.MustCompile(`\{[^{}]+\}`)

// bentInVariable is whether compose reads a value inside a `${…}` of its own as another one: it counts the braces there,
// and takes `$$` for a `$`. last: the `}` that ends the `${…}` comes right after it and no other braces do; there a `}`
// too many is misread only with something else behind it.
func bentInVariable(v string, last bool) bool {
	if !last {
		return strings.ContainsAny(bracePair.ReplaceAllString(v, ""), "{}")
	}
	open := 0
	for i := 0; i < len(v); i++ {
		switch {
		case v[i] == '}':
			open--
		case open < 0:
			return true
		case v[i] == '{':
			open++
		}
	}
	return false
}

func variableRefusal(name string) error {
	return &ComposeFillError{"The secret " + SecretRef(name) + " contains a brace, and stands inside a ${…} of compose's own, which would end or change there: write the reference outside the ${…}"}
}

// quoteReader reads a command piece by piece as a shell's words, and says which quote it is inside of then (0 for none).
func quoteReader() func(piece string) byte {
	var quote byte
	escaped := false
	return func(piece string) byte {
		for i := 0; i < len(piece); i++ {
			c := piece[i]
			switch {
			case escaped:
				escaped = false
			case c == '\\' && quote != '\'':
				escaped = true
			case quote != 0 && c == quote:
				quote = 0
			case quote == 0 && (c == '"' || c == '\''):
				quote = c
			}
		}
		return quote
	}
}

// wholeWords is a text of several words as compose splits it without losing any of it, or false: its quotes close, no
// sign ends the command, and a backslash outside quotes stands before something it is there for. A word that begins with
// a `#` is written `\#`: a swarm takes the rest for a comment.
func wholeWords(v string) (string, bool) {
	var quote byte
	var out strings.Builder
	from := 0
	for i := 0; i < len(v); i++ {
		c := v[i]
		switch {
		case c == '\\' && quote != '\'':
			i++
			if i == len(v) {
				return "", false
			}
			next, _ := utf8.DecodeRuneInString(v[i:])
			if quote == 0 && !isJSSpaceRune(next) && !strings.ContainsRune("\"'\\;&|<>()`$#", next) {
				return "", false
			}
		case quote != 0:
			if c == quote {
				quote = 0
			}
		case c == '"' || c == '\'':
			quote = c
		case c == '`' || (c == '$' && i+1 < len(v) && v[i+1] == '('):
			inner, close := i+1, byte('`')
			if c == '$' {
				inner, close = i+2, ')'
			}
			end := strings.IndexByte(v[inner:], close)
			if end < 0 || strings.ContainsAny(v[inner:inner+end], "\"'\\`$()") {
				return "", false
			}
			i = inner + end
		case c == '#' && (i == 0 || v[i-1] == ' ' || v[i-1] == '\t'):
			out.WriteString(v[from:i] + `\`)
			from = i
		case strings.IndexByte(";&|<>()", c) >= 0:
			return "", false
		}
	}
	return out.String() + v[from:], quote == 0
}

// commandWord is a secret inside a command written as one string, which compose splits into words as a shell would,
// escaped for the quote it stands in; false for one outside quotes that is several words and would not come out whole
// (as text.ts commandWord).
func commandWord(v string, quote byte) (string, bool) {
	switch {
	case quote == '\'':
		return strings.ReplaceAll(v, "'", `'\''`), true
	case quote == '"':
		return strings.NewReplacer(`"`, `\"`, `\`, `\\`).Replace(v), true
	case strings.ContainsAny(v, " \t"):
		return wholeWords(v)
	}
	var b strings.Builder
	for i, r := range v {
		if strings.ContainsRune(commandSigns, r) || (i == 0 && r == '#') {
			b.WriteByte('\\')
		}
		b.WriteRune(r)
	}
	return b.String(), true
}

const commandSigns = "\"'\\;&|<>()`"

// fillYaml is a compose file with its references filled in so that YAML, and compose after it, read each secret's value
// exactly (as text.ts fillYaml).
func fillYaml(t string, vars map[string]Var) (Interpolated, error) {
	r := Interpolate(t, vars)
	text, all, mark := slotted(t, vars)
	refuse := func(name, where string) (Interpolated, error) {
		return Interpolated{}, &ComposeFillError{"The secret " + SecretRef(name) + " holds characters that " + where + " cannot hold whole: write the value it is part of on one line, in double quotes (\"" + SecretRef(name) + "\")"}
	}
	var pieces []yamlScalar
	done := 0
	between := func(end int) {
		if end > done {
			pieces = append(pieces, yamlScalar{start: done, end: end, style: "other", at: &yamlPlace{}})
		}
	}
	for _, x := range yamlScalars(text) {
		between(x.start)
		pieces = append(pieces, x)
		done = x.end
	}
	between(len(text))
	roles := composeRoles()
	var out strings.Builder
	for _, x := range pieces {
		body := text[x.start:x.end]
		parts := strings.Split(body, mark)
		slots := all[:len(parts)-1]
		all = all[len(parts)-1:]
		known := false
		for _, v := range slots {
			known = known || v.known
		}
		var role composeRole
		if known && !x.key && x.style != "comment" && x.style != "other" {
			role = roles(x.at)
		}
		if x.style == "plain" && len(slots) == 1 && parts[0] == "" && parts[1] == "" && known && !yamlUnprintable.MatchString(slots[0].value) {
			// a whole list or map where compose takes one, as if it were written there
			if list, mapping := flowCollection(slots[0].value); (list && role.list) || (mapping && role.mapping) {
				out.WriteString(ComposeEscape(slots[0].value))
				continue
			}
		}
		if role.command {
			read := quoteReader()
			for i, v := range slots {
				own := parts[i]
				// without the quote YAML opens the scalar with
				if i == 0 && (x.style == "double" || x.style == "single") {
					own = own[1:]
				}
				switch x.style {
				case "double":
					own = strings.NewReplacer(`\"`, `"`, `\\`, `\`).Replace(own)
				case "single":
					own = strings.ReplaceAll(own, "''", "'")
				}
				quote := read(own)
				read("x")
				if !v.known {
					continue
				}
				word, ok := commandWord(v.value, quote)
				if !ok {
					ref := SecretRef(v.name)
					return Interpolated{}, &ComposeFillError{"The secret " + ref + " contains a space and a quote, a backslash or a sign such as ; or &, which compose reads itself in a command written as one line. If it is one argument, put the reference in double quotes there (\"" + ref + "\"). If it is several, give each a secret of its own, or store the command as a plain value"}
				}
				if word != v.value && role.other {
					return Interpolated{}, &ComposeFillError{"The secret " + SecretRef(v.name) + " contains a quote, a backslash or a sign such as ; or &, and stands in a text that is used through an anchor both as a command written as one line and as something else, which read it differently: write the reference in each place of its own, or write the command as a list"}
				}
				slots[i].value = word
			}
		}
		if known && x.style != "comment" && !x.key {
			read, lastBrace, braces := variableReader(), -1, 0
			for i, p := range parts {
				if strings.Contains(p, "${") {
					lastBrace = i
				}
			}
			for _, v := range slots {
				if strings.ContainsAny(v.value, "{}") {
					braces++
				}
			}
			for i, v := range slots {
				inside := read(parts[i])
				read("x")
				if v.known && inside > 0 && bentInVariable(v.value, inside == 1 && i >= lastBrace && braces == 1 && strings.HasPrefix(parts[i+1], "}")) {
					return Interpolated{}, variableRefusal(v.name)
				}
			}
		}
		asIs := func(s string) string { return s }
		// compose reads a `$` in values, never in keys
		dollar := ComposeEscape
		if x.key {
			dollar = asIs
		}
		fill := func(secret, own func(string) string) string {
			var b strings.Builder
			for i, p := range parts {
				b.WriteString(own(p))
				if i < len(slots) {
					if slots[i].known {
						b.WriteString(secret(slots[i].value))
					} else {
						b.WriteString(slots[i].value)
					}
				}
			}
			return b.String()
		}
		bad := func(why func(v string, i int) bool) string {
			for i, v := range slots {
				if v.known && why(v.value, i) {
					return v.name
				}
			}
			return ""
		}
		// whether a line of the scalar begins at this secret, or ends at it
		begins := func(i int) bool {
			return strings.HasSuffix(strings.TrimRight(parts[i], " \t"), "\n") || (i == 0 && x.style == "block" && strings.TrimFunc(parts[0], isJSSpaceRune) == "")
		}
		ends := func(i int) bool { return strings.HasPrefix(strings.TrimLeft(parts[i+1], " \t\r"), "\n") }
		cutAtEdge := func(v string, i int) bool {
			return (firstIs(v, isJSSpaceRune) && begins(i)) || (lastIsSpace(v) && ends(i))
		}
		several := strings.Contains(body, "\n")
		quoted := func(v string) string { return strings.ReplaceAll(v, "'", "''") }
		inDouble := func(v string) string {
			v = GoQuoted(dollar(v))
			// a line's end in a value of several lines takes the spaces before and after it along
			if several && strings.HasPrefix(v, " ") {
				v = `\x20` + v[1:]
			}
			if several && strings.HasSuffix(v, " ") {
				v = v[:len(v)-1] + `\x20`
			}
			return v
		}
		switch {
		case !known:
			out.WriteString(fill(asIs, asIs))
		case x.style == "double":
			out.WriteString(fill(inDouble, asIs))
		case x.style == "single":
			if bad(func(v string, i int) bool { return yamlUnprintable.MatchString(v) || cutAtEdge(v, i) }) != "" {
				// what single quotes cannot hold, double ones do
				parts[0], parts[len(parts)-1] = parts[0][1:], strings.TrimSuffix(parts[len(parts)-1], "'")
				out.WriteString(`"` + fill(inDouble, func(t string) string {
					return strings.NewReplacer(`"`, `\"`, `\`, `\\`).Replace(strings.ReplaceAll(t, "''", "'"))
				}) + `"`)
				continue
			}
			out.WriteString(fill(func(v string) string { return quoted(dollar(v)) }, asIs))
		case x.style == "block":
			if name := bad(func(v string, i int) bool {
				first := i == 0 && strings.TrimFunc(parts[0], isJSSpaceRune) == "" && !x.indented
				return yamlUnprintable.MatchString(v) || (firstIs(v, isJSSpaceRune) && begins(i) && (x.folded || first))
			}); name != "" {
				sign := "|"
				if x.folded {
					sign = ">"
				}
				return refuse(name, "a block of text ("+sign+")")
			}
			out.WriteString(fill(dollar, asIs))
		case x.style == "plain" && !several:
			as := fill(dollar, asIs)
			switch {
			case plainYaml(as, x.flow, x.value && !((as == "true" || as == "false") && x.at.up != nil && (x.at.up.name == "environment" || x.at.up.name == "labels"))):
				out.WriteString(as)
			case yamlUnprintable.MatchString(as):
				out.WriteString(`"` + fill(func(v string) string { return GoQuoted(dollar(v)) }, GoQuoted) + `"`)
			default:
				out.WriteString("'" + fill(func(v string) string { return quoted(dollar(v)) }, quoted) + "'")
			}
		case x.style == "plain":
			if name := bad(func(v string, i int) bool {
				after := parts[i+1]
				return v == "" || cutAtEdge(v, i) || yamlUnprintable.MatchString(v) || (x.flow && strings.ContainsAny(v, flowBad)) ||
					colonOrComment(v, false) ||
					(strings.HasSuffix(v, ":") && (after == "" || firstIs(after, isJSSpaceRune))) ||
					(strings.HasPrefix(v, "#") && (parts[i] == "" || lastIsSpace(parts[i]))) ||
					(i == 0 && parts[0] == "" && !firstIs(v, func(r rune) bool { return r == '/' || r == '_' || (r >= '0' && r <= '9') || unicode.IsLetter(r) }))
			}); name != "" {
				return refuse(name, "a value of several lines without quotes")
			}
			out.WriteString(fill(dollar, asIs))
		default:
			if name := bad(func(v string, _ int) bool {
				if x.style == "comment" {
					return yamlUnprintable.MatchString(v)
				}
				return !otherSafe.MatchString(v)
			}); name != "" {
				if x.style == "comment" {
					return refuse(name, "a comment")
				}
				return refuse(name, "this place in a compose file")
			}
			out.WriteString(fill(asIs, asIs))
		}
	}
	return Interpolated{Text: out.String(), Used: r.Used, Missing: r.Missing, Secrets: r.Secrets}, nil
}
