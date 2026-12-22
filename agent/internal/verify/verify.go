// Package verify is whether what a deploy started is up. Containers are watched
// for the app's verify window: one restarting (or restarted since the watch began), exited non-zero, or unhealthy
// fails it at once; one still starting is waited for; a one-shot that exited 0 passes; one running settles once it ran
// a few seconds without a restart. Then the health URL, when there is one, is asked from this server. Swarm services
// are watched until their update completed and their tasks reach the replicas they want. The result is one Log,
// stage "Verify", that says what was seen.
package verify

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"regexp"
	"strings"
	"time"

	"github.com/mako-code/vigil/agent/internal/dockerx"
	"github.com/mako-code/vigil/agent/internal/probe"
	"github.com/mako-code/vigil/agent/internal/proc"
	"github.com/mako-code/vigil/agent/internal/text"
)

// SettleMS is how long a running container must keep running (without a restart) before it counts as up.
const SettleMS = 5000

const pollMS = 700

// Spec is a VerifySpec.
type Spec struct {
	Seconds      float64  `json:"seconds"`
	HealthURL    string   `json:"health_url,omitempty"`
	HealthExpect string   `json:"health_expect,omitempty"`
	Rollback     bool     `json:"rollback,omitempty"`
	Ignore       []string `json:"ignore,omitempty"`
}

// Seen is one container's state as the watch needs it.
type Seen struct {
	ID         string
	Name       string
	Service    string
	Status     string
	Restarting bool
	ExitCode   int
	Restarts   int
	StartedAt  int64
	Health     string
}

func sleep(ctx context.Context, ms int64) {
	t := time.NewTimer(time.Duration(ms) * time.Millisecond)
	defer t.Stop()
	select {
	case <-t.C:
	case <-ctx.Done():
	}
}

type rawInspect struct {
	ID     string `json:"Id"`
	Name   string `json:"Name"`
	Config struct {
		Labels map[string]string `json:"Labels"`
	} `json:"Config"`
	State struct {
		Status     string  `json:"Status"`
		Restarting bool    `json:"Restarting"`
		ExitCode   float64 `json:"ExitCode"`
		StartedAt  string  `json:"StartedAt"`
		Health     *struct {
			Status string `json:"Status"`
		} `json:"Health"`
	} `json:"State"`
	RestartCount float64 `json:"RestartCount"`
}

// Inspect reads containers by `docker inspect`; gone ones are left out.
func Inspect(ctx context.Context, ids []string) []Seen {
	if len(ids) == 0 {
		return nil
	}
	var raw []rawInspect
	out, err := proc.Docker(ctx, append([]string{"inspect"}, ids...)...)
	if err != nil || json.Unmarshal([]byte(out), &raw) != nil {
		raw = nil
		for _, id := range ids {
			var one []rawInspect
			if o, err := proc.Docker(ctx, "inspect", id); err == nil && json.Unmarshal([]byte(o), &one) == nil {
				raw = append(raw, one...)
			}
		}
	}
	seen := make([]Seen, 0, len(raw))
	for _, c := range raw {
		name := strings.TrimPrefix(c.Name, "/")
		svc := c.Config.Labels["com.docker.compose.service"]
		if svc == "" {
			svc = name
		}
		st := c.State.Status
		if st == "" {
			st = "unknown"
		}
		s := Seen{ID: c.ID, Name: name, Service: strings.TrimPrefix(svc, "/"), Status: st, Restarting: c.State.Restarting, ExitCode: int(c.State.ExitCode), Restarts: int(c.RestartCount), StartedAt: dockerx.DateMs(c.State.StartedAt)}
		if c.State.Health != nil {
			s.Health = c.State.Health.Status
		}
		seen = append(seen, s)
	}
	return seen
}

// PsRow is one row of `docker compose ps --format json`.
type PsRow struct {
	ID      string
	Service string
}

