// Package upgrade is upgrading this agent (or Core, for the agent Core runs) from the app: what it runs as, the pull of
// the new image by digest, and the helper container that swaps the containers (`vigil-agent upgrade-helper`, from the
// OLD image, the one known to work). Core decides the version and checks the image's signature first; the agent never
// chooses an image itself.
package upgrade

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"regexp"
	"strconv"
	"strings"

	"github.com/mako-code/vigil/agent/internal/dockerx"
	"github.com/mako-code/vigil/agent/internal/proc"
	"github.com/mako-code/vigil/agent/internal/self"
)

const title = "org.opencontainers.image.title"

// HelperLabel marks an upgrade helper container.
const HelperLabel = "vigil.upgrade-helper"

// UpgradedFromLabel says what version a container replaced.
const UpgradedFromLabel = "vigil.upgraded-from"

// ContainerInspect is the parts of a container's inspect a swap reads.
type ContainerInspect struct {
	ID              string         `json:"Id"`
	Name            string         `json:"Name"`
	Image           string         `json:"Image"`
	Config          map[string]any `json:"Config"`
	HostConfig      map[string]any `json:"HostConfig"`
	Mounts          []Mount        `json:"Mounts"`
	NetworkSettings struct {
		Networks map[string]map[string]any `json:"Networks"`
	} `json:"NetworkSettings"`
	State struct {
		Running  bool   `json:"Running"`
		Status   string `json:"Status"`
		ExitCode int    `json:"ExitCode"`
	} `json:"State"`
}

// Mount is one of a container's mounts.
type Mount struct {
	Type        string `json:"Type"`
	Name        string `json:"Name"`
	Source      string `json:"Source"`
	Destination string `json:"Destination"`
	RW          *bool  `json:"RW"`
}

func m(v any) map[string]any { x, _ := v.(map[string]any); return x }
func s(v any) string         { x, _ := v.(string); return x }

func labels(v any) map[string]string {
	out := map[string]string{}
	for k, x := range m(v) {
		if t, ok := x.(string); ok {
			out[k] = t
		}
	}
	return out
}

// SelfContainer is the container this process runs in, inspected; nil when it runs in none.
func SelfContainer(ctx context.Context, d *dockerx.Client, marks self.Marks) *ContainerInspect {
	ref := marks.ID
	if ref == "" {
		ref = marks.Said
	}
	if ref == "" && marks.Short != "" {
		cs, err := d.List(ctx, true, nil)
		if err != nil {
			return nil
		}
		for _, c := range cs {
			if strings.HasPrefix(c.ID, marks.Short) {
				ref = c.ID
				break
			}
		}
	}
	if ref == "" {
		return nil
	}
	var c ContainerInspect
	if d.JSON(ctx, dockerx.Req{Path: "/containers/" + dockerx.Esc(ref) + "/json", Kind: "container"}, &c) != nil {
		return nil
	}
	return &c
}

// How is an UpgradeHow.
type How struct {
	Kind         string   `json:"kind"`
	Container    string   `json:"container,omitempty"`
	Image        string   `json:"image,omitempty"`
	Reason       string   `json:"reason,omitempty"`
	Code         string   `json:"code,omitempty"`
	Want         string   `json:"want,omitempty"`
	Compose      *Compose `json:"compose,omitempty"`
	UpgradedFrom string   `json:"upgraded_from,omitempty"`
}

// Compose is the compose project, service and files a container's labels name.
type Compose struct {
	Project string   `json:"project"`
	Service string   `json:"service"`
	Files   []string `json:"files"`
}

// ComposeOf is that, when `docker compose` made the container.
func ComposeOf(l map[string]string) *Compose {
	p, sv := l["com.docker.compose.project"], l["com.docker.compose.service"]
	if p == "" || sv == "" {
		return nil
	}
	files := []string{}
	for _, f := range strings.Split(l["com.docker.compose.project.config_files"], ",") {
		if f = strings.TrimSpace(f); f != "" {
			files = append(files, f)
		}
	}
	return &Compose{p, sv, files}
}

