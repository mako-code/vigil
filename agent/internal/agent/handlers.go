package agent

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"

	"github.com/mako-code/vigil/agent/internal/compose"
	"github.com/mako-code/vigil/agent/internal/dockerx"
	"github.com/mako-code/vigil/agent/internal/git"
	"github.com/mako-code/vigil/agent/internal/js"
	"github.com/mako-code/vigil/agent/internal/paths"
	"github.com/mako-code/vigil/agent/internal/proc"
	"github.com/mako-code/vigil/agent/internal/rpc"
	"github.com/mako-code/vigil/agent/internal/safe"
	"github.com/mako-code/vigil/agent/internal/terminals"
)

// LogsAnswer is what a tail of log lines weighs at most in one answer (Core takes 32 MiB for these).
const LogsAnswer = 24 * 1024 * 1024

// RunAnswer is what a run's logs weigh at most in one answer.
const RunAnswer = 24 * 1024 * 1024

func emitter(c *rpc.Call) proc.Emit { return func(d any) { _ = c.Emit(d) } }

// FitFrame is the newest lines that fit one answer: the cap is on the lines' JSON bytes. A newest line
// too long for the cap alone keeps its end.
func FitFrame(lines []dockerx.LogLine, maxBytes int) []dockerx.LogLine {
	size := 0
	i := len(lines)
	for i > 0 {
		b, _ := js.Marshal(lines[i-1])
		size += len(b) + 1
		if size > maxBytes {
			break
		}
		i--
	}
	if i == len(lines) && len(lines) > 0 {
		last := lines[len(lines)-1]
		t := last.Text
		for t != "" {
			x := last
			x.Text = t
			b, _ := js.Marshal(x)
			if len(b) <= maxBytes {
				break
			}
			r := []rune(t)
			t = string(r[(len(r)+1)/2:])
		}
		last.Text = "…" + t
		return []dockerx.LogLine{last}
	}
	return lines[i:]
}

// fitLogs keeps a run's answer under what Core takes: an answer over max keeps the end of each step's
// output (halved until it fits) and says so. The logs were streamed as they came.
func fitLogs(r any) any {
	b, err := js.Marshal(r)
	if err != nil || len(b) < RunAnswer/8 {
		return r
	}
	var v any
	dec := json.NewDecoder(strings.NewReader(string(b)))
	dec.UseNumber()
	if dec.Decode(&v) != nil {
		return r
	}
	var logs []any
	obj, isObj := v.(map[string]any)
	if arr, ok := v.([]any); ok {
		logs = arr
	} else if isObj {
		logs, _ = obj["logs"].([]any)
	}
	if logs == nil {
		return r
	}
	for _, l := range logs {
		if _, ok := l.(map[string]any); !ok {
			return r
		}
	}
	raw := 0
	for _, l := range logs {
		m := l.(map[string]any)
		for _, k := range []string{"stdout", "stderr"} {
			if s, ok := m[k].(string); ok {
				raw += js.Len(s)
			}
		}
	}
	if raw < RunAnswer/8 {
		return r
	}
	keep := 4 * 1024 * 1024
	out := logs
	cut := func(t any) any {
		s, ok := t.(string)
		if !ok || js.Len(s) <= keep {
			return t
		}
		u := []rune(s)
		return "… (the start of this output is not kept: the run printed more than one answer holds)\n" + string(u[max(0, len(u)-keep):])
	}
	for {
		bs, _ := js.Marshal(out)
		if len(bs) <= RunAnswer || keep <= 1024 {
			break
		}
		keep /= 2
		next := make([]any, len(logs))
		for i, l := range logs {
			m := map[string]any{}
			for k, x := range l.(map[string]any) {
				m[k] = x
			}
			m["stdout"], m["stderr"] = cut(m["stdout"]), cut(m["stderr"])
			next[i] = m
		}
		out = next
	}
	if isObj {
		obj["logs"] = out
		return obj
	}
	return out
}

func raw(ctx context.Context, d *dockerx.Client, path, kind string) (any, error) {
	r, err := d.Raw(ctx, path, kind)
	if err != nil {
		return nil, dockerx.Err(err)
	}
	return r, nil
}

func logOf(stage, command string, t0 int64, err error, harmless bool, okText string) proc.Log {
	l := proc.Log{Stage: stage, Command: command, StartTS: t0, EndTS: proc.Now()}
	if err == nil {
		l.Stdout, l.Success = okText, true
		return l
	}
	msg := dockerx.Words(err)
	if harmless {
		l.Stdout, l.Success = msg, true
	} else {
		l.Stderr = msg
	}
	return l
}

