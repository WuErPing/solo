package server

import (
	"bufio"
	"context"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"time"
)

// Shared by viewers of a session. Only pane IDs cross the scanner boundary.
// No terminal bytes are forwarded or persisted by the control client.
type controlLease struct {
	panes map[string]time.Time
	ready bool
	retry time.Time
}

func (w *TmuxPaneWatcher) control(session, id string) bool {
	if os.Getenv("SOLO_TMUX_CONTROL") != "1" || session == "" {
		return false
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	now := time.Now()
	for name, lease := range w.controls {
		if !lease.retry.IsZero() && !now.Before(lease.retry) {
			delete(w.controls, name)
		}
	}
	lease := w.controls[session]
	if lease == nil {
		if len(w.controls) >= 4 {
			return false
		}
		lease = &controlLease{panes: make(map[string]time.Time)}
		w.controls[session] = lease
		go w.runControl(session, lease)
	}
	if !lease.retry.IsZero() {
		return false
	}
	lease.panes[id] = now.Add(12 * time.Second)
	return lease.ready
}

func controlOutput(line string) string {
	kind, rest, _ := strings.Cut(line, " ")
	if kind != "%output" && kind != "%extended-output" {
		return ""
	}
	id, _, ok := strings.Cut(rest, " ")
	if !ok || !strings.HasPrefix(id, "%") {
		return ""
	}
	if _, err := strconv.ParseUint(id[1:], 10, 32); err != nil {
		return ""
	}
	return strings.Clone(id)
}

func (w *TmuxPaneWatcher) runControl(session string, lease *controlLease) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan struct{})
	pending := make(map[string]bool)
	go func() {
		defer close(done)
		scanControl(ctx, session, func(id string) {
			w.mu.Lock()
			defer w.mu.Unlock()
			if id == "" {
				lease.ready = true
			} else if _, ok := lease.panes[id]; ok {
				pending[id] = true
			}
		})
	}()
	tick := time.NewTicker(40 * time.Millisecond)
	defer tick.Stop()
	defer func() {
		cancel()
		<-done
		w.mu.Lock()
		defer w.mu.Unlock()
		if lease.retry.IsZero() {
			delete(w.controls, session)
		}
	}()
	for {
		select {
		case <-w.stopCh:
			return
		case <-done:
			w.mu.Lock()
			lease.ready = false
			lease.retry = time.Now().Add(30 * time.Second)
			w.mu.Unlock()
			return
		case now := <-tick.C:
			w.mu.Lock()
			var changed []string
			for id, expiry := range lease.panes {
				if now.After(expiry) {
					delete(lease.panes, id)
				} else if pending[id] {
					changed = append(changed, id)
				}
			}
			clear(pending)
			empty := len(lease.panes) == 0
			w.mu.Unlock()
			if empty {
				return
			}
			if len(changed) > 0 {
				w.notify(changed)
			}
		}
	}
}

func scanControl(ctx context.Context, session string, event func(string)) {
	// -E preserves the user's session environment. Do not resize windows,
	// send keys, install hooks, or replace a user's pipe-pane command.
	// A read-only client still counts as attached for destroy-unattached.
	check, stop := context.WithTimeout(ctx, tmuxCommandTimeout)
	defer stop()
	mode, err := exec.CommandContext(check, "tmux", "show-options", "-Av", "-t", "="+session+":", "destroy-unattached").Output()
	if err != nil || strings.TrimSpace(string(mode)) != "off" {
		return
	}
	cmd := exec.CommandContext(ctx, "tmux", "-C", "attach-session", "-E", "-f", "ignore-size,read-only", "-t", "="+session)
	in, err := cmd.StdinPipe()
	if err != nil {
		return
	}
	defer func() { _ = in.Close() }()
	out, err := cmd.StdoutPipe()
	if err != nil {
		return
	}
	defer func() { _ = out.Close() }()
	if cmd.Start() != nil {
		return
	}
	scanner := bufio.NewScanner(out)
	scanner.Buffer(make([]byte, 8192), 2<<20)
	for scanner.Scan() {
		line := scanner.Text()
		if strings.HasPrefix(line, "%session-changed ") {
			event("")
		} else if id := controlOutput(line); id != "" {
			event(id)
		}
	}
	if scanner.Err() != nil {
		_ = cmd.Process.Kill()
	}
	_ = cmd.Wait()
}
