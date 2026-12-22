package compose

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"

	"github.com/mako-code/vigil/agent/internal/proc"
	"github.com/mako-code/vigil/agent/internal/text"
)

// Pin is the image a service of an earlier deploy ran, for putting that deploy back.
type Pin struct {
	// Image is it by digest (repository@sha256:...); empty for one that came from no registry
	Image string `json:"image,omitempty"`
	// ID is it on the host it ran on
	ID string `json:"id,omitempty"`
	// Was is how that deploy's files named it
	Was string `json:"was,omitempty"`
}

// ImageCheck is what Core scanned for a deploy.
type ImageCheck struct {
	// Scanned is the id each image had when it was scanned: a tag that moved since is another image
	Scanned map[string]string `json:"scanned"`
	// Running lets a service keep the image it runs now (a policy for updates judges only what is new)
	Running bool `json:"running,omitempty"`
}

// ToRun is an image a deploy is about to start.
type ToRun struct {
	Service string `json:"service"`
	Image   string `json:"image"`
	ID      string `json:"id,omitempty"`
	// Built: it was made here, so there is nothing to pull
	Built bool `json:"built,omitempty"`
}

const pinsFile = ".vigil-images.yaml"

// imageGone is a registry's words for an image it does not have (one that does not answer says something else)
var imageGone = regexp.MustCompile(`(?i)manifest unknown|not found|no such (image|manifest)|does not exist`)

func imageID(ctx context.Context, ref string) string {
	if _, err := NameArg(ref, "an image"); err != nil {
		return ""
	}
	out, err := proc.Docker(ctx, "image", "inspect", "--format", "{{.Id}}", ref)
	if err != nil {
		return ""
	}
	return strings.TrimSpace(out)
}

// imageDenied is an answer that does not tell whether the image is there (Docker Hub says it of both)
var imageDenied = regexp.MustCompile(`(?i)access denied|unauthorized|may require`)

type configService struct {
	Image string          `json:"image"`
	Build json.RawMessage `json:"build"`
}

// made is whether the files build the service's image.
func (s configService) made() bool { return len(s.Build) > 0 && string(s.Build) != "null" }

// configOf is the services of these files as this deploy reads them: `docker stack deploy` fills in from the agent's
// environment alone, never from an env file. Services that are named are read as `up` starts them, with those they
// depend on, whatever their profiles; one the files do not have is an error.
func configOf(ctx context.Context, s DeploySpec, run Spec, env map[string]string) (map[string]configService, error) {
	var l proc.Log
	if s.Swarm {
		p, err := NameArg(s.Project, "an app name")
		if err != nil {
			return nil, err
		}
		args := []string{"compose", "-p", p, "--env-file", os.DevNull}
		for _, f := range run.Files {
			args = append(args, "-f", f)
		}
		l = proc.Run("docker", append(args, "config", "--format", "json"), proc.Options{Stage: "Config", Cwd: s.Dir, Env: env, Ctx: ctx})
	} else {
		// read, never shown: a secret's value in an image's name stays what it is, or no image has that name
		run.Redact = nil
		l = readConfig(ctx, run, s.Services, env)
		// files `up` can read are read here: a wrapper around `up` may hold a variable they require
		if !l.Success && contains(run.WrapperInclude, "up") && !contains(run.WrapperInclude, "config") {
			run.WrapperInclude = append([]string{"config"}, run.WrapperInclude...)
			l = readConfig(ctx, run, s.Services, env)
		}
	}
	if !l.Success {
		return nil, errors.New("The compose files do not read: " + text.Redact(strings.TrimSpace(l.Stderr), s.Redact))
	}
	var cfg struct {
		Services map[string]configService `json:"services"`
	}
	if err := json.Unmarshal([]byte(l.Stdout), &cfg); err != nil {
		return nil, err
	}
	if !s.Swarm {
		for _, name := range s.Services {
			if _, ok := cfg.Services[name]; !ok {
				return nil, fmt.Errorf("The compose files have no service %s", name)
			}
		}
	}
	return cfg.Services, nil
}