// PsIDs reads compose ps as JSON: an array (older compose) or one object per line (newer).
func PsIDs(stdout string) ([]PsRow, error) {
	t := strings.TrimSpace(stdout)
	if t == "" {
		return nil, nil
	}
	type row struct {
		ID      string `json:"ID"`
		Id      string `json:"Id"` //nolint:revive // compose writes both
		Service string `json:"Service"`
	}
	var rows []row
	if strings.HasPrefix(t, "[") {
		if err := json.Unmarshal([]byte(t), &rows); err != nil {
			return nil, err
		}
	} else {
		for _, l := range strings.Split(t, "\n") {
			if l == "" {
				continue
			}
			var r row
			if err := json.Unmarshal([]byte(l), &r); err != nil {
				return nil, err
			}
			rows = append(rows, r)
		}
	}
	out := []PsRow{}
	for _, r := range rows {
		id := r.ID
		if id == "" {
			id = r.Id
		}
		if id != "" {
			out = append(out, PsRow{id, r.Service})
		}
	}
	return out, nil
}

type verdict struct {
	kind string
	why  string
}

func plural(n int, one, many string) string {
	if n == 1 {
		return one
	}
	return many
}

// judge is one container's state now, against the restart count it had when the watch began.
func judge(c Seen, baseline int, now int64, settleMS int64) verdict {
	restarted := c.Restarts - baseline
	if c.Restarting || (restarted > 0 && c.Status != "exited") {
		extra := ""
		if c.Restarts > 0 {
			extra = fmt.Sprintf(", restarted %d %s", c.Restarts, plural(c.Restarts, "time", "times"))
		}
		return verdict{"fail", fmt.Sprintf("%s is restarting (exit code %d%s)", c.Service, c.ExitCode, extra)}
	}
	if c.Status == "exited" || c.Status == "dead" {
		if c.ExitCode == 0 {
			return verdict{"ok", c.Service + " ran and exited 0"}
		}
		return verdict{"fail", fmt.Sprintf("%s exited with code %d", c.Service, c.ExitCode)}
	}
	if c.Health == "unhealthy" {
		return verdict{"fail", c.Service + " is unhealthy"}
	}
	if c.Status == "paused" {
		return verdict{"fail", c.Service + " is paused"}
	}
	if c.Status == "created" {
		return verdict{"wait", c.Service + " has not started"}
	}
	if c.Status != "running" {
		return verdict{"wait", c.Service + " is " + c.Status}
	}
	if c.Health == "starting" {
		return verdict{"wait", c.Service + " is starting (its health check has not passed yet)"}
	}
	if c.Health == "healthy" {
		return verdict{"ok", c.Service + " is healthy"}
	}
	up := now - c.StartedAt
	if up >= settleMS {
		return verdict{"ok", c.Service + " is running"}
	}
	return verdict{"wait", fmt.Sprintf("%s has run %d s", c.Service, int64(math.Max(0, math.Round(float64(up)/1000))))}
}

// Watch is what the watch looks at.
type Watch struct {
	List func() ([]Seen, error)
	What string
}

type logger struct {
	emit    proc.Emit
	command string
	start   int64
	out     strings.Builder
}

func (l *logger) say(line string) {
	l.out.WriteString(line + "\n")
	if l.emit != nil {
		l.emit(proc.OutEvent(line + "\n"))
	}
}

func (l *logger) end(success bool, why string) proc.Log {
	stderr := ""
	if !success && why != "" {
		stderr = why + "\n"
		if l.emit != nil {
			l.emit(proc.ErrEvent(stderr))
		}
	}
	if l.emit != nil {
		l.emit(proc.EndEvent(success))
	}
	return proc.Log{Stage: "Verify", Command: l.command, Stdout: l.out.String(), Stderr: stderr, Success: success, StartTS: l.start, EndTS: proc.Now()}
}

var startingWords = regexp.MustCompile(`starting|not started`)

func secs(start int64) int64 { return int64(math.Round(float64(proc.Now()-start) / 1000)) }

