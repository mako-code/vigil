package agent

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/mako-code/vigil/agent/internal/dockerx"
	"github.com/mako-code/vigil/agent/internal/js"
	"github.com/mako-code/vigil/agent/internal/proc"
	"github.com/mako-code/vigil/agent/internal/rpc"
	"github.com/mako-code/vigil/agent/internal/terminals"
	"github.com/mako-code/vigil/agent/internal/volumes"
)

// ---------------------------------------------------------------- image references (shared/src/image-tags.ts)

var (
	domainRe   = regexp.MustCompile(`^(?:localhost|(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*)(?::\d{1,5})?$`)
	pathPartRe = regexp.MustCompile(`^[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*$`)
	tagRe      = regexp.MustCompile(`^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$`)
	digestRe   = regexp.MustCompile(`^sha256:[0-9a-f]{64}$`)
)

// ImageRef is a reference split as a registry reads it.
type ImageRef struct {
	Domain, Repository, Tag, Digest, Name string
}

// SplitImageRef splits a reference, or false when it is not one Docker accepts.
func SplitImageRef(ref string) (ImageRef, bool) {
	r := strings.TrimSpace(ref)
	if r == "" || len(r) > 512 {
		return ImageRef{}, false
	}
	rest, digest := r, ""
	if at := strings.IndexByte(rest, '@'); at >= 0 {
		digest, rest = rest[at+1:], rest[:at]
		if !digestRe.MatchString(digest) {
			return ImageRef{}, false
		}
	}
	tag := ""
	if colon := strings.LastIndexByte(rest, ':'); colon > strings.LastIndexByte(rest, '/') {
		tag, rest = rest[colon+1:], rest[:colon]
		if !tagRe.MatchString(tag) {
			return ImageRef{}, false
		}
	}
	parts := strings.Split(rest, "/")
	domain := "docker.io"
	if len(parts) > 1 && (strings.ContainsAny(parts[0], ".:") || parts[0] == "localhost") {
		if !domainRe.MatchString(parts[0]) {
			return ImageRef{}, false
		}
		domain = strings.ToLower(parts[0])
		parts = parts[1:]
	}
	if domain == "index.docker.io" || domain == "registry-1.docker.io" {
		domain = "docker.io"
	}
	if len(parts) == 0 || len(strings.Join(parts, "/")) > 255 {
		return ImageRef{}, false
	}
	for _, p := range parts {
		if !pathPartRe.MatchString(p) {
			return ImageRef{}, false
		}
	}
	if domain == "docker.io" && len(parts) == 1 {
		parts = append([]string{"library"}, parts...)
	}
	return ImageRef{Domain: domain, Repository: strings.Join(parts, "/"), Tag: tag, Digest: digest, Name: rest}, true
}

// ValidImageReference is a reference with no digest that is not a flag.
func ValidImageReference(ref string) bool {
	r, ok := SplitImageRef(ref)
	return ok && r.Digest == "" && !strings.HasPrefix(ref, "-")
}

func validSourceImage(s string) bool {
	if imageIDRe.MatchString(s) {
		return true
	}
	_, ok := SplitImageRef(s)
	return ok && !strings.HasPrefix(s, "-")
}

func repoAndTag(target string) (string, string) {
	r, _ := SplitImageRef(target)
	tag := r.Tag
	if tag == "" {
		tag = "latest"
	}
	return r.Name, tag
}

func terminalSpec(name, container, recreate string, cols, rows int) terminals.Spec {
	return terminals.Spec{Name: name, Kind: "server", Command: "docker attach --sig-proxy=false " + container, Recreate: recreate, Cols: cols, Rows: rows}
}

// ---------------------------------------------------------------- the engine

