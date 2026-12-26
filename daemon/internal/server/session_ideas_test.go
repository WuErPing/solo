package server

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/WuErPing/solo/daemon/internal/agent"
	"github.com/WuErPing/solo/daemon/internal/schedule"
	"github.com/WuErPing/solo/protocol"
)

type mockIdeaClient struct{ *agent.MockAgentClient }

func (mockIdeaClient) Provider() string { return "codex" }

// Exercise the same durable queue, executor and single-use Agent path as the
// daemon, substituting only the provider and the usage measurement.
func TestIdeaFromQueueToAgentResult(t *testing.T) {
	dir := t.TempDir()
	start := time.Now().UTC().Add(-time.Minute).Truncate(time.Minute)
	plan := protocol.IdeaPlan{Cwd: dir, Zone: "UTC", Date: start.Format("2006-01-02"), Start: start.Format("15:04"), End: start.Add(time.Hour).Format("15:04"), Provider: "auto", Repeat: "once", Reserve: 20}
	i := protocol.Idea{ID: "test", Version: 1, Title: "review", Prompt: "hello", Runs: []protocol.IdeaRun{}, Task: &protocol.IdeaTask{Status: "queued", Plan: plan, NextAt: start.Format(time.RFC3339)}}
	data, err := json.Marshal(map[string]protocol.Idea{i.ID: i})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "ideas.json"), data, 0600); err != nil {
		t.Fatal(err)
	}
	store := schedule.NewStore(schedule.WithDataPath(filepath.Join(dir, "schedules.json")))
	storage := agent.NewAgentStorage(filepath.Join(dir, "agents"), runnerTestLogger)
	if err := storage.Initialize(); err != nil {
		t.Fatal(err)
	}
	registry := agent.NewProviderRegistry()
	registry.Register(mockIdeaClient{agent.NewMockAgentClient()})
	mgr := agent.NewAgentManager(storage, registry, runnerTestLogger)
	if err := mgr.Initialize(context.Background()); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	runner := newDaemonRunner(mgr, runnerTestLogger)
	runner.ctx = ctx
	runner.runTurn = mgr.RunScheduledTurn
	executor := schedule.NewExecutor(store, runner, 20*time.Millisecond, runnerTestLogger)
	executor.StartIdeas(ctx, runner, func(context.Context) []protocol.UsageQuotaSnapshot {
		used := 11.0
		return []protocol.UsageQuotaSnapshot{{Provider: "codex", Quotas: []protocol.UsageQuota{{Name: "codex_primary", UsedPct: &used}}}}
	})
	defer func() { cancel(); executor.Wait() }()
	for {
		list, err := store.Ideas.Apply(protocol.IdeasRequest{Action: "list"})
		if err != nil || len(list) != 1 {
			t.Fatalf("%v %v", list, err)
		}
		got := list[0]
		if got.Task.Status != "queued" && got.Task.Status != "running" {
			if got.Task.Status != "completed" || len(got.Runs) != 1 || got.Runs[0].Output != "Mock response to: hello" {
				t.Fatalf("task %+v runs %+v", got.Task, got.Runs)
			}
			return
		}
		select {
		case <-time.After(10 * time.Millisecond):
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		}
	}
}