// WatchThenProbe watches, then asks the health URL; the Log says what was seen.
func WatchThenProbe(ctx context.Context, w Watch, v Spec, emit proc.Emit, redact []string) proc.Log {
	start := proc.Now()
	s := math.Max(0, v.Seconds)
	deadline := start + int64(s*1000)
	settle := int64(math.Min(SettleMS, s*1000))
	u := strings.TrimSpace(v.HealthURL)
	shown := ""
	if u != "" {
		shown = text.Redact(u, redact)
	}
	command := fmt.Sprintf("watch %s for up to %s s", w.What, num(s))
	if u != "" {
		command += ", then GET " + shown
	}
	l := &logger{emit: emit, command: command, start: start}
	if emit != nil {
		emit(proc.StageEvent("Verify", command))
	}
	baseline := map[string]int{}
	var last []verdict
	lastSaid := ""
	for {
		if ctx.Err() != nil {
			return l.end(false, "Cancelled")
		}
		now := proc.Now()
		seen, err := w.List()
		if err != nil {
			return l.end(false, "Could not read the containers: "+err.Error())
		}
		if len(seen) == 0 {
			return l.end(false, "No containers to watch: "+w.What+" started none")
		}
		for _, c := range seen {
			if _, ok := baseline[c.ID]; !ok {
				baseline[c.ID] = c.Restarts
			}
		}
		last = last[:0]
		for _, c := range seen {
			last = append(last, judge(c, baseline[c.ID], now, settle))
		}
		var failed *verdict
		for i := range last {
			if last[i].kind == "fail" {
				failed = &last[i]
				break
			}
		}
		if failed != nil {
			for _, x := range last {
				if x.kind != "fail" {
					l.say(x.why)
				}
			}
			// never its lines: a container's log is read with Logs, a run with View
			l.say("What it printed is in its log, on the app's Logs tab.")
			return l.end(false, fmt.Sprintf("%s, %d s after the deploy", failed.why, int64(math.Round(float64(now-start)/1000))))
		}
		var waiting []string
		for _, x := range last {
			if x.kind == "wait" {
				waiting = append(waiting, x.why)
			}
		}
		if len(waiting) == 0 {
			break
		}
		if now >= deadline {
			for _, x := range last {
				if x.kind == "ok" {
					l.say(x.why)
				}
			}
			return l.end(false, fmt.Sprintf("%s, after %s s. Raise the verify time if it needs longer to start.", strings.Join(waiting, "; "), num(s)))
		}
		said := strings.Join(waiting, "; ")
		if said != lastSaid && startingWords.MatchString(said) {
			l.say("Waiting: " + said)
		}
		lastSaid = said
		sleep(ctx, int64(math.Min(pollMS, math.Max(50, float64(deadline-now)))))
	}
	for _, x := range last {
		l.say(x.why)
	}
	l.say(fmt.Sprintf("Settled in %d s.", secs(start)))
	if u == "" {
		return l.end(true, "")
	}
	until := max(deadline, proc.Now()+3000)
	for tries := 1; ; tries++ {
		if ctx.Err() != nil {
			return l.end(false, "Cancelled")
		}
		t := math.Max(1, math.Min(10, math.Ceil(float64(until-proc.Now())/1000)))
		r := probe.Probe(ctx, probe.Spec{Kind: "http", URL: u, Expect: v.HealthExpect, TimeoutS: &t})
		if r.OK {
			try := ""
			if tries > 1 {
				try = fmt.Sprintf(" (try %d)", tries)
			}
			l.say(fmt.Sprintf("GET %s answered %d in %d ms%s.", shown, *r.Code, *r.MS, try))
			return l.end(true, "")
		}
		if proc.Now() >= until {
			e := "no answer"
			if r.Error != nil {
				e = *r.Error
			}
			more := ""
			if tries > 1 {
				more = fmt.Sprintf(" (%d tries over %d s)", tries, secs(start))
			}
			return l.end(false, "GET "+shown+": "+text.Redact(e, redact)+more)
		}
		sleep(ctx, 1000)
	}
}

func num(f float64) string {
	if f == math.Trunc(f) {
		return fmt.Sprintf("%d", int64(f))
	}
	return fmt.Sprintf("%g", f)
}