var actionStage = map[string]string{"start": "Start", "stop": "Stop", "restart": "Restart", "pause": "Pause", "unpause": "Unpause", "kill": "Kill", "remove": "Destroy"}
var alreadyStarted = regexp.MustCompile(`already started`)
var notRunning = regexp.MustCompile(`not running|already stopped`)

// containerAction is docker.container.action.
func (a *Agent) containerAction(ctx context.Context, name, action, signal string, t *float64) proc.Log {
	stage := actionStage[action]
	t0 := proc.Now()
	path := "/containers/" + dockerx.Esc(name)
	q := dockerx.Q()
	method := "POST"
	switch action {
	case "start":
		path += "/start"
	case "stop":
		path += "/stop"
		if t != nil {
			q.Set("t", js.NumberString(*t))
		}
		if signal != "" {
			q.Set("signal", signal)
		}
	case "restart":
		path += "/restart"
		if t != nil {
			q.Set("t", js.NumberString(*t))
		}
	case "pause", "unpause":
		path += "/" + action
	case "kill":
		path += "/kill"
		if signal == "" {
			signal = "SIGKILL"
		}
		q.Set("signal", signal)
	case "remove":
		method = "DELETE"
		q.Set("force", "true")
		q.Set("v", "false")
	default:
		return proc.Note(action, "Not an action: "+action, false)
	}
	kind := "container"
	if action == "start" {
		kind = "container already started"
	} else if action == "stop" {
		kind = "container already stopped"
	}
	err := a.engine.JSON(ctx, dockerx.Req{Method: method, Path: path, Query: q, Kind: kind}, nil)
	if err != nil && dockerx.Status(err) == 304 {
		err = &dockerx.EngineError{Status: 304, What: kind, Message: ""}
	}
	harmless := false
	if err != nil {
		msg := dockerx.Words(err)
		if dockerx.Status(err) == 304 {
			msg = err.Error()
		}
		harmless = (action == "start" && alreadyStarted.MatchString(msg)) || (action == "stop" && notRunning.MatchString(msg))
		if harmless {
			err = errors.New(msg)
		}
	}
	return logOf(stage+" container", "docker "+action+" "+name, t0, err, harmless, stage+": "+name)
}

type namesParams struct {
	Action string   `json:"action"`
	Names  []string `json:"names"`
}

func (a *Agent) containersAction(ctx context.Context, p namesParams) ([]proc.Log, error) {
	all, err := a.engine.Containers(ctx, true)
	if err != nil {
		return nil, err
	}
	want := map[string]bool{}
	for _, n := range p.Names {
		want[n] = true
	}
	var todo []string
	self := ""
	for _, x := range all {
		if len(p.Names) > 0 && !want[x.Name] {
			continue
		}
		ok := false
		switch p.Action {
		case "start":
			ok = x.State == "exited" || x.State == "created"
		case "unpause":
			ok = x.State == "paused"
		case "stop":
			// one that restarts again and again is between two starts, and a paused one is still there
			ok = x.State == "running" || x.State == "restarting" || x.State == "paused"
		case "restart":
			ok = x.State == "running" || x.State == "restarting"
		default:
			ok = x.State == "running"
		}
		switch {
		case ok && x.Self:
			self = x.Name
		case ok:
			todo = append(todo, x.Name)
		}
	}
	// a few at a time: one after the other, a host full of containers that each take their ten seconds to stop takes longer
	// than anybody waits
	logs := make([]proc.Log, len(todo))
	var wg sync.WaitGroup
	free := make(chan struct{}, 8)
	for i, name := range todo {
		wg.Add(1)
		free <- struct{}{}
		safe.Go(func() {
			defer func() { <-free; wg.Done() }()
			logs[i] = proc.Note(p.Action+" "+name, "It did not finish", false)
			logs[i] = a.containerAction(ctx, name, p.Action, "", nil)
		})
	}
	wg.Wait()
	if self != "" {
		logs = append(logs, proc.Note("Left alone", self+" is Vigil's own container: an action on every container never touches it.", true))
	}
	if len(logs) == 0 {
		logs = append(logs, proc.Note(p.Action+" all", "Nothing to do: no container is in a state this applies to.", true))
	}
	return logs, nil
}

func cliRun(ctx context.Context, stage string, args []string, emit proc.Emit) proc.Log {
	return proc.Run("docker", args, proc.Options{Stage: stage, Emit: emit, Ctx: ctx})
}

