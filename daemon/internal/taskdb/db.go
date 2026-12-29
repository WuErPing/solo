// Package taskdb stores the host's runnable state and execution history in one
// SQLite database. Only the scheduler writes this database. Detached workers
// publish their results via their private run directories.
package taskdb

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/url"
	"os"
	"path/filepath"

	"github.com/ncruces/go-sqlite3/driver"

	"github.com/WuErPing/solo/protocol"
)

type DB struct {
	sql     *sql.DB
	release func()
	policy  retention
	changes chan struct{}
}

type Entry = protocol.TaskHistoryEntry

func Open(home string) (*DB, error) {
	if home == "" {
		return nil, errors.New("missing task database directory")
	}
	if err := os.MkdirAll(home, 0700); err != nil {
		return nil, err
	}
	policy, err := readPolicy(home)
	if err != nil {
		return nil, err
	}
	release, err := ownerLock(home, false)
	if err != nil {
		return nil, err
	}
	db, err := connect(filepath.Join(home, "tasks.db"), "rwc")
	if err != nil {
		release()
		return nil, err
	}
	db.policy = policy
	db.release = release
	if err = db.migrate(home); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("task database migration: %w", err)
	}
	return db, nil
}

func connect(path, mode string) (*DB, error) {
	path, err := filepath.Abs(path)
	if err != nil {
		return nil, err
	}
	if mode == "rwc" {
		file, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0600)
		if err != nil {
			return nil, err
		}
		if err = file.Close(); err != nil {
			return nil, err
		}
	}
	uri := url.URL{Scheme: "file", Path: filepath.ToSlash(path), RawQuery: "mode=" + mode + "&_pragma=busy_timeout(5000)&_pragma=foreign_keys(1)&_pragma=synchronous(FULL)"}
	conn, err := driver.Open(uri.String())
	if err != nil {
		return nil, err
	}
	conn.SetMaxOpenConns(1)
	return &DB{sql: conn, changes: make(chan struct{}, 1)}, nil
}

func (db *DB) Close() error {
	err := db.sql.Close()
	if db.release != nil {
		db.release()
	}
	return err
}

// History pages by immutable insertion sequence. A running record keeps its
// cursor through completion, even if other runs are inserted in between.
func (db *DB) History(source, id string, before, limit int) ([]Entry, error) {
	if db == nil {
		return nil, errors.New("task history unavailable")
	}
	if (source != "idea" && source != "schedule" && source != "loop") || id == "" || before < 0 || limit < 0 {
		return nil, errors.New("invalid task history request")
	}
	if before == 0 {
		before = math.MaxInt
	}
	if limit == 0 {
		limit = 25
	}
	rows, err := db.sql.Query(`SELECT seq,entry FROM history
		WHERE source=? AND task_id=? AND seq<? ORDER BY seq DESC LIMIT ?`, source, id, before, min(limit, 100))
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	items := []Entry{}
	for rows.Next() {
		var entry Entry
		var data []byte
		var seq int
		if err = rows.Scan(&seq, &data); err != nil {
			return nil, err
		}
		if err = json.Unmarshal(data, &entry); err != nil {
			return nil, err
		}
		entry.Seq = seq
		items = append(items, entry)
	}
	return items, rows.Err()
}

func read[T any](db *DB, source string) (map[string]T, error) {
	rows, err := db.sql.Query("SELECT id,record FROM tasks WHERE source=?", source)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	items := map[string]T{}
	for rows.Next() {
		var id string
		var data []byte
		var item T
		if err = rows.Scan(&id, &data); err != nil {
			return nil, err
		}
		if err = json.Unmarshal(data, &item); err != nil {
			return nil, err
		}
		items[id] = item
	}
	return items, rows.Err()
}

func (db *DB) Ideas() (map[string]protocol.Idea, error) {
	return read[protocol.Idea](db, "idea")
}

func (db *DB) Loops() (map[string]*protocol.LoopRecord, error) {
	return read[*protocol.LoopRecord](db, "loop")
}

func (db *DB) SaveIdeas(records map[string]protocol.Idea, changed ...string) error {
	return save(db, "idea", records, changed)
}
func (db *DB) SaveSchedules(records map[string]*protocol.StoredSchedule, changed ...string) error {
	return save(db, "schedule", records, changed)
}
func (db *DB) SaveLoops(records map[string]*protocol.LoopRecord, changed ...string) error {
	return save(db, "loop", records, changed)
}

// Each store holds its own lock. Publish only the changed records and their
// latest runs in one transaction. No IDs means flush all extant records.
func save[T any](db *DB, source string, records map[string]T, changed []string) error {
	tx, err := db.sql.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if len(changed) == 0 {
		for id := range records {
			changed = append(changed, id)
		}
	}
	for _, id := range changed {
		var event Event
		if item, ok := records[id]; ok {
			if err := write(tx, id, item, false); err != nil {
				return err
			}
			event = notice(source, id, item)
		} else {
			event, err = deletedNotice(tx, source, id)
			if err != nil {
				return err
			}
			if _, err = tx.Exec("DELETE FROM tasks WHERE source=? AND id=?", source, id); err != nil {
				return err
			}
		}
		if err = db.recordEvent(tx, event); err != nil {
			return err
		}
	}
	if err = db.policy.trimEvents(tx); err != nil {
		return err
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	if len(changed) > 0 {
		select {
		case db.changes <- struct{}{}:
		default:
		}
	}
	return nil
}

func putRecord(tx *sql.Tx, source, id string, item any) error {
	data, err := json.Marshal(item)
	if err != nil {
		return err
	}
	_, err = tx.Exec(`INSERT INTO tasks(source,id,record) VALUES(?,?,?)
		ON CONFLICT(source,id) DO UPDATE SET record=excluded.record`, source, id, data)
	return err
}

func putRun(tx *sql.Tx, owner string, entry Entry, run []byte, importing bool) error {
	if entry.ID == "" {
		return errors.New("missing task run ID")
	}
	if text := []rune(entry.Summary); len(text) > 512 {
		entry.Summary = string(text[:512]) + "…"
	}
	data, err := json.Marshal(entry)
	if err != nil {
		return err
	}
	// A repeated run ID in a legacy file is ambiguous. Abort migration
	// instead of silently dropping a historical run or an active claim.
	query := "INSERT INTO history(source,owner,task_id,run_id,entry,run) VALUES(?,?,?,?,?,?)"
	if !importing {
		query += " ON CONFLICT(source,owner,run_id) DO UPDATE SET task_id=excluded.task_id,entry=excluded.entry,run=excluded.run"
	}
	_, err = tx.Exec(query, entry.Source, owner, entry.TaskID, entry.ID, data, run)
	return err
}

// RunStatus looks up an exact occurrence during workflow reconciliation.
// Never infer an older result from the owner's most recent run.
func (db *DB) RunStatus(source, owner, runID string) (string, error) {
	if db == nil {
		return "unknown", nil
	}
	var status string
	err := db.sql.QueryRow(`SELECT json_extract(CAST(entry AS TEXT),'$.status') FROM history
		WHERE source=? AND owner=? AND run_id=?`, source, owner, runID).Scan(&status)
	if errors.Is(err, sql.ErrNoRows) {
		return "unknown", nil
	}
	if err != nil {
		return "unknown", err
	}
	return status, nil
}
