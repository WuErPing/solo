package server

import (
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os/exec"
	"strings"
	"sync"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/WuErPing/solo/protocol"
)

var testAgentNames = map[string]bool{
	"claude": true, "opencode": true, "qodercli": true,
	"pi": true, "cursor": true, "kimi": true, "kimi-cli": true, "codex": true,
}

func TestIsTmuxAIAgentName(t *testing.T) {
	tests := []struct {
		name string
		cmd  string
		want bool
	}{
		{"claude", "claude", true},
		{"opencode", "opencode", true},
		{"qodercli", "qodercli", true},
		{"pi", "pi", true},
		{"cursor", "cursor", true},
		{"kimi", "kimi", true},
		{"kimi-cli", "kimi-cli", true},
		{"/usr/local/bin/pi", "/usr/local/bin/pi", true},
		{"/usr/local/bin/kimi-cli", "/usr/local/bin/kimi-cli", true},
		{"bash", "bash", false},
		{"zsh", "zsh", false},
		{"node", "node", false},
		{"", "", false},
		{"pi-agent", "pi-agent", false},
		{"PI", "PI", false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := isTmuxAIAgentName(tt.cmd, testAgentNames)
			if got != tt.want {
				t.Errorf("isTmuxAIAgentName(%q) = %v, want %v", tt.cmd, got, tt.want)
			}
		})
	}
}

func TestIsTmuxAIAgentName_CustomAgent(t *testing.T) {
	custom := map[string]bool{"aider": true, "cody": true}
	if !isTmuxAIAgentName("aider", custom) {
		t.Error("expected 'aider' to match custom agent names")
	}
	if isTmuxAIAgentName("claude", custom) {
		t.Error("expected 'claude' NOT to match custom-only agent names")
	}
}

func TestMatchAgentCommand(t *testing.T) {
	tests := []struct {
		name string
		cmd  string
		want string
	}{
		{"exact claude", "claude", "claude"},
		{"exact qodercli", "qodercli", "qodercli"},
		{"version suffix hyphen", "qodercli-1.0.22", "qodercli"},
		{"version suffix hyphen v2", "qodercli-1.0.20", "qodercli"},
		{"version suffix no hyphen", "claude2", "claude"},
		{"path prefix", "/usr/local/bin/claude", "claude"},
		{"path prefix with version", "/usr/local/bin/qodercli-1.0.22", "qodercli"},
		{"kimi-cli exact", "kimi-cli", "kimi-cli"},
		{"not agent bash", "bash", ""},
		{"not agent zsh", "zsh", ""},
		{"not agent node", "node", ""},
		{"pi-agent is not pi", "pi-agent", ""},
		{"kimi-helper is not kimi", "kimi-helper", ""},
		{"empty", "", ""},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := matchAgentCommand(tt.cmd, testAgentNames)
			if got != tt.want {
				t.Errorf("matchAgentCommand(%q) = %q, want %q", tt.cmd, got, tt.want)
			}
		})
	}
}

func TestParseTmuxPaneLines(t *testing.T) {
	tests := []struct {
		name      string
		input     string
		wantCount int
		wantNames []string
	}{
		{
			name: "single pi agent",
			input: "%0|0|1000|bash|session1|window1|/home/user\n" +
				"%1|1|2000|pi|session1|window1|/home/user/project\n",
			wantCount: 1,
			wantNames: []string{"pi"},
		},
		{
			name: "multiple agents",
			input: "%0|0|1000|claude|s1|w1|/tmp\n" +
				"%1|1|2000|pi|s1|w1|/tmp/a\n" +
				"%2|0|3000|bash|s2|w1|/tmp/b\n" +
				"%3|1|4000|kimi-cli|s2|w1|/tmp/c\n",
			wantCount: 3,
			wantNames: []string{"claude", "pi", "kimi-cli"},
		},
		{
			name:      "empty input",
			input:     "",
			wantCount: 0,
			wantNames: nil,
		},
		{
			name: "no agents",
			input: "%0|0|1000|bash|s1|w1|/tmp\n" +
				"%1|1|2000|zsh|s1|w1|/tmp\n",
			wantCount: 0,
			wantNames: nil,
		},
		{
			name: "malformed lines skipped",
			input: "%0|0|1000\n" +
				"%1|1|2000|pi|s1|w1|/tmp\n",
			wantCount: 1,
			wantNames: []string{"pi"},
		},
		{
			name:      "path prefix stripped",
			input:     "%0|0|1000|/usr/local/bin/claude|s1|w1|/tmp\n",
			wantCount: 1,
			wantNames: []string{"claude"},
		},
		{
			name: "all eight agents",
			input: "%0|0|1000|claude|s1|w1|/a\n" +
				"%1|1|2000|opencode|s1|w1|/b\n" +
				"%2|2|3000|qodercli|s1|w1|/c\n" +
				"%3|0|4000|pi|s2|w1|/d\n" +
				"%4|1|5000|cursor|s2|w1|/e\n" +
				"%5|2|6000|kimi|s2|w1|/f\n" +
				"%6|0|7000|kimi-cli|s3|w1|/g\n" +
				"%7|1|8000|codex|s3|w1|/h\n",
			wantCount: 8,
			wantNames: []string{"claude", "opencode", "qodercli", "pi", "cursor", "kimi", "kimi-cli", "codex"},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			agents, _ := parseTmuxPaneLines(tt.input, testAgentNames)
			if len(agents) != tt.wantCount {
				t.Fatalf("got %d agents, want %d", len(agents), tt.wantCount)
			}
			for i, want := range tt.wantNames {
				if agents[i].AgentName != want {
					t.Errorf("agent[%d].AgentName = %q, want %q", i, agents[i].AgentName, want)
				}
			}
		})
	}
}

func TestAgentNameFromTitle(t *testing.T) {
	tests := []struct {
		name  string
		title string
		want  string
	}{
		{"pi unicode title", "π - solo", "pi"},
		{"opencode title", "OpenCode", "opencode"},
		{"claude title", "Claude Code - my-project", "claude"},
		{"kimi title", "Kimi AI Assistant", "kimi"},
		{"no agent in title", "zsh - bash", ""},
		{"empty title", "", ""},
		{"node title no agent", "node - my-app", ""},
		{"pi word boundary start", "pi tool", "pi"},
		{"pi word boundary end", "the pi", "pi"},
		{"pi not substring", "pixel", ""},
		{"kimi-cli in title", "kimi-cli running", "kimi-cli"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := agentNameFromTitle(tt.title, testAgentNames)
			if got != tt.want {
				t.Errorf("agentNameFromTitle(%q) = %q, want %q", tt.title, got, tt.want)
			}
		})
	}
}

