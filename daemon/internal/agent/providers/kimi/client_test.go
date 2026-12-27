package kimi

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/WuErPing/solo/daemon/internal/agent"
	"github.com/WuErPing/solo/daemon/internal/agent/base"
	"github.com/WuErPing/solo/protocol"
)

// --- RED Phase: Write failing tests for Client ---

func TestKimiAgentClient_Provider_ReturnsKimi(t *testing.T) {
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	client := NewClient("", logger)

	if got := client.Provider(); got != "kimi" {
		t.Errorf("Provider() = %q, want %q", got, "kimi")
	}
}

func TestKimiAgentClient_IsAvailable_BinaryNotFound(t *testing.T) {
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	client := NewClient("/nonexistent/kimi", logger)

	if err := client.IsAvailable(context.Background()); err == nil {
		t.Error("IsAvailable() = nil, want error for missing binary")
	}
}

func TestKimiAgentClient_IsAvailable_BinaryFound(t *testing.T) {
	// Create a temporary executable file to simulate kimi binary.
	tmpDir := t.TempDir()
	fakeBinary := filepath.Join(tmpDir, "kimi-cli")
	if err := os.WriteFile(fakeBinary, []byte("#!/bin/sh\necho ok"), 0755); err != nil {
		t.Fatalf("failed to create fake binary: %v", err)
	}

	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	client := NewClient(fakeBinary, logger)

	if err := client.IsAvailable(context.Background()); err != nil {
		t.Errorf("IsAvailable() = %v, want nil", err)
	}
}

func TestKimiAgentClient_ListModels_ReturnsStaticModels(t *testing.T) {
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	client := NewClient("", logger)

	models, err := client.ListModels(context.Background(), "")
	if err != nil {
		t.Fatalf("ListModels() = %v", err)
	}

	if len(models) == 0 {
		t.Error("ListModels() returned empty list, want non-empty")
	}

	foundDefault := false
	for _, m := range models {
		if m.IsDefault {
			foundDefault = true
		}
		if m.Provider != "kimi" {
			t.Errorf("model provider = %q, want %q", m.Provider, "kimi")
		}
	}
	if !foundDefault {
		t.Error("ListModels() has no default model")
	}
}

func TestKimiAgentClient_ListModels_ReadsKimiCodeConfig(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	configDir := filepath.Join(home, ".kimi-code")
	if err := os.MkdirAll(configDir, 0755); err != nil {
		t.Fatalf("failed to create config directory: %v", err)
	}
	config := `default_model = "kimi-code/k3.1-pro"

[models."kimi-code/kimi-for-coding"]
model = "kimi-for-coding"
display_name = "K2.8 Preview"
max_context_size = 1048576

[models."kimi-code/kimi-for-coding-highspeed"]
model = "kimi-for-coding-highspeed"
display_name = "K2.7 Code Highspeed"
max_context_size = 262144

[models."kimi-code/k3"]
model = "k3"
display_name = "K3"
max_context_size = 1048576

[models."kimi-code/k3-256k"]
model = "k3-256k"
display_name = "K3-256k"
max_context_size = 262144

[models."kimi-code/k3.1-pro-highspeed"]
model = "k3.1-pro-highspeed"
display_name = "K3.1 Pro Highspeed 2x Usage Cost"
max_context_size = 1048576

[models."kimi-code/k3.1-pro"]
model = "k3.1-pro"
display_name = "K3.1 Pro"
max_context_size = 1048576
`
	if err := os.WriteFile(filepath.Join(configDir, "config.toml"), []byte(config), 0600); err != nil {
		t.Fatalf("failed to write config: %v", err)
	}

	client := NewClient("", slog.New(slog.NewTextHandler(io.Discard, nil)))
	models, err := client.ListModels(context.Background(), "")
	if err != nil {
		t.Fatalf("ListModels() = %v", err)
	}

	wantLabels := map[string]string{
		"auto":                                "Auto",
		"kimi-code/kimi-for-coding":           "K2.8 Preview",
		"kimi-code/kimi-for-coding-highspeed": "K2.7 Code Highspeed",
		"kimi-code/k3":                        "K3",
		"kimi-code/k3-256k":                   "K3-256k",
		"kimi-code/k3.1-pro-highspeed":        "K3.1 Pro Highspeed 2x Usage Cost",
		"kimi-code/k3.1-pro":                  "K3.1 Pro",
	}
	if len(models) != len(wantLabels) {
		t.Fatalf("ListModels() returned %d models, want %d: %+v", len(models), len(wantLabels), models)
	}
	for _, model := range models {
		wantLabel, ok := wantLabels[model.ID]
		if !ok {
			t.Errorf("unexpected model ID %q", model.ID)
			continue
		}
		if model.Label != wantLabel {
			t.Errorf("model %q label = %q, want %q", model.ID, model.Label, wantLabel)
		}
	}
}