// TaskError is the swarm's newest word on a service's tasks since a time (ms).
func TaskError(ctx context.Context, name string, since int64) (string, string, bool) {
	out, err := proc.Docker(ctx, "service", "ps", name, "-q", "--no-trunc")
	if err != nil {
		return "", "", false
	}
	var ids []string
	for _, l := range strings.Split(out, "\n") {
		if l != "" {
			ids = append(ids, l)
		}
	}
	if len(ids) == 0 {
		return "", "", false
	}
	raw, err := proc.Docker(ctx, append([]string{"inspect", "--type", "task"}, ids...)...)
	if err != nil {
		return "", "", false
	}
	var tasks []struct {
		Status struct {
			Err       string `json:"Err"`
			State     string `json:"State"`
			Timestamp string `json:"Timestamp"`
		} `json:"Status"`
	}
	if json.Unmarshal([]byte(raw), &tasks) != nil {
		return "", "", false
	}
	var best struct {
		state, err string
		at         int64
	}
	found := false
	for _, t := range tasks {
		e := strings.TrimSpace(t.Status.Err)
		at := dockerx.DateMs(t.Status.Timestamp)
		if e == "" || at == 0 || at < since {
			continue
		}
		if !found || at > best.at {
			best.state, best.err, best.at = t.Status.State, e, at
			found = true
		}
	}
	return best.state, best.err, found
}

var runningState = regexp.MustCompile(`^Running`)

