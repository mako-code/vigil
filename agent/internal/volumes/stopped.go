package volumes

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"time"

	"github.com/mako-code/vigil/agent/internal/dockerx"
)

// StoppedFile is where the agent notes, in its data folder, the containers it stopped and has not started again.
const StoppedFile = "stopped-containers.json"

// stoppedContainer is a container a backup or a restore stopped.
type stoppedContainer struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	// StartedAt is when it had last started: one still running since then may be stopping yet
	StartedAt string `json:"started_at"`
}

// journal is that note, written before a container is stopped: an agent killed in the middle of a backup reads it when
// it starts again, so an app is never left down.
type journal struct {
	mu   sync.Mutex
	path string
}

func (j *journal) read() ([]stoppedContainer, error) {
	b, err := os.ReadFile(j.path)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var list []stoppedContainer
	return list, json.Unmarshal(b, &list)
}

// write puts the whole list in place at once: a kill leaves the old note or the new one, never half of one.
func (j *journal) write(list []stoppedContainer) error {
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
	f, err := os.CreateTemp(filepath.Dir(j.path), StoppedFile+".*")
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

// change writes the list without the container id, and with add when there is one.
func (j *journal) change(id string, add *stoppedContainer) error {
	if j.path == "" {
		return nil
	}
	j.mu.Lock()
	defer j.mu.Unlock()
	// a note that cannot be read names nobody; it must not keep every later backup from running
	list, _ := j.read()
	n := len(list)
	list = slices.DeleteFunc(list, func(c stoppedContainer) bool { return c.ID == id })
	if add == nil && len(list) == n {
		return nil
	}
	if add != nil {
		list = append(list, *add)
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
}

func (v *Volumes) look(ctx context.Context, id string) (containerNow, error) {
	var now containerNow
	err := v.D.JSON(ctx, dockerx.Req{Path: "/containers/" + dockerx.Esc(id) + "/json", Kind: "container", Timeout: 20 * time.Second}, &now)
	return now, err
}

// StartLeft starts, in the background, the containers an agent that was killed left stopped, once Docker answers.
// Backups and restores wait for it: it must not start a container one of them has just stopped. Call it before the
// first call is served.
func (v *Volumes) StartLeft(ctx context.Context, log *slog.Logger) {
	left, err := v.stopped.read()
	if err != nil {
		log.Warn("The note of the containers a backup or a restore had stopped cannot be read, so none is started again: " + err.Error())
	}
	if len(left) == 0 {
		return
	}
	done := make(chan struct{})
	v.startingLeft = done
	go func() {
		defer close(done)
		var wg sync.WaitGroup
		for _, c := range left {
			wg.Go(func() { v.startOneLeft(ctx, log, c) })
		}
		wg.Wait()
	}()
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
