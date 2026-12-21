// Package swarm is swarm management through a manager node:
// nodes, services, tasks, stacks, configs and secrets. Configs and secrets are immutable in Docker, so "rotate" is four
// steps: a temporary copy with the new data, every service moved onto it, the original name made again with the new
// data, every service moved back.
package swarm

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/mako-code/vigil/agent/internal/dockerx"
	"github.com/mako-code/vigil/agent/internal/js"
	"github.com/mako-code/vigil/agent/internal/proc"
)

// M is a JSON object as the engine sent it.
type M = map[string]any

func o(v any) M       { m, _ := v.(M); return m }
func a(v any) []any   { x, _ := v.([]any); return x }
func s(v any) string  { x, _ := v.(string); return x }
func n(v any) float64 { x, _ := v.(float64); return x }
func b(v any) bool    { x, _ := v.(bool); return x }
func at(m M, k ...string) any {
	var v any = m
	for _, key := range k {
		v = o(v)[key]
	}
	return v
}

// Labels is a labels object as strings (never nil).
func Labels(v any) map[string]string {
	out := map[string]string{}
	for k, x := range o(v) {
		if t, ok := x.(string); ok {
			out[k] = t
		}
	}
	return out
}

// Node is a SwarmNode.
type Node struct {
	ID                  string            `json:"id"`
	Hostname            string            `json:"hostname"`
	Role                string            `json:"role"`
	Availability        string            `json:"availability"`
	State               string            `json:"state"`
	Addr                string            `json:"addr"`
	Leader              bool              `json:"leader"`
	ManagerReachability string            `json:"manager_reachability,omitempty"`
	EngineVersion       string            `json:"engine_version"`
	Labels              map[string]string `json:"labels"`
	Platform            string            `json:"platform"`
	CPUs                float64           `json:"cpus"`
	MemoryBytes         float64           `json:"memory_bytes"`
}

func or(v, d string) string {
	if v == "" {
		return d
	}
	return v
}

// MapNode is a node as Vigil shows it.
func MapNode(x M) Node {
	return Node{
		ID: s(x["ID"]), Hostname: s(at(x, "Description", "Hostname")), Role: or(s(at(x, "Spec", "Role")), "worker"),
		Availability: or(s(at(x, "Spec", "Availability")), "active"), State: or(s(at(x, "Status", "State")), "unknown"),
		Addr: s(at(x, "Status", "Addr")), Leader: b(at(x, "ManagerStatus", "Leader")), ManagerReachability: s(at(x, "ManagerStatus", "Reachability")),
		EngineVersion: s(at(x, "Description", "Engine", "EngineVersion")), Labels: Labels(at(x, "Spec", "Labels")),
		Platform: s(at(x, "Description", "Platform", "OS")) + "/" + s(at(x, "Description", "Platform", "Architecture")),
		CPUs:     n(at(x, "Description", "Resources", "NanoCPUs")) / 1e9, MemoryBytes: n(at(x, "Description", "Resources", "MemoryBytes")),
	}
}

// PortBinding is a service's published port.
type PortBinding struct {
	PrivatePort float64 `json:"private_port"`
	PublicPort  float64 `json:"public_port"`
	Type        string  `json:"type"`
}

// Service is a SwarmService.
type Service struct {
	ID                string            `json:"id"`
	Name              string            `json:"name"`
	Image             string            `json:"image"`
	Mode              string            `json:"mode"`
	ReplicasRunning   int               `json:"replicas_running"`
	ReplicasDesired   float64           `json:"replicas_desired"`
	ReplicasCompleted *int              `json:"replicas_completed,omitempty"`
	Ports             []PortBinding     `json:"ports"`
	Stack             string            `json:"stack,omitempty"`
	Created           int64             `json:"created"`
	Updated           int64             `json:"updated"`
	UpdateStatus      string            `json:"update_status,omitempty"`
	Labels            map[string]string `json:"labels"`
}