func (a *Agent) checkUpdate(ctx context.Context, image string, registry *dockerx.RegistryAuth, container string) map[string]any {
	// what is asked about is an image reference, never a path of the engine's API (`..`, `?`, `#`)
	if _, ok := SplitImageRef(image); !ok || strings.HasPrefix(image, "-") || image != strings.TrimSpace(image) {
		return map[string]any{"update_available": false, "error": "That is not an image reference"}
	}
	if !strings.ContainsAny(image, ":@") {
		image += ":latest"
	}
	digestsOf := func(ref string) ([]string, bool) {
		var info struct {
			RepoDigests []string `json:"RepoDigests"`
		}
		if a.engine.JSON(ctx, dockerx.Req{Path: "/images/" + dockerx.Esc(ref) + "/json", Kind: "image"}, &info) != nil {
			return nil, false
		}
		var out []string
		for _, x := range info.RepoDigests {
			if parts := strings.SplitN(x, "@", 2); len(parts) == 2 && parts[1] != "" {
				out = append(out, parts[1])
			}
		}
		return out, true
	}
	var localDigests []string
	fromRegistry, byContainer := false, false
	if container != "" {
		if ci, err := a.engine.InspectContainer(ctx, container); err == nil && ci.Image != "" {
			ds, _ := digestsOf(ci.Image)
			if len(ds) > 0 {
				fromRegistry = true
			}
			localDigests = ds
			if strings.HasPrefix(ci.Image, "sha256:") {
				localDigests = append(append([]string{}, ds...), ci.Image)
			}
			byContainer = len(localDigests) > 0
		}
	}
	tagDigests, _ := digestsOf(image)
	if len(tagDigests) > 0 {
		fromRegistry = true
	}
	if !byContainer {
		localDigests = tagDigests
	}
	if !fromRegistry {
		localDigests = nil
	}
	out := map[string]any{"update_available": false}
	if len(localDigests) > 0 {
		out["local"] = localDigests[0]
	}
	var res struct {
		Descriptor struct {
			Digest string `json:"digest"`
		} `json:"Descriptor"`
	}
	err := a.engine.JSON(ctx, dockerx.Req{Path: "/distribution/" + refPath(image) + "/json", Auth: dockerx.AuthOf(registry), Kind: "image"}, &res)
	if err != nil {
		out["error"] = dockerx.Words(err)
		return out
	}
	remote := res.Descriptor.Digest
	if remote != "" {
		out["remote"] = remote
	}
	has := false
	for _, d := range localDigests {
		if d == remote {
			has = true
		}
	}
	out["update_available"] = remote != "" && len(localDigests) > 0 && !has
	return out
}

// refPath is an image reference as a path of the engine's API: each part escaped, its slashes kept.
func refPath(ref string) string {
	parts := strings.Split(ref, "/")
	for i, p := range parts {
		parts[i] = dockerx.Esc(p)
	}
	return strings.Join(parts, "/")
}

// inVolume runs a script that reads a named volume: no network, the volume mounted read-only, and one capability, to read
// past the modes of its files (a database keeps its folder to itself, and whoever may browse here may read it).
func (a *Agent) inVolume(ctx context.Context, volume, script string, args []string) ([]byte, error) {
	if !plainName.MatchString(volume) {
		return nil, fmt.Errorf("%s is not a volume name", volume)
	}
	if _, err := a.engine.Raw(ctx, "/volumes/"+dockerx.Esc(volume), "volume"); err != nil {
		return nil, dockerx.Err(err)
	}
	if err := a.engine.EnsureImage(ctx, a.Config.HelperImage); err != nil {
		return nil, err
	}
	// named, so that a call that ends (a timeout) takes its container with it: the docker client alone would leave it
	name := "vigil-read-" + randHex(6)
	stop := context.AfterFunc(ctx, func() { _ = proc.Run("docker", []string{"rm", "-f", name}, proc.Options{Stage: "Cancel"}) })
	defer stop()
	full := append([]string{"run", "--rm", "--name", name, "--network", "none", "--log-driver", "none", "--cap-drop", "ALL", "--cap-add", "DAC_READ_SEARCH", "--security-opt", "no-new-privileges", "--read-only",
		"--mount", "type=volume,src=" + volume + ",dst=/v,readonly", a.Config.HelperImage, "sh", "-c", script, "sh"}, args...)
	var out bytes.Buffer
	l := proc.Run("docker", full, proc.Options{Stage: "Read", Ctx: ctx, MaxOutput: 4096, Stdout: &out})
	if !l.Success {
		msg := strings.TrimSpace(l.Stderr)
		if msg == "" {
			msg = "The volume could not be read"
		}
		return nil, errors.New(msg)
	}
	return out.Bytes(), nil
}

