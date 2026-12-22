package upgrade

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/mako-code/vigil/agent/internal/dockerx"
	"github.com/mako-code/vigil/agent/internal/proc"
)

// CreateSpec is the container a swap makes.
type CreateSpec struct {
	Name    string
	Body    map[string]any
	Connect []Connect
}

// Connect is a network to connect after the container is made.
type Connect struct {
	Network string
	Config  map[string]any
}

func same(a, b any) bool {
	x, _ := json.Marshal(a)
	y, _ := json.Marshal(b)
	return string(x) == string(y)
}

var shortID = regexp.MustCompile(`^[0-9a-f]{12}$`)
var nsMode = regexp.MustCompile(`^(host|none|container:)`)

func strs(v any) []string {
	a, _ := v.([]any)
	var out []string
	for _, x := range a {
		if t, ok := x.(string); ok {
			out = append(out, t)
		}
	}
	return out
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
	case []any:
		return true
	case map[string]any:
		return true
	}
	return true
}

// RecreateSpec is the container the swap makes: image in place of the old one, everything set on the old one kept;
// what the old container got from its image is left to the new image.
func RecreateSpec(old *ContainerInspect, oldImage map[string]any, image string) CreateSpec {
	c := old.Config
	img := oldImage
	if img == nil {
		img = map[string]any{}
	}
	imgEnv := map[string]bool{}
	for _, e := range strs(img["Env"]) {
		imgEnv[e] = true
	}
	imgLabels := labels(img["Labels"])
	env := []string{}
	for _, e := range strs(c["Env"]) {
		if !imgEnv[e] {
			env = append(env, e)
		}
	}
	lab := map[string]string{}
	for k, v := range labels(c["Labels"]) {
		if iv, ok := imgLabels[k]; !ok || iv != v {
			lab[k] = v
		}
	}
	body := map[string]any{"Image": image, "Env": env, "Labels": lab, "Tty": c["Tty"] == true, "OpenStdin": c["OpenStdin"] == true}
	if !same(c["Cmd"], img["Cmd"]) && truthy(c["Cmd"]) {
		body["Cmd"] = c["Cmd"]
	}
	if !same(c["Entrypoint"], img["Entrypoint"]) && truthy(c["Entrypoint"]) {
		body["Entrypoint"] = c["Entrypoint"]
	}
	if w := s(c["WorkingDir"]); w != "" && w != s(img["WorkingDir"]) {
		body["WorkingDir"] = w
	}
	if u := s(c["User"]); u != "" && u != s(img["User"]) {
		body["User"] = u
	}
	if truthy(c["Healthcheck"]) && !same(c["Healthcheck"], img["Healthcheck"]) {
		body["Healthcheck"] = c["Healthcheck"]
	}
	if s(c["StopSignal"]) != "" {
		body["StopSignal"] = c["StopSignal"]
	}
	if v, ok := c["StopTimeout"]; ok && v != nil {
		body["StopTimeout"] = v
	}
	if h := s(c["Hostname"]); h != "" && !(shortID.MatchString(h) && strings.HasPrefix(old.ID, h)) {
		body["Hostname"] = h
	}
	if dn := s(c["Domainname"]); dn != "" {
		body["Domainname"] = dn
	}
	exposed := map[string]any{}
	for p, v := range m(c["ExposedPorts"]) {
		if _, ok := m(img["ExposedPorts"])[p]; !ok {
			exposed[p] = v
		}
	}
	if len(exposed) > 0 {
		body["ExposedPorts"] = exposed
	}
	host := map[string]any{}
	for k, v := range old.HostConfig {
		host[k] = v
	}
	named := map[string]bool{}
	for _, b := range strs(host["Binds"]) {
		parts := strings.Split(b, ":")
		if len(parts) > 1 {
			named[parts[1]] = true
		}
	}
	mounts, _ := host["Mounts"].([]any)
	for _, x := range mounts {
		if t := s(m(x)["Target"]); t != "" {
			named[t] = true
		}
	}
	binds := strs(host["Binds"])
	extra := false
	for _, mt := range old.Mounts {
		if mt.Type == "volume" && mt.Name != "" && !named[mt.Destination] {
			b := mt.Name + ":" + mt.Destination
			if mt.RW != nil && !*mt.RW {
				b += ":ro"
			}
			binds = append(binds, b)
			extra = true
		}
	}
	if extra {
		host["Binds"] = binds
	}
	body["HostConfig"] = host
	mode := s(host["NetworkMode"])
	var connect []Connect
	endpoint := func(n map[string]any) map[string]any {
		e := map[string]any{}
		var aliases []string
		for _, a := range strs(n["Aliases"]) {
			if !strings.HasPrefix(old.ID, a) {
				aliases = append(aliases, a)
			}
		}
		if len(aliases) > 0 {
			e["Aliases"] = aliases
		}
		if ipam := m(n["IPAMConfig"]); ipam != nil {
			keep := false
			for _, v := range ipam {
				if a, ok := v.([]any); ok {
					if len(a) > 0 {
						keep = true
					}
				} else if truthy(v) {
					keep = true
				}
			}
			if keep {
				e["IPAMConfig"] = ipam
			}
		}
		if l := strs(n["Links"]); len(l) > 0 {
			e["Links"] = l
		}
		if d := m(n["DriverOpts"]); len(d) > 0 {
			e["DriverOpts"] = d
		}
		return e
	}
	if !nsMode.MatchString(mode) {
		names := make([]string, 0, len(old.NetworkSettings.Networks))
		for n := range old.NetworkSettings.Networks {
			names = append(names, n)
		}
		first := ""
		for _, n := range names {
			if n == mode || (mode == "default" && n == "bridge") {
				first = n
				break
			}
		}
		if first == "" && len(names) > 0 {
			first = names[0]
		}
		if first != "" {
			body["NetworkingConfig"] = map[string]any{"EndpointsConfig": map[string]any{first: endpoint(old.NetworkSettings.Networks[first])}}
		}
		for _, n := range names {
			if n != first {
				connect = append(connect, Connect{n, endpoint(old.NetworkSettings.Networks[n])})
			}
		}
	}
	return CreateSpec{Name: strings.TrimPrefix(old.Name, "/"), Body: body, Connect: connect}
}

