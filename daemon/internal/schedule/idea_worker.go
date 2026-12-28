package schedule

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/WuErPing/solo/protocol"
)

type QuotaSource func(ctx context.Context, agentSession bool) []protocol.UsageQuotaSnapshot

// Use the tightest applicable window. A different Codex model's independent
// bucket and Kimi's parallel slot count don't describe the default model quota.
func availableProvider(plan protocol.IdeaPlan, usage []protocol.UsageQuotaSnapshot) string {
	if !metered(plan.Provider) {
		return plan.Provider
	}
	best := ""
	most := float64(plan.Reserve)
	for _, snap := range usage {
		if snap.Provider != "kimi" && snap.Provider != "codex" || (plan.Provider != "auto" && plan.Provider != snap.Provider) {
			continue
		}
		remaining := 101.0
		for _, q := range snap.Quotas {
			if q.Name == "parallel" || (snap.Provider == "codex" && q.Name != "codex_primary" && q.Name != "codex_secondary") {
				continue
			}
			if q.UsedPct == nil || *q.UsedPct < 0 || *q.UsedPct > 100 {
				remaining = 0
				break
			}
			remaining = min(remaining, 100-*q.UsedPct)
		}
		if remaining <= 100 && remaining > most {
			best = snap.Provider
			most = remaining
		}
	}
	return best
}

func advance(t *protocol.IdeaTask, now time.Time, status string) {
	t.Status = status
	t.NextAt = ""
	t.CheckAt = ""
	t.Reason = ""
	if t.Plan.Repeat == "once" || t.Plan.Repeat == "now" {
		return
	}
	next, err := nextIdeaStart(t.Plan, now)
	if err != nil {
		t.Status = "failed"
		t.Reason = err.Error()
		return
	}
	t.Status = "queued"
	t.NextAt = stamp(next)
}

// If the host slept through several days, consider only the latest slot.
// In particular, do not discard an open overnight slot on wake.
func currentSlot(t protocol.IdeaTask, now time.Time) (time.Time, time.Time, error) {
	at, err := time.Parse(time.RFC3339, t.NextAt)
	if err != nil {
		return at, time.Time{}, err
	}
	switch t.Plan.Repeat {
	case "now", "once":
	case "interval":
		step := time.Duration(t.Plan.IntervalMinutes) * time.Minute
		if step <= 0 {
			return at, at, fmt.Errorf("invalid task interval")
		}
		if now.After(at) {
			at = at.Add((now.Sub(at) / step) * step)
		}
	case "cron":
		// Only the last hour can contain an open window. Never catch up in bulk.
		cursor := now.Add(-time.Hour)
		for {
			latest, err := nextIdeaStart(t.Plan, cursor)
			if err != nil || latest.After(now) {
				break
			}
			if latest.After(at) {
				at = latest
			}
			cursor = latest
		}
	default:
		cursor := now.Add(-48 * time.Hour)
		for {
			latest, err := nextIdeaStart(t.Plan, cursor)
			if err != nil || latest.After(now) {
				break
			}
			if latest.After(at) {
				at = latest
			}
			cursor = latest
		}
	}
	end, err := ideaEnd(t.Plan, at)
	return at, end, err
}

func due(t *protocol.IdeaTask, now time.Time) bool {
	if t == nil || (t.Status != "queued" && t.Status != "waiting") {
		return false
	}
	at, err := time.Parse(time.RFC3339, t.NextAt)
	check, _ := time.Parse(time.RFC3339, t.CheckAt)
	return err == nil && !at.After(now) && !check.After(now)
}

