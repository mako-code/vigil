package volumes

import (
	"context"
	"fmt"
	"log/slog"
	"slices"
	"strings"
	"time"

	"github.com/mako-code/vigil/agent/internal/dockerx"
	"github.com/mako-code/vigil/agent/internal/safe"
)

// What Vigil stopped, and when it starts it again. Three notes on disk say how things are, and nothing else does:
//
//	stopped, scaled   what Vigil stopped (or scaled to 0) and nobody has started since, whichever call it was for
//	halves            volumes a restore has cleared and not filled
//
// A volume is whole, being filled (in halves, its restore at work) or half (in halves, no restore at work). What is in
// a note is judged by `judge`, for a container, and `judgeService`, and by nothing else:
//
//	a call that needs it down is at work on a volume it uses   it stays down; that call sees to it when it ends
//	it is gone, or was started since (by a person, by Docker)  forgotten: it is theirs, as it is now
//	a volume it uses is being filled or half                   it stays down, and Docker may not start it either (freeze)
//	none of these                                              started, and forgotten
//
// When it is judged, and what changes before:
//
//	a backup or a restore begins       it takes its volume's turn, then notes and stops what runs. A backup of a half is
//	                                   refused, and one that would stop what also uses another half
//	a restore clears its volume        what is noted and uses it is frozen, then the volume goes into halves
//	it filled the volume               the volume leaves halves
//	it failed, or was cancelled        before the clearing nothing has changed; after it, the volume stays in halves
//	a call ends, however               release: everything noted that uses its volume is judged
//	the agent starts                   a restore cut off is settled (seeToHalf), then everything noted is judged
//	Docker or Core restarts, a person  the notes stand; everything noted is judged every tendEvery
//	starts, stops or removes one
//	the volume is removed, or made     it is not the one in halves any more: whole
//	again under its name
//	a person says it is fine as it is  the volume leaves halves (Keep), then release
type verdict int

const (
	// forgotten: gone, or somebody else's by now
	forgotten verdict = iota
	// free: it is started
	free
	// kept: it stays down, and why says for what
	kept
	// unsure: Docker does not say
	unsure
)

// tendEvery is how often what stays down is judged again.
var tendEvery = 10 * time.Second

// needed is the call at work on one of these volumes that needs what uses them down (mine is not asked about).
func (v *Volumes) needed(vols []string, mine string) string {
	v.mu.Lock()
	defer v.mu.Unlock()
	for _, n := range vols {
		if t := v.busy[n]; n != mine && t != nil && t.down {
			return n + " is being " + t.what + " now. It starts when that is through"
		}
	}
	return ""
}

// halfOf is the first of these volumes that is being filled or half.
func (v *Volumes) halfOf(ctx context.Context, vols []string) (*half, error) {
	for _, n := range vols {
		if v.halves.of(n) == nil {
			continue
		}
		info, err := v.inspectVolume(ctx, n)
		if noVolume(err) {
			continue
		}
		if err != nil {
			return nil, err
		}
		if h := v.half(info); h != nil {
			return h, nil
		}
	}
	return nil, nil
}

func (v *Volumes) judge(ctx context.Context, c stoppedContainer, mine string) (is verdict, why string, now containerNow) {
	now, err := v.look(ctx, c.ID)
	switch {
	case dockerx.IsNotFound(err):
		return forgotten, "", now
	case err != nil:
		return unsure, dockerx.Words(err), now
	}
	is, why = v.judged(ctx, now.volumes(), mine, now.State.StartedAt != c.StartedAt)
	return is, why, now
}

func (v *Volumes) judgeService(ctx context.Context, x scaledService, mine string) (is verdict, why string, now *serviceNow) {
	now, err := v.service(ctx, x.ID)
	switch {
	case dockerx.IsNotFound(err):
		return forgotten, "", nil
	case err != nil:
		return unsure, dockerx.Words(err), nil
	}
	is, why = v.judged(ctx, now.volumes(), mine, now.mode != "Replicated" || now.replicas != 0)
	return is, why, now
}

