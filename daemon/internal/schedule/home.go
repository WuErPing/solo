package schedule

import "github.com/WuErPing/solo/protocol"

// HomeRows reads the latest status only. No sorting, action eligibility,
// dependency graph, or run output is needed for the count and alert list.
func (s *Store) HomeRows(templates []protocol.LoopTemplateSummary) ([]protocol.TaskSummary, error) {
	workers := map[int]string{}
	s.Ideas.mu.Lock()
	if err := s.Ideas.loadErr; err != nil {
		s.Ideas.mu.Unlock()
		return nil, err
	}
	var rows []protocol.TaskSummary
	for _, item := range s.Ideas.records {
		if item.Task == nil && len(item.Runs) == 0 {
			continue
		}
		if b := s.Ideas.standby["idea:"+item.ID]; b != nil {
			item = b.visible(item)
		}
		row := protocol.TaskSummary{Source: "idea", ID: item.ID, Title: item.Title, Status: "canceled"}
		if len(item.Runs) > 0 {
			row.LastAt, row.LastStatus = item.Runs[0].StartedAt, item.Runs[0].Status
		}
		if t := item.Task; t != nil {
			row.Status = t.Status
			if t.Status == "running" && len(item.Runs) > 0 {
				workers[len(rows)] = t.WorkerID
			}
		}
		rows = append(rows, row)
	}
	s.Ideas.mu.Unlock()
	s.mu.RLock()
	for _, job := range s.schedules {
		row := scheduleRow(job, false)
		if running(job) {
			workers[len(rows)] = job.Runs[len(job.Runs)-1].WorkerID
		}
		if b := s.Ideas.standby["schedule:"+job.ID]; b != nil {
			b.decorate(&row)
		}
		rows = append(rows, row)
	}
	s.mu.RUnlock()
	for idx, id := range workers {
		rows[idx].Activity = s.Activity(id, rows[idx].LastAt)
	}
	for _, t := range templates {
		rows = append(rows, protocol.TaskSummary{Source: "loop", ID: t.ID, Title: t.Name, Status: t.LatestStatus, LastAt: t.LastRunAt, LastStatus: t.LatestStatus})
	}
	return rows, nil
}