func TestKimiAgentClient_ListClientCommands_ReturnsStaticCommands(t *testing.T) {
	logger := slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: slog.LevelError}))
	client := NewClient("", logger)
	// ListClientCommands requires the kimi binary only for its IsAvailable
	// gate; skip explicitly when the binary is absent instead of silently
	// passing on error.
	if err := client.IsAvailable(context.Background()); err != nil {
		t.Skipf("kimi binary not available in test environment: %v", err)
	}
	cmds, err := client.ListClientCommands(context.Background(), "/tmp")
	if err != nil {
		t.Fatalf("ListClientCommands() = %v", err)
	}
	if len(cmds) == 0 {
		t.Fatal("expected non-empty command list")
	}
	foundInit := false
	for _, c := range cmds {
		if c.Name == "init" {
			foundInit = true
		}
	}
	if !foundInit {
		t.Error("expected 'init' command in list")
	}
}

func TestKimiAgentClient_ListModes_ReturnsStaticModes(t *testing.T) {
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	client := NewClient("", logger)

	modes, err := client.ListModes(context.Background(), "")
	if err != nil {
		t.Fatalf("ListModes() = %v", err)
	}

	if len(modes) == 0 {
		t.Error("ListModes() returned empty list, want non-empty")
	}

	expectedIDs := map[string]bool{"default": false, "bypassPermissions": false, "plan": false}
	for _, m := range modes {
		if _, ok := expectedIDs[m.ID]; ok {
			expectedIDs[m.ID] = true
		}
	}
	for id, found := range expectedIDs {
		if !found {
			t.Errorf("ListModes() missing expected mode %q", id)
		}
	}
}

func TestKimiAgentClient_CreateSession_ReturnsSession(t *testing.T) {
	// Create a fake kimi binary so IsAvailable succeeds regardless of whether
	// kimi-cli is actually installed on the host (it is on some dev machines
	// via `uv tool install`, but not in CI). CreateSession only stats the
	// path; it does not exec the binary.
	tmpDir := t.TempDir()
	fakeBinary := filepath.Join(tmpDir, "kimi-cli")
	if err := os.WriteFile(fakeBinary, []byte("#!/bin/sh\necho ok"), 0755); err != nil {
		t.Fatalf("failed to create fake binary: %v", err)
	}

	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	client := NewClient(fakeBinary, logger)

	config := &protocol.AgentSessionConfig{
		Provider: "kimi",
		Cwd:      "/tmp/test",
	}

	session, err := client.CreateSession(context.Background(), config)
	if err != nil {
		t.Fatalf("CreateSession() = %v", err)
	}
	if session == nil {
		t.Fatal("CreateSession() returned nil session")
	}
}

func TestKimiAgentClient_ResumeSession_ReturnsSession(t *testing.T) {
	// Create a fake kimi binary so IsAvailable succeeds regardless of whether
	// kimi-cli is actually installed on the host (it is on some dev machines
	// via `uv tool install`, but not in CI). ResumeSession only stats the
	// path; it does not exec the binary.
	tmpDir := t.TempDir()
	fakeBinary := filepath.Join(tmpDir, "kimi-cli")
	if err := os.WriteFile(fakeBinary, []byte("#!/bin/sh\necho ok"), 0755); err != nil {
		t.Fatalf("failed to create fake binary: %v", err)
	}

	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	client := NewClient(fakeBinary, logger)

	handle := &protocol.AgentPersistenceHandle{
		Provider:  "kimi",
		SessionID: "test-session-id",
		Metadata: map[string]interface{}{
			"cwd": "/tmp/test",
		},
	}

	session, err := client.ResumeSession(context.Background(), handle)
	if err != nil {
		t.Fatalf("ResumeSession() = %v", err)
	}
	if session == nil {
		t.Fatal("ResumeSession() returned nil session")
	}
}

// --- RED Phase: kimiWireTranslator tests ---