func (s *Ideas) tick(ctx context.Context, r Runner, source QuotaSource) error {
	s.worker.Lock()
	defer s.worker.Unlock()
	s.mu.Lock()
	saveErr := s.flushPendingLocked()
	s.mu.Unlock()
	if saveErr != nil {
		return saveErr
	}
	list, err := s.Apply(protocol.IdeasRequest{Action: "list"})
	if err != nil {
		return err
	}
	now := s.now()
	list = slices.DeleteFunc(list, func(i protocol.Idea) bool { return !due(i.Task, now) })
	slices.SortStableFunc(list, func(a, b protocol.Idea) int { return strings.Compare(a.Task.NextAt, b.Task.NextAt) })
	var usage []protocol.UsageQuotaSnapshot
	fresh := false
	var interactive bool
	for _, i := range list {
		if ctx.Err() != nil {
			return nil
		}
		at, end, err := currentSlot(*i.Task, s.now())
		if err != nil {
			return err
		}
		// Kimi's interactive and scheduled transports can use different CLIs.
		if s.now().Before(end) && (!fresh || interactive != i.Task.Plan.AgentSession) && metered(i.Task.Plan.Provider) {
			interactive = i.Task.Plan.AgentSession
			usage = source(ctx, interactive)
			fresh = true
		}
		if ctx.Err() != nil {
			return nil
		}
		release, ok := s.projects.Try(i.Task.Plan.Cwd)
		if !ok {
			continue
		}
		job, err := s.claim(i, at, end, availableProvider(i.Task.Plan, usage))
		if err != nil || job == nil {
			release()
			if err != nil {
				return err
			}
			continue
		}
		result := s.execute(ctx, i, *job, end, r, source)
		release()
		if err := s.finish(i.ID, result); err != nil {
			return err
		}
		fresh = false // never reuse a pre-run quota measurement after spending
	}
	return nil
}

// Revalidate the version and window under the lock AFTER the slow quota
// check. Pause, cancel and edits from another device win until this commit.
func (s *Ideas) claim(i protocol.Idea, at, end time.Time, provider string) (*protocol.StoredSchedule, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.now()
	current := s.records[i.ID]
	if current.Task != i.Task || i.Version != current.Version || !due(i.Task, now) || now.Before(at) {
		return nil, nil
	}
	t := *i.Task
	i.Task = &t
	t.NextAt = stamp(at)
	if !now.Before(end) {
		advance(&t, now, "expired")
		t.Reason = "Missed the start window"
		return nil, s.putLocked(i, false)
	}
	if provider == "" {
		t.Status = "waiting"
		t.Reason = fmt.Sprintf("No available CLI with reported quota above %d%%", t.Plan.Reserve)
		check := now.Add(5 * time.Minute)
		if check.After(end) {
			check = end
		}
		t.CheckAt = stamp(check)
		// Refreshing quota for the same slot must not invalidate an open
		// editor. Edits merge into the current task under the same lock.
		if t.NextAt == current.Task.NextAt {
			return nil, s.storeLocked(i, false)
		}
		return nil, s.putLocked(i, false)
	}
	t.Status = "running"
	t.Reason = ""
	t.CheckAt = ""
	run := protocol.IdeaRun{
		ScheduledAt: t.NextAt, StartedAt: stamp(now), Provider: provider, Status: "running",
		Cwd: t.Plan.Cwd, Instructions: conciseText(i.Prompt, 180),
	}
	i.Runs = append([]protocol.IdeaRun{run}, i.Runs[:min(len(i.Runs), 9)]...)
	if err := s.putLocked(i, false); err != nil {
		return nil, err
	}
	return &protocol.StoredSchedule{ID: "idea-" + i.ID, Name: &i.Title, Prompt: i.Prompt, Cwd: &t.Plan.Cwd,
		Target: protocol.ScheduleTarget{Type: "provider", ProviderID: provider}}, nil
}

func boundedText(v *string) string {
	if v == nil {
		return ""
	}
	text := []rune(*v)
	if len(text) > 4000 {
		return string(text[:4000]) + "…"
	}
	return *v
}

func (s *Ideas) finish(id string, result RunResult) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.now()
	i := s.records[id]
	t := *i.Task
	i.Task = &t
	i.Runs = slices.Clone(i.Runs)
	run := &i.Runs[0]
	completeIdeaRun(run, result)
	if s.stopRequested || result.Stopped {
		run.Status = "stopped"
		run.Error = "Stopped by user. Check the project for partial changes."
		run.Summary = run.Error
	}
	s.cancel = nil
	s.stopRequested = false
	run.FinishedAt = stamp(now)
	advance(&t, now, run.Status)
	s.pending = &i
	return s.flushPendingLocked()
}

func (s *Ideas) flushPendingLocked() error {
	if s.pending == nil {
		return nil
	}
	if err := s.putLocked(*s.pending, false); err != nil {
		return err
	}
	s.pending = nil
	return nil
}
