// Package swarm is swarm management through a manager node:
// nodes, services, tasks, stacks, configs and secrets. Configs and secrets are immutable in Docker: RotateSteps says how
// one gets new data.
package swarm

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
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
	"github.com/mako-code/vigil/agent/internal/safe"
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

// wanted says whether the swarm still wants a task to run (or to come to run).
func wanted(t M) bool {
	switch s(t["DesiredState"]) {
	case "shutdown", "remove", "rejected", "failed", "complete", "orphaned":
		return false
	}
	return true
}

// MapService is a service with its tasks counted: Docker's own count where the engine gives one, else counted as the
// docker CLI did before engines had it (a global service wants the tasks the swarm made, not one for every node: a
// placement or a drained node leaves some out).
func MapService(x M, tasks []M) Service {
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
	running, completed, wants := 0, 0, 0
	for _, t := range tasks {
		if s(t["ServiceID"]) != s(x["ID"]) {
			continue
		}
		if wanted(t) {
			wants++
		}
		switch s(at(t, "Status", "State")) {
		case "running":
			running++
		case "complete":
			completed++
		}
	}
	status := o(x["ServiceStatus"])
	if status != nil {
		running = int(n(status["RunningTasks"]))
		wants = int(n(status["DesiredTasks"]))
	}
	desired := float64(wants)
	switch kind {
	case "replicated":
		desired = n(at(mode, "Replicated", "Replicas"))
	case "replicated-job":
		desired = n(at(mode, "ReplicatedJob", "TotalCompletions"))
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
	if err = w.D.JSON(ctx, dockerx.Req{Path: "/services", Query: dockerx.Q("status", "true"), Kind: "swarm"}, &services); err != nil {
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

// refKeys are where a service's spec names its configs (or secrets).
func refKeys(kind string) (list, id, name string) {
	if kind == "secret" {
		return "Secrets", "SecretID", "SecretName"
	}
	return "Configs", "ConfigID", "ConfigName"
}

// repoint moves every reference to one of these ids or names (of) in a service onto toID, with the service as it is at
// that moment: one that changed meanwhile is read again. It says whether the service had any.
func (w *Swarm) repoint(ctx context.Context, kind, service string, of func(id, name string) bool, toID, toName string) (bool, error) {
	K, IDK, NAMEK := refKeys(kind)
	for try := 0; ; try++ {
		var sv M
		if err := w.D.JSON(ctx, dockerx.Req{Path: "/services/" + dockerx.Esc(service), Kind: "service"}, &sv); err != nil {
			if dockerx.IsNotFound(err) {
				return false, nil
			}
			return false, err
		}
		spec := o(sv["Spec"])
		uses := false
		for _, r := range a(at(spec, "TaskTemplate", "ContainerSpec", K)) {
			ro := o(r)
			if of(s(ro[IDK]), s(ro[NAMEK])) {
				ro[IDK], ro[NAMEK] = toID, toName
				uses = true
			}
		}
		if !uses {
			return false, nil
		}
		err := w.UpdateService(ctx, service, at(sv, "Version", "Index"), spec)
		if err == nil {
			return true, nil
		}
		if try >= 5 || ctx.Err() != nil {
			return false, err
		}
		time.Sleep(300 * time.Millisecond)
	}
}

// settleQuiet is how long a service whose update says nothing (no tasks to replace) is watched before it counts as settled.
const settleQuiet = 10 * time.Second

// settleNowhere is how long a task the swarm finds no node for is waited for once the one before it had its time to stop:
// an update waits for it for ever. settleMax
// is how long an update is waited for at all. Core waits longer than both moves of a rotation (modules/swarm.ts).
var settleNowhere, settleMax = 30 * time.Second, 10 * time.Minute

// nowhere is why the swarm has no node for a task of a service it wants to run ("" when it has one for each).
func (w *Swarm) nowhere(ctx context.Context, service string) string {
	tasks, err := w.list(ctx, "/tasks", map[string][]string{"service": {service}, "desired-state": {"running"}})
	if err != nil {
		return ""
	}
	for _, t := range tasks {
		if s(at(t, "Status", "State")) == "pending" {
			if why := s(at(t, "Status", "Err")); why != "" {
				return why
			}
		}
	}
	return ""
}

// settle waits until the swarm is done with a service's last update, and says why it did not take it ("" when it did).
func (w *Swarm) settle(ctx context.Context, service string) (string, error) {
	quiet, end := time.Now().Add(settleQuiet), time.Now().Add(settleMax)
	var stuck time.Time
	grace := 10 * time.Second
	for {
		why := w.nowhere(ctx, service)
		switch now := time.Now(); {
		case why == "":
			stuck = time.Time{}
		case stuck.IsZero():
			stuck = now
		case now.Sub(stuck) > settleNowhere+grace:
			return "a task of it has no node to run on: " + why, nil
		}
		if time.Now().After(end) {
			return fmt.Sprintf("its update was not through after %.0f minutes", settleMax.Minutes()), nil
		}
		var sv M
		if err := w.D.JSON(ctx, dockerx.Req{Path: "/services/" + dockerx.Esc(service), Kind: "service"}, &sv); err != nil {
			if dockerx.IsNotFound(err) {
				return "", nil
			}
			return "", err
		}
		if g := at(sv, "Spec", "TaskTemplate", "ContainerSpec", "StopGracePeriod"); g != nil {
			grace = time.Duration(n(g))
		}
		switch st := s(at(sv, "UpdateStatus", "State")); st {
		case "completed":
			return "", nil
		case "paused", "rollback_paused", "rollback_completed":
			return or(s(at(sv, "UpdateStatus", "Message")), strings.ReplaceAll(st, "_", " ")), nil
		case "":
			if time.Now().After(quiet) {
				return "", nil
			}
		}
		select {
		case <-ctx.Done():
			return "", ctx.Err()
		case <-time.After(500 * time.Millisecond):
		}
	}
}

// anchor updates a service with the spec it has: nothing of it restarts, and what `docker service rollback` goes back to
// is that spec, not one that names a copy about to be removed.
func (w *Swarm) anchor(ctx context.Context, service string) error {
	for try := 0; ; try++ {
		var sv M
		if err := w.D.JSON(ctx, dockerx.Req{Path: "/services/" + dockerx.Esc(service), Kind: "service"}, &sv); err != nil {
			if dockerx.IsNotFound(err) {
				return nil
			}
			return err
		}
		err := w.UpdateService(ctx, service, at(sv, "Version", "Index"), o(sv["Spec"]))
		if err == nil || try >= 5 || ctx.Err() != nil {
			return err
		}
		time.Sleep(300 * time.Millisecond)
	}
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

const copyMark = "-vigil-rotate-"

// copyBase is what a rotation's copies of name are called before their mark: Docker takes 64 characters, so a long name
// is shortened, and stays one of its own by a piece of its hash.
func copyBase(name string) string {
	if len(name)+len(copyMark)+len(stamp()) <= 64 {
		return name
	}
	h := sha256.Sum256([]byte(name))
	return name[:32] + "-" + hex.EncodeToString(h[:4])
}

func isCopyOf(ref, name string) bool {
	i := strings.LastIndex(ref, copyMark)
	return i > 0 && ref[:i] == copyBase(name)
}

// RotateSteps is fleet.swarm.rotate. A config or secret cannot be changed, and the services name it: a copy with the new
// data is made, the services move to it, the original is made again with the new data, and the services move back. Each
// move is waited for: a service that does not take the new data rolls back to the original, which is still there, and the
// rotation ends with everything as it was. Nothing a service could go back to is removed while it could.
func (w *Swarm) RotateSteps(ctx context.Context, kind, name, data string, emit proc.Emit) []proc.Log {
	logs := []proc.Log{}
	var say func(string)
	step := func(stage, command string, fn func() error) bool {
		t0 := proc.Now()
		emit(proc.StageEvent(stage, command))
		out := ""
		say = func(t string) {
			out += t + "\n"
			emit(proc.OutEvent(t + "\n"))
		}
		err := fn()
		l := proc.Log{Stage: stage, Command: command, Stdout: out, Success: err == nil, StartTS: t0, EndTS: proc.Now()}
		if err != nil {
			l.Stderr = dockerx.Words(err)
			emit(proc.ErrEvent(l.Stderr + "\n"))
		}
		emit(proc.EndEvent(l.Success))
		logs = append(logs, l)
		return l.Success
	}
	// a cancelled rotation still puts right what it began
	bg := context.WithoutCancel(ctx)
	var orig M
	var tmpID, tmpName string
	var users []string // the services that use it, by id
	called := map[string]string{}
	labels := func() M {
		if l := o(at(orig, "Spec", "Labels")); l != nil {
			return l
		}
		return M{}
	}
	ours := func(id, ref string) bool { return id == s(orig["ID"]) || isCopyOf(ref, name) }
	copied := func(id, _ string) bool { return id == tmpID }
	names := func(ids []string) string {
		var out []string
		for _, id := range ids {
			out = append(out, called[id])
		}
		return strings.Join(out, ", ")
	}
	// move points the services at a config and waits until each settled; refused are those that did not take it
	move := func(ctx context.Context, of func(id, name string) bool, toID, toName string) (refused []string, err error) {
		var moved []string
		for _, id := range users {
			did, err := w.repoint(ctx, kind, id, of, toID, toName)
			if err != nil {
				return nil, fmt.Errorf("%s: %w", called[id], err)
			}
			if did {
				moved = append(moved, id)
			}
		}
		if len(moved) == 0 {
			return nil, nil
		}
		say("Updating " + names(moved))
		for _, id := range moved {
			why, err := w.settle(ctx, id)
			if err != nil {
				return refused, fmt.Errorf("%s: %w", called[id], err)
			}
			if why != "" {
				say(called[id] + " did not take it: " + why)
				refused = append(refused, id)
			}
		}
		return refused, nil
	}
	// back has every service on a config or secret that stays, with nothing left that names the copy, and removes the copy
	back := func(toID, toName string) error {
		for _, id := range users {
			if _, err := w.repoint(bg, kind, id, copied, toID, toName); err != nil {
				return fmt.Errorf("%s still uses %s: %w", called[id], tmpName, err)
			}
			if err := w.anchor(bg, id); err != nil {
				return fmt.Errorf("%s still uses %s: %w", called[id], tmpName, err)
			}
		}
		return w.Remove(bg, kind, tmpID)
	}
	if !step("Make a temporary copy", "docker "+kind+" create", func() error {
		var err error
		if orig, err = w.find(ctx, kind, name); err != nil {
			return err
		}
		services, err := w.list(ctx, "/services", nil)
		if err != nil {
			return err
		}
		K, IDK, NAMEK := refKeys(kind)
		for _, sv := range services {
			for _, r := range a(at(sv, "Spec", "TaskTemplate", "ContainerSpec", K)) {
				if ours(s(o(r)[IDK]), s(o(r)[NAMEK])) {
					users = append(users, s(sv["ID"]))
					called[s(sv["ID"])] = s(at(sv, "Spec", "Name"))
					break
				}
			}
		}
		tmpName = copyBase(name) + copyMark + stamp()
		if tmpID, err = w.Create(ctx, kind, tmpName, data, labels(), at(orig, "Spec", "Templating")); err != nil {
			return err
		}
		say("Created " + tmpName + " with the new data")
		return nil
	}) {
		return logs
	}
	if !step("Move services to the copy", fmt.Sprintf("docker service update --%s-rm %s --%s-add %s", kind, name, kind, tmpName), func() error {
		if len(users) == 0 {
			say("No service uses " + name)
			return nil
		}
		refused, err := move(ctx, ours, tmpID, tmpName)
		if err == nil && len(refused) == 0 {
			say("Moved " + names(users))
			return nil
		}
		if err == nil {
			err = fmt.Errorf("%s does not run with the new data, so %s keeps the data it had", names(refused), name)
		}
		if berr := back(s(orig["ID"]), name); berr != nil {
			return fmt.Errorf("%w. %w. Rotate it again to put that right", err, berr)
		}
		say("Every service uses " + name + " as it was; removed " + tmpName)
		return err
	}) {
		return logs
	}
	var newID string
	if !step("Recreate with the new data", fmt.Sprintf("docker %s rm %s && docker %s create %s", kind, name, kind, name), func() error {
		if err := w.Remove(bg, kind, s(orig["ID"])); err != nil {
			if berr := back(s(orig["ID"]), name); berr != nil {
				return fmt.Errorf("%w. %w", err, berr)
			}
			return fmt.Errorf("%w. %s keeps the data it had", err, name)
		}
		var err error
		for try := 0; try < 5; try++ {
			if newID, err = w.Create(bg, kind, name, data, labels(), at(orig, "Spec", "Templating")); err == nil {
				say(name + " holds the new data")
				return nil
			}
			time.Sleep(time.Second)
		}
		return fmt.Errorf("%s could not be made again: %w. The services run with the new data in %s: make %s again with it, then rotate it once more", name, err, tmpName, name)
	}) {
		return logs
	}
	step("Move services back", fmt.Sprintf("docker service update --%s-rm %s --%s-add %s", kind, tmpName, kind, name), func() error {
		refused, err := move(bg, copied, newID, name)
		if err != nil {
			return fmt.Errorf("%w. %s is kept: a service may still use it", err, tmpName)
		}
		if len(refused) > 0 {
			return fmt.Errorf("%s did not take the last update. %s, with the same data, is kept for it: rotate it once more when the service is well again", names(refused), tmpName)
		}
		if err := back(newID, name); err != nil {
			return err
		}
		if len(users) == 0 {
			say("Nothing to move back; removed " + tmpName)
		} else {
			say("Moved " + names(users) + " back; removed " + tmpName)
		}
		// copies an earlier rotation left, which nothing uses any more, go too (Docker keeps one that is used)
		if list, err := w.list(bg, "/"+kind+"s", nil); err == nil {
			for _, c := range list {
				if isCopyOf(s(at(c, "Spec", "Name")), name) {
					_ = w.Remove(bg, kind, s(c["ID"]))
				}
			}
		}
		return nil
	})
	return logs
}

// TTY says whether a service's containers have a terminal: their log is raw then, without frames.
func (w *Swarm) TTY(ctx context.Context, id string) (bool, error) {
	var sv M
	if err := w.D.JSON(ctx, dockerx.Req{Path: "/services/" + dockerx.Esc(id), Kind: "service"}, &sv); err != nil {
		return false, err
	}
	return b(at(sv, "Spec", "TaskTemplate", "ContainerSpec", "TTY")), nil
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
	safe.Go(func() {
		defer close(ch)
		for {
			buf := make([]byte, 64*1024)
			k, err := res.Body.Read(buf)
			select {
			case ch <- chunk{buf[:k], err}:
			case <-rctx.Done():
				return
			}
			if err != nil {
				return
			}
		}
	})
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
