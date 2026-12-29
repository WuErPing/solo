package agent

import (
	"testing"

	"github.com/WuErPing/solo/protocol"
)

func TestTaskReservationIsPerTurn(t *testing.T) {
	a := NewManagedAgent("one", "codex", "/workspace", nil, nil)
	if _, ok := a.tryStartTurn(false, true); !ok || !a.HasTaskReservation() {
		t.Fatal("missing reservation")
	}
	if _, ok := a.tryStartTurn(false, false); ok || !a.HasTaskReservation() {
		t.Fatal("lost running reservation")
	}
	a.SetLifecycle(protocol.AgentIdle)
	if a.HasTaskReservation() {
		t.Fatal("idle agent retained worker capacity")
	}
	if _, ok := a.tryStartTurn(false, false); !ok || a.HasTaskReservation() {
		t.Fatal("follow-up reuses old reservation")
	}
}