func TestParseTmuxPaneLinesTitleDetection(t *testing.T) {
	// pi detected via pane_title (pane_current_command is "node")
	input := "%0|0|86415|node|0|node|/home/user|π - solo\n"
	agents, _ := parseTmuxPaneLines(input, testAgentNames)
	if len(agents) != 1 {
		t.Fatalf("got %d agents, want 1", len(agents))
	}
	a := agents[0]
	if a.AgentName != "pi" {
		t.Errorf("AgentName = %q, want %q", a.AgentName, "pi")
	}
	if a.CurrentCmd != "node" {
		t.Errorf("CurrentCmd = %q, want %q", a.CurrentCmd, "node")
	}
}

func TestParseTmuxPaneLinesTitleDetectionMultiple(t *testing.T) {
	// Mix: claude via command, pi via title, opencode via title
	input := "%0|0|1000|claude|s1|w1|/a|Claude Code\n" +
		"%1|1|2000|node|s1|w1|/b|π - solo\n" +
		"%2|0|3000|bash|s2|w1|/c|bash\n" +
		"%3|1|4000|opencode|s2|w1|/d|OpenCode\n"
	agents, _ := parseTmuxPaneLines(input, testAgentNames)
	if len(agents) != 3 {
		t.Fatalf("got %d agents, want 3", len(agents))
	}
	if agents[0].AgentName != "claude" {
		t.Errorf("agent[0] = %q, want %q", agents[0].AgentName, "claude")
	}
	if agents[1].AgentName != "pi" {
		t.Errorf("agent[1] = %q, want %q", agents[1].AgentName, "pi")
	}
	if agents[2].AgentName != "opencode" {
		t.Errorf("agent[2] = %q, want %q", agents[2].AgentName, "opencode")
	}
}

func TestParseTmuxPaneLines_CustomAgent(t *testing.T) {
	custom := map[string]bool{"aider": true, "cody": true}
	input := "%0|0|1000|aider|s1|w1|/a\n" +
		"%1|1|2000|cody|s1|w1|/b\n" +
		"%2|2|3000|claude|s1|w1|/c\n" +
		"%3|3|4000|bash|s1|w1|/d\n"
	agents, _ := parseTmuxPaneLines(input, custom)
	if len(agents) != 2 {
		t.Fatalf("got %d agents, want 2", len(agents))
	}
	if agents[0].AgentName != "aider" {
		t.Errorf("agent[0] = %q, want %q", agents[0].AgentName, "aider")
	}
	if agents[1].AgentName != "cody" {
		t.Errorf("agent[1] = %q, want %q", agents[1].AgentName, "cody")
	}
}

func TestParseTmuxPaneLinesMetadata(t *testing.T) {
	input := "%5|2|9876|pi|my-session|my-window|/Users/me/code\n"
	agents, _ := parseTmuxPaneLines(input, testAgentNames)
	if len(agents) != 1 {
		t.Fatalf("got %d agents, want 1", len(agents))
	}
	a := agents[0]
	if a.PaneID != "%5" {
		t.Errorf("PaneID = %q, want %q", a.PaneID, "%5")
	}
	if a.PaneIndex != 2 {
		t.Errorf("PaneIndex = %d, want %d", a.PaneIndex, 2)
	}
	if a.PanePID != 9876 {
		t.Errorf("PanePID = %d, want %d", a.PanePID, 9876)
	}
	if a.SessionName != "my-session" {
		t.Errorf("SessionName = %q, want %q", a.SessionName, "my-session")
	}
	if a.WindowName != "my-window" {
		t.Errorf("WindowName = %q, want %q", a.WindowName, "my-window")
	}
	if a.WorkingDir != "/Users/me/code" {
		t.Errorf("WorkingDir = %q, want %q", a.WorkingDir, "/Users/me/code")
	}
	if a.CurrentCmd != "pi" {
		t.Errorf("CurrentCmd = %q, want %q", a.CurrentCmd, "pi")
	}
}

func TestParseTmuxPaneLinesExitedAgent(t *testing.T) {
	// Agent exited: command is bash, but title still contains agent name
	input := "%0|0|5000|bash|s1|w1|/home/user|π - solo\n"
	agents, _ := parseTmuxPaneLines(input, testAgentNames)
	if len(agents) != 1 {
		t.Fatalf("got %d agents, want 1", len(agents))
	}
	a := agents[0]
	if a.AgentName != "pi" {
		t.Errorf("AgentName = %q, want %q", a.AgentName, "pi")
	}
	if a.Status != "exited" {
		t.Errorf("Status = %q, want %q", a.Status, "exited")
	}
	if a.CurrentCmd != "bash" {
		t.Errorf("CurrentCmd = %q, want %q", a.CurrentCmd, "bash")
	}
}

func TestParseTmuxPaneLinesExitedAgentClaude(t *testing.T) {
	// Claude exited: command is zsh, title contains "Claude Code"
	input := "%1|1|6000|zsh|s1|w1|/tmp|Claude Code - my-project\n"
	agents, _ := parseTmuxPaneLines(input, testAgentNames)
	if len(agents) != 1 {
		t.Fatalf("got %d agents, want 1", len(agents))
	}
	a := agents[0]
	if a.AgentName != "claude" {
		t.Errorf("AgentName = %q, want %q", a.AgentName, "claude")
	}
	if a.Status != "exited" {
		t.Errorf("Status = %q, want %q", a.Status, "exited")
	}
}

func TestParseTmuxPaneLinesExitedAgentMixed(t *testing.T) {
	// Mix: active claude via command, exited pi via title, active kimi-cli via command
	input := "%0|0|1000|claude|s1|w1|/a\n" +
		"%1|1|5000|bash|s1|w1|/b|π - solo\n" +
		"%2|0|7000|kimi-cli|s2|w1|/c\n"
	agents, _ := parseTmuxPaneLines(input, testAgentNames)
	if len(agents) != 3 {
		t.Fatalf("got %d agents, want 3", len(agents))
	}
	// Active agents have empty status
	if agents[0].AgentName != "claude" {
		t.Errorf("agent[0].AgentName = %q, want %q", agents[0].AgentName, "claude")
	}
	if agents[0].Status != "" {
		t.Errorf("agent[0].Status = %q, want empty", agents[0].Status)
	}
	// Exited agent
	if agents[1].AgentName != "pi" {
		t.Errorf("agent[1].AgentName = %q, want %q", agents[1].AgentName, "pi")
	}
	if agents[1].Status != "exited" {
		t.Errorf("agent[1].Status = %q, want %q", agents[1].Status, "exited")
	}
	// Active agent
	if agents[2].AgentName != "kimi-cli" {
		t.Errorf("agent[2].AgentName = %q, want %q", agents[2].AgentName, "kimi-cli")
	}
	if agents[2].Status != "" {
		t.Errorf("agent[2].Status = %q, want empty", agents[2].Status)
	}
}

