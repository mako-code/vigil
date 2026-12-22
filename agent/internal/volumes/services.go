package volumes

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"github.com/mako-code/vigil/agent/internal/dockerx"
	"github.com/mako-code/vigil/agent/internal/js"
	"github.com/mako-code/vigil/agent/internal/swarm"
)

// ScaledFile is where the agent notes the services it scaled to 0 and has not scaled back.
const ScaledFile = "scaled-services.json"

// scaledService is a swarm service a backup or a restore scaled to 0.
type scaledService struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Replicas int    `json:"replicas"`
	// grace is how long its tasks have to stop
	grace time.Duration
}

func (x scaledService) key() string { return x.ID }

type serviceNow struct {
	name     string
	mode     string
	replicas int
	grace    time.Duration
	version  any
	spec     swarm.M
}

// volumes are the ones its tasks mount.
func (s *serviceNow) volumes() []string {
	t, _ := s.spec["TaskTemplate"].(swarm.M)
	c, _ := t["ContainerSpec"].(swarm.M)
	mounts, _ := c["Mounts"].([]any)
	var out []string
	for _, m := range mounts {
		if x, _ := m.(swarm.M); x["Type"] == "volume" {
			if n, _ := x["Source"].(string); n != "" {
				out = append(out, n)
			}
		}
	}
	return out
}

func (v *Volumes) service(ctx context.Context, id string) (*serviceNow, error) {
	var raw swarm.M
	if err := v.D.JSON(ctx, dockerx.Req{Path: "/services/" + dockerx.Esc(id), Kind: "service", Timeout: 20 * time.Second}, &raw); err != nil {
		return nil, err
	}
	spec, _ := raw["Spec"].(swarm.M)
	mode, _ := spec["Mode"].(swarm.M)
	now := &serviceNow{spec: spec, grace: 10 * time.Second}
	now.name, _ = spec["Name"].(string)
	if ver, ok := raw["Version"].(swarm.M); ok {
		now.version = ver["Index"]
	}
	for k := range mode {
		now.mode = k
	}
	if r, ok := mode["Replicated"].(swarm.M); ok {
		n, _ := r["Replicas"].(float64)
		now.replicas = int(n)
	}
	if t, ok := spec["TaskTemplate"].(swarm.M); ok {
		if c, ok := t["ContainerSpec"].(swarm.M); ok {
			if g, ok := c["StopGracePeriod"].(float64); ok {
				now.grace = time.Duration(g)
			}
		}
	}
	return now, nil
}

// scalable is a service that can be scaled to 0 and back, or why it cannot; nil for one that is gone or at 0 already.
func (v *Volumes) scalable(ctx context.Context, id string) (*scaledService, error) {
	now, err := v.service(ctx, id)
	switch {
	case dockerx.IsNotFound(err):
		return nil, nil
	case dockerx.Status(err) == 503:
		return nil, errors.New("A task of a swarm service uses it, and this server is no manager of that swarm, so Vigil cannot scale the service to 0 from here: scale it down yourself first")
	case err != nil:
		return nil, err
	case now.mode == "Global":
		return nil, fmt.Errorf("%s uses it, a global service: the swarm keeps a task of it on every node, so it cannot be scaled to 0. Take this server out of its placement first", now.name)
	case now.mode != "Replicated":
		return nil, fmt.Errorf("%s uses it, a job of the swarm, which cannot be scaled to 0: wait until it is done", now.name)
	case now.replicas == 0:
		return nil, nil
	}
	return &scaledService{ID: id, Name: now.name, Replicas: now.replicas, grace: now.grace}, nil
}

