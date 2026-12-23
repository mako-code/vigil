package compose

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/mako-code/vigil/agent/internal/git"
	"github.com/mako-code/vigil/agent/internal/paths"
	"github.com/mako-code/vigil/agent/internal/proc"
	"github.com/mako-code/vigil/agent/internal/scan"
	"github.com/mako-code/vigil/agent/internal/verify"
)

// Host is what a deploy needs of the agent.
type Host struct {
	Guard      *paths.Guard
	PullPolicy string
	Docker     bool
	Scanner    string
}

// DeployResult is compose.deploy's answer.
type DeployResult struct {
	Logs        []proc.Log       `json:"logs"`
	Services    []Service        `json:"services"`
	Config      *string          `json:"config,omitempty"`
	Hash        string           `json:"hash,omitempty"`
	Message     string           `json:"message,omitempty"`
	RepoSecrets *scan.SecretScan `json:"repo_secrets,omitempty"`
	// Unscanned: the deploy stopped before anything of the app was touched, for Core to scan these
	Unscanned []ToRun `json:"unscanned,omitempty"`
	// Checked says this agent takes Images and Check (an older one starts what the files name, unasked)
	Checked bool `json:"checked,omitempty"`
}

func allOK(logs []proc.Log) bool {
	for _, l := range logs {
		if !l.Success {
			return false
		}
	}
	return true
}

// rollbackOverride is a compose file beside a swarm app's own that sets update_config.failure_action: rollback (and a
// monitor as long as the verify window) on each service that sets no failure action itself.
func rollbackOverride(ctx context.Context, s DeploySpec, files []string, seconds float64) string {
	p, err := NameArg(s.Project, "a compose project name")
	if err != nil {
		return ""
	}
	args := []string{"compose", "-p", p}
	for _, f := range files {
		args = append(args, "-f", f)
	}
	out, err := proc.Capture(ctx, "docker", append(args, "config", "--format", "json", "--no-interpolate"), s.Dir, nil)
	if err != nil {
		return ""
	}
	var cfg struct {
		Services map[string]struct {
			Deploy *struct {
				UpdateConfig *struct {
					FailureAction string `json:"failure_action"`
				} `json:"update_config"`
			} `json:"deploy"`
		} `json:"services"`
	}
	if json.Unmarshal([]byte(out), &cfg) != nil {
		return ""
	}
	monitor := int(seconds)
	if monitor > 60 {
		monitor = 60
	}
	if monitor < 5 {
		monitor = 5
	}
	services := map[string]any{}
	for _, name := range orderedKeys(out, "services") {
		svc := cfg.Services[name]
		if svc.Deploy != nil && svc.Deploy.UpdateConfig != nil && svc.Deploy.UpdateConfig.FailureAction != "" {
			continue
		}
		services[name] = map[string]any{"deploy": map[string]any{"update_config": map[string]any{"failure_action": "rollback", "monitor": fmt.Sprintf("%ds", monitor)}}}
	}
	if len(services) == 0 {
		return ""
	}
	name := ".vigil-rollback.yaml"
	b, _ := json.MarshalIndent(map[string]any{"services": services}, "", "  ")
	if os.WriteFile(filepath.Join(s.Dir, name), b, 0o644) != nil {
		return ""
	}
	return name
}

