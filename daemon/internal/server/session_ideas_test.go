package server

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/WuErPing/solo/daemon/internal/agent"
	"github.com/WuErPing/solo/daemon/internal/agent/providers/kimi"
	"github.com/WuErPing/solo/daemon/internal/schedule"
	"github.com/WuErPing/solo/protocol"
)

type mockIdeaClient struct{ *agent.MockAgentClient }

func (mockIdeaClient) Provider() string { return "codex" }

// Exercise the same durable queue, executor and single-use Agent path as the
// daemon, substituting only the provider and the usage measurement.
func TestIdeaFromQueueToAgentResult(t *testing.T) {
	run := runIdeaFixture(t, mockIdeaClient{agent.NewMockAgentClient()}, t.TempDir(), "hello")
	if run.Output != "Mock response to: "+schedule.IdeaRunPrompt("hello") || run.Instructions != "hello" || run.Summary == "" {
		t.Fatalf("run %+v", run)
	}
}

func TestVerifiedTaskFromQueueToAgentResult(t *testing.T) {
	run := runIdeaFixture(t, mockIdeaClient{agent.NewMockAgentClient()}, t.TempDir(), "fix tests", func(p *protocol.IdeaPlan) {
		p.Attempts = 2
		p.Check = "if [ ! -f marker ]; then touch marker; echo diagnostic; exit 1; fi"
	})
	if len(run.Attempts) != 2 || run.Attempts[0].Status != "rejected" || run.Attempts[1].Status != "passed" || !strings.Contains(run.Output, "diagnostic") {
		t.Fatalf("run %+v", run)
	}
}

func TestIdeaQueueUsesKimiCodeWithoutWire(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("HOME", dir)
	t.Setenv("KIMI_CODE_PATH", "")
	t.Setenv("KIMI_PATH", "/usr/bin/false")
	bin := filepath.Join(dir, ".kimi-code", "bin", "kimi")
	if err := os.MkdirAll(filepath.Dir(bin), 0700); err != nil {
		t.Fatal(err)
	}
	const script = `#!/bin/sh
set -eu
[ "$1" = acp ]
read -r msg
echo '{"id":1,"result":{"protocolVersion":1}}'
read -r msg
echo '{"id":2,"result":{"sessionId":"queue"}}'
read -r msg
case "$msg" in *'"modeId":"yolo"'*) ;; *) exit 1;; esac
echo '{"id":3,"result":{}}'
read -r msg
case "$msg" in *'SOLO_RUN:'*'hello'*) ;; *) exit 1;; esac
printf '%s\n' '{"method":"session/update","params":{"sessionId":"queue","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"SOLO_RUN: checked\nSOLO_RESULT: ok"}}}}'
echo '{"id":4,"result":{"stopReason":"end_turn"}}'
`
	if err := os.WriteFile(bin, []byte(script), 0700); err != nil {
		t.Fatal(err)
	}
	run := runIdeaFixture(t, kimi.NewClient("", runnerTestLogger), dir, "hello")
	if run.Description != "checked" || run.Summary != "ok" || run.Provider != "kimi" {
		t.Fatalf("run %+v", run)
	}
}

// Opt in explicitly: runs one paid turn in a temporary directory.
func TestLiveKimiIdeaQueue(t *testing.T) {
	if testing.Short() || os.Getenv("SOLO_TEST_KIMI_ACP") != "1" {
		t.Skip("requires local Kimi Code login")
	}
	dir := t.TempDir()
	run := runIdeaFixture(t, kimi.NewClient("", runnerTestLogger), dir, "在当前临时目录只创建一个名为 probe.txt 的文件，内容为 SOLO_OK。读取确认后用中文简述结果。仅做这项检查，不要访问网络或操作目录外的文件。")
	b, err := os.ReadFile(filepath.Join(dir, "probe.txt"))
	if err != nil || strings.TrimSpace(string(b)) != "SOLO_OK" || run.Description == "" || run.Summary == "" {
		t.Fatalf("invalid result: %v, description %q, summary %q", err, run.Description, run.Summary)
	}
	t.Logf("Kimi scheduled turn: %s / %s", run.Description, run.Summary)
}

func runIdeaFixture(t *testing.T, client agent.AgentClient, dir, prompt string, configure ...func(*protocol.IdeaPlan)) protocol.IdeaRun {
	t.Helper()
	storeDir := t.TempDir()
	start := time.Now().UTC().Add(-time.Minute).Truncate(time.Minute)
	plan := protocol.IdeaPlan{Cwd: dir, Zone: "UTC", Date: start.Format("2006-01-02"), Start: start.Format("15:04"), End: start.Add(time.Hour).Format("15:04"), Provider: "auto", Repeat: "once", Reserve: 20}
	for _, fn := range configure {
		fn(&plan)
	}
	i := protocol.Idea{ID: "test", Version: 1, Title: "review", Prompt: prompt, Runs: []protocol.IdeaRun{}, Task: &protocol.IdeaTask{Status: "queued", Plan: plan, NextAt: start.Format(time.RFC3339)}}
	data, err := json.Marshal(map[string]protocol.Idea{i.ID: i})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(storeDir, "ideas.json"), data, 0600); err != nil {
		t.Fatal(err)
	}
	store := schedule.NewStore(schedule.WithDataPath(filepath.Join(storeDir, "schedules.json")))
	storage := agent.NewAgentStorage(filepath.Join(storeDir, "agents"), runnerTestLogger)
	if err := storage.Initialize(); err != nil {
		t.Fatal(err)
	}
	registry := agent.NewProviderRegistry()
	registry.Register(client)
	mgr := agent.NewAgentManager(storage, registry, runnerTestLogger)
	if err := mgr.Initialize(context.Background()); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	runner := newDaemonRunner(mgr, runnerTestLogger)
	runner.ctx = ctx
	runner.runTurn = mgr.RunScheduledTurn
	executor := schedule.NewExecutor(store, runner, 20*time.Millisecond, runnerTestLogger)
	executor.StartIdeas(ctx, runner, func(context.Context) []protocol.UsageQuotaSnapshot {
		used := 11.0
		return []protocol.UsageQuotaSnapshot{{Provider: client.Provider(), Quotas: []protocol.UsageQuota{{Name: "codex_primary", UsedPct: &used}}}}
	})
	defer func() { cancel(); executor.Wait() }()
	for {
		list, err := store.Ideas.Apply(protocol.IdeasRequest{Action: "list"})
		if err != nil || len(list) != 1 {
			t.Fatalf("%v %v", list, err)
		}
		got := list[0]
		if got.Task.Status != "queued" && got.Task.Status != "running" {
			if got.Task.Status != "completed" || len(got.Runs) != 1 {
				t.Fatalf("task %+v runs %+v", got.Task, got.Runs)
			}
			reloaded := schedule.NewStore(schedule.WithDataPath(filepath.Join(storeDir, "schedules.json")))
			saved, err := reloaded.Ideas.Apply(protocol.IdeasRequest{Action: "list"})
			if err != nil || len(saved) != 1 || len(saved[0].Runs) != 1 || !reflect.DeepEqual(saved[0].Runs[0], got.Runs[0]) {
				t.Fatalf("saved result: %v, %v", saved, err)
			}
			return got.Runs[0]
		}
		select {
		case <-time.After(10 * time.Millisecond):
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		}
	}
}
