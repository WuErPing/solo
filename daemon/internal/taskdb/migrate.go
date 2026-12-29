package taskdb

import (
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/WuErPing/solo/protocol"
)

const schema = `
CREATE TABLE tasks(
	source TEXT NOT NULL, id TEXT NOT NULL,
	record BLOB NOT NULL, PRIMARY KEY(source,id)
);
CREATE TABLE history(
	seq INTEGER PRIMARY KEY AUTOINCREMENT,
	source TEXT NOT NULL, owner TEXT NOT NULL,
	task_id TEXT NOT NULL, run_id TEXT NOT NULL,
	entry BLOB NOT NULL, run BLOB,
	FOREIGN KEY(source,owner) REFERENCES tasks(source,id) ON DELETE CASCADE,
	UNIQUE(source,owner,run_id)
);
CREATE INDEX history_page ON history(source,task_id,seq DESC);
CREATE TABLE pending_import(name TEXT PRIMARY KEY, digest BLOB NOT NULL);
PRAGMA user_version=1;
`

var paths = []string{"ideas.json", "schedules.json", "loops.json"}

// Migrate the three sources atomically. Keep the originals for offline
// rollback, outside the paths an older daemon would otherwise auto-run.
func (db *DB) migrate(home string) error {
	tx, err := db.sql.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	var version int
	if err = tx.QueryRow("PRAGMA user_version").Scan(&version); err != nil {
		return err
	}
	switch version {
	case 0:
		if _, err = tx.Exec(schema); err != nil {
			return err
		}
		for _, name := range paths {
			path := filepath.Join(home, name)
			if _, err = os.Stat(path + ".pre-sqlite"); !errors.Is(err, os.ErrNotExist) {
				return fmt.Errorf("%s migration backup exists but tasks.db is missing or empty", name)
			}
			data, err := os.ReadFile(path)
			if errors.Is(err, os.ErrNotExist) {
				continue
			}
			if err != nil {
				return err
			}
			if err = importJSON(tx, name, data); err != nil {
				return fmt.Errorf("import %s: %w", name, err)
			}
			digest := sha256.Sum256(data)
			if _, err = tx.Exec("INSERT INTO pending_import VALUES(?,?)", name, digest[:]); err != nil {
				return err
			}
		}
		fallthrough
	case 1:
		if _, err = tx.Exec(schemaV2); err != nil {
			return err
		}
	case 2:
	default:
		return fmt.Errorf("unsupported tasks.db version %d", version)
	}
	if err = db.policy.apply(tx); err != nil {
		return err
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	return db.archive(home)
}

// A crash after SQLite commits may leave some originals in place. Resume
// only for matching bytes. Never overwrite edits made by a downgraded host.
func (db *DB) archive(home string) error {
	for _, name := range paths {
		path := filepath.Join(home, name)
		data, err := os.ReadFile(path)
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil {
			return err
		}
		digest := sha256.Sum256(data)
		var count int
		if err = db.sql.QueryRow("SELECT count(*) FROM pending_import WHERE name=? AND digest=?", name, digest[:]).Scan(&count); err != nil {
			return err
		}
		if _, err = os.Stat(path + ".pre-sqlite"); count != 1 || !errors.Is(err, os.ErrNotExist) {
			return fmt.Errorf("conflicting %s alongside tasks.db, reconcile offline before starting", name)
		}
		if err = os.Rename(path, path+".pre-sqlite"); err != nil {
			return err
		}
	}
	_, err := db.sql.Exec("DELETE FROM pending_import")
	return err
}

func importJSON(tx *sql.Tx, name string, data []byte) error {
	switch name {
	case "ideas.json":
		return importMap[protocol.Idea](tx, data)
	case "schedules.json":
		return importMap[*protocol.StoredSchedule](tx, data)
	default:
		return importMap[*protocol.LoopRecord](tx, data)
	}
}

func importMap[T any](tx *sql.Tx, data []byte) error {
	var records map[string]T
	if err := json.Unmarshal(data, &records); err != nil {
		return err
	}
	if records == nil {
		return errors.New("invalid snapshot")
	}
	ids := make([]string, 0, len(records))
	for id := range records {
		ids = append(ids, id)
	}
	// A loop template's runs are spread across records, unlike schedules.
	slices.SortFunc(ids, func(a, b string) int {
		left, ok := any(records[a]).(*protocol.LoopRecord)
		right, _ := any(records[b]).(*protocol.LoopRecord)
		if ok && left != nil && right != nil && left.StartedAt != right.StartedAt {
			return strings.Compare(left.StartedAt, right.StartedAt)
		}
		return strings.Compare(a, b)
	})
	for _, id := range ids {
		if err := write(tx, id, records[id], true); err != nil {
			return err
		}
	}
	return nil
}
