package taskdb

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
)

type retention struct {
	HistoryPerTask int `json:"historyPerTask"`
	EventLimit     int `json:"eventLimit"`
}

func readPolicy(home string) (retention, error) {
	cfg := retention{EventLimit: 10000}
	data, err := os.ReadFile(filepath.Join(home, "task-storage.json"))
	if errors.Is(err, os.ErrNotExist) {
		return cfg, nil
	}
	if err != nil {
		return cfg, err
	}
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	if !json.Valid(data) || dec.Decode(&cfg) != nil || cfg.HistoryPerTask < 0 || cfg.EventLimit < 1 {
		return cfg, errors.New("task-storage.json requires non-negative historyPerTask and positive eventLimit")
	}
	return cfg, nil
}

// Counts track all admissions independently from the retained history. An
// upsert on completion does not fire the insertion trigger a second time.
const schemaV2 = `
ALTER TABLE tasks ADD COLUMN run_count INTEGER NOT NULL DEFAULT 0;
UPDATE tasks SET run_count=(SELECT count(*) FROM history WHERE history.source='schedule' AND history.task_id=tasks.id)
 WHERE source='schedule';
CREATE TRIGGER count_schedule_runs AFTER INSERT ON history WHEN NEW.source='schedule' BEGIN
 UPDATE tasks SET run_count=run_count+1 WHERE source=NEW.source AND id=NEW.owner;
END;
CREATE TABLE events(
 seq INTEGER PRIMARY KEY AUTOINCREMENT,
 source TEXT NOT NULL,task_id TEXT NOT NULL,run_id TEXT NOT NULL,
 status TEXT NOT NULL,at TEXT NOT NULL
);
PRAGMA user_version=2;
`

func trimHistory(tx *sql.Tx, source, task string, keep int) error {
	// Legacy loops are assigned to their proper templates by the loop store.
	if task == "" {
		return nil
	}
	// Never discard an active, incomplete or unknown state. In particular,
	// several instances of the same loop template can be active at once.
	_, err := tx.Exec(`DELETE FROM history WHERE source=?1 AND task_id=?2 AND seq<=(
	SELECT seq FROM history WHERE source=?1 AND task_id=?2 ORDER BY seq DESC LIMIT 1 OFFSET ?3
	) AND json_extract(CAST(entry AS TEXT),'$.status') IN ('completed','succeeded','failed','stopped','interrupted')`, source, task, keep)
	return err
}

func (p retention) trimEvents(tx *sql.Tx) error {
	_, err := tx.Exec("DELETE FROM events WHERE seq <= (SELECT max(seq) FROM events)-?", p.EventLimit)
	return err
}

func (p retention) apply(tx *sql.Tx) error {
	if err := p.trimEvents(tx); err != nil {
		return err
	}
	if p.HistoryPerTask == 0 {
		return nil
	}
	rows, err := tx.Query("SELECT DISTINCT source,task_id FROM history")
	if err != nil {
		return err
	}
	var keys [][2]string
	for rows.Next() {
		var key [2]string
		if err := rows.Scan(&key[0], &key[1]); err != nil {
			_ = rows.Close()
			return err
		}
		keys = append(keys, key)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for _, key := range keys {
		if err := trimHistory(tx, key[0], key[1], p.HistoryPerTask); err != nil {
			return err
		}
	}
	return nil
}