// Deploy is compose.deploy.
func Deploy(h Host, spec DeploySpec, c Ctx) (DeployResult, error) {
	logs := []proc.Log{}
	var hash, message string
	dir, err := h.Guard.Dir(spec.Dir)
	if err != nil {
		return DeployResult{}, err
	}
	s := spec
	s.Dir = dir
	var repoSecrets *scan.SecretScan
	var unscanned []ToRun
	fail := func() (DeployResult, error) {
		return DeployResult{Logs: logs, Services: []Service{}, Hash: hash, Message: message, RepoSecrets: repoSecrets, Unscanned: unscanned, Checked: true}, nil
	}
	ctx := c.Ctx
	if ctx == nil {
		ctx = context.Background()
	}
	if spec.Git != nil && spec.CheckoutDir != "" && !spec.Prepared {
		checkout, err := h.Guard.OwnedDir(spec.CheckoutDir)
		if err != nil {
			return DeployResult{}, err
		}
		g, err := git.EnsureRepo(git.Ensure{Dir: checkout, Git: *spec.Git, Reclone: spec.Git.Reclone, Emit: c.Emit, Ctx: ctx, Redact: spec.Redact})
		if err != nil {
			return DeployResult{}, err
		}
		logs = append(logs, g.Logs...)
		hash, message = g.Hash, g.Message
		if !allOK(g.Logs) {
			return fail()
		}
		if spec.ScanSecrets {
			l, sc := scan.Repo(ctx, h.Docker, h.Scanner, checkout, c.Emit)
			logs = append(logs, l)
			repoSecrets = &sc
		}
	}
	if err := os.MkdirAll(s.Dir, 0o755); err != nil {
		return DeployResult{}, err
	}
	if !s.Prepared {
		if err := WriteFiles(s.Dir, s.Write, &logs, c.Emit); err != nil {
			return DeployResult{}, err
		}
	}
	files := s.Files
	if len(files) == 0 {
		files = []string{"compose.yaml"}
	}
	var missing []string
	for _, f := range files {
		p, err := paths.Inside(s.Dir, f)
		if err != nil {
			return DeployResult{}, err
		}
		if _, err := os.Stat(p); err != nil {
			missing = append(missing, f)
		}
	}
	if len(missing) > 0 {
		logs = append(logs, proc.Tell(c.Emit, proc.Note("Validate files", "Missing compose files: "+strings.Join(missing, ", "), false)))
		return fail()
	}
	if s.PreDeploy != nil && !s.Prepared && strings.TrimSpace(s.PreDeploy.Command) != "" {
		cwd := s.Dir
		if s.PreDeploy.Cwd != "" {
			if cwd, err = paths.Inside(s.Dir, s.PreDeploy.Cwd); err != nil {
				return DeployResult{}, err
			}
		}
		l := proc.RunShell(s.PreDeploy.Command, s.PreDeploy.ShellMode, proc.Options{Stage: "Pre deploy", Cwd: cwd, Env: s.PreDeploy.Env, Emit: c.Emit, Ctx: ctx, Redact: s.Redact})
		logs = append(logs, l)
		if !l.Success {
			return fail()
		}
	}
	err = WithRegistry(s.Registry, c, &logs, func(env map[string]string) error {
		run := s.Spec
		run.Files = files
		if len(s.Images) > 0 {
			o, ok := pinImages(ctx, s, files, env, &logs, c)
			if !ok {
				return nil
			}
			if o != "" {
				defer os.Remove(filepath.Join(s.Dir, o))
				run.Files = append(append([]string{}, files...), o)
			}
		}
		// ready is whether everything this deploy is about to start may start; what is not scanned yet goes back to Core
		ready := func() bool {
			if s.Check == nil {
				return true
			}
			list, err := toRun(ctx, s, run, env, c)
			if err != nil {
				logs = append(logs, proc.Tell(c.Emit, proc.Note("Images to run", err.Error(), false)))
				return false
			}
			unscanned = s.Check.missing(ctx, s, list)
			return len(unscanned) == 0
		}
		if s.Swarm {
			if !ready() {
				return nil
			}
			args := []string{"stack", "deploy", "--with-registry-auth", "--detach=true", "--prune"}
			for _, f := range run.Files {
				args = append(args, "-c", f)
			}
			if s.Verify != nil && s.Verify.Rollback {
				if o := rollbackOverride(ctx, s, files, s.Verify.Seconds); o != "" {
					defer os.Remove(filepath.Join(s.Dir, o))
					args = append(args, "-c", o)
				}
			}
			name, err := NameArg(s.Project, "an app name")
			if err != nil {
				return err
			}
			args = append(append(args, s.ExtraArgs...), name)
			l := proc.Run("docker", args, proc.Options{Stage: "Deploy swarm app", Cwd: s.Dir, Env: env, Emit: c.Emit, Ctx: ctx, Redact: s.Redact})
			logs = append(logs, l)
			if l.Success && s.Verify != nil && s.Verify.Seconds > 0 {
				names := func() ([]string, error) {
					out, err := proc.Docker(ctx, "stack", "services", s.Project, "--format", "{{.Name}}")
					if err != nil {
						return nil, err
					}
					var ns []string
					for _, x := range strings.Split(out, "\n") {
						if x = strings.TrimSpace(x); x != "" {
							ns = append(ns, x)
						}
					}
					return ns, nil
				}
				logs = append(logs, verify.Services(ctx, names, *s.Verify, c.Emit, s.Redact))
			}
			return nil
		}
		down := func() bool {
			if !s.DownFirst {
				return true
			}
			l := Run(s.Spec, []string{"down"}, "Destroy before deploy", c, env, nil)
			logs = append(logs, l)
			return l.Success
		}
		// with images to check it goes down only once they are: one that is held up keeps running
		if s.Check == nil && !down() {
			return nil
		}
		// what is pulled and built: not the services whose image is given (it is here already)
		made := s.Spec
		if len(run.Files) > len(files) {
			var some, pull, build bool
			s.ExtraArgs, pull, build = upOnly(s.ExtraArgs)
			s.AutoPull, s.ForcePull, s.RunBuild = s.AutoPull || pull, s.ForcePull || pull, s.RunBuild || build
			if made.Services, some = unpinned(s, run); !some {
				s.AutoPull, s.RunBuild = false, false
			}
		}
		if s.AutoPull && !s.Prepared {
			policy := h.PullPolicy
			if s.ForcePull {
				policy = "always"
			}
			l := Pull(made, c, env, 1500*time.Millisecond, policy)
			logs = append(logs, l)
			if !l.Success {
				return nil
			}
		}
		if s.RunBuild && !s.Prepared {
			l := Run(made, append([]string{"build"}, made.Services...), "Build images", c, env, s.BuildExtraArgs)
			logs = append(logs, l)
			if !l.Success {
				return nil
			}
		}
		if s.Check != nil && (!ready() || !down()) {
			return nil
		}
		up := Run(run, append(append([]string{"up", "-d"}, s.ExtraArgs...), s.Services...), "Compose up", c, env, nil)
		logs = append(logs, up)
		if up.Success && s.Verify != nil && s.Verify.Seconds > 0 {
			logs = append(logs, verifyApp(ctx, run, *s.Verify, c, env))
		}
		return nil
	})
	if err != nil {
		if !errors.Is(err, ErrLoginFailed) {
			logs = append(logs, proc.Note("Deploy", err.Error(), false))
		}
		return fail()
	}
	if !allOK(logs) || len(unscanned) > 0 {
		return fail()
	}
	if s.PostDeploy != nil && strings.TrimSpace(s.PostDeploy.Command) != "" {
		cwd := s.Dir
		if s.PostDeploy.Cwd != "" {
			if cwd, err = paths.Inside(s.Dir, s.PostDeploy.Cwd); err != nil {
				return DeployResult{}, err
			}
		}
		logs = append(logs, proc.RunShell(s.PostDeploy.Command, s.PostDeploy.ShellMode, proc.Options{Stage: "Post deploy", Cwd: cwd, Env: s.PostDeploy.Env, Emit: c.Emit, Ctx: ctx, Redact: s.Redact}))
	}
	cfg := ConfigResult{Services: []Service{}}
	if !s.Swarm {
		cfg = Config(s.Spec, c)
	}
	if hash == "" && spec.Git != nil && spec.CheckoutDir != "" {
		if d, err := h.Guard.Dir(spec.CheckoutDir); err == nil {
			hash, message = git.HeadInfo(ctx, d)
		}
	}
	conf := cfg.Config
	return DeployResult{Logs: logs, Services: cfg.Services, Config: &conf, Hash: hash, Message: message, RepoSecrets: repoSecrets, Checked: true}, nil
}

