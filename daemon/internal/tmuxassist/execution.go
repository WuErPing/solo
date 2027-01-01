package tmuxassist

import (
	"context"
	"crypto/sha256"
	"fmt"
	"strconv"
	"strings"
	"time"
)

func stamp(f Frame) string {
	// Compare the same raw lines at planning and approval, even when the
	// shorter capture starts with blank lines or an indented prompt.
	lines := strings.Split(f.Screen, "\n")
	prompt := strings.Join(lines[max(0, len(lines)-12):], "\n")
	return fmt.Sprintf("%x", sha256.Sum256([]byte(f.Identity+"\n"+f.Program+"\n"+f.Agent+"\n"+prompt)))
}
func eligible(f Frame, a Action) bool {
	if f.protected() || f.Identity == "" {
		return false
	}
	switch a.Kind {
	case "run_command":
		return f.shell() && !approval.MatchString(tail(f.Screen, 1))
	case "send_text":
		return f.Agent != "" && len(f.menu()) == 0 && !approval.MatchString(tail(f.Screen, 4)) && !busy.MatchString(tail(f.Screen, 5))
	case "send_key":
		return !strings.HasPrefix(a.Value, "Page") || f.Paging
	case "select_option":
		return f.Agent != "" && f.menu()[a.Value] != ""
	case "wait", "switch_pane", "switch_window":
		return true
	}
	return false
}

func (s *Service) prepare(ctx context.Context, r record, auto bool) {
	a := r.Job.Actions[r.Job.Index]
	dest := r.Source
	if a.Pane != "" {
		dest = r.Targets[a.Pane]
	}
	f, err := s.term.Read(ctx, dest, 50)
	if err != nil || !eligible(f, a) {
		s.update(ctx, &r, "failed", "Destination is not ready for that action. Inspect the live pane.")
		return
	}
	if r.Job.Index == 0 && dest == r.Source && r.Stamp != stamp(f) {
		s.update(ctx, &r, "failed", "The live prompt changed during analysis. Try again.")
		return
	}
	r.SourceStamp = ""
	if dest != r.Source {
		src, err := s.term.Read(ctx, r.Source, 50)
		if err != nil || src.protected() {
			s.update(ctx, &r, "failed", "Source pane changed.")
			return
		}
		r.SourceStamp = stamp(src)
		if r.Job.Index == 0 && r.Stamp != r.SourceStamp {
			s.update(ctx, &r, "failed", "Source prompt changed.")
			return
		}
	}
	r.Job.Destination = &dest
	r.Job.Program = f.Program
	if f.Agent != "" {
		r.Job.Program = f.Agent
	}
	r.Stamp = stamp(f)
	r.Binding = f.Identity
	r.Marker = ""
	detail := previewDetail(f, a)
	if detail == "" {
		s.update(ctx, &r, "failed", "Option not safe to display.")
		return
	}
	if auto || a.Kind == "wait" && r.Job.Index > 0 {
		if s.update(ctx, &r, "running", "Checking destination…") {
			s.dispatch(ctx, r)
		}
		return
	}
	status, detail := r.reviewPrompt(detail)
	s.update(ctx, &r, status, detail)
}

// For a single prompt to the current agent, show the warning up front.
// Commands, permission decisions and handoffs keep their separate checks.
func (r *record) reviewPrompt(detail string) (string, string) {
	a := r.Job.Actions[r.Job.Index]
	if len(r.Job.Actions) == 1 && a.Kind == "send_text" && r.Job.Destination != nil &&
		*r.Job.Destination == r.Source && !a.IncludeOutput && risky(a) {
		return "confirm", "This message may ask the agent to change data. Check the message and recipient before sending."
	}
	return "review", detail
}

func previewDetail(f Frame, a Action) string {
	detail := "Review the exact input before sending."
	switch a.Kind {
	case "select_option":
		label := f.menu()[a.Value]
		if !safeLine(label) {
			return ""
		}
		detail = "Select " + a.Value + " · " + label + " (digit only)"
	case "wait":
		detail = "Wait for new output containing this text."
	case "switch_pane", "switch_window":
		detail = "Switch to the selected tmux destination."
	case "run_command":
		detail = "Run in a separate sh process in this directory and check the exit status."
	case "send_text":
		detail = "Submit this prompt to the foreground agent."
	}
	return detail
}

func (s *Service) dispatch(ctx context.Context, r record) {
	a := r.Job.Actions[r.Job.Index]
	// Reads must remain interruptible. Takeover may cancel this worker
	// while the terminal or process scanner is still responding.
	if r.SourceStamp != "" {
		src, err := s.term.Read(ctx, r.Source, 50)
		if err != nil || src.protected() || stamp(src) != r.SourceStamp {

			s.update(ctx, &r, "failed", "Source changed. No new input sent.")
			return
		}
	}
	f, err := s.term.Read(ctx, *r.Job.Destination, 50)
	if err != nil || !eligible(f, a) || stamp(f) != r.Stamp {

		s.update(ctx, &r, "failed", "Target or prompt changed. No new input sent.")
		return
	}
	keys := r.prepareInput(f, a)
	if a.Kind != "wait" {
		// Commit the revision check and the guarded write together. If a manual
		// input won the race, its cancellation invalidated the revision.
		s.io.Lock()
		if !s.update(ctx, &r, "sending", "Dispatching to tmux…") {
			s.io.Unlock()
			return
		}
		err = s.term.Write(ctx, f, a, keys)
		s.io.Unlock()
	}
	if err != nil {
		s.update(ctx, &r, "unknown", "Delivery unconfirmed. Inspect the pane. Automatic replay is disabled.")
		return
	}
	if a.Kind == "run_command" || a.Kind == "wait" {
		if s.update(ctx, &r, "waiting", "Waiting for terminal output…") {
			s.observe(ctx, r)
		}
		return
	}
	if r.Job.Index+1 == len(r.Job.Actions) {
		s.update(ctx, &r, "delivered", "Delivered to tmux. Check the pane for the result.")
		return
	}
	if r.Job.Actions[r.Job.Index+1].Kind == "wait" {
		r.Job.Index++
		if s.update(ctx, &r, "waiting", "Waiting for a change in the terminal…") {
			s.observe(ctx, r)
		}
		return
	}
	// Delivery isn't success. A following operation always gets a new preview.
	r.Job.Index++
	s.prepare(ctx, r, false)
}

