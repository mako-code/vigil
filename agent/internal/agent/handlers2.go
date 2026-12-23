package agent

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/mako-code/vigil/agent/internal/build"
	"github.com/mako-code/vigil/agent/internal/dockerx"
	"github.com/mako-code/vigil/agent/internal/js"
	"github.com/mako-code/vigil/agent/internal/msb"
	"github.com/mako-code/vigil/agent/internal/probe"
	"github.com/mako-code/vigil/agent/internal/proc"
	"github.com/mako-code/vigil/agent/internal/rpc"
	"github.com/mako-code/vigil/agent/internal/safe"
	"github.com/mako-code/vigil/agent/internal/scan"
	"github.com/mako-code/vigil/agent/internal/self"
	"github.com/mako-code/vigil/agent/internal/stats"
	"github.com/mako-code/vigil/agent/internal/swarm"
	"github.com/mako-code/vigil/agent/internal/upgrade"
	"github.com/mako-code/vigil/agent/internal/volumes"
)

type idParams struct {
	ID string `json:"id"`
}

func inspectBy(a *Agent, path, kind string) rpc.Handler {
	return func(call *rpc.Call) (any, error) {
		p, err := params[idParams](call)
		if err != nil {
			return nil, err
		}
		return raw(call.Ctx, a.engine, path+dockerx.Esc(p.ID), kind)
	}
}

var containerName = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,254}$`)
var plainName = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_.-]*$`)

func quoteName(s string) string {
	r := []rune(s)
	if len(r) > 80 {
		r = r[:80]
	}
	b, _ := js.Marshal(string(r))
	return string(b)
}

// Event is a DockerEvent.
type Event struct {
	TS         int64             `json:"ts"`
	Type       string            `json:"type"`
	Action     string            `json:"action"`
	ActorID    string            `json:"actor_id"`
	ActorName  string            `json:"actor_name,omitempty"`
	Attributes map[string]string `json:"attributes"`
}

func readEvents(ctx context.Context, body io.ReadCloser, each func(Event)) {
	defer body.Close()
	stop := context.AfterFunc(ctx, func() { _ = safe.Do(func() { body.Close() }) })
	defer stop()
	dec := json.NewDecoder(body)
	for {
		var e struct {
			Type   string `json:"Type"`
			Action string `json:"Action"`
			Actor  struct {
				ID         string            `json:"ID"`
				Attributes map[string]string `json:"Attributes"`
			} `json:"Actor"`
			TimeNano float64 `json:"timeNano"`
			Time     float64 `json:"time"`
		}
		if err := dec.Decode(&e); err != nil {
			return
		}
		ts := int64(e.Time * 1000)
		if e.TimeNano != 0 {
			ts = int64(e.TimeNano / 1e6)
		}
		attrs := e.Actor.Attributes
		if attrs == nil {
			attrs = map[string]string{}
		}
		each(Event{TS: ts, Type: e.Type, Action: e.Action, ActorID: e.Actor.ID, ActorName: attrs["name"], Attributes: attrs})
	}
}

// validSourceImage is an image to act on: a reference Docker accepts, or an image id.
var imageIDRe = regexp.MustCompile(`^(sha256:)?[0-9a-f]{12,64}$`)

