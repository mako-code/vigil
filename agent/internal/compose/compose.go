// Package compose is compose apps on this host: write what Core sends, check
// the repo out, run pre-deploy, pull, build, up, verify, post-deploy, then read back the services. Every compose call
// can go through the app's wrapper (`sops exec-env .env.enc '[[COMPOSE_COMMAND]]'`). Swarm apps deploy with
// `docker stack deploy`.
package compose

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/mako-code/vigil/agent/internal/dockerx"
	"github.com/mako-code/vigil/agent/internal/git"
	"github.com/mako-code/vigil/agent/internal/js"
	"github.com/mako-code/vigil/agent/internal/paths"
	"github.com/mako-code/vigil/agent/internal/proc"
	"github.com/mako-code/vigil/agent/internal/verify"
)

// Spec is a ComposeSpec.
type Spec struct {
	Project        string                `json:"project"`
	Dir            string                `json:"dir"`
	Files          []string              `json:"files"`
	Write          []git.File            `json:"write,omitempty"`
	EnvFiles       []string              `json:"env_files,omitempty"`
	ExtraArgs      []string              `json:"extra_args,omitempty"`
	BuildExtraArgs []string              `json:"build_extra_args,omitempty"`
	Wrapper        string                `json:"wrapper,omitempty"`
	WrapperEnv     map[string]string     `json:"wrapper_env,omitempty"`
	WrapperOwnEnv  map[string]string     `json:"wrapper_own_env,omitempty"`
	WrapperInclude []string              `json:"wrapper_include,omitempty"`
	Services       []string              `json:"services,omitempty"`
	Registry       *dockerx.RegistryAuth `json:"registry,omitempty"`
	Redact         []string              `json:"redact,omitempty"`
}

// DeploySpec is an AppDeploySpec.
type DeploySpec struct {
	Spec
	Git         *git.Source  `json:"git,omitempty"`
	CheckoutDir string       `json:"checkout_dir,omitempty"`
	PreDeploy   *git.Command `json:"before_deploy,omitempty"`
	PostDeploy  *git.Command `json:"after_deploy,omitempty"`
	AutoPull    bool         `json:"pull"`
	RunBuild    bool         `json:"compose_build"`
	DownFirst   bool         `json:"down_first"`
	Swarm       bool         `json:"swarm,omitempty"`
	Verify      *verify.Spec `json:"verify,omitempty"`
	ForcePull   bool         `json:"force_pull,omitempty"`
	ScanSecrets bool         `json:"scan_secrets,omitempty"`
	// Images are the images some services run in this deploy instead of what the files name: a release put back exactly
	Images map[string]Pin `json:"images,omitempty"`
	// Check, when Core scans what a deploy runs: nothing starts unless every image of it is one of these
	Check *ImageCheck `json:"image_check,omitempty"`
	// Prepared: a deploy that stopped at Check goes on. Its files are in place, its images pulled and built
	Prepared bool `json:"prepared,omitempty"`
}

// Ctx is a call's stream and its end.
type Ctx struct {
	Emit proc.Emit
	Ctx  context.Context
}

// ErrLoginFailed is a registry login that failed: its logs say why.
var ErrLoginFailed = errors.New("Registry login failed")