func TestParseTmuxPaneLinesNoAgentStillSkipped(t *testing.T) {
	// No agent name in title either — agents list empty, otherPanes populated
	input := "%0|0|1000|bash|s1|w1|/tmp|bash\n" +
		"%1|1|2000|zsh|s1|w1|/tmp|zsh - terminal\n"
	agents, otherPanes := parseTmuxPaneLines(input, testAgentNames)
	if len(agents) != 0 {
		t.Fatalf("got %d agents, want 0", len(agents))
	}
	if len(otherPanes) != 2 {
		t.Fatalf("got %d otherPanes, want 2", len(otherPanes))
	}
	if otherPanes[0].CurrentCmd != "bash" {
		t.Errorf("otherPanes[0].CurrentCmd = %q, want %q", otherPanes[0].CurrentCmd, "bash")
	}
	if otherPanes[1].CurrentCmd != "zsh" {
		t.Errorf("otherPanes[1].CurrentCmd = %q, want %q", otherPanes[1].CurrentCmd, "zsh")
	}
}

func TestParseTmuxPaneLinesOtherPanes(t *testing.T) {
	// Mix of agent and non-agent panes
	input := "%0|0|1000|claude|s1|w1|/a\n" +
		"%1|1|2000|bash|s1|w1|/tmp\n" +
		"%2|2|3000|node|s1|w1|/app\n" +
		"%3|0|4000|pi|s2|w1|/b\n"
	agents, otherPanes := parseTmuxPaneLines(input, testAgentNames)
	if len(agents) != 2 {
		t.Fatalf("got %d agents, want 2", len(agents))
	}
	if len(otherPanes) != 2 {
		t.Fatalf("got %d otherPanes, want 2", len(otherPanes))
	}
	if otherPanes[0].CurrentCmd != "bash" {
		t.Errorf("otherPanes[0].CurrentCmd = %q, want %q", otherPanes[0].CurrentCmd, "bash")
	}
	if otherPanes[0].SessionName != "s1" {
		t.Errorf("otherPanes[0].SessionName = %q, want %q", otherPanes[0].SessionName, "s1")
	}
	if otherPanes[1].CurrentCmd != "node" {
		t.Errorf("otherPanes[1].CurrentCmd = %q, want %q", otherPanes[1].CurrentCmd, "node")
	}
}

func TestIsShellCommand(t *testing.T) {
	tests := []struct {
		cmd  string
		want bool
	}{
		{"bash", true},
		{"zsh", true},
		{"sh", true},
		{"fish", true},
		{"dash", true},
		{"/bin/bash", true},
		{"/usr/bin/zsh", true},
		{"claude", false},
		{"node", false},
		{"python", false},
		{"pi", false},
		{"", false},
	}
	for _, tt := range tests {
		t.Run(tt.cmd, func(t *testing.T) {
			if got := isShellCommand(tt.cmd); got != tt.want {
				t.Errorf("isShellCommand(%q) = %v, want %v", tt.cmd, got, tt.want)
			}
		})
	}
}

func TestCaptureTmuxPaneInvalidID(t *testing.T) {
	_, _, err := captureTmuxPane("%99999", -200, 0)
	if err == nil {
		t.Fatal("expected error for invalid pane ID, got nil")
	}
}

func TestCaptureTmuxPaneReal(t *testing.T) {
	if testing.Short() {
		t.Skip("skipping integration test in short mode")
	}
	// Capture any available pane
	out, err := exec.Command("tmux", "list-panes", "-a", "-F", "#{pane_id}").Output()
	if err != nil {
		t.Skip("tmux not available")
	}
	paneID := strings.TrimSpace(strings.Split(string(out), "\n")[0])
	if paneID == "" {
		t.Skip("no tmux panes available")
	}

	content, _, err := captureTmuxPane(paneID, -200, 0)
	if err != nil {
		t.Fatalf("captureTmuxPane(%q) error: %v", paneID, err)
	}
	if len(content) == 0 {
		t.Error("expected non-empty content from capture-pane")
	}
}

func TestHandleTmuxCapturePaneForwardsCols(t *testing.T) {
	orig := capturePaneFunc
	defer func() { capturePaneFunc = orig }()

	var gotPaneID string
	var gotStartLine int
	var gotCols int
	capturePaneFunc = func(paneID string, startLine int, cols int) (string, tmuxPaneMetadata, error) {
		gotPaneID = paneID
		gotStartLine = startLine
		gotCols = cols
		return "mock content", tmuxPaneMetadata{}, nil
	}

	s := &Session{logger: slog.Default()}
	cols := 80
	s.handleTmuxCapturePane(&protocol.TmuxCapturePaneRequest{
		PaneID:    "%0",
		StartLine: intPtr(-400),
		Cols:      &cols,
		RequestID: "req-1",
	})

	if gotPaneID != "%0" {
		t.Errorf("paneID = %q, want %q", gotPaneID, "%0")
	}
	if gotStartLine != -400 {
		t.Errorf("startLine = %d, want -400", gotStartLine)
	}
	if gotCols != 80 {
		t.Errorf("cols = %d, want 80", gotCols)
	}
}

func intPtr(v int) *int { return &v }

func TestCaptureTmuxPaneWithStartLine(t *testing.T) {
	if testing.Short() {
		t.Skip("skipping integration test in short mode")
	}
	out, err := exec.Command("tmux", "list-panes", "-a", "-F", "#{pane_id}").Output()
	if err != nil {
		t.Skip("tmux not available")
	}
	paneID := strings.TrimSpace(strings.Split(string(out), "\n")[0])
	if paneID == "" {
		t.Skip("no tmux panes available")
	}

	// Default start line (-200)
	contentDefault, _, err := captureTmuxPane(paneID, -200, 0)
	if err != nil {
		t.Fatalf("captureTmuxPane default error: %v", err)
	}

	// Larger start line (more history)
	contentLarge, _, err := captureTmuxPane(paneID, -400, 0)
	if err != nil {
		t.Fatalf("captureTmuxPane large error: %v", err)
	}

	// The larger capture should contain at least as much content
	if len(contentLarge) < len(contentDefault) {
		t.Errorf("expected larger capture to have more content, got %d vs %d", len(contentLarge), len(contentDefault))
	}
}

