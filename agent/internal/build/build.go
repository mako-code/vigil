// Package build is image builds on a builder server: check the repo out (or write
// the UI's Dockerfile), run pre-build, then `docker build` / `docker buildx build` with args, secrets (as BuildKit
// secret files, 0600, removed after), labels and every tag, and push to each registry under its own login. Cancelling
// the call stops the build.
package build

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/mako-code/vigil/agent/internal/compose"
	"github.com/mako-code/vigil/agent/internal/dockerx"
	"github.com/mako-code/vigil/agent/internal/git"
	"github.com/mako-code/vigil/agent/internal/paths"
	"github.com/mako-code/vigil/agent/internal/proc"
)

// Secret is one build secret.
type Secret struct {
	ID    string `json:"id"`
	Value string `json:"value"`
}

// Spec is a BuildSpec.
type Spec struct {
	Name               string                  `json:"name"`
	Dir                string                  `json:"dir"`
	Git                *git.Source             `json:"git,omitempty"`
	DockerfileContents string                  `json:"dockerfile_contents,omitempty"`
	BuildPath          string                  `json:"build_path"`
	DockerfilePath     string                  `json:"dockerfile_path"`
	Tags               []string                `json:"tags"`
	BuildArgs          []string                `json:"build_args"`
	SecretArgs         []Secret                `json:"secret_args"`
	Labels             []string                `json:"labels"`
	ExtraArgs          []string                `json:"extra_args"`
	UseBuildx          bool                    `json:"use_buildx"`
	Push               bool                    `json:"push"`
	Registries         []*dockerx.RegistryAuth `json:"registries"`
	PreBuild           *git.Command            `json:"before_build,omitempty"`
	Redact             []string                `json:"redact,omitempty"`
}

// Result is build.run's answer.
type Result struct {
	Logs       []proc.Log `json:"logs"`
	Hash       string     `json:"hash,omitempty"`
	Message    string     `json:"message,omitempty"`
	Dockerfile *string    `json:"dockerfile,omitempty"`
}

var notSafe = regexp.MustCompile(`[^\w.-]`)