func image(ref string) string { return strings.SplitN(ref, "@", 2)[0] }

// MapService is a service with its tasks counted.
func MapService(x M, tasks []M, nodes int) Service {
	mode := o(at(x, "Spec", "Mode"))
	kind := "replicated"
	switch {
	case mode["Global"] != nil:
		kind = "global"
	case mode["ReplicatedJob"] != nil:
		kind = "replicated-job"
	case mode["GlobalJob"] != nil:
		kind = "global-job"
	}
	running, completed := 0, 0
	for _, t := range tasks {
		if s(t["ServiceID"]) != s(x["ID"]) {
			continue
		}
		switch s(at(t, "Status", "State")) {
		case "running":
			running++
		case "complete":
			completed++
		}
	}
	desired := float64(nodes)
	if kind != "global" {
		if r := o(mode["Replicated"]); r != nil && r["Replicas"] != nil {
			desired = n(r["Replicas"])
		} else if j := o(mode["ReplicatedJob"]); j != nil && j["TotalCompletions"] != nil {
			desired = n(j["TotalCompletions"])
		} else {
			desired = 0
		}
	}
	ports := []PortBinding{}
	for _, p := range a(at(x, "Endpoint", "Ports")) {
		po := o(p)
		ports = append(ports, PortBinding{n(po["TargetPort"]), n(po["PublishedPort"]), s(po["Protocol"])})
	}
	labels := Labels(at(x, "Spec", "Labels"))
	sv := Service{
		ID: s(x["ID"]), Name: or(s(at(x, "Spec", "Name")), s(x["ID"])), Image: image(s(at(x, "Spec", "TaskTemplate", "ContainerSpec", "Image"))),
		Mode: kind, ReplicasRunning: running, ReplicasDesired: desired, Ports: ports, Stack: labels["com.docker.stack.namespace"],
		Created: dockerx.DateMs(s(x["CreatedAt"])), Updated: dockerx.DateMs(s(x["UpdatedAt"])), UpdateStatus: s(at(x, "UpdateStatus", "State")), Labels: labels,
	}
	if strings.HasSuffix(kind, "job") {
		sv.ReplicasCompleted = &completed
	}
	return sv
}

// Task is a SwarmTask.
type Task struct {
	ID           string   `json:"id"`
	ServiceID    string   `json:"service_id"`
	ServiceName  string   `json:"service_name,omitempty"`
	NodeID       string   `json:"node_id"`
	NodeName     string   `json:"node_name,omitempty"`
	Slot         *float64 `json:"slot,omitempty"`
	State        string   `json:"state"`
	DesiredState string   `json:"desired_state"`
	Message      string   `json:"message"`
	Error        string   `json:"error,omitempty"`
	Image        string   `json:"image"`
	ContainerID  string   `json:"container_id,omitempty"`
	Updated      int64    `json:"updated"`
}

// MapTask is a task with its service's and node's names.
func MapTask(t M, services, nodes map[string]string) Task {
	x := Task{
		ID: s(t["ID"]), ServiceID: s(t["ServiceID"]), ServiceName: services[s(t["ServiceID"])], NodeID: s(t["NodeID"]), NodeName: nodes[s(t["NodeID"])],
		State: s(at(t, "Status", "State")), DesiredState: s(t["DesiredState"]), Message: s(at(t, "Status", "Message")), Error: s(at(t, "Status", "Err")),
		Image: image(s(at(t, "Spec", "ContainerSpec", "Image"))), ContainerID: s(at(t, "Status", "ContainerStatus", "ContainerID")), Updated: dockerx.DateMs(s(t["UpdatedAt"])),
	}
	if v, ok := t["Slot"].(float64); ok {
		x.Slot = &v
	}
	return x
}

