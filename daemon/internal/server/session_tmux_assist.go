package server

import (
	"context"
	"errors"
	"fmt"
	"os/exec"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/WuErPing/solo/daemon/internal/agentdiscovery"
	"github.com/WuErPing/solo/daemon/internal/config"
	"github.com/WuErPing/solo/daemon/internal/tmuxassist"
	"github.com/WuErPing/solo/protocol"
)

func (s *Session) handleTmuxAssist(req *protocol.TmuxAssistRequest) {
	payload := s.tmuxAssist.Handle(*req)
	s.sendMessage(protocol.NewSessionMessage(&protocol.TmuxAssistResponse{Type: "tmux/assist/response", Payload: payload}))
}

type assistantTerminal struct{}

func tmuxOutput(ctx context.Context, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, tmuxCommandTimeout)
	defer cancel()
	b, err := exec.CommandContext(ctx, "tmux", args...).Output()
	return strings.TrimSuffix(string(b), "\n"), err
}

func (assistantTerminal) List(ctx context.Context) []tmuxassist.Candidate {
	data, err := tmuxOutput(ctx, "list-panes", "-a", "-F", "#{pane_id}\t#{pane_pid}\t#{pane_current_command}\t#{session_name}\t#{window_index}")
	if err != nil {
		return nil
	}
	var targets []tmuxassist.Candidate
	procs, _ := agentdiscovery.Scan(ctx)
	names := (&config.Config{}).GetTmuxAgentNames()
	for _, line := range strings.Split(data, "\n") {
		fields := strings.Split(line, "\t")
		if len(fields) != 5 || !paneIDPattern.MatchString(fields[0]) {
			continue
		}
		pid, err := strconv.Atoi(fields[1])
		if err == nil && pid > 0 {
			window, err := strconv.Atoi(fields[4])
			if err != nil {
				continue
			}
			program := identifyPane(strings.Join(fields[:4], "\t"), procs, names).provider
			if program == "" {
				switch fields[2] {
				case "sh", "bash", "zsh", "dash", "ksh":
					program = fields[2]
				default:
					program = "other"
				}
			}
			target := tmuxassist.Target{PaneID: fields[0], PanePID: pid, SessionName: fields[3]}
			targets = append(targets, tmuxassist.Candidate{Target: target, Pane: target.PaneID, Window: window, Program: program})
		}
		if len(targets) >= 64 {
			break
		}
	}
	return targets
}

var programName = regexp.MustCompile("^[a-zA-Z0-9_.+-]+$")
var windowID = regexp.MustCompile("^@[0-9]+$")

const livePane = "#{&&:#{==:#{pane_in_mode},0},#{&&:#{==:#{pane_dead},0},#{==:#{synchronize-panes},0}}}"
const assistFormat = "#{pane_id}\t#{pane_pid}\t#{pane_current_command}\t#{session_name}\t#{pid}\t#{window_id}\t" + pageableScreen + "\t" + livePane

func (assistantTerminal) Read(ctx context.Context, t tmuxassist.Target, lines int) (tmuxassist.Frame, error) {
	f := tmuxassist.Frame{Target: t}
	unavailable := errors.New("pane changed, in copy mode or synchronized")
	if !paneIDPattern.MatchString(t.PaneID) {
		return f, unavailable
	}
	metadata := func() (string, error) { return tmuxOutput(ctx, "display-message", "-p", "-t", t.PaneID, assistFormat) }
	info, err := metadata()
	p := strings.Split(info, "\t")
	if err != nil || len(p) != 8 || p[0] != t.PaneID || p[1] != strconv.Itoa(t.PanePID) || p[3] != t.SessionName || p[7] != "1" || !programName.MatchString(p[2]) || !windowID.MatchString(p[5]) {
		return f, unavailable
	}
	f.Program = p[2]
	f.Paging = p[6] == "1"
	f.Identity = p[4] + "/" + p[5] + "/" + p[1]
	if !slices.Contains([]string{"bash", "sh", "zsh", "dash", "ksh"}, f.Program) {
		procs, _ := agentdiscovery.Scan(ctx)
		pane := identifyPane(strings.Join(p[:4], "\t"), procs, (&config.Config{}).GetTmuxAgentNames())
		f.Agent = pane.provider
		if f.Agent != "" {
			for _, proc := range procs {
				if match := lookupPane(proc, map[int]centerPane{pane.pid: pane}); match.id == t.PaneID {
					f.Identity += fmt.Sprintf("/%d/%d", proc.PID, proc.StartedAt.UnixNano())
				}
			}
		}
	}
	raw, err := tmuxOutput(ctx, "capture-pane", "-p", "-J", "-S", "-"+strconv.Itoa(lines), "-t", t.PaneID)
	if err != nil {
		return f, err
	}
	after, err := metadata()
	if err != nil || after != info {
		return f, unavailable
	}
	content := strings.Split(strings.TrimSpace(raw), "\n")
	f.Screen = strings.Join(content[max(0, len(content)-lines):], "\n")
	return f, nil
}

func (assistantTerminal) Write(ctx context.Context, f tmuxassist.Frame, a tmuxassist.Action, keys string) error {
	t := f.Target
	parts := strings.Split(f.Identity, "/")
	if len(parts) < 3 || !windowID.MatchString(parts[1]) || !programName.MatchString(f.Program) || !paneIDPattern.MatchString(t.PaneID) {
		return errors.New("invalid pane")
	}
	if _, err := strconv.Atoi(parts[0]); err != nil {
		return err
	}
	m := &protocol.TmuxSendInputRequest{PaneID: t.PaneID, PanePID: t.PanePID, SessionName: t.SessionName, Keys: keys}
	guard := fmt.Sprintf("#{&&:%s,#{&&:#{==:#{pane_current_command},%s},#{&&:#{==:#{pid},%s},#{==:#{window_id},%s}}}}", livePane, f.Program, parts[0], parts[1])
	switch a.Kind {
	case "switch_window", "switch_pane":
		return paneCommand(ctx, m, "select-window -t "+parts[1]+" ; select-pane -t "+t.PaneID, guard)
	case "send_key", "select_option":
		m.Mode = "key"
	case "send_text":
		// Agent TUIs can interpret a rapid sequence ending in CR as a
		// multiline paste. End the paste before issuing the submit key.
		m.Mode = "paste"
		m.SendEnter = true
	case "run_command":
		m.Mode = "text"
		m.SendEnter = true
	default:
		return errors.New("unsupported terminal action")
	}
	return guardedInput(ctx, m, guard)
}
