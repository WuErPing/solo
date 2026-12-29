package taskdb

import (
	"encoding/json"
	"errors"

	"github.com/WuErPing/solo/protocol"
)

// ScheduleHeads uses the history_page index to fetch exactly one run per job.
// The scheduler needs that run's worker claim, latest status and total count.
func (db *DB) ScheduleHeads() (map[string]*protocol.StoredSchedule, error) {
	rows, err := db.sql.Query(`SELECT id,record,run_count,(
	  SELECT run FROM history WHERE source='schedule' AND task_id=tasks.id ORDER BY seq DESC LIMIT 1
	) FROM tasks WHERE source='schedule'`)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	items := map[string]*protocol.StoredSchedule{}
	for rows.Next() {
		var id string
		var data, last []byte
		var total int
		if err = rows.Scan(&id, &data, &total, &last); err != nil {
			return nil, err
		}
		var item protocol.StoredSchedule
		if err = json.Unmarshal(data, &item); err != nil {
			return nil, err
		}
		if item.ID != id || total < 0 || (total > 0) != (last != nil) {
			return nil, errors.New("inconsistent schedule run count")
		}
		if total > 0 {
			var run protocol.ScheduleRun
			if err = json.Unmarshal(last, &run); err != nil {
				return nil, err
			}
			if run.ID == "" {
				return nil, errors.New("invalid latest schedule run")
			}
			item.Runs = []protocol.ScheduleRun{run}
			item.ArchivedRuns = total - 1
		}
		items[id] = &item
	}
	return items, rows.Err()
}

func (db *DB) ScheduleRuns(id string) ([]protocol.ScheduleRun, error) {
	rows, err := db.sql.Query("SELECT run FROM history WHERE source='schedule' AND task_id=? ORDER BY seq", id)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	runs := []protocol.ScheduleRun{}
	for rows.Next() {
		var data []byte
		var run protocol.ScheduleRun
		if err = rows.Scan(&data); err != nil {
			return nil, err
		}
		if err = json.Unmarshal(data, &run); err != nil {
			return nil, err
		}
		runs = append(runs, run)
	}
	return runs, rows.Err()
}

// Schedules is the full inspection path. Dispatch only needs ScheduleHeads.
func (db *DB) Schedules() (map[string]*protocol.StoredSchedule, error) {
	items, err := db.ScheduleHeads()
	if err != nil {
		return nil, err
	}
	for _, item := range items {
		runs, err := db.ScheduleRuns(item.ID)
		if err != nil {
			return nil, err
		}
		item.ArchivedRuns -= len(runs) - len(item.Runs)
		item.Runs = runs
	}
	return items, nil
}
