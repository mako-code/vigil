package agent

import (
	"bytes"
	"encoding/json"
	"errors"
	"log/slog"
	"net/url"
	"regexp"
	"sort"
	"strings"

	"github.com/mako-code/vigil/agent/internal/js"
	"github.com/mako-code/vigil/agent/internal/rpc"
	"github.com/mako-code/vigil/agent/internal/text"
)

// ---------------------------------------------------------------- the agent's own git and registry accounts

// Provider is one host's accounts.
type Provider struct {
	Domain   string    `json:"domain"`
	HTTPS    bool      `json:"https"`
	Accounts []Account `json:"accounts"`
}

// Account is one account (its token never leaves the host).
type Account struct {
	Username string `json:"username"`
	Token    string `json:"-"`
}

// ParseProviders reads VIGIL_GIT_PROVIDERS or VIGIL_IMAGE_REGISTRIES (JSON in Core's shape); one that does not parse is
// reported by name only (it holds tokens).
func ParseProviders(raw, defaultDomain, name string, log *slog.Logger) []Provider {
	if js.Trim(raw) == "" {
		return nil
	}
	var v any
	if err := json.Unmarshal([]byte(raw), &v); err != nil {
		if log != nil {
			log.Error(name + " is not JSON; no accounts were read from it")
		}
		return nil
	}
	list, ok := v.([]any)
	if !ok {
		list = []any{v}
	}
	var out []Provider
	for _, x := range list {
		p, ok := x.(map[string]any)
		if !ok {
			continue
		}
		domain, _ := p["domain"].(string)
		if domain == "" {
			domain = defaultDomain
		}
		accs, ok := p["accounts"].([]any)
		if !ok {
			accs, _ = p["account"].([]any)
		}
		pr := Provider{Domain: domain, HTTPS: p["https"] != false, Accounts: []Account{}}
		for _, a := range accs {
			am, ok := a.(map[string]any)
			if !ok {
				continue
			}
			user := am["username"]
			if user == nil || user == "" {
				user = am["account"]
			}
			if user == nil || user == "" || user == false {
				continue
			}
			tok := ""
			if t, ok := am["token"]; ok && t != nil {
				tok = js.String(mustJSON(t))
			}
			pr.Accounts = append(pr.Accounts, Account{Username: js.String(mustJSON(user)), Token: tok})
		}
		out = append(out, pr)
	}
	return out
}

func mustJSON(v any) json.RawMessage { b, _ := json.Marshal(v); return b }

func tokenIn(list []Provider, domain, user string) string {
	for _, p := range list {
		if p.Domain != domain {
			continue
		}
		for _, a := range p.Accounts {
			if a.Username == user {
				return a.Token
			}
		}
		return ""
	}
	return ""
}

var scpHost = regexp.MustCompile(`^git@([^:]+):`)
var fullAddr = regexp.MustCompile(`^(https?|ssh|git)://`)

func urlHost(repo string) string {
	if !fullAddr.MatchString(repo) && !strings.HasPrefix(repo, "git@") {
		return ""
	}
	u, err := url.Parse(scpHost.ReplaceAllString(repo, "ssh://$1/"))
	if err != nil {
		return "?"
	}
	return strings.ToLower(u.Host)
}

func (a *Agent) fillGit(g map[string]any) map[string]any {
	if tok, _ := g["token"].(string); tok != "" {
		return g
	}
	user, _ := g["username"].(string)
	if user == "" {
		return g
	}
	domain, _ := g["provider"].(string)
	if domain == "" {
		domain = "github.com"
	}
	repo, _ := g["repo"].(string)
	if h := urlHost(repo); h != "" && h != strings.ToLower(domain) {
		return g
	}
	tok := tokenIn(a.gitAccounts, domain, user)
	if tok == "" {
		return g
	}
	out := map[string]any{}
	for k, v := range g {
		out[k] = v
	}
	out["token"] = tok
	return out
}

// fillRegistry fills a login from here; one still without a token is dropped (never a login with no password).
func (a *Agent) fillRegistry(r map[string]any) (map[string]any, bool) {
	user, _ := r["username"].(string)
	if tok, _ := r["token"].(string); user == "" || tok != "" {
		return r, true
	}
	domain, _ := r["domain"].(string)
	if domain == "" {
		domain = "docker.io"
	}
	tok := tokenIn(a.registryAccounts, domain, user)
	if tok == "" {
		return nil, false
	}
	out := map[string]any{}
	for k, v := range r {
		out[k] = v
	}
	out["token"] = tok
	return out, true
}