func relPath(p string) (string, error) {
	rel := strings.TrimLeft(p, "/")
	for _, x := range strings.Split(rel, "/") {
		if x == ".." {
			return "", errors.New("Paths may not leave the volume")
		}
	}
	return rel, nil
}

// inside is where a path is once its links are followed, refused when that is outside the volume.
const inside = `p=$(readlink -f -- "/v/$1") || p=; case "$p" in /v|/v/*) ;; *) p=;; esac; `

// browseScript lists a folder: a line for each entry (its mode in hex, size, time and name), then one for each link to a
// folder. stat is handed as many names at once as fit: twice a process for each file took minutes for a folder of many.
const browseScript = inside + `[ -n "$p" ] && [ -d "$p" ] && cd "$p" || { echo __NOPE__; exit 0; }
find . -mindepth 1 -maxdepth 1 -exec stat -c '%f|%s|%Y|%n' {} +; echo __LINKS__
find . -mindepth 1 -maxdepth 1 -type l -exec sh -c 'for f do [ -d "$f" ] && printf "%s\n" "$f"; done; :' sh {} +`

var browseLine = regexp.MustCompile(`^([0-9a-f]+)\|(\d+)\|(-?\d+)\|\./(.*)$`)

type browsed struct {
	Name  string  `json:"name"`
	Dir   bool    `json:"dir"`
	Size  float64 `json:"size"`
	MTime float64 `json:"mtime"`
}

func (a *Agent) browse(ctx context.Context, name, path string) (any, error) {
	rel, err := relPath(path)
	if err != nil {
		return nil, err
	}
	out, err := a.inVolume(ctx, name, browseScript, []string{rel})
	if err != nil {
		return nil, err
	}
	if bytes.HasPrefix(out, []byte("__NOPE__")) {
		return nil, &rpc.Error{Message: "There is no folder " + path + " in " + name, Code: "not_found"}
	}
	listed, links, _ := strings.Cut("\n"+string(out), "\n__LINKS__\n")
	folders := map[string]bool{}
	for _, l := range strings.Split(links, "\n") {
		folders[strings.TrimPrefix(l, "./")] = true
	}
	entries := []browsed{}
	for _, l := range strings.Split(strings.Trim(listed, "\n"), "\n") {
		m := browseLine.FindStringSubmatch(l)
		if m == nil {
			// the rest of a name with a line break in it
			if n := len(entries); n > 0 {
				entries[n-1].Name += "\n" + l
			}
			continue
		}
		mode, _ := strconv.ParseUint(m[1], 16, 32)
		size, _ := strconv.ParseFloat(m[2], 64)
		mt, _ := strconv.ParseFloat(m[3], 64)
		entries = append(entries, browsed{Name: m[4], Dir: mode&0xf000 == 0x4000 || folders[m[4]], Size: size, MTime: mt * 1000})
	}
	sort.SliceStable(entries, func(i, j int) bool {
		if entries[i].Dir != entries[j].Dir {
			return entries[i].Dir
		}
		return dockerx.LocaleLess(entries[i].Name, entries[j].Name)
	})
	if len(entries) > volumes.FolderMax {
		return map[string]any{"entries": entries[:volumes.FolderMax], "total": len(entries)}, nil
	}
	return map[string]any{"entries": entries}, nil
}

func (a *Agent) readVolumeFile(ctx context.Context, name, path string) (any, error) {
	rel, err := relPath(path)
	if err != nil || rel == "" {
		return nil, errors.New("Paths may not leave the volume")
	}
	const max = 256 * 1024
	out, err := a.inVolume(ctx, name, inside+fmt.Sprintf(`if [ -z "$p" ] || [ ! -e "$p" ]; then [ -L "/v/$1" ] && echo notfile || echo none; exit 0; fi; [ -f "$p" ] || { echo notfile; exit 0; }; echo ok; head -c %d "$p"`, max+1), []string{rel})
	if err != nil {
		return nil, err
	}
	head, body, _ := bytes.Cut(out, []byte("\n"))
	switch string(head) {
	case "none":
		return nil, &rpc.Error{Message: "There is no file " + path + " in " + name + ": it was moved or deleted", Code: "not_found"}
	case "notfile":
		return nil, fmt.Errorf("%s in %s is not a file", path, name)
	}
	truncated := len(body) > max
	if truncated {
		body = body[:max]
		for i := 0; i < 3 && len(body) > 0; i++ {
			if r, size := utf8.DecodeLastRune(body); r != utf8.RuneError || size != 1 {
				break
			}
			body = body[:len(body)-1]
		}
	}
	// what is no UTF-8 is shown with U+FFFD in its place, and saving that would damage the file: said, so nobody edits it
	return map[string]any{"contents": js.ValidUTF8(body), "truncated": truncated, "utf8": utf8.Valid(body)}, nil
}

