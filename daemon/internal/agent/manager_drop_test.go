package agent

import (
	"testing"
	"testing/synctest"

	"github.com/WuErPing/solo/protocol"
)

// TestAgentManager_DroppedEventCount_StartsAtZero verifies the counter
// initialises to 0 on a fresh manager.
func TestAgentManager_DroppedEventCount_StartsAtZero(t *testing.T) {
	mgr := createTestManager(t)
	if got := mgr.DroppedEventCount(); got != 0 {
		t.Errorf("DroppedEventCount() = %d, want 0", got)
	}
}

// TestAgentManager_DroppedEventCount_IncrementOnDrop verifies that when
// the per-agent workCh is full, non-critical events increment the counter.
//
// We shrink workChCapacity to 1 so the buffer fills almost immediately,
// then flood the session channel with non-critical events and assert the
// drop counter increases.
func TestAgentManager_DroppedEventCount_IncrementOnDrop(t *testing.T) {
	orig := workChCapacity.Load()
	workChCapacity.Store(1)
	defer func() { workChCapacity.Store(orig) }()

	mgr := createTestManager(t)

	// The bubble waits for both the drain and storage worker to finish
	// before the test directory is removed. Stall the consumer until the
	// burst is drained so a full work queue is deterministic.
	synctest.Test(t, func(_ *testing.T) {
		release := make(chan struct{})
		unsubscribe := mgr.Subscribe(func(AgentEvent) { <-release })
		defer unsubscribe()
		events := make(chan AgentStreamEvent, 200)
		ag := &ManagedAgent{ID: "drop-test-agent", Provider: "mock", Lifecycle: protocol.AgentRunning, Session: &MockAgentSession{events: events}}
		mgr.subscribeToSession(ag)
		for range cap(events) {
			events <- AgentStreamEvent{AgentID: ag.ID, Event: protocol.TimelineStreamEvent{Item: protocol.TimelineItem{Type: "text", Text: "filler"}}}
		}
		close(events)
		synctest.Wait()
		close(release)
	})
	dropped := mgr.DroppedEventCount()
	if dropped == 0 {
		t.Error("DroppedEventCount() = 0; expected >0 after flooding workCh with non-critical events")
	}
	t.Logf("DroppedEventCount() = %d (out of 200 sent)", dropped)
}