// Item is a SwarmConfigItem.
type Item struct {
	ID             string            `json:"id"`
	Name           string            `json:"name"`
	Created        int64             `json:"created"`
	Updated        int64             `json:"updated"`
	Labels         map[string]string `json:"labels"`
	TemplateDriver string            `json:"template_driver,omitempty"`
	InUseBy        []string          `json:"in_use_by"`
}

// Swarm is the swarm calls of one engine.
type Swarm struct{ D *dockerx.Client }

func (w *Swarm) list(ctx context.Context, path string, filters map[string][]string) ([]M, error) {
	q := dockerx.Q()
	if len(filters) > 0 {
		b, _ := json.Marshal(filters)
		q.Set("filters", string(b))
	}
	var out []M
	err := w.D.JSON(ctx, dockerx.Req{Path: path, Query: q, Kind: "swarm"}, &out)
	return out, err
}

// Lists is the nodes, services and tasks.
func (w *Swarm) Lists(ctx context.Context) (nodes, services, tasks []M, err error) {
	if nodes, err = w.list(ctx, "/nodes", nil); err != nil {
		return
	}
	if services, err = w.list(ctx, "/services", nil); err != nil {
		return
	}
	tasks, err = w.list(ctx, "/tasks", nil)
	return
}

// Log is a Log of an engine call: its answer (or "Done"), or the engine's words.
func Log(stage, command string, fn func() (any, error)) proc.Log {
	t0 := proc.Now()
	r, err := fn()
	if err != nil {
		return proc.Log{Stage: stage, Command: command, Stderr: dockerx.Words(err), StartTS: t0, EndTS: proc.Now()}
	}
	out := "Done"
	switch x := r.(type) {
	case string:
		out = x
	case nil:
	default:
		bs, _ := json.MarshalIndent(x, "", " ")
		out = string(bs)
	}
	return proc.Log{Stage: stage, Command: command, Stdout: out, Success: true, StartTS: t0, EndTS: proc.Now()}
}

// Items are the configs (or secrets) with the services that use each.
func (w *Swarm) Items(ctx context.Context, kind string) ([]Item, error) {
	path, K, IDK := "/configs", "Configs", "ConfigID"
	if kind == "secret" {
		path, K, IDK = "/secrets", "Secrets", "SecretID"
	}
	list, err := w.list(ctx, path, nil)
	if err != nil {
		return nil, err
	}
	services, err := w.list(ctx, "/services", nil)
	if err != nil {
		return nil, err
	}
	out := make([]Item, 0, len(list))
	for _, c := range list {
		users := []string{}
		for _, sv := range services {
			for _, r := range a(at(sv, "Spec", "TaskTemplate", "ContainerSpec", K)) {
				if s(o(r)[IDK]) == s(c["ID"]) {
					users = append(users, s(at(sv, "Spec", "Name")))
					break
				}
			}
		}
		out = append(out, Item{ID: s(c["ID"]), Name: s(at(c, "Spec", "Name")), Created: dockerx.DateMs(s(c["CreatedAt"])), Updated: dockerx.DateMs(s(c["UpdatedAt"])),
			Labels: Labels(at(c, "Spec", "Labels")), TemplateDriver: s(at(c, "Spec", "Templating", "Name")), InUseBy: users})
	}
	return out, nil
}

// Create makes a config or secret.
func (w *Swarm) Create(ctx context.Context, kind, name, data string, labels any, templating any) (string, error) {
	path := "/configs/create"
	if kind == "secret" {
		path = "/secrets/create"
	}
	body := M{"Name": name, "Data": base64.StdEncoding.EncodeToString([]byte(data))}
	if labels != nil {
		body["Labels"] = labels
	}
	if templating != nil {
		body["Templating"] = templating
	}
	var r struct {
		ID string `json:"ID"`
	}
	err := w.D.JSON(ctx, dockerx.Req{Method: "POST", Path: path, Body: body, Kind: kind}, &r)
	return r.ID, err
}

