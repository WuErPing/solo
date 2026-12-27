package server

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"

	"github.com/WuErPing/solo/daemon/internal/agent"
	"github.com/WuErPing/solo/protocol"
)

type delayedModelClient struct {
	*agent.MockAgentClient
	started chan struct{}
	unblock chan struct{}
}

func (c *delayedModelClient) ListModels(ctx context.Context, _ string) ([]protocol.AgentModelDefinition, error) {
	select {
	case c.started <- struct{}{}:
	default:
	}
	select {
	case <-c.unblock:
		return nil, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

func TestColdProviderDoesNotBlockProjectNavigation(t *testing.T) {
	s, ts := newTestWSServer(t)
	client := &delayedModelClient{agent.NewMockAgentClient(), make(chan struct{}, 1), make(chan struct{})}
	s.registry.Register(client)
	conn := dialAndHello(t, ts.URL, "cold-provider")
	defer conn.Close()
	defer close(client.unblock)
	select {
	case <-client.started:
	case <-time.After(3 * time.Second):
		t.Fatal("provider discovery did not start")
	}
	if err := conn.WriteJSON(protocol.WSInboundMessage{Type: "session", Message: mustMarshal(map[string]any{
		"type": "open_project_request", "requestId": "open", "cwd": t.TempDir(),
	})}); err != nil {
		t.Fatal(err)
	}
	readUntilType(t, conn, "open_project_response")
}

func TestCreateAdmitsCompleteFirstMessage(t *testing.T) {
	s, ts := newTestWSServer(t)
	conn := dialAndHello(t, ts.URL, "first-message")
	defer conn.Close()
	readInitialMessages(t, conn)
	for i, prompt := range []string{"describe", ""} {
		images := []protocol.ImageAttachment{{Data: "YQ==", MimeType: "image/png"}}
		attachments := []protocol.AgentAttachment{{Type: "issue", MimeType: "text/plain", Number: 1}}
		id := fmt.Sprintf("first-%d", i)
		if err := conn.WriteJSON(protocol.WSInboundMessage{Type: "session", Message: mustMarshal(map[string]any{
			"type": "create_agent_request", "requestId": id, "clientMessageId": id, "initialPrompt": prompt,
			"config": map[string]any{"provider": "mock", "cwd": t.TempDir()}, "images": images, "attachments": attachments,
		})}); err != nil {
			t.Fatal(err)
		}
		created := decodeStatusPayload[protocol.AgentCreatedPayload](t, readUntilType(t, conn, "agent_created"))
		defer s.agentMgr.DeleteAgent(created.AgentID)
		if !s.agentMgr.HasMessageReceipt(created.AgentID, id) {
			t.Fatal("created before initial admission")
		}
		// A replay is a no-op only when the original payload included both attachments.
		if err := s.agentMgr.SendAgentMessage(context.Background(), created.AgentID, prompt, images, attachments, id); err != nil {
			t.Fatal(err)
		}
	}
}

func TestCreateRejectsUnadmittedFirstMessage(t *testing.T) {
	s, ts := newTestWSServer(t)
	conn := dialAndHello(t, ts.URL, "first-reject")
	defer conn.Close()
	readInitialMessages(t, conn)
	if err := conn.WriteJSON(protocol.WSInboundMessage{Type: "session", Message: mustMarshal(map[string]any{
		"type": "create_agent_request", "requestId": "reject", "initialPrompt": "try", "clientMessageId": strings.Repeat("a", 257),
		"config": map[string]any{"provider": "mock", "cwd": t.TempDir()},
	})}); err != nil {
		t.Fatal(err)
	}
	failed := decodeStatusPayload[protocol.AgentCreateFailedPayload](t, readUntilType(t, conn, "agent_create_failed"))
	if failed.RequestID != "reject" || failed.Error == "" || len(s.agentMgr.ListAllAgents()) != 0 {
		t.Fatalf("unexpected failed create: %+v", failed)
	}
}

func TestCloseDoesNotMatchTmuxSessionPrefix(t *testing.T) {
	if _, err := exec.LookPath("tmux"); err != nil {
		t.Skip("no tmux")
	}
	root, err := os.MkdirTemp("/tmp", "solo-exact-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(root)
	t.Setenv("TMUX_TMPDIR", root)
	t.Setenv("TMUX", "")
	prefix := fmt.Sprintf("solo-exact-%d", time.Now().UnixNano())
	name := prefix + "-other"
	if err := createTmuxSession(name, nil, nil); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = exec.Command("tmux", "kill-session", "-t", "="+name).Run() }()
	if err := killTmuxSession(prefix); err == nil {
		t.Fatal("closed a different session by prefix")
	}
	if err := exec.Command("tmux", "has-session", "-t", "="+name).Run(); err != nil {
		t.Fatal("sibling missing")
	}
}

func TestAgentHistoryPages(t *testing.T) {
	entries := []protocol.FetchAgentsEntry{}
	for i, stamp := range []string{"2026-01-01T00:00:00Z", "2026-01-01T00:00:00.5Z", "2026-01-01T00:00:00.5Z"} {
		entries = append(entries, protocol.FetchAgentsEntry{Agent: protocol.AgentSnapshotPayload{ID: fmt.Sprint(i), UpdatedAt: stamp}})
	}
	page := &protocol.FetchPage{Limit: 1}
	got, info := agentHistoryPage(entries, page)
	if len(got) != 1 || got[0].Agent.ID != "2" || !info.HasMore || info.NextCursor == nil {
		t.Fatalf("first page %+v %+v", got, info)
	}
	page.Cursor = info.NextCursor
	// A new record and tied timestamps must not move the next page.
	entries = append(entries, protocol.FetchAgentsEntry{Agent: protocol.AgentSnapshotPayload{ID: "3", UpdatedAt: "2026-01-02T00:00:00Z"}})
	page.Limit = 2
	got, info = agentHistoryPage(entries, page)
	if len(got) != 2 || got[0].Agent.ID != "1" || got[1].Agent.ID != "0" || info.HasMore || info.NextCursor != nil {
		t.Fatalf("next page %+v %+v", got, info)
	}
}