func TestCaptureTmuxPaneWithCols(t *testing.T) {
	if testing.Short() {
		t.Skip("skipping integration test in short mode")
	}
	out, err := exec.Command("tmux", "list-panes", "-a", "-F", "#{pane_id}").Output()
	if err != nil {
		t.Skip("tmux not available")
	}
	paneID := strings.TrimSpace(strings.Split(string(out), "\n")[0])
	if paneID == "" {
		t.Skip("no tmux panes available")
	}

	content, _, err := captureTmuxPane(paneID, -200, 10)
	if err != nil {
		t.Fatalf("captureTmuxPane with cols error: %v", err)
	}
	if len(content) == 0 {
		t.Error("expected non-empty content from capture-pane with cols")
	}
}

func TestCaptureTmuxPaneJoinsWrappedLines(t *testing.T) {
	if testing.Short() {
		t.Skip("skipping integration test in short mode")
	}
	if _, err := exec.LookPath("tmux"); err != nil {
		t.Skip("tmux not available")
	}

	session := fmt.Sprintf("solo-capture-join-%d", time.Now().UnixNano())
	out, err := exec.Command("tmux", "new-session", "-d", "-s", session, "-x", "30", "-y", "10").CombinedOutput()
	if err != nil {
		t.Fatalf("tmux new-session: %v\n%s", err, out)
	}
	defer func() { _ = exec.Command("tmux", "kill-session", "-t", session).Run() }()

	paneOut, err := exec.Command("tmux", "list-panes", "-t", session, "-F", "#{pane_id}").Output()
	if err != nil {
		t.Fatalf("list-panes: %v", err)
	}
	paneID := strings.TrimSpace(string(paneOut))

	marker := "WRAPTEST:"
	payload := "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"
	err = exec.Command("tmux", "send-keys", "-t", paneID, "printf 'WRAPTEST:%s\\n' '"+payload+"'", "Enter").Run()
	if err != nil {
		t.Fatalf("tmux send-keys: %v", err)
	}

	// Poll instead of a fixed sleep: the pane's shell may take seconds to
	// initialize (heavy user shell configs), and only the printf output line
	// proves the command ran — the echoed command line also contains the
	// marker and must not count as a match.
	want := marker + payload
	deadline := time.Now().Add(15 * time.Second)
	for {
		content, _, err := captureTmuxPane(paneID, -10, 0)
		if err != nil {
			t.Fatalf("captureTmuxPane error: %v", err)
		}
		for _, line := range strings.Split(content, "\n") {
			if strings.TrimSpace(line) == want {
				return
			}
		}
		if time.Now().After(deadline) {
			t.Fatalf("output line %q not found in captured content:\n%s", want, content)
		}
		time.Sleep(200 * time.Millisecond)
	}
}

func TestSendKeysToTmuxPaneInvalidID(t *testing.T) {
	err := sendKeysToTmuxPane("%99999", "echo hello", true)
	if err == nil {
		t.Fatal("expected error for invalid pane ID, got nil")
	}
}

func TestExtractTmuxStatusLine(t *testing.T) {
	if testing.Short() {
		t.Skip("skipping integration test in short mode")
	}
	out, err := exec.Command("tmux", "list-sessions", "-F", "#{session_name}").Output()
	if err != nil {
		t.Skip("tmux not available")
	}
	sessionID := strings.TrimSpace(strings.Split(string(out), "\n")[0])
	if sessionID == "" {
		t.Skip("no tmux sessions available")
	}

	left, center, right, err := extractTmuxStatusLine(sessionID)
	if err != nil {
		t.Fatalf("extractTmuxStatusLine(%q) error: %v", sessionID, err)
	}
	// At least one of them should be non-empty (tmux always has a status line)
	if left == "" && right == "" {
		t.Error("expected at least one of statusLeft or statusRight to be non-empty")
	}
	t.Logf("statusLeft=%q statusCenter=%q statusRight=%q", left, center, right)
}

func TestExtractTmuxStatusLineExpanded(t *testing.T) {
	if testing.Short() {
		t.Skip("skipping integration test in short mode")
	}
	out, err := exec.Command("tmux", "list-sessions", "-F", "#{session_name}").Output()
	if err != nil {
		t.Skip("tmux not available")
	}
	sessionID := strings.TrimSpace(strings.Split(string(out), "\n")[0])
	if sessionID == "" {
		t.Skip("no tmux sessions available")
	}

	left, _, right, err := extractTmuxStatusLine(sessionID)
	if err != nil {
		t.Fatalf("extractTmuxStatusLine(%q) error: %v", sessionID, err)
	}
	// The right side should contain a time pattern (HH:MM) if the default status-right is used
	// This verifies that format strings are actually expanded, not returned raw
	if right != "" && strings.Contains(right, "#{") {
		t.Errorf("statusRight contains unexpanded format specifiers: %q", right)
	}
	if left != "" && strings.Contains(left, "#{") {
		t.Errorf("statusLeft contains unexpanded format specifiers: %q", left)
	}
	t.Logf("statusLeft=%q statusRight=%q", left, right)
}

func TestExtractTmuxStatusLineInvalidSession(t *testing.T) {
	// tmux display-message may succeed even for invalid sessions (falls back to current),
	// so we just verify it doesn't panic and returns some result.
	left, _, right, err := extractTmuxStatusLine("nonexistent-session-99999")
	if err != nil {
		// Some tmux versions do error - that's fine too.
		return
	}
	t.Logf("invalid session returned: left=%q right=%q", left, right)
}

func TestCreateTmuxSession(t *testing.T) {
	if testing.Short() {
		t.Skip("skipping integration test in short mode")
	}

	sessionName := "solo-test-new-session-" + t.Name()
	defer func() {
		_ = exec.Command("tmux", "kill-session", "-t", sessionName).Run()
	}()

	err := createTmuxSession(sessionName, nil, nil)
	if err != nil {
		t.Fatalf("createTmuxSession(%q) error: %v", sessionName, err)
	}

	// Verify the session exists
	out, err := exec.Command("tmux", "list-sessions", "-F", "#{session_name}").Output()
	if err != nil {
		t.Fatalf("list-sessions error: %v", err)
	}
	if !strings.Contains(string(out), sessionName) {
		t.Errorf("session %q not found in tmux sessions:\n%s", sessionName, string(out))
	}
}

