package text

import (
	"sort"
	"strings"
	"unicode/utf8"
)

// Stream hides secrets in output that comes in pieces: what Next and Rest answer, put together, is Redact of the whole.
// What came is kept as it came until no secret can reach across the place it is cut at, so one split over two pieces (or
// over two lines) is never sent in halves, and what was already hidden is never read again.
type Stream struct {
	secrets []string
	forms   []string
	first   map[byte][]string
	longest int
	raw     string
}

// NewStream is a stream with these secrets hidden.
func NewStream(secrets []string) *Stream {
	s := &Stream{secrets: secrets, forms: RedactionForms(secrets), first: map[byte][]string{}}
	for _, f := range s.forms {
		s.first[f[0]] = append(s.first[f[0]], f)
		s.longest = max(s.longest, len(f))
	}
	return s
}

// Next takes t (whole characters only) and answers what can go on now: every finished line, and of an unfinished one
// longer than long, all but what may be the start of a secret.
func (s *Stream) Next(t string, long int) string {
	s.raw += t
	cut := strings.LastIndexByte(s.raw, '\n') + 1
	if len(s.raw)-cut > long {
		cut = len(s.raw)
	}
	cut = s.safe(cut)
	out := Redact(s.raw[:cut], s.secrets)
	s.raw = strings.Clone(s.raw[cut:])
	return out
}

// Rest is what was held back, at the output's end.
func (s *Stream) Rest() string {
	out := Redact(s.raw, s.secrets)
	s.raw = ""
	return out
}

// safe is the last place at or before cut that no secret reaches across: not one that is there, nor one that only begins
// at the end of what came so far.
func (s *Stream) safe(cut int) int {
	if s.longest == 0 || cut == 0 {
		return cut
	}
	for i := max(0, len(s.raw)-s.longest+1); i < cut; i++ {
		if s.begins(i) {
			cut = i
			break
		}
	}
	for _, sp := range s.spans() {
		if sp[0] < cut && cut < sp[1] {
			return sp[0]
		}
	}
	return cut
}

func (s *Stream) begins(i int) bool {
	rest := s.raw[i:]
	for _, f := range s.first[rest[0]] {
		if len(f) > len(rest) && strings.HasPrefix(f, rest) {
			return true
		}
	}
	return false
}

// spans are the places Redact replaces, as it finds them: the longest form first, each from left to right, none over
// another.
func (s *Stream) spans() [][2]int {
	var taken [][2]int
	for _, f := range s.forms {
		if !strings.Contains(s.raw, f) {
			continue
		}
		var found [][2]int
		from := 0
		scan := func(to int) {
			for from < to {
				i := strings.Index(s.raw[from:to], f)
				if i < 0 {
					return
				}
				found = append(found, [2]int{from + i, from + i + len(f)})
				from += i + len(f)
			}
		}
		for _, t := range taken {
			scan(t[0])
			from = t[1]
		}
		scan(len(s.raw))
		taken = append(taken, found...)
		sort.Slice(taken, func(i, j int) bool { return taken[i][0] < taken[j][0] })
	}
	return taken
}

// Whole joins bytes that come in pieces into whole characters: one cut by a piece's end waits for its rest.
type Whole struct{ rest []byte }

// Next is b's text, after what waited, without the character its end cuts.
func (w *Whole) Next(b []byte) string {
	data := append(w.rest, b...)
	cut := len(data)
	for i := 1; i <= 3 && i <= len(data); i++ {
		if c := data[len(data)-i]; utf8.RuneStart(c) {
			if !utf8.FullRune(data[len(data)-i:]) {
				cut = len(data) - i
			}
			break
		}
	}
	w.rest = append([]byte(nil), data[cut:]...)
	return strings.ToValidUTF8(string(data[:cut]), "�")
}

// Rest is what still waited, at the end.
func (w *Whole) Rest() string {
	t := strings.ToValidUTF8(string(w.rest), "�")
	w.rest = nil
	return t
}
