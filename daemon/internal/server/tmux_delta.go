package server

import (
	"strings"
	"sync"

	"github.com/WuErPing/solo/protocol"
)

// Keep only the last eligible capture for this connection. A miss, client
// switch, oversized frame or out-of-order request costs one full snapshot.
type paneFrames struct {
	mu                sync.Mutex
	id, hash, session string
	windowBase
	pid int
}

func (f *paneFrames) update(p *protocol.TmuxPaneInfo, meta tmuxPaneMetadata, base *string, hash, body string) *protocol.TmuxPaneDelta {
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(body) > 2<<20 {
		f.body = ""
		f.hash = ""
		return nil
	}
	prev := f.body
	matches := base != nil && *base != "" && *base == f.hash && f.pid == p.PanePID && f.id == p.PaneID && f.cols == meta.cols && f.session == p.SessionName
	f.id, f.pid, f.session, f.hash = p.PaneID, p.PanePID, p.SessionName, hash
	f.windowBase = windowBase{cols: meta.cols, body: body, captured: meta.historyRead}
	if c := meta.cursor; c != nil && !c.Alternate && c.HistoryLines != nil && meta.historyLimit > *c.HistoryLines {
		f.history, f.height = *c.HistoryLines, c.Rows
	}
	if !matches || prev == body {
		return nil
	}
	return paneDelta(prev, body, *base)
}

func paneDelta(prev, next, base string) *protocol.TmuxPaneDelta {
	if len(next) < 128 {
		return nil
	}
	before, after := strings.Split(prev, "\n"), strings.Split(next, "\n")
	// A terminal at its scrollback limit shifts the first row on every write.
	drop := 0
	if before[0] != after[0] && len(after) > 1 {
		for i := 1; i < min(len(before)-1, 256); i++ {
			if before[i] == after[0] && before[i+1] == after[1] {
				drop = i
				break
			}
		}
	}
	before = before[drop:]
	n := min(len(before), len(after))
	keep, tail := 0, 0
	for keep < n && before[keep] == after[keep] {
		keep++
	}
	for keep+tail < n && before[len(before)-1-tail] == after[len(after)-1-tail] {
		tail++
	}
	rows := after[keep : len(after)-tail]
	size := 96
	for _, row := range rows {
		size += len(row) + 3
	}
	if size >= len(next) {
		return nil
	}
	return &protocol.TmuxPaneDelta{Base: base, Drop: drop, Keep: keep, Tail: tail, Rows: rows}
}