// composeLogs is the last lines of each container of a compose project, read from the engine: the text of `compose logs`
// cannot be read back exactly (a long line comes in pieces there, each with a time of its own).
func (a *Agent) composeLogs(ctx context.Context, project string, services []string, tail int, stamps bool) ([]dockerx.LogLine, error) {
	const label = "com.docker.compose."
	cs, err := a.engine.List(ctx, true, map[string][]string{"label": {label + "project=" + project}})
	if err != nil {
		return nil, err
	}
	lines := []dockerx.LogLine{}
	for _, c := range cs {
		service := c.Labels[label+"service"]
		if strings.EqualFold(c.Labels[label+"oneoff"], "true") || (len(services) > 0 && !slices.Contains(services, service)) {
			continue
		}
		got, err := a.engine.ContainerLogs(ctx, c.ID, tail, true, 0)
		if err != nil {
			if dockerx.IsNotFound(err) {
				continue
			}
			got = []dockerx.LogLine{{Stream: "stderr", Text: dockerx.Words(err)}}
		}
		source := c.Name()
		if short := service + "-" + c.Labels[label+"container-number"]; source == project+"-"+short {
			source = short
		}
		for _, l := range got {
			l.Source = source
			lines = append(lines, l)
		}
	}
	at := func(l dockerx.LogLine) int64 {
		if l.TS == nil {
			return 0
		}
		return *l.TS
	}
	sort.SliceStable(lines, func(i, j int) bool { return at(lines[i]) < at(lines[j]) })
	if !stamps {
		for i := range lines {
			lines[i].TS = nil
		}
	}
	return lines, nil
}

var psArgs = []string{"-eo pid,user,pcpu,rss,etime,args", "-o pid,user,rss,etime,args", ""}
var notRunningRe = regexp.MustCompile(`(?i)is not running|No such container`)

func (a *Agent) top(ctx context.Context, name string) (any, error) {
	if !containerName.MatchString(name) {
		return nil, errors.New("That is not a container name")
	}
	var last error
	for _, ps := range psArgs {
		q := dockerx.Q()
		if ps != "" {
			q.Set("ps_args", ps)
		}
		var r struct {
			Titles    []string   `json:"Titles"`
			Processes [][]string `json:"Processes"`
		}
		err := a.engine.JSON(ctx, dockerx.Req{Path: "/containers/" + dockerx.Esc(name) + "/top", Query: q, Kind: "container"}, &r)
		if err == nil {
			titles := r.Titles
			if titles == nil {
				titles = []string{}
			}
			procs := [][]string{}
			for i, row := range r.Processes {
				if i >= 2000 {
					break
				}
				cells := make([]string, len(row))
				for j, x := range row {
					if len(x) > 2000 {
						x = x[:2000]
					}
					cells[j] = x
				}
				procs = append(procs, cells)
			}
			return map[string]any{"titles": titles, "processes": procs}, nil
		}
		last = err
		if notRunningRe.MatchString(dockerx.Words(err)) {
			break
		}
	}
	if last == nil {
		return nil, errors.New("docker top failed")
	}
	return nil, errors.New(dockerx.Words(last))
}

// ComposeProject is a ComposeProjectDetail.
type ComposeProject struct {
	Name           string   `json:"name"`
	Status         string   `json:"status"`
	ComposeFiles   []string `json:"compose_files"`
	WorkingDir     string   `json:"working_dir,omitempty"`
	ConfigFiles    []string `json:"config_files,omitempty"`
	EnvFiles       []string `json:"env_files,omitempty"`
	Containers     int      `json:"containers,omitempty"`
	Running        int      `json:"running,omitempty"`
	LabelsFromImge bool     `json:"labels_from_image,omitempty"`
}

