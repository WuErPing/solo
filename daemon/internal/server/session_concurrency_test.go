package server

import (
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/WuErPing/solo/daemon/internal/agent"
	"github.com/WuErPing/solo/daemon/internal/agent/providers/kimi"
	"github.com/WuErPing/solo/daemon/internal/schedule"
	"github.com/WuErPing/solo/protocol"
)

func TestConcurrentSchedulePauseResume(t *testing.T) {
	s := newTestSessionGrace(t, newMockConn(), time.Minute)
	s.scheduleStore = schedule.NewStore()
	rec, err := s.scheduleStore.Create(protocol.ScheduleCreateRequest{Prompt: "test", Cadence: protocol.ScheduleCadence{Type: "every", EveryMs: 3600000}, Target: protocol.ScheduleTarget{Type: "agent", AgentID: "placeholder"}})
	if err != nil {
		t.Fatal(err)
	}
	id := rec.ID
	var wg sync.WaitGroup
	start := make(chan struct{})
	wg.Go(func() {
		<-start
		for range 20 {
			s.handleSchedulePause(&protocol.SchedulePauseRequest{ScheduleID: id})
		}
	})
	wg.Go(func() {
		<-start
		for range 20 {
			s.handleScheduleResume(&protocol.ScheduleResumeRequest{ScheduleID: id})
		}
	})
	close(start)
	wg.Wait()
}

func TestConcurrentSocketRecovery(t *testing.T) {
	old := newMockConn()
	s := newTestSessionGrace(t, old, time.Minute)
	defer s.shutdownForReplacement()
	old.injectReadError(io.EOF)
	s.Run()
	if !s.IsInGrace() {
		t.Fatal("not in grace")
	}
	s.graceMu.Lock()
	oldGeneration := s.graceGeneration
	s.graceMu.Unlock()
	start := make(chan struct{})
	var wg sync.WaitGroup
	for range 2 {
		c := newMockConn()
		c.injectReadError(io.EOF)
		wg.Go(func() { <-start; s.AttachSocket(c) })
	}
	close(start)
	wg.Wait()
	// Simulate a timer which fired before Stop and acquired the lock late.
	s.expireGrace(oldGeneration)
	if !s.IsInGrace() || s.IsAttaching() {
		t.Fatal("stale callback expired the new grace period")
	}
}

type drainingSocket struct {
	*blockingWriteConn
	release chan struct{}
}

func (c *drainingSocket) WriteMessage(_ int, _ []byte) error {
	c.writeOnce.Do(func() { close(c.writeStarted) })
	<-c.release
	return io.EOF
}

type socketReadSignal struct {
	*mockConn
	ready chan struct{}
	once  sync.Once
}

func (c *socketReadSignal) ReadMessage() (int, []byte, error) {
	c.once.Do(func() { close(c.ready) })
	return c.mockConn.ReadMessage()
}

func TestDisconnectDrainingAfterReattach(t *testing.T) {
	old := newMockConn()
	s := newTestSessionGrace(t, old, time.Minute)
	defer s.shutdownForReplacement()
	old.injectReadError(io.EOF)
	s.Run()
	a := &drainingSocket{newBlockingWriteConn(), make(chan struct{})}
	done := make(chan struct{})
	go func() { s.AttachSocket(a); close(done) }()
	<-a.writeStarted
	a.injectReadError(io.EOF)
	// Close is called after removal, while the write is still blocked.
	<-a.closed
	b := &socketReadSignal{newMockConn(), make(chan struct{}), sync.Once{}}
	other := make(chan struct{})
	go func() { s.AttachSocket(b); close(other) }()
	<-b.ready
	close(a.release)
	<-done
	s.graceMu.Lock()
	n := len(s.sockets)
	s.graceMu.Unlock()
	grace := s.IsInGrace()
	b.injectReadError(io.EOF)
	<-other
	if grace || n != 1 {
		t.Fatalf("active sockets=%d yet in grace=%v", n, grace)
	}
}