func TestCreateTmuxSessionWithWorkingDir(t *testing.T) {
	if testing.Short() {
		t.Skip("skipping integration test in short mode")
	}

	sessionName := "solo-test-cwd-" + t.Name()
	defer func() {
		_ = exec.Command("tmux", "kill-session", "-t", sessionName).Run()
	}()

	cwd := "/tmp"
	err := createTmuxSession(sessionName, &cwd, nil)
	if err != nil {
		t.Fatalf("createTmuxSession with cwd error: %v", err)
	}

	// Verify the session's current path
	out, err := exec.Command("tmux", "list-panes", "-t", sessionName, "-F", "#{pane_current_path}").Output()
	if err != nil {
		t.Fatalf("list-panes error: %v", err)
	}
	gotPath := strings.TrimSpace(string(out))
	if gotPath != "/private/tmp" && gotPath != "/tmp" {
		t.Errorf("expected working dir /tmp or /private/tmp, got %q", gotPath)
	}
}

func TestCreateTmuxSessionWithCommand(t *testing.T) {
	if testing.Short() {
		t.Skip("skipping integration test in short mode")
	}

	sessionName := "solo-test-cmd-" + t.Name()
	defer func() {
		_ = exec.Command("tmux", "kill-session", "-t", sessionName).Run()
	}()

	// Use a long-running command so the session stays alive
	cmd := "sleep 60"
	err := createTmuxSession(sessionName, nil, &cmd)
	if err != nil {
		t.Fatalf("createTmuxSession with command error: %v", err)
	}

	// Verify the session exists
	out, err := exec.Command("tmux", "list-sessions", "-F", "#{session_name}").Output()
	if err != nil {
		t.Fatalf("list-sessions error: %v", err)
	}
	if !strings.Contains(string(out), sessionName) {
		t.Errorf("session %q not found in tmux sessions:\n%s", sessionName, string(out))
	}
}

func TestCreateTmuxSessionDuplicateName(t *testing.T) {
	if testing.Short() {
		t.Skip("skipping integration test in short mode")
	}

	sessionName := "solo-test-dup-" + t.Name()
	defer func() {
		_ = exec.Command("tmux", "kill-session", "-t", sessionName).Run()
	}()

	err := createTmuxSession(sessionName, nil, nil)
	if err != nil {
		t.Fatalf("first createTmuxSession error: %v", err)
	}

	err = createTmuxSession(sessionName, nil, nil)
	if err == nil {
		t.Fatal("expected error for duplicate session name, got nil")
	}
}

func TestKillTmuxSession(t *testing.T) {
	if testing.Short() {
		t.Skip("skipping integration test in short mode")
	}

	sessionName := "solo-test-kill-" + t.Name()

	// Create a session first
	err := createTmuxSession(sessionName, nil, nil)
	if err != nil {
		t.Fatalf("createTmuxSession(%q) error: %v", sessionName, err)
	}

	// Kill it
	err = killTmuxSession(sessionName)
	if err != nil {
		t.Fatalf("killTmuxSession(%q) error: %v", sessionName, err)
	}

	// Verify the session no longer exists
	out, err := exec.Command("tmux", "list-sessions", "-F", "#{session_name}").Output()
	if err != nil {
		// tmux list-sessions exits non-zero when no sessions exist
		return
	}
	if strings.Contains(string(out), sessionName) {
		t.Errorf("session %q still exists after kill:\n%s", sessionName, string(out))
	}
}

func TestKillTmuxSessionNotFound(t *testing.T) {
	if testing.Short() {
		t.Skip("skipping integration test in short mode")
	}

	err := killTmuxSession("nonexistent-session-solo-test")
	if err == nil {
		t.Fatal("expected error for nonexistent session, got nil")
	}
}

func TestDescendantProcesses(t *testing.T) {
	nodes := []processNode{
		{pid: 1000, ppid: 1, comm: "tmux"},
		{pid: 2000, ppid: 1000, comm: "bash"},
		{pid: 3000, ppid: 2000, comm: "node"},
		{pid: 4000, ppid: 3000, comm: "kimi"},
		{pid: 5000, ppid: 1000, comm: "zsh"},
	}
	desc := descendantProcesses(1000, nodes)
	if len(desc) != 4 {
		t.Fatalf("got %d descendants, want 4: %+v", len(desc), desc)
	}
	wantPIDs := []int{2000, 3000, 4000, 5000}
	for i, want := range wantPIDs {
		if desc[i].pid != want {
			t.Errorf("desc[%d].pid = %d, want %d", i, desc[i].pid, want)
		}
	}
}

func TestFindAgentDescendantDirectChild(t *testing.T) {
	nodes := []processNode{
		{pid: 1000, ppid: 1, comm: "tmux"},
		{pid: 2000, ppid: 1000, comm: "kimi", args: "kimi /home/user/project"},
	}

	name, pid, args := findAgentDescendant(nodes, 1000, map[string]bool{"kimi": true})
	if name != "kimi" {
		t.Errorf("name = %q, want kimi", name)
	}
	if pid != 2000 {
		t.Errorf("pid = %d, want 2000", pid)
	}
	if args != "kimi /home/user/project" {
		t.Errorf("args = %q, want 'kimi /home/user/project'", args)
	}
}

func TestFindAgentDescendantGrandchild(t *testing.T) {
	nodes := []processNode{
		{pid: 1000, ppid: 1, comm: "tmux"},
		{pid: 2000, ppid: 1000, comm: "bash"},
		{pid: 3000, ppid: 2000, comm: "node"},
		{pid: 4000, ppid: 3000, comm: "kimi", args: "node /usr/local/bin/kimi --cwd /home/user/project"},
	}

	name, pid, args := findAgentDescendant(nodes, 1000, map[string]bool{"kimi": true})
	if name != "kimi" {
		t.Errorf("name = %q, want kimi", name)
	}
	if pid != 4000 {
		t.Errorf("pid = %d, want 4000", pid)
	}
	if args != "node /usr/local/bin/kimi --cwd /home/user/project" {
		t.Errorf("args = %q, want matching launch cmd", args)
	}
}

func TestFindAgentDescendantNoMatch(t *testing.T) {
	nodes := []processNode{
		{pid: 1000, ppid: 1, comm: "tmux"},
		{pid: 2000, ppid: 1000, comm: "bash"},
		{pid: 3000, ppid: 2000, comm: "vim"},
	}

	name, pid, args := findAgentDescendant(nodes, 1000, map[string]bool{"kimi": true})
	if name != "" || pid != 0 || args != "" {
		t.Errorf("expected no match, got name=%q pid=%d args=%q", name, pid, args)
	}
}

