package codex

import (
	"context"
	"log/slog"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/WuErPing/solo/daemon/internal/agent"
	"github.com/WuErPing/solo/protocol"
)

const testThread = "11111111-2222-4333-8444-555555555555"

func historyClient(t *testing.T, reply string) *Client {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("shell fixture")
	}
	dir := t.TempDir()
	t.Setenv("CODEX_HOME", dir)
	bin := filepath.Join(dir, "codex")
	fixture := `#!/bin/sh
set -eu
[ "$1" = app-server ] && [ "$2" = --listen ] && [ "$3" = stdio:// ] || exit 1
read -r init
echo '{"id":1,"result":{}}'
read -r ready
read -r request
case "$request" in *'"method":"thread/turns/list"'*) ;; *) exit 1 ;; esac
case "$request" in *'"itemsView":"summary"'*'"sortDirection":"desc"'*'"threadId":"` + testThread + `"'*) ;; *) exit 1 ;; esac
`
	if err := os.WriteFile(bin, []byte(fixture+reply), 0700); err != nil {
		t.Fatal(err)
	}
	return NewClient(bin, slog.Default())
}

func retainedThread() *protocol.AgentPersistenceHandle {
	return &protocol.AgentPersistenceHandle{Provider: "codex", SessionID: testThread, NativeHandle: testThread,
		Metadata: map[string]any{"persistSession": true}}
}

func TestCodexRestoreConversation(t *testing.T) {
	c := historyClient(t, `echo '{"id":2,"result":{"data":[{"id":"newer","status":"completed","startedAt":400,"completedAt":410,"items":[{"type":"userMessage","id":"u2","content":[{"type":"text","text":"hi"}]},{"type":"reasoning","text":"private"},{"type":"commandExecution","text":"private"},{"type":"agentMessage","id":"a2","text":"hello"}]}],"nextCursor":"older"}}'
read -r next
case "$next" in *'"cursor":"older"'*) ;; *) exit 1 ;; esac
echo '{"id":3,"result":{"data":[{"id":"retry","status":"failed","startedAt":300,"items":[{"type":"userMessage","id":"u1","content":[{"type":"text","text":"hi"}]}]},{"id":"oldest","status":"completed","startedAt":200,"completedAt":220,"items":[{"type":"userMessage","id":"u0","content":[{"type":"text","text":"first "},{"type":"image","url":"private"},{"type":"text","text":"question"}]},{"type":"agentMessage","id":"a0","text":"hello"}]}],"nextCursor":null}}'
`)
	reg := agent.NewProviderRegistry()
	reg.Register(c)
	store := agent.NewAgentStorage(t.TempDir(), slog.Default())
	if err := store.Initialize(); err != nil {
		t.Fatal(err)
	}
	m := agent.NewAgentManager(store, reg, slog.Default())
	a, err := m.ResumeAgentFromPersistence(t.Context(), retainedThread(), nil)
	if err != nil {
		t.Fatal(err)
	}
	m = agent.NewAgentManager(store, reg, slog.Default())
	if err = m.Initialize(t.Context()); err != nil {
		t.Fatal(err)
	}
	timeline := agent.NewInMemoryTimelineStore()
	for range 2 {
		if err := m.HydrateTimeline(t.Context(), a.ID, timeline); err != nil {
			t.Fatal(err)
		}
	}
	rows := timeline.Fetch(a.ID, "tail", nil, 0).Rows
	want := []string{"first question", "hello", "hi", "hi", "hello"}
	if len(rows) != len(want) {
		t.Fatalf("restored %d messages, want %d", len(rows), len(want))
	}
	for i, r := range rows {
		if r.Seq != i || r.Item.Text != want[i] {
			t.Errorf("unexpected row %d: %+v", i, r)
		}
	}
	if rows[2].Item.MessageID == "" || rows[2].Item.MessageID == rows[3].Item.MessageID {
		t.Fatal("separate turns must have distinct IDs")
	}
	if rows[0].Timestamp != "1970-01-01T00:03:20Z" || rows[4].Timestamp != "1970-01-01T00:06:50Z" {
		t.Fatal("wrong message timestamps")
	}
}

func TestCodexHistoryUnavailable(t *testing.T) {
	c := historyClient(t, `echo '{"id":2,"error":{"code":-32601,"message":"private diagnostic"}}'
`)
	h := retainedThread()
	s, err := c.ResumeSession(t.Context(), h)
	if err != nil {
		t.Fatal(err)
	}
	events, err := s.StreamHistory(t.Context())
	if err == nil || len(events) != 0 || strings.Contains(err.Error(), "private") {
		t.Fatal("expected retryable redacted error")
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := s.StreamHistory(ctx); err == nil {
		t.Fatal("expected cancellation")
	}
	h.Metadata = nil
	s, err = c.ResumeSession(t.Context(), h)
	if err != nil {
		t.Fatal(err)
	}
	if rows, err := s.StreamHistory(t.Context()); err != nil || len(rows) != 0 {
		t.Fatal("ephemeral session should not read history")
	}
}

func TestCodexHistoryRetainsRecentPages(t *testing.T) {
	c := historyClient(t, `echo '{"id":2,"result":{"data":[{"id":"live","status":"inProgress","items":[{"type":"agentMessage","text":"draft"}]},{"id":"done","status":"completed","startedAt":null,"completedAt":null,"items":[{"type":"userMessage","content":[{"type":"text","text":"question"}]},{"type":"agentMessage","text":"checking"},{"type":"commandExecution","text":"private"},{"type":"agentMessage","text":"done"}]}],"nextCursor":"older"}}'
read -r next
echo '{"id":3,"result":{"data":[{"id":"done","status":"completed","items":[{"type":"agentMessage","text":"duplicate"}]}],"nextCursor":"oldest"}}'
read -r last
echo '{"id":4,"error":{"code":-1,"message":"private error"}}'
`)
	s, err := c.ResumeSession(t.Context(), retainedThread())
	if err != nil {
		t.Fatal(err)
	}
	events, err := s.StreamHistory(t.Context())
	if err != nil || len(events) < 2 {
		t.Fatalf("lost recent page: %d events, err=%v", len(events), err)
	}
	var text strings.Builder
	for _, evt := range events {
		item := evt.Event.(protocol.TimelineStreamEvent).Item
		if item.Type == "assistant_message" {
			text.WriteString(item.Text)
		} else if item.Text != "question" || item.MessageID == "" {
			t.Fatal("incorrect user message")
		}
	}
	if text.String() != "checking\n\ndone" {
		t.Fatal("missing paragraph boundary or unexpected hidden, duplicate or live content")
	}
}
