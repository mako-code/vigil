package volumes

import (
	"context"
	"errors"
	"log/slog"
	"strings"
	"time"

	"github.com/mako-code/vigil/agent/internal/dockerx"
	"github.com/mako-code/vigil/agent/internal/proc"
	"github.com/mako-code/vigil/agent/internal/rpc"
)

// A restore clears its volume and fills it again. From the moment it clears it, it goes on to its end whatever becomes
// of its caller; what cannot go on (the agent is killed, the disk is full) leaves half a volume, noted as such until a
// restore of it is through or a person says that it is fine as it is. What stays stopped for it is in down.go.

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
	// New is a volume this restore made
	New bool `json:"new,omitempty"`
}

func (h half) key() string { return h.Volume }

// id is what Core calls this half: its restore's run, or the helper of one whose Core did not say
func (h half) id() string {
	if h.Run != "" {
		return h.Run
	}
	return h.Helper
}

// words say what the volume is, what is down for it, and the ways out. told is whether Core knows of the second one.
func (h half) words(down []string, told bool) string {
	t := h.Volume + " was cleared and holds only part of the backup " + h.Backup + ": restore it again."
	if h.New {
		t = h.Volume + ", a new volume, holds only part of the backup " + h.Backup + ": delete it, and restore into a new volume again."
	}
	if len(down) > 0 {
		t += " Left stopped until then: " + strings.Join(down, ", ") + "."
	}
	if told {
		t += " Or, if " + h.Volume + " is fine as it is, dismiss its alert \"Volume partly restored\": that says so."
		if len(down) > 0 {
			t += " What was left stopped starts then."
		}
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
	v.mu.Lock()
	defer v.mu.Unlock()
	if v.filled[h.Helper] {
		return nil
	}
	return h
}

// whole takes a volume a restore has filled off the note. Should that fail (a full disk), this agent knows all the same.
func (v *Volumes) whole(h half) error {
	v.mu.Lock()
	if v.filled == nil {
		v.filled = map[string]bool{}
	}
	v.filled[h.Helper] = true
	v.mu.Unlock()
	return v.halves.change(h.Volume, nil)
}

// Keep is what a person says of a half: the volume is fine as it is. What was stopped for it starts, and it is backed up
// again. id is what Core knows the half by; another restore of the volume since is another half.
func (v *Volumes) Keep(ctx context.Context, id string) (map[string]any, error) {
	if err := v.afterLeft(ctx); err != nil {
		return nil, err
	}
	none := map[string]any{"found": false}
	list, err := v.halves.read()
	if err != nil {
		return nil, err
	}
	for _, h := range list {
		if h.id() != id {
			continue
		}
		L := NewSteps(func(any) {})
		unlock, err := v.lock(ctx, L, h.Volume, "looked at", true)
		if err != nil {
			return nil, err
		}
		defer unlock()
		now := v.halves.of(h.Volume)
		same := now != nil && now.id() == id
		if same {
			err = v.halves.change(h.Volume, nil)
		}
		v.release(L, h.Volume, nil)
		if err != nil {
			return nil, err
		}
		return map[string]any{"found": same, "logs": L.Logs}, nil
	}
	return none, nil
}

// noVolume is Docker's answer that there is no such volume.
func noVolume(err error) bool {
	var e *rpc.Error
	return dockerx.IsNotFound(err) || errors.As(err, &e) && e.Code == "not_found"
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

// helperGone waits until the helper an earlier agent started has ended: its input ended with that agent, and an agent
// that is only being told to stop may still finish. ran is false when it was made and never started: the volume is as it
// was.
func (v *Volumes) helperGone(ctx context.Context, name string) (gone, ran bool) {
	begun := time.Now()
	for {
		now, err := v.look(ctx, name)
		waiting := err == nil && now.State.Status == "created"
		switch {
		case dockerx.IsNotFound(err), err == nil && !now.State.Running && !waiting:
			return true, true
		case waiting && time.Since(begun) > 5*time.Second:
			rmContainer(name)
			return true, false
		case err == nil && time.Since(begun) > 30*time.Second:
			rmContainer(name)
			return true, true
		case err != nil:
			// Docker is not up yet
			begun = time.Now()
		}
		select {
		case <-ctx.Done():
			return false, false
		case <-time.After(300 * time.Millisecond):
		}
	}
}

// seeToHalf settles, as the agent starts, a restore an earlier one left between clearing a volume and filling it.
func (v *Volumes) seeToHalf(ctx context.Context, log *slog.Logger, h half) {
	gone, ran := v.helperGone(ctx, h.Helper)
	if !gone {
		return
	}
	// what that agent still did once the helper was through
	for end := time.Now().Add(2 * time.Second); ran && time.Now().Before(end); {
		if now := v.halves.of(h.Volume); now == nil || now.Helper != h.Helper {
			return
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(100 * time.Millisecond):
		}
	}
	r := map[string]any{"after": true}
	said := ""
	switch {
	case h.New && v.dropNew(ctx, h) == nil:
		said = "The new volume " + h.Volume + " was removed again, since it held only part of the backup " + h.Backup + ": restore once more."
	case !ran:
		_ = v.halves.change(h.Volume, nil)
		said = h.Volume + " was not touched yet: it holds what it held before."
	default:
		if info, err := v.inspectVolume(ctx, h.Volume); noVolume(err) || err == nil && v.half(info) == nil {
			// removed since, or made again: nothing is half any more
			_ = v.halves.change(h.Volume, nil)
			return
		}
		down := v.downFor(ctx, h.Volume)
		said = h.words(down, h.Run != "")
		r["incomplete"], r["left_stopped"], r["new"] = true, len(down) > 0, h.New
	}
	if h.Run == "" || v.answers.of(h.Run) == nil {
		log.Error("The agent stopped in the middle of a restore. " + said)
	}
	if h.Run != "" && v.answers.of(h.Run) == nil {
		t := proc.Now()
		r["logs"] = []proc.Log{{Stage: "Stopped", Stderr: "The agent stopped in the middle of the restore. " + said + "\n", StartTS: t, EndTS: t}}
		_ = v.answers.change(h.Run, &answer{Run: h.Run, R: r})
	}
}

// dropNew removes a volume a restore made and did not fill: it is nothing to keep, and its name would be taken for the
// next try. One something uses by now stays, and stays noted.
func (v *Volumes) dropNew(ctx context.Context, h half) error {
	info, err := v.inspectVolume(ctx, h.Volume)
	if err == nil && madeAt(info) == h.Made {
		err = v.D.JSON(ctx, dockerx.Req{Method: "DELETE", Path: "/volumes/" + dockerx.Esc(h.Volume), Kind: "volume"}, nil)
	}
	if err != nil && !noVolume(err) {
		return err
	}
	return v.halves.change(h.Volume, nil)
}
