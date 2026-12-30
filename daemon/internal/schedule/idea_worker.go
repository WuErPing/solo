package schedule

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"slices"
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
	for _, name := range []string{"kimi", "codex"} {
		if plan.Provider != "auto" && plan.Provider != name {
			continue
		}
		var d quotaDecision
		if n := d.remaining(name, usage, plan.Reserve, automation.QuotaHold{}, time.Now()); n > most {
			most, best = n, name
		}
	}
	return best
}

func advance(t *protocol.IdeaTask, now time.Time, status string) {
	t.WorkerID = ""
	if manual := t.Manual; manual != nil {
		t.Manual = nil
		t.Status, t.NextAt, t.CheckAt, t.Reason = manual.Status, manual.NextAt, manual.CheckAt, manual.Reason
		if t.NextAt == "" {
			t.Status = status
		}
		return
	}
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
	if t.Manual != nil {
		return at, time.Time{}, nil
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

// A released estimate can unblock a task before its fallback timer.
// Holds are host-local. After restart the persisted check remains authoritative.
func (s *Ideas) dueLocked(i protocol.Idea, now time.Time) bool {
	if due(i.Task, now) {
		return true
	}
	if i.Task == nil || i.Task.Status != "waiting" {
		return false
	}
	for _, h := range s.waitHolds[i.ID] {
		if s.projects.HoldChanged(h) {
			return true
		}
	}
	return false
}

// Revalidate the version and window under the lock AFTER the slow quota
// check. Pause, cancel and edits from another device win until this commit.
func (s *Ideas) claim(i protocol.Idea, at, end time.Time, provider string) (*protocol.StoredSchedule, error) {
	return s.claimDecision(i, at, end, quotaDecision{provider: provider})
}

func (s *Ideas) claimDecision(i protocol.Idea, at, end time.Time, decision quotaDecision) (*protocol.StoredSchedule, error) {
	provider := decision.provider
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.now()
	current := s.records[i.ID]
	if current.Task != i.Task || i.Version != current.Version || !s.dueLocked(i, now) || now.Before(at) {
		return nil, nil
	}
	delete(s.waitHolds, i.ID)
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
		t.Reason = decision.reason
		check := decision.check
		if !check.After(now) {
			check = now.Add(5 * time.Minute)
		}
		if len(decision.pending) > 0 {
			if s.waitHolds == nil {
				s.waitHolds = make(map[string][]automation.QuotaHold)
			}
			s.waitHolds[i.ID] = decision.pending
		}
		if !end.IsZero() && check.After(end) {
			check = end
		}
		t.CheckAt = stamp(check)
		// Refreshing quota for the same slot must not invalidate an open
		// editor. Edits merge into the current task under the same lock.
		var err error
		if t.NextAt == current.Task.NextAt {
			err = s.storeLocked(i, false)
		} else {
			err = s.putLocked(i, false)
		}
		if err == nil {
			s.notify()
		} // Re-arm the dispatch timer for the new CheckAt.
		return nil, err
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
	if t.Manual != nil {
		run.ID = t.Manual.ID
	}
	run.Model = s.selectedPlan("idea:"+i.ID, t.Plan, provider).Model
	i.Runs = append([]protocol.IdeaRun{run}, i.Runs[:min(len(i.Runs), 9)]...)
	job := &protocol.StoredSchedule{ID: "idea-" + i.ID, Name: &i.Title, Prompt: i.Prompt, Cwd: &t.Plan.Cwd,
		Target: protocol.ScheduleTarget{Type: "provider", ProviderID: provider}}
	if t.WorkerID != "" && s.path != "" {
		req, err := ideaRequest(i, *job, end)
		if err != nil {
			return nil, err
		}
		s.projects.BindVerification(&req, run.ID)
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
	if run.Error != "" && result.Error == nil {
		result.Error = &run.Error
	}
	run.Unsubmitted = result.Unsubmitted
	run.FailureCode = automation.FailureCode(result)
	if interrupted || result.Interrupted {
		run.Status = "interrupted"
		run.FailureCode = "RESULT_UNKNOWN"
		run.Unsubmitted = false
	}
	if execution.stopRequested || result.Stopped {
		run.Status = "stopped"
		run.FailureCode = ""
		run.Unsubmitted = false
		result.Stopped = true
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
	started, _ := time.Parse(time.RFC3339, run.StartedAt)
	s.projects.Observe(run.Provider, result, started)
	advance(&t, finished, run.Status)
	execution.pending = &i
	return s.flushPendingLocked()
}

func (s *Ideas) flushPendingLocked() error {
	var failures error
	for id, execution := range s.active {
		if execution.pending == nil {
			continue
		}
		token := s.records[id].Task.WorkerID
		if err := s.putLocked(*execution.pending, false); err != nil {
			failures = errors.Join(failures, err)
			continue
		}
		delete(s.active, id)
		if token != "" {
			s.cleanupWorker(token)
		}
	}
	return failures
}

// Re-check all dependencies after the quota request. Expiry and quota-only
// updates need no worker slot and must not block anyone else in the queue.
func (s *Ideas) reserveIdea(key string, plan protocol.IdeaPlan, decision quotaDecision, end time.Time) (func(), func(), bool) {
	provider := decision.provider
	if !withinWindow(s.now(), end) || provider == "" {
		s.projects.Forget(key)
		return func() {}, func() {}, true
	}
	if !s.projects.Ready(key, plan.DependsOn) {
		return nil, nil, false
	}
	release, refund, ok := s.projects.ReserveChecked(key, plan.Cwd, []string{provider}, plan.Priority, decision.hold)
	if !ok && decision.hold != (automation.QuotaHold{}) && s.projects.HoldChanged(decision.hold) {
		s.notify()
	}
	return release, refund, ok
}
