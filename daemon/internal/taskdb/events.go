package taskdb

import (
	"database/sql"
	"errors"
	"time"

	"github.com/WuErPing/solo/protocol"
)

// Event is a durable invalidation notice. A client reads current state by
// source and task ID. No project paths, prompts or output enter this journal.
type Event struct {
	Seq                               int
	Source, TaskID, RunID, Status, At string
}

// Changes wakes a single observer after commit. Coalesced wakeups are hints;
// observers recover missed changes using Events and their last seen sequence.
func (db *DB) Changes() <-chan struct{} {
	if db == nil {
		return nil
	}
	return db.changes
}

func (db *DB) EventHead() (int, error) {
	var seq int
	if db == nil {
		return 0, errors.New("task events unavailable")
	}
	err := db.sql.QueryRow("SELECT coalesce(max(seq),0) FROM events").Scan(&seq)
	return seq, err
}

// Events returns the next retained page. If the first sequence exceeds
// after+1, the caller must rebuild its snapshot before trusting the deltas.
func (db *DB) Events(after, limit int) ([]Event, error) {
	if db == nil || after < 0 || limit < 0 {
		return nil, errors.New("invalid task event request")
	}
	if limit == 0 {
		limit = 100
	}
	rows, err := db.sql.Query("SELECT seq,source,task_id,run_id,status,at FROM events WHERE seq>? ORDER BY seq LIMIT ?", after, min(500, limit))
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	result := []Event{}
	for rows.Next() {
		var event Event
		if err := rows.Scan(&event.Seq, &event.Source, &event.TaskID, &event.RunID, &event.Status, &event.At); err != nil {
			return nil, err
		}
		result = append(result, event)
	}
	return result, rows.Err()
}

func notice(source, id string, item any) Event {
	e := Event{Source: source, TaskID: id, Status: "deleted", At: time.Now().UTC().Format(time.RFC3339Nano)}
	switch r := item.(type) {
	case protocol.Idea:
		e.Status = "draft"
		if r.Task != nil {
			e.Status = r.Task.Status
		}
		if len(r.Runs) > 0 {
			e.RunID = r.Runs[0].ID
		}
	case *protocol.StoredSchedule:
		e.Status = r.Status
		if n := len(r.Runs); n > 0 {
			e.RunID = r.Runs[n-1].ID
		}
	case *protocol.LoopRecord:
		e.TaskID, e.RunID, e.Status = r.TemplateID, id, r.Status
	}
	return e
}

func deletedNotice(tx *sql.Tx, source, id string) (Event, error) {
	e := notice(source, id, nil)
	if source == "loop" {
		e.RunID = id
		err := tx.QueryRow("SELECT json_extract(CAST(record AS TEXT),'$.templateID') FROM tasks WHERE source='loop' AND id=?", id).Scan(&e.TaskID)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return e, err
		}
	}
	return e, nil
}

func (db *DB) recordEvent(tx *sql.Tx, e Event) error {
	_, err := tx.Exec("INSERT INTO events(source,task_id,run_id,status,at) VALUES(?,?,?,?,?)", e.Source, e.TaskID, e.RunID, e.Status, e.At)
	if err != nil {
		return err
	}
	if e.Status != "deleted" && db.policy.HistoryPerTask > 0 {
		return trimHistory(tx, e.Source, e.TaskID, db.policy.HistoryPerTask)
	}
	return nil
}
