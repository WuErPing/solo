package agent

import (
	"context"
	"github.com/WuErPing/solo/protocol"
	"io"
	"log/slog"
	"sync/atomic"
	"testing"
	"time"
)

type deliverySession struct {
	*cancelAfterTerminalSession
	count    atomic.Int32
	finished chan bool
	gate1    chan bool
	gate2    chan bool
}

func (s *deliverySession) Run(_ context.Context, text string, _ []protocol.ImageAttachment, _ []protocol.AgentAttachment, messageID string) (*AgentRunResult, error) {
	s.count.Add(1)
	if text == "old" {
		s.events <- AgentStreamEvent{Event: protocol.TurnCompletedStreamEvent{Provider: "cancel-terminal"}, Timestamp: time.Now()}
		<-s.gate1
		s.events <- AgentStreamEvent{Timestamp: time.Now(), Event: protocol.TurnCanceledStreamEvent{Reason: "context_cancelled"}}
	}
	if text == "next" {
		<-s.gate2
	}

	s.finished <- true
	return &AgentRunResult{FinalText: text}, nil
}
func TestHydrateUnavailableProviderCanRetry(t *testing.T) {
	m := createTestManagerWithMock(t)
	a := recordToManagedAgent(&StoredAgentRecord{ID: "unavailable", Provider: "missing"})
	m.agents[a.ID] = a
	for range 2 {
		if err := m.HydrateTimeline(context.Background(), a.ID, NewInMemoryTimelineStore()); err == nil {
			t.Fatal("expected missing provider error")
		}
	}
}

func TestMessageDelivery(t *testing.T) {
	for _, name := range []string{"same_id", "late_completion"} {
		t.Run(name, func(t *testing.T) {
			log := slog.New(slog.NewTextHandler(io.Discard, nil))
			storage := NewAgentStorage(t.TempDir(), log)
			if err := storage.Initialize(); err != nil {
				t.Fatal(err)
			}
			reg := NewProviderRegistry()
			p := &cancelAfterTerminalClient{}
			reg.Register(p)
			m := NewAgentManager(storage, reg, log)
			ctx := context.Background()
			if err := m.Initialize(ctx); err != nil {
				t.Fatal(err)
			}
			a, err := m.CreateAgent(ctx, &protocol.AgentSessionConfig{Provider: p.Provider(), Cwd: t.TempDir()}, nil)
			if err != nil {
				t.Fatal(err)
			}
			s := &deliverySession{cancelAfterTerminalSession: p.session, gate1: make(chan bool), gate2: make(chan bool), finished: make(chan bool, 5)}
			a.SetSession(s)
			defer m.DeleteAgent(a.ID)
			idle := make(chan bool, 10)
			unsub := m.Subscribe(func(e AgentEvent) {
				if e.Type == EventAgentState && e.AgentID == a.ID && a.GetLifecycle() == protocol.AgentIdle {
					idle <- true
				}
			})
			defer unsub()
			wait := func(q chan bool) {
				t.Helper()
				select {
				case <-q:
				case <-time.After(time.Second):
					t.Fatal("timed out")
				}
			}
			send := func(text, id string) error { return m.SendAgentMessage(ctx, a.ID, text, nil, nil, id) }
			if name == "same_id" {
				if err := send("same", "same-id"); err != nil {
					t.Fatal(err)
				}
				wait(s.finished)
				wait(idle)
				if err := send("same", "same-id"); err != nil {
					t.Fatal(err)
				}
				if err := send("changed", "same-id"); err == nil {
					t.Fatal("accepted conflicting body")
				}
				select {
				case <-s.finished:
					t.Fatal("duplicate execution")
				case <-time.After(30 * time.Millisecond):
				}
				reopened := NewAgentStorage(storage.baseDir, log)
				if err := reopened.Initialize(); err != nil {
					t.Fatal(err)
				}
				record := *reopened.Get(a.ID)
				record.LastStatus = "running"
				if err := reopened.Upsert(&record); err != nil {
					t.Fatal(err)
				}
				restarted := NewAgentManager(reopened, reg, log)
				if err := restarted.Initialize(ctx); err != nil {
					t.Fatal(err)
				}
				if restarted.GetAgent(a.ID).GetLifecycle() != protocol.AgentError {
					t.Fatal("restarted with ghost running turn")
				}
				if !restarted.HasMessageReceipt(a.ID, "same-id") {
					t.Fatal("receipt lost on restart")
				}
				return
			}
			if err := send("old", "first"); err != nil {
				t.Fatal(err)
			}
			wait(idle)
			admitted := make(chan error, 1)
			go func() { admitted <- send("next", "second") }()
			select {
			case <-admitted:
				t.Fatal("next turn admitted before provider returned")
			case <-time.After(20 * time.Millisecond):
			}
			close(s.gate1)
			wait(s.finished)
			if err := <-admitted; err != nil {
				t.Fatal(err)
			}
			for i := 0; i < 200 && s.count.Load() < 2; i++ {
				time.Sleep(time.Millisecond)
			}
			if s.count.Load() != 2 {
				t.Fatal("second turn failed to start")
			}

			m.handleStreamEvent(a, AgentStreamEvent{Timestamp: time.Now().Add(-time.Minute), Event: protocol.TurnFailedStreamEvent{Error: "old failure"}})
			if a.GetLifecycle() != protocol.AgentRunning {
				t.Errorf("stale event changed next turn to %s", a.GetLifecycle())
			}
			time.Sleep(30 * time.Millisecond)
			if a.GetLifecycle() != protocol.AgentRunning {
				t.Errorf("late completion changed next turn to %s", a.GetLifecycle())
			}
			close(s.gate2)
			wait(s.finished)
			wait(idle)
		})
	}
}