func splitList(s string) []string {
	var out []string
	for _, x := range strings.Split(s, ",") {
		if x = strings.TrimSpace(x); x != "" {
			out = append(out, x)
		}
	}
	return out
}

func (a *Agent) composeProjects(ctx context.Context) ([]ComposeProject, error) {
	by := map[string]*ComposeProject{}
	var order []string
	if out, err := proc.Docker(ctx, "compose", "ls", "--all", "--format", "json"); err == nil {
		var listed []struct {
			Name        string `json:"Name"`
			Status      string `json:"Status"`
			ConfigFiles string `json:"ConfigFiles"`
		}
		if json.Unmarshal([]byte(out), &listed) == nil {
			for _, p := range listed {
				files := splitList(p.ConfigFiles)
				if files == nil {
					files = []string{}
				}
				by[p.Name] = &ComposeProject{Name: p.Name, Status: p.Status, ComposeFiles: files}
				order = append(order, p.Name)
			}
		}
	}
	cs, err := a.engine.List(ctx, true, nil)
	if err != nil {
		return nil, err
	}
	imageLabels := map[string]map[string]string{}
	labelsOf := func(id string) map[string]string {
		if id == "" {
			return map[string]string{}
		}
		if l, ok := imageLabels[id]; ok {
			return l
		}
		var img struct {
			Config struct {
				Labels map[string]string `json:"Labels"`
			} `json:"Config"`
		}
		_ = a.engine.JSON(ctx, dockerx.Req{Path: "/images/" + dockerx.Esc(id) + "/json", Kind: "image"}, &img)
		l := img.Config.Labels
		if l == nil {
			l = map[string]string{}
		}
		imageLabels[id] = l
		return l
	}
	pathKeys := []string{"com.docker.compose.project.working_dir", "com.docker.compose.project.config_files", "com.docker.compose.project.environment_file"}
	for _, c := range cs {
		l := c.Labels
		name := l["com.docker.compose.project"]
		if name == "" {
			continue
		}
		p := by[name]
		if p == nil {
			p = &ComposeProject{Name: name, ComposeFiles: []string{}}
			by[name] = p
			order = append(order, name)
		}
		fromImage := labelsOf(c.ImageID)
		for _, k := range pathKeys {
			if v, ok := fromImage[k]; ok {
				if lv, ok2 := l[k]; ok2 && v == lv {
					p.LabelsFromImge = true
				}
			}
		}
		p.Containers++
		if c.State == "running" {
			p.Running++
		}
		if p.WorkingDir == "" {
			p.WorkingDir = l["com.docker.compose.project.working_dir"]
		}
		if files := splitList(l["com.docker.compose.project.config_files"]); len(files) > 0 && len(p.ConfigFiles) == 0 {
			p.ConfigFiles = files
		}
		if envs := splitList(l["com.docker.compose.project.environment_file"]); len(envs) > 0 && len(p.EnvFiles) == 0 {
			p.EnvFiles = envs
		}
	}
	out := make([]ComposeProject, 0, len(order))
	for _, n := range order {
		p := by[n]
		if len(p.ConfigFiles) == 0 && len(p.ComposeFiles) > 0 {
			p.ConfigFiles = p.ComposeFiles
		}
		if p.Status == "" && p.Containers > 0 {
			if p.Running > 0 {
				p.Status = fmt.Sprintf("running(%d)", p.Running)
			} else {
				p.Status = fmt.Sprintf("exited(%d)", p.Containers)
			}
		}
		out = append(out, *p)
	}
	sort.SliceStable(out, func(i, j int) bool { return dockerx.LocaleLess(out[i].Name, out[j].Name) })
	return out, nil
}

// DetectEngine says whether the engine behind the socket is Podman (its Docker API answers like Docker's).
func DetectEngine(info, version map[string]any) string {
	podman := regexp.MustCompile(`(?i)podman`)
	comps, _ := version["Components"].([]any)
	for _, c := range comps {
		if n, _ := c.(map[string]any)["Name"].(string); podman.MatchString(n) {
			return "podman"
		}
	}
	if pl, ok := version["Platform"].(map[string]any); ok {
		if n, _ := pl["Name"].(string); podman.MatchString(n) {
			return "podman"
		}
	}
	host, _ := info["host"].(map[string]any)
	plugins, _ := info["plugins"].(map[string]any)
	if (host != nil && truthy(host["remoteSocket"])) || truthy(info["registries"]) || (plugins != nil && truthy(plugins["log"])) {
		return "podman"
	}
	if truthy(info["ServerVersion"]) || truthy(version["Version"]) {
		return "docker"
	}
	return "unknown"
}