func (a *Agent) withTokens(p map[string]any, depth int) bool {
	if depth > 2 {
		return false
	}
	changed := false
	for k, v := range p {
		switch x := v.(type) {
		case map[string]any:
			switch k {
			case "git":
				if g := a.fillGit(x); g["token"] != x["token"] {
					p[k], changed = g, true
				}
			case "registry":
				if r, ok := a.fillRegistry(x); !ok {
					delete(p, k)
					changed = true
				} else if r["token"] != x["token"] {
					p[k], changed = r, true
				}
			default:
				if a.withTokens(x, depth+1) {
					changed = true
				}
			}
		case []any:
			if k != "registries" {
				continue
			}
			var keep []any
			moved := false
			for _, r := range x {
				rm, ok := r.(map[string]any)
				if !ok {
					keep = append(keep, r)
					continue
				}
				f, ok := a.fillRegistry(rm)
				if !ok {
					moved = true
					continue
				}
				if f["token"] != rm["token"] {
					moved = true
				}
				keep = append(keep, f)
			}
			if moved {
				if keep == nil {
					keep = []any{}
				}
				p[k], changed = keep, true
			}
		}
	}
	return changed
}

func decodeParams(raw json.RawMessage) (map[string]any, bool) {
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	var p map[string]any
	if dec.Decode(&p) != nil || p == nil {
		return nil, false
	}
	return p, true
}

func (a *Agent) withProviders(h rpc.Handlers) rpc.Handlers {
	out := rpc.Handlers{}
	for name, fn := range h {
		out[name] = func(c *rpc.Call) (any, error) {
			if len(a.gitAccounts) > 0 || len(a.registryAccounts) > 0 {
				if p, ok := decodeParams(c.Params); ok && a.withTokens(p, 0) {
					if b, err := js.Marshal(p); err == nil {
						c.Params = b
					}
				}
			}
			return fn(c)
		}
	}
	out["providers.list"] = func(*rpc.Call) (any, error) {
		type acc struct {
			Username string `json:"username"`
		}
		names := func(as []Account) []acc {
			out := []acc{}
			for _, x := range as {
				out = append(out, acc{x.Username})
			}
			return out
		}
		git := []map[string]any{}
		for _, p := range a.gitAccounts {
			git = append(git, map[string]any{"domain": p.Domain, "https": p.HTTPS, "accounts": names(p.Accounts)})
		}
		regs := []map[string]any{}
		for _, p := range a.registryAccounts {
			regs = append(regs, map[string]any{"domain": p.Domain, "accounts": names(p.Accounts)})
		}
		return map[string]any{"git": git, "registries": regs}, nil
	}
	return out
}

// ---------------------------------------------------------------- the host's own secrets

type fills struct {
	plain   func(string) string
	compose func(string) string
	env     func(string) (string, error)
	// own is one of this agent's own secrets by name
	own func(string) (string, bool)
}

func strsFill(v any, f func(string) string) any {
	a, ok := v.([]any)
	if !ok {
		return v
	}
	out := make([]any, len(a))
	for i, x := range a {
		if s, ok := x.(string); ok {
			out[i] = f(s)
		} else {
			out[i] = x
		}
	}
	return out
}

// secretEnvName is a variable Core names for a command's secret (shared SECRET_ENV_NAME).
var secretEnvName = regexp.MustCompile(`^VIGIL_SECRET_[A-Za-z0-9_]+$`)

// ownEnv sets the variables a command asks of this agent's own secrets (ownKey: variable → secret name) in its
// environment (envKey). A command's text is never filled in: a value is data in the environment of that one process.
// A name this agent does not hold keeps what Core put there (the reference as written).
func ownEnv(m map[string]any, envKey, ownKey string, fs fills) {
	own, ok := m[ownKey].(map[string]any)
	if !ok {
		return
	}
	delete(m, ownKey)
	env, _ := m[envKey].(map[string]any)
	if env == nil {
		env = map[string]any{}
	}
	for name, x := range own {
		secret, isStr := x.(string)
		if !isStr || !secretEnvName.MatchString(name) {
			continue
		}
		if v, held := fs.own(secret); held {
			env[name] = v
		}
	}
	m[envKey] = env
}

func cmdFill(v any, fs fills) {
	if m, ok := v.(map[string]any); ok {
		ownEnv(m, "env", "own_env", fs)
	}
}

