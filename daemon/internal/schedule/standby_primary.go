package schedule

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/WuErPing/solo/daemon/internal/automation"
	"github.com/WuErPing/solo/protocol"
)

// Hold only this binding across volume operations. The local store is
// locked briefly while constructing a snapshot or committing a report.
func (b *standbyBinding) lockStore() func() {
	if strings.HasPrefix(b.Task, "idea:") {
		b.store.Ideas.mu.Lock()
		return b.store.Ideas.mu.Unlock
	}
	b.store.mu.Lock()
	return b.store.mu.Unlock
}

func (b *standbyBinding) sync(now time.Time) (standbyOffer, error) {
	if !b.gate.TryLock() {
		return standbyOffer{}, errStandbyBusy
	}
	defer b.gate.Unlock()
	var ack string
	for n := 0; ; n++ {
		snap, err := b.syncOne(now, ack)
		if err != nil || b.host != b.Primary {
			return snap, err
		}
		b.current.Store(&snap)
		if ack != "" {
			if err = b.exchange(context.Background(), b.reportSpool(ack), func(_ []byte) ([]byte, error) { return []byte{}, nil }); err != nil {
				slog.Warn("cannot retire acknowledged standby report", "task", b.Task, "error", err)
			}
		}
		if len(snap.Pending) == 0 || n == 16 {
			return snap, nil
		}
		ack = snap.Pending[0]
		if err = b.importPending(ack); err != nil {
			return standbyOffer{}, err
		}
	}
}

// Acknowledge one result only after a successful durable local write. If
// interrupted before acknowledgement, the same run ID is imported idempotently.
func (b *standbyBinding) syncOne(now time.Time, ack string) (standbyOffer, error) {
	var snap standbyOffer
	var blocked error
	err := b.update(func(o *standbyOffer) (bool, error) {
		if b.host != b.Primary {
			snap = *o
			return false, nil
		}
		if ack != "" {
			if len(o.Pending) == 0 || o.Pending[0] != ack {
				return false, errors.New("standby receipt order changed")
			}
			o.Pending = o.Pending[1:]
		}
		o.Hold = b.store.Projects().Mode() != "active"
		if len(o.Pending) > 0 {
			o.Seen = now.UTC()
		} else {
			defer b.lockStore()()
			if o.Outcome != nil {
				if err := b.importResult(*o); err != nil {
					return false, err
				}
				*o = standbyOffer{Through: o.Scheduled, Hold: o.Hold}
			}
			if o.Token == "" {
				if blocked = b.publish(o, now); blocked != nil {
					*o = standbyOffer{Through: o.Through, Hold: true}
				}
			}
		}
		snap = *o
		return true, nil
	})
	if err == nil {
		err = blocked
	}
	return snap, err
}

func (b *standbyBinding) publish(o *standbyOffer, now time.Time) error {
	var req automation.WorkerRequest
	var due string
	if strings.HasPrefix(b.Task, "idea:") {
		var err error
		req, due, err = b.ideaOffer(now)
		if err != nil {
			return err
		}
	} else if s := b.store.schedules[b.id]; s != nil && s.Status == "active" && !running(s) && s.NextRunAt != nil && !limitsReached(s, now) {
		req, due = standbyLegacy(s), *s.NextRunAt
	}
	if due == "" {
		*o = standbyOffer{Through: o.Through}
		return nil
	}
	if err := b.validate(req); err != nil {
		return err
	}
	if _, err := time.Parse(time.RFC3339, due); err != nil {
		return err
	}
	if o.Through != "" && due <= o.Through {
		return errors.New("standby occurrence already processed")
	}
	if o.Due != due || o.Revision == "" {
		o.Revision = uuid.NewString()
	}
	o.Seen, o.Due, o.Request, o.Hosted = now.UTC(), due, req, b.Hosted
	return nil
}

func (b *standbyBinding) stop() error {
	current := b.current.Load()
	if current == nil || current.Token == "" {
		return errors.New("standby task is not running")
	}
	return b.update(func(o *standbyOffer) (bool, error) {
		if o.Token != current.Token || o.Outcome != nil {
			return false, errors.New("standby execution already finished")
		}
		o.Stop = true
		return true, nil
	})
}

// Display shared state without creating an ordinary local worker claim that
// the restart scanner could accidentally resume on the wrong machine.
func (b *standbyBinding) visible(i protocol.Idea) protocol.Idea {
	o := b.current.Load()
	if o == nil || o.Token == "" || i.Task == nil || i.Task.NextAt != o.Due {
		return i
	}
	task := *i.Task
	task.Status, task.Reason = "running", "Running on "+o.Owner
	if o.Stop {
		task.Reason = "Stopping…"
	}
	i.Task = &task
	i.Runs = append([]protocol.IdeaRun{o.ideaRun()}, i.Runs[:min(9, len(i.Runs))]...)
	return i
}
func (o standbyOffer) ideaRun() protocol.IdeaRun {
	return protocol.IdeaRun{ID: o.Token, ScheduledAt: o.Scheduled, StartedAt: stamp(o.Started), Status: "running", Cwd: o.Request.Plan.Cwd, Provider: o.Provider, Model: o.Model, Instructions: conciseText(o.Request.Job.Prompt, 180)}
}