// WithRegistries runs fn with one DOCKER_CONFIG logged in to every registry given, kept apart from the host's own
// credentials (each token redacted from its login's output).
func WithRegistries(rs []*dockerx.RegistryAuth, c Ctx, logs *[]proc.Log, fn func(env map[string]string) error) error {
	var logins []*dockerx.RegistryAuth
	for _, r := range rs {
		if r != nil && r.Username != "" && r.Token != "" {
			logins = append(logins, r)
		}
	}
	if len(logins) == 0 {
		return fn(map[string]string{})
	}
	dir, err := os.MkdirTemp("", "vigil-docker-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	base := os.Getenv("DOCKER_CONFIG")
	if base == "" {
		home, _ := os.UserHomeDir()
		base = filepath.Join(home, ".docker")
	}
	plugins := filepath.Join(base, "cli-plugins")
	if _, err := os.Stat(plugins); err == nil {
		_ = os.Symlink(plugins, filepath.Join(dir, "cli-plugins"))
	}
	env := map[string]string{"DOCKER_CONFIG": dir}
	for _, r := range logins {
		domain := r.Domain
		if domain == "docker.io" {
			domain = ""
		}
		stage := "Registry login"
		if len(logins) > 1 {
			d := domain
			if d == "" {
				d = "docker.io"
			}
			stage = "Registry login (" + d + ")"
		}
		args := []string{"login"}
		if domain != "" {
			args = append(args, domain)
		}
		args = append(args, "-u", r.Username, "--password-stdin")
		tok := r.Token
		l := proc.Run("docker", args, proc.Options{Stage: stage, Env: env, Input: &tok, Emit: c.Emit, Ctx: c.Ctx, Redact: []string{r.Token}})
		*logs = append(*logs, l)
		if !l.Success {
			return ErrLoginFailed
		}
	}
	return fn(env)
}

// WithRegistry is WithRegistries for one (or no) registry.
func WithRegistry(r *dockerx.RegistryAuth, c Ctx, logs *[]proc.Log, fn func(env map[string]string) error) error {
	return WithRegistries([]*dockerx.RegistryAuth{r}, c, logs, fn)
}

var control = regexp.MustCompile(`[\x00-\x1f]`)

// NameArg is a word docker takes as a name, never as a flag.
func NameArg(v, what string) (string, error) {
	if v == "" || strings.HasPrefix(v, "-") || control.MatchString(v) {
		q, _ := js.Marshal(cut(v, 80))
		return "", fmt.Errorf("%s is not %s", q, what)
	}
	return v, nil
}

func cut(s string, n int) string {
	r := []rune(s)
	if len(r) > n {
		return string(r[:n])
	}
	return s
}

// Args are compose's own arguments for an app: its files and env files inside its folder (links followed), its
// project a name.
func Args(s Spec) ([]string, error) {
	p, err := NameArg(s.Project, "a compose project name")
	if err != nil {
		return nil, err
	}
	args := []string{"compose", "-p", p}
	files := s.Files
	if len(files) == 0 {
		files = []string{"compose.yaml"}
	}
	for _, f := range files {
		if _, err := paths.Inside(s.Dir, f); err != nil {
			return nil, err
		}
		args = append(args, "-f", f)
	}
	for _, e := range s.EnvFiles {
		if _, err := paths.Inside(s.Dir, e); err != nil {
			return nil, err
		}
		if _, err := os.Stat(filepath.Join(s.Dir, e)); err == nil {
			args = append(args, "--env-file", e)
		}
	}
	for _, x := range s.Services {
		if _, err := NameArg(x, "a service name"); err != nil {
			return nil, err
		}
	}
	return args, nil
}

// wraps is whether the person's wrapper goes around this compose command.
func wraps(s Spec, command string) bool {
	return strings.Contains(s.Wrapper, "[[COMPOSE_COMMAND]]") && (len(s.WrapperInclude) == 0 || contains(s.WrapperInclude, command))
}

// Run runs one compose subcommand in the app's dir, through its wrapper when the subcommand is included.
func Run(s Spec, sub []string, stage string, c Ctx, env map[string]string, extra []string) proc.Log {
	own, err := Args(s)
	if err != nil {
		return proc.Note(stage, err.Error(), false)
	}
	args := append(append(own, sub...), extra...)
	wrapped := wraps(s, first(sub))
	o := proc.Options{Stage: stage, Cwd: s.Dir, Env: env, Emit: c.Emit, Ctx: c.Ctx, Redact: s.Redact}
	if wrapped {
		line := proc.ArgvString("docker", args)
		call, remove, err := commandFile(line)
		if err != nil {
			return proc.Note(stage, "The wrapper's command could not be written: "+err.Error(), false)
		}
		defer remove()
		cmd := strings.Replace(s.Wrapper, "[[COMPOSE_COMMAND]]", call, 1)
		// the log says what ran, not the file it ran from
		o.Display = strings.Replace(s.Wrapper, "[[COMPOSE_COMMAND]]", line, 1)
		// the wrapper's secrets are this process's environment, never its text
		if len(s.WrapperEnv) > 0 {
			o.Env = make(map[string]string, len(env)+len(s.WrapperEnv))
			for k, v := range s.WrapperEnv {
				o.Env[k] = v
			}
			for k, v := range env {
				o.Env[k] = v
			}
		}
		return proc.Run("sh", []string{"-c", cmd}, o)
	}
	return proc.Run("docker", args, o)
}

var plainPath = regexp.MustCompile(`^[A-Za-z0-9_./+-]+$`)

// commandFile writes a command line to a file and answers what runs it: `sh <path>`, words that
// mean the same inside single quotes, double quotes or none. A wrapper quotes the place compose goes as it likes
// (`sops exec-env .env.enc '…'`), and the line's own quotes inside the wrapper's would let a caller's text out of them,
// to run on the host. What the wrapper puts after it (`… --dry-run`) are its last arguments. Any user of the host may read
// the file, as they may the command line it stands for (ps): a wrapper may run compose as somebody else (sudo -u).
func commandFile(line string) (string, func(), error) {
	dir, err := os.MkdirTemp("", "vigil-wrapped-")
	if err == nil && !plainPath.MatchString(dir) {
		_ = os.RemoveAll(dir)
		dir, err = os.MkdirTemp("/tmp", "vigil-wrapped-")
	}
	if err != nil {
		return "", nil, err
	}
	remove := func() { _ = os.RemoveAll(dir) }
	p := filepath.Join(dir, "compose.sh")
	err = os.WriteFile(p, []byte("exec "+line+" \"$@\"\n"), 0o644)
	for _, x := range []string{dir, p} {
		if err == nil {
			err = os.Chmod(x, 0o755)
		}
	}
	if err != nil {
		remove()
		return "", nil, err
	}
	return "sh " + p, remove, nil
}

func first(xs []string) string {
	if len(xs) == 0 {
		return ""
	}
	return xs[0]
}

func contains(xs []string, x string) bool {
	for _, y := range xs {
		if y == x {
			return true
		}
	}
	return false
}

// WritePrivate writes a file only its owner reads (0600): what Core sends was interpolated and may hold secrets.
func WritePrivate(p, contents string) error {
	if err := os.WriteFile(p, []byte(contents), 0o600); err != nil {
		return err
	}
	return os.Chmod(p, 0o600)
}

// MkdirPrivate makes a folder only the agent reads (0700).
func MkdirPrivate(dir string) error {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	return os.Chmod(dir, 0o700)
}

// WriteFiles writes what Core sent into the app's folder (0600), and says so.
func WriteFiles(dir string, files []git.File, logs *[]proc.Log, emit proc.Emit) error {
	for _, f := range files {
		p, err := paths.Inside(dir, f.Path)
		if err != nil {
			return err
		}
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			return err
		}
		if err := WritePrivate(p, f.Contents); err != nil {
			return err
		}
	}
	if len(files) > 0 && logs != nil {
		lines := make([]string, len(files))
		for i, f := range files {
			lines[i] = "Wrote " + f.Path
		}
		*logs = append(*logs, proc.Tell(emit, proc.Note("Write files", strings.Join(lines, "\n"), true)))
	}
	return nil
}