func fileError(err error) string {
	var pe *os.PathError
	if errors.As(err, &pe) {
		switch {
		case errors.Is(err, os.ErrNotExist):
			return "ENOENT: no such file or directory, open '" + pe.Path + "'"
		case errors.Is(err, os.ErrPermission):
			return "EACCES: permission denied, open '" + pe.Path + "'"
		}
		if strings.Contains(pe.Err.Error(), "is a directory") {
			return "EISDIR: illegal operation on a directory, read"
		}
	}
	return err.Error()
}

type fileContents struct {
	Path     string `json:"path"`
	Contents string `json:"contents"`
}

func readFiles(dir string, list []string, required map[string]bool) ([]fileContents, []fileContents) {
	files, errs := []fileContents{}, []fileContents{}
	for _, p := range list {
		full, err := paths.Inside(dir, p)
		var b []byte
		if err == nil {
			b, err = os.ReadFile(full)
		}
		if err != nil {
			if required != nil && !required[p] {
				continue
			}
			msg := err.Error()
			var pe *os.PathError
			if errors.As(err, &pe) {
				msg = fileError(err)
				if required != nil && errors.Is(err, os.ErrNotExist) {
					msg = "File not found"
				}
			}
			errs = append(errs, fileContents{p, msg})
			continue
		}
		files = append(files, fileContents{p, js.ValidUTF8(b)})
	}
	return files, errs
}