// Remove removes a config or secret.
func (w *Swarm) Remove(ctx context.Context, kind, id string) error {
	path := "/configs/"
	if kind == "secret" {
		path = "/secrets/"
	}
	return w.D.JSON(ctx, dockerx.Req{Method: "DELETE", Path: path + dockerx.Esc(id), Kind: kind}, nil)
}

// UpdateService sends a service's new spec at its version.
func (w *Swarm) UpdateService(ctx context.Context, id string, version any, spec M) error {
	return w.D.JSON(ctx, dockerx.Req{Method: "POST", Path: "/services/" + dockerx.Esc(id) + "/update", Query: dockerx.Q("version", js.NumberString(n(version))), Body: spec, Kind: "service"}, nil)
}

func clone(m M) M {
	bs, _ := json.Marshal(m)
	var out M
	_ = json.Unmarshal(bs, &out)
	return out
}

// Repoint moves every service that uses fromID onto toID (named toName).
func (w *Swarm) Repoint(ctx context.Context, kind, fromID, toID, toName string) ([]string, error) {
	K, IDK, NAMEK := "Configs", "ConfigID", "ConfigName"
	if kind == "secret" {
		K, IDK, NAMEK = "Secrets", "SecretID", "SecretName"
	}
	services, err := w.list(ctx, "/services", nil)
	if err != nil {
		return nil, err
	}
	var moved []string
	for _, sv := range services {
		refs := a(at(sv, "Spec", "TaskTemplate", "ContainerSpec", K))
		uses := false
		for _, r := range refs {
			if s(o(r)[IDK]) == fromID {
				uses = true
			}
		}
		if !uses {
			continue
		}
		spec := clone(o(sv["Spec"]))
		cs := o(at(spec, "TaskTemplate", "ContainerSpec"))
		next := make([]any, 0, len(refs))
		for _, r := range a(cs[K]) {
			ro := o(r)
			if s(ro[IDK]) == fromID {
				ro[IDK], ro[NAMEK] = toID, toName
			}
			next = append(next, ro)
		}
		cs[K] = next
		if err := w.UpdateService(ctx, s(sv["ID"]), at(sv, "Version", "Index"), spec); err != nil {
			return moved, err
		}
		moved = append(moved, s(spec["Name"]))
	}
	return moved, nil
}

func (w *Swarm) find(ctx context.Context, kind, name string) (M, error) {
	path := "/configs"
	if kind == "secret" {
		path = "/secrets"
	}
	list, err := w.list(ctx, path, nil)
	if err != nil {
		return nil, err
	}
	for _, c := range list {
		if s(at(c, "Spec", "Name")) == name {
			return c, nil
		}
	}
	return nil, fmt.Errorf("No %s named %s", kind, name)
}

func stamp() string { return strconv.FormatInt(time.Now().UnixMilli(), 36) }

