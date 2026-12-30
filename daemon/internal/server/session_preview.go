package server

import (
	"context"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"

	"github.com/WuErPing/solo/daemon/internal/preview"
	"github.com/WuErPing/solo/protocol"
)

// Even a chunk composed entirely of six-byte JSON escapes fits the encrypted,
// base64-encoded 8 MiB relay frame. Only retain unfinished reads for this session.
const previewChunk = 768 << 10

type previewTransfers struct {
	monitor preview.Monitor
	mu      sync.Mutex
	rest    map[string]*protocol.PagePreview
}

func (q *previewTransfers) split(part *protocol.PagePreview) {
	if len(part.HTML) <= previewChunk {
		return
	}
	cut := previewChunk
	for cut > 0 && !utf8.RuneStart(part.HTML[cut]) {
		cut--
	}
	nonce := uuid.NewString()
	q.mu.Lock()
	if q.rest == nil {
		q.rest = make(map[string]*protocol.PagePreview)
	}
	if len(q.rest) >= 4 {
		for k := range q.rest {
			delete(q.rest, k)
			break
		}
	}
	q.rest[nonce] = &protocol.PagePreview{HTML: part.HTML[cut:], Revision: part.Revision}
	q.mu.Unlock()
	part.Next = nonce
	part.HTML = part.HTML[:cut]
	time.AfterFunc(30*time.Second, func() {
		q.mu.Lock()
		delete(q.rest, nonce)
		q.mu.Unlock()
	})
}

func (q *previewTransfers) take(token string) *protocol.PagePreview {
	q.mu.Lock()
	part := q.rest[token]
	delete(q.rest, token)
	q.mu.Unlock()
	if part != nil {
		q.split(part)
	}
	return part
}

func (s *Session) handlePagePreview(m *protocol.FileExplorerRequest, payload *protocol.FileExplorerResponsePayload) {
	target := ""
	if m.Path != nil {
		target = *m.Path
	}
	payload.Path = target
	if m.Cursor != "" {
		payload.Preview = s.previews.take(m.Cursor)
		if payload.Preview == nil {
			message := "Preview expired. Reload to try again."
			payload.Error = &message
		}
		return
	}
	result, err := s.previews.monitor.Render(context.Background(), preview.Request{
		Root: m.Cwd, Path: target, Port: m.Port, Scripts: m.Scripts, Revision: m.Revision, SourceOnly: m.SourceOnly,
	})
	if err != nil {
		message := err.Error()
		payload.Error = &message
		return
	}
	payload.Preview = &protocol.PagePreview{HTML: result.HTML, Revision: result.Revision, Warnings: result.Warnings}
	s.previews.split(payload.Preview)
}
