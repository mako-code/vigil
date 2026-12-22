package volumes

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/mako-code/vigil/agent/internal/dockerx"
	"github.com/mako-code/vigil/agent/internal/safe"
)

// StoppedFile is where the agent notes, in its data folder, the containers it stopped and has not started again.
const StoppedFile = "stopped-containers.json"

// stoppedContainer is a container a backup or a restore stopped.
type stoppedContainer struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	// StartedAt is when it had last started: one still running since then may be stopping yet
	StartedAt string `json:"started_at"`
	// Paused is one that was paused: it is again, once it started
	Paused bool `json:"paused,omitempty"`
}

func (c stoppedContainer) key() string { return c.ID }

// journal is that note, written before a container is stopped (or a service scaled to 0): an agent killed in the middle
// of a backup reads it when it starts again, so an app is never left down.
type journal[T interface{ key() string }] struct {
	mu   sync.Mutex
	path string
	// most is how many it keeps, the newest (0: all)
	most int
}

func (j *journal[T]) read() ([]T, error) {
	b, err := os.ReadFile(j.path)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var list []T
	return list, json.Unmarshal(b, &list)
}

// write puts the whole list in place at once: a kill leaves the old note or the new one, never half of one.
func (j *journal[T]) write(list []T) error {
	if len(list) == 0 {
		err := os.Remove(j.path)
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return err
	}
	b, err := json.Marshal(list)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(j.path), 0o700); err != nil {
		return err
	}
	// a temporary file is made 0600
	f, err := os.CreateTemp(filepath.Dir(j.path), filepath.Base(j.path)+".*")
	if err != nil {
		return err
	}
	_, err = f.Write(b)
	if err == nil {
		err = f.Sync()
	}
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err == nil {
		err = os.Rename(f.Name(), j.path)
	}
	if err != nil {
		_ = os.Remove(f.Name())
	}
	return err
}

// change writes the list without the one of this id, and with add when there is one.
func (j *journal[T]) change(id string, add *T) error {
	if j.path == "" {
		return nil
	}
	j.mu.Lock()
	defer j.mu.Unlock()
	// a note that cannot be read names nobody; it must not keep every later backup from running
	list, _ := j.read()
	n := len(list)
	list = slices.DeleteFunc(list, func(c T) bool { return c.key() == id })
	if add == nil && len(list) == n {
		return nil
	}
	if add != nil {
		list = append(list, *add)
	}
	if j.most > 0 && len(list) > j.most {
		list = list[len(list)-j.most:]
	}
	return j.write(list)
}

type containerNow struct {
	State struct {
		Running   bool   `json:"Running"`
		StartedAt string `json:"StartedAt"`
	} `json:"State"`
	Config struct {
		StopTimeout *int `json:"StopTimeout"`
	} `json:"Config"`
	HostConfig struct {
		AutoRemove bool `json:"AutoRemove"`
	} `json:"HostConfig"`
}

func (v *Volumes) look(ctx context.Context, id string) (containerNow, error) {
	var now containerNow
	err := v.D.JSON(ctx, dockerx.Req{Path: "/containers/" + dockerx.Esc(id) + "/json", Kind: "container", Timeout: 20 * time.Second}, &now)
	return now, err
}

// StartLeft starts, in the background, the containers an agent that was killed left stopped, once Docker answers; those
// of a volume a restore has left half filled stay stopped.
// Backups and restores wait for it: it must not start a container one of them has just stopped. Call it before the
// first call is served.
func (v *Volumes) StartLeft(ctx context.Context, log *slog.Logger) {
	left, err := v.stopped.read()
	if err != nil {
		log.Warn("The note of the containers a backup or a restore had stopped cannot be read, so none is started again: " + err.Error())
	}
	scaled, err := v.scaled.read()
	if err != nil {
		log.Warn("The note of the services a backup or a restore had scaled to 0 cannot be read, so none is scaled back: " + err.Error())
	}
	halves, err := v.halves.read()
	if err != nil {
		log.Warn("The note of the volumes a restore has not filled cannot be read: " + err.Error())
	}
	if len(left)+len(scaled)+len(halves) == 0 {
		return
	}
	held := map[string]bool{}
	for _, h := range halves {
		for _, c := range h.Containers {
			held[c.ID] = true
		}
		for _, x := range h.Services {
			held[x.ID] = true
		}
	}
	done := make(chan struct{})
	v.startingLeft = done
	safe.Go(func() {
		defer close(done)
		var wg sync.WaitGroup
		for _, h := range halves {
			wg.Go(func() { _ = safe.Do(func() { v.seeToHalf(ctx, log, h) }) })
		}
		for _, c := range left {
			if !held[c.ID] {
				wg.Go(func() { _ = safe.Do(func() { v.startOneLeft(ctx, log, c) }) })
			}
		}
		for _, x := range scaled {
			if !held[x.ID] {
				wg.Go(func() { _ = safe.Do(func() { v.scaleOneLeft(ctx, log, x) }) })
			}
		}
		wg.Wait()
	})
}