func composeFields(p map[string]any, fs fills, deploy bool) error {
	envFiles := map[string]bool{}
	if ef, ok := p["env_files"].([]any); ok {
		for _, x := range ef {
			if s, ok := x.(string); ok {
				envFiles[s] = true
			}
		}
	}
	envFill := fs.env
	if p["swarm"] == true {
		envFill = func(s string) (string, error) { return fs.plain(s), nil }
	}
	if w, ok := p["write"].([]any); ok {
		var keep []any
		for _, x := range w {
			m, ok := x.(map[string]any)
			contents, isStr := m["contents"].(string)
			if !ok || !isStr {
				keep = append(keep, x)
				continue
			}
			path, _ := m["path"].(string)
			if !envFiles[path] {
				m["contents"] = fs.compose(contents)
				keep = append(keep, m)
				continue
			}
			filled, err := envFill(contents)
			if err != nil {
				if deploy {
					return err
				}
				continue
			}
			m["contents"] = filled
			keep = append(keep, m)
		}
		if keep == nil {
			keep = []any{}
		}
		p["write"] = keep
	}
	for _, k := range []string{"extra_args", "build_extra_args"} {
		if v, ok := p[k]; ok {
			p[k] = strsFill(v, fs.plain)
		}
	}
	ownEnv(p, "wrapper_env", "wrapper_own_env", fs)
	return nil
}

var secretFields = map[string]func(map[string]any, fills) error{
	"compose.deploy": func(p map[string]any, fs fills) error {
		if err := composeFields(p, fs, true); err != nil {
			return err
		}
		cmdFill(p["before_deploy"], fs)
		cmdFill(p["after_deploy"], fs)
		if v, ok := p["verify"].(map[string]any); ok {
			if s, ok := v["health_url"].(string); ok {
				v["health_url"] = fs.plain(s)
			}
		}
		return nil
	},
	"compose.run":    func(p map[string]any, fs fills) error { return composeFields(p, fs, false) },
	"compose.config": func(p map[string]any, fs fills) error { return composeFields(p, fs, false) },
	"compose.logs":   func(p map[string]any, fs fills) error { return composeFields(p, fs, false) },
	// a one-off command is its caller's own text (as msb.exec's): never filled in
	"compose.run_service": func(p map[string]any, fs fills) error { return composeFields(p, fs, false) },
	"build.run": func(p map[string]any, fs fills) error {
		for _, k := range []string{"build_args", "labels", "extra_args"} {
			if v, ok := p[k]; ok {
				p[k] = strsFill(v, fs.plain)
			}
		}
		if sa, ok := p["secret_args"].([]any); ok {
			for _, x := range sa {
				if m, ok := x.(map[string]any); ok {
					if s, ok := m["value"].(string); ok {
						m["value"] = fs.plain(s)
					}
				}
			}
		}
		if s, ok := p["dockerfile_contents"].(string); ok {
			p["dockerfile_contents"] = fs.plain(s)
		}
		cmdFill(p["before_build"], fs)
		return nil
	},
	"git.ensure": func(p map[string]any, fs fills) error {
		if ef, ok := p["env_file"].(map[string]any); ok {
			if s, ok := ef["contents"].(string); ok {
				ef["contents"] = fs.plain(s)
			}
		}
		cmdFill(p["on_clone"], fs)
		cmdFill(p["on_pull"], fs)
		return nil
	},
	"command.run": func(p map[string]any, fs fills) error { cmdFill(p, fs); return nil },
	// a sandbox's environment and command; never its labels, ports, mounts or workdir (msb's argv)
	"msb.create": func(p map[string]any, fs fills) error {
		if env, ok := p["env"].(map[string]any); ok {
			for k, x := range env {
				if s, ok := x.(string); ok {
					env[k] = fs.plain(s)
				}
			}
		}
		ownEnv(p, "command_env", "command_own_env", fs)
		return nil
	},
	// a one-off command is its executor's own text: never filled in, still redacted
	"msb.exec":    func(map[string]any, fills) error { return nil },
	"msb.start":   func(p map[string]any, fs fills) error { return commandOnly(p, fs) },
	"msb.restart": func(p map[string]any, fs fills) error { return commandOnly(p, fs) },
}

// commandOnly: a sandbox's command started again. Its own secrets are variables set before it, never its text.
func commandOnly(p map[string]any, fs fills) error {
	ownEnv(p, "command_env", "command_own_env", fs)
	return nil
}

