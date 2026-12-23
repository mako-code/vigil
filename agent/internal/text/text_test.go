package text

import (
	"encoding/json"
	"fmt"
	"os"
	"sort"
	"strings"
	"testing"
	"time"
)

type vectors struct {
	Text struct {
		Redact []struct {
			Text    string   `json:"text"`
			Secrets []string `json:"secrets"`
			Out     string   `json:"out"`
		} `json:"redact"`
		Forms       map[string][]string `json:"forms"`
		SecretForms map[string][]string `json:"secret_forms"`
		Interpolate []struct {
			Text string `json:"text"`
			Kind string `json:"kind"`
			Out  *struct {
				Text    string   `json:"text"`
				Used    []string `json:"used"`
				Missing []string `json:"missing"`
				Secrets []string `json:"secrets"`
			} `json:"out"`
			Error string `json:"error"`
		} `json:"interpolate"`
		// a secret S with each value, in each place of a compose file and an env file
		Nasty []struct {
			Value string `json:"value"`
			Text  string `json:"text"`
			Kind  string `json:"kind"`
			Out   string `json:"out"`
			Error string `json:"error"`
		} `json:"nasty"`
		JoinCommand map[string]string `json:"join_command"`
		Vars        map[string]struct {
			Value    string `json:"value"`
			IsSecret bool   `json:"is_secret"`
		} `json:"vars"`
	} `json:"text"`
}

func load(t *testing.T) vectors {
	t.Helper()
	b, err := os.ReadFile("../../testdata/vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var v vectors
	if err := json.Unmarshal(b, &v); err != nil {
		t.Fatal(err)
	}
	return v
}

func sorted(xs []string) []string { out := append([]string{}, xs...); sort.Strings(out); return out }

func same(a, b []string) bool {
	a, b = sorted(a), sorted(b)
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

// Redaction hides a secret in every form Core's does (as it is, URL-encoded, JSON, base64 at each alignment, hex, Go's
// quoting, each line of a multi-line one): the same text comes out.
func TestRedactAsCore(t *testing.T) {
	v := load(t)
	for _, c := range v.Text.Redact {
		if got := Redact(c.Text, c.Secrets); got != c.Out {
			t.Errorf("redact %q with %q:\n got %q\nwant %q", c.Text, c.Secrets, got, c.Out)
		}
	}
	for s, want := range v.Text.Forms {
		if got := RedactionForms([]string{s}); !same(got, want) {
			t.Errorf("forms of %q: %d, want %d", s, len(got), len(want))
		}
	}
	for s, want := range v.Text.SecretForms {
		if got := SecretForms(s); !same(got, want) {
			t.Errorf("secret forms of %q:\n got %q\nwant %q", s, sorted(got), sorted(want))
		}
	}
}

func TestInterpolateAsCore(t *testing.T) {
	v := load(t)
	vars := map[string]Var{}
	for k, x := range v.Text.Vars {
		vars[k] = Var{x.Value, x.IsSecret}
	}
	for _, c := range v.Text.Interpolate {
		var r Interpolated
		var err error
		if c.Kind == "plain" {
			r = Interpolate(c.Text, vars)
		} else {
			r, err = InterpolateForCompose(c.Text, vars, c.Kind)
		}
		if c.Error != "" {
			if err == nil || err.Error() != c.Error {
				t.Errorf("%q (%s): error %v, want %q", c.Text, c.Kind, err, c.Error)
			}
			continue
		}
		if err != nil {
			t.Errorf("%q (%s): %v", c.Text, c.Kind, err)
			continue
		}
		if r.Text != c.Out.Text || !same(r.Used, c.Out.Used) || !same(r.Missing, c.Out.Missing) || !same(r.Secrets, c.Out.Secrets) {
			t.Errorf("%q (%s):\n got %+v\nwant %+v", c.Text, c.Kind, r, *c.Out)
		}
	}
	for _, c := range v.Text.Nasty {
		r, err := InterpolateForCompose(c.Text, map[string]Var{"S": {c.Value, true}}, c.Kind)
		said := ""
		if err != nil {
			said = err.Error()
		}
		if r.Text != c.Out || said != c.Error {
			t.Errorf("%q in %q (%s):\n got %q %s\nwant %q %s", c.Value, c.Text, c.Kind, r.Text, said, c.Out, c.Error)
		}
	}
	if len(v.Text.Nasty) == 0 {
		t.Error("the vectors hold no secrets in places: npm run agent:vectors")
	}
	for in, want := range v.Text.JoinCommand {
		if got := JoinCommand(in, false); got != want {
			t.Errorf("join %q: %q, want %q", in, got, want)
		}
	}
}

// The time a file takes grows with its length, whatever is in it.
func TestFillIsLinear(t *testing.T) {
	const n = 60_000
	const ref = "${{ secrets.S }}"
	laughs := "x-0: &a0 { command: " + ref + " }\n"
	for i := range 30 {
		laughs += fmt.Sprintf("x-%d: &a%d { <<: [*a%d, *a%d] }\n", i+1, i+1, i, i)
	}
	for name, text := range map[string]string{
		"brackets": "x-a: " + strings.Repeat("[", n) + ref + strings.Repeat(", b", n),
		"maps":     "x-a: " + strings.Repeat("{a: ", n) + ref + strings.Repeat(", b: c", n),
		"dashes":   "x:\n" + strings.Repeat("- ", n) + ref,
		"command":  "services:\n  a:\n    command: \"" + strings.Repeat("x"+ref+" ", n) + "\"\n",
		"laughs":   laughs + "services:\n  a:\n    <<: *a30\n",
	} {
		for _, kind := range []string{"compose", "env"} {
			from := time.Now()
			_, _ = InterpolateForCompose(text, map[string]Var{"S": {"a'b;c", true}}, kind)
			if d := time.Since(from); d > 3*time.Second {
				t.Errorf("%s (%s, %d bytes): %s", name, kind, len(text), d)
			}
		}
	}
}

func TestRedactNothingAndShort(t *testing.T) {
	if Redact("abc ab", []string{"ab"}) != "abc ab" {
		t.Error("a secret under 3 characters is never redacted")
	}
	if Redact("", []string{"secret"}) != "" || Redact("x", nil) != "x" {
		t.Error("nothing to redact")
	}
	if !strings.Contains(Redact("a s3cr3t b", []string{"s3cr3t"}), Secret) {
		t.Error("not redacted")
	}
}

func FuzzRedact(f *testing.F) {
	f.Add("token=abcdef123 and YWJjZGVmMTIz", "abcdef123")
	f.Add("üñí", "ñí-x")
	f.Fuzz(func(t *testing.T, s, secret string) {
		out := Redact(s, []string{secret})
		if len([]rune(secret)) >= 3 && strings.Contains(out, secret) && !strings.Contains(Secret, secret) {
			t.Fatalf("%q still holds %q", out, secret)
		}
	})
}
