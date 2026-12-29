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
	"github.com/WuErPing/solo/daemon/internal/agent/providers/claude"
	"github.com/WuErPing/solo/daemon/internal/agent/providers/codex"
	"github.com/WuErPing/solo/daemon/internal/agent/providers/kimi"
	"github.com/WuErPing/solo/daemon/internal/agent/providers/pi"
	"github.com/WuErPing/solo/daemon/internal/schedule"
	"github.com/WuErPing/solo/protocol"
)

type mockIdeaClient struct{ *agent.MockAgentClient }

func (mockIdeaClient) Provider() string { return "codex" }

func TestRunOnceRegistersTypedWorkspace(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	dir := filepath.Join(home, "new project")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	ws, ts := newTestWSServer(t)
	conn := dialAndHello(t, ts.URL, "idea-agent")
	defer conn.Close()
	readInitialMessages(t, conn)
	send := func(req protocol.IdeasRequest) protocol.Idea {
		t.Helper()
		req.Type, req.RequestID = "ideas/request", req.Action
		if err := conn.WriteJSON(protocol.WSInboundMessage{Type: "session", Message: mustMarshal(req)}); err != nil {
			t.Fatal(err)
		}
		result := decodeSessionPayload[protocol.IdeasResponsePayload](t, readUntilType(t, conn, "ideas/response"))
		if result.Error != nil || len(result.Ideas) != 1 {
			t.Fatalf("unexpected response: %+v", result)
		}
		return result.Ideas[0]
	}
	i := send(protocol.IdeasRequest{Action: "create", Title: "Review", Prompt: "Review"})
	plan := &protocol.IdeaPlan{AgentSession: true, Cwd: "~/new project", Zone: "UTC", Provider: "codex", Repeat: "now"}
	send(protocol.IdeasRequest{Action: "plan", ID: i.ID, Version: i.Version, Plan: plan})
	if w := ws.workspaceStore.Get(dir); w == nil || w.WorkspaceDirectory != dir {
		t.Fatal("Agent route cannot resolve the typed workspace")
	}
}

// Exercise the same durable queue, executor and single-use Agent path as the
// daemon, substituting only the provider and the usage measurement.
func TestIdeaFromQueueToAgentResult(t *testing.T) {
	run := runIdeaFixture(t, mockIdeaClient{agent.NewMockAgentClient()}, t.TempDir(), "hello")
	if run.AgentID != "" || run.Output != "Mock response to: "+schedule.IdeaRunPrompt("hello") || run.Instructions != "hello" || run.Summary == "" {
		t.Fatalf("run %+v", run)
	}
}

func TestRunOnceRetainsInteractiveAgent(t *testing.T) {
	run := runIdeaFixture(t, mockIdeaClient{agent.NewMockAgentClient()}, t.TempDir(), "hello", func(plan *protocol.IdeaPlan) {
		plan.Repeat = "now"
		plan.AgentSession = true
	})
	if run.AgentID == "" || run.Output != "Mock response to: hello" || run.Summary != run.Output {
		t.Fatalf("unexpected session report: %+v", run)
	}
}

