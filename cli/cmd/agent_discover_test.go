package cmd

import (
	"context"
	"encoding/json"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/WuErPing/solo/cli/internal/clienttest"
	"github.com/WuErPing/solo/protocol"
)

func serveAgentCenter(t *testing.T, mock *clienttest.MockDaemon, response protocol.AgentCenterResponsePayload) {
	t.Helper()
	// Model discovery is still pending. Agent discovery must already work.
	mock.HelloFrames = []protocol.WSOutboundMessage{
		protocol.NewSessionMessage(&protocol.StatusMessage{
			Type: "status", Payload: protocol.ServerInfoPayload{
				Status: "server_info", ServerID: "agent-host",
				Capabilities: &protocol.ServerCapabilities{AgentCenter: true},
			},
		}),
		protocol.NewSessionMessage(&protocol.AgentUpdateMessage{Type: "agent_update"}),
	}
	mock.HandleSession = func(msg json.RawMessage) *protocol.WSOutboundMessage {
		var req protocol.AgentCenterRequest
		if err := json.Unmarshal(msg, &req); err != nil || req.Type != "agent_center_request" || req.Action != "list" || req.RequestID == "" || req.ID != "" {
			t.Errorf("unexpected discovery request %s (%v)", msg, err)
		}
		payload := response
		payload.RequestID = req.RequestID
		reply := protocol.NewSessionMessage(&protocol.AgentCenterResponse{Type: "agent_center_response", Payload: payload})
		return &reply
	}
}

func discoverCLI(t *testing.T, args ...string) error {
	t.Helper()
	host := flagHost
	flagHost = "127.0.0.1:1"
	rootCmd.SetArgs(append([]string{"agent", "discover", "--host", host}, args...))
	ctx, cancel := context.WithTimeout(t.Context(), time.Second)
	defer cancel()
	defer rootCmd.SetArgs([]string{})
	defer rootCmd.SetContext(rootCmd.Context())
	defer agentDiscoverCmd.SetContext(agentDiscoverCmd.Context())
	agentDiscoverCmd.SetContext(ctx)
	return rootCmd.ExecuteContext(ctx)
}

func TestDiscoverCLI(t *testing.T) {
	entries := []protocol.AgentInstance{
		{ID: "managed-id", Provider: "kimi", Model: "kimi-fast", AgentID: "agent-one", Source: "managed", Access: "managed", Status: "idle", Title: "Review"},
		{ID: "terminal-id", Provider: "claude", Source: "tmux", Access: "terminal", Status: "running", PaneID: "%17", SessionName: "session-one", PanePID: 123, PID: 4321},
		{ID: "process-id", Provider: "codex", Source: "process", Access: "resume", Status: "running", NativeID: "native-session-one", Model: "gpt-test", Cwd: "/repo", PID: 1234, StartedAt: "2026-12-29T01:02:03Z"},
		{ID: "observed", Provider: "pi", Source: "process", Access: "observe", Status: "unknown", Detail: "partial visibility"},
	}
	for _, format := range []string{"json", "table", "quiet"} {
		t.Run(format, func(t *testing.T) {
			mock, out, warnings := setupTestCLI(t)
			serveAgentCenter(t, mock, protocol.AgentCenterResponsePayload{Entries: entries, Warning: "partial scan"})
			args := []string{"--format", format}
			if format == "json" {
				args = []string{"--json"}
			}
			if err := discoverCLI(t, args...); err != nil {
				t.Fatal(err)
			}
			if !strings.Contains(warnings.String(), "partial scan") || strings.Contains(out.String(), "partial scan") {
				t.Fatalf("warning should be separate from results, got %q %q", warnings.String(), out.String())
			}
			switch format {
			case "json":
				var got []protocol.AgentInstance
				if err := json.Unmarshal(out.Bytes(), &got); err != nil || !reflect.DeepEqual(got, entries) {
					t.Fatalf("missing discovery details in %s (%v)", out, err)
				}
			case "table":
				for _, field := range []string{"managed-id", "kimi-fast", "terminal-id", "tmux", "%17", "process-id", "process", "native-session-one", "gpt-test", "/repo", "1234", "running", "resume", "observe"} {
					if !strings.Contains(out.String(), field) {
						t.Fatalf("missing %q in %s", field, out)
					}
				}
			case "quiet":
				if out.String() != "managed-id\nterminal-id\nprocess-id\nobserved\n" {
					t.Fatal(out.String())
				}
			}
		})
	}
}

func TestDiscoverEmptyJSON(t *testing.T) {
	mock, out, _ := setupTestCLI(t)
	serveAgentCenter(t, mock, protocol.AgentCenterResponsePayload{})
	if err := discoverCLI(t, "--json"); err != nil || strings.TrimSpace(out.String()) != "[]" {
		t.Fatalf("expected empty discovery array, got %s (%v)", out, err)
	}
}

func TestDiscoverFailedAndLegacy(t *testing.T) {
	for _, test := range []struct{ name, message string }{
		{"legacy", "upgrade"}, {"failed", "scan blocked"},
	} {
		t.Run(test.name, func(t *testing.T) {
			mock, out, _ := setupTestCLI(t)
			if test.name == "failed" {
				serveAgentCenter(t, mock, protocol.AgentCenterResponsePayload{Error: test.message})
			}
			if err := discoverCLI(t); err == nil || !strings.Contains(strings.ToLower(err.Error()), test.message) || out.Len() != 0 {
				t.Fatalf("expected clear discovery error, got %q (%v)", out.String(), err)
			}
		})
	}
}