// RotateSteps is fleet.swarm.rotate: four steps (a temporary copy, the services moved to it, the original recreated
// with the new data, the services moved back), each a streamed stage of its own.
func (w *Swarm) RotateSteps(ctx context.Context, kind, name, data string, emit proc.Emit) []proc.Log {
	logs := []proc.Log{}
	step := func(stage, command string, fn func() (string, error)) bool {
		t0 := proc.Now()
		emit(proc.StageEvent(stage, command))
		out, err := fn()
		if err != nil {
			msg := dockerx.Words(err)
			emit(proc.ErrEvent(msg + "\n"))
			emit(proc.EndEvent(false))
			logs = append(logs, proc.Log{Stage: stage, Command: command, Stderr: msg, StartTS: t0, EndTS: proc.Now()})
			return false
		}
		emit(proc.OutEvent(out + "\n"))
		emit(proc.EndEvent(true))
		logs = append(logs, proc.Log{Stage: stage, Command: command, Stdout: out, Success: true, StartTS: t0, EndTS: proc.Now()})
		return true
	}
	var orig M
	var tmpID, tmpName, newID string
	if !step("Make a temporary copy", "docker "+kind+" create", func() (string, error) {
		var err error
		if orig, err = w.find(ctx, kind, name); err != nil {
			return "", err
		}
		labels := at(orig, "Spec", "Labels")
		if labels == nil {
			labels = M{}
		}
		tmpName = name + "-vigil-rotate-" + stamp()
		tmpID, err = w.Create(ctx, kind, tmpName, data, labels, at(orig, "Spec", "Templating"))
		return "Created " + tmpName + " with the new data", err
	}) {
		return logs
	}
	if !step("Move services to the copy", fmt.Sprintf("docker service update --%s-rm %s --%s-add %s", kind, name, kind, tmpName), func() (string, error) {
		moved, err := w.Repoint(ctx, kind, s(orig["ID"]), tmpID, tmpName)
		if len(moved) == 0 {
			return "No service uses " + name, err
		}
		return "Moved " + strings.Join(moved, ", "), err
	}) {
		_ = w.Remove(ctx, kind, tmpID)
		return logs
	}
	if !step("Recreate with the new data", fmt.Sprintf("docker %s rm %s && docker %s create %s", kind, name, kind, name), func() (string, error) {
		if err := w.Remove(ctx, kind, s(orig["ID"])); err != nil {
			return "", err
		}
		labels := at(orig, "Spec", "Labels")
		if labels == nil {
			labels = M{}
		}
		var err error
		newID, err = w.Create(ctx, kind, name, data, labels, at(orig, "Spec", "Templating"))
		return name + " holds the new data", err
	}) {
		return logs
	}
	step("Move services back", fmt.Sprintf("docker service update --%s-rm %s --%s-add %s", kind, tmpName, kind, name), func() (string, error) {
		moved, err := w.Repoint(ctx, kind, tmpID, newID, name)
		if err != nil {
			return "", err
		}
		if err := w.Remove(ctx, kind, tmpID); err != nil {
			return "", err
		}
		what := "Nothing to move back"
		if len(moved) > 0 {
			what = "Moved " + strings.Join(moved, ", ") + " back"
		}
		return what + "; removed " + tmpName, nil
	})
	return logs
}

// ServiceLogs is a service's last lines. Docker's no-follow service log read often sends the tail and never ends the
// response, so it is read as a stream: once the tail has come and the stream has been quiet for a moment, the read is
// done. the whole read (every try) ends within the deadline, stops taking bytes past maxBytes, and
// stops when the caller cancels.
func (w *Swarm) ServiceLogs(ctx context.Context, id string, tail int, timestamps bool) []byte {
	until := time.Now().Add(55 * time.Second)
	const maxBytes = 16 * 1024 * 1024
	var best []byte
	for i := 0; i < 3; i++ {
		left := time.Until(until)
		if left <= 0 || ctx.Err() != nil {
			break
		}
		buf, ended, full := w.readServiceLogs(ctx, id, tail, timestamps, min(45*time.Second, left), maxBytes)
		if ended || full {
			return buf
		}
		if len(buf) > len(best) {
			best = buf
		}
	}
	return best
}