func (v *Volumes) startOneLeft(ctx context.Context, log *slog.Logger, c stoppedContainer) {
	wait := func(d time.Duration) bool {
		select {
		case <-ctx.Done():
			return false
		case <-time.After(d):
			return true
		}
	}
	forget := func() {
		if err := v.stopped.change(c.ID, nil); err != nil {
			log.Warn("Could not take " + c.Name + " off the note of stopped containers: " + err.Error())
		}
	}
	var giveUp time.Time
	for {
		now, err := v.look(ctx, c.ID)
		switch {
		case dockerx.IsNotFound(err):
			// a person removed it meanwhile
			forget()
			return
		case err != nil:
			// Docker is not up yet
			if !wait(2 * time.Second) {
				return
			}
			continue
		case now.State.StartedAt != c.StartedAt:
			// somebody started it since (and may have stopped it again)
			forget()
			return
		case now.State.Running:
			// Docker goes on with a stop whose caller is gone, and a start asked meanwhile does nothing: see it end
			if giveUp.IsZero() {
				grace := 10
				if now.Config.StopTimeout != nil && *now.Config.StopTimeout >= 0 {
					grace = *now.Config.StopTimeout
				}
				giveUp = time.Now().Add(time.Duration(grace+5) * time.Second)
			}
			if time.Now().After(giveUp) {
				// the agent was killed before it asked for the stop
				forget()
				return
			}
			if !wait(500 * time.Millisecond) {
				return
			}
			continue
		}
		err = v.D.JSON(ctx, dockerx.Req{Method: "POST", Path: "/containers/" + dockerx.Esc(c.ID) + "/start", Kind: "container"}, nil)
		switch {
		case err == nil || dockerx.Status(err) == 304:
			v.pauseAgain(ctx, c)
			forget()
			log.Info("Started " + c.Name + " again: the agent stopped in the middle of a backup or a restore that had stopped it")
			return
		case dockerx.IsNotFound(err):
			forget()
			return
		case dockerx.Status(err) != 0:
			log.Error(c.Name + ", stopped for a backup or a restore, did not start again (the agent tries once more when it next starts): " + err.Error())
			return
		}
		if !wait(2 * time.Second) {
			return
		}
	}
}

