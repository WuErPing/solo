package server

import (
	"context"
	"crypto/rand"
	"errors"
	"os/exec"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/WuErPing/solo/protocol"
)

// Shared only by sessions of this daemon. Never use a dashboard snapshot
// to verify a target for input, reconnect or capture.
type tmuxScans struct {
	historyOnce sync.Once
	commands    *AgentCommandStore
	inputs      *InputHistoryStore
	mu          sync.Mutex
	until       time.Time
	agents      []protocol.TmuxAgentInfo
	other       []protocol.TmuxPaneInfo
	hashes      map[string]string
}

// One pair of synchronized stores per daemon home. Readers and mutations
// share them, so dashboard polls never reload the same JSON from disk.
func (s *Session) tmuxHistory() (*AgentCommandStore, *InputHistoryStore) {
	c := s.tmuxScans
	if c == nil {
		c = &tmuxScans{}
	}
	c.historyOnce.Do(func() {
		c.commands = NewAgentCommandStore(s.cfg.SoloHome)
		c.inputs = NewInputHistoryStore(s.cfg.SoloHome)
	})
	return c.commands, c.inputs
}

func (c *tmuxScans) invalidate() {
	if c != nil {
		c.mu.Lock()
		c.until = time.Time{}
		c.mu.Unlock()
	}
}

func (c *tmuxScans) list(names map[string]bool) ([]protocol.TmuxAgentInfo, []protocol.TmuxPaneInfo, map[string]string, error) {
	if c == nil {
		c = &tmuxScans{}
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if !time.Now().Before(c.until) {
		agents, other, err := scanTmuxAgents(names)
		if err != nil {
			return nil, nil, nil, err
		}
		contents := captureAgentPanes(agents)
		hashes := make(map[string]string, len(contents))
		for i, a := range agents {
			if content, ok := contents[a.PaneID]; ok {
				hashes[a.PaneID] = computeContentHash(content)
				if a.Title == "" {
					agents[i].Title = extractLastMeaningfulLine(content)
				}
			}
		}
		c.agents, c.other, c.hashes = agents, other, hashes
		c.until = time.Now().Add(250 * time.Millisecond)
	}
	// Activity timestamps belong to the individual session.
	return slices.Clone(c.agents), slices.Clone(c.other), c.hashes, nil
}

// A random separator avoids interpreting user output as pane boundaries.
// Reject a partial batch instead of shifting results onto the wrong panes.
func tmuxBatch(ctx context.Context, ids []string, command func(string) []string) (map[string]string, error) {
	result := make(map[string]string, len(ids))
	if len(ids) == 0 {
		return result, nil
	}
	marker := "solo-" + rand.Text()
	var args []string
	for _, id := range ids {
		if len(args) > 0 {
			args = append(args, ";", "display-message", "-p", marker, ";")
		}
		args = append(args, command(id)...)
	}
	out, err := exec.CommandContext(ctx, "tmux", args...).Output()
	if err != nil {
		return nil, err
	}
	chunks := strings.Split(string(out), marker+"\n")
	if len(chunks) != len(ids) {
		return nil, errors.New("incomplete tmux batch")
	}
	for i, id := range ids {
		result[id] = chunks[i]
	}
	return result, nil
}

func captureAgentPanes(agents []protocol.TmuxAgentInfo) map[string]string {
	ids := make([]string, 0, len(agents))
	for _, a := range agents {
		if a.Status != "exited" && paneIDPattern.MatchString(a.PaneID) {
			ids = append(ids, a.PaneID)
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), tmuxCommandTimeout)
	defer cancel()
	result := make(map[string]string, len(ids))
	for group := range slices.Chunk(ids, 32) {
		frames, err := tmuxBatch(ctx, group, func(id string) []string { return []string{"capture-pane", "-p", "-e", "-t", id, "-S", "-50"} })
		if err != nil {
			// A window can disappear during discovery. Recover surviving panes within the original deadline.
			for _, id := range group {
				if ctx.Err() != nil {
					return result
				}
				if out, e := exec.CommandContext(ctx, "tmux", "capture-pane", "-p", "-e", "-t", id, "-S", "-50").Output(); e == nil {
					result[id] = string(out)
				}
			}
			continue
		}
		for id, frame := range frames {
			result[id] = frame
		}
	}
	return result
}

func batchStatusRight(names []string) (map[string]string, error) {
	if len(names) > 64 {
		return nil, errors.New("too many tmux sessions")
	}
	valid := make([]string, 0, len(names))
	for _, name := range names {
		if name != "" && len(name) <= 512 && !strings.ContainsAny(name, "\x00\n:;") {
			valid = append(valid, name)
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), tmuxCommandTimeout)
	defer cancel()
	command := func(name string) []string {
		return []string{"display-message", "-p", "-t", "=" + name + ":", "#{session_name}\n#{E:status-right}"}
	}
	statuses, err := tmuxBatch(ctx, valid, command)
	if err != nil {
		statuses = make(map[string]string)
		for _, name := range valid {
			if ctx.Err() != nil {
				break
			}
			if out, e := exec.CommandContext(ctx, "tmux", command(name)...).Output(); e == nil {
				statuses[name] = string(out)
			}
		}
		if len(statuses) > 0 {
			err = nil
		}
	}
	for name, status := range statuses {
		// display-message may fall back to the most recent session if its target vanished.
		session, right, ok := strings.Cut(status, "\n")
		if !ok || session != name {
			delete(statuses, name)
			continue
		}
		statuses[name] = strings.TrimSpace(right)
	}
	return statuses, err
}