func truthy(v any) bool {
	switch x := v.(type) {
	case nil:
		return false
	case bool:
		return x
	case string:
		return x != ""
	case float64:
		return x != 0
	}
	return true
}

var userInfo = regexp.MustCompile(`//[^/@]*@`)

func engineHost() string {
	h := os.Getenv("DOCKER_HOST")
	if h == "" {
		h = "unix:///var/run/docker.sock"
	}
	u, err := url.Parse(h)
	if err == nil && u.Scheme != "" {
		if u.Scheme == "unix" || u.Scheme == "npipe" {
			return u.Scheme + "://" + u.Path
		}
		host := u.Scheme + "://" + u.Hostname()
		if u.Port() != "" {
			host += ":" + u.Port()
		}
		return host
	}
	h = userInfo.ReplaceAllString(h, "//")
	if i := strings.IndexAny(h, "?#"); i >= 0 {
		h = h[:i]
	}
	return h
}

func (a *Agent) diagnostics(ctx context.Context) map[string]any {
	t0 := time.Now()
	out := map[string]any{"engine": "unknown", "agent_version": a.Config.Version, "local_secrets": len(a.Config.Secrets)}
	if !a.Config.Docker {
		out["engine"], out["socket"] = "none", map[string]any{"host": "", "reachable": false}
		return out
	}
	host := engineHost()
	res, err := a.engine.Do(ctx, dockerx.Req{Path: "/_ping"})
	if err != nil {
		out["socket"] = map[string]any{"host": host, "reachable": false, "error": err.Error()}
		return out
	}
	res.Body.Close()
	out["socket"] = map[string]any{"host": host, "reachable": true, "ms": time.Since(t0).Milliseconds()}
	var info, version map[string]any
	_ = a.engine.JSON(ctx, dockerx.Req{Path: "/info"}, &info)
	_ = a.engine.JSON(ctx, dockerx.Req{Path: "/version"}, &version)
	if info == nil {
		info = map[string]any{}
	}
	if version == nil {
		version = map[string]any{}
	}
	out["engine"] = DetectEngine(info, version)
	set := func(k string, v any) {
		if s, ok := v.(string); ok && s != "" {
			out[k] = s
		}
	}
	if sv, _ := info["ServerVersion"].(string); sv != "" {
		out["engine_version"] = sv
	} else {
		set("engine_version", version["Version"])
	}
	set("api_version", version["ApiVersion"])
	set("os", info["OperatingSystem"])
	set("kernel", info["KernelVersion"])
	set("arch", info["Architecture"])
	set("storage_driver", info["Driver"])
	set("cgroup_driver", info["CgroupDriver"])
	if cv := info["CgroupVersion"]; truthy(cv) {
		out["cgroup_version"] = fmt.Sprint(cv)
	}
	if so, ok := info["SecurityOptions"].([]any); ok {
		opts := []string{}
		rootless := false
		for _, x := range so {
			s, _ := x.(string)
			s = strings.SplitN(strings.TrimPrefix(s, "name="), ",", 2)[0]
			opts = append(opts, s)
			if s == "rootless" {
				rootless = true
			}
		}
		out["security_options"] = opts
		if rootless {
			out["rootless"] = true
		}
	}
	if sw, ok := info["Swarm"].(map[string]any); ok {
		set("swarm", sw["LocalNodeState"])
	}
	if w, ok := info["Warnings"].([]any); ok && len(w) > 0 {
		if len(w) > 20 {
			w = w[:20]
		}
		out["warnings"] = w
	}
	if v, err := proc.Docker(ctx, "compose", "version", "--short"); err == nil {
		if s := strings.TrimSpace(v); s != "" {
			out["compose_version"] = s
		}
	} else {
		e := strings.SplitN(err.Error(), "\n", 2)[0]
		if len(e) > 300 {
			e = e[:300]
		}
		out["compose_error"] = e
	}
	return out
}
