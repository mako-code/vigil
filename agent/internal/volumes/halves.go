package volumes

import (
	"context"
	"errors"
	"log/slog"
	"strings"
	"time"

	"github.com/mako-code/vigil/agent/internal/dockerx"
	"github.com/mako-code/vigil/agent/internal/proc"
)

// A restore clears its volume and fills it again. From the moment it clears it, it goes on to its end whatever becomes
// of its caller; what cannot go on (the agent is killed, the disk is full) leaves half a volume, and nothing is started
// on that: what the restore stopped stays stopped, named in a note, until a restore of the volume is through.

// HalvesFile is where the agent notes the volumes a restore has cleared and not filled.
const HalvesFile = "unfinished-restores.json"

// AnswersFile is where the agent keeps how its last backups and restores ended, for a Core that could not be told.
const AnswersFile = "volume-answers.json"

// answersKept is how many of them it keeps.
const answersKept = 50

// restoreLimit is how long a restore that nobody waits for any more may take.
const restoreLimit = 24 * time.Hour

// half is a volume a restore has cleared and not filled yet.
type half struct {
	Volume string `json:"volume"`
	// Made is when Docker made the volume: one removed and made again under its name is another
	Made   string `json:"made,omitempty"`
	Backup string `json:"backup"`
	// Run is what Core calls the restore ("" from a Core that does not say)
	Run string `json:"run,omitempty"`
	// Helper is the container that fills it
	Helper string `json:"helper"`
	// Containers and Services were stopped for it
	Containers []stoppedContainer `json:"containers,omitempty"`
	Services   []scaledService    `json:"services,omitempty"`
}

func (h half) key() string { return h.Volume }

func (h half) words() string {
	t := h.Volume + " was cleared and holds only part of the backup " + h.Backup + ": restore it again."
	var names []string
	for _, c := range h.Containers {
		names = append(names, c.Name)
	}
	for _, x := range h.Services {
		names = append(names, x.Name)
	}
	if len(names) > 0 {
		t += " Left stopped, and started when a restore of " + h.Volume + " is through: " + strings.Join(names, ", ") + "."
	}
	return t
}

// half is the note on this volume, if a restore left it half filled.
func (v *Volumes) half(volume map[string]any) *half {
	name, _ := volume["Name"].(string)
	h := v.halves.of(name)
	if h == nil || h.Made != madeAt(volume) {
		return nil
	}
	return h
}

func madeAt(volume map[string]any) string { t, _ := volume["CreatedAt"].(string); return t }

// answer is how a backup or a restore ended.
type answer struct {
	Run string         `json:"run"`
	R   map[string]any `json:"r"`
}

func (a answer) key() string { return a.Run }

// of is the noted one of this id, if there is one.
func (j *journal[T]) of(id string) *T {
	j.mu.Lock()
	defer j.mu.Unlock()
	list, _ := j.read()
	for i := range list {
		if list[i].key() == id {
			return &list[i]
		}
	}
	return nil
}

// tracked answers a backup or a restore, and keeps the answer for Outcome.
func (v *Volumes) tracked(run string, f func() (map[string]any, error)) (map[string]any, error) {
	if run == "" {
		return f()
	}
	over := make(chan struct{})
	v.mu.Lock()
	if v.calls == nil {
		v.calls = map[string]chan struct{}{}
	}
	v.calls[run] = over
	v.mu.Unlock()
	defer func() {
		v.mu.Lock()
		delete(v.calls, run)
		v.mu.Unlock()
		close(over)
	}()
	r, err := f()
	kept := r
	if err != nil {
		t := proc.Now()
		kept = map[string]any{"logs": []proc.Log{{Stage: "Stopped", Stderr: err.Error() + "\n", StartTS: t, EndTS: t}}}
	}
	_ = v.answers.change(run, &answer{Run: run, R: kept})
	return r, err
}