// Import is idempotent across a crash after local persistence but before the
// acknowledgement reaches the shared volume.
func (b *standbyBinding) importResult(o standbyOffer) error {
	if o.Outcome.FinishedAt.IsZero() || !automation.ValidToken(o.Token) || o.Scheduled == "" {
		return errors.New("invalid standby result")
	}
	if o.Request.Legacy {
		return b.importSchedule(o)
	}
	s := b.store.Ideas
	i := s.records[b.id]
	if len(i.Runs) > 0 && i.Runs[0].ID == o.Token {
		return nil
	}
	if i.Task == nil || i.Task.NextAt != o.Due {
		return errors.New("standby result conflicts with local schedule")
	}
	run := o.ideaRun()
	out := o.Outcome
	completeIdeaRun(&run, out.Result)
	run.FinishedAt = stamp(out.FinishedAt)
	run.Attempts, run.Activity = out.Result.Attempts, out.Result.Activity
	run.FailureCode, run.Unsubmitted = standbyFailure(out)
	if out.Interrupted {
		run.Status = "interrupted"
	}
	if out.Result.Stopped {
		run.Status = "stopped"
		run.Error = "Stopped by user"
		run.Summary = run.Error
	}
	if n := len(run.Attempts); n > 0 && run.Attempts[n-1].FinishedAt == "" {
		run.Attempts[n-1].Status, run.Attempts[n-1].FinishedAt = run.Status, run.FinishedAt
	}
	run.Summary = fmt.Sprintf("[%s] %s", o.Owner, run.Summary)
	i.Runs = append([]protocol.IdeaRun{run}, i.Runs[:min(len(i.Runs), 9)]...)
	t := *i.Task
	advance(&t, out.FinishedAt, run.Status)
	i.Task = &t
	return s.putLocked(i, false)
}

func standbyFailure(out *automation.WorkerResult) (string, bool) {
	if out.Result.Stopped {
		return "", false
	}
	if out.Interrupted || out.Result.Interrupted {
		return "RESULT_UNKNOWN", false
	}
	return automation.FailureCode(out.Result), out.Result.Unsubmitted
}

func (b *standbyBinding) importSchedule(o standbyOffer) error {
	st := b.store
	prev := st.schedules[b.id]
	if prev == nil {
		return errors.New("standby schedule removed")
	}
	if n := len(prev.Runs); n > 0 && prev.Runs[n-1].ID == o.Token {
		return nil
	}
	// Store startup may have cleared the next slot because the primary
	// returned after expiry. The signed, previously accepted work still
	// belongs in history, without reactivating the schedule.
	expired := prev.Status == "completed" && prev.NextRunAt == nil &&
		prev.ExpiresAt != nil && prev.CreatedAt == o.Request.Job.CreatedAt &&
		prev.ID == o.Request.Job.ID && !limitsReached(prev, o.Started)
	if !expired && (prev.NextRunAt == nil || *prev.NextRunAt != o.Due) {
		return errors.New("standby legacy result conflicts with local schedule")
	}
	s := scheduleSnapshot(prev)
	out := o.Outcome
	end := stamp(out.FinishedAt)
	run := protocol.ScheduleRun{ID: o.Token, ScheduledFor: o.Scheduled, StartedAt: stamp(o.Started), EndedAt: &end, Status: "succeeded", Output: out.Result.Output, Error: out.Result.Error, Activity: out.Result.Activity}
	run.FailureCode, run.Unsubmitted = standbyFailure(out)
	if run.Error != nil || out.Interrupted || out.Result.Stopped {
		run.Status = "failed"
	}
	s.Runs = append(s.Runs, run)
	s.LastRunAt, s.UpdatedAt = &run.StartedAt, end
	s.NextRunAt = nil
	if expired || limitsReached(s, out.FinishedAt) {
		s.Status = "completed"
	} else if next := NextRunAt(s.Cadence, out.FinishedAt); next != nil {
		s.NextRunAt = new(stamp(*next))
	}
	_, err := st.publishLocked(s)
	return err
}

func (b *standbyBinding) decorate(row *protocol.TaskSummary) {
	if o := b.current.Load(); o != nil && o.Token != "" {
		row.Status, row.LastStatus, row.LastAt, row.NextAt = "running", "running", stamp(o.Started), ""
		row.Detail = "Running on " + o.Owner
	}
}

func (b *standbyBinding) ideaOffer(now time.Time) (automation.WorkerRequest, string, error) {
	var req automation.WorkerRequest
	var due string
	i := b.store.Ideas.records[b.id]
	if i.Task != nil && (i.Task.Status == "queued" || i.Task.Status == "waiting") {
		req, due = standbyIdea(i), i.Task.NextAt
		if due != "" && due <= stamp(now) && !enabled(req.Plan.CatchUp) {
			_, end, err := currentSlot(*i.Task, now)
			if err != nil {
				return req, "", err
			}
			if !withinWindow(now, end) {
				t := *i.Task
				advance(&t, now, "expired")
				i.Task = &t
				if err = b.store.Ideas.putLocked(i, false); err != nil {
					return req, "", err
				}
				due = t.NextAt
			}
		}
	}
	return req, due, nil
}