// HowNow says how this process runs: a container from the vigil-agent image (vigil-core for Core's agent), or something
// only a person can upgrade.
func HowNow(ctx context.Context, d *dockerx.Client, want string, marks self.Marks) How {
	me := SelfContainer(ctx, d, marks)
	image := "vigil-agent"
	who := "This agent"
	if want == "core" {
		image, who = "vigil-core", "Core"
	}
	if me == nil {
		return How{Kind: "other", Code: "no-container", Want: want, Reason: who + " does not run in a container on the Docker it drives"}
	}
	name := strings.TrimPrefix(me.Name, "/")
	var img struct {
		Config struct {
			Labels map[string]string `json:"Labels"`
		} `json:"Config"`
	}
	t := ""
	if d.JSON(ctx, dockerx.Req{Path: "/images/" + dockerx.Esc(me.Image) + "/json", Kind: "image"}, &img) == nil {
		t = img.Config.Labels[title]
	}
	cl := labels(me.Config["Labels"])
	if t == "" {
		t = cl[title]
	}
	shown := s(me.Config["Image"])
	if shown == "" {
		shown = me.Image
	}
	if t != image {
		return How{Kind: "other", Code: "other-image", Container: name, Image: shown, Reason: "Its container " + name + " runs " + shown + ", not the " + image + " image"}
	}
	return How{Kind: "container", Container: name, Image: shown, Compose: ComposeOf(cl), UpgradedFrom: cl[UpgradedFromLabel]}
}

var byDigest = regexp.MustCompile(`^[\w][\w.\-/:]{0,254}@sha256:[0-9a-f]{64}$`)

// ImageRefusal is why an upgrade's image may not be used: it names it by digest, never by a tag.
func ImageRefusal(image string) string {
	if byDigest.MatchString(image) {
		return ""
	}
	return "An upgrade names its image by digest (repository@sha256:…), never by a tag"
}

// Says is what an image says it is: its version and title.
type Says struct {
	Version string
	Title   string
}

// ImageSays reads them off an image's inspect.
func ImageSays(cfg map[string]any) Says {
	out := Says{Title: labels(cfg["Labels"])[title]}
	envs, _ := cfg["Env"].([]any)
	for _, e := range envs {
		if x, ok := e.(string); ok && strings.HasPrefix(x, "VIGIL_VERSION=") {
			out.Version = x[len("VIGIL_VERSION="):]
			break
		}
	}
	return out
}

// StartRefusal is why the helper may not swap to an image: it must be on this host, the image for this kind, and say
// the version the swap was asked for.
func StartRefusal(image string, says *Says, kind, version string) string {
	want := "vigil-agent"
	if kind == "core" {
		want = "vigil-core"
	}
	if says == nil {
		return image + " is not on this host: an upgrade pulls it first"
	}
	if says.Title != want {
		t := says.Title
		if t == "" {
			t = "nothing"
		}
		return image + " is not the " + want + " image (its title label says " + t + ")"
	}
	if version == "" || says.Version != version {
		v := "no version"
		if says.Version != "" {
			v = "version " + says.Version
		}
		w := version
		if w == "" {
			w = "the version asked for"
		}
		return image + " says it is " + v + ", not " + w
	}
	return ""
}

func inspectImage(ctx context.Context, d *dockerx.Client, ref string) (string, *Says) {
	var img struct {
		ID     string         `json:"Id"`
		Config map[string]any `json:"Config"`
	}
	if d.JSON(ctx, dockerx.Req{Path: "/images/" + dockerx.Esc(ref) + "/json", Kind: "image"}, &img) != nil {
		return "", nil
	}
	x := ImageSays(img.Config)
	return img.ID, &x
}

// Pulled is upgrade.pull's answer.
type Pulled struct {
	ID      string `json:"id"`
	Version string `json:"version,omitempty"`
	Title   string `json:"title,omitempty"`
}

// Pull pulls the image Core chose, by digest only, and says what it is.
func Pull(ctx context.Context, d *dockerx.Client, image, kind string, registry *dockerx.RegistryAuth, emit proc.Emit) (Pulled, error) {
	if r := ImageRefusal(image); r != "" {
		return Pulled{}, errors.New(r)
	}
	if err := d.Pull(ctx, image, dockerx.AuthOf(registry), func(l string) { emit(proc.OutEvent(l)) }); err != nil {
		return Pulled{}, err
	}
	id, says := inspectImage(ctx, d, image)
	if says == nil {
		return Pulled{}, fmt.Errorf("%s is not on this host after the pull", image)
	}
	want := "vigil-agent"
	if kind == "core" {
		want = "vigil-core"
	}
	if says.Title != want {
		t := says.Title
		if t == "" {
			t = "nothing"
		}
		return Pulled{}, fmt.Errorf("%s is not the %s image (its title label says %s)", image, want, t)
	}
	return Pulled{ID: id, Version: says.Version, Title: says.Title}, nil
}

