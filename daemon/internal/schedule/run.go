package schedule

import (
	"fmt"
	"time"

	"github.com/WuErPing/solo/protocol"
)

type RunResult struct {
	Stopped bool
	AgentID *string
	Output  *string
	Error   *string
}

func (st *Store) RecordRun(scheduleID string, result RunResult) (*protocol.StoredSchedule, error) {
	return st.recordRun(scheduleID, nil, result)
}

func (st *Store) recordRun(scheduleID string, slot *string, result RunResult) (*protocol.StoredSchedule, error) {
	st.mu.Lock()
	defer st.mu.Unlock()

	s, ok := st.schedules[scheduleID]
	if !ok {
		return nil, fmt.Errorf("schedule not found")
	}

	now := time.Now().UTC()
	nowStr := now.Format(time.RFC3339)

	status := "succeeded"
	if result.Error != nil {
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
	if slot == s.NextRunAt {
		next := NextRunAt(s.Cadence, now)
		if next != nil {
			nextStr := next.Format(time.RFC3339)
			s.NextRunAt = &nextStr
		} else {
			s.NextRunAt = nil
		}

		if s.MaxRuns != nil && len(s.Runs) >= *s.MaxRuns {
			s.Status = "completed"
		}
	}
	return st.saveSnapshotLocked(s)
}