func TestExtractAgentLaunchCmdFromGrandchild(t *testing.T) {
	nodes := []processNode{
		{pid: 1000, ppid: 1, comm: "tmux"},
		{pid: 2000, ppid: 1000, comm: "bash"},
		{pid: 3000, ppid: 2000, comm: "node"},
		{pid: 4000, ppid: 3000, comm: "kimi", args: "kimi --permission-mode=bypass_permissions"},
	}

	cmd := extractAgentLaunchCmd(nodes, 1000, "kimi", map[string]bool{"kimi": true})
	if cmd != "kimi --permission-mode=bypass_permissions" {
		t.Errorf("cmd = %q, want 'kimi --permission-mode=bypass_permissions'", cmd)
	}
}

func TestArgsContainsAgentName(t *testing.T) {
	tests := []struct {
		args string
		want string
	}{
		{"node /usr/local/bin/kimi --cwd /home/user/project", "kimi"},
		{"python /opt/kimi-cli", "kimi-cli"},
		{"/bin/bash /home/user/scripts/claude", "claude"},
		{"npx opencode", "opencode"},
		{"node server.js", ""},
		{"", ""},
	}
	for _, tt := range tests {
		t.Run(tt.args, func(t *testing.T) {
			got, ok := argsContainsAgentName(tt.args, testAgentNames)
			if tt.want == "" {
				if ok {
					t.Errorf("argsContainsAgentName(%q) = %q, want no match", tt.args, got)
				}
				return
			}
			if got != tt.want {
				t.Errorf("argsContainsAgentName(%q) = %q, want %q", tt.args, got, tt.want)
			}
		})
	}
}

func TestFindAgentDescendantByArgs(t *testing.T) {
	nodes := []processNode{
		{pid: 1000, ppid: 1, comm: "tmux"},
		{pid: 2000, ppid: 1000, comm: "bash"},
		{pid: 3000, ppid: 2000, comm: "node", args: "node /usr/local/bin/kimi /home/user/project"},
	}

	name, pid, args := findAgentDescendant(nodes, 1000, map[string]bool{"kimi": true})
	if name != "kimi" {
		t.Errorf("name = %q, want kimi", name)
	}
	if pid != 3000 {
		t.Errorf("pid = %d, want 3000", pid)
	}
	if args != "node /usr/local/bin/kimi /home/user/project" {
		t.Errorf("args = %q, want matching launch cmd", args)
	}
}

func TestComputeContentHash(t *testing.T) {
	t.Run("deterministic for same input", func(t *testing.T) {
		h1 := computeContentHash("hello world")
		h2 := computeContentHash("hello world")
		if h1 != h2 {
			t.Errorf("same input produced different hashes: %q vs %q", h1, h2)
		}
	})

	t.Run("different for different input", func(t *testing.T) {
		h1 := computeContentHash("hello")
		h2 := computeContentHash("world")
		if h1 == h2 {
			t.Errorf("different inputs produced same hash: %q", h1)
		}
	})

	t.Run("empty string produces deterministic hash", func(t *testing.T) {
		h1 := computeContentHash("")
		h2 := computeContentHash("")
		if h1 != h2 {
			t.Errorf("empty string produced different hashes: %q vs %q", h1, h2)
		}
		if len(h1) != 16 {
			t.Errorf("expected 16-char hash, got %d chars: %q", len(h1), h1)
		}
	})

	t.Run("hash is 16 hex chars", func(t *testing.T) {
		h := computeContentHash("some terminal content with ANSI \x1b[31mcolors\x1b[0m")
		if len(h) != 16 {
			t.Errorf("expected 16-char hash, got %d chars: %q", len(h), h)
		}
	})
}

func TestDetectAgentActivity(t *testing.T) {
	orig := capturePaneFunc
	defer func() { capturePaneFunc = orig }()

	// Mock capturePaneFunc to return controllable content.
	var mu sync.Mutex
	paneContents := map[string]string{
		"%0": "line 1\nline 2\nline 3",
		"%1": "output A\noutput B",
	}
	capturePaneFunc = func(paneID string, _ int, _ int) (string, tmuxPaneMetadata, error) {
		mu.Lock()
		defer mu.Unlock()
		return paneContents[paneID], tmuxPaneMetadata{}, nil
	}

	s := &Session{
		paneContentHashes:     make(map[string]string),
		paneLastContentChange: make(map[string]int64),
	}

	t.Run("first scan sets unknown activity and records timestamp", func(t *testing.T) {
		before := time.Now().Unix()
		agents := []protocol.TmuxAgentInfo{
			{PaneID: "%0", AgentName: "claude"},
			{PaneID: "%1", AgentName: "pi"},
		}
		s.detectAgentActivity(agents)
		after := time.Now().Unix()
		if agents[0].Activity != "" {
			t.Errorf("agent[0].Activity = %q, want empty (first scan)", agents[0].Activity)
		}
		if agents[1].Activity != "" {
			t.Errorf("agent[1].Activity = %q, want empty (first scan)", agents[1].Activity)
		}
		if agents[0].LastContentChange < before || agents[0].LastContentChange > after {
			t.Errorf("agent[0].LastContentChange = %d, want between %d and %d", agents[0].LastContentChange, before, after)
		}
		if agents[1].LastContentChange < before || agents[1].LastContentChange > after {
			t.Errorf("agent[1].LastContentChange = %d, want between %d and %d", agents[1].LastContentChange, before, after)
		}
		if agents[0].LastContentChangeHHMM == "" {
			t.Error("agent[0].LastContentChangeHHMM should not be empty after first scan")
		}
	})

	t.Run("unchanged content sets idle and preserves timestamp", func(t *testing.T) {
		// Same content — should be idle, timestamp unchanged.
		agents := []protocol.TmuxAgentInfo{
			{PaneID: "%0", AgentName: "claude"},
			{PaneID: "%1", AgentName: "pi"},
		}
		s.detectAgentActivity(agents)
		if agents[0].Activity != "idle" {
			t.Errorf("agent[0].Activity = %q, want idle", agents[0].Activity)
		}
		if agents[1].Activity != "idle" {
			t.Errorf("agent[1].Activity = %q, want idle", agents[1].Activity)
		}
		if agents[0].LastContentChange == 0 {
			t.Error("agent[0].LastContentChange should not be 0")
		}
	})

	t.Run("changed content sets busy and updates timestamp", func(t *testing.T) {
		// Record the timestamp before the change.
		agents := []protocol.TmuxAgentInfo{
			{PaneID: "%0", AgentName: "claude"},
			{PaneID: "%1", AgentName: "pi"},
		}
		s.detectAgentActivity(agents)
		prevTS := agents[0].LastContentChange

		// Change one pane's content.
		mu.Lock()
		paneContents["%0"] = "line 1\nline 2\nline 3\nnew output"
		mu.Unlock()

		agents = []protocol.TmuxAgentInfo{
			{PaneID: "%0", AgentName: "claude"},
			{PaneID: "%1", AgentName: "pi"},
		}
		s.detectAgentActivity(agents)
		if agents[0].Activity != "busy" {
			t.Errorf("agent[0].Activity = %q, want busy (content changed)", agents[0].Activity)
		}
		if agents[1].Activity != "idle" {
			t.Errorf("agent[1].Activity = %q, want idle (unchanged)", agents[1].Activity)
		}
		if agents[0].LastContentChange < prevTS {
			t.Errorf("agent[0].LastContentChange = %d, want >= %d (should not decrease on content change)", agents[0].LastContentChange, prevTS)
		}
	})

	t.Run("exited agent cleans up hash", func(t *testing.T) {
		agents := []protocol.TmuxAgentInfo{
			{PaneID: "%0", AgentName: "claude", Status: "exited"},
		}
		s.detectAgentActivity(agents)
		if agents[0].Activity != "" {
			t.Errorf("exited agent Activity = %q, want empty", agents[0].Activity)
		}
		// Hash should be cleaned up.
		s.paneContentHashesMu.RLock()
		_, exists := s.paneContentHashes["%0"]
		s.paneContentHashesMu.RUnlock()
		if exists {
			t.Error("expected hash for exited agent to be cleaned up")
		}
	})

	t.Run("new pane after cleanup starts fresh", func(t *testing.T) {
		// After cleanup, a new agent with same paneID should get unknown activity.
		agents := []protocol.TmuxAgentInfo{
			{PaneID: "%0", AgentName: "claude"},
		}
		s.detectAgentActivity(agents)
		if agents[0].Activity != "" {
			t.Errorf("agent[0].Activity = %q, want empty (fresh start after cleanup)", agents[0].Activity)
		}
	})
}

