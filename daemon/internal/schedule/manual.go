package schedule

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/WuErPing/solo/daemon/internal/automation"
	"github.com/WuErPing/solo/protocol"
)

var errChanged = errors.New("task changed, already due or unavailable for manual dispatch; refresh and check its schedule")

// Use the stored revision, not a client supplied plan. A manual run has its
// own durable run ID and is admitted by the same executor as a timed slot.
func (st *Store) StartManual(key, expected, runID string, retry bool) error {
	if !automation.ValidToken(runID) || expected == "" || st.Ideas.standby[key] != nil || st.Projects().Mode() != "active" {
		return errChanged
	}
	kind, id, _ := strings.Cut(key, ":")
	switch kind {
	case "idea":
		return st.Ideas.manual(id, expected, runID, retry)
	case "schedule":
		return st.manualSchedule(id, expected, runID, retry)
	}
	return errChanged
}

func ideaActions(row *protocol.TaskSummary, i protocol.Idea, now time.Time) {
	t := i.Task
	row.Revision = strconv.Itoa(i.Version)
	if n := len(i.Runs); n > 0 {
		row.FailureCode = i.Runs[0].FailureCode
	}
	if t == nil {
		return
	}
	row.Manual = t.Manual != nil
	if row.Manual || t.Plan.AgentSession || t.Status == "running" || t.Status == "paused" || t.Status == "waiting" {
		return
	}
	if t.NextAt != "" {
		at, err := time.Parse(time.RFC3339, t.NextAt)
		if err != nil || !at.After(now) {
			return
		}
	}
	row.RunNow = true
	row.RetrySafe = len(i.Runs) > 0 && i.Runs[0].Unsubmitted && i.Runs[0].Status == "failed"
}

func (s *Ideas) manual(id, expected, runID string, retry bool) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	i := s.records[id]
	now := s.now()
	var row protocol.TaskSummary
	ideaActions(&row, i, now)
	if !row.RunNow || expected != row.Revision || retry && !row.RetrySafe {
		return errChanged
	}
	t := *i.Task
	t.Manual = &protocol.ManualStart{ID: runID, At: stamp(now), NextAt: t.NextAt, Status: t.Status, CheckAt: t.CheckAt, Reason: t.Reason}
	t.NextAt, t.Status, t.CheckAt, t.Reason = t.Manual.At, "queued", "", ""
	i.Task = &t
	if err := s.putLocked(i, false); err != nil {
		return err
	}
	s.notify()
	return nil
}

func scheduleActions(row *protocol.TaskSummary, j *protocol.StoredSchedule, now time.Time) {
	if j == nil {
		return
	}
	row.Manual = j.Manual != nil
	var last protocol.ScheduleRun
	if len(j.Runs) > 0 {
		last = j.Runs[len(j.Runs)-1]
		row.FailureCode = last.FailureCode
	}
	if row.Manual || j.Target.Type == "agent" || running(j) || j.Status != "active" || limitsReached(j, now) || j.NextRunAt == nil {
		return
	}
	at, err := time.Parse(time.RFC3339, *j.NextRunAt)
	if err != nil || !at.After(now) {
		return
	}
	summary := toSummary(j)
	b, _ := json.Marshal([]any{summary, last.ID})
	row.Revision = fmt.Sprintf("%x", sha256.Sum256(b))
	row.RunNow = true
	row.RetrySafe = last.Status == "failed" && last.Unsubmitted
}
func (st *Store) manualSchedule(id, expected, runID string, retry bool) error {
	st.mu.Lock()
	defer st.mu.Unlock()
	j := st.schedules[id]
	var row protocol.TaskSummary
	scheduleActions(&row, j, time.Now())
	if !row.RunNow || expected != row.Revision || retry && !row.RetrySafe {
		return errChanged
	}
	job := scheduleSnapshot(j)
	at := nowISO()
	job.Manual = &protocol.ManualStart{ID: runID, At: at, NextAt: *job.NextRunAt}
	job.NextRunAt = &at
	_, err := st.publishLocked(job)
	if err == nil {
		st.Projects().Signal()
	}
	return err
}

func (st *Store) RunStatus(key, runID string) string {
	kind, id, _ := strings.Cut(key, ":")
	switch kind {
	case "idea":
		st.Ideas.mu.Lock()
		i := st.Ideas.records[id]
		st.Ideas.mu.Unlock()
		if i.Task != nil && i.Task.Manual != nil && i.Task.Manual.ID == runID {
			return "running"
		}
		for _, r := range i.Runs {
			if r.ID == runID {
				if r.Status == "completed" {
					return "succeeded"
				}
				return r.Status
			}
		}
	case "schedule":
		st.mu.RLock()
		defer st.mu.RUnlock()
		if j := st.schedules[id]; j != nil {
			if j.Manual != nil && j.Manual.ID == runID {
				if !running(j) && limitsReached(j, time.Now()) {
					return "expired"
				}
				return "running"
			}
			for _, r := range j.Runs {
				if r.ID == runID {
					return r.Status
				}
			}
		}
	}
	if st.db != nil {
		status, err := st.db.RunStatus(kind, id, runID)
		if err != nil {
			return "unknown"
		}
		if status == "completed" {
			return "succeeded"
		}
		return status
	}
	return "unknown"
}

func restoreManual(j *protocol.StoredSchedule) {
	if m := j.Manual; m != nil {
		j.NextRunAt = &m.NextAt
		j.Manual = nil
	}
}