func (r *record) prepareInput(f Frame, a Action) string {
	keys := a.Value
	if a.Kind == "wait" {
		r.WaitBaseline = strings.Count(tail(f.Screen, 10), a.Value)
	} else if next := r.Job.Index + 1; next < len(r.Job.Actions) && r.Job.Actions[next].Kind == "wait" {
		r.WaitBaseline = strings.Count(tail(f.Screen, 10), r.Job.Actions[next].Value)
	}
	if a.Kind == "run_command" {
		// The complete marker never appears in the input echo. Only a line with
		// this unpredictable token and an exit status is a completion receipt.
		// Both the echo and receipt are screened for sensitive prompts. A hex
		// nonce containing "2fa" would look like an authentication request.
		nonce := newID()
		for sensitivePrompt.MatchString(nonce) {
			nonce = newID()
		}
		r.Marker = "SOLO_" + nonce
		keys = "printf '\\nBEGIN_%s\\n' '" + nonce + "' ; sh -c '" + strings.ReplaceAll(a.Value, "'", "'\\''") + "' ; printf '\\nSOLO_%s:%s\\n' '" + nonce + "' \"$?\""
	}
	return keys
}

func receipt(screen, marker string) (int, string, bool) {
	lines := strings.Split(screen, "\n")
	for i := len(lines) - 1; i >= 0; i-- {
		v, ok := strings.CutPrefix(strings.TrimSpace(lines[i]), marker+":")
		if !ok {
			continue
		}
		code, err := strconv.Atoi(v)
		if err != nil || code < 0 || code > 255 {
			continue
		}
		start := i
		for j := i - 1; j >= 0; j-- {
			if strings.TrimSpace(lines[j]) == "BEGIN_"+strings.TrimPrefix(marker, "SOLO_") {
				start = j + 1
				break
			}
		}
		return code, strings.Join(lines[start:i], "\n"), true
	}
	return 0, "", false
}

func (s *Service) observe(ctx context.Context, r record) {
	misses := 0
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	for {
		if ctx.Err() != nil {
			return
		}
		if time.Now().Unix()-r.Updated > 24*60*60 {
			s.update(ctx, &r, "unknown", "Observation expired. Inspect the terminal.")
			return
		}
		dest := *r.Job.Destination
		f, err := s.term.Read(ctx, dest, 100)
		// A shell may return between the two metadata reads. Retry observation
		// only, never a write. A different identity is immediately terminal.
		if err != nil && misses < 2 {
			misses++
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				continue
			}
		}
		if err != nil || f.Identity != r.Binding || f.protected() {
			s.update(ctx, &r, "unknown", "Pane unavailable or sensitive. Check it before continuing.")
			return
		}
		misses = 0
		a := r.Job.Actions[r.Job.Index]
		if a.Kind == "run_command" {
			if code, output, found := receipt(f.Screen, r.Marker); found {
				output = s.handoffOutput(ctx, r, code, output)
				s.advance(ctx, r, code, output)
				return
			}
		} else if a.Kind == "wait" && stamp(f) != r.Stamp && strings.Count(tail(f.Screen, 10), a.Value) > r.WaitBaseline {
			s.advance(ctx, r, 0, "")
			return
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func (s *Service) handoffOutput(ctx context.Context, r record, code int, output string) string { // A verbose test suite can push the start delimiter out of the
	// normal capture. Only expand the local read for an explicit handoff.
	if next := r.Job.Index + 1; output == "" && next < len(r.Job.Actions) && r.Job.Actions[next].IncludeOutput {
		if full, e := s.term.Read(ctx, *r.Job.Destination, 2000); e == nil && full.Identity == r.Binding && !full.protected() {
			if n, more, ok := receipt(full.Screen, r.Marker); ok && n == code {
				output = more
			}
		}
	}
	return output
}

func (s *Service) advance(ctx context.Context, r record, code int, output string) {
	next := r.Job.Index + 1
	if code != 0 && (next >= len(r.Job.Actions) || !r.Job.Actions[next].OnFailure) {
		s.update(ctx, &r, "failed", fmt.Sprintf("Command exited with status %d. Inspect the pane.", code))
		return
	}
	if next == len(r.Job.Actions) || code == 0 && r.Job.Actions[next].OnFailure {
		detail := "Matched expected output."
		if r.Marker != "" {
			detail = "Command completed · exit 0"
		}
		s.update(ctx, &r, "succeeded", detail)
		return
	}
	if r.Job.Actions[next].IncludeOutput {
		clean := strings.Join(strings.Fields(scrub(output, 1400)), " ")
		v := r.Job.Actions[next].Value + " — " + clean
		if clean == "" || !safeLine(v) {
			s.update(ctx, &r, "failed", "No safe text to forward. Review the output manually.")
			return
		}
		r.Job.Actions[next].Value = v
	}
	r.Job.Index = next
	s.prepare(ctx, r, false)
}