func (v *Volumes) judged(ctx context.Context, vols []string, mine string, theirs bool) (verdict, string) {
	if why := v.needed(vols, mine); why != "" {
		return kept, why
	}
	if theirs {
		return forgotten, ""
	}
	h, err := v.halfOf(ctx, vols)
	if err != nil {
		return unsure, dockerx.Words(err)
	}
	if h != nil {
		return kept, h.Volume + " holds only part of a backup. It starts once " + h.Volume + " is restored"
	}
	return free, ""
}

// frozen is the restart policy a container has while it is kept from a half: Docker starts a stopped one with `always`
// or `on-failure` when Docker itself starts. "" is one that needs none.
func frozen(policy string) string {
	switch policy {
	case "always":
		return "unless-stopped"
	case "on-failure":
		return "no"
	}
	return ""
}

func (v *Volumes) setPolicy(ctx context.Context, id string, p restartPolicy) error {
	return v.D.JSON(ctx, dockerx.Req{Method: "POST", Path: "/containers/" + dockerx.Esc(id) + "/update", Timeout: 20 * time.Second, Body: map[string]any{"RestartPolicy": p}, Kind: "container"}, nil)
}

// freeze keeps Docker from starting everything noted that uses this volume, and names it. Call it before the volume is
// cleared.
func (v *Volumes) freeze(ctx context.Context, L *Steps, volume string) []string {
	v.gate.Lock()
	defer v.gate.Unlock()
	list, _ := v.stopped.read()
	for _, c := range list {
		now, err := v.look(ctx, c.ID)
		if err != nil || !slices.Contains(now.volumes(), volume) || frozen(now.HostConfig.RestartPolicy.Name) == "" {
			continue
		}
		c.Restart = &now.HostConfig.RestartPolicy
		if err = v.stopped.change(c.ID, &c); err == nil {
			err = v.setPolicy(ctx, c.ID, restartPolicy{Name: frozen(c.Restart.Name)})
		}
		if err != nil {
			L.Err("Docker may start " + c.Name + " by itself if it is restarted before this is through: " + dockerx.Words(err))
		}
	}
	return v.downFor(ctx, volume)
}

// thaw gives a container its restart policy back, unless somebody gave it another one meanwhile.
func (v *Volumes) thaw(ctx context.Context, c stoppedContainer) error {
	if c.Restart == nil {
		return nil
	}
	now, err := v.look(ctx, c.ID)
	if err == nil && now.HostConfig.RestartPolicy.Name == frozen(c.Restart.Name) {
		err = v.setPolicy(ctx, c.ID, *c.Restart)
	}
	if dockerx.IsNotFound(err) {
		return nil
	}
	return err
}

// forget takes a container off the note: it is as anybody else's from then on.
func (v *Volumes) forget(ctx context.Context, c stoppedContainer) error {
	if err := v.thaw(ctx, c); err != nil {
		return err
	}
	return v.stopped.change(c.ID, nil)
}

// startAgain starts a container Vigil stopped. noted is a trouble with its note, once it runs.
func (v *Volumes) startAgain(ctx context.Context, c stoppedContainer) (err, noted error) {
	policy := v.thaw(ctx, c)
	err = v.D.JSON(ctx, dockerx.Req{Method: "POST", Path: "/containers/" + dockerx.Esc(c.ID) + "/start", Kind: "container"}, nil)
	if err != nil && dockerx.Status(err) != 304 {
		if dockerx.IsNotFound(err) {
			_ = v.stopped.change(c.ID, nil)
		} else if dockerx.Status(err) != 0 {
			v.refuse(c.ID)
		}
		return err, nil
	}
	v.pauseAgain(ctx, c)
	if policy != nil {
		// the note stays, and the policy is given back with it
		return nil, policy
	}
	return nil, v.stopped.change(c.ID, nil)
}

// refuse notes that Docker would not start this one: it is tried once more when the agent next starts, not every time.
func (v *Volumes) refuse(id string) {
	v.mu.Lock()
	defer v.mu.Unlock()
	if v.refused == nil {
		v.refused = map[string]bool{}
	}
	v.refused[id] = true
}

func (v *Volumes) wasRefused(id string) bool {
	v.mu.Lock()
	defer v.mu.Unlock()
	return v.refused[id]
}

