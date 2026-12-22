package rpc

import (
	"encoding/json"
	"strconv"
	"sync"
	"testing"
	"time"
)

// Input that comes while the earlier input is still being handed over waits behind it: the first keys typed into a
// terminal that is attaching stay in order.
func TestInputKeepsItsOrderWhileAHandlerCatchesUp(t *testing.T) {
	const n = 400
	c := &Call{}
	for i := range n / 2 {
		c.input(json.RawMessage(strconv.Itoa(i)))
	}
	var mu sync.Mutex
	var got []string
	started, once := make(chan struct{}), sync.Once{}
	var typing sync.WaitGroup
	typing.Add(1)
	go func() {
		defer typing.Done()
		<-started
		for i := n / 2; i < n; i++ {
			c.input(json.RawMessage(strconv.Itoa(i)))
		}
	}()
	c.OnInput(func(d json.RawMessage) {
		once.Do(func() { close(started) })
		time.Sleep(20 * time.Microsecond)
		mu.Lock()
		got = append(got, string(d))
		mu.Unlock()
	})
	typing.Wait()
	mu.Lock()
	defer mu.Unlock()
	if len(got) != n {
		t.Fatalf("%d of %d arrived", len(got), n)
	}
	for i, d := range got {
		if d != strconv.Itoa(i) {
			t.Fatalf("number %d is %s", i, d)
		}
	}
}