// Run is build.run.
func Run(ctx context.Context, g *paths.Guard, spec Spec, emit proc.Emit) (Result, error) {
	logs := []proc.Log{}
	var hash, message string
	var dir string
	var err error
	// a tag is an image name, never an option of `docker push`
	for _, t := range spec.Tags {
		if _, err := compose.NameArg(t, "an image tag"); err != nil || strings.ContainsAny(t, " \t") {
			q, _ := json.Marshal(t)
			return Result{}, fmt.Errorf("%s is not an image tag", q)
		}
	}
	if spec.Git != nil && spec.Git.Repo != "" {
		dir, err = g.OwnedDir(spec.Dir)
	} else {
		dir, err = g.Dir(spec.Dir)
	}
	if err != nil {
		return Result{}, err
	}
	if spec.Git != nil && spec.Git.Repo != "" {
		r, err := git.EnsureRepo(git.Ensure{Dir: dir, Git: *spec.Git, Emit: emit, Ctx: ctx, Redact: spec.Redact})
		if err != nil {
			return Result{}, err
		}
		logs = append(logs, r.Logs...)
		hash, message = r.Hash, r.Message
		for _, l := range r.Logs {
			if !l.Success {
				return Result{Logs: logs, Hash: hash, Message: message}, nil
			}
		}
	} else if err := os.MkdirAll(dir, 0o755); err != nil {
		return Result{}, err
	}
	bp := spec.BuildPath
	if bp == "" {
		bp = "."
	}
	buildCtx, err := paths.Inside(dir, bp)
	if err != nil {
		return Result{}, err
	}
	if err := os.MkdirAll(buildCtx, 0o755); err != nil {
		return Result{}, err
	}
	if spec.PreBuild != nil && strings.TrimSpace(spec.PreBuild.Command) != "" {
		cwd := dir
		if spec.PreBuild.Cwd != "" {
			if cwd, err = paths.Inside(dir, spec.PreBuild.Cwd); err != nil {
				return Result{}, err
			}
		}
		l := proc.RunShell(spec.PreBuild.Command, spec.PreBuild.ShellMode, proc.Options{Stage: "Pre build", Cwd: cwd, Env: spec.PreBuild.Env, Emit: emit, Ctx: ctx, Redact: spec.Redact})
		logs = append(logs, l)
		if !l.Success {
			return Result{Logs: logs, Hash: hash, Message: message}, nil
		}
	}
	dp := spec.DockerfilePath
	if dp == "" {
		dp = "Dockerfile"
	}
	dockerfile, err := paths.Inside(buildCtx, dp)
	if err != nil {
		return Result{}, err
	}
	written := ""
	if strings.TrimSpace(spec.DockerfileContents) != "" {
		dockerfile = filepath.Join(buildCtx, "Dockerfile.vigil")
		if err := writeNew(dockerfile, spec.DockerfileContents); err != nil {
			return Result{}, err
		}
		written = dockerfile
		logs = append(logs, proc.Note("Write Dockerfile", "Wrote the Dockerfile from the build config", true))
	}
	defer func() {
		if written != "" {
			_ = os.Remove(written)
		}
	}()
	text, err := os.ReadFile(dockerfile)
	if err != nil {
		logs = append(logs, proc.Note("Find Dockerfile", "No Dockerfile at "+spec.DockerfilePath, false))
		return Result{Logs: logs, Hash: hash, Message: message}, nil
	}
	secrets, err := os.MkdirTemp("", "vigil-secrets-")
	if err != nil {
		return Result{}, err
	}
	defer os.RemoveAll(secrets)
	args := []string{"build"}
	if spec.UseBuildx {
		args = []string{"buildx", "build"}
		if spec.Push {
			args = append(args, "--push")
		} else {
			args = append(args, "--load")
		}
	}
	args = append(args, "-f", dockerfile)
	for _, t := range spec.Tags {
		args = append(args, "-t", t)
	}
	for _, x := range spec.BuildArgs {
		args = append(args, "--build-arg", x)
	}
	for _, x := range spec.Labels {
		args = append(args, "--label", x)
	}
	redact := append([]string{}, spec.Redact...)
	for _, s := range spec.SecretArgs {
		f := filepath.Join(secrets, notSafe.ReplaceAllString(s.ID, "_"))
		if err := os.WriteFile(f, []byte(s.Value), 0o600); err != nil {
			return Result{}, err
		}
		args = append(args, "--secret", "id="+s.ID+",src="+f)
		redact = append(redact, s.Value)
	}
	args = append(append(args, spec.ExtraArgs...), buildCtx)
	err = compose.WithRegistries(spec.Registries, compose.Ctx{Emit: emit, Ctx: ctx}, &logs, func(env map[string]string) error {
		e := map[string]string{"DOCKER_BUILDKIT": "1"}
		for k, v := range env {
			e[k] = v
		}
		b := proc.Run("docker", args, proc.Options{Stage: "Build image", Cwd: dir, Env: e, Emit: emit, Ctx: ctx, Redact: redact})
		logs = append(logs, b)
		if !b.Success || !spec.Push || spec.UseBuildx {
			return nil
		}
		for _, t := range spec.Tags {
			p := proc.Run("docker", []string{"push", t}, proc.Options{Stage: "Push " + t, Env: env, Emit: emit, Ctx: ctx, Redact: spec.Redact})
			logs = append(logs, p)
			if !p.Success {
				return nil
			}
		}
		return nil
	})
	if err != nil && !errors.Is(err, compose.ErrLoginFailed) {
		logs = append(logs, proc.Note("Build", err.Error(), false))
	}
	df := string(text)
	return Result{Logs: logs, Hash: hash, Message: message, Dockerfile: &df}, nil
}

// Push is deploy.image.push: tags pushed under one registry's own login.
func Push(ctx context.Context, tags []string, registry *dockerx.RegistryAuth, redact []string, emit proc.Emit) []proc.Log {
	logs := []proc.Log{}
	if len(tags) == 0 {
		return []proc.Log{proc.Note("Push", "No tags to push", true)}
	}
	r := append([]string{}, redact...)
	if registry != nil && registry.Token != "" {
		r = append(r, registry.Token)
	}
	err := compose.WithRegistry(registry, compose.Ctx{Emit: emit, Ctx: ctx}, &logs, func(env map[string]string) error {
		for _, t := range tags {
			name, err := compose.NameArg(t, "an image tag")
			if err != nil {
				return err
			}
			l := proc.Run("docker", []string{"push", name}, proc.Options{Stage: "Push " + t, Env: env, Emit: emit, Ctx: ctx, Redact: r})
			logs = append(logs, l)
			if !l.Success {
				return nil
			}
		}
		return nil
	})
	if err != nil && !errors.Is(err, compose.ErrLoginFailed) {
		logs = append(logs, proc.Note("Push", err.Error(), false))
	}
	return logs
}

// writeNew writes a file of Vigil's own into a build's folder, private to the agent. Whatever a checkout left under
// that name goes first: a link there would have the contents written over the file it points to.
func writeNew(p, contents string) error {
	if err := os.Remove(p); err != nil && !os.IsNotExist(err) {
		return err
	}
	f, err := os.OpenFile(p, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	if _, err := f.WriteString(contents); err != nil {
		_ = f.Close()
		return err
	}
	return f.Close()
}
