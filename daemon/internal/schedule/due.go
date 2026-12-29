package schedule

import (
	"time"

	"github.com/WuErPing/solo/protocol"
)

func limitsReached(s *protocol.StoredSchedule, now time.Time) bool {
	if s.MaxRuns != nil && len(s.Runs) >= *s.MaxRuns {
		return true
	}
	if s.ExpiresAt == nil || *s.ExpiresAt == "" {
		return false
	}
	end, err := time.Parse(time.RFC3339, *s.ExpiresAt)
	return err != nil || !now.Before(end)
}

func (st *Store) DueSchedules(now time.Time) []protocol.StoredSchedule {
	st.mu.RLock()
	defer st.mu.RUnlock()

	var result []protocol.StoredSchedule
	for _, s := range st.schedules {
		if s.Status != "active" || limitsReached(s, now) {
			continue
		}
		if s.NextRunAt == nil || running(s) {
			continue
		}
		nextRun, err := time.Parse(time.RFC3339, *s.NextRunAt)
		if err != nil {
			continue
		}
		if !nextRun.After(now) {
			result = append(result, *scheduleSnapshot(s))
		}
	}
	return result
}

func running(s *protocol.StoredSchedule) bool {
	return len(s.Runs) > 0 && s.Runs[len(s.Runs)-1].Status == "running"
}

// begin migrates older schedules to the same claim-before-execution rule.
// Pointer identity distinguishes edits even within one timestamp second.
func (st *Store) begin(job protocol.StoredSchedule) (bool, error) {
	return st.claimSchedule(job, "", "")
}

func (st *Store) claimSchedule(job protocol.StoredSchedule, token, dir string) (bool, error) {
	st.mu.Lock()
	defer st.mu.Unlock()
	s := st.schedules[job.ID]
	if s == nil || s.Status != "active" || job.NextRunAt == nil || s.NextRunAt != job.NextRunAt || running(s) || limitsReached(s, time.Now()) {
		return false, nil
	}
	now := nowISO()
	run := protocol.ScheduleRun{ID: generateID(), ScheduledFor: *job.NextRunAt, StartedAt: now, Status: "running"}
	if token != "" {
		run.WorkerID, run.WorkerCwd = token, dir
	}
	s.Runs = append(s.Runs, run)
	if err := st.saveLocked(); err != nil {
		s.Runs = s.Runs[:len(s.Runs)-1]
		return false, err
	}
	return true, nil
}