func verifyApp(ctx context.Context, s Spec, v verify.Spec, c Ctx, env map[string]string) proc.Log {
	only := map[string]bool{}
	for _, x := range s.Services {
		only[x] = true
	}
	ignore := map[string]bool{}
	for _, x := range v.Ignore {
		ignore[x] = true
	}
	what := "the services of " + s.Project
	if len(only) > 0 {
		what = strings.Join(s.Services, ", ")
	}
	return verify.WatchThenProbe(ctx, verify.Watch{
		What: what,
		List: func() ([]verify.Seen, error) {
			ps := Run(s, []string{"ps", "--all", "--format", "json"}, "Verify", Ctx{Ctx: ctx}, env, nil)
			if !ps.Success {
				m := strings.TrimSpace(ps.Stderr)
				if m == "" {
					m = "docker compose ps failed"
				}
				return nil, errors.New(m)
			}
			rows, err := verify.PsIDs(ps.Stdout)
			if err != nil {
				return nil, err
			}
			var ids []string
			for _, r := range rows {
				if (len(only) == 0 || only[r.Service]) && !ignore[r.Service] {
					ids = append(ids, r.ID)
				}
			}
			return verify.Inspect(ctx, ids), nil
		},
	}, v, c.Emit, s.Redact)
}

// Command is compose.run: start, stop, restart, pause, unpause, pull, down or build.
func Command(h Host, spec Spec, command string, args []string, c Ctx) ([]proc.Log, error) {
	dir, err := h.Guard.Dir(spec.Dir)
	if err != nil {
		return nil, err
	}
	s := spec
	s.Dir = dir
	logs := []proc.Log{}
	if len(spec.Write) > 0 {
		if err := os.MkdirAll(s.Dir, 0o755); err != nil {
			return nil, err
		}
		if err := WriteFiles(s.Dir, spec.Write, &logs, c.Emit); err != nil {
			return nil, err
		}
	}
	if _, err := os.Stat(s.Dir); err != nil {
		return []proc.Log{proc.Note(command, "The app's directory "+s.Dir+" does not exist on this server. Deploy it first.", false)}, nil
	}
	label := map[string]string{"start": "Start", "stop": "Stop", "restart": "Restart", "pause": "Pause", "unpause": "Unpause", "pull": "Pull images", "down": "Destroy", "build": "Build"}[command]
	if label == "" {
		label = command
	}
	err = WithRegistry(s.Registry, c, &logs, func(env map[string]string) error {
		if command == "down" && len(s.Services) == 0 {
			// compose passes over a service behind a profile unless it is named: taking the app down takes it too
			env = maps.Clone(env)
			if env == nil {
				env = map[string]string{}
			}
			env["COMPOSE_PROFILES"] = "*"
		}
		logs = append(logs, Run(s, append(append([]string{command}, args...), s.Services...), label, c, env, nil))
		return nil
	})
	if err != nil {
		logs = append(logs, proc.Note(command, err.Error(), false))
	}
	return logs, nil
}