func (w *Swarm) readServiceLogs(ctx context.Context, id string, tail int, timestamps bool, capT time.Duration, maxBytes int) ([]byte, bool, bool) {
	rctx, cancel := context.WithTimeout(ctx, capT)
	defer cancel()
	q := dockerx.Q("stdout", "true", "stderr", "true", "tail", strconv.Itoa(tail), "timestamps", dockerx.Bool(timestamps), "follow", "false")
	res, err := w.D.Do(rctx, dockerx.Req{Path: "/services/" + dockerx.Esc(id) + "/logs", Query: q, Kind: "service"})
	if err != nil {
		return nil, false, false
	}
	defer res.Body.Close()
	type chunk struct {
		b   []byte
		err error
	}
	ch := make(chan chunk, 16)
	go func() {
		for {
			buf := make([]byte, 64*1024)
			k, err := res.Body.Read(buf)
			ch <- chunk{buf[:k], err}
			if err != nil {
				close(ch)
				return
			}
		}
	}()
	var out []byte
	quiet := time.NewTimer(10 * time.Second)
	defer quiet.Stop()
	for {
		select {
		case <-rctx.Done():
			return out, false, false
		case <-quiet.C:
			return out, false, false
		case c, ok := <-ch:
			if !ok {
				return out, true, false
			}
			out = append(out, c.b...)
			if len(out) >= maxBytes {
				return out, false, true
			}
			if c.err != nil {
				return out, errors.Is(c.err, io.EOF), false
			}
			quiet.Reset(1500 * time.Millisecond)
		}
	}
}

var stackName = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.-]*$`)

// RemoveStacks is swarm.stack.remove: `docker stack rm`, then waits (a minute at most) until nothing of them is left.
func (w *Swarm) RemoveStacks(ctx context.Context, names []string, emit proc.Emit) (proc.Log, error) {
	for _, nm := range names {
		if !stackName.MatchString(nm) {
			q, _ := js.Marshal(cutRunes(nm, 80))
			return proc.Log{}, fmt.Errorf("%s is not a stack name", q)
		}
	}
	l := proc.Run("docker", append([]string{"stack", "rm"}, names...), proc.Options{Stage: "Remove stacks", Emit: emit})
	if !l.Success {
		return l, nil
	}
	left := func() int {
		count := 0
		for _, nm := range names {
			f := map[string][]string{"label": {"com.docker.stack.namespace=" + nm}}
			svcs, err := w.list(ctx, "/services", f)
			if err != nil {
				return 0
			}
			nets, err := w.D.RawNetworks(ctx, f)
			if err != nil {
				return 0
			}
			for _, sv := range svcs {
				if Labels(at(sv, "Spec", "Labels"))["com.docker.stack.namespace"] == nm {
					count++
				}
			}
			for _, nt := range nets {
				if nt.Labels["com.docker.stack.namespace"] == nm {
					count++
				}
			}
		}
		return count
	}
	until := time.Now().Add(60 * time.Second)
	k := left()
	for k > 0 && time.Now().Before(until) && ctx.Err() == nil {
		time.Sleep(500 * time.Millisecond)
		k = left()
	}
	if k > 0 {
		l.Stdout += fmt.Sprintf("\nThe swarm is still removing %d service(s) or network(s) of it after a minute\n", k)
	} else {
		l.Stdout += "\nEvery service and network of it is gone\n"
	}
	l.EndTS = proc.Now()
	return l, nil
}

func cutRunes(s string, k int) string {
	r := []rune(s)
	if len(r) > k {
		return string(r[:k])
	}
	return s
}

// Stacks are the stacks the services' labels name.
func Stacks(services []M) []map[string]any {
	by := map[string]int{}
	var order []string
	for _, sv := range services {
		if ns := Labels(at(sv, "Spec", "Labels"))["com.docker.stack.namespace"]; ns != "" {
			if by[ns] == 0 {
				order = append(order, ns)
			}
			by[ns]++
		}
	}
	out := []map[string]any{}
	for _, nm := range order {
		out = append(out, map[string]any{"name": nm, "services": by[nm], "orchestrator": "Swarm"})
	}
	return out
}

// Names maps ids to names (services by Spec.Name, nodes by Description.Hostname).
func Names(xs []M, field ...string) map[string]string {
	out := map[string]string{}
	for _, x := range xs {
		out[s(x["ID"])] = s(at(x, field...))
	}
	return out
}

// SortTasks is newest first.
func SortTasks(ts []Task) {
	sort.SliceStable(ts, func(i, j int) bool { return ts[i].Updated > ts[j].Updated })
}