// readConfig is `docker compose config` as JSON, its Stdout compose's own words alone: a wrapper around it may print
// lines of its own, so compose writes into a file then.
func readConfig(ctx context.Context, run Spec, services []string, env map[string]string) proc.Log {
	args := append([]string{"config", "--format", "json"}, services...)
	if !wraps(run, "config") {
		return Run(run, args, "Config", Ctx{Ctx: ctx}, env, nil)
	}
	dir, err := os.MkdirTemp("", "vigil-config-")
	if err != nil {
		return proc.Note("Config", err.Error(), false)
	}
	defer os.RemoveAll(dir)
	out := filepath.Join(dir, "config.json")
	// a wrapper may run compose as somebody else (sudo -u), who may write here; what is written holds secrets, and only
	// the agent reads it
	for _, err := range []error{os.WriteFile(out, nil, 0o600), os.Chmod(out, 0o622), os.Chmod(dir, 0o711)} {
		if err != nil {
			return proc.Note("Config", err.Error(), false)
		}
	}
	l := Run(run, append([]string{args[0], "--output", out}, args[1:]...), "Config", Ctx{Ctx: ctx}, env, nil)
	b, err := os.ReadFile(out)
	if l.Success && (err != nil || len(b) == 0) {
		return proc.Note("Config", "the command wrapper ended well, and compose wrote nothing", false)
	}
	l.Stdout = string(b)
	return l
}

// pinImages has each given image on this host and writes the compose file that names them ("" for none). False when one
// that has to be there cannot be had: the logs say which.
func pinImages(ctx context.Context, s DeploySpec, files []string, env map[string]string, logs *[]proc.Log, c Ctx) (string, bool) {
	run := s.Spec
	run.Files = files
	have, err := configOf(ctx, s, run, env)
	if err != nil {
		*logs = append(*logs, proc.Tell(c.Emit, proc.Note("Images", err.Error(), false)))
		return "", false
	}
	names := make([]string, 0, len(s.Images))
	for name := range s.Images {
		if _, ok := have[name]; ok {
			names = append(names, name)
		}
	}
	sort.Strings(names)
	services := map[string]any{}
	var said []string
	for _, name := range names {
		p := s.Images[name]
		use := ""
		switch {
		case p.Image != "" && imageID(ctx, p.Image) != "":
			use = p.Image
		case p.ID != "" && !s.Swarm && imageID(ctx, p.ID) != "":
			use = p.ID
		case p.Image != "" && have[name].Image == "" && have[name].made():
			// the engine gives what it built a digest too, but no registry has it: it is built again, below
		case p.Image != "":
			ref, err := NameArg(p.Image, "an image")
			if err != nil {
				*logs = append(*logs, proc.Tell(c.Emit, proc.Note("Images", err.Error(), false)))
				return "", false
			}
			l := proc.Run("docker", []string{"pull", ref}, proc.Options{Stage: "Pull images", Env: env, Emit: c.Emit, Ctx: ctx, Redact: s.Redact})
			if !l.Success && have[name].made() {
				// pushed nowhere, or gone from there: that release's files build it
				break
			}
			*logs = append(*logs, l)
			if !l.Success {
				why := fmt.Sprintf("%s ran %s (%s), which is not on this server and could not be pulled, so that release cannot be put back now.", name, p.Was, ref)
				if imageGone.MatchString(l.Stderr) && !imageDenied.MatchString(l.Stderr) {
					why = fmt.Sprintf("%s ran %s (%s), which is gone from its registry and from this server, so that release cannot be put back.", name, p.Was, ref)
				}
				*logs = append(*logs, proc.Tell(c.Emit, proc.Note("Images", why, false)))
				return "", false
			}
			use = ref
		}
		if use == "" {
			said = append(said, fmt.Sprintf("%s: the image it ran, %s, is no longer on this server and in no registry Vigil can ask; it is taken as that deploy's files name or build it", name, p.Was))
			continue
		}
		o := map[string]any{"image": use}
		if !s.Swarm {
			// it is here: a pull policy in the app's own file must not ask a registry for it again
			o["pull_policy"] = "never"
		}
		services[name] = o
		shown := p.Image
		if shown == "" {
			shown = use
		}
		said = append(said, fmt.Sprintf("%s: %s as it ran then, %s", name, p.Was, shown))
	}
	if len(said) > 0 {
		*logs = append(*logs, proc.Tell(c.Emit, proc.Note("Images", strings.Join(said, "\n"), true)))
	}
	if len(services) == 0 {
		return "", true
	}
	b, _ := json.MarshalIndent(map[string]any{"services": services}, "", "  ")
	if err := os.WriteFile(filepath.Join(s.Dir, pinsFile), b, 0o644); err != nil {
		*logs = append(*logs, proc.Tell(c.Emit, proc.Note("Images", err.Error(), false)))
		return "", false
	}
	return pinsFile, true
}