// scale sets a service's replicas, if they are still what it was when it was looked at (from).
func (v *Volumes) scale(ctx context.Context, id string, from, to int) (changed bool, err error) {
	for try := 0; ; try++ {
		var now *serviceNow
		if now, err = v.service(ctx, id); err != nil {
			return false, err
		}
		if now.mode != "Replicated" || now.replicas != from {
			return false, nil
		}
		now.spec["Mode"].(swarm.M)["Replicated"].(swarm.M)["Replicas"] = to
		ver, _ := now.version.(float64)
		err = v.D.JSON(ctx, dockerx.Req{Method: "POST", Path: "/services/" + dockerx.Esc(id) + "/update", Query: dockerx.Q("version", js.NumberString(ver)), Body: now.spec, Kind: "service"}, nil)
		if err == nil {
			return true, nil
		}
		// somebody changed it between the look and the update: looked at again
		if try >= 5 || dockerx.IsNotFound(err) || ctx.Err() != nil {
			return false, err
		}
		time.Sleep(300 * time.Millisecond)
	}
}

// scaleDown scales a service to 0 and waits until none of its tasks runs here.
func (v *Volumes) scaleDown(ctx context.Context, x *scaledService) error {
	// a cancelled call sees the update answered: it has to know whether to scale back
	changed, err := v.scale(context.WithoutCancel(ctx), x.ID, x.Replicas, 0)
	if err != nil {
		return fmt.Errorf("%s could not be scaled to 0: %w", x.Name, dockerx.Err(err))
	}
	if !changed {
		return fmt.Errorf("%s was changed at the same moment: try again", x.Name)
	}
	for end := time.Now().Add(x.grace + time.Minute); ; {
		cs, err := v.D.List(ctx, true, map[string][]string{"label": {"com.docker.swarm.service.id=" + x.ID}})
		if err != nil {
			return err
		}
		left := 0
		for _, c := range cs {
			if uses(c.State) {
				left++
			}
		}
		if left == 0 {
			return nil
		}
		if time.Now().After(end) {
			return fmt.Errorf("%s was scaled to 0, but %s of it still ran a minute after its stop grace period", x.Name, plural(left, "task"))
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(300 * time.Millisecond):
		}
	}
}

// scaleBack gives a service its replicas again, unless somebody scaled or removed it meanwhile.
func (v *Volumes) scaleBack(ctx context.Context, x scaledService) (string, error) {
	changed, err := v.scale(ctx, x.ID, 0, x.Replicas)
	switch {
	case dockerx.IsNotFound(err):
		return x.Name + " was removed meanwhile", nil
	case err != nil:
		return "", err
	case !changed:
		return x.Name + " was scaled by somebody else meanwhile: left as it is", nil
	}
	// Docker keeps one spec to roll back to, the one before the last update: with 0 replicas until it is sent once more
	if err := (&swarm.Swarm{D: v.D}).Anchor(ctx, x.ID); err != nil {
		return fmt.Sprintf("Scaled %s back to %d; a `docker service rollback` of it now would scale it to 0: %s", x.Name, x.Replicas, dockerx.Words(err)), nil
	}
	return fmt.Sprintf("Scaled %s back to %d", x.Name, x.Replicas), nil
}

// scaleOneLeft scales back a service an agent that was killed left at 0, once Docker and its swarm answer.
func (v *Volumes) scaleOneLeft(ctx context.Context, log *slog.Logger, x scaledService) {
	var giveUp time.Time
	for {
		if is, _, _ := v.judgeService(ctx, x, ""); is == kept {
			return
		}
		said, err := v.scaleBack(ctx, x)
		if err == nil {
			if err := v.scaled.change(x.ID, nil); err != nil {
				log.Warn("Could not take " + x.Name + " off the note of scaled services: " + err.Error())
			}
			log.Info(said + ": the agent stopped in the middle of a backup or a restore that had scaled it to 0")
			return
		}
		// no answer at all: Docker is not up yet. An answer that it cannot be done now: the swarm has no leader yet
		if dockerx.Status(err) != 0 {
			if giveUp.IsZero() {
				giveUp = time.Now().Add(2 * time.Minute)
			}
			if time.Now().After(giveUp) {
				v.refuse(x.ID)
				log.Error(x.Name + ", scaled to 0 for a backup or a restore, was not scaled back (the agent tries once more when it next starts): " + err.Error())
				return
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(2 * time.Second):
		}
	}
}