var leaseWords = regexp.MustCompile(`lease does not exist`)

// LeaseLost is Docker's containerd image store losing a pull's lease (the same pull a moment later goes through).
func LeaseLost(l proc.Log) bool { return !l.Success && leaseWords.MatchString(l.Stderr+"\n"+l.Stdout) }

// PullArgs are `compose pull`'s arguments: with the pull policy `missing`, only what the host does not have.
func PullArgs(services []string, policy string) []string {
	a := []string{"pull"}
	if policy == "missing" {
		a = append(a, "--policy", "missing")
	}
	return append(a, services...)
}

// Pull is `compose pull`, once more when Docker lost the pull's lease.
func Pull(s Spec, c Ctx, env map[string]string, wait time.Duration, policy string) proc.Log {
	pull := func() proc.Log { return Run(s, PullArgs(s.Services, policy), "Pull images", c, env, nil) }
	firstTry := pull()
	if !LeaseLost(firstTry) || (c.Ctx != nil && c.Ctx.Err() != nil) {
		return firstTry
	}
	time.Sleep(wait)
	again := pull()
	again.Stdout = "Docker lost the first pull's lease (the same image pulled at the same moment); pulled again.\n" + again.Stdout
	again.StartTS = firstTry.StartTS
	return again
}

// Service is a compose service as Core keeps it.
type Service struct {
	ServiceName   string `json:"service_name"`
	ContainerName string `json:"container_name"`
	Image         string `json:"image"`
}

