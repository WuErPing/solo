package server

import (
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/WuErPing/solo/protocol"
)

const liveLines = 200
const pageOverlap = 3

type windowBase struct {
	captured              time.Time
	body                  string
	height, cols, history int
}

type captureResult struct {
	content string
	meta    tmuxPaneMetadata
}

func readWindow(id string, start, cols int) (captureResult, error) {
	key := id + ":" + strconv.Itoa(start) + ":" + strconv.Itoa(cols)
	result, err, _ := capturePaneFlight.Do(key, func() (any, error) {
		text, meta, err := capturePaneFunc(id, start, cols)
		meta.historyRead = time.Now()
		return captureResult{text, meta}, err
	})
	if err != nil {
		return captureResult{}, err
	}
	return result.(captureResult), nil
}

func (f *paneFrames) read(m *protocol.TmuxCapturePaneRequest, start, cols int) (captureResult, error) {
	if cols == 0 && start < -liveLines && start >= -5000 && m.LastContentHash != nil {
		f.mu.Lock()
		match := f.hash != "" && f.hash == *m.LastContentHash && f.id == m.PaneID && f.session == m.SessionName && f.pid == m.PanePID
		base := f.windowBase
		f.mu.Unlock()
		// tmux exposes no history generation. A clear followed by a replay
		// can recreate the same suffix, so periodically refresh the entire base.
		if match && base.height > 0 && time.Since(base.captured) < 5*time.Second {
			if result, ok := base.refresh(m, -start); ok {
				return result, nil
			}
		}
	}
	return readWindow(m.PaneID, start, cols)
}

func (b windowBase) refresh(m *protocol.TmuxCapturePaneRequest, depth int) (captureResult, bool) {
	cached := strings.Count(b.body, "\n") - b.height
	if cached < liveLines || !strings.HasSuffix(b.body, "\n") {
		return captureResult{}, false
	}
	if min(depth, b.history) > cached {
		page, meta, err := captureTmuxRange(m.PaneID, -depth, 0, -cached+pageOverlap-1)
		if err != nil || !sameTarget(m, meta.pane) {
			return captureResult{}, false
		}
		var ok bool
		b.body, ok = b.prepend(page, meta, depth)
		if !ok {
			return captureResult{}, false
		}
	}
	// The prompt can change while fetching a page. Always take it from a fresh read.
	live, err := readWindow(m.PaneID, -liveLines, 0)
	if err != nil || !sameTarget(m, live.meta.pane) {
		return captureResult{}, false
	}
	body, ok := b.stitch(live.content, live.meta, depth)
	live.meta.historyRead = b.captured
	return captureResult{body, live.meta}, ok
}

func sameTarget(m *protocol.TmuxCapturePaneRequest, p *protocol.TmuxPaneInfo) bool {
	return p != nil && p.PaneID == m.PaneID && p.PanePID == m.PanePID && p.SessionName == m.SessionName
}

func (b windowBase) compatible(meta tmuxPaneMetadata) bool {
	c := meta.cursor
	return meta.cols == b.cols && c != nil && !c.Alternate && c.Rows == b.height && c.HistoryLines != nil && (meta.historyLimit == 0 || *c.HistoryLines < meta.historyLimit)
}

func (b windowBase) prepend(page string, meta tmuxPaneMetadata, depth int) (string, bool) {
	if !b.compatible(meta) || *meta.cursor.HistoryLines != b.history {
		return "", false
	}
	count := min(depth, b.history) - (strings.Count(b.body, "\n") - b.height)
	rows := strings.Split(page, "\n")
	if count <= 0 || len(rows) != count+pageOverlap+1 || !strings.HasPrefix(b.body, strings.Join(rows[count:], "\n")) || rows[len(rows)-1] != "" {
		return "", false
	}
	return strings.Join(rows[:count], "\n") + "\n" + b.body, true
}

// Validate the entire common history. On a resize, reset, lost page or large
// jump we discard the guess and recapture the requested depth atomically.
func (b windowBase) stitch(live string, meta tmuxPaneMetadata, depth int) (string, bool) {
	if !b.compatible(meta) {
		return "", false
	}
	history := *meta.cursor.HistoryLines
	shift := history - b.history
	if shift < 0 || shift > liveLines-pageOverlap {
		return "", false
	}
	old, recent := strings.Split(b.body, "\n"), strings.Split(live, "\n")
	cached := len(old) - 1 - b.height
	end := cached - liveLines + shift
	begin := end - (min(depth, history) - liveLines)
	if begin < 0 || end < begin || len(recent) != liveLines+b.height+1 || recent[len(recent)-1] != "" || !slices.Equal(old[end:cached], recent[:liveLines-shift]) {
		return "", false
	}
	// A repeating prompt or log block cannot identify a unique join.
	for i := 1; i+pageOverlap <= liveLines-shift; i++ {
		if slices.Equal(recent[:pageOverlap], recent[i:i+pageOverlap]) {
			return "", false
		}
	}
	if begin == end {
		return live, true
	}
	return strings.Join(old[begin:end], "\n") + "\n" + live, true
}
