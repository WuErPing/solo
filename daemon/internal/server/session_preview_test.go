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
