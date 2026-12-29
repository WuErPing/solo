package schedule

import (
	"context"
	"fmt"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/WuErPing/solo/daemon/internal/automation"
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
	t.WorkerID = ""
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

// latestSlot finds the last occurrence at or before now without enumerating
// every missed minute. The persisted first slot is always a lower bound.
func latestSlot(first, now time.Time, next func(time.Time) (time.Time, error)) time.Time {
	lo, hi := first, now
	for lo.Before(hi) {
		mid := lo.Add(hi.Sub(lo) / 2)
		at, err := next(mid)
		if err != nil || at.After(now) {
			hi = mid
		} else {
			lo = at
		}
		if hi.Sub(lo) < time.Minute {
			at, err = next(lo)
			if err == nil && !at.After(now) {
				return at
			}
			break
		}
	}
	return lo
}

func withinWindow(now, end time.Time) bool { return end.IsZero() || now.Before(end) }

func currentSlot(t protocol.IdeaTask, now time.Time) (time.Time, time.Time, error) {
	at, err := time.Parse(time.RFC3339, t.NextAt)
	if err != nil {
		return at, time.Time{}, err
	}
	p := t.Plan
	switch p.Repeat {
	case "now", "once":
		if enabled(p.CatchUp) {
			return at, time.Time{}, nil
		}
	case "interval":
		step := time.Duration(p.IntervalMinutes) * time.Minute
		if step <= 0 {
			return at, at, fmt.Errorf("invalid task interval")
		}
		if now.After(at) {
			at = at.Add((now.Sub(at) / step) * step)
		}
	default:
		next := func(after time.Time) (time.Time, error) { return nextIdeaStart(p, after) }
		if first, err := next(at); err == nil && !first.After(now) {
			at = latestSlot(first, now, next)
		}
	}
	if enabled(p.CatchUp) {
		end, err := nextIdeaStart(p, at)
		return at, end, err
	}
	end, err := ideaEnd(p, at)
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

// The executor owns a single admission loop. Workers retain the project lock
// and publish their own result, then wake the loop to fill the freed slot.
func (s *Ideas) dispatch(ctx context.Context, r Runner, source QuotaSource, launch func(func() error)) error {
	s.resumeWorkers(ctx, launch)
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
	slices.SortStableFunc(list, func(a, b protocol.Idea) int {
		pa, pb := s.projects.Priority("idea:"+a.ID, a.Task.Plan.Priority), s.projects.Priority("idea:"+b.ID, b.Task.Plan.Priority)
		if pa != pb {
			return pb - pa
		}
		return strings.Compare(a.Task.NextAt, b.Task.NextAt)
	})
	var usage []protocol.UsageQuotaSnapshot
	fresh := false
	var interactive bool
	for _, i := range list {
		if s.standby["idea:"+i.ID] != nil {
			continue
		}
		if ctx.Err() != nil {
			return nil
		}
		at, end, err := currentSlot(*i.Task, s.now())
		if err != nil {
			return err
		}
		key := "idea:" + i.ID
		if withinWindow(s.now(), end) && !s.projects.Ready(key, i.Task.Plan.DependsOn) {
			continue
		}
		// Kimi's interactive and scheduled transports can use different CLIs.
		if withinWindow(s.now(), end) && (!fresh || interactive != i.Task.Plan.AgentSession) && metered(i.Task.Plan.Provider) {
			interactive = i.Task.Plan.AgentSession
			usage = source(ctx, interactive)
			fresh = true
		}
		if ctx.Err() != nil {
			return nil
		}
		provider := availableProvider(i.Task.Plan, usage)
		release, ok := s.reserveIdea(key, i.Task.Plan, provider, end)
		if !ok {
			continue
		}
		job, err := s.claim(i, at, end, provider)
		if err != nil || job == nil {
			release()
			if err != nil {
				return err
			}
			continue
		}

		launch(func() error {
			defer s.notify()
			defer release()
			if enabled(i.Task.Plan.KeepRunning) {
				return s.startWorker(ctx, i.ID, *job, end)
			}
			result := s.execute(ctx, i, *job, end, r, source)
			return s.finish(i.ID, result)
		})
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
	if !withinWindow(now, end) {
		if enabled(t.Plan.CatchUp) {
			// The quota check spanned the next start. Re-evaluate the new
			// slot instead of advancing past it or spending on yesterday.
			s.notify()
			return nil, nil
		}
		advance(&t, now, "expired")
		t.Reason = "Missed the start window"
		return nil, s.putLocked(i, false)
	}
	if provider == "" {
		t.Status = "waiting"
		t.Reason = fmt.Sprintf("No available CLI with reported quota above %d%%", t.Plan.Reserve)
		check := now.Add(5 * time.Minute)
		if !end.IsZero() && check.After(end) {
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
	if enabled(t.Plan.KeepRunning) {
		t.WorkerID = uuid.NewString()
	}
	t.Reason = ""
	t.CheckAt = ""
	run := protocol.IdeaRun{
		ID:          uuid.NewString(),
		ScheduledAt: t.NextAt, StartedAt: stamp(now), Provider: provider, Status: "running",
		Cwd: t.Plan.Cwd, Instructions: conciseText(i.Prompt, 180),
	}
	i.Runs = append([]protocol.IdeaRun{run}, i.Runs[:min(len(i.Runs), 9)]...)
	job := &protocol.StoredSchedule{ID: "idea-" + i.ID, Name: &i.Title, Prompt: i.Prompt, Cwd: &t.Plan.Cwd,
		Target: protocol.ScheduleTarget{Type: "provider", ProviderID: provider}}
	if t.WorkerID != "" && s.path != "" {
		req, err := ideaRequest(i, *job, end)
		if err != nil {
			return nil, err
		}
		if err = automation.StageWorker(filepath.Dir(s.path), req); err != nil {
			return nil, err
		}
	}
	if err := s.putLocked(i, false); err != nil {
		if s.path != "" && t.WorkerID != "" {
			s.cleanupWorker(t.WorkerID)
		}
		return nil, err
	}
	s.active[i.ID] = &ideaExecution{}
	return job, nil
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
	return s.finishAt(id, result, s.now(), false)
}

func (s *Ideas) finishAt(id string, result RunResult, finished time.Time, interrupted bool) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	execution := s.active[id]
	if execution == nil || execution.pending != nil {
		return fmt.Errorf("idea %s has no unfinished run", id)
	}
	i := s.records[id]
	t := *i.Task
	i.Task = &t
	i.Runs = slices.Clone(i.Runs)
	run := &i.Runs[0]
	if result.Attempts != nil {
		run.Attempts = result.Attempts
	}
	run.Activity = result.Activity
	completeIdeaRun(run, result)
	if interrupted {
		run.Status = "interrupted"
	}
	if execution.stopRequested || result.Stopped {
		run.Status = "stopped"
		run.Error = "Stopped by user. Check the project for partial changes."
		run.Summary = run.Error
	}
	execution.cancel = nil
	run.FinishedAt = stamp(finished)
	if n := len(run.Attempts); n > 0 && run.Attempts[n-1].FinishedAt == "" {
		run.Attempts = slices.Clone(run.Attempts)
		run.Attempts[n-1].Status = run.Status
		run.Attempts[n-1].FinishedAt = run.FinishedAt
	}
	advance(&t, finished, run.Status)
	execution.pending = &i
	return s.flushPendingLocked()
}

func (s *Ideas) flushPendingLocked() error {
	for id, execution := range s.active {
		if execution.pending == nil {
			continue
		}
		token := s.records[id].Task.WorkerID
		if err := s.putLocked(*execution.pending, false); err != nil {
			return err
		}
		delete(s.active, id)
		if token != "" {
			s.cleanupWorker(token)
		}
	}
	return nil
}

// Re-check all dependencies after the quota request. Expiry and quota-only
// updates need no worker slot and must not block anyone else in the queue.
func (s *Ideas) reserveIdea(key string, plan protocol.IdeaPlan, provider string, end time.Time) (func(), bool) {
	if !withinWindow(s.now(), end) || provider == "" {
		s.projects.Forget(key)
		return func() {}, true
	}
	if !s.projects.Ready(key, plan.DependsOn) {
		return nil, false
	}
	return s.projects.Admit(key, plan.Cwd, []string{provider}, plan.Priority)
}
