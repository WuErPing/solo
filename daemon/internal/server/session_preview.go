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
	watches map[string]*previewWatch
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
	if m.StopWatch != "" {
		s.previews.stop(m.StopWatch)
		payload.Preview = &protocol.PagePreview{}
		return
	}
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
	render := s.previews.monitor.Render
	// A new subscription needs its own exact dependency list, even when
	// another reader has just checked the same revision.
	if m.WatchID != "" {
		render = preview.Render
	}
	result, err := render(context.Background(), preview.Request{
		Root: m.Cwd, Path: target, Port: m.Port, Scripts: m.Scripts, Revision: m.Revision, SourceOnly: m.SourceOnly,
	})
	if err != nil {
		message := err.Error()
		payload.Error = &message
		return
	}
	payload.Preview = &protocol.PagePreview{HTML: result.HTML, Revision: result.Revision, Warnings: result.Warnings}
	if m.WatchID != "" && len(m.WatchID) <= 96 && m.Port == 0 && !m.SourceOnly && s.watchPreview(m.WatchID, result) {
		payload.Preview.WatchID = m.WatchID
	}
	s.previews.split(payload.Preview)
}

type previewWatch struct{ cancel context.CancelFunc }

func (q *previewTransfers) stop(id string) {
	q.mu.Lock()
	defer q.mu.Unlock()
	if w := q.watches[id]; w != nil {
		w.cancel()
		delete(q.watches, id)
	}
}

func (s *Session) watchPreview(id string, result preview.Result) bool {
	q := &s.previews
	q.mu.Lock()
	defer q.mu.Unlock()
	if len(q.watches) >= 8 || q.watches[id] != nil {
		return false
	}
	ctx, cancel := context.WithCancel(context.Background())
	changes := result.Watch(ctx)
	if changes == nil {
		cancel()
		return false
	}
	if q.watches == nil {
		q.watches = make(map[string]*previewWatch)
	}
	watch := &previewWatch{cancel}
	q.watches[id] = watch
	go func() {
		defer cancel()
		defer func() {
			q.mu.Lock()
			defer q.mu.Unlock()
			if q.watches[id] == watch {
				delete(q.watches, id)
			}
		}()
		select {
		case <-ctx.Done():
			return
		case <-s.done:
			return
		case <-changes:
			if ctx.Err() != nil {
				return
			}
			s.sendMessage(protocol.NewSessionMessage(&protocol.FileExplorerResponse{Type: "file_explorer_response", Payload: protocol.FileExplorerResponsePayload{
				Mode: "preview", RequestID: "preview-change:" + id, Preview: &protocol.PagePreview{Changed: true},
			}}))
		}
	}()
	return true
}
