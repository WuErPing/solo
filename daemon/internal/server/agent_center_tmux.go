package server

import (
	"context"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/WuErPing/solo/daemon/internal/agentdiscovery"
)

type centerPane struct {
	id, session, provider, hash, signal string
	pid                                 int
}

func lookupPane(p agentdiscovery.Process, panes map[int]centerPane) centerPane {
	if !p.Foreground {
		return centerPane{}
	}
	if pane, ok := panes[p.PID]; ok && pane.provider == p.Provider {
		return pane
	}
	for _, pid := range p.Ancestors {
		if pane, ok := panes[pid]; ok && pane.provider == p.Provider {
			return pane
		}
	}
	return centerPane{}
}

// Only offer terminal control for a uniquely matched foreground tool. A
// background child in a shell is not necessarily the recipient of keystrokes.
func identifyPane(line string, procs []agentdiscovery.Process, names map[string]bool) centerPane {
	parts := strings.SplitN(line, "\t", 4)
	if len(parts) != 4 || !strings.HasPrefix(parts[0], "%") {
		return centerPane{}
	}
	pid, err := strconv.Atoi(parts[1])
	if err != nil || pid <= 0 || parts[3] == "" {
		return centerPane{}
	}
	cmd := filepath.Base(parts[2])
	provider := matchAgentCommand(cmd, names)
	if provider == "kimi-cli" {
		provider = "kimi"
	}
	if provider == "" && !slices.Contains([]string{"node", "python", "python3", "bun"}, cmd) {
		return centerPane{}
	}
	var pane centerPane
	for _, p := range procs {
		if !p.Foreground || p.Worker || (p.PID != pid && !slices.Contains(p.Ancestors, pid)) {
			continue
		}
		if pane.id != "" || (provider != "" && p.Provider != provider) {
			return centerPane{}
		}
		pane = centerPane{id: parts[0], pid: pid, session: parts[3], provider: p.Provider}
	}
	return pane
}

func centerPanes(ctx context.Context, ps []agentdiscovery.Process, names map[string]bool) map[int]centerPane {
	if len(ps) == 0 {
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, 1500*time.Millisecond)
	defer cancel()
	format := "#{pane_id}\t#{pane_pid}\t#{pane_current_command}\t#{session_name}"
	data, err := exec.CommandContext(ctx, "tmux", "list-panes", "-a", "-F", format).Output()
	if err != nil {
		return nil
	}
	panes := map[int]centerPane{}
	for _, line := range strings.Split(string(data), "\n") {
		pane := identifyPane(line, ps, names)
		if pane.id == "" {
			continue
		}
		if ctx.Err() == nil {
			// Retain only a digest and a coarse diagnostic, never terminal text.
			b, err := exec.CommandContext(ctx, "tmux", "capture-pane", "-t", pane.id, "-p", "-S", "-8", "-J").Output()
			if err == nil {
				text := strings.TrimSpace(string(b))
				pane.hash = computeContentHash(text)
				pane.signal = paneSignal(text)
			}
		}
		panes[pane.pid] = pane
	}
	return panes
}

func paneSignal(text string) string {
	lines := strings.Split(strings.ToLower(text), "\n")
	tail := strings.Join(lines[max(0, len(lines)-8):], "\n")
	for _, rule := range []struct {
		status   string
		patterns []string
	}{
		{"quota", []string{"quota exhausted", "quota exceeded", "usage limit reached", "out of credits", "rate limit exceeded", "额度已用尽", "额度不足"}},
		{"waiting", []string{"[y/n]", "(y/n)", "permission required", "approve this action", "would you like to run the following command", "do you want to proceed?", "waiting for approval", "需要确认", "等待批准"}},
		{"failed", []string{"exited with code 1", "exited with status 1", "fatal error:", "authentication failed", "登录失败"}},
	} {
		for _, s := range rule.patterns {
			if strings.Contains(tail, s) {
				return rule.status
			}
		}
	}
	return ""
}