// AgentConnected is what a new agent says when it is connected to Core.
var AgentConnected = regexp.MustCompile(`Connected to Core at |Core connected from |Core connected on the local socket`)

var dbFiles = []string{"vigil.db", "vigil.db-wal", "vigil.db-shm"}

func say(t string) { fmt.Printf("%s %s\n", time.Now().UTC().Format("2006-01-02T15:04:05.000Z"), t) }

func copyFile(from, to string) error {
	in, err := os.Open(from)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(to, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o600)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		return err
	}
	return out.Close()
}

func exists(p string) bool { _, err := os.Stat(p); return err == nil }

// keepDatabase copies the database aside, whole or not at all: a copy cut short (a full disk) is removed.
func keepDatabase(dataDir, before string) error {
	// what an earlier upgrade left there would be put back with this one's files
	if err := os.RemoveAll(before); err != nil {
		return err
	}
	if err := os.MkdirAll(before, 0o700); err != nil {
		return err
	}
	for _, f := range dbFiles {
		if !exists(filepath.Join(dataDir, f)) {
			continue
		}
		if err := copyFile(filepath.Join(dataDir, f), filepath.Join(before, f)); err != nil {
			_ = os.RemoveAll(before)
			return err
		}
	}
	return nil
}

// restoreDatabase moves the copy back. A move needs no room on a full disk, and leaves the copy there when it fails.
func restoreDatabase(dataDir, before string) error {
	for _, f := range dbFiles {
		from, to := filepath.Join(before, f), filepath.Join(dataDir, f)
		if !exists(from) {
			if err := os.Remove(to); err != nil && !os.IsNotExist(err) {
				return err
			}
			continue
		}
		if err := os.Rename(from, to); err != nil {
			return err
		}
	}
	return os.RemoveAll(before)
}