func TestKimiWireTranslator_EmitsStreamEvents(t *testing.T) {
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	sess := newKimiSession("fake-kimi", &protocol.AgentSessionConfig{}, logger)
	tr := &kimiWireTranslator{session: sess}

	tests := []struct {
		name         string
		wire         string
		wantTerminal bool
		wantLen      int
		check        func(t *testing.T, evts []interface{})
	}{
		{
			name:         "TurnBegin",
			wire:         `{"jsonrpc":"2.0","method":"event","params":{"type":"TurnBegin","payload":{"user_input":"test prompt"}}}`,
			wantTerminal: false,
			wantLen:      1,
			check: func(t *testing.T, evts []interface{}) {
				evt := evts[0].(agent.AgentStreamEvent)
				se, ok := evt.Event.(protocol.StreamEvent)
				if !ok {
					t.Fatalf("expected protocol.StreamEvent, got %T", evt.Event)
				}
				if se.StreamEventType() != "thread_started" {
					t.Errorf("type = %q, want thread_started", se.StreamEventType())
				}
				ts, ok := se.(protocol.ThreadStartedStreamEvent)
				if !ok {
					t.Fatalf("expected ThreadStartedStreamEvent, got %T", se)
				}
				if ts.Provider != "kimi" {
					t.Errorf("provider = %q, want kimi", ts.Provider)
				}
			},
		},
		{
			name:         "ContentPart text",
			wire:         `{"jsonrpc":"2.0","method":"event","params":{"type":"ContentPart","payload":{"type":"text","text":"Hello world"}}}`,
			wantTerminal: false,
			wantLen:      1,
			check: func(t *testing.T, evts []interface{}) {
				evt := evts[0].(agent.AgentStreamEvent)
				tl, ok := evt.Event.(protocol.TimelineStreamEvent)
				if !ok {
					t.Fatalf("expected TimelineStreamEvent, got %T", evt.Event)
				}
				if tl.Provider != "kimi" {
					t.Errorf("provider = %q, want kimi", tl.Provider)
				}
				if tl.Item.Type != "assistant_message" || tl.Item.Text != "Hello world" {
					t.Errorf("item = %+v, want assistant_message/Hello world", tl.Item)
				}
				data, err := json.Marshal(tl)
				if err != nil {
					t.Fatalf("marshal: %v", err)
				}
				if !strings.Contains(string(data), `"type":"timeline"`) {
					t.Errorf("JSON missing timeline type: %s", data)
				}
			},
		},
		{
			name:         "ContentPart think",
			wire:         `{"jsonrpc":"2.0","method":"event","params":{"type":"ContentPart","payload":{"type":"think","think":"Let me think..."}}}`,
			wantTerminal: false,
			wantLen:      1,
			check: func(t *testing.T, evts []interface{}) {
				evt := evts[0].(agent.AgentStreamEvent)
				tl := evt.Event.(protocol.TimelineStreamEvent)
				if tl.Item.Type != "reasoning" || tl.Item.Text != "Let me think..." {
					t.Errorf("item = %+v", tl.Item)
				}
			},
		},
		{
			name:         "ToolCall",
			wire:         `{"jsonrpc":"2.0","method":"event","params":{"type":"ToolCall","payload":{"type":"function","id":"tc-1","function":{"name":"read_file","arguments":"{\"path\":\"main.py\"}"}}}}`,
			wantTerminal: false,
			wantLen:      1,
			check: func(t *testing.T, evts []interface{}) {
				evt := evts[0].(agent.AgentStreamEvent)
				tl := evt.Event.(protocol.TimelineStreamEvent)
				if tl.Item.Type != "tool_call" {
					t.Errorf("item.Type = %q, want tool_call", tl.Item.Type)
				}
				if tl.Item.CallID != "tc-1" {
					t.Errorf("item.CallID = %q, want tc-1", tl.Item.CallID)
				}
				if tl.Item.Name != "read_file" {
					t.Errorf("item.Name = %q, want read_file", tl.Item.Name)
				}
				if tl.Item.Status != "running" {
					t.Errorf("item.Status = %q, want running", tl.Item.Status)
				}
			},
		},
		{
			name:         "ToolResult completed",
			wire:         `{"jsonrpc":"2.0","method":"event","params":{"type":"ToolResult","payload":{"tool_call_id":"tc-1","return_value":{"is_error":false}}}}`,
			wantTerminal: false,
			wantLen:      1,
			check: func(t *testing.T, evts []interface{}) {
				evt := evts[0].(agent.AgentStreamEvent)
				tl := evt.Event.(protocol.TimelineStreamEvent)
				if tl.Item.Type != "tool_call" || tl.Item.CallID != "tc-1" || tl.Item.Status != "completed" {
					t.Errorf("item = %+v", tl.Item)
				}
			},
		},
		{
			name:         "ToolResult failed",
			wire:         `{"jsonrpc":"2.0","method":"event","params":{"type":"ToolResult","payload":{"tool_call_id":"tc-1","return_value":{"is_error":true}}}}`,
			wantTerminal: false,
			wantLen:      1,
			check: func(t *testing.T, evts []interface{}) {
				evt := evts[0].(agent.AgentStreamEvent)
				tl := evt.Event.(protocol.TimelineStreamEvent)
				if tl.Item.Status != "failed" {
					t.Errorf("status = %q, want failed", tl.Item.Status)
				}
			},
		},
		{
			name:         "TurnEnd",
			wire:         `{"jsonrpc":"2.0","method":"event","params":{"type":"TurnEnd","payload":{}}}`,
			wantTerminal: true,
			wantLen:      1,
			check: func(t *testing.T, evts []interface{}) {
				evt := evts[0].(agent.AgentStreamEvent)
				tc, ok := evt.Event.(protocol.TurnCompletedStreamEvent)
				if !ok {
					t.Fatalf("expected TurnCompletedStreamEvent, got %T", evt.Event)
				}
				if tc.Provider != "kimi" {
					t.Errorf("provider = %q, want kimi", tc.Provider)
				}
				data, err := json.Marshal(tc)
				if err != nil {
					t.Fatalf("marshal: %v", err)
				}
				if !strings.Contains(string(data), `"type":"turn_completed"`) {
					t.Errorf("JSON missing turn_completed type: %s", data)
				}
			},
		},
		{
			name:         "ApprovalRequest uses JSON-RPC request method",
			wire:         `{"jsonrpc":"2.0","method":"request","id":"appr-1","params":{"type":"ApprovalRequest","payload":{"id":"appr-1","tool_call_id":"tc-1","sender":"file_editor","action":"write","description":"write main.py"}}}`,
			wantTerminal: false,
			wantLen:      1,
			check: func(t *testing.T, evts []interface{}) {
				evt := evts[0].(agent.AgentStreamEvent)
				pr, ok := evt.Event.(protocol.PermissionRequestedStreamEvent)
				if !ok {
					t.Fatalf("expected PermissionRequestedStreamEvent, got %T", evt.Event)
				}
				if pr.Request.Detail != nil || pr.Request.Description != "write main.py" {
					t.Errorf("untyped tool must use plain description and input, got %+v", pr.Request)
				}
				if pr.Provider != "kimi" {
					t.Errorf("provider = %q, want kimi", pr.Provider)
				}
				if pr.Request.ID != "appr-1" || pr.Request.Kind != "tool" || pr.Request.Title != "write" {
					t.Errorf("request = %+v", pr.Request)
				}
			},
		},
		{
			name:         "CompactionBegin",
			wire:         `{"jsonrpc":"2.0","method":"event","params":{"type":"CompactionBegin","payload":{}}}`,
			wantTerminal: false,
			wantLen:      1,
			check: func(t *testing.T, evts []interface{}) {
				evt := evts[0].(agent.AgentStreamEvent)
				tl := evt.Event.(protocol.TimelineStreamEvent)
				if tl.Item.Type != "compaction" || tl.Item.CompactionStatus != "loading" {
					t.Errorf("item = %+v", tl.Item)
				}
			},
		},
		{
			name:         "CompactionEnd",
			wire:         `{"jsonrpc":"2.0","method":"event","params":{"type":"CompactionEnd","payload":{}}}`,
			wantTerminal: false,
			wantLen:      1,
			check: func(t *testing.T, evts []interface{}) {
				evt := evts[0].(agent.AgentStreamEvent)
				tl := evt.Event.(protocol.TimelineStreamEvent)
				if tl.Item.Type != "compaction" || tl.Item.CompactionStatus != "completed" {
					t.Errorf("item = %+v", tl.Item)
				}
			},
		},
		{
			name:         "StepRetry",
			wire:         `{"jsonrpc":"2.0","method":"event","params":{"type":"StepRetry","payload":{"n":1,"next_attempt":2,"max_attempts":3,"wait_s":5,"error_type":"rate_limit"}}}`,
			wantTerminal: false,
			wantLen:      1,
			check: func(t *testing.T, evts []interface{}) {
				evt := evts[0].(agent.AgentStreamEvent)
				tl := evt.Event.(protocol.TimelineStreamEvent)
				if tl.Item.Type != "error" {
					t.Errorf("item.Type = %q, want error", tl.Item.Type)
				}
				want := "Step 1 retry 2/3 after 5s: rate_limit"
				if tl.Item.Text != want {
					t.Errorf("item.Text = %q, want %q", tl.Item.Text, want)
				}
			},
		},
		{
			name:         "UnknownEvent ignored",
			wire:         `{"jsonrpc":"2.0","method":"event","params":{"type":"UnknownEvent","payload":{}}}`,
			wantTerminal: false,
			wantLen:      0,
			check:        func(_ *testing.T, _ []interface{}) {},
		},
		{
			name:         "NonEvent method ignored",
			wire:         `{"jsonrpc":"2.0","id":"2","result":{"status":"finished"}}`,
			wantTerminal: false,
			wantLen:      0,
			check:        func(_ *testing.T, _ []interface{}) {},
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			events, isTerminal, err := tr.Translate([]byte(tt.wire), time.Now())
			if err != nil {
				t.Fatalf("Translate error: %v", err)
			}
			if isTerminal != tt.wantTerminal {
				t.Errorf("isTerminal = %v, want %v", isTerminal, tt.wantTerminal)
			}
			if len(events) != tt.wantLen {
				t.Fatalf("expected %d events, got %d", tt.wantLen, len(events))
			}
			if tt.wantLen > 0 {
				tt.check(t, events)
			}
		})
	}
}