func TestPrunePaneActivityState(t *testing.T) {
	s := &Session{
		paneContentHashes:     map[string]string{"%0": "h0", "%1": "h1", "%8": "h8", "%9": "h9"},
		paneLastContentChange: map[string]int64{"%0": 1, "%1": 2, "%8": 3, "%9": 4},
	}

	agents := []protocol.TmuxAgentInfo{{PaneID: "%0", AgentName: "claude"}}
	panes := []protocol.TmuxPaneInfo{{PaneID: "%1"}}
	s.prunePaneActivityState(agents, panes)

	s.paneContentHashesMu.RLock()
	defer s.paneContentHashesMu.RUnlock()
	for _, id := range []string{"%0", "%1"} {
		if _, ok := s.paneContentHashes[id]; !ok {
			t.Errorf("live pane %s hash pruned, want kept", id)
		}
		if _, ok := s.paneLastContentChange[id]; !ok {
			t.Errorf("live pane %s timestamp pruned, want kept", id)
		}
	}
	for _, id := range []string{"%8", "%9"} {
		if _, ok := s.paneContentHashes[id]; ok {
			t.Errorf("vanished pane %s hash kept, want pruned", id)
		}
		if _, ok := s.paneLastContentChange[id]; ok {
			t.Errorf("vanished pane %s timestamp kept, want pruned", id)
		}
	}
}

func TestParseTmuxPaneLinesSharesSingleProcessSnapshot(t *testing.T) {
	orig := processListFunc
	defer func() { processListFunc = orig }()

	var mu sync.Mutex
	calls := 0
	processListFunc = func() ([]processNode, error) {
		mu.Lock()
		calls++
		mu.Unlock()
		return []processNode{
			{pid: 2000, ppid: 1000, comm: "kimi", args: "kimi"},
			{pid: 2001, ppid: 1001, comm: "kimi", args: "kimi"},
			{pid: 2002, ppid: 1002, comm: "kimi", args: "kimi"},
		}, nil
	}

	// Three panes running "node" with no title: all miss layers 1-2, hit layer 3
	// (process lookup) and then launch-cmd extraction — historically one ps call
	// per lookup. A single scan must share one snapshot.
	input := "%0|0|1000|node|main|0|/a||0\n" +
		"%1|0|1001|node|main|0|/b||0\n" +
		"%2|0|1002|node|main|0|/c||0\n"
	agents, _ := parseTmuxPaneLines(input, map[string]bool{"kimi": true})
	if len(agents) != 3 {
		t.Fatalf("got %d agents, want 3", len(agents))
	}
	mu.Lock()
	defer mu.Unlock()
	if calls != 1 {
		t.Errorf("processListFunc called %d times, want 1 (shared snapshot per scan)", calls)
	}
}

func TestFormatUnixHHMM(t *testing.T) {
	// Use a known timestamp: 2025-01-15 14:30:00 UTC.
	ts := time.Date(2025, 1, 15, 14, 30, 0, 0, time.UTC).Unix()
	got := formatUnixHHMM(ts)
	want := fmt.Sprintf("%02d:%02d", time.Unix(ts, 0).Local().Hour(), time.Unix(ts, 0).Local().Minute())
	if got != want {
		t.Errorf("formatUnixHHMM(%d) = %q, want %q", ts, got, want)
	}

	t.Run("zero returns empty", func(t *testing.T) {
		if got := formatUnixHHMM(0); got != "" {
			t.Errorf("formatUnixHHMM(0) = %q, want empty", got)
		}
	})
}

func TestFormatWindowActivity(t *testing.T) {
	now := time.Now().Unix()

	t.Run("just now", func(t *testing.T) {
		got := formatWindowActivity(now - 30)
		if got != "just now" {
			t.Errorf("formatWindowActivity(now-30) = %q, want %q", got, "just now")
		}
	})

	t.Run("minutes ago", func(t *testing.T) {
		got := formatWindowActivity(now - 300) // 5 min
		if got != "5m ago" {
			t.Errorf("formatWindowActivity(now-300) = %q, want %q", got, "5m ago")
		}
	})

	t.Run("hours ago", func(t *testing.T) {
		got := formatWindowActivity(now - 7200) // 2 hours
		if got != "2h ago" {
			t.Errorf("formatWindowActivity(now-7200) = %q, want %q", got, "2h ago")
		}
	})

	t.Run("days ago", func(t *testing.T) {
		got := formatWindowActivity(now - 172800) // 2 days
		if got != "2d ago" {
			t.Errorf("formatWindowActivity(now-172800) = %q, want %q", got, "2d ago")
		}
	})

	t.Run("zero returns empty", func(t *testing.T) {
		if got := formatWindowActivity(0); got != "" {
			t.Errorf("formatWindowActivity(0) = %q, want empty", got)
		}
	})
}

