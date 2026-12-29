package schedule

import (
	"fmt"
	"time"

	"github.com/WuErPing/solo/daemon/internal/automation"
	"github.com/WuErPing/solo/protocol"
)

type RunResult = automation.RunResult

func (st *Store) RecordRun(scheduleID string, result RunResult) (*protocol.StoredSchedule, error) {
	return st.recordRun(scheduleID, nil, result)
}

func (st *Store) recordRun(scheduleID string, slot *string, result RunResult) (*protocol.StoredSchedule, error) {
	return st.completeRun(scheduleID, slot, result, time.Now().UTC())
}

func (st *Store) completeRun(scheduleID string, slot *string, result RunResult, now time.Time) (*protocol.StoredSchedule, error) {
	st.mu.Lock()
	defer st.mu.Unlock()

	s, ok := st.schedules[scheduleID]
	if !ok {
		return nil, fmt.Errorf("schedule not found")
	}

	before := scheduleSnapshot(s)
	nowStr := now.Format(time.RFC3339)

	status := "succeeded"
	if result.Error != nil || result.Interrupted || result.Stopped {
		status = "failed"
	}

	scheduledFor := nowStr
	if slot == nil {
		slot = s.NextRunAt
	}
	if slot != nil && *slot != "" {
		scheduledFor = *slot
	}

	run := protocol.ScheduleRun{
		Activity:    result.Activity,
		FailureCode: automation.FailureCode(result), Unsubmitted: result.Unsubmitted,
		ID:           generateID(),
		ScheduledFor: scheduledFor,
		StartedAt:    nowStr,
		EndedAt:      &nowStr,
		Status:       status,
		AgentID:      result.AgentID,
		Output:       result.Output,
		Error:        result.Error,
	}

	if running(s) {
		n := len(s.Runs) - 1
		run.ID = s.Runs[n].ID
		run.StartedAt = s.Runs[n].StartedAt
		s.Runs[n] = run
	} else {
		s.Runs = append(s.Runs, run)
	}
	s.LastRunAt = &run.StartedAt
	s.UpdatedAt = nowStr

	// A plan edited while running already has its own next slot.
	if s.Manual != nil {
		restoreManual(s)
		if limitsReached(s, now) {
			s.Status = "completed"
			s.NextRunAt = nil
		}
	} else if slot == s.NextRunAt {
		next := NextRunAt(s.Cadence, now)
		if next != nil {
			nextStr := next.Format(time.RFC3339)
			s.NextRunAt = &nextStr
		} else {
			s.NextRunAt = nil
		}

		if limitsReached(s, now) {
			s.Status = "completed"
		}
	}
	saved, err := st.saveSnapshotLocked(s)
	if err != nil {
		st.schedules[scheduleID] = before
	}
	return saved, err
}