// downFor names what is noted, still down and uses this volume.
func (v *Volumes) downFor(ctx context.Context, volume string) []string {
	var names []string
	list, _ := v.stopped.read()
	for _, c := range list {
		if now, err := v.look(ctx, c.ID); err == nil && now.State.StartedAt == c.StartedAt && slices.Contains(now.volumes(), volume) {
			names = append(names, c.Name)
		}
	}
	scaled, _ := v.scaled.read()
	for _, x := range scaled {
		if now, err := v.service(ctx, x.ID); err == nil && now.replicas == 0 && slices.Contains(now.volumes(), volume) {
			names = append(names, x.Name)
		}
	}
	return names
}

// release ends a call's hold on its volume (mine): what it stopped, and whatever else is noted and uses the volume, is
// started or left stopped, and the run says which. The call still has the volume's turn.
func (v *Volumes) release(L *Steps, mine string, stopped []user) {
	v.gate.Lock()
	defer v.gate.Unlock()
	ctx := context.Background()
	own := map[string]bool{}
	containers, _ := v.stopped.read()
	services, _ := v.scaled.read()
	for _, c := range stopped {
		own[c.ID] = true
		if c.scaled != nil {
			if !slices.ContainsFunc(services, func(x scaledService) bool { return x.ID == c.ID }) {
				services = append(services, *c.scaled)
			}
		} else if !slices.ContainsFunc(containers, func(x stoppedContainer) bool { return x.ID == c.ID }) {
			containers = append(containers, stoppedContainer{ID: c.ID, Name: c.Name, StartedAt: c.startedAt, Paused: c.Paused})
		}
	}
	type left struct{ name, why string }
	var stay, away []left
	var start []stoppedContainer
	var scale []scaledService
	var names, others []string
	// take says whether one is to be started
	take := func(id, name string, is verdict, why string, vols []string, up bool) bool {
		if !own[id] && (!slices.Contains(vols, mine) || v.wasRefused(id)) {
			return false
		}
		switch {
		case is == kept && up:
			// somebody started it: the call that needs it down says so
		case is == unsure && v.halves.of(mine) != nil:
			stay = append(stay, left{name, mine + " holds only part of a backup. It starts once " + mine + " is restored"})
		case is == unsure:
			away = append(away, left{name, why})
		case is == kept:
			stay = append(stay, left{name, why})
		case is == forgotten && own[id]:
			others = append(others, name)
		}
		return is == free
	}
	for _, c := range containers {
		is, why, now := v.judge(ctx, c, mine)
		if take(c.ID, c.Name, is, why, now.volumes(), now.State.Running) {
			start = append(start, c)
			names = append(names, c.Name)
		} else if is == forgotten {
			_ = v.forget(ctx, c)
		}
	}
	for _, x := range services {
		is, why, now := v.judgeService(ctx, x, mine)
		var vols []string
		up := false
		if now != nil {
			vols, up = now.volumes(), now.replicas != 0
		}
		if take(x.ID, x.Name, is, why, vols, up) {
			scale = append(scale, x)
		} else if is == forgotten {
			_ = v.scaled.change(x.ID, nil)
		}
	}
	again := len(stay)+len(away) > 0
	if len(start)+len(others)+len(away) > 0 {
		L.Stage("Start containers", strings.TrimSpace("docker start "+strings.Join(names, " ")))
		ok := len(away) == 0
		for _, c := range start {
			err, noted := v.startAgain(ctx, c)
			if err != nil {
				ok = false
				L.Err(c.Name + " did not start: " + err.Error())
				continue
			}
			L.Out("Started " + c.Name)
			if noted != nil {
				again = true
				L.Err("Could not take " + c.Name + " off the note of stopped containers: " + noted.Error())
			}
		}
		for _, n := range others {
			L.Out(n + " was started, changed or removed by somebody else meanwhile: left as it is")
		}
		for _, x := range away {
			L.Err(x.name + " is not started yet: " + x.why + ". The agent starts it once Docker answers")
		}
		L.End(ok)
	}
	for _, x := range scale {
		L.Stage("Scale back", fmt.Sprintf("docker service scale %s=%d", x.Name, x.Replicas))
		said, err := v.scaleBack(ctx, x)
		if err != nil {
			// the note stays: the agent tries once more when it next starts
			if dockerx.Status(err) != 0 {
				v.refuse(x.ID)
			}
			L.Err(x.Name + " was not scaled back: " + err.Error())
			L.End(false)
			continue
		}
		L.Out(said)
		if err := v.scaled.change(x.ID, nil); err != nil {
			L.Err("Could not take " + x.Name + " off the note of scaled services: " + err.Error())
		}
		L.End(true)
	}
	// a volume that is half itself: what the call failed with names what is down for it
	if len(stay) > 0 && v.halves.of(mine) == nil {
		L.Stage("Left stopped", "")
		for _, x := range stay {
			L.Out(x.name + " stays stopped: " + x.why)
		}
		L.End(true)
	}
	// a call that ends after this one and shares a container with it finds nothing here that keeps it down
	v.mu.Lock()
	if t := v.busy[mine]; t != nil {
		t.down = false
	}
	v.mu.Unlock()
	if again {
		v.tend()
	}
}

