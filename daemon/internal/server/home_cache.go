package server

import (
	"sync"
	"time"

	"github.com/WuErPing/solo/protocol"
)

// One bounded summary per daemon. A project signal invalidates it immediately.
// Worker heartbeat warnings can also change without a database write.
type homeCache struct {
	mu       sync.Mutex
	revision <-chan struct{}
	until    time.Time
	tasks    []protocol.TaskSummary
	pending  int
}

func (c *homeCache) read(revision <-chan struct{}, out *protocol.IdeasResponsePayload, load func() ([]protocol.TaskSummary, error)) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.revision != revision || !time.Now().Before(c.until) {
		rows, err := load()
		if err != nil {
			return err
		}
		var result protocol.IdeasResponsePayload
		homeSummary(rows, &result)
		c.revision, c.until = revision, time.Now().Add(5*time.Second)
		c.tasks, c.pending = result.Tasks, *result.PendingCount
	}
	pending := c.pending
	out.Tasks, out.PendingCount = c.tasks, &pending
	return nil
}

func (s *Session) readHome(watch bool, out *protocol.IdeasResponsePayload) error {
	p := s.scheduleStore.Projects()
	rev := p.Changed()
	if watch && s.done != nil {
		s.homeUntil.Store(time.Now().Add(2 * time.Minute).Unix())
		s.homeOnce.Do(func() { go s.watchHome(rev) })
	}
	load := func() ([]protocol.TaskSummary, error) {
		return taskRows(s.scheduleStore, s.loopStore, s.scheduleStore.HomeRows)
	}
	if s.homeCache == nil {
		return new(homeCache).read(rev, out, load)
	}
	return s.homeCache.read(rev, out, load)
}

// Changes are a broadcast channel, shared with the scheduler. Never drain
// the task database's single-consumer commit queue from a websocket.
func (s *Session) watchHome(changes <-chan struct{}) {
	for {
		select {
		case <-s.done:
			return
		case <-changes:
		}
		select {
		case <-s.done:
			return
		case <-time.After(150 * time.Millisecond):
		}
		changes = s.scheduleStore.Projects().Changed()
		if time.Now().Unix() < s.homeUntil.Load() {
			s.sendMessage(protocol.NewSessionMessage(&protocol.HomeChanged{Type: "tasks/home_changed"}))
		}
	}
}
