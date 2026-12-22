package text

import (
	"math/rand"
	"strings"
	"testing"
)

// Output that comes in pieces of any size, put together again, is the redacted whole: with a secret across a cut, across
// lines and inside another one, with characters of several bytes, with lines longer than what waits for its end.
func TestStreamIsTheRedactedWhole(t *testing.T) {
	r := rand.New(rand.NewSource(7))
	multi := "first-line-of-it\nab\nlast-line-of-it"
	cases := map[string][]string{
		"none":        nil,
		"one":         {"S3CR3T-value-ü€😀"},
		"overlapping": {"aaa", "aaaab"},
		"in the mark": {"secret"},
		"lines":       {multi, "ab-cd"},
		"two":         {"pass/word+1", "word+1-and-more"},
	}
	for name, secrets := range cases {
		for n := 0; n < 300; n++ {
			var b strings.Builder
			for b.Len() < 400 {
				switch k := r.Intn(8); {
				case k == 0 && len(secrets) > 0:
					b.WriteString(secrets[r.Intn(len(secrets))])
				case k == 1:
					b.WriteString("\n")
				case k == 2:
					b.WriteString("€ü😀")
				case k == 3 && len(secrets) > 0:
					s := secrets[r.Intn(len(secrets))]
					b.WriteString(strings.ToValidUTF8(s[:r.Intn(len(s))], ""))
				default:
					b.WriteString(strings.Repeat("a", r.Intn(30)))
				}
			}
			whole := b.String()
			var w Whole
			s := NewStream(secrets)
			var got strings.Builder
			for rest := []byte(whole); len(rest) > 0; {
				k := min(len(rest), 1+r.Intn(60))
				got.WriteString(s.Next(w.Next(rest[:k]), 50))
				rest = rest[k:]
			}
			got.WriteString(s.Next(w.Rest(), 50))
			got.WriteString(s.Rest())
			if want := Redact(whole, secrets); got.String() != want {
				t.Fatalf("%s:\n got %q\nwant %q\n for %q", name, got.String(), want, whole)
			}
		}
	}
}