// Plan is what starts a swap: the helper reads it from VIGIL_UPGRADE_PLAN.
type Plan struct {
	Kind      string `json:"kind"`
	Container string `json:"container"`
	Name      string `json:"name"`
	Image     string `json:"image"`
	Version   string `json:"version"`
	From      string `json:"from,omitempty"`
	TimeoutS  int    `json:"timeout_s"`
	GraceMS   int    `json:"grace_ms,omitempty"`
	DataDir   string `json:"data_dir,omitempty"`
	Port      int    `json:"port,omitempty"`
}

// HelperBinds are the helper's own mounts: what lets it reach Docker as the old container does, and (for Core) the data
// directory, at the same paths. Read from the old container's mounts, never from a call.
func HelperBinds(old *ContainerInspect, kind, dataDir string) []string {
	out := []string{}
	for _, mt := range old.Mounts {
		wanted := strings.HasSuffix(mt.Destination, ".sock") || (kind == "core" && dataDir != "" && mt.Destination == dataDir)
		if !wanted {
			continue
		}
		src := mt.Source
		if mt.Type == "volume" {
			src = mt.Name
		}
		if src != "" {
			out = append(out, src+":"+mt.Destination)
		}
	}
	return out
}

// Started is upgrade.start's answer.
type Started struct {
	Helper    string `json:"helper"`
	Container string `json:"container"`
	Plan      Plan   `json:"plan"`
}

// Start starts the helper that swaps this container for one on image.
func Start(ctx context.Context, d *dockerx.Client, image, version, from, kind string, timeoutS float64, marks self.Marks) (Started, error) {
	if kind != "core" {
		kind = "agent"
	}
	if r := ImageRefusal(image); r != "" {
		return Started{}, errors.New(r)
	}
	_, says := inspectImage(ctx, d, image)
	if r := StartRefusal(image, says, kind, version); r != "" {
		return Started{}, errors.New(r)
	}
	how := HowNow(ctx, d, kind, marks)
	if how.Kind != "container" {
		r := how.Reason
		if r == "" {
			r = "Not upgradable from here"
		}
		return Started{}, errors.New(r)
	}
	me := SelfContainer(ctx, d, marks)
	if me == nil {
		return Started{}, errors.New("Not upgradable from here")
	}
	name := strings.TrimPrefix(me.Name, "/")
	// the swap keeps the old container, stopped, to go back to: Docker would remove this one the moment it stops
	if me.HostConfig["AutoRemove"] == true {
		return Started{}, fmt.Errorf("%s was started with --rm, so it would be gone when it stops and there would be nothing to go back to: start it again without --rm, or upgrade it by hand", name)
	}
	helper := name + "-upgrade"
	var prev ContainerInspect
	if d.JSON(ctx, dockerx.Req{Path: "/containers/" + dockerx.Esc(helper) + "/json", Kind: "container"}, &prev) == nil {
		if prev.State.Running {
			return Started{}, fmt.Errorf("An upgrade of %s is already running (%s)", name, helper)
		}
		if err := d.JSON(ctx, dockerx.Req{Method: "DELETE", Path: "/containers/" + dockerx.Esc(helper), Query: dockerx.Q("force", "true"), Kind: "container"}, nil); err != nil {
			return Started{}, err
		}
	}
	env := map[string]string{}
	envs, _ := me.Config["Env"].([]any)
	for _, e := range envs {
		if x, ok := e.(string); ok {
			k, val, _ := strings.Cut(x, "=")
			if _, had := env[k]; !had {
				env[k] = val
			}
		}
	}
	dataDir := ""
	if kind == "core" {
		dataDir = env["VIGIL_DATA_DIR"]
		if dataDir == "" {
			dataDir = "/var/lib/vigil"
		}
	}
	t := int(timeoutS)
	if timeoutS == 0 || timeoutS != timeoutS {
		t = 120
	}
	t = max(10, min(t, 900))
	port := 8461
	if kind == "core" {
		port = 9120
	}
	if p, ok := env["VIGIL_PORT"]; ok {
		if n, err := strconv.Atoi(p); err == nil {
			port = n
		} else {
			port = 0
		}
	}
	plan := Plan{Kind: kind, Container: me.ID, Name: name, Image: image, Version: version, From: from, TimeoutS: t, DataDir: dataDir, Port: port}
	pj, _ := json.Marshal(plan)
	hostEnv := []string{"VIGIL_UPGRADE_PLAN=" + string(pj)}
	dockerHost, hasHost := env["DOCKER_HOST"]
	if hasHost && dockerHost != "" {
		hostEnv = append(hostEnv, "DOCKER_HOST="+dockerHost)
	}
	network := "none"
	if strings.HasPrefix(dockerHost, "tcp:") {
		network = s(me.HostConfig["NetworkMode"])
		if network == "" {
			network = "bridge"
		}
	}
	body := map[string]any{
		"Image":      me.Image,
		"Entrypoint": []string{"/usr/bin/tini", "--"},
		"Cmd":        []string{"vigil-agent", "upgrade-helper"},
		"Env":        hostEnv,
		"Labels":     map[string]string{HelperLabel: name, "vigil.upgrade-version": version},
		"HostConfig": map[string]any{"Binds": HelperBinds(me, kind, dataDir), "NetworkMode": network, "RestartPolicy": map[string]string{"Name": "no"}},
	}
	var made struct {
		ID string `json:"Id"`
	}
	if err := d.JSON(ctx, dockerx.Req{Method: "POST", Path: "/containers/create", Query: dockerx.Q("name", helper), Body: body, Kind: "image"}, &made); err != nil {
		return Started{}, err
	}
	if err := d.JSON(ctx, dockerx.Req{Method: "POST", Path: "/containers/" + dockerx.Esc(made.ID) + "/start", Kind: "container"}, nil); err != nil {
		return Started{}, err
	}
	shown := plan
	if len(shown.Container) > 12 {
		shown.Container = shown.Container[:12]
	}
	return Started{Helper: helper, Container: name, Plan: shown}, nil
}