func translateKimiTimelineItem(t *testing.T, tr *kimiWireTranslator, wire string) protocol.TimelineItem {
	t.Helper()
	events, _, err := tr.Translate([]byte(wire), time.Now())
	if err != nil {
		t.Fatalf("Translate() error = %v", err)
	}
	if len(events) != 1 {
		t.Fatalf("expected 1 event, got %d", len(events))
	}
	evt := events[0].(agent.AgentStreamEvent)
	timeline, ok := evt.Event.(protocol.TimelineStreamEvent)
	if !ok {
		t.Fatalf("expected TimelineStreamEvent, got %T", evt.Event)
	}
	return timeline.Item
}

func TestKimiWireTranslator_PreservesShellCommandAndOutput(t *testing.T) {
	sess := newKimiSession("fake-kimi", &protocol.AgentSessionConfig{}, slog.New(slog.NewTextHandler(io.Discard, nil)))
	tr := &kimiWireTranslator{session: sess}

	running := translateKimiTimelineItem(t, tr, `{"jsonrpc":"2.0","method":"event","params":{"type":"ToolCall","payload":{"type":"function","id":"shell-1","function":{"name":"shell","arguments":"{\"command\":\"printf hello\"}"}}}}`)
	runningDetail, ok := running.Detail.(protocol.ShellDetail)
	if !ok {
		t.Fatalf("running detail = %T, want ShellDetail", running.Detail)
	}
	if runningDetail.Command != "printf hello" {
		t.Errorf("running command = %q, want printf hello", runningDetail.Command)
	}

	completed := translateKimiTimelineItem(t, tr, `{"jsonrpc":"2.0","method":"event","params":{"type":"ToolResult","payload":{"tool_call_id":"shell-1","return_value":{"is_error":false,"output":"hello\n"}}}}`)
	completedDetail, ok := completed.Detail.(protocol.ShellDetail)
	if !ok {
		t.Fatalf("completed detail = %T, want ShellDetail", completed.Detail)
	}
	if completedDetail.Command != "printf hello" {
		t.Errorf("completed command = %q, want printf hello", completedDetail.Command)
	}
	if completedDetail.Output != "hello\n" {
		t.Errorf("completed output = %q, want hello newline", completedDetail.Output)
	}
}

