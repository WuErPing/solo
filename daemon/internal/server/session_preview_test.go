package server

import (
	"github.com/WuErPing/solo/protocol"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"unicode/utf8"
)

func TestPreviewSession(t *testing.T) {
	_, ts := newTestWSServer(t)
	conn := dialAndHello(t, ts.URL, "client-preview")
	defer conn.Close()
	readInitialMessages(t, conn)
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "index.html"), []byte("<h1>OK</h1><script>bad()</script>"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := conn.WriteJSON(protocol.WSInboundMessage{Type: "session", Message: mustMarshal(map[string]any{
		"type": "file_explorer_request", "requestId": "read-page", "cwd": dir, "path": "index.html", "mode": "preview",
	})}); err != nil {
		t.Fatal(err)
	}
	payload := decodeSessionPayload[protocol.FileExplorerResponsePayload](t, readUntilType(t, conn, "file_explorer_response"))
	if payload.Error != nil || payload.Preview == nil || strings.Contains(payload.Preview.HTML, "bad()") || !strings.Contains(payload.Preview.HTML, "OK") || payload.File != nil {
		t.Fatal(payload)
	}
}

func TestPreviewChunks(t *testing.T) {
	var queue previewTransfers
	original := strings.Repeat("<", 768*1024-1) + "🌿" + strings.Repeat(">", 900*1024)
	part := &protocol.PagePreview{HTML: original, Revision: "v1"}
	queue.split(part)
	if part.Next == "" {
		t.Fatal("expected bounded response")
	}
	var got strings.Builder
	for {
		if !utf8.ValidString(part.HTML) || len(part.HTML) > 768*1024 || part.Revision != "v1" {
			t.Fatal("bad chunk")
		}
		got.WriteString(part.HTML)
		if part.Next == "" {
			break
		}
		token := part.Next
		var other previewTransfers
		if other.take(token) != nil {
			t.Fatal("cross-session transfer")
		}
		part = queue.take(token)
		if part == nil || queue.take(token) != nil {
			t.Fatal("cursor must work exactly once")
		}
	}
	if got.String() != original {
		t.Fatal("incomplete preview")
	}
}

func TestPreviewFileNotification(t *testing.T) {
	_, ts := newTestWSServer(t)
	conn := dialAndHello(t, ts.URL, "live-preview")
	defer conn.Close()
	readInitialMessages(t, conn)
	dir := t.TempDir()
	write := func(name, data string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(dir, name), []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
	}
	write("index.html", "<link rel=stylesheet href=app.css><h1>Hello</h1>")
	write("app.css", "h1{color:red}")
	if err := conn.WriteJSON(protocol.WSInboundMessage{Type: "session", Message: mustMarshal(map[string]any{
		"type": "file_explorer_request", "requestId": "preview", "watchId": "reader1", "mode": "preview", "path": "index.html", "cwd": dir,
	})}); err != nil {
		t.Fatal(err)
	}
	next := func() protocol.FileExplorerResponsePayload {
		return decodeSessionPayload[protocol.FileExplorerResponsePayload](t, readUntilType(t, conn, "file_explorer_response"))
	}
	first := next()
	if first.Preview == nil || first.Preview.WatchID != "reader1" {
		t.Fatalf("watch not acknowledged: %+v", first)
	}
	write("tmp.css", "h1{color:blue}")
	if err := os.Rename(filepath.Join(dir, "tmp.css"), filepath.Join(dir, "app.css")); err != nil {
		t.Fatal(err)
	}
	if event := next(); event.RequestID != "preview-change:reader1" || event.Preview == nil || !event.Preview.Changed || event.Preview.HTML != "" {
		t.Fatalf("expected a single invalidation, got %+v", event)
	}
}
