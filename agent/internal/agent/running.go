package agent

import (
	"sync"
	"time"

	"github.com/mako-code/vigil/agent/internal/rpc"
)

// running counts the calls being answered, over every connection. (A sync.WaitGroup may not be added to from zero while
// it is waited for, and a last call can arrive as the agent stops.)
type running struct {
	mu   sync.Mutex
	n    int
	idle chan struct{}
}

func (r *running) counted(h rpc.Handler) rpc.Handler {
	return func(c *rpc.Call) (any, error) {
		r.mu.Lock()
		if r.n == 0 {
			r.idle = make(chan struct{})
		}
		r.n++
		r.mu.Unlock()
		defer func() {
			r.mu.Lock()
			defer r.mu.Unlock()
			if r.n--; r.n == 0 {
				close(r.idle)
			}
		}()
		return h(c)
	}
}

func (r *running) wait(within time.Duration) bool {
	r.mu.Lock()
	n, idle := r.n, r.idle
	r.mu.Unlock()
	if n == 0 {
		return true
	}
	select {
	case <-idle:
		return true
	case <-time.After(within):
		return false
	}
}