// ResultMark starts the line the helper ends with.
const ResultMark = "VIGIL-UPGRADE-RESULT "

// Result is the helper's outcome.
type Result struct {
	OK         bool   `json:"ok"`
	RolledBack *bool  `json:"rolled_back,omitempty"`
	Why        string `json:"why,omitempty"`
	Version    string `json:"version"`
	At         int64  `json:"at"`
}

// ReadResult is the helper's result in its log, if it got that far.
func ReadResult(log string) *Result {
	lines := strings.Split(log, "\n")
	for i := len(lines) - 1; i >= 0; i-- {
		at := strings.Index(lines[i], ResultMark)
		if at < 0 {
			continue
		}
		var r Result
		if json.Unmarshal([]byte(lines[i][at+len(ResultMark):]), &r) != nil {
			return nil
		}
		return &r
	}
	return nil
}

// Finish is upgrade.finish: the helper's outcome once it has ended (then it is removed).
func Finish(ctx context.Context, d *dockerx.Client, helper string, keep bool) (map[string]any, error) {
	if !strings.HasSuffix(helper, "-upgrade") {
		return nil, errors.New("Name the upgrade helper")
	}
	var st ContainerInspect
	if d.JSON(ctx, dockerx.Req{Path: "/containers/" + dockerx.Esc(helper) + "/json", Kind: "container"}, &st) != nil {
		return map[string]any{"done": true, "found": false}, nil
	}
	if _, ok := labels(st.Config["Labels"])[HelperLabel]; !ok {
		return nil, fmt.Errorf("%s is not an upgrade helper", helper)
	}
	if st.State.Running {
		return map[string]any{"done": false, "found": true}, nil
	}
	log := Logs(ctx, d, helper, 500, false)
	if !keep {
		_ = d.JSON(ctx, dockerx.Req{Method: "DELETE", Path: "/containers/" + dockerx.Esc(helper), Query: dockerx.Q("force", "true"), Kind: "container"}, nil)
	}
	out := map[string]any{"done": true, "found": true, "log": log}
	if r := ReadResult(log); r != nil {
		out["result"] = r
	}
	return out, nil
}

// Logs are a container's last lines as text.
func Logs(ctx context.Context, d *dockerx.Client, id string, tail int, tty bool) string {
	res, err := d.Do(ctx, dockerx.Req{Path: "/containers/" + dockerx.Esc(id) + "/logs", Query: dockerx.Q("stdout", "true", "stderr", "true", "tail", strconv.Itoa(tail), "follow", "false"), Kind: "container"})
	if err != nil {
		return ""
	}
	defer res.Body.Close()
	b, _ := io.ReadAll(io.LimitReader(res.Body, 64*1024*1024))
	lines := dockerx.Demux(b, tty, false)
	texts := make([]string, len(lines))
	for i, l := range lines {
		texts[i] = l.Text
	}
	return strings.Join(texts, "\n")
}