func TestKimiWireTranslator_PreservesUnknownToolInputAndOutput(t *testing.T) {
	sess := newKimiSession("fake-kimi", &protocol.AgentSessionConfig{}, slog.New(slog.NewTextHandler(io.Discard, nil)))
	tr := &kimiWireTranslator{session: sess}

	running := translateKimiTimelineItem(t, tr, `{"jsonrpc":"2.0","method":"event","params":{"type":"ToolCall","payload":{"type":"function","id":"custom-1","function":{"name":"custom_tool","arguments":"{\"query\":\"solo\"}"}}}}`)
	runningDetail, ok := running.Detail.(protocol.UnknownDetail)
	if !ok {
		t.Fatalf("running detail = %T, want UnknownDetail", running.Detail)
	}
	input, ok := runningDetail.Input.(map[string]interface{})
	if !ok || input["query"] != "solo" {
		t.Errorf("running input = %#v, want query=solo", runningDetail.Input)
	}

	completed := translateKimiTimelineItem(t, tr, `{"jsonrpc":"2.0","method":"event","params":{"type":"ToolResult","payload":{"tool_call_id":"custom-1","return_value":{"is_error":false,"content":"done"}}}}`)
	completedDetail, ok := completed.Detail.(protocol.UnknownDetail)
	if !ok {
		t.Fatalf("completed detail = %T, want UnknownDetail", completed.Detail)
	}
	output, ok := completedDetail.Output.(map[string]interface{})
	if !ok || output["content"] != "done" {
		t.Errorf("completed output = %#v, want content=done", completedDetail.Output)
	}
}

func translateKimiEvents(t *testing.T, tr *kimiWireTranslator, wire string) []interface{} {
	t.Helper()
	events, _, err := tr.Translate([]byte(wire), time.Now())
	if err != nil {
		t.Fatalf("Translate() error = %v", err)
	}
	return events
}

// Kimi CLI 1.47 sends ToolCall with empty arguments and streams the JSON via
// ToolCallPart events; the tool name is the CLI's own (e.g. "Shell").
func TestKimiWireTranslator_AssemblesStreamedToolCallArguments(t *testing.T) {
	sess := newKimiSession("fake-kimi", &protocol.AgentSessionConfig{}, slog.New(slog.NewTextHandler(io.Discard, nil)))
	tr := &kimiWireTranslator{session: sess}

	if events := translateKimiEvents(t, tr, `{"jsonrpc":"2.0","method":"event","params":{"type":"ToolCall","payload":{"type":"function","id":"tool_1","function":{"name":"Shell","arguments":""},"extras":null}}}`); len(events) != 0 {
		t.Fatalf("ToolCall with empty arguments emitted %d events, want 0 until arguments arrive", len(events))
	}
	for _, part := range []string{`{\"command\":\"`, `ls`, ` -la`, `\"`} {
		if events := translateKimiEvents(t, tr, `{"jsonrpc":"2.0","method":"event","params":{"type":"ToolCallPart","payload":{"arguments_part":"`+part+`"}}}`); len(events) != 0 {
			t.Fatalf("partial ToolCallPart %q emitted %d events, want 0", part, len(events))
		}
	}

	running := translateKimiTimelineItem(t, tr, `{"jsonrpc":"2.0","method":"event","params":{"type":"ToolCallPart","payload":{"arguments_part":"}"}}}`)
	if running.Status != "running" || running.CallID != "tool_1" || running.Name != "Shell" {
		t.Fatalf("running item = %+v, want running Shell tool_1", running)
	}
	runningDetail, ok := running.Detail.(protocol.ShellDetail)
	if !ok {
		t.Fatalf("running detail = %T, want ShellDetail", running.Detail)
	}
	if runningDetail.Command != "ls -la" {
		t.Errorf("running command = %q, want ls -la", runningDetail.Command)
	}

	completed := translateKimiTimelineItem(t, tr, `{"jsonrpc":"2.0","method":"event","params":{"type":"ToolResult","payload":{"tool_call_id":"tool_1","return_value":{"is_error":false,"output":"total 0\n","message":"Command executed successfully.","display":[],"extras":null}}}}`)
	completedDetail, ok := completed.Detail.(protocol.ShellDetail)
	if !ok {
		t.Fatalf("completed detail = %T, want ShellDetail", completed.Detail)
	}
	if completedDetail.Command != "ls -la" {
		t.Errorf("completed command = %q, want ls -la", completedDetail.Command)
	}
	if completedDetail.Output != "total 0\n" {
		t.Errorf("completed output = %q, want total 0", completedDetail.Output)
	}
}