func randHex(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

var notNameChar = regexp.MustCompile(`[^a-zA-Z0-9_.-]`)

func (a *Agent) baseHandlers() rpc.Handlers {
	c := a.Config
	g := a.Guard
	host := compose.Host{Guard: g, PullPolicy: c.PullPolicy, Docker: c.Docker, Scanner: c.ScannerImage}
	h := rpc.Handlers{
		"docker.container.inspect": func(call *rpc.Call) (any, error) {
			p, err := params[struct{ Name string }](call)
			if err != nil {
				return nil, err
			}
			return raw(call.Ctx, a.engine, "/containers/"+dockerx.Esc(p.Name)+"/json", "container")
		},
		"docker.container.logs": func(call *rpc.Call) (any, error) {
			p, err := params[struct {
				Name       string  `json:"name"`
				Tail       float64 `json:"tail"`
				Timestamps *bool   `json:"timestamps"`
				Since      float64 `json:"since"`
			}](call)
			if err != nil {
				return nil, err
			}
			lines, err := a.engine.ContainerLogs(call.Ctx, p.Name, int(p.Tail), p.Timestamps == nil || *p.Timestamps, int64(p.Since))
			if err != nil {
				return nil, dockerx.Err(err)
			}
			return FitFrame(lines, LogsAnswer), nil
		},
		"docker.container.logs.follow": func(call *rpc.Call) (any, error) {
			p, err := params[struct {
				Name       string  `json:"name"`
				Tail       float64 `json:"tail"`
				Timestamps *bool   `json:"timestamps"`
			}](call)
			if err != nil {
				return nil, err
			}
			info, err := a.engine.InspectContainer(call.Ctx, p.Name)
			if err != nil {
				return nil, dockerx.Err(err)
			}
			q := map[string][]string{}
			for k, v := range dockerx.LogsQuery(int(p.Tail), p.Timestamps == nil || *p.Timestamps, true, 0) {
				q[k] = []string{v}
			}
			res, err := a.engine.Do(call.Ctx, dockerx.Req{Path: "/containers/" + dockerx.Esc(p.Name) + "/logs", Query: q, Kind: "container"})
			if err != nil {
				return nil, dockerx.Err(err)
			}
			dockerx.Follow(call.Ctx, res.Body, info.Config.Tty, p.Timestamps == nil || *p.Timestamps, func(d any) { _ = call.Emit(d) })
			return map[string]bool{"ok": true}, nil
		},
		"docker.container.stats": func(call *rpc.Call) (any, error) {
			p, err := params[struct{ Names []string }](call)
			if err != nil {
				return nil, err
			}
			return a.engine.ContainerStats(call.Ctx, p.Names)
		},
		"docker.container.action": func(call *rpc.Call) (any, error) {
			p, err := params[struct {
				Name   string   `json:"name"`
				Action string   `json:"action"`
				Signal string   `json:"signal"`
				Time   *float64 `json:"time"`
			}](call)
			if err != nil {
				return nil, err
			}
			return a.containerAction(call.Ctx, p.Name, p.Action, p.Signal, p.Time), nil
		},
		"docker.containers.action": func(call *rpc.Call) (any, error) {
			p, err := params[namesParams](call)
			if err != nil {
				return nil, err
			}
			return a.containersAction(call.Ctx, p)
		},
		"docker.images": func(call *rpc.Call) (any, error) { return a.engine.Images(call.Ctx) },
		"docker.image.inspect": func(call *rpc.Call) (any, error) {
			p, err := params[struct{ Name string }](call)
			if err != nil {
				return nil, err
			}
			return raw(call.Ctx, a.engine, "/images/"+dockerx.Esc(p.Name)+"/json", "image")
		},
		"docker.image.history": func(call *rpc.Call) (any, error) {
			p, err := params[struct{ Name string }](call)
			if err != nil {
				return nil, err
			}
			var hist []struct {
				ID        string   `json:"Id"`
				Created   int64    `json:"Created"`
				CreatedBy string   `json:"CreatedBy"`
				Tags      []string `json:"Tags"`
				Size      int64    `json:"Size"`
				Comment   string   `json:"Comment"`
			}
			if err := a.engine.JSON(call.Ctx, dockerx.Req{Path: "/images/" + dockerx.Esc(p.Name) + "/history", Kind: "image"}, &hist); err != nil {
				return nil, dockerx.Err(err)
			}
			out := make([]map[string]any, 0, len(hist))
			for _, x := range hist {
				tags := x.Tags
				if tags == nil {
					tags = []string{}
				}
				out = append(out, map[string]any{"id": x.ID, "created": x.Created * 1000, "created_by": x.CreatedBy, "tags": tags, "size": x.Size, "comment": x.Comment})
			}
			return out, nil
		},
		"docker.image.remove": func(call *rpc.Call) (any, error) {
			p, err := params[struct {
				Name  string `json:"name"`
				Force bool   `json:"force"`
			}](call)
			if err != nil {
				return nil, err
			}
			t0 := proc.Now()
			var r any
			err = a.engine.JSON(call.Ctx, dockerx.Req{Method: "DELETE", Path: "/images/" + dockerx.Esc(p.Name), Query: dockerx.Q("force", dockerx.Bool(p.Force)), Kind: "image"}, &r)
			out := ""
			if err == nil {
				b, _ := json.MarshalIndent(r, "", " ")
				out = string(b)
			}
			return logOf("Delete image", "docker image rm "+p.Name, t0, err, false, out), nil
		},
		"docker.image.pull": func(call *rpc.Call) (any, error) {
			p, err := params[struct {
				Image    string                `json:"image"`
				Registry *dockerx.RegistryAuth `json:"registry"`
				Auto     bool                  `json:"auto"`
			}](call)
			if err != nil {
				return nil, err
			}
			t0 := proc.Now()
			command := "docker pull " + p.Image
			if p.Auto && c.PullPolicy == "missing" && a.engine.HasImage(call.Ctx, p.Image) {
				return proc.Log{Stage: "Pull image", Command: command, Stdout: p.Image + " is on this server; not pulled (VIGIL_PULL_POLICY=missing).\n", Success: true, StartTS: t0, EndTS: proc.Now()}, nil
			}
			var out strings.Builder
			err = a.engine.Pull(call.Ctx, p.Image, dockerx.AuthOf(p.Registry), func(l string) {
				out.WriteString(l)
				_ = call.Emit(proc.OutEvent(l))
			})
			l := proc.Log{Stage: "Pull image", Command: command, Stdout: out.String(), Success: err == nil, StartTS: t0, EndTS: proc.Now()}
			if err != nil {
				l.Stderr = err.Error()
			}
			return l, nil
		},
		"docker.networks": func(call *rpc.Call) (any, error) { return a.engine.Networks(call.Ctx) },
		"docker.network.inspect": func(call *rpc.Call) (any, error) {
			p, err := params[struct{ Name string }](call)
			if err != nil {
				return nil, err
			}
			return raw(call.Ctx, a.engine, "/networks/"+dockerx.Esc(p.Name), "network")
		},
		"docker.network.create": func(call *rpc.Call) (any, error) {
			p, err := params[struct {
				Name       string `json:"name"`
				Driver     string `json:"driver"`
				Subnet     string `json:"subnet"`
				Attachable bool   `json:"attachable"`
				Internal   bool   `json:"internal"`
			}](call)
			if err != nil {
				return nil, err
			}
			args := []string{"network", "create"}
			if p.Driver != "" {
				args = append(args, "--driver", p.Driver)
			}
			if p.Subnet != "" {
				args = append(args, "--subnet", p.Subnet)
			}
			if p.Attachable {
				args = append(args, "--attachable")
			}
			if p.Internal {
				args = append(args, "--internal")
			}
			name, err := compose.NameArg(p.Name, "a network name")
			if err != nil {
				return nil, err
			}
			return cliRun(call.Ctx, "Create network", append(args, name), emitter(call)), nil
		},
		"docker.network.remove": func(call *rpc.Call) (any, error) {
			p, err := params[struct{ Name string }](call)
			if err != nil {
				return nil, err
			}
			name, err := compose.NameArg(p.Name, "a network name")
			if err != nil {
				return nil, err
			}
			return cliRun(call.Ctx, "Delete network", []string{"network", "rm", name}, emitter(call)), nil
		},
		"docker.volumes": func(call *rpc.Call) (any, error) {
			p, err := params[struct{ Sizes bool }](call)
			if err != nil {
				return nil, err
			}
			return a.engine.Volumes(call.Ctx, p.Sizes)
		},
		"docker.volume.inspect": func(call *rpc.Call) (any, error) {
			p, err := params[struct{ Name string }](call)
			if err != nil {
				return nil, err
			}
			return raw(call.Ctx, a.engine, "/volumes/"+dockerx.Esc(p.Name), "volume")
		},
		"docker.volume.create": func(call *rpc.Call) (any, error) {
			p, err := params[struct {
				Name   string            `json:"name"`
				Driver string            `json:"driver"`
				Labels map[string]string `json:"labels"`
			}](call)
			if err != nil {
				return nil, err
			}
			args := []string{"volume", "create"}
			if p.Driver != "" {
				args = append(args, "--driver", p.Driver)
			}
			keys := make([]string, 0, len(p.Labels))
			for k := range p.Labels {
				keys = append(keys, k)
			}
			sort.Strings(keys)
			for _, k := range keys {
				args = append(args, "--label", k+"="+p.Labels[k])
			}
			name, err := compose.NameArg(p.Name, "a volume name")
			if err != nil {
				return nil, err
			}
			return cliRun(call.Ctx, "Create volume", append(args, name), emitter(call)), nil
		},
		"docker.volume.remove": func(call *rpc.Call) (any, error) {
			p, err := params[struct {
				Name  string `json:"name"`
				Force bool   `json:"force"`
			}](call)
			if err != nil {
				return nil, err
			}
			args := []string{"volume", "rm"}
			if p.Force {
				args = append(args, "-f")
			}
			name, err := compose.NameArg(p.Name, "a volume name")
			if err != nil {
				return nil, err
			}
			return cliRun(call.Ctx, "Delete volume", append(args, name), emitter(call)), nil
		},
		"docker.prune": func(call *rpc.Call) (any, error) {
			p, err := params[struct {
				What string `json:"what"`
				All  bool   `json:"all"`
			}](call)
			if err != nil {
				return nil, err
			}
			all := func(a []string) []string {
				if p.All {
					return append(a, "-a")
				}
				return a
			}
			cmd := map[string][]string{
				"containers": {"container", "prune", "-f"},
				"networks":   {"network", "prune", "-f"},
				"images":     all([]string{"image", "prune", "-f"}),
				"volumes":    all([]string{"volume", "prune", "-f"}),
				"builders":   all([]string{"builder", "prune", "-f"}),
				"system":     all([]string{"system", "prune", "-f"}),
			}[p.What]
			if cmd == nil {
				return nil, fmt.Errorf("Nothing to prune called %s", p.What)
			}
			return cliRun(call.Ctx, "Prune "+p.What, cmd, emitter(call)), nil
		},
		"docker.df": func(call *rpc.Call) (any, error) { return raw(call.Ctx, a.engine, "/system/df", "") },

		"files.read": func(call *rpc.Call) (any, error) {
			p, err := params[struct {
				Dir   string   `json:"dir"`
				Paths []string `json:"paths"`
			}](call)
			if err != nil {
				return nil, err
			}
			dir, err := g.Dir(p.Dir)
			if err != nil {
				return nil, err
			}
			files, errs := readFiles(dir, p.Paths, nil)
			return map[string]any{"files": files, "errors": errs}, nil
		},
		"files.write": func(call *rpc.Call) (any, error) {
			p, err := params[struct {
				Dir      string `json:"dir"`
				Path     string `json:"path"`
				Contents string `json:"contents"`
			}](call)
			if err != nil {
				return nil, err
			}
			dir, err := g.Dir(p.Dir)
			if err != nil {
				return nil, err
			}
			file, err := paths.Inside(dir, p.Path)
			if err != nil {
				return nil, err
			}
			if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
				return nil, err
			}
			if err := os.WriteFile(file, []byte(p.Contents), 0o644); err != nil {
				return nil, err
			}
			return proc.Note("Write file", "Wrote "+p.Path, true), nil
		},
		"files.list": func(call *rpc.Call) (any, error) {
			p, err := params[struct{ Dir string }](call)
			if err != nil {
				return nil, err
			}
			dir, err := g.Dir(p.Dir)
			if err != nil {
				return nil, err
			}
			entries := []map[string]any{}
			list, err := os.ReadDir(dir)
			if err != nil {
				if errors.Is(err, os.ErrNotExist) {
					return map[string]any{"entries": entries}, nil
				}
				return nil, err
			}
			for _, e := range list {
				size := int64(0)
				file := false
				if full, err := paths.Inside(dir, e.Name()); err == nil {
					if st, err := os.Stat(full); err == nil {
						size = st.Size()
						file = !st.IsDir()
					}
				}
				entry := map[string]any{"name": e.Name(), "dir": e.IsDir(), "size": size}
				// a link to a folder is not walked: whoever lists is told it is there
				if e.Type()&os.ModeSymlink != 0 && !file {
					entry["link"] = true
				}
				entries = append(entries, entry)
			}
			return map[string]any{"entries": entries}, nil
		},
		"files.remove": func(call *rpc.Call) (any, error) {
			p, err := params[struct {
				Dir  string `json:"dir"`
				Path string `json:"path"`
			}](call)
			if err != nil {
				return nil, err
			}
			var target string
			if p.Path != "" {
				dir, err := g.Dir(p.Dir)
				if err != nil {
					return nil, err
				}
				in, err := paths.Inside(dir, p.Path)
				if err != nil {
					return nil, err
				}
				if target, err = g.Owned(in, p.Path); err != nil {
					return nil, err
				}
			} else if target, err = g.OwnedDir(p.Dir); err != nil {
				return nil, err
			}
			if target == c.RootDir {
				return nil, errors.New("Refusing to remove the agent root")
			}
			if err := os.RemoveAll(target); err != nil {
				return nil, err
			}
			what := p.Path
			if what == "" {
				what = p.Dir
			}
			return proc.Note("Remove files", "Removed "+what, true), nil
		},

		"git.ensure": func(call *rpc.Call) (any, error) {
			p, err := params[struct {
				Dir          string       `json:"dir"`
				Git          git.Source   `json:"git"`
				Reclone      bool         `json:"reclone"`
				NoSubmodules bool         `json:"no_submodules"`
				OnClone      *git.Command `json:"on_clone"`
				OnPull       *git.Command `json:"on_pull"`
				EnvFile      *git.File    `json:"env_file"`
				Redact       []string     `json:"redact"`
			}](call)
			if err != nil {
				return nil, err
			}
			dir, err := g.OwnedDir(p.Dir)
			if err != nil {
				return nil, err
			}
			return git.EnsureRepo(git.Ensure{Dir: dir, Git: p.Git, Reclone: p.Reclone, NoSubmodules: p.NoSubmodules, OnClone: p.OnClone, OnPull: p.OnPull, EnvFile: p.EnvFile, Redact: p.Redact, Emit: emitter(call), Ctx: call.Ctx})
		},
		"git.commit": func(call *rpc.Call) (any, error) {
			p, err := params[struct {
				Dir     string     `json:"dir"`
				Git     git.Source `json:"git"`
				Message string     `json:"message"`
				Files   []git.File `json:"files"`
				Remove  []string   `json:"remove"`
			}](call)
			if err != nil {
				return nil, err
			}
			dir, err := g.OwnedDir(p.Dir)
			if err != nil {
				return nil, err
			}
			return git.CommitFiles(call.Ctx, dir, p.Git, p.Message, p.Files, p.Remove, emitter(call))
		},
		"git.ls_remote": func(call *rpc.Call) (any, error) {
			p, err := params[struct{ Git git.Source }](call)
			if err != nil {
				return nil, err
			}
			r, err := git.LsRemote(call.Ctx, p.Git)
			if err != nil {
				return nil, err
			}
			out := map[string]any{"branches": r.Branches, "heads": r.Heads, "tags": r.Tags}
			if r.Head != "" {
				out["head"] = r.Head
			}
			return out, nil
		},
		"command.run": func(call *rpc.Call) (any, error) {
			p, err := params[struct {
				git.Command
				Redact []string `json:"redact"`
				Mkdir  bool     `json:"mkdir"`
			}](call)
			if err != nil {
				return nil, err
			}
			cwd := c.RootDir
			if p.Cwd != "" {
				if cwd, err = g.Dir(p.Cwd); err != nil {
					return nil, err
				}
			}
			if p.Mkdir {
				if err := os.MkdirAll(cwd, 0o755); err != nil {
					return nil, err
				}
			}
			stage := p.Stage
			if stage == "" {
				stage = "Command"
			}
			return proc.RunShell(p.Command.Command, p.ShellMode, proc.Options{Stage: stage, Cwd: cwd, Env: p.Env, Emit: emitter(call), Ctx: call.Ctx, Redact: p.Redact}), nil
		},

		"compose.deploy": func(call *rpc.Call) (any, error) {
			p, err := params[compose.DeploySpec](call)
			if err != nil {
				return nil, err
			}
			return compose.Deploy(host, p, compose.Ctx{Emit: emitter(call), Ctx: call.Ctx})
		},
		"compose.run": func(call *rpc.Call) (any, error) {
			p, err := params[struct {
				compose.Spec
				Command string   `json:"command"`
				Args    []string `json:"args"`
			}](call)
			if err != nil {
				return nil, err
			}
			return compose.Command(host, p.Spec, p.Command, p.Args, compose.Ctx{Emit: emitter(call), Ctx: call.Ctx})
		},
		"compose.run_service": func(call *rpc.Call) (any, error) {
			p, err := params[struct {
				compose.Spec
				Service string   `json:"service"`
				Command string   `json:"command"`
				Args    []string `json:"args"`
				Detach  bool     `json:"detach"`
			}](call)
			if err != nil {
				return nil, err
			}
			s := p.Spec
			if s.Dir, err = g.Dir(p.Dir); err != nil {
				return nil, err
			}
			project := p.Project
			if project == "" {
				project = "vigil"
			}
			name := notNameChar.ReplaceAllString(project, "-") + "-" + notNameChar.ReplaceAllString(p.Service, "-") + "-run-" + randHex(4)
			stop := context.AfterFunc(call.Ctx, func() {
				_ = proc.Run("docker", []string{"rm", "-f", name}, proc.Options{Stage: "Cancel"})
			})
			defer stop()
			logs := []proc.Log{}
			var out proc.Log
			cx := compose.Ctx{Emit: emitter(call), Ctx: call.Ctx}
			err = compose.WithRegistry(s.Registry, cx, &logs, func(env map[string]string) error {
				svc, err := compose.NameArg(p.Service, "a service name")
				if err != nil {
					return err
				}
				sub := []string{"run", "--rm", "--name", name}
				if p.Detach {
					sub = append(sub, "-d")
				}
				sub = append(append(sub, p.Args...), svc)
				if p.Command != "" {
					sub = append(sub, "sh", "-c", p.Command)
				}
				out = compose.Run(s, sub, "Run "+p.Service, cx, env, nil)
				return nil
			})
			if err != nil {
				out = proc.Note("Run "+p.Service, err.Error(), false)
			}
			return out, nil
		},
		"compose.config": func(call *rpc.Call) (any, error) {
			p, err := params[struct {
				compose.Spec
				Scratch bool `json:"scratch"`
			}](call)
			if err != nil {
				return nil, err
			}
			s := p.Spec
			if s.Dir, err = g.Dir(p.Dir); err != nil {
				return nil, err
			}
			if !p.Scratch {
				return compose.Config(s, compose.Ctx{Ctx: call.Ctx}), nil
			}
			if s.Dir == c.RootDir {
				return nil, errors.New("A scratch check needs a folder of its own")
			}
			defer os.RemoveAll(s.Dir)
			if err := compose.MkdirPrivate(s.Dir); err != nil {
				return nil, err
			}
			if err := compose.WriteFiles(s.Dir, s.Write, nil, nil); err != nil {
				return nil, err
			}
			return compose.Config(s, compose.Ctx{Ctx: call.Ctx}), nil
		},
		"compose.logs": func(call *rpc.Call) (any, error) {
			p, err := params[struct {
				compose.Spec
				Tail       float64  `json:"tail"`
				Timestamps *bool    `json:"timestamps"`
				Services   []string `json:"services"`
			}](call)
			if err != nil {
				return nil, err
			}
			if _, err := g.Dir(p.Dir); err != nil {
				return nil, err
			}
			// a service is a name, never an option
			for _, x := range append([]string{p.Project}, p.Services...) {
				if _, err := compose.NameArg(x, "a service name"); err != nil {
					return nil, err
				}
			}
			lines, err := a.composeLogs(call.Ctx, p.Project, p.Services, int(p.Tail), p.Timestamps == nil || *p.Timestamps)
			if err != nil {
				return nil, dockerx.Err(err)
			}
			return FitFrame(lines, LogsAnswer), nil
		},
		"compose.files": func(call *rpc.Call) (any, error) {
			p, err := params[struct {
				Dir         string      `json:"dir"`
				Git         *git.Source `json:"git"`
				CheckoutDir string      `json:"checkout_dir"`
				Files       []string    `json:"files"`
				EnvFiles    []string    `json:"env_files"`
			}](call)
			if err != nil {
				return nil, err
			}
			var hash, message string
			if p.Git != nil && p.CheckoutDir != "" {
				checkout, err := g.OwnedDir(p.CheckoutDir)
				if err != nil {
					return nil, err
				}
				r, err := git.EnsureRepo(git.Ensure{Dir: checkout, Git: *p.Git, Emit: emitter(call), Ctx: call.Ctx})
				if err != nil {
					return nil, err
				}
				for _, l := range r.Logs {
					if !l.Success {
						msg := l.Stderr
						if msg == "" {
							msg = "git failed"
						}
						return map[string]any{"files": []any{}, "errors": []fileContents{{p.Git.Repo, msg}}}, nil
					}
				}
				hash, message = r.Hash, r.Message
			}
			dir, err := g.Dir(p.Dir)
			if err != nil {
				return nil, err
			}
			required := map[string]bool{}
			for _, f := range p.Files {
				required[f] = true
			}
			files, errs := readFiles(dir, append(append([]string{}, p.Files...), p.EnvFiles...), required)
			out := map[string]any{"files": files, "errors": errs}
			if hash != "" {
				out["hash"] = hash
			}
			if message != "" {
				out["message"] = message
			}
			return out, nil
		},

		"terminal.list": func(*rpc.Call) (any, error) {
			out := []terminals.Info{}
			for _, t := range a.Terminals.List() {
				if !strings.HasPrefix(t.Name, "__ephemeral_") {
					out = append(out, t)
				}
			}
			return out, nil
		},
		"terminal.create": func(call *rpc.Call) (any, error) {
			p, err := params[terminals.Spec](call)
			if err != nil {
				return nil, err
			}
			return a.Terminals.Create(p)
		},
		"terminal.delete": func(call *rpc.Call) (any, error) {
			p, err := params[struct{ Name string }](call)
			if err != nil {
				return nil, err
			}
			_ = a.Terminals.Delete(p.Name)
			return map[string]bool{"ok": true}, nil
		},
		"terminal.delete_all": func(*rpc.Call) (any, error) {
			return map[string]int{"deleted": a.Terminals.DeleteAll()}, nil
		},
		"terminal.attach": func(call *rpc.Call) (any, error) {
			p, err := params[struct {
				Name string  `json:"name"`
				Cols float64 `json:"cols"`
				Rows float64 `json:"rows"`
			}](call)
			if err != nil {
				return nil, err
			}
			return a.Terminals.Attach(call, p.Name, int(p.Cols), int(p.Rows))
		},
		"terminal.execute": func(call *rpc.Call) (any, error) {
			p, err := params[struct {
				Name    string          `json:"name"`
				Command string          `json:"command"`
				Init    *terminals.Spec `json:"init"`
			}](call)
			if err != nil {
				return nil, err
			}
			return a.Terminals.Execute(call, p.Name, p.Command, p.Init)
		},
		"terminal.run": func(call *rpc.Call) (any, error) {
			p, err := params[struct{ Command string }](call)
			if err != nil {
				return nil, err
			}
			return a.Terminals.Run(call, p.Command)
		},
		"container.exec": func(call *rpc.Call) (any, error) {
			p, err := params[struct {
				Container string  `json:"container"`
				Shell     string  `json:"shell"`
				Cols      float64 `json:"cols"`
				Rows      float64 `json:"rows"`
			}](call)
			if err != nil {
				return nil, err
			}
			return a.Terminals.Exec(call, p.Container, p.Shell, int(p.Cols), int(p.Rows), false, false)
		},
		"container.attach": func(call *rpc.Call) (any, error) {
			p, err := params[struct {
				Container string  `json:"container"`
				Cols      float64 `json:"cols"`
				Rows      float64 `json:"rows"`
			}](call)
			if err != nil {
				return nil, err
			}
			if _, err := a.Terminals.Exec(call, p.Container, "", int(p.Cols), int(p.Rows), true, false); err != nil {
				return nil, err
			}
			return map[string]bool{"ok": true}, nil
		},
	}
	return h
}