func TestConcurrentAgentSettingsSnapshot(t *testing.T) {
	s := newTestSessionGrace(t, newMockConn(), time.Minute)
	s.registry.Register(kimi.NewClient("/usr/bin/false", newTestLogger()))
	model, mode, thinking := "initial", "default", "high"
	ag, err := s.agentMgr.CreateAgent(t.Context(), &protocol.AgentSessionConfig{Provider: "kimi", Cwd: t.TempDir(), ModeID: &mode, Model: &model, ThinkingOptionID: &thinking}, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer s.agentMgr.DeleteAgent(ag.ID)
	before := ag.ToSnapshot()
	var wg sync.WaitGroup
	start := make(chan struct{})
	wg.Go(func() {
		<-start
		for range 16 {
			s.handleFetchAgent(&protocol.FetchAgentRequest{AgentID: ag.ID})
		}
	})
	wg.Go(func() {
		<-start
		for i := range 16 {
			m := []string{"A", "B"}[i%2]
			o := []string{"high", "low"}[i%2]
			md := []string{"default", "plan"}[i%2]
			s.handleSetAgentModel(&protocol.SetAgentModelRequest{AgentID: ag.ID, ModelID: &m})
			s.handleSetAgentThinking(&protocol.SetAgentThinkingRequest{AgentID: ag.ID, ThinkingOptionID: &o})
			s.handleSetAgentMode(&protocol.SetAgentModeRequest{AgentID: ag.ID, ModeID: md})
		}
	})
	close(start)
	wg.Wait()
	after := ag.ToSnapshot()
	if *before.RuntimeInfo.Model != "initial" || *before.RuntimeInfo.ModeID != "default" || *before.RuntimeInfo.ThinkingOptionID != "high" {
		t.Fatal("existing snapshot changed")
	}
	if *after.RuntimeInfo.Model != "B" || *after.RuntimeInfo.ModeID != "plan" || *after.RuntimeInfo.ThinkingOptionID != "low" || *after.CurrentModeID != "plan" {
		t.Fatal("fresh snapshot missing updated settings")
	}
}

func TestConcurrentTerminalSubscriptions(t *testing.T) {
	s := newTestSessionGrace(t, newMockConn(), time.Minute)
	var wg sync.WaitGroup
	start := make(chan struct{})
	for range 12 {
		wg.Go(func() { <-start; s.handleSubscribeTerminals(&protocol.SubscribeTerminalsRequest{}) })
	}
	close(start)
	wg.Wait()
	if s.terminalListUnsub == nil {
		t.Error("missing list subscription")
	}
	proc := newSlotTestProcess("watch")
	if _, err := s.subscribeTerminalOutput(proc); err != nil {
		t.Fatal(err)
	}
	s.handleUnsubscribeTerminals(&protocol.UnsubscribeTerminalsRequest{})
	if s.terminalListUnsub != nil || len(s.terminalSubscriptions) != 1 {
		t.Error("unsubscribing list affected the wrong subscription")
	}
	s.releaseTerminalSlot(proc.ID)
	if len(s.terminalSubscriptions) != 0 {
		t.Error("output subscription not released")
	}
	for range 12 {
		wg.Go(func() {
			_, _ = s.subscribeTerminalOutput(proc)
			s.handleSubscribeTerminals(&protocol.SubscribeTerminalsRequest{})
		})
	}
	s.fullCleanup()
	wg.Wait()
	if _, err := s.subscribeTerminalOutput(proc); err == nil {
		t.Error("registered output after shutdown")
	}
	if s.terminalListUnsub != nil || len(s.terminalSubscriptions) != 0 {
		t.Error("subscription survived shutdown")
	}
}

// Delay only the handoff to the actual provider, as if its goroutine
// were descheduled immediately before the call to session.Run.
type gatedRunSession struct {
	agent.AgentSession
	entered, resume chan struct{}
}

func (g *gatedRunSession) Run(ctx context.Context, text string, images []protocol.ImageAttachment, attachments []protocol.AgentAttachment, id string) (*agent.AgentRunResult, error) {
	close(g.entered)
	<-g.resume
	return g.AgentSession.Run(ctx, text, images, attachments, id)
}

func TestStopBeforeScheduledKimiLaunch(t *testing.T) {
	for _, op := range []string{"cancel", "delete", "archive"} {
		t.Run(op, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
			defer cancel()
			dir := t.TempDir()
			path := filepath.Join(dir, "fake-kimi")
			if err := os.WriteFile(path, []byte("#!/bin/sh\n: > received\n"), 0700); err != nil {
				t.Fatal(err)
			}
			t.Setenv("KIMI_CODE_PATH", path)
			s := newTestSessionGrace(t, newMockConn(), time.Minute)
			s.registry.Register(kimi.NewClient("/usr/bin/false", newTestLogger()))
			mode := "yolo"
			m := s.agentMgr
			ag, err := m.CreateScheduledAgent(ctx, &protocol.AgentSessionConfig{Provider: "kimi", ModeID: &mode, Cwd: dir}, nil)
			if err != nil {
				t.Fatal(err)
			}
			if op != "delete" {
				defer m.DeleteAgent(ag.ID)
			}
			gate := &gatedRunSession{ag.GetSession(), make(chan struct{}), make(chan struct{})}
			ag.SetSession(gate)
			result := make(chan error, 1)
			go func() { _, runErr := m.RunScheduledTurn(ctx, ag.ID, "test"); result <- runErr }()
			select {
			case <-gate.entered:
			case err := <-result:
				t.Fatalf("failed before Run: %v", err)
			case <-ctx.Done():
				t.Fatal(ctx.Err())
			}
			switch op {
			case "cancel":
				err = m.CancelAgentRun(ctx, ag.ID)
			case "archive":
				err = m.ArchiveAgent(ag.ID)
			case "delete":
				err = m.DeleteAgent(ag.ID)
			}
			close(gate.resume)
			runErr := <-result
			if err != nil {
				t.Fatal(err)
			}
			_, statErr := os.Stat(filepath.Join(dir, "received"))
			if !os.IsNotExist(statErr) {
				t.Error("scheduled CLI launched after stop")
			}
			if !errors.Is(runErr, context.Canceled) {
				t.Errorf("expected cancellation, got %v", runErr)
			}
		})
	}
}