func TestKimiWireTranslator_FlushesPendingToolCallOnNextEvent(t *testing.T) {
	sess := newKimiSession("fake-kimi", &protocol.AgentSessionConfig{}, slog.New(slog.NewTextHandler(io.Discard, nil)))
	tr := &kimiWireTranslator{session: sess}

	translateKimiEvents(t, tr, `{"jsonrpc":"2.0","method":"event","params":{"type":"ToolCall","payload":{"type":"function","id":"tool_2","function":{"name":"ReadFile","arguments":""}}}}`)
	translateKimiEvents(t, tr, `{"jsonrpc":"2.0","method":"event","params":{"type":"ToolCallPart","payload":{"arguments_part":"{\"path\":\"main.go\""}}}`)

	events := translateKimiEvents(t, tr, `{"jsonrpc":"2.0","method":"event","params":{"type":"ContentPart","payload":{"type":"text","text":"Reading..."}}}`)
	if len(events) != 2 {
		t.Fatalf("expected flushed tool_call + assistant message, got %d events", len(events))
	}
	flushed := events[0].(agent.AgentStreamEvent).Event.(protocol.TimelineStreamEvent).Item
	if flushed.Type != "tool_call" || flushed.CallID != "tool_2" || flushed.Status != "running" {
		t.Fatalf("flushed item = %+v, want running tool_call tool_2", flushed)
	}
	detail, ok := flushed.Detail.(protocol.ReadDetail)
	if !ok {
		t.Fatalf("flushed detail = %T, want ReadDetail", flushed.Detail)
	}
	if detail.FilePath != "" {
		t.Errorf("incomplete JSON should not yield a file path, got %q", detail.FilePath)
	}

	completed := translateKimiTimelineItem(t, tr, `{"jsonrpc":"2.0","method":"event","params":{"type":"ToolResult","payload":{"tool_call_id":"tool_2","return_value":{"is_error":false,"output":"package main\n"}}}}`)
	if completed.Status != "completed" || completed.CallID != "tool_2" {
		t.Fatalf("completed item = %+v, want completed tool_2", completed)
	}
}

func TestKimiWireTranslator_ToolResultWithoutPartsSkipsRunning(t *testing.T) {
	sess := newKimiSession("fake-kimi", &protocol.AgentSessionConfig{}, slog.New(slog.NewTextHandler(io.Discard, nil)))
	tr := &kimiWireTranslator{session: sess}

	translateKimiEvents(t, tr, `{"jsonrpc":"2.0","method":"event","params":{"type":"ToolCall","payload":{"type":"function","id":"tool_3","function":{"name":"Shell","arguments":""}}}}`)
	completed := translateKimiTimelineItem(t, tr, `{"jsonrpc":"2.0","method":"event","params":{"type":"ToolResult","payload":{"tool_call_id":"tool_3","return_value":{"is_error":false,"output":"ok\n"}}}}`)
	if completed.Status != "completed" || completed.Name != "Shell" {
		t.Fatalf("completed item = %+v, want completed Shell", completed)
	}
	if _, ok := completed.Detail.(protocol.ShellDetail); !ok {
		t.Fatalf("completed detail = %T, want ShellDetail", completed.Detail)
	}
}

// --- RED Phase: kimiSession JSON-RPC communication tests ---

// fakeWriteCloser is a test double that captures writes without blocking.
type fakeWriteCloser struct {
	mu     sync.Mutex
	data   []byte
	closed bool
}

func (f *fakeWriteCloser) Write(p []byte) (int, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.closed {
		return 0, fmt.Errorf("write to closed fakeWriteCloser")
	}
	f.data = append(f.data, p...)
	return len(p), nil
}

func (f *fakeWriteCloser) Close() error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.closed = true
	return nil
}

func (f *fakeWriteCloser) String() string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return string(f.data)
}

// fakeKimiProcessManager is a test double for Wire mode.
type fakeKimiProcessManager struct {
	stdout    io.ReadCloser
	stderr    io.ReadCloser
	stdin     io.WriteCloser
	cmd       *exec.Cmd
	started   bool
	startArgs []string
}