// Outcome is volume.outcome: how the backup or restore Core calls run ended. One still at work is waited for.
func (v *Volumes) Outcome(ctx context.Context, run string) (map[string]any, error) {
	if err := v.afterLeft(ctx); err != nil {
		return nil, err
	}
	v.mu.Lock()
	over := v.calls[run]
	v.mu.Unlock()
	if over != nil {
		select {
		case <-over:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	out := map[string]any{"found": false}
	if a := v.answers.of(run); a != nil {
		for k, x := range a.R {
			out[k] = x
		}
		out["found"] = true
	}
	return out, nil
}

// leftBy are the containers and services an unfinished restore left stopped and nobody has touched since.
func (v *Volumes) leftBy(ctx context.Context, h *half) []user {
	if h == nil {
		return nil
	}
	var out []user
	for _, c := range h.Containers {
		if now, err := v.look(ctx, c.ID); err == nil && !now.State.Running && now.State.StartedAt == c.StartedAt {
			out = append(out, user{ID: c.ID, Name: c.Name, Paused: c.Paused, startedAt: c.StartedAt})
		}
	}
	for _, x := range h.Services {
		if now, err := v.service(ctx, x.ID); err == nil && now.mode == "Replicated" && now.replicas == 0 {
			out = append(out, user{ID: x.ID, Name: x.Name, scaled: &x})
		}
	}
	return out
}

func (h *half) holds(list []user) {
	for _, c := range list {
		if c.scaled != nil {
			h.Services = append(h.Services, *c.scaled)
		} else {
			h.Containers = append(h.Containers, stoppedContainer{ID: c.ID, Name: c.Name, StartedAt: c.startedAt, Paused: c.Paused})
		}
	}
}

// keepDown takes what a half restored volume holds stopped off the notes of what is to be started again.
func (v *Volumes) keepDown(h half) error {
	var errs []error
	for _, c := range h.Containers {
		errs = append(errs, v.stopped.change(c.ID, nil))
	}
	for _, x := range h.Services {
		errs = append(errs, v.scaled.change(x.ID, nil))
	}
	return errors.Join(errs...)
}

// bringBack notes what a half restored volume held stopped as to be started again: the volume is whole.
func (v *Volumes) bringBack(h half) error {
	var errs []error
	for _, c := range h.Containers {
		errs = append(errs, v.stopped.change(c.ID, &c))
	}
	for _, x := range h.Services {
		errs = append(errs, v.scaled.change(x.ID, &x))
	}
	return errors.Join(append(errs, v.halves.change(h.Volume, nil))...)
}

// helperGone waits until the helper an earlier agent started has ended: its input ended with that agent, and an agent
// that is only being told to stop may still finish.
func (v *Volumes) helperGone(ctx context.Context, name string) bool {
	giveUp := time.Now().Add(30 * time.Second)
	for {
		now, err := v.look(ctx, name)
		if dockerx.IsNotFound(err) || err == nil && !now.State.Running {
			return true
		}
		if err == nil && time.Now().After(giveUp) {
			rmContainer(name)
			return true
		}
		select {
		case <-ctx.Done():
			return false
		case <-time.After(300 * time.Millisecond):
		}
	}
}

// seeToHalf settles, as the agent starts, a restore an earlier one left between clearing a volume and filling it.
func (v *Volumes) seeToHalf(ctx context.Context, log *slog.Logger, h half) {
	if !v.helperGone(ctx, h.Helper) {
		return
	}
	// what that agent still did once the helper was through
	for end := time.Now().Add(2 * time.Second); ; {
		if now := v.halves.of(h.Volume); now == nil || now.Helper != h.Helper {
			for _, c := range h.Containers {
				if v.stopped.of(c.ID) != nil {
					v.startOneLeft(ctx, log, c)
				}
			}
			for _, x := range h.Services {
				if v.scaled.of(x.ID) != nil {
					v.scaleOneLeft(ctx, log, x)
				}
			}
			return
		}
		if time.Now().After(end) {
			break
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(100 * time.Millisecond):
		}
	}
	if err := v.keepDown(h); err != nil {
		log.Warn("Could not take what the restore of " + h.Volume + " stopped off the notes: " + err.Error())
	}
	log.Error("The agent stopped in the middle of a restore. " + h.words())
	if h.Run != "" && v.answers.of(h.Run) == nil {
		t := proc.Now()
		l := proc.Log{Stage: "Stopped", Stderr: "The agent stopped in the middle of the restore. " + h.words() + "\n", StartTS: t, EndTS: t}
		_ = v.answers.change(h.Run, &answer{Run: h.Run, R: map[string]any{"logs": []proc.Log{l}, "incomplete": true, "after": true}})
	}
}
