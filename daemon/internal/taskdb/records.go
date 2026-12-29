package taskdb

import (
	"database/sql"
	"encoding/json"
	"errors"
	"path/filepath"

	"github.com/google/uuid"

	"github.com/WuErPing/solo/protocol"
)

func write(tx *sql.Tx, id string, item any, importing bool) error {
	switch r := item.(type) {
	case protocol.Idea:
		if id == "" || r.ID != id || r.Version < 1 || r.Runs == nil || (r.Task != nil && r.Task.Status == "running" && len(r.Runs) == 0) {
			return errors.New("invalid idea record")
		}
		return writeIdea(tx, r, importing)
	case *protocol.StoredSchedule:
		if id == "" || r == nil || r.ID != id {
			return errors.New("invalid schedule record")
		}
		return writeSchedule(tx, *r, importing)
	case *protocol.LoopRecord:
		if id == "" || filepath.Base(id) != id || r == nil || r.ID != id {
			return errors.New("invalid loop record")
		}
		if err := putRecord(tx, "loop", id, r); err != nil {
			return err
		}
		return putRun(tx, id, Entry{Source: "loop", TaskID: r.TemplateID, ID: id, Status: r.Status,
			StartedAt: r.StartedAt, FinishedAt: value(r.CompletedAt), Activity: r.Activity}, nil, importing)
	default:
		return errors.New("unsupported task type")
	}
}

func writeIdea(tx *sql.Tx, r protocol.Idea, importing bool) error {
	if importing {
		for i := range r.Runs {
			if r.Runs[i].ID == "" {
				r.Runs[i].ID = uuid.NewString()
			}
		}
	}
	if err := putRecord(tx, "idea", r.ID, r); err != nil {
		return err
	}
	runs := r.Runs
	if !importing && len(runs) > 0 {
		runs = runs[:1]
	}
	// Ideas keep a small newest-first cache. Evicting from it must not
	// remove older rows from history.
	for i := len(runs) - 1; i >= 0; i-- {
		run := runs[i]
		entry := Entry{Source: "idea", TaskID: r.ID, ID: run.ID, Status: run.Status, StartedAt: run.StartedAt, FinishedAt: run.FinishedAt,
			Summary: run.Summary, Activity: run.Activity}
		if err := putRun(tx, r.ID, entry, nil, importing); err != nil {
			return err
		}
	}
	return nil
}

func writeSchedule(tx *sql.Tx, s protocol.StoredSchedule, importing bool) error {
	runs := s.Runs
	s.Runs = []protocol.ScheduleRun{}
	if err := putRecord(tx, "schedule", s.ID, s); err != nil {
		return err
	}
	if !importing && len(runs) > 0 {
		runs = runs[len(runs)-1:]
	}
	for _, run := range runs {
		if importing && run.ID == "" {
			run.ID = uuid.NewString()
		}
		data, err := json.Marshal(run)
		if err != nil {
			return err
		}
		entry := Entry{Source: "schedule", TaskID: s.ID, ID: run.ID, Status: run.Status, StartedAt: run.StartedAt, FinishedAt: value(run.EndedAt),
			Summary: value(run.Output), Activity: run.Activity}
		if run.Error != nil {
			entry.Summary = *run.Error
		}
		if err := putRun(tx, s.ID, entry, data, importing); err != nil {
			return err
		}
	}
	return nil
}

func value(s *string) string {
	if s != nil {
		return *s
	}
	return ""
}