// afterLeft waits until the containers an earlier agent left stopped were seen to.
func (v *Volumes) afterLeft(ctx context.Context) error {
	if v.startingLeft == nil {
		return nil
	}
	select {
	case <-v.startingLeft:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

// pauseAgain pauses a container that was paused before it was stopped.
func (v *Volumes) pauseAgain(ctx context.Context, c stoppedContainer) {
	if c.Paused {
		_ = v.D.JSON(ctx, dockerx.Req{Method: "POST", Path: "/containers/" + dockerx.Esc(c.ID) + "/pause", Kind: "container"}, nil)
	}
}

func namesOf(list []user) string {
	names := make([]string, len(list))
	for i, c := range list {
		names[i] = c.Name
	}
	return strings.Join(names, " ")
}

// stopAll stops what runs of these: services first (scaled to 0, or the swarm would start a task again at once), then
// containers. What cannot be stopped is known before anything is. It answers what it stopped, also when it fails.
func (v *Volumes) stopAll(ctx context.Context, L *Steps, list []user) ([]user, error) {
	var stopped, running []user
	services := map[string]bool{}
	var ids []string
	for _, c := range list {
		switch {
		case !c.Running:
		case c.self:
			return nil, fmt.Errorf("%s is Vigil's own container, and stopping it would end this too. Nothing was stopped. Vigil's own data is backed up under Settings, Backups.", c.Name)
		case c.Service != "":
			if !services[c.Service] {
				services[c.Service] = true
				ids = append(ids, c.Service)
			}
		default:
			running = append(running, c)
		}
	}
	for _, c := range running {
		if now, err := v.look(ctx, c.ID); err == nil && now.HostConfig.AutoRemove {
			return nil, fmt.Errorf("%s was started with --rm: Docker removes it as it stops, so it could not be started again. Nothing was stopped. Stop it yourself first", c.Name)
		}
	}
	var scale []*scaledService
	for _, id := range ids {
		x, err := v.scalable(ctx, id)
		if err != nil {
			return nil, fmt.Errorf("%w. Nothing was stopped.", err)
		}
		if x != nil {
			scale = append(scale, x)
		}
	}
	for _, x := range scale {
		L.Stage("Scale to 0", "docker service scale "+x.Name+"=0")
		if err := v.scaled.change(x.ID, x); err != nil {
			return stopped, fmt.Errorf("%s was not scaled to 0: the agent could not note that it has to be scaled back: %w", x.Name, err)
		}
		stopped = append(stopped, user{ID: x.ID, Name: x.Name, scaled: x})
		if err := v.scaleDown(ctx, x); err != nil {
			return stopped, err
		}
		L.Out(fmt.Sprintf("Scaled %s from %d to 0: its tasks have stopped", x.Name, x.Replicas))
		L.End(true)
	}
	if len(running) == 0 {
		return stopped, nil
	}
	L.Stage("Stop containers", "docker stop "+namesOf(running))
	for _, c := range running {
		if err := ctx.Err(); err != nil {
			return stopped, err
		}
		now, err := v.look(ctx, c.ID)
		if err != nil {
			return stopped, err
		}
		note := &stoppedContainer{ID: c.ID, Name: c.Name, StartedAt: now.State.StartedAt, Paused: c.Paused}
		if err := v.stopped.change(c.ID, note); err != nil {
			return stopped, fmt.Errorf("%s was not stopped: the agent could not note that it has to be started again: %w", c.Name, err)
		}
		c.startedAt = note.StartedAt
		stopped = append(stopped, c)
		// Docker goes on with a stop whose caller went away, and a start asked before it is through does nothing: a
		// cancelled call sees the stop end, then starts the container again
		if err := v.D.JSON(context.WithoutCancel(ctx), dockerx.Req{Method: "POST", Path: "/containers/" + dockerx.Esc(c.ID) + "/stop", Kind: "container"}, nil); err != nil && dockerx.Status(err) != 304 {
			return stopped, err
		}
		// one that restarts by itself can have started once more before the stop came
		if now, err := v.look(context.WithoutCancel(ctx), c.ID); err == nil && now.State.StartedAt != note.StartedAt {
			note.StartedAt = now.State.StartedAt
			stopped[len(stopped)-1].startedAt = note.StartedAt
			_ = v.stopped.change(c.ID, note)
		}
		L.Out("Stopped " + c.Name)
	}
	if err := ctx.Err(); err != nil {
		return stopped, err
	}
	L.End(true)
	return stopped, nil
}

func (v *Volumes) startAll(L *Steps, list []user) {
	var containers []user
	for _, c := range list {
		if c.scaled == nil {
			containers = append(containers, c)
		}
	}
	if len(containers) > 0 {
		L.Stage("Start containers", "docker start "+namesOf(containers))
		ok := true
		for _, c := range containers {
			err := v.D.JSON(context.Background(), dockerx.Req{Method: "POST", Path: "/containers/" + dockerx.Esc(c.ID) + "/start", Kind: "container"}, nil)
			started := err == nil || dockerx.Status(err) == 304
			if started {
				v.pauseAgain(context.Background(), stoppedContainer{ID: c.ID, Paused: c.Paused})
				L.Out("Started " + c.Name)
			} else {
				ok = false
				L.Err(c.Name + " did not start: " + err.Error())
			}
			if started || dockerx.IsNotFound(err) {
				if err := v.stopped.change(c.ID, nil); err != nil {
					L.Err("Could not take " + c.Name + " off the note of stopped containers: " + err.Error())
				}
			}
		}
		L.End(ok)
	}
	for _, c := range list {
		if c.scaled == nil {
			continue
		}
		L.Stage("Scale back", fmt.Sprintf("docker service scale %s=%d", c.Name, c.scaled.Replicas))
		said, err := v.scaleBack(context.Background(), *c.scaled)
		if err != nil {
			// the note stays: the agent tries once more when it next starts
			L.Err(c.Name + " was not scaled back: " + err.Error())
			L.End(false)
			continue
		}
		L.Out(said)
		if err := v.scaled.change(c.ID, nil); err != nil {
			L.Err("Could not take " + c.Name + " off the note of scaled services: " + err.Error())
		}
		L.End(true)
	}
}