func (a *Agent) moreHandlers() rpc.Handlers {
	c := a.Config
	sw := &swarm.Swarm{D: a.engine}
	imgs := &scan.Images{Docker: a.engine, Scanner: c.ScannerImage, CacheVolume: c.ScannerCacheVolume, Root: c.RootDir, Keys: c.KeysDir}
	vols := a.volumes
	h := rpc.Handlers{
		// ---------------------------------------------------------------- swarm
		"swarm.inspect": func(call *rpc.Call) (any, error) { return raw(call.Ctx, a.engine, "/swarm", "swarm") },
		"swarm.init": func(call *rpc.Call) (any, error) {
			p, err := params[struct {
				AdvertiseAddr string `json:"advertise_addr"`
			}](call)
			if err != nil {
				return nil, err
			}
			return swarm.Log("Initialize swarm", "docker swarm init", func() (any, error) {
				body := map[string]any{"ListenAddr": "0.0.0.0:2377"}
				if p.AdvertiseAddr != "" {
					body["AdvertiseAddr"] = p.AdvertiseAddr
				}
				var id any
				err := a.engine.JSON(call.Ctx, dockerx.Req{Method: "POST", Path: "/swarm/init", Body: body, Kind: "swarm"}, &id)
				return id, err
			}), nil
		},
		"swarm.join_tokens": func(call *rpc.Call) (any, error) {
			var s, info map[string]any
			if err := a.engine.JSON(call.Ctx, dockerx.Req{Path: "/swarm", Kind: "swarm"}, &s); err != nil {
				return nil, dockerx.Err(err)
			}
			if err := a.engine.JSON(call.Ctx, dockerx.Req{Path: "/info"}, &info); err != nil {
				return nil, err
			}
			tok := func(k string) string { v, _ := s["JoinTokens"].(map[string]any)[k].(string); return v }
			sw, _ := info["Swarm"].(map[string]any)
			addr := ""
			if rm, ok := sw["RemoteManagers"].([]any); ok && len(rm) > 0 {
				addr, _ = rm[0].(map[string]any)["Addr"].(string)
			}
			if addr == "" {
				na, _ := sw["NodeAddr"].(string)
				addr = na + ":2377"
			}
			return map[string]string{"worker": tok("Worker"), "manager": tok("Manager"), "addr": addr}, nil
		},
		"swarm.nodes": func(call *rpc.Call) (any, error) {
			var nodes []swarm.M
			if err := a.engine.JSON(call.Ctx, dockerx.Req{Path: "/nodes", Kind: "swarm"}, &nodes); err != nil {
				return nil, dockerx.Err(err)
			}
			out := make([]swarm.Node, len(nodes))
			for i, n := range nodes {
				out[i] = swarm.MapNode(n)
			}
			return out, nil
		},
		"swarm.node.inspect": inspectBy(a, "/nodes/", "node"),
		"swarm.node.update": func(call *rpc.Call) (any, error) {
			p, err := params[struct {
				ID           string            `json:"id"`
				Role         string            `json:"role"`
				Availability string            `json:"availability"`
				Labels       map[string]string `json:"labels"`
			}](call)
			if err != nil {
				return nil, err
			}
			return swarm.Log("Update node", "docker node update "+p.ID, func() (any, error) {
				var n swarm.M
				if err := a.engine.JSON(call.Ctx, dockerx.Req{Path: "/nodes/" + dockerx.Esc(p.ID), Kind: "node"}, &n); err != nil {
					return nil, err
				}
				spec, _ := n["Spec"].(swarm.M)
				if spec == nil {
					spec = swarm.M{}
				}
				if p.Role != "" {
					spec["Role"] = p.Role
				}
				if p.Availability != "" {
					spec["Availability"] = p.Availability
				}
				if p.Labels != nil {
					spec["Labels"] = p.Labels
				}
				ver, _ := n["Version"].(swarm.M)["Index"].(float64)
				if err := a.engine.JSON(call.Ctx, dockerx.Req{Method: "POST", Path: "/nodes/" + dockerx.Esc(p.ID) + "/update", Query: dockerx.Q("version", js.NumberString(ver)), Body: spec, Kind: "node"}, nil); err != nil {
					return nil, err
				}
				host, _ := n["Description"].(swarm.M)["Hostname"].(string)
				if host == "" {
					host = p.ID
				}
				return "Updated " + host, nil
			}), nil
		},
		"swarm.node.remove": func(call *rpc.Call) (any, error) {
			p, err := params[struct {
				IDs   []string `json:"ids"`
				Force bool     `json:"force"`
			}](call)
			if err != nil {
				return nil, err
			}
			var out []string
			for _, id := range p.IDs {
				l := swarm.Log("Remove node", "docker node rm "+id, func() (any, error) {
					return nil, a.engine.JSON(call.Ctx, dockerx.Req{Method: "DELETE", Path: "/nodes/" + dockerx.Esc(id), Query: dockerx.Q("force", dockerx.Bool(p.Force)), Kind: "node"}, nil)
				})
				if !l.Success {
					return l, nil
				}
				out = append(out, "Removed "+id)
			}
			return proc.Note("Remove nodes", strings.Join(out, "\n"), true), nil
		},
		"swarm.services": func(call *rpc.Call) (any, error) {
			_, services, tasks, err := sw.Lists(call.Ctx)
			if err != nil {
				return nil, dockerx.Err(err)
			}
			out := make([]swarm.Service, len(services))
			for i, s := range services {
				out[i] = swarm.MapService(s, tasks)
			}
			return out, nil
		},
		"swarm.service.inspect": inspectBy(a, "/services/", "service"),
		"swarm.service.logs": func(call *rpc.Call) (any, error) {
			p, err := params[struct {
				ID         string  `json:"id"`
				Tail       float64 `json:"tail"`
				Timestamps *bool   `json:"timestamps"`
			}](call)
			if err != nil {
				return nil, err
			}
			tty, err := sw.TTY(call.Ctx, p.ID)
			if err != nil {
				return nil, dockerx.Err(err)
			}
			stamps := p.Timestamps == nil || *p.Timestamps
			b := sw.ServiceLogs(call.Ctx, p.ID, int(p.Tail), stamps)
			return FitFrame(dockerx.Demux(b, tty, stamps), LogsAnswer), nil
		},
		"swarm.service.logs.follow": func(call *rpc.Call) (any, error) {
			p, err := params[struct {
				ID         string  `json:"id"`
				Tail       float64 `json:"tail"`
				Timestamps *bool   `json:"timestamps"`
			}](call)
			if err != nil {
				return nil, err
			}
			tty, err := sw.TTY(call.Ctx, p.ID)
			if err != nil {
				return nil, dockerx.Err(err)
			}
			q := map[string][]string{}
			for k, v := range dockerx.LogsQuery(int(p.Tail), p.Timestamps == nil || *p.Timestamps, true, 0) {
				q[k] = []string{v}
			}
			res, err := a.engine.Do(call.Ctx, dockerx.Req{Path: "/services/" + dockerx.Esc(p.ID) + "/logs", Query: q, Kind: "service"})
			if err != nil {
				return nil, dockerx.Err(err)
			}
			dockerx.Follow(call.Ctx, res.Body, tty, p.Timestamps == nil || *p.Timestamps, func(d any) { _ = call.Emit(d) })
			return map[string]bool{"ok": true}, nil
		},
		"swarm.service.remove": func(call *rpc.Call) (any, error) {
			p, err := params[struct{ IDs []string }](call)
			if err != nil {
				return nil, err
			}
			for _, id := range p.IDs {
				l := swarm.Log("Remove service", "docker service rm "+id, func() (any, error) {
					return nil, a.engine.JSON(call.Ctx, dockerx.Req{Method: "DELETE", Path: "/services/" + dockerx.Esc(id), Kind: "service"}, nil)
				})
				if !l.Success {
					return l, nil
				}
			}
			return proc.Note("Remove services", fmt.Sprintf("Removed %d service(s)", len(p.IDs)), true), nil
		},
		"swarm.tasks": func(call *rpc.Call) (any, error) {
			p, err := params[struct{ Service string }](call)
			if err != nil {
				return nil, err
			}
			nodes, services, tasks, err := sw.Lists(call.Ctx)
			if err != nil {
				return nil, dockerx.Err(err)
			}
			sname, nname := swarm.Names(services, "Spec", "Name"), swarm.Names(nodes, "Description", "Hostname")
			out := []swarm.Task{}
			for _, t := range tasks {
				sid, _ := t["ServiceID"].(string)
				if p.Service == "" || sid == p.Service || sname[sid] == p.Service {
					out = append(out, swarm.MapTask(t, sname, nname))
				}
			}
			swarm.SortTasks(out)
			return out, nil
		},
		"swarm.task.inspect": inspectBy(a, "/tasks/", "task"),
		"swarm.stacks": func(call *rpc.Call) (any, error) {
			var services []swarm.M
			if err := a.engine.JSON(call.Ctx, dockerx.Req{Path: "/services", Kind: "swarm"}, &services); err != nil {
				return nil, dockerx.Err(err)
			}
			return swarm.Stacks(services), nil
		},
		"swarm.stack.inspect": func(call *rpc.Call) (any, error) {
			p, err := params[struct{ Name string }](call)
			if err != nil {
				return nil, err
			}
			nodes, services, tasks, err := sw.Lists(call.Ctx)
			if err != nil {
				return nil, dockerx.Err(err)
			}
			sname, nname := swarm.Names(services, "Spec", "Name"), swarm.Names(nodes, "Description", "Hostname")
			mine := []swarm.Service{}
			ids := map[string]bool{}
			for _, s := range services {
				if sv := swarm.MapService(s, tasks); sv.Stack == p.Name {
					mine = append(mine, sv)
					ids[sv.ID] = true
				}
			}
			ts := []swarm.Task{}
			for _, t := range tasks {
				if sid, _ := t["ServiceID"].(string); ids[sid] {
					ts = append(ts, swarm.MapTask(t, sname, nname))
				}
			}
			return map[string]any{"services": mine, "tasks": ts}, nil
		},
		"swarm.stack.remove": func(call *rpc.Call) (any, error) {
			p, err := params[struct{ Names []string }](call)
			if err != nil {
				return nil, err
			}
			return sw.RemoveStacks(call.Ctx, p.Names, emitter(call))
		},
		"swarm.networks": func(call *rpc.Call) (any, error) {
			nets, err := a.engine.RawNetworks(call.Ctx, map[string][]string{"scope": {"swarm"}})
			if err != nil {
				return nil, err
			}
			out := make([]dockerx.Network, 0, len(nets))
			for _, n := range nets {
				out = append(out, dockerx.Network{ID: n.ID, Name: n.Name, Driver: n.Driver, Scope: n.Scope, Internal: n.Internal, Attachable: n.Attachable, IPAMSubnets: n.Subnets(), InUse: true, Created: dockerx.DateMs(n.Created)})
			}
			return out, nil
		},

		// ---------------------------------------------------------------- builds and pushes
		"build.run": func(call *rpc.Call) (any, error) {
			p, err := params[build.Spec](call)
			if err != nil {
				return nil, err
			}
			return build.Run(call.Ctx, a.Guard, p, emitter(call))
		},
		"deploy.image.push": func(call *rpc.Call) (any, error) {
			p, err := params[struct {
				Tags     []string              `json:"tags"`
				Registry *dockerx.RegistryAuth `json:"registry"`
				Redact   []string              `json:"redact"`
			}](call)
			if err != nil {
				return nil, err
			}
			return build.Push(call.Ctx, p.Tags, p.Registry, p.Redact, emitter(call)), nil
		},

		// ---------------------------------------------------------------- the rest of the Docker surface
		"docker.events": func(call *rpc.Call) (any, error) {
			p, err := params[struct{ Since float64 }](call)
			if err != nil {
				return nil, err
			}
			q := dockerx.Q()
			if p.Since > 0 {
				q.Set("since", strconv.FormatInt(int64(p.Since)/1000, 10))
			}
			res, err := a.engine.Do(call.Ctx, dockerx.Req{Path: "/events", Query: q})
			if err != nil {
				return nil, err
			}
			readEvents(call.Ctx, res.Body, func(e Event) { _ = call.Emit(e) })
			return map[string]bool{"ok": true}, nil
		},
		"docker.container.rename": func(call *rpc.Call) (any, error) {
			p, err := params[struct {
				Name string `json:"name"`
				To   string `json:"to"`
			}](call)
			if err != nil {
				return nil, err
			}
			for _, n := range []string{p.Name, p.To} {
				if !plainName.MatchString(n) {
					return nil, fmt.Errorf("%s is not a container name", quoteName(n))
				}
			}
			t0 := proc.Now()
			err = a.engine.JSON(call.Ctx, dockerx.Req{Method: "POST", Path: "/containers/" + dockerx.Esc(p.Name) + "/rename", Query: dockerx.Q("name", p.To), Kind: "container"}, nil)
			l := proc.Log{Stage: "Rename", Command: "docker rename " + p.Name + " " + p.To, Success: err == nil, StartTS: t0, EndTS: proc.Now()}
			if err != nil {
				l.Stderr = err.Error()
			} else {
				l.Stdout = p.Name + " is now " + p.To
			}
			return l, nil
		},
		"docker.container.create": func(call *rpc.Call) (any, error) {
			p, err := params[struct {
				Spec  map[string]any `json:"spec"`
				Start *bool          `json:"start"`
				Pull  *bool          `json:"pull"`
			}](call)
			if err != nil {
				return nil, err
			}
			t0 := proc.Now()
			var out strings.Builder
			fail := func(cmd string, err error) (any, error) {
				return map[string]any{"id": "", "log": proc.Log{Stage: "Create container", Command: cmd, Stdout: out.String(), Stderr: dockerx.Words(err), StartTS: t0, EndTS: proc.Now()}}, nil
			}
			image, _ := p.Spec["Image"].(string)
			if !(p.Pull != nil && !*p.Pull) && image != "" {
				has := a.engine.HasImage(call.Ctx, image)
				if !has || (p.Pull != nil && *p.Pull) {
					if err := a.engine.Pull(call.Ctx, image, nil, func(l string) { out.WriteString(l); _ = call.Emit(proc.OutEvent(l)) }); err != nil {
						return fail("docker create", err)
					}
				}
			}
			body := map[string]any{}
			for k, v := range p.Spec {
				if k != "name" {
					body[k] = v
				}
			}
			name, _ := p.Spec["name"].(string)
			q := dockerx.Q()
			if name != "" {
				q.Set("name", name)
			}
			var made struct {
				ID string `json:"Id"`
			}
			if err := a.engine.JSON(call.Ctx, dockerx.Req{Method: "POST", Path: "/containers/create", Query: q, Body: body, Kind: "image"}, &made); err != nil {
				return fail("docker create", err)
			}
			shown := name
			if shown == "" {
				shown = made.ID
			}
			out.WriteString("Created " + shown + "\n")
			if p.Start == nil || *p.Start {
				if err := a.engine.JSON(call.Ctx, dockerx.Req{Method: "POST", Path: "/containers/" + made.ID + "/start", Kind: "container"}, nil); err != nil {
					return fail("docker create", err)
				}
				out.WriteString("Started\n")
			}
			return map[string]any{"id": made.ID, "log": proc.Log{Stage: "Create container", Command: "docker create " + name, Stdout: out.String(), Success: true, StartTS: t0, EndTS: proc.Now()}}, nil
		},
		"docker.image.check_update": func(call *rpc.Call) (any, error) {
			p, err := params[struct {
				Image     string                `json:"image"`
				Registry  *dockerx.RegistryAuth `json:"registry"`
				Container string                `json:"container"`
			}](call)
			if err != nil {
				return nil, err
			}
			return a.checkUpdate(call.Ctx, p.Image, p.Registry, p.Container), nil
		},
		"docker.volume.browse": func(call *rpc.Call) (any, error) {
			p, err := params[struct {
				Name string `json:"name"`
				Path string `json:"path"`
			}](call)
			if err != nil {
				return nil, err
			}
			return a.browse(call.Ctx, p.Name, p.Path)
		},
		"docker.volume.read": func(call *rpc.Call) (any, error) {
			p, err := params[struct {
				Name string `json:"name"`
				Path string `json:"path"`
			}](call)
			if err != nil {
				return nil, err
			}
			return a.readVolumeFile(call.Ctx, p.Name, p.Path)
		},
		"docker.container.top": func(call *rpc.Call) (any, error) {
			p, err := params[struct{ Name string }](call)
			if err != nil {
				return nil, err
			}
			return a.top(call.Ctx, p.Name)
		},
		"docker.image.tag": func(call *rpc.Call) (any, error) {
			p, err := params[struct {
				Image  string `json:"image"`
				Target string `json:"target"`
			}](call)
			if err != nil {
				return nil, err
			}
			t0 := proc.Now()
			command := "docker tag " + p.Image + " " + p.Target
			if !validSourceImage(p.Image) || !ValidImageReference(p.Target) {
				return proc.Log{Stage: "Tag image", Command: command, Stderr: "That is not an image name:tag Docker accepts", StartTS: t0, EndTS: proc.Now()}, nil
			}
			repo, tag := repoAndTag(p.Target)
			err = a.engine.JSON(call.Ctx, dockerx.Req{Method: "POST", Path: "/images/" + dockerx.Esc(p.Image) + "/tag", Query: dockerx.Q("repo", repo, "tag", tag), Kind: "image"}, nil)
			return logOf("Tag image", command, t0, err, false, p.Image+" is also "+repo+":"+tag), nil
		},
		"docker.container.commit": func(call *rpc.Call) (any, error) {
			p, err := params[struct {
				Name    string `json:"name"`
				Target  string `json:"target"`
				Comment any    `json:"comment"`
			}](call)
			if err != nil {
				return nil, err
			}
			t0 := proc.Now()
			command := "docker commit " + p.Name + " " + p.Target
			if !containerName.MatchString(p.Name) || !ValidImageReference(p.Target) {
				return proc.Log{Stage: "Save as an image", Command: command, Stderr: "That is not a container and an image name:tag Docker accepts", StartTS: t0, EndTS: proc.Now()}, nil
			}
			repo, tag := repoAndTag(p.Target)
			q := dockerx.Q("container", p.Name, "repo", repo, "tag", tag, "pause", "true")
			if s, ok := p.Comment.(string); ok {
				r := []rune(s)
				if len(r) > 500 {
					r = r[:500]
				}
				q.Set("comment", string(r))
			}
			var r struct {
				ID string `json:"Id"`
			}
			err = a.engine.JSON(call.Ctx, dockerx.Req{Method: "POST", Path: "/commit", Query: q, Kind: "container"}, &r)
			id := strings.TrimPrefix(r.ID, "sha256:")
			if len(id) > 12 {
				id = id[:12]
			}
			ok := p.Name + " saved as " + repo + ":" + tag
			if id != "" {
				ok += " (" + id + ")"
			}
			return logOf("Save as an image", command, t0, err, false, ok), nil
		},

		// ---------------------------------------------------------------- the fleet
		"fleet.swarm.info": func(call *rpc.Call) (any, error) {
			var info map[string]any
			if err := a.engine.JSON(call.Ctx, dockerx.Req{Path: "/info"}, &info); err != nil {
				return nil, err
			}
			s, _ := info["Swarm"].(map[string]any)
			state, _ := s["LocalNodeState"].(string)
			if state == "" {
				state = "inactive"
			}
			out := map[string]any{"state": state, "manager": s["ControlAvailable"] == true, "managers": orZero(s["Managers"]), "nodes": orZero(s["Nodes"])}
			for k, f := range map[string]string{"node_id": "NodeID", "node_addr": "NodeAddr", "error": "Error"} {
				if v, _ := s[f].(string); v != "" {
					out[k] = v
				}
			}
			if cl, ok := s["Cluster"].(map[string]any); ok {
				if id, _ := cl["ID"].(string); id != "" {
					out["cluster_id"] = id
				}
			}
			if n, _ := info["Name"].(string); n != "" {
				out["hostname"] = n
			}
			return out, nil
		},
		"fleet.swarm.leave": func(call *rpc.Call) (any, error) {
			p, err := params[struct{ Force bool }](call)
			if err != nil {
				return nil, err
			}
			t0 := proc.Now()
			command := "docker swarm leave"
			if p.Force {
				command += " --force"
			}
			err = a.engine.JSON(call.Ctx, dockerx.Req{Method: "POST", Path: "/swarm/leave", Query: dockerx.Q("force", dockerx.Bool(p.Force)), Kind: "swarm"}, nil)
			return logOf("Leave swarm", command, t0, err, false, "This node left the swarm"), nil
		},
		"fleet.events": func(call *rpc.Call) (any, error) {
			p, err := params[struct {
				Since *float64 `json:"since"`
				Until *float64 `json:"until"`
				Limit *float64 `json:"limit"`
				Types []string `json:"types"`
			}](call)
			if err != nil {
				return nil, err
			}
			now := float64(proc.Now())
			until, since, limit := now, now-3_600_000, 500.0
			if p.Until != nil {
				until = *p.Until
			}
			if p.Since != nil {
				since = *p.Since
			}
			if p.Limit != nil {
				limit = *p.Limit
			}
			lim := int(max(1, min(limit, 5000)))
			q := dockerx.Q("since", strconv.FormatInt(int64(since)/1000, 10), "until", strconv.FormatInt(int64(until)/1000, 10))
			if len(p.Types) > 0 {
				b, _ := json.Marshal(map[string][]string{"type": p.Types})
				q.Set("filters", string(b))
			}
			ctx, cancel := context.WithTimeout(call.Ctx, 20*time.Second)
			defer cancel()
			res, err := a.engine.Do(ctx, dockerx.Req{Path: "/events", Query: q})
			if err != nil {
				return nil, err
			}
			var out []Event
			readEvents(ctx, res.Body, func(e Event) {
				out = append(out, e)
				if len(out) > lim*2 {
					out = out[len(out)-lim:]
				}
			})
			if len(out) > lim {
				out = out[len(out)-lim:]
			}
			rev := make([]Event, len(out))
			for i, e := range out {
				rev[len(out)-1-i] = e
			}
			return rev, nil
		},
		"fleet.network.topology": func(call *rpc.Call) (any, error) {
			nets, err := a.engine.RawNetworks(call.Ctx, nil)
			if err != nil {
				return nil, err
			}
			out := make([]map[string]any, len(nets))
			var wg sync.WaitGroup
			for i, n := range nets {
				wg.Add(1)
				safe.Go(func() {
					defer wg.Done()
					full := n
					var x dockerx.RawNetwork
					if a.engine.JSON(call.Ctx, dockerx.Req{Path: "/networks/" + dockerx.Esc(n.ID), Kind: "network"}, &x) == nil {
						full = x
					}
					gws := []string{}
					if full.IPAM != nil {
						for _, c := range full.IPAM.Config {
							if c.Gateway != "" {
								gws = append(gws, c.Gateway)
							}
						}
					}
					labels := full.Labels
					if labels == nil {
						labels = map[string]string{}
					}
					cs := []map[string]any{}
					for id, c := range full.Containers {
						e := map[string]any{"id": id, "name": c.Name}
						if v := strings.SplitN(c.IPv4Address, "/", 2)[0]; v != "" {
							e["ipv4"] = v
						}
						if v := strings.SplitN(c.IPv6Address, "/", 2)[0]; v != "" {
							e["ipv6"] = v
						}
						if c.MacAddress != "" {
							e["mac"] = c.MacAddress
						}
						cs = append(cs, e)
					}
					sort.SliceStable(cs, func(i, j int) bool { return dockerx.LocaleLess(cs[i]["name"].(string), cs[j]["name"].(string)) })
					out[i] = map[string]any{"id": full.ID, "name": full.Name, "driver": full.Driver, "scope": full.Scope, "internal": full.Internal, "attachable": full.Attachable, "ingress": full.Ingress, "subnets": full.Subnets(), "gateways": gws, "labels": labels, "containers": cs}
				})
			}
			wg.Wait()
			return slices.DeleteFunc(out, func(n map[string]any) bool { return n == nil }), nil
		},
		"fleet.swarm.rotate": func(call *rpc.Call) (any, error) {
			p, err := params[struct {
				Kind string `json:"kind"`
				Name string `json:"name"`
				Data string `json:"data"`
			}](call)
			if err != nil {
				return nil, err
			}
			kind := "config"
			if p.Kind == "secret" {
				kind = "secret"
			}
			return sw.RotateSteps(call.Ctx, kind, p.Name, p.Data, emitter(call)), nil
		},
		"fleet.volume.users": func(call *rpc.Call) (any, error) {
			p, err := params[struct{ Name string }](call)
			if err != nil {
				return nil, err
			}
			cs, err := a.engine.List(call.Ctx, true, map[string][]string{"volume": {p.Name}})
			if err != nil {
				return nil, err
			}
			out := []map[string]any{}
			for _, c := range cs {
				mounts := []map[string]any{}
				for _, m := range c.Mounts {
					if m.Name == p.Name {
						mounts = append(mounts, map[string]any{"destination": m.Destination, "rw": m.RW})
					}
				}
				name := c.Name()
				if name == "" {
					name = c.ID
				}
				out = append(out, map[string]any{"id": c.ID, "name": name, "state": c.State, "image": c.Image, "mounts": mounts})
			}
			return out, nil
		},
		"fleet.terminal.attach": func(call *rpc.Call) (any, error) {
			p, err := params[struct {
				Name      string  `json:"name"`
				Container string  `json:"container"`
				Recreate  string  `json:"recreate"`
				Cols      float64 `json:"cols"`
				Rows      float64 `json:"rows"`
			}](call)
			if err != nil {
				return nil, err
			}
			if c.DisableContainerTerminals {
				return nil, errors.New("Container terminals are disabled on this agent")
			}
			if !containerName.MatchString(p.Container) {
				return nil, fmt.Errorf("Not a container name: %s", p.Container)
			}
			return a.Terminals.Create(terminalSpec(p.Name, p.Container, p.Recreate, int(p.Cols), int(p.Rows)))
		},
		"net.probe": func(call *rpc.Call) (any, error) {
			p, err := params[probe.Spec](call)
			if err != nil {
				return nil, err
			}
			return probe.Probe(call.Ctx, p), nil
		},

		// ---------------------------------------------------------------- volumes
		"volume.backup.dir": func(*rpc.Call) (any, error) { return map[string]string{"dir": a.backupDir()}, nil },
		"volume.backup": func(call *rpc.Call) (any, error) {
			p, err := params[volumes.BackupSpec](call)
			if err != nil {
				return nil, err
			}
			return vols.BackupVolume(call.Ctx, p, emitter(call))
		},
		"volume.backup.delete": func(call *rpc.Call) (any, error) {
			p, err := params[volumes.Ref](call)
			if err != nil {
				return nil, err
			}
			if err := vols.DeleteBackup(call.Ctx, p); err != nil {
				return nil, err
			}
			return map[string]bool{"ok": true}, nil
		},
		"volume.backup.read": func(call *rpc.Call) (any, error) {
			p, err := params[volumes.Ref](call)
			if err != nil {
				return nil, err
			}
			return vols.Read(call, p)
		},
		"volume.restore": func(call *rpc.Call) (any, error) {
			p, err := params[volumes.RestoreSpec](call)
			if err != nil {
				return nil, err
			}
			return vols.Restore(call.Ctx, p, emitter(call))
		},
		"volume.outcome": func(call *rpc.Call) (any, error) {
			p, err := params[struct {
				Run  string `json:"run"`
				Keep bool   `json:"keep"`
			}](call)
			if err != nil {
				return nil, err
			}
			if p.Keep {
				return vols.Keep(call.Ctx, p.Run)
			}
			return vols.Outcome(call.Ctx, p.Run)
		},
		"volume.backup.files": func(call *rpc.Call) (any, error) {
			p, err := params[struct {
				volumes.Ref
				Path string `json:"path"`
			}](call)
			if err != nil {
				return nil, err
			}
			return vols.Files(call.Ctx, p.Ref, p.Path)
		},
		"volume.backup.plan": func(call *rpc.Call) (any, error) {
			p, err := params[volumes.PlanSpec](call)
			if err != nil {
				return nil, err
			}
			return vols.Plan(call.Ctx, p)
		},
		"volume.backup.extract": func(call *rpc.Call) (any, error) {
			p, err := params[volumes.ExtractSpec](call)
			if err != nil {
				return nil, err
			}
			return vols.Extract(call.Ctx, p, emitter(call))
		},
		"volume.backup.file": func(call *rpc.Call) (any, error) {
			p, err := params[struct {
				volumes.Ref
				Path string `json:"path"`
			}](call)
			if err != nil {
				return nil, err
			}
			return vols.File(call, p.Ref, p.Path)
		},
		"docker.volume.write": func(call *rpc.Call) (any, error) {
			p, err := params[struct {
				Name     string `json:"name"`
				Path     string `json:"path"`
				Contents string `json:"contents"`
			}](call)
			if err != nil {
				return nil, err
			}
			return vols.Write(call.Ctx, p.Name, p.Path, p.Contents)
		},
		"docker.volume.mkdir": func(call *rpc.Call) (any, error) {
			p, err := params[struct {
				Name string `json:"name"`
				Path string `json:"path"`
			}](call)
			if err != nil {
				return nil, err
			}
			if err := vols.Mkdir(call.Ctx, p.Name, p.Path); err != nil {
				return nil, err
			}
			return map[string]bool{"ok": true}, nil
		},
		"docker.volume.delete": func(call *rpc.Call) (any, error) {
			p, err := params[struct {
				Name string `json:"name"`
				Path string `json:"path"`
			}](call)
			if err != nil {
				return nil, err
			}
			if err := vols.Delete(call.Ctx, p.Name, p.Path); err != nil {
				return nil, err
			}
			return map[string]bool{"ok": true}, nil
		},
		"docker.volume.move": func(call *rpc.Call) (any, error) {
			p, err := params[struct {
				Name string `json:"name"`
				From string `json:"from"`
				To   string `json:"to"`
			}](call)
			if err != nil {
				return nil, err
			}
			if err := vols.Move(call.Ctx, p.Name, p.From, p.To); err != nil {
				return nil, err
			}
			return map[string]bool{"ok": true}, nil
		},
		"docker.volume.upload": func(call *rpc.Call) (any, error) {
			p, err := params[struct {
				Name string  `json:"name"`
				Path string  `json:"path"`
				Size float64 `json:"size"`
			}](call)
			if err != nil {
				return nil, err
			}
			return vols.Upload(call, p.Name, p.Path, p.Size)
		},

		// ---------------------------------------------------------------- upgrades
		"upgrade.how": func(call *rpc.Call) (any, error) {
			p, err := params[struct{ Kind string }](call)
			if err != nil {
				return nil, err
			}
			kind := "agent"
			if p.Kind == "core" {
				kind = "core"
			}
			if !c.Docker {
				return upgrade.How{Kind: "other", Code: "no-container", Want: kind, Reason: "This agent runs with Docker off (VIGIL_DOCKER=off): upgrade it by hand"}, nil
			}
			return upgrade.HowNow(call.Ctx, a.engine, kind, self.Mine()), nil
		},
		"upgrade.pull": func(call *rpc.Call) (any, error) {
			p, err := params[struct {
				Image    string                `json:"image"`
				Kind     string                `json:"kind"`
				Registry *dockerx.RegistryAuth `json:"registry"`
			}](call)
			if err != nil {
				return nil, err
			}
			return upgrade.Pull(call.Ctx, a.engine, p.Image, p.Kind, p.Registry, emitter(call))
		},
		"upgrade.start": func(call *rpc.Call) (any, error) {
			p, err := params[struct {
				Image    string  `json:"image"`
				Version  string  `json:"version"`
				From     string  `json:"from"`
				Kind     string  `json:"kind"`
				TimeoutS float64 `json:"timeout_s"`
			}](call)
			if err != nil {
				return nil, err
			}
			return upgrade.Start(call.Ctx, a.engine, p.Image, p.Version, p.From, p.Kind, p.TimeoutS, self.Mine())
		},
		"upgrade.finish": func(call *rpc.Call) (any, error) {
			p, err := params[struct {
				Helper string `json:"helper"`
				Keep   bool   `json:"keep"`
			}](call)
			if err != nil {
				return nil, err
			}
			return upgrade.Finish(call.Ctx, a.engine, p.Helper, p.Keep)
		},

		// ---------------------------------------------------------------- the engine
		"docker.compose.projects": func(call *rpc.Call) (any, error) { return a.composeProjects(call.Ctx) },
		"system.diagnostics":      func(call *rpc.Call) (any, error) { return a.diagnostics(call.Ctx), nil },
		"image.scan": func(call *rpc.Call) (any, error) {
			p, err := params[struct{ Image string }](call)
			if err != nil {
				return nil, err
			}
			return imgs.Scan(call.Ctx, p.Image, emitter(call))
		},
		"system.processes": func(*rpc.Call) (any, error) { return stats.Processes(c.ProcDir) },
	}
	for _, kind := range []string{"config", "secret"} {
		plural := kind + "s"
		Kind := strings.ToUpper(kind[:1]) + kind[1:]
		h["swarm."+plural] = func(call *rpc.Call) (any, error) {
			items, err := sw.Items(call.Ctx, kind)
			return items, dockerx.Err(err)
		}
		h["swarm."+kind+".inspect"] = inspectBy(a, "/"+plural+"/", kind)
		h["swarm."+kind+".create"] = func(call *rpc.Call) (any, error) {
			p, err := params[struct {
				Name           string            `json:"name"`
				Data           string            `json:"data"`
				Labels         map[string]string `json:"labels"`
				TemplateDriver string            `json:"template_driver"`
			}](call)
			if err != nil {
				return nil, err
			}
			return swarm.Log("Create "+kind, "docker "+kind+" create "+p.Name, func() (any, error) {
				if len(p.Data) > 500*1024 {
					return nil, errors.New(Kind + "s are limited to 500 KB")
				}
				var labels, tpl any
				if p.Labels != nil {
					labels = p.Labels
				}
				if p.TemplateDriver != "" {
					tpl = map[string]string{"Name": p.TemplateDriver}
				}
				id, err := sw.Create(call.Ctx, kind, p.Name, p.Data, labels, tpl)
				if err != nil {
					return nil, err
				}
				return map[string]string{"ID": id}, nil
			}), nil
		}
		h["swarm."+kind+".remove"] = func(call *rpc.Call) (any, error) {
			p, err := params[struct{ IDs []string }](call)
			if err != nil {
				return nil, err
			}
			for _, id := range p.IDs {
				l := swarm.Log("Remove "+kind, "docker "+kind+" rm "+id, func() (any, error) { return nil, sw.Remove(call.Ctx, kind, id) })
				if !l.Success {
					return l, nil
				}
			}
			return proc.Note("Remove "+plural, fmt.Sprintf("Removed %d %s(s)", len(p.IDs), kind), true), nil
		}
	}
	for k, v := range a.msbHandlers() {
		h[k] = v
	}
	for k, v := range a.folderHandlers() {
		h[k] = v
	}
	return h
}

