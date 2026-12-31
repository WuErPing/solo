package server

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"os/exec"
	"regexp"
	"strings"

	"github.com/WuErPing/solo/protocol"
)

var paneIDPattern = regexp.MustCompile(`^%[0-9]+$`)
var shortcutPattern = regexp.MustCompile(`^(Enter|Up|Down|Left|Right|Home|End|Tab|BTab|Escape|Space|BSpace|C-[a-z]|[0-9])$`)

// Encode all content, including NUL, semicolons and UTF-8, before building a
// tmux command. Only the shortcut mode ever interprets a named key.
func inputBytes(keys string, enter bool) string {
	if enter {
		keys += "\r"
	}
	return fmt.Sprintf("% x", []byte(keys))
}

func sendPaneInput(m *protocol.TmuxSendInputRequest) error {
	return guardedInput(context.Background(), m, "")
}

func isPagingKey(m *protocol.TmuxSendInputRequest) bool {
	return m.Mode == "key" && (m.Keys == "PageUp" || m.Keys == "PageDown" || m.Keys == "C-End")
}

func guardedInput(parent context.Context, m *protocol.TmuxSendInputRequest, guard string) error {
	if !paneIDPattern.MatchString(m.PaneID) || m.PanePID <= 0 || m.SessionName == "" || m.Keys == "" {
		return errors.New("invalid pane or empty input")
	}
	if m.ExpectedProgram != "" {
		if !programName.MatchString(m.ExpectedProgram) {
			return errors.New("invalid foreground program")
		}
		guard = "#{&&:" + livePane + ",#{==:#{pane_current_command}," + m.ExpectedProgram + "}}"
	}
	var command string
	paging := isPagingKey(m)
	switch m.Mode {
	case "key":
		if m.SendEnter || (!paging && !shortcutPattern.MatchString(m.Keys)) {
			return errors.New("invalid tmux shortcut")
		}
		command = "send-keys -t " + m.PaneID + " " + m.Keys
	case "paste":
		return pasteText(parent, m, guard)
	case "text", "raw":
		if m.Mode == "raw" && m.SendEnter {
			return errors.New("raw input cannot append Enter")
		}
		command = "send-keys -H -t " + m.PaneID + " " + inputBytes(m.Keys, m.SendEnter)
	default:
		return errors.New("invalid pane input mode")
	}
	if paging {
		// A Pi request without an explicit program must never page Codex.
		// The expected-program guard already verifies livePane and the foreground.
		if m.ExpectedProgram == "codex" {
			guard = "#{&&:" + guard + ",#{alternate_on}}"
		} else if guard == "" {
			guard = pageableScreen
		} else {
			guard = "#{&&:" + guard + "," + pageableScreen + "}"
		}
	}
	return paneCommand(parent, m, command, guard)
}

func paneCommand(parent context.Context, m *protocol.TmuxSendInputRequest, command, guard string) error {
	return executePaneCommand(parent, m, command, guard, "")
}

// Use a private, short-lived tmux buffer. -p asks tmux to emit bracketed
// paste delimiters only when the foreground application requested them.
func pasteText(ctx context.Context, m *protocol.TmuxSendInputRequest, guard string) error {
	// Drafts supply an expected program. The assistant already constructed
	// a stricter guard that also checks the server and window identities.
	if guard == "" || strings.ContainsAny(m.Keys, "\x00\x1b") || len(m.Keys) > 65536 {
		return errors.New("invalid terminal paste")
	}
	var id [12]byte
	if _, err := rand.Read(id[:]); err != nil {
		return err
	}
	buffer := fmt.Sprintf("solo-%x", id)
	command := "paste-buffer -d -p -r -b " + buffer + " -t " + m.PaneID
	if m.SendEnter {
		command += " ; send-keys -t " + m.PaneID + " Enter"
	}
	return executePaneCommand(ctx, m, command, guard, buffer)
}

func executePaneCommand(parent context.Context, m *protocol.TmuxSendInputRequest, command, guard, buffer string) error {
	// tmux evaluates the condition and the selected command in its command
	// queue, with no intervening list-panes scan or second network request.
	name := strings.NewReplacer("#", "##", ",", "#,", "}", "#}").Replace(m.SessionName)
	condition := fmt.Sprintf("#{&&:#{==:#{pane_pid},%d},#{==:#{session_name},%s}}", m.PanePID, name)
	// A fullscreen program could have exited since the last capture.
	if guard != "" {
		condition = "#{&&:" + condition + "," + guard + "}"
	}
	ctx, cancel := context.WithTimeout(parent, tmuxCommandTimeout)
	defer cancel()
	args := []string{"if-shell", "-F", "-t", m.PaneID, condition, command, "display-message -p mismatch"}
	if buffer != "" {
		args = append([]string{"load-buffer", "-b", buffer, "-", ";"}, args...)
	}
	proc := exec.CommandContext(ctx, "tmux", args...)
	if buffer != "" {
		proc.Stdin = strings.NewReader(m.Keys)
	}
	out, err := proc.Output()
	if buffer != "" && (err != nil || len(out) > 0) {
		cleanup, stop := context.WithTimeout(context.Background(), tmuxCommandTimeout)
		defer stop()
		_ = exec.CommandContext(cleanup, "tmux", "delete-buffer", "-b", buffer).Run()
	}
	if err != nil {
		return fmt.Errorf("tmux could not write to pane: %w", err)
	}
	if len(out) > 0 {
		return errors.New("pane changed or closed. Choose a pane to continue")
	}
	return nil
}