// ConfigResult is compose.config's answer.
type ConfigResult struct {
	Config   string    `json:"config"`
	Services []Service `json:"services"`
	Error    string    `json:"error,omitempty"`
}

// ParseConfig reads `docker compose config --format json`: each service's container name and image.
func ParseConfig(out, project string) ([]Service, error) {
	var parsed struct {
		Name     *string `json:"name"`
		Services map[string]struct {
			ContainerName *string `json:"container_name"`
			Image         *string `json:"image"`
		} `json:"services"`
	}
	if err := json.Unmarshal([]byte(out), &parsed); err != nil {
		return nil, err
	}
	if parsed.Name != nil {
		project = *parsed.Name
	}
	services := []Service{}
	for _, name := range orderedKeys(out, "services") {
		svc := parsed.Services[name]
		cn := project + "-" + name + "-1"
		if svc.ContainerName != nil {
			cn = *svc.ContainerName
		}
		img := ""
		if svc.Image != nil {
			img = *svc.Image
		}
		services = append(services, Service{name, cn, img})
	}
	return services, nil
}

// orderedKeys are an object's keys in the order the JSON has them (JavaScript's Object.entries keeps it).
func orderedKeys(doc, field string) []string {
	var top map[string]json.RawMessage
	if json.Unmarshal([]byte(doc), &top) != nil {
		return nil
	}
	raw, ok := top[field]
	if !ok {
		return nil
	}
	dec := json.NewDecoder(strings.NewReader(string(raw)))
	if t, err := dec.Token(); err != nil || t != json.Delim('{') {
		return nil
	}
	var keys []string
	for dec.More() {
		t, err := dec.Token()
		if err != nil {
			return keys
		}
		k, _ := t.(string)
		keys = append(keys, k)
		var skip json.RawMessage
		if dec.Decode(&skip) != nil {
			return keys
		}
	}
	return keys
}

// Config is `docker compose config` as YAML and JSON: the resolved file and each service.
func Config(s Spec, c Ctx) ConfigResult {
	yaml := Run(s, []string{"config"}, "Config", Ctx{Ctx: c.Ctx}, nil, nil)
	j := Run(s, []string{"config", "--format", "json"}, "Config", Ctx{Ctx: c.Ctx}, nil, nil)
	if !j.Success {
		e := j.Stderr
		if e == "" {
			e = yaml.Stderr
		}
		return ConfigResult{Services: []Service{}, Error: strings.TrimSpace(e)}
	}
	services, err := ParseConfig(j.Stdout, s.Project)
	if err != nil {
		return ConfigResult{Config: yaml.Stdout, Services: []Service{}, Error: err.Error()}
	}
	return ConfigResult{Config: yaml.Stdout, Services: services}
}
