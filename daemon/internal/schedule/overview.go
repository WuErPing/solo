package schedule

import (
	"fmt"
	"strings"

	"github.com/WuErPing/solo/protocol"
)

// Overview adapts existing records in place. There is no second runnable
// copy of a legacy schedule. RPCs and CLI retain their original IDs.
func (s *Store) Overview(templates []protocol.LoopTemplateSummary) ([]protocol.TaskSummary, error) {
	ideas, err := s.Ideas.Apply(protocol.IdeasRequest{Action: "list"})
	rows := make([]protocol.TaskSummary, 0, len(ideas)+len(templates))
	for _, i := range ideas {
		if i.Task == nil && len(i.Runs) == 0 {
			continue
		}
		row := protocol.TaskSummary{Source: "idea", ID: i.ID, Title: i.Title, Status: "canceled"}
		if len(i.Runs) > 0 {
			run := i.Runs[0]
			row.Cwd = run.Cwd
			row.Provider = run.Provider
			row.LastAt = run.StartedAt
			row.LastStatus = run.Status
			row.Summary = run.Summary
		}
		if t := i.Task; t != nil {
			row.Status = t.Status
			row.Provider = t.Plan.Provider
			row.Cwd = t.Plan.Cwd
			row.NextAt = t.NextAt
			row.Detail = t.Reason
			if row.Status == "queued" && row.Detail == "" {
				row.Detail = s.waitingReason("idea:"+i.ID, t.Plan.DependsOn)
			}
			if t.CheckAt != "" {
				row.NextAt = t.CheckAt
			}
			if t.Status == "running" && len(i.Runs) > 0 {
				run := i.Runs[0]
				row.Provider = run.Provider
				row.Activity = s.Activity(t.WorkerID, run.StartedAt)
				row.NextAt = ""
				if len(run.Attempts) > 0 && row.Detail == "" {
					a := run.Attempts[len(run.Attempts)-1]
					row.Detail = fmt.Sprintf("Attempt %d/%d · %s", len(run.Attempts), t.Plan.Attempts, a.Status)
				}
			}
		}
		ideaActions(&row, i, s.Ideas.now())
		if s.Ideas.standby["idea:"+i.ID] != nil {
			row.RunNow, row.RetrySafe = false, false
		}
		rows = append(rows, row)
	}
	rows = s.appendSchedules(rows)
	for _, l := range templates {
		rows = append(rows, protocol.TaskSummary{Source: "loop", ID: l.ID, Title: l.Name, Provider: l.Provider, Cwd: l.Cwd, Status: l.LatestStatus, LastAt: l.LastRunAt, LastStatus: l.LatestStatus, Detail: fmt.Sprintf("%d runs", l.InstanceCount)})
	}
	return rows, err
}

func scheduledOverview(job *protocol.StoredSchedule) protocol.TaskSummary {
	return scheduleRow(job, true)
}

func scheduleRow(job *protocol.StoredSchedule, detail bool) protocol.TaskSummary {
	row := protocol.TaskSummary{Source: "schedule", ID: job.ID, Title: conciseText(job.Prompt, 120), Status: job.Status, Provider: job.Target.ProviderID}
	if row.Status == "active" {
		row.Status = "queued"
	}
	if job.Name != nil && strings.TrimSpace(*job.Name) != "" {
		row.Title = *job.Name
	}
	if job.Target.Type == "agent" {
		row.Provider = "Existing agent"
	}
	if cfg := job.Target.Config; cfg != nil {
		row.Provider = cfg.Provider
		row.Cwd = cfg.Cwd
	}
	if job.Cwd != nil {
		row.Cwd = *job.Cwd
	}
	if job.NextRunAt != nil {
		row.NextAt = *job.NextRunAt
	}
	if job.LastRunAt != nil {
		row.LastAt = *job.LastRunAt
	}
	if n := len(job.Runs); n > 0 {
		last := job.Runs[n-1]
		row.LastStatus = last.Status
		if running(job) {
			row.Status = "running"
			row.NextAt = ""
			row.LastAt = last.StartedAt
		}
		if detail && last.Output != nil {
			row.Summary = conciseText(*last.Output, 280)
		}
		if detail && last.Error != nil {
			row.Summary = conciseText(*last.Error, 280)
		}
	}
	return row
}

func (s *Store) appendSchedules(rows []protocol.TaskSummary) []protocol.TaskSummary {
	runningIDs := map[int]string{}
	s.mu.RLock()
	for _, job := range s.schedules {
		if running(job) {
			runningIDs[len(rows)] = job.Runs[len(job.Runs)-1].WorkerID
		}
		rows = append(rows, scheduledOverview(job))
		scheduleActions(&rows[len(rows)-1], job, s.Ideas.now())
		if b := s.Ideas.standby["schedule:"+job.ID]; b != nil {
			b.decorate(&rows[len(rows)-1])
			rows[len(rows)-1].RunNow, rows[len(rows)-1].RetrySafe = false, false
		}
	}
	s.mu.RUnlock()
	for idx, token := range runningIDs {
		rows[idx].Activity = s.Activity(token, rows[idx].LastAt)
	}
	for i, r := range rows {
		if r.Source == "schedule" && r.Status == "queued" {
			rows[i].Detail = s.waitingReason("schedule:"+r.ID, nil)
		}
	}
	return rows
}