func TestRunOnceSavesInteractiveReply(t *testing.T) {
	for provider, stream := range map[string]string{
		"claude": `{"type":"system","subtype":"init","session_id":"test"}
{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"Checked"}]}}
{"type":"result","subtype":"success","result":"Checked"}`,
		"pi": `{"type":"session","id":"test"}
{"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":"Checked"}]}}
{"type":"turn_end","message":{"role":"assistant","content":[{"type":"text","text":"Checked"}]}}`,
		"codex": `{"type":"thread.started","thread_id":"test"}
{"type":"turn.started"}
{"type":"item.completed","item":{"type":"agent_message","text":"Checked"}}
{"type":"turn.completed"}`,
	} {
		t.Run(provider, func(t *testing.T) {
			dir := t.TempDir()
			bin := filepath.Join(dir, provider)
			script := "#!/bin/sh\nset -eu\ncase \"$*\" in *--ephemeral*|*SOLO_RUN*) exit 1;; esac\ncat <<'EOF'\n" + stream + "\nEOF\n"
			if err := os.WriteFile(bin, []byte(script), 0700); err != nil {
				t.Fatal(err)
			}
			var client agent.AgentClient
			switch provider {
			case "claude":
				client = claude.NewClient(bin, runnerTestLogger)
			case "pi":
				client = pi.NewClient(bin, runnerTestLogger)
			case "codex":
				client = codex.NewClient(bin, runnerTestLogger)
			}
			run := runIdeaFixture(t, client, dir, "review", func(p *protocol.IdeaPlan) {
				p.Provider, p.Repeat, p.AgentSession, p.Reserve = provider, "now", true, 0
			})
			if run.Output != "Checked" || run.Summary != "Checked" {
				t.Fatalf("missing or duplicated reply: %+v", run)
			}
		})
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

func TestIdeaQueueSavesCodexResultAfterLargeCommand(t *testing.T) {
	dir := t.TempDir()
	bin := filepath.Join(dir, "codex")
	const script = `#!/bin/sh
set -eu
[ "$1" = exec ]
echo '{"type":"thread.started","thread_id":"queue"}'
echo '{"type":"turn.started"}'
printf '{"type":"item.completed","item":{"id":"cmd","type":"command_execution","aggregated_output":"%01200000d","exit_code":0}}\n' 0
printf '%s\n' '{"type":"item.completed","item":{"id":"report","type":"agent_message","text":"SOLO_RUN: checked\nSOLO_RESULT: ok"}}'
echo '{"type":"turn.completed"}'
`
	if err := os.WriteFile(bin, []byte(script), 0700); err != nil {
		t.Fatal(err)
	}
	run := runIdeaFixture(t, codex.NewClient(bin, runnerTestLogger), dir, "hello", func(plan *protocol.IdeaPlan) {
		plan.Provider = "codex"
		plan.Repeat = "now"
	})
	if run.Description != "checked" || run.Summary != "ok" || run.Provider != "codex" {
		t.Fatalf("unexpected report: %q / %q from %q", run.Description, run.Summary, run.Provider)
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

// On Kimi Code 2.11.1 stopping a background task can end the original
// session/prompt before the notification turn performs the file write.
func TestLiveKimiIdeaBackgroundTask(t *testing.T) {
	if testing.Short() || os.Getenv("SOLO_TEST_KIMI_ACP") != "1" {
		t.Skip("requires local Kimi Code login")
	}
	dir := t.TempDir()
	run := runIdeaFixture(t, kimi.NewClient("", runnerTestLogger), dir, `Local test. Only use Bash and TaskStop.
Start "sleep 15" using Bash with run_in_background true. Immediately stop that background task with TaskStop.
Then run "printf SOLO_OK > probe.txt" in the foreground and read it back. Do not use the network or access files outside the current temporary directory.
Include the file content in SOLO_RESULT.`)
	b, err := os.ReadFile(filepath.Join(dir, "probe.txt"))
	if err != nil || string(b) != "SOLO_OK" || run.Description == "" || !strings.Contains(run.Summary, "SOLO_OK") {
		t.Fatalf("invalid result: %v, description %q, summary %q", err, run.Description, run.Summary)
	}
}

func TestLiveKimiIdeaAsyncResult(t *testing.T) {
	if testing.Short() || os.Getenv("SOLO_TEST_KIMI_ACP") != "1" {
		t.Skip("requires local Kimi Code login")
	}
	dir := t.TempDir()
	run := runIdeaFixture(t, kimi.NewClient("", runnerTestLogger), dir, `Local test. Only use Bash, no network or file access.
Start "sleep 8 && echo ASYNC_DONE" using Bash with run_in_background true.
Immediately reply with only STARTED, do not wait or call additional tools.
Once notified of completion, include the command output in SOLO_RESULT and describe the operation in SOLO_RUN.`)
	// The final report may describe the earlier STARTED acknowledgement.
	if run.Description == "" || !strings.Contains(run.Summary, "ASYNC_DONE") || strings.HasPrefix(strings.TrimSpace(run.Output), "STARTED") {
		t.Fatalf("expected the notification result, got %q / %q", run.Description, run.Summary)
	}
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
	executor.StartIdeas(ctx, runner, func(_ context.Context, interactive bool) []protocol.UsageQuotaSnapshot {
		if interactive != plan.AgentSession {
			t.Error("quota lookup used the wrong provider transport")
		}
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
			if plan.AgentSession {
				ag := mgr.GetAgent(got.Runs[0].AgentID)
				if ag == nil || ag.Cwd != dir || ag.ToSnapshot().Title == nil || *ag.ToSnapshot().Title != i.Title {
					t.Fatal("run must link to a retained, named Agent in the chosen project")
				}
				// Idle can precede the final snapshot. Close the retained test
				// agent before TempDir cleanup races with its storage writes.
				t.Cleanup(func() {
					if err := mgr.DeleteAgent(ag.ID); err != nil {
						t.Errorf("close test agent: %v", err)
					}
				})
				if err := mgr.SendAgentMessage(ctx, ag.ID, "follow up", nil, nil, "next"); err != nil {
					t.Fatalf("cannot continue the session: %v", err)
				}
				for ag.GetLifecycle() == protocol.AgentRunning && ctx.Err() == nil {
					time.Sleep(5 * time.Millisecond)
				}
				if ag.GetLifecycle() != protocol.AgentIdle {
					t.Fatalf("follow-up ended in %s", ag.GetLifecycle())
				}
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