func newFakeKimiProcessManager(stdout io.ReadCloser, stderr io.ReadCloser, stdin io.WriteCloser, cmd *exec.Cmd) *fakeKimiProcessManager {
	return &fakeKimiProcessManager{stdout: stdout, stderr: stderr, stdin: stdin, cmd: cmd}
}

func (f *fakeKimiProcessManager) Start(_ context.Context, args []string, _ string, _ []string) (io.ReadCloser, io.ReadCloser, io.WriteCloser, *exec.Cmd, error) {
	f.started = true
	f.startArgs = args
	return f.stdout, f.stderr, f.stdin, f.cmd, nil
}

func (f *fakeKimiProcessManager) Stop(_ *exec.Cmd, _ time.Duration) error { return nil }
func (f *fakeKimiProcessManager) Interrupt(_ *exec.Cmd) error             { return nil }
func (f *fakeKimiProcessManager) Kill(_ *exec.Cmd) error                  { return nil }
func (f *fakeKimiProcessManager) DrainStderr(_ io.ReadCloser)             {}
func (f *fakeKimiProcessManager) WaitForExit(_ *exec.Cmd) (int, error)    { return 0, nil }

// newTestKimiSessionWithPipes creates a kimiSession wired to fake pipes for testing.
func newTestKimiSessionWithPipes(logger *slog.Logger) (*kimiSession, *io.PipeWriter, *fakeWriteCloser) {
	stdoutR, stdoutW := io.Pipe()
	fakeStdin := &fakeWriteCloser{}
	fakeCmd := exec.Command("sleep", "3600")

	s := &kimiSession{
		base:       base.NewBaseSession(kimiProviderName, &protocol.AgentSessionConfig{Cwd: "/tmp/test"}, logger),
		dispatcher: base.NewChannelDispatcher(logger),
		binaryPath: "fake-kimi",
		stdinPipe:  fakeStdin,
		process:    newFakeKimiProcessManager(stdoutR, io.NopCloser(nil), fakeStdin, fakeCmd),
		turnGuard:  base.NewTurnGuard(),
	}
	return s, stdoutW, fakeStdin
}

func TestKimiSession_Run_SendsInitializeAndPrompt(t *testing.T) {
	logger := slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: slog.LevelError}))
	sess, stdoutW, stdinR := newTestKimiSessionWithPipes(logger)

	// Write Wire events to stdout so the pump can read them.
	go func() {
		stdoutW.Write([]byte(`{"jsonrpc":"2.0","method":"event","params":{"type":"TurnBegin","payload":{"user_input":"hello"}}}` + "\n"))
		stdoutW.Write([]byte(`{"jsonrpc":"2.0","method":"event","params":{"type":"ContentPart","payload":{"type":"text","text":"Hi!"}}}` + "\n"))
		stdoutW.Write([]byte(`{"jsonrpc":"2.0","method":"event","params":{"type":"TurnEnd","payload":{}}}` + "\n"))
	}()

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()

	_, err := sess.Run(ctx, "hello", nil, nil, "")
	if err != nil {
		t.Fatalf("Run() = %v", err)
	}

	// Verify initialize and prompt were sent via stdin.
	stdinText := stdinR.String()

	if !strings.Contains(stdinText, `"method":"initialize"`) {
		t.Error("expected initialize request in stdin")
	}
	if !strings.Contains(stdinText, `"method":"prompt"`) {
		t.Error("expected prompt request in stdin")
	}
}

func TestKimiSession_Interrupt_SendsCancel(t *testing.T) {
	logger := slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: slog.LevelError}))
	sess, stdoutW, stdinR := newTestKimiSessionWithPipes(logger)

	go func() {
		// Block briefly then let pump exit.
		time.Sleep(100 * time.Millisecond)
		stdoutW.Close()
	}()

	go func() {
		sess.Run(context.Background(), "hello", nil, nil, "")
	}()

	time.Sleep(50 * time.Millisecond)
	sess.Interrupt(context.Background())

	// Verify cancel was sent via stdin.
	stdinText := stdinR.String()
	if !strings.Contains(stdinText, `"method":"cancel"`) {
		t.Errorf("expected cancel request in stdin, got: %s", stdinText)
	}
}

func TestKimiSession_RespondPermission_SendsApprovalResponse(t *testing.T) {
	logger := slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: slog.LevelError}))
	sess, _, stdinR := newTestKimiSessionWithPipes(logger)

	// Simulate an incoming ApprovalRequest to set up pending state.
	sess.RespondPermission("approval-1", protocol.AgentPermissionResponse{Behavior: "allow"})

	// Verify approval response was sent via stdin.
	stdinText := stdinR.String()
	if !strings.Contains(stdinText, `"result":{"request_id":"approval-1","response":"approve"}`) {
		t.Errorf("expected approval response in stdin, got: %s", stdinText)
	}
}

