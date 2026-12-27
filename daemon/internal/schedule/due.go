package schedule

import (
	"time"

	"github.com/WuErPing/solo/protocol"
)

func (st *Store) DueSchedules(now time.Time) []protocol.StoredSchedule {
	st.mu.RLock()
	defer st.mu.RUnlock()

	var result []protocol.StoredSchedule
	for _, s := range st.schedules {
		if s.Status != "active" {
			continue
		}
		if s.NextRunAt == nil {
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

// stillDue is the admission point for one job in the serial executor. Every
// update, resume and completed run replaces the slot pointer, even if two
// timestamps happen to round to the same second.
func (st *Store) stillDue(job protocol.StoredSchedule) bool {
	st.mu.RLock()
	defer st.mu.RUnlock()
	current := st.schedules[job.ID]
	return current != nil && current.Status == "active" && job.NextRunAt != nil && current.NextRunAt == job.NextRunAt
}