// upOnly takes out of `up`'s own arguments what brings an image in as it starts (--pull and its value, --build), and
// says whether they asked for a pull or a build: an image that is given may have no name a registry knows, or a build
// could be tagged with. The services without one are pulled and built before `up`.
func upOnly(args []string) (rest []string, pull, build bool) {
	for i := 0; i < len(args); i++ {
		a := args[i]
		value, joined := strings.CutPrefix(a, "--pull=")
		switch {
		case a == "--pull" && i+1 < len(args):
			i++
			pull = args[i] == "always"
		case joined:
			pull = value == "always"
		case a == "--build" || a == "--build=true":
			build = true
		default:
			rest = append(rest, a)
		}
	}
	return rest, pull, build
}

// unpinned are the services of this deploy whose image is not given, and whether there are any.
func unpinned(s DeploySpec, run Spec) ([]string, bool) {
	var over struct {
		Services map[string]any `json:"services"`
	}
	b, err := os.ReadFile(filepath.Join(s.Dir, pinsFile))
	if err != nil || json.Unmarshal(b, &over) != nil {
		return s.Services, true
	}
	all := s.Services
	if len(all) == 0 {
		cfg, err := configOf(context.Background(), s, run, nil)
		if err != nil {
			return s.Services, true
		}
		for name := range cfg {
			all = append(all, name)
		}
		sort.Strings(all)
	}
	left := []string{}
	for _, name := range all {
		if _, ok := over.Services[name]; !ok {
			left = append(left, name)
		}
	}
	return left, len(left) > 0
}

// toRun is every image this deploy is about to start: its services', and those they depend on, which `up` starts too.
func toRun(ctx context.Context, s DeploySpec, run Spec, env map[string]string, _ Ctx) ([]ToRun, error) {
	cfg, err := configOf(ctx, s, run, env)
	if err != nil {
		return nil, err
	}
	// a word of the extra arguments may name a service too, one behind a profile as well: `up` starts it
	for _, a := range s.ExtraArgs {
		if _, err := NameArg(a, "a service name"); s.Swarm || err != nil {
			continue
		}
		one := s
		one.Services = []string{a}
		if more, err := configOf(ctx, one, run, env); err == nil {
			for name, svc := range more {
				cfg[name] = svc
			}
			s.Services = append(append([]string{}, s.Services...), a)
		}
	}
	names := make([]string, 0, len(cfg))
	for name := range cfg {
		names = append(names, name)
	}
	sort.Strings(names)
	out := []ToRun{}
	for _, name := range names {
		svc := cfg[name]
		image := svc.Image
		if image == "" {
			image = s.Project + "-" + name
		}
		out = append(out, ToRun{Service: name, Image: image, ID: imageID(ctx, image), Built: svc.made()})
	}
	return out, nil
}

// missing are the images of a deploy that were not scanned as they are now.
func (k *ImageCheck) missing(ctx context.Context, s DeploySpec, list []ToRun) []ToRun {
	out := []ToRun{}
	for _, x := range list {
		if x.ID != "" && k.Scanned[x.Image] == x.ID {
			continue
		}
		if k.Running && !s.Swarm && x.ID != "" && runsImage(ctx, s.Project, x) {
			continue
		}
		out = append(out, x)
	}
	return out
}

// runsImage is whether every container of a service runs this image already.
func runsImage(ctx context.Context, project string, x ToRun) bool {
	ids, err := proc.Docker(ctx, "ps", "-aq", "--filter", "label=com.docker.compose.project="+project, "--filter", "label=com.docker.compose.service="+x.Service)
	list := strings.Fields(ids)
	if err != nil || len(list) == 0 {
		return false
	}
	out, err := proc.Docker(ctx, append([]string{"inspect", "--format", "{{.Image}}"}, list...)...)
	if err != nil {
		return false
	}
	for _, id := range strings.Fields(out) {
		if id != x.ID {
			return false
		}
	}
	return true
}
