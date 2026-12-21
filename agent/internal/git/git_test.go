package git

import (
	"strings"
	"testing"
)

// a full address is refused unless its host is the provider, token or not.
func TestRemoteURL(t *testing.T) {
	ok := map[string]Source{
		"https://github.com/acme/app.git": {Repo: "acme/app"},
		"http://git.local/acme/app.git":   {Repo: "acme/app", Provider: "git.local", HTTPS: new(bool)},
		"https://gitlab.com/a/b":          {Repo: "https://gitlab.com/a/b", Provider: "gitlab.com"},
		"git@github.com:acme/app.git":     {Repo: "git@github.com:acme/app.git"},
	}
	for want, s := range ok {
		if got, err := RemoteURL(s); err != nil || got != want {
			t.Errorf("%+v: %q %v", s, got, err)
		}
	}
	for _, s := range []Source{
		{Repo: "https://evil.example/acme/app", Token: "t"},
		{Repo: "https://evil.example/acme/app"},
		{Repo: "https://github.com@evil.example/x", Provider: "github.com"},
		{Repo: "ext::sh -c touch% /tmp/pwned"},
		{Repo: "../../etc"},
		{Repo: "https://github.com/a b"},
	} {
		if _, err := RemoteURL(s); err == nil {
			t.Errorf("%+v was taken", s)
		}
	}
	if _, err := RemoteURL(Source{Repo: "https://evil.example/x", Token: "t"}); !strings.Contains(err.Error(), "The account's token is for github.com; the repository address is at evil.example") {
		t.Error(err)
	}
}

// git is held to network transports; a token goes in a header for the one remote, never a URL.
func TestEnv(t *testing.T) {
	env, _ := Env(Source{Repo: "acme/app", Username: "bot", Token: "ghs_secret"})
	if env["GIT_ALLOW_PROTOCOL"] != "https:http:ssh:git" || env["GIT_CONFIG_VALUE_0"] != "" || env["GIT_TERMINAL_PROMPT"] != "0" {
		t.Fatal(env)
	}
	if env["GIT_CONFIG_KEY_1"] != "http.https://github.com/.extraHeader" || env["GIT_CONFIG_VALUE_1"] != "Authorization: Basic Ym90Omdoc19zZWNyZXQ=" {
		t.Fatal(env)
	}
	for k, v := range env {
		if strings.Contains(k, "URL") || strings.Contains(v, "ghs_secret") {
			t.Fatalf("%s=%s", k, v)
		}
	}
}

func TestRefs(t *testing.T) {
	for _, g := range []Source{{Branch: "-x"}, {Tag: "a..b"}, {Commit: "--help"}, {Branch: "a b"}} {
		if CheckRefs(g) == nil {
			t.Errorf("%+v", g)
		}
	}
	if CheckRefs(Source{Branch: "feature/x", Tag: "v1.2.3", Commit: "abc1234"}) != nil {
		t.Error("plain refs")
	}
}

func TestParseLsRemote(t *testing.T) {
	a, b, c, d := "1111111111111111111111111111111111111111", "2222222222222222222222222222222222222222", "3333333333333333333333333333333333333333", "4444444444444444444444444444444444444444"
	out := "ref: refs/heads/main\tHEAD\n" +
		a + "\tHEAD\n" +
		a + "\trefs/heads/main\n" +
		b + "\trefs/heads/release/1.x\n" +
		c + "\trefs/tags/v1.0.0\n" +
		d + "\trefs/tags/v1.0.0^{}\n" +
		b + "\trefs/tags/light\n" +
		a + "\trefs/pull/7/head\n"
	r := ParseLsRemote(out)
	if r.Head != "main" {
		t.Errorf("head %q", r.Head)
	}
	if len(r.Branches) != 2 || r.Branches[0] != "main" || r.Branches[1] != "release/1.x" {
		t.Errorf("branches %v", r.Branches)
	}
	if r.Heads["main"] != a || r.Heads["release/1.x"] != b {
		t.Errorf("heads %v", r.Heads)
	}
	// an annotated tag is the commit it names (peeled), a lightweight one its own; pull refs are no branch or tag
	if r.Tags["v1.0.0"] != d || r.Tags["light"] != b || len(r.Tags) != 2 {
		t.Errorf("tags %v", r.Tags)
	}
	// the peeled line first (some servers order it so) gives the same
	r = ParseLsRemote(d + "\trefs/tags/v2^{}\n" + c + "\trefs/tags/v2\n")
	if r.Tags["v2"] != d {
		t.Errorf("peeled first %v", r.Tags)
	}
	if r = ParseLsRemote(""); r.Branches == nil || len(r.Heads) != 0 {
		t.Errorf("empty %+v", r)
	}
}