func orZero(v any) any {
	if v == nil {
		return 0
	}
	return v
}

func (a *Agent) backupDir() string {
	if a.Config.VolumeBackupDir != "" {
		return a.Config.VolumeBackupDir
	}
	return a.Config.RootDir + "/volume-backups"
}

func (a *Agent) msbHandlers() rpc.Handlers {
	m := a.Msb
	return rpc.Handlers{
		"msb.status": func(call *rpc.Call) (any, error) {
			p, err := params[struct{ Fresh bool }](call)
			if err != nil {
				return nil, err
			}
			return m.Status(call.Ctx, p.Fresh), nil
		},
		"msb.list": func(call *rpc.Call) (any, error) { return m.List(call.Ctx), nil },
		"msb.create": func(call *rpc.Call) (any, error) {
			p, err := params[msb.CreateSpec](call)
			if err != nil {
				return nil, err
			}
			if err := msb.CheckName(p.Name); err != nil {
				return nil, err
			}
			return m.Create(call.Ctx, p, emitter(call)), nil
		},
		"msb.start": func(call *rpc.Call) (any, error) {
			p, err := params[struct {
				Name       string            `json:"name"`
				Command    string            `json:"command"`
				CommandEnv map[string]string `json:"command_env"`
				Workdir    string            `json:"workdir"`
				Redact     []string          `json:"redact"`
			}](call)
			if err != nil {
				return nil, err
			}
			return m.Start(call.Ctx, p.Name, p.Command, p.Workdir, p.CommandEnv, p.Redact, emitter(call))
		},
		"msb.stop": func(call *rpc.Call) (any, error) {
			p, err := params[struct {
				Name     string  `json:"name"`
				Force    bool    `json:"force"`
				TimeoutS float64 `json:"timeout_s"`
			}](call)
			if err != nil {
				return nil, err
			}
			return m.Stop(call.Ctx, p.Name, p.Force, p.TimeoutS, emitter(call))
		},
		"msb.restart": func(call *rpc.Call) (any, error) {
			p, err := params[struct {
				Name       string            `json:"name"`
				Command    string            `json:"command"`
				CommandEnv map[string]string `json:"command_env"`
				Workdir    string            `json:"workdir"`
				Redact     []string          `json:"redact"`
			}](call)
			if err != nil {
				return nil, err
			}
			return m.Restart(call.Ctx, p.Name, p.Command, p.Workdir, p.CommandEnv, p.Redact, emitter(call))
		},
		"msb.remove": func(call *rpc.Call) (any, error) {
			p, err := params[struct{ Name string }](call)
			if err != nil {
				return nil, err
			}
			return m.Remove(call.Ctx, p.Name, emitter(call))
		},
		"msb.exec": func(call *rpc.Call) (any, error) {
			p, err := params[struct {
				Name     string   `json:"name"`
				Command  string   `json:"command"`
				Workdir  string   `json:"workdir"`
				TimeoutS float64  `json:"timeout_s"`
				Redact   []string `json:"redact"`
			}](call)
			if err != nil {
				return nil, err
			}
			return m.Exec(call.Ctx, p.Name, p.Command, p.Workdir, p.TimeoutS, p.Redact, emitter(call))
		},
		"msb.logs": func(call *rpc.Call) (any, error) {
			p, err := params[struct {
				Name     string  `json:"name"`
				Tail     float64 `json:"tail"`
				Source   string  `json:"source"`
				Sessions bool    `json:"sessions"`
			}](call)
			if err != nil {
				return nil, err
			}
			if err := msb.CheckName(p.Name); err != nil {
				return nil, err
			}
			b, err := m.Need()
			if err != nil {
				return nil, err
			}
			tail := int(p.Tail)
			if tail == 0 {
				tail = 300
			}
			tail = max(1, min(tail, 20000))
			r := msb.Run(call.Ctx, b, []string{"logs", p.Name, "--json", "--tail", strconv.Itoa(tail), "--source", msb.LogSource(p.Source, p.Sessions)}, 60*time.Second, nil)
			if r.Code != 0 {
				return nil, errors.New(msb.Said(r))
			}
			if r.Cut {
				// its first line is the end of one, no JSON to read
				_, r.Out, _ = strings.Cut(r.Out, "\n")
			}
			return FitFrame(msb.ParseLogLines(r.Out, p.Sessions), LogsAnswer), nil
		},
		"msb.logs.follow": func(call *rpc.Call) (any, error) {
			p, err := params[struct {
				Name     string   `json:"name"`
				Tail     *float64 `json:"tail"`
				Sessions bool     `json:"sessions"`
			}](call)
			if err != nil {
				return nil, err
			}
			tail := 200
			if p.Tail != nil {
				tail = int(*p.Tail)
			}
			if err := m.Follow(call.Ctx, p.Name, tail, p.Sessions, func(d any) { _ = call.Emit(d) }); err != nil {
				return nil, err
			}
			return map[string]bool{"ok": true}, nil
		},
		"msb.metrics": func(call *rpc.Call) (any, error) {
			p, err := params[struct{ Name string }](call)
			if err != nil {
				return nil, err
			}
			if err := msb.CheckName(p.Name); err != nil {
				return nil, err
			}
			b, err := m.Need()
			if err != nil {
				return nil, err
			}
			r := msb.Run(call.Ctx, b, []string{"metrics", p.Name, "--format", "json"}, 20*time.Second, nil)
			var x *msb.Metrics
			if r.Code == 0 {
				x = msb.ParseMetrics(r.Out, p.Name, proc.Now())
			}
			if x == nil {
				if r.Code == 0 {
					return nil, fmt.Errorf("msb gave no metrics for %s", p.Name)
				}
				return nil, errors.New(msb.Said(r))
			}
			return x, nil
		},
		"msb.inspect": func(call *rpc.Call) (any, error) {
			p, err := params[struct{ Name string }](call)
			if err != nil {
				return nil, err
			}
			if err := msb.CheckName(p.Name); err != nil {
				return nil, err
			}
			b, err := m.Need()
			if err != nil {
				return nil, err
			}
			r := msb.Run(call.Ctx, b, []string{"inspect", p.Name, "--format", "json"}, 20*time.Second, nil)
			var j any
			if r.Code == 0 {
				j = msb.ParseJSON(r.Out)
			}
			if j == nil {
				if r.Code == 0 {
					return nil, errors.New("msb inspect gave no JSON")
				}
				return nil, errors.New(msb.Said(r))
			}
			return j, nil
		},
		"msb.shell": func(call *rpc.Call) (any, error) {
			p, err := params[struct {
				Name  string  `json:"name"`
				Shell string  `json:"shell"`
				Cols  float64 `json:"cols"`
				Rows  float64 `json:"rows"`
			}](call)
			if err != nil {
				return nil, err
			}
			if err := msb.CheckName(p.Name); err != nil {
				return nil, err
			}
			if _, err := m.Need(); err != nil {
				return nil, err
			}
			shell := p.Shell
			if shell == "" {
				shell = "auto"
			}
			return a.Terminals.Exec(call, p.Name, shell, int(p.Cols), int(p.Rows), false, true)
		},
	}
}