// tend judges what stays down every tendEvery from now on.
func (v *Volumes) tend() {
	v.mu.Lock()
	defer v.mu.Unlock()
	if v.tending {
		return
	}
	v.tending = true
	ctx, log := v.life, v.log
	safe.Go(func() {
		for {
			select {
			case <-ctx.Done():
				return
			case <-time.After(tendEvery):
			}
			_ = safe.Do(func() { v.lookAgain(ctx, log) })
			if v.tended() {
				return
			}
		}
	})
}

// tended ends the looking when nothing is noted any more.
func (v *Volumes) tended() bool {
	v.gate.Lock()
	defer v.gate.Unlock()
	list, err := v.stopped.read()
	scaled, serr := v.scaled.read()
	if err != nil || serr != nil || len(list)+len(scaled) > 0 {
		return false
	}
	v.mu.Lock()
	defer v.mu.Unlock()
	v.tending = false
	return true
}

func (v *Volumes) lookAgain(ctx context.Context, log *slog.Logger) {
	v.gate.Lock()
	defer v.gate.Unlock()
	list, _ := v.stopped.read()
	scaled, _ := v.scaled.read()
	for _, c := range list {
		is, _, now := v.judge(ctx, c, "")
		switch {
		case is == forgotten, is == free && now.State.Running:
			_ = v.forget(ctx, c)
		case is == free && !v.wasRefused(c.ID):
			if err, _ := v.startAgain(ctx, c); err != nil {
				log.Error(c.Name + ", stopped for a backup or a restore, did not start again: " + err.Error())
			} else {
				log.Info("Started " + c.Name + " again: nothing it was stopped for is left")
			}
		}
	}
	for _, x := range scaled {
		is, _, _ := v.judgeService(ctx, x, "")
		switch {
		case is == forgotten:
			_ = v.scaled.change(x.ID, nil)
		case is == free && !v.wasRefused(x.ID):
			said, err := v.scaleBack(ctx, x)
			if err != nil {
				log.Error(x.Name + ", scaled to 0 for a backup or a restore, was not scaled back: " + err.Error())
				continue
			}
			_ = v.scaled.change(x.ID, nil)
			log.Info(said + ": nothing it was scaled to 0 for is left")
		}
	}
}

// besideAHalf refuses a backup that would stop what also uses another volume, a half one: it could not start it again.
func (v *Volumes) besideAHalf(ctx context.Context, using []user) error {
	for _, c := range using {
		if !c.Running {
			continue
		}
		var vols []string
		if c.Service != "" {
			now, err := v.service(ctx, c.Service)
			if err != nil {
				// it is asked again, and said, before anything is stopped
				continue
			}
			vols = now.volumes()
		} else {
			now, err := v.look(ctx, c.ID)
			if dockerx.IsNotFound(err) {
				continue
			}
			if err != nil {
				return err
			}
			vols = now.volumes()
		}
		h, err := v.halfOf(ctx, vols)
		if err != nil {
			return err
		}
		if h != nil {
			return fmt.Errorf("%s also uses %s, which holds only part of the backup %s, so it could not be started again once it is stopped. Nothing was stopped. Restore %s first, or dismiss its alert if it is fine as it is", c.Name, h.Volume, h.Backup, h.Volume)
		}
	}
	return nil
}
