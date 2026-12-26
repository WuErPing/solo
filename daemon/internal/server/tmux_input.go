package server

import (
	"context"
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
	if !paneIDPattern.MatchString(m.PaneID) || m.PanePID <= 0 || m.SessionName == "" || m.Keys == "" {
		return errors.New("invalid pane or empty input")
	}
	var command string
	paging := m.Mode == "key" && (m.Keys == "PageUp" || m.Keys == "PageDown" || m.Keys == "C-End")
	switch m.Mode {
	case "key":
		if m.SendEnter || (!paging && !shortcutPattern.MatchString(m.Keys)) {
			return errors.New("invalid tmux shortcut")
		}
		command = "send-keys -t " + m.PaneID + " " + m.Keys
	case "text", "raw":
		if m.Mode == "raw" && m.SendEnter {
			return errors.New("raw input cannot append Enter")
		}
		command = "send-keys -H -t " + m.PaneID + " " + inputBytes(m.Keys, m.SendEnter)
	default:
		return errors.New("invalid pane input mode")
	}
	// tmux evaluates the condition and the selected command in its command
	// queue, with no intervening list-panes scan or second network request.
	name := strings.NewReplacer("#", "##", ",", "#,", "}", "#}").Replace(m.SessionName)
	condition := fmt.Sprintf("#{&&:#{==:#{pane_pid},%d},#{==:#{session_name},%s}}", m.PanePID, name)
	// A fullscreen program could have exited since the last capture.
	if paging {
		condition = "#{&&:" + condition + "," + pageableScreen + "}"
	}
	ctx, cancel := context.WithTimeout(context.Background(), tmuxCommandTimeout)
	defer cancel()
	out, err := exec.CommandContext(ctx, "tmux", "if-shell", "-F", "-t", m.PaneID, condition, command, "display-message -p mismatch").Output()
	if err != nil {
		return fmt.Errorf("tmux could not write to pane: %w", err)
	}
	if len(out) > 0 {
		return errors.New("pane changed or closed. Choose a pane to continue")
	}
	return nil
}