// Helper is `vigil-agent upgrade-helper`: it swaps the container the plan names for one on the new image, waits for the
// new one to prove itself, and rolls back when it does not. It ends with one RESULT line; the exit code says how.
func Helper() int {
	var plan Plan
	if err := json.Unmarshal([]byte(os.Getenv("VIGIL_UPGRADE_PLAN")), &plan); err != nil || plan.Container == "" || plan.Name == "" || plan.Image == "" || plan.Version == "" {
		why := "incomplete"
		if err != nil {
			why = err.Error()
		}
		b, _ := json.Marshal(Result{Why: "The helper was given no plan it can read (" + why + ")", At: proc.Now()})
		fmt.Println(ResultMark + string(b))
		return 2
	}
	d, err := dockerx.Connect()
	if err != nil {
		b, _ := json.Marshal(Result{Why: "The helper stopped: " + err.Error(), Version: plan.Version, At: proc.Now()})
		fmt.Println(ResultMark + string(b))
		return 1
	}
	return helper(context.Background(), d, plan)
}

func helper(ctx context.Context, d *dockerx.Client, plan Plan) int {
	keepName := plan.Name + "-before-upgrade"
	before := ""
	if plan.DataDir != "" {
		before = filepath.Join(plan.DataDir, "upgrade", "before")
	}
	finish := func(ok bool, rolledBack *bool, why string) int {
		res := Result{OK: ok, RolledBack: rolledBack, Why: why, Version: plan.Version, At: proc.Now()}
		b, _ := json.Marshal(res)
		if plan.Kind == "core" && plan.DataDir != "" {
			dir := filepath.Join(plan.DataDir, "upgrade")
			if err := os.MkdirAll(dir, 0o700); err == nil {
				if err := os.WriteFile(filepath.Join(dir, "result.json"), b, 0o600); err != nil {
					say("Could not write the result beside the database: " + err.Error())
				}
			}
		}
		fmt.Println(ResultMark + string(b))
		if ok {
			return 0
		}
		return 1
	}
	yes, no := true, false
	grace := plan.GraceMS
	if grace == 0 {
		grace = 2000
	}
	time.Sleep(time.Duration(grace) * time.Millisecond)
	req := func(method, path string, q map[string]string, body any) error {
		qs := dockerx.Q()
		for k, v := range q {
			qs.Set(k, v)
		}
		return d.JSON(ctx, dockerx.Req{Method: method, Path: path, Query: qs, Body: body, Kind: "container"}, nil)
	}
	var old ContainerInspect
	if err := d.JSON(ctx, dockerx.Req{Path: "/containers/" + dockerx.Esc(plan.Container) + "/json", Kind: "container"}, &old); err != nil {
		return finish(false, &no, "The helper stopped: "+err.Error())
	}
	var oldImage struct {
		Config map[string]any `json:"Config"`
	}
	_ = d.JSON(ctx, dockerx.Req{Path: "/images/" + dockerx.Esc(old.Image) + "/json", Kind: "image"}, &oldImage)
	spec := RecreateSpec(&old, oldImage.Config, plan.Image)
	lab, _ := spec.Body["Labels"].(map[string]string)
	delete(lab, UpgradedFromLabel)
	if plan.From != "" {
		lab[UpgradedFromLabel] = plan.From
	}
	spec.Body["Labels"] = lab
	say("Upgrading " + plan.Name + " to " + plan.Version + " (" + plan.Image + ")")
	var stale ContainerInspect
	if d.JSON(ctx, dockerx.Req{Path: "/containers/" + dockerx.Esc(keepName) + "/json", Kind: "container"}, &stale) == nil && stale.ID != old.ID {
		say("Removing " + keepName + ", left by an earlier upgrade")
		_ = req("DELETE", "/containers/"+dockerx.Esc(stale.ID), map[string]string{"force": "true"}, nil)
	}
	newID := ""
	// the copy is whole: before that the database was never touched, and there is nothing to put back
	copied := false
	rollback := func(why string) int {
		say("Rolling back: " + why)
		if newID != "" {
			_ = req("POST", "/containers/"+dockerx.Esc(newID)+"/stop", map[string]string{"t": "10"}, nil)
			if err := req("DELETE", "/containers/"+dockerx.Esc(newID), map[string]string{"force": "true"}, nil); err != nil {
				say("Could not remove the new container: " + err.Error())
				var left ContainerInspect
				if d.JSON(ctx, dockerx.Req{Path: "/containers/" + dockerx.Esc(newID) + "/json", Kind: "container"}, &left) == nil && left.State.Running {
					// it may have the database open: nothing is put back under it, nor a second one started beside it
					return finish(false, &no, why+". The new container still runs and could not be removed ("+err.Error()+"), so the old one, "+keepName+", was not started")
				}
			}
		}
		if copied {
			if err := restoreDatabase(plan.DataDir, before); err != nil {
				say("Could not put the database back: " + err.Error())
				why += ". The database could not be put back (" + err.Error() + "): its copy is in " + before
			} else {
				say("Put the database back as it was before")
			}
		}
		// asked of Docker, not remembered: a rename that was refused never happened, one whose answer was lost did
		var now ContainerInspect
		if err := d.JSON(ctx, dockerx.Req{Path: "/containers/" + dockerx.Esc(old.ID) + "/json", Kind: "container"}, &now); err != nil || strings.TrimPrefix(now.Name, "/") != plan.Name {
			if err := req("POST", "/containers/"+dockerx.Esc(old.ID)+"/rename", map[string]string{"name": plan.Name}, nil); err != nil {
				// running under the wrong name is better than not running
				say("Could not give the old container its name back: " + err.Error())
				why += ". The old container could not be given its name back (" + err.Error() + "): it is " + keepName
			}
		}
		if err := req("POST", "/containers/"+dockerx.Esc(old.ID)+"/start", nil, nil); err != nil && dockerx.Status(err) != 304 {
			return finish(false, &no, why+". The old container could not be started again: "+err.Error())
		}
		say("Started the old container again as " + plan.Name)
		return finish(false, &yes, why)
	}
	say("Stopping " + plan.Name)
	if err := req("POST", "/containers/"+dockerx.Esc(old.ID)+"/stop", map[string]string{"t": "20"}, nil); err != nil && dockerx.Status(err) != 304 {
		return rollback("The old container did not stop: " + err.Error())
	}
	if err := req("POST", "/containers/"+dockerx.Esc(old.ID)+"/rename", map[string]string{"name": keepName}, nil); err != nil {
		return rollback("The old container could not be kept aside: " + err.Error())
	}
	say("Kept the old container, stopped, as " + keepName)
	if plan.Kind == "core" && plan.DataDir != "" {
		if err := keepDatabase(plan.DataDir, before); err != nil {
			return rollback("The database could not be copied aside: " + err.Error())
		}
		copied = true
		_ = os.Remove(filepath.Join(plan.DataDir, "upgrade", "result.json"))
		say("Copied the database to " + before)
	}
	var made struct {
		ID string `json:"Id"`
	}
	if err := d.JSON(ctx, dockerx.Req{Method: "POST", Path: "/containers/create", Query: dockerx.Q("name", spec.Name), Body: spec.Body, Kind: "image"}, &made); err != nil {
		return rollback("The new container did not start: " + err.Error())
	}
	newID = made.ID
	for _, n := range spec.Connect {
		if err := d.JSON(ctx, dockerx.Req{Method: "POST", Path: "/networks/" + dockerx.Esc(n.Network) + "/connect", Body: map[string]any{"Container": newID, "EndpointConfig": n.Config}, Kind: "network"}, nil); err != nil {
			return rollback("The new container did not start: " + err.Error())
		}
	}
	if err := req("POST", "/containers/"+dockerx.Esc(newID)+"/start", nil, nil); err != nil {
		return rollback("The new container did not start: " + err.Error())
	}
	say("Started " + plan.Name + " on " + plan.Image)
	deadline := time.Now().Add(time.Duration(plan.TimeoutS) * time.Second)
	tail := func(id string) string {
		var lines []string
		for _, l := range strings.Split(Logs(ctx, d, id, 30, false), "\n") {
			if l != "" {
				lines = append(lines, l)
			}
		}
		if len(lines) > 8 {
			lines = lines[len(lines)-8:]
		}
		if len(lines) == 0 {
			return ""
		}
		return ". Its last lines:\n" + strings.Join(lines, "\n")
	}
	for {
		var st ContainerInspect
		if d.JSON(ctx, dockerx.Req{Path: "/containers/" + dockerx.Esc(newID) + "/json", Kind: "container"}, &st) != nil || !st.State.Running {
			code := "?"
			if st.ID != "" {
				code = fmt.Sprint(st.State.ExitCode)
			}
			return rollback("The new container stopped (exit code " + code + ")" + tail(newID))
		}
		if plan.Kind == "agent" {
			if AgentConnected.MatchString(Logs(ctx, d, newID, 400, false)) {
				break
			}
		} else {
			ok, version := coreHealth(newID, plan.Port)
			if ok && version == plan.Version {
				break
			}
			if ok && version != "" && version != plan.Version {
				return rollback("The new Core says it is " + version + ", not " + plan.Version)
			}
		}
		if time.Now().After(deadline) {
			what := "The new agent did not connect to Core"
			if plan.Kind != "agent" {
				what = "The new Core's health check did not answer"
			}
			return rollback(fmt.Sprintf("%s within %d s%s", what, plan.TimeoutS, tail(newID)))
		}
		time.Sleep(1500 * time.Millisecond)
	}
	if plan.Kind == "agent" {
		say("The new agent " + plan.Version + " is connected to Core")
	} else {
		say("The new Core " + plan.Version + " answers its health check")
	}
	if err := req("DELETE", "/containers/"+dockerx.Esc(old.ID), map[string]string{"force": "true"}, nil); err != nil {
		say("Could not remove the old container " + keepName + ": " + err.Error())
	}
	if before != "" {
		_ = os.RemoveAll(before)
	}
	say("Removed the old container " + keepName)
	return finish(true, nil, "")
}

// coreHealth asks Core's /health inside the new container, by `docker exec` (the helper has no network of its own).
func coreHealth(id string, port int) (bool, string) {
	if port == 0 {
		port = 9120
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	script := fmt.Sprintf("fetch('http://127.0.0.1:%d/health').then(r=>r.json()).then(j=>console.log(JSON.stringify(j))).catch(()=>console.log('{}'))", port)
	cmd := exec.CommandContext(ctx, "docker", "exec", id, "node", "-e", script)
	cmd.Env = proc.CleanEnv()
	out, err := cmd.Output()
	if err != nil {
		return false, ""
	}
	lines := strings.Split(strings.TrimSpace(string(out)), "\n")
	for i := len(lines) - 1; i >= 0; i-- {
		l := strings.TrimSpace(lines[i])
		if strings.HasPrefix(l, "{") {
			var h struct {
				OK      bool   `json:"ok"`
				Version string `json:"version"`
			}
			if json.Unmarshal([]byte(l), &h) == nil {
				return h.OK, h.Version
			}
			return false, ""
		}
	}
	return false, ""
}
