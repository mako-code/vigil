// Package safe keeps a panic where it happened. Go ends the whole process when any goroutine panics, and the agent runs
// everybody's deploys, terminals and log streams: a mistake in one call's work may fail that call, never the agent.
package safe

import (
	"fmt"
	"log/slog"
	"runtime/debug"
)

// Panic is what a panic said.
type Panic struct{ Value any }

func (p *Panic) Error() string { return fmt.Sprintf("the agent failed: %v", p.Value) }

// Catch turns a panic into *err when it is deferred (nil: it is only logged).
func Catch(err *error) {
	x := recover()
	if x == nil {
		return
	}
	slog.Error(fmt.Sprintf("the agent failed: %v", x), "stack", string(debug.Stack()))
	if err != nil {
		*err = &Panic{x}
	}
}

// Do runs f; a panic in it is its error.
func Do(f func()) (err error) {
	defer Catch(&err)
	f()
	return nil
}

// Go runs f on a goroutine of its own; a panic in it ends that goroutine only.
func Go(f func()) {
	go func() { _ = Do(f) }()
}
