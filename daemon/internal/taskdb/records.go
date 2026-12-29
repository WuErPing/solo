package taskdb

import (
	"database/sql"
	"encoding/json"
	"errors"
	"path/filepath"

	"github.com/google/uuid"

	"github.com/WuErPing/solo/protocol"
)

func validateIdea(id string, r protocol.Idea) error {
	if id == "" || r.ID != id || r.Version < 1 || r.Runs == nil || (r.Task != nil && r.Task.Status == "running" && len(r.Runs) == 0) {
		return errors.New("invalid idea record")
	}
	return nil
}

func validateLoop(id string, r *protocol.LoopRecord) error {
	if id == "" || filepath.Base(id) != id || r == nil || r.ID != id {
		return errors.New("invalid loop record")
	}
	return nil
}

func write(tx *sql.Tx, id string, item any, importing bool) error {
	switch r := item.(type) {
	case protocol.Idea:
		if err := validateIdea(id, r); err != nil {
			return err
		}
		return writeIdea(tx, r, importing)
	case *protocol.StoredSchedule:
		if id == "" || r == nil || r.ID != id {
			return errors.New("invalid schedule record")
		}
		return writeSchedule(tx, *r, importing)
	case *protocol.LoopRecord:
		if err := validateLoop(id, r); err != nil {
			return err
		}
		return writeLoop(tx, r, importing)
	default:
		return errors.New("unsupported task type")
	}
}

func writeLoop(tx *sql.Tx, r *protocol.LoopRecord, importing bool) error {
	// A loop instance is independently editable after its history row has
	// expired. Re-inserting that row would evict a more recent occurrence.
	var pruned bool
	if !importing && r.Status != "running" {
		err := tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM tasks WHERE source='loop' AND id=?1)
			AND NOT EXISTS(SELECT 1 FROM history WHERE source='loop' AND owner=?1)`, r.ID).Scan(&pruned)
		if err != nil {
			return err
		}
	}
	if err := putRecord(tx, "loop", r.ID, r); err != nil || pruned {
		return err
	}
	return putRun(tx, r.ID, Entry{Source: "loop", TaskID: r.TemplateID, ID: r.ID, Status: r.Status,
		StartedAt: r.StartedAt, FinishedAt: value(r.CompletedAt), Activity: r.Activity, FailureCode: r.FailureCode}, nil, importing)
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
			Summary: run.Summary, Activity: run.Activity, FailureCode: run.FailureCode}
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
			Summary: value(run.Output), Activity: run.Activity, FailureCode: run.FailureCode}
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