func TestKimiSession_StartTurn_DeliversEvents(t *testing.T) {
	logger := slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: slog.LevelError}))
	sess, stdoutW, stdinR := newTestKimiSessionWithPipes(logger)

	go func() {
		stdoutW.Write([]byte(`{"jsonrpc":"2.0","method":"event","params":{"type":"TurnBegin","payload":{"user_input":"hello"}}}` + "\n"))
		stdoutW.Write([]byte(`{"jsonrpc":"2.0","method":"event","params":{"type":"ContentPart","payload":{"type":"text","text":"Hi!"}}}` + "\n"))
		stdoutW.Write([]byte(`{"jsonrpc":"2.0","method":"event","params":{"type":"TurnEnd","payload":{}}}` + "\n"))
		stdoutW.Close()
	}()

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()

	ch, err := sess.StartTurn(ctx, "hello", nil, nil)
	if err != nil {
		t.Fatalf("StartTurn() = %v", err)
	}

	var gotThreadStarted, gotText, gotTurnEnd bool
	done := false
	for !done {
		select {
		case evt, ok := <-ch:
			if !ok {
				done = true
				break
			}
			switch se := evt.Event.(type) {
			case protocol.ThreadStartedStreamEvent:
				gotThreadStarted = true
			case protocol.TimelineStreamEvent:
				if se.Item.Type == "assistant_message" {
					gotText = true
				}
			case protocol.TurnCompletedStreamEvent:
				gotTurnEnd = true
				done = true
			}
		case <-time.After(2 * time.Second):
			t.Fatal("timeout waiting for events")
		}
	}

	if !gotThreadStarted {
		t.Error("expected thread_started event")
	}
	if !gotText {
		t.Error("expected text timeline event")
	}
	if !gotTurnEnd {
		t.Error("expected turn_completed event")
	}

	// Verify initialize and prompt were sent via stdin.
	stdinText := stdinR.String()
	if !strings.Contains(stdinText, `"method":"initialize"`) {
		t.Error("expected initialize request in stdin")
	}
	if !strings.Contains(stdinText, `"method":"prompt"`) {
		t.Error("expected prompt request in stdin")
	}
}

func TestKimiSession_Run_RejectsConcurrentRun(t *testing.T) {
	logger := slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: slog.LevelError}))
	sess, _, _ := newTestKimiSessionWithPipes(logger)

	ctx1, cancel1 := context.WithCancel(context.Background())
	defer cancel1()

	go func() {
		sess.Run(ctx1, "first", nil, nil, "")
	}()

	time.Sleep(50 * time.Millisecond)

	ctx2, cancel2 := context.WithTimeout(context.Background(), 100*time.Millisecond)
	defer cancel2()

	_, err := sess.Run(ctx2, "second", nil, nil, "")
	if err == nil {
		t.Fatal("expected concurrent Run to fail, got nil")
	}
	if !strings.Contains(err.Error(), "already active") {
		t.Fatalf("expected 'already active' error, got: %v", err)
	}
}

func TestKimiSession_StartTurn_RejectsConcurrentStartTurn(t *testing.T) {
	logger := slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: slog.LevelError}))
	sess, _, _ := newTestKimiSessionWithPipes(logger)

	ctx1, cancel1 := context.WithCancel(context.Background())
	defer cancel1()

	go func() {
		sess.StartTurn(ctx1, "first", nil, nil)
	}()

	time.Sleep(50 * time.Millisecond)

	ctx2, cancel2 := context.WithTimeout(context.Background(), 100*time.Millisecond)
	defer cancel2()

	_, err := sess.StartTurn(ctx2, "second", nil, nil)
	if err == nil {
		t.Fatal("expected concurrent StartTurn to fail, got nil")
	}
	if !strings.Contains(err.Error(), "already active") {
		t.Fatalf("expected 'already active' error, got: %v", err)
	}
}

func TestIdeaKimiFinalText(t *testing.T) {
	tr := &kimiWireTranslator{}
	for _, part := range []string{`{"type":"text","text":"hello "}`, `{"type":"think","think":"private"}`, `{"type":"text","text":"there"}`} {
		if _, _, err := tr.Translate([]byte(`{"method":"event","params":{"type":"ContentPart","payload":`+part+`}}`), time.Now()); err != nil {
			t.Fatal(err)
		}
	}
	if got := tr.output.String(); got != "hello there" {
		t.Fatal(got)
	}
}

func TestKimiSessionReportsWireAuthenticationFailure(t *testing.T) {
	sess, stdout, _ := newTestKimiSessionWithPipes(slog.Default())
	go func() {
		_, _ = stdout.Write([]byte(`{"jsonrpc":"2.0","id":"prompt-1","error":{"code":-32000,"message":"401 invalid_authentication_error","data":"sensitive"}}` + "\n"))
		_, _ = stdout.Write([]byte(`{"jsonrpc":"2.0","method":"event","params":{"type":"TurnEnd","payload":{}}}` + "\n"))
	}()
	defer stdout.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	_, err := sess.Run(ctx, "check", nil, nil, "")
	if err == nil || !strings.Contains(err.Error(), "authentication failed") || strings.Contains(err.Error(), "sensitive") {
		t.Fatalf("expected actionable auth failure, got %v", err)
	}
}