// scrubValue is a deep copy with every string redacted (results and events, as they cross the wire).
func scrubValue(v any, values []string, depth int) any {
	switch x := v.(type) {
	case string:
		return text.Redact(x, values)
	case []any:
		if depth > 40 {
			return x
		}
		out := make([]any, len(x))
		for i, e := range x {
			out[i] = scrubValue(e, values, depth+1)
		}
		return out
	case map[string]any:
		if depth > 40 {
			return x
		}
		out := map[string]any{}
		for k, e := range x {
			out[k] = scrubValue(e, values, depth+1)
		}
		return out
	}
	return v
}

func scrub(v any, values []string) any {
	b, err := js.Marshal(v)
	if err != nil {
		return v
	}
	var x any
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.UseNumber()
	if dec.Decode(&x) != nil {
		return v
	}
	out, err := js.Marshal(scrubValue(x, values, 0))
	if err != nil {
		return v
	}
	return json.RawMessage(out)
}

func (a *Agent) withSecrets(h rpc.Handlers) rpc.Handlers {
	secrets := a.Config.Secrets
	names := make([]string, 0, len(secrets))
	for n := range secrets {
		names = append(names, n)
	}
	sort.Strings(names)
	list := func(*rpc.Call) (any, error) { return names, nil }
	if len(names) == 0 {
		h["secrets.list"] = list
		return h
	}
	vars := map[string]text.Var{}
	for k, v := range secrets {
		if k != "COMPOSE_COMMAND" {
			vars[k] = text.Var{Value: v, IsSecret: true}
		}
	}
	seen := map[string]bool{}
	var values []string
	for _, v := range secrets {
		if js.Len(v) < 3 {
			continue
		}
		for _, f := range text.SecretForms(v) {
			if !seen[f] {
				seen[f] = true
				values = append(values, f)
			}
		}
	}
	var short, weak []string
	for _, n := range names {
		l := js.Len(secrets[n])
		if l < 3 {
			short = append(short, n)
		} else if l < 8 {
			weak = append(weak, n)
		}
	}
	if len(short) > 0 && a.log != nil {
		a.log.Warn("Agent secrets shorter than 3 characters cannot be hidden in logs: " + strings.Join(short, ", "))
	}
	if len(weak) > 0 && a.log != nil {
		a.log.Warn("Agent secrets shorter than 8 characters are hidden wherever they appear, also inside names and paths: " + strings.Join(weak, ", ") + ". Use longer values.")
	}
	fs := fills{
		plain: func(s string) string {
			if !strings.Contains(s, "${{") {
				return s
			}
			return text.Interpolate(s, vars).Text
		},
		compose: func(s string) string {
			if !strings.Contains(s, "${{") {
				return s
			}
			r, _ := text.InterpolateForCompose(s, vars, "compose")
			return r.Text
		},
		own: func(name string) (string, bool) {
			v, ok := vars[name]
			return v.Value, ok
		},
		env: func(s string) (string, error) {
			if !strings.Contains(s, "${{") {
				return s, nil
			}
			r, err := text.InterpolateForCompose(s, vars, "env")
			return r.Text, err
		},
	}
	redacting := map[string]bool{"deploy.image.push": true}
	for m := range secretFields {
		redacting[m] = true
	}
	prepare := func(method string, raw json.RawMessage) (json.RawMessage, error) {
		fields := secretFields[method]
		if fields == nil && !redacting[method] {
			return raw, nil
		}
		p, ok := decodeParams(raw)
		if !ok {
			return raw, nil
		}
		if fields != nil && p["skip_secret_interp"] != true {
			if err := fields(p, fs); err != nil {
				return nil, err
			}
		}
		if redacting[method] {
			var r []any
			if x, ok := p["redact"].([]any); ok {
				r = x
			}
			for _, v := range values {
				r = append(r, v)
			}
			p["redact"] = r
		}
		return js.Marshal(p)
	}
	out := rpc.Handlers{}
	for method, fn := range h {
		out[method] = func(c *rpc.Call) (any, error) {
			c.SetEventFilter(func(d any) any { return scrub(d, values) })
			p, err := prepare(method, c.Params)
			if err != nil {
				return nil, errors.New(text.Redact(err.Error(), values))
			}
			c.Params = p
			r, err := fn(c)
			if err != nil {
				var re *rpc.Error
				if errors.As(err, &re) {
					return nil, &rpc.Error{Message: text.Redact(re.Message, values), Code: re.Code}
				}
				return nil, errors.New(text.Redact(err.Error(), values))
			}
			return scrub(r, values), nil
		}
	}
	out["secrets.list"] = list
	return out
}