// Services watches swarm services after `docker stack deploy`.
func Services(ctx context.Context, names func() ([]string, error), v Spec, emit proc.Emit, redact []string) proc.Log {
	start := proc.Now()
	s := math.Max(0, v.Seconds)
	deadline := start + int64(s*1000)
	command := fmt.Sprintf("watch the swarm services for up to %s s", num(s))
	l := &logger{emit: emit, command: command, start: start}
	if emit != nil {
		emit(proc.StageEvent("Verify", command))
	}
	// since when each service without an update of its own has all its tasks running, unbroken; and when an update was
	// last seen under way: the swarm watches what it updates for as long as Verify does, so one may end after the deadline
	upSince := map[string]int64{}
	updatedAt := int64(0)
	told := map[string]string{}
	var toldOrder []string
	tell := func(name, why string) {
		if _, ok := told[name]; !ok {
			toldOrder = append(toldOrder, name)
		}
		told[name] = why
	}
	askedAt := int64(0)
	swarmSays := func() string {
		parts := make([]string, 0, len(toldOrder))
		for _, n := range toldOrder {
			parts = append(parts, n+": "+told[n])
		}
		return strings.Join(parts, "; ")
	}
	settle := int64(math.Min(SettleMS, s*1000))
	var list []string
	for {
		if ctx.Err() != nil {
			return l.end(false, "Cancelled")
		}
		list, _ = names()
		if len(list) == 0 {
			if proc.Now() >= deadline {
				return l.end(false, "No services to watch")
			}
			sleep(ctx, pollMS)
			continue
		}
		out, err := proc.Docker(ctx, append([]string{"service", "inspect"}, list...)...)
		var raw []struct {
			Spec struct {
				Name string `json:"Name"`
				Mode struct {
					Replicated *struct {
						Replicas *float64 `json:"Replicas"`
					} `json:"Replicated"`
				} `json:"Mode"`
			} `json:"Spec"`
			UpdateStatus *struct {
				State     string `json:"State"`
				StartedAt string `json:"StartedAt"`
				Message   string `json:"Message"`
			} `json:"UpdateStatus"`
		}
		if err == nil {
			err = json.Unmarshal([]byte(out), &raw)
		}
		if err != nil {
			return l.end(false, "Could not read the services: "+err.Error())
		}
		var waits, waiting []string
		updating, settling := false, false
		now := proc.Now()
		for _, svc := range raw {
			name := svc.Spec.Name
			current := false
			st := ""
			if svc.UpdateStatus != nil {
				began := dockerx.DateMs(svc.UpdateStatus.StartedAt)
				current = began != 0 && began >= start-5000
				if current {
					st = svc.UpdateStatus.State
				}
			}
			msg := ""
			if svc.UpdateStatus != nil {
				msg = strings.TrimSpace(svc.UpdateStatus.Message)
			}
			switch st {
			case "rollback_completed", "rollback_started", "rollback_paused":
				lg := l.end(false, fmt.Sprintf("%s: the update failed and the swarm rolled it back (%s)", name, msg))
				lg.Command = command + " (the swarm rolled back)"
				return lg
			case "paused":
				return l.end(false, fmt.Sprintf("%s: the swarm paused the update (%s)", name, msg))
			}
			want := -1
			if svc.Spec.Mode.Replicated != nil {
				want = 1
				if svc.Spec.Mode.Replicated.Replicas != nil {
					want = int(*svc.Spec.Mode.Replicated.Replicas)
				}
			}
			running := 0
			if o, err := proc.Docker(ctx, "service", "ps", name, "--filter", "desired-state=running", "--format", "{{.CurrentState}}"); err == nil {
				for _, t := range strings.Split(o, "\n") {
					if runningState.MatchString(t) {
						running++
					}
				}
			}
			of := ""
			if want >= 0 {
				of = fmt.Sprintf(" of %d", want)
			}
			if st == "updating" {
				updating = true
				waits = append(waits, fmt.Sprintf("%s is still updating (%d%s tasks running)", name, running, of))
				waiting = append(waiting, name)
			} else if want >= 0 && running < want {
				waits = append(waits, fmt.Sprintf("%s has %d of %d tasks running", name, running, want))
				waiting = append(waiting, name)
				delete(upSince, name)
			} else if !current {
				if _, ok := upSince[name]; !ok {
					upSince[name] = now
				}
				settling = settling || now-upSince[name] < settle
			}
		}
		if updating {
			updatedAt = now
		}
		if len(waiting) > 0 && proc.Now()-askedAt >= 2000 {
			askedAt = proc.Now()
			for _, name := range waiting {
				state, e, ok := TaskError(ctx, name, start-1000)
				if !ok {
					continue
				}
				if state == "" {
					state = "stopped"
				}
				why := "a task was " + state + ": " + text.Redact(e, redact)
				if told[name] == why {
					continue
				}
				tell(name, why)
				l.say(name + ": " + why)
			}
		}
		if len(waits) == 0 && !settling {
			l.say("Every service is running: " + strings.Join(list, ", ") + ".")
			break
		}
		now = proc.Now()
		limit := deadline
		if updatedAt != 0 {
			limit = max(deadline, updatedAt+settle)
		}
		if updating {
			limit = start + int64(math.Max(s, 600)*1000)
		}
		if now >= limit {
			if len(told) == 0 {
				for _, name := range list {
					if state, e, ok := TaskError(ctx, name, start-1000); ok {
						if state == "" {
							state = "stopped"
						}
						tell(name, "a task was "+state+": "+text.Redact(e, redact))
					}
				}
			}
			because := ""
			if len(told) > 0 {
				because = ". The swarm said: " + swarmSays()
			}
			if len(waits) > 0 {
				return l.end(false, fmt.Sprintf("%s, after %d s%s", strings.Join(waits, "; "), int64(math.Round(float64(now-start)/1000)), because))
			}
			return l.end(false, fmt.Sprintf("%s had not run %d s without a stop yet, after %d s%s", strings.Join(list, ", "), int64(math.Round(float64(settle)/1000)), int64(math.Round(float64(now-start)/1000)), because))
		}
		sleep(ctx, pollMS)
	}
	u := strings.TrimSpace(v.HealthURL)
	if u == "" {
		return l.end(true, "")
	}
	shown := text.Redact(u, redact)
	until := max(deadline, proc.Now()+3000)
	for {
		t := 5.0
		r := probe.Probe(ctx, probe.Spec{Kind: "http", URL: u, Expect: v.HealthExpect, TimeoutS: &t})
		if r.OK {
			l.say(fmt.Sprintf("GET %s answered %d in %d ms.", shown, *r.Code, *r.MS))
			return l.end(true, "")
		}
		if proc.Now() >= until || ctx.Err() != nil {
			e := "no answer"
			if r.Error != nil {
				e = *r.Error
			}
			return l.end(false, "GET "+shown+": "+text.Redact(e, redact))
		}
		sleep(ctx, 1000)
	}
}