func TestWrapContentToCols(t *testing.T) {
	t.Run("no wrap when content fits", func(t *testing.T) {
		input := "hello world"
		got := wrapContentToCols(input, 20)
		if got != input {
			t.Errorf("wrapContentToCols(%q, 20) = %q, want %q", input, got, input)
		}
	})

	t.Run("wraps long ascii line", func(t *testing.T) {
		input := "abcdefghij"
		got := wrapContentToCols(input, 4)
		want := "abcd\nefgh\nij"
		if got != want {
			t.Errorf("wrapContentToCols(%q, 4) = %q, want %q", input, got, want)
		}
	})

	t.Run("preserves existing newlines", func(t *testing.T) {
		input := "abc\ndefghi"
		got := wrapContentToCols(input, 4)
		want := "abc\ndefg\nhi"
		if got != want {
			t.Errorf("wrapContentToCols(%q, 4) = %q, want %q", input, got, want)
		}
	})

	t.Run("carries sgr across wrapped lines", func(t *testing.T) {
		input := "\x1b[31mabcdef\x1b[0m"
		got := wrapContentToCols(input, 3)
		want := "\x1b[31mabc\x1b[0m\n\x1b[31mdef\x1b[0m"
		if got != want {
			t.Errorf("wrapContentToCols(%q, 3) = %q, want %q", input, got, want)
		}
	})

	t.Run("handles reset sequence", func(t *testing.T) {
		input := "\x1b[31mabc\x1b[0mdefghi"
		got := wrapContentToCols(input, 6)
		want := "\x1b[31mabc\x1b[0mdef\nghi"
		if got != want {
			t.Errorf("wrapContentToCols(%q, 6) = %q, want %q", input, got, want)
		}
	})

	t.Run("empty string", func(t *testing.T) {
		got := wrapContentToCols("", 10)
		if got != "" {
			t.Errorf("wrapContentToCols(\"\", 10) = %q, want empty", got)
		}
	})

	t.Run("cols zero returns original", func(t *testing.T) {
		input := "abcdefghij"
		got := wrapContentToCols(input, 0)
		if got != input {
			t.Errorf("wrapContentToCols(%q, 0) = %q, want %q", input, got, input)
		}
	})

	t.Run("wraps wide chars counting two columns", func(t *testing.T) {
		input := "中文中文"
		got := wrapContentToCols(input, 4)
		want := "中文\n中文"
		if got != want {
			t.Errorf("wrapContentToCols(%q, 4) = %q, want %q", input, got, want)
		}
	})

	t.Run("counts tab width to next stop", func(t *testing.T) {
		// 'a','b' occupy cols 0-1; the tab advances to col 8 (width 6), so the
		// following 'c' (col 8) exceeds cols=8 and wraps.
		input := "ab\tcd"
		got := wrapContentToCols(input, 8)
		want := "ab\t\ncd"
		if got != want {
			t.Errorf("wrapContentToCols(%q, 8) = %q, want %q", input, got, want)
		}
	})

	t.Run("treats invalid utf8 as single replacement column", func(t *testing.T) {
		// 0xff is invalid UTF-8: decoded as U+FFFD with width 1, and re-encoded
		// as the 3-byte replacement character in the output.
		input := "ab\xffcd"
		got := wrapContentToCols(input, 3)
		want := "ab\uFFFD\ncd"
		if got != want {
			t.Errorf("wrapContentToCols(%q, 3) = %q, want %q", input, got, want)
		}
	})
}

func TestRuneDisplayWidth(t *testing.T) {
	tests := []struct {
		name string
		r    rune
		want int
	}{
		{"ascii letter", 'a', 1},
		{"space", ' ', 1},
		{"tab is not wide", '\t', 1},
		{"cjk ideograph", '中', 2},
		{"hangul syllable", 0xac00, 2},
		{"left angle bracket", 0x2329, 2},
		{"right angle bracket", 0x232a, 2},
		{"cjk radical low", 0x2e80, 2},
		{"emoji", 0x1f300, 2},
		{"just below wide range", 0x10ff, 1},
		{"replacement rune", utf8.RuneError, 1},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := runeDisplayWidth(tt.r); got != tt.want {
				t.Errorf("runeDisplayWidth(%U) = %d, want %d", tt.r, got, tt.want)
			}
		})
	}
}

func TestFriendlyTmuxError(t *testing.T) {
	// Build a real *exec.ExitError with stderr content by running sh.
	_, exitErrWithStderr := exec.Command("sh", "-c", "printf 'no server running on /tmp/tmux-501/default' >&2; exit 1").Output()

	// Build a real *exec.ExitError with empty stderr.
	_, exitErrNoStderr := exec.Command("sh", "-c", "exit 1").Output()

	tests := []struct {
		name string
		err  error
		want string
	}{
		{"binary not found", &exec.Error{Name: "tmux", Err: exec.ErrNotFound}, "tmux is not installed or not in PATH"},
		{"exit error with stderr", exitErrWithStderr, "no server running on /tmp/tmux-501/default"},
		{"exit error without stderr", exitErrNoStderr, "tmux server is not running — start a tmux session first"},
		{"generic error passthrough", errors.New("something else"), "something else"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := friendlyTmuxError(tt.err)
			if got.Error() != tt.want {
				t.Errorf("friendlyTmuxError(%v) = %q, want %q", tt.err, got.Error(), tt.want)
			}
		})
	}
}

func TestTmuxHistorySurvivesScanError(t *testing.T) {
	sess, conn := newAgentStreamTestSession(t)
	NewAgentCommandStore(sess.cfg.SoloHome).Merge([]AgentCommandEntry{{AgentName: "pi", LaunchCmd: "pi --help"}})
	t.Setenv("PATH", t.TempDir()) // No tmux executable, regardless of the developer's running sessions.
	sess.handleTmuxListAgents(&protocol.TmuxListAgentsRequest{RequestID: "history"})
	select {
	case data := <-conn.written:
		var envelope struct {
			Message protocol.TmuxListAgentsResponse `json:"message"`
		}
		if err := json.Unmarshal(data, &envelope); err != nil {
			t.Fatal(err)
		}
		got := envelope.Message.Payload
		if got.Error == nil || got.RequestID != "history" || len(got.CommandHistory) != 1 || got.CommandHistory[0].LaunchCmd != "pi --help" {
			t.Fatalf("expected the saved command alongside the scan error, got %+v", got)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("missing tmux list response")
	}
}
