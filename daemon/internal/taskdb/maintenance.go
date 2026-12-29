package taskdb

import (
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"time"
)

func offline(home string) (func(), error) {
	if home == "" {
		return nil, errors.New("missing Solo home")
	}
	release, err := ownerLock(home, true)
	if err != nil {
		return nil, err
	}
	if _, err = os.Lstat(filepath.Join(home, "solo.pid")); !errors.Is(err, os.ErrNotExist) {
		release()
		return nil, errors.New("stop the daemon and supervisor before maintenance")
	}
	return release, nil
}

// Check does not invoke normal startup or migrations.
func Check(home string) error {
	release, err := offline(home)
	if err != nil {
		return err
	}
	defer release()
	db, err := checked(filepath.Join(home, "tasks.db"))
	if err != nil {
		return err
	}
	return db.Close()
}

func checked(path string) (*DB, error) {
	info, err := os.Lstat(path)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, errors.New("expected a regular database file")
	}
	for _, suffix := range []string{"-wal", "-shm", "-journal"} {
		if _, err = os.Lstat(path + suffix); !errors.Is(err, os.ErrNotExist) {
			return nil, errors.New("SQLite sidecar present, finish database recovery first")
		}
	}
	db, err := connect(path, "ro")
	if err != nil {
		return nil, err
	}
	if err = db.integrity(); err != nil {
		_ = db.Close()
		return nil, err
	}
	return db, nil
}

func (db *DB) integrity() error {
	var result string
	if err := db.sql.QueryRow("PRAGMA integrity_check").Scan(&result); err != nil {
		return err
	}
	if result != "ok" {
		return errors.New("SQLite integrity check failed")
	}
	var version int
	if err := db.sql.QueryRow("PRAGMA user_version").Scan(&version); err != nil {
		return err
	}
	if version != 2 {
		return fmt.Errorf("maintenance requires tasks.db version 2, got %d", version)
	}
	// Check semantic damage not visible to SQLite's B-tree checks.
	checks := []struct{ name, query string }{
		{"foreign keys", "SELECT 1 FROM pragma_foreign_key_check LIMIT 1"},
		{"pending migration", "SELECT 1 FROM pending_import LIMIT 1"},
		{"task record", `SELECT 1 FROM tasks WHERE source NOT IN ('idea','schedule','loop') OR
   id IS NOT json_extract(CAST(record AS TEXT),'$.id') LIMIT 1`},
		{"history", `SELECT 1 FROM history WHERE
    source IS NOT json_extract(CAST(entry AS TEXT),'$.source') OR
    task_id IS NOT json_extract(CAST(entry AS TEXT),'$.taskId') OR
    run_id IS NOT json_extract(CAST(entry AS TEXT),'$.id') OR
    (source='schedule' AND run_id IS NOT json_extract(CAST(run AS TEXT),'$.id')) LIMIT 1`},
		{"schedule count", `SELECT 1 FROM tasks WHERE source='schedule' AND
    run_count<(SELECT count(*) FROM history WHERE source='schedule' AND task_id=tasks.id) LIMIT 1`},
	}
	for _, c := range checks {
		var found int
		if err := db.sql.QueryRow(c.query).Scan(&found); !errors.Is(err, sql.ErrNoRows) {
			return fmt.Errorf("invalid %s in task database", c.name)
		}
	}
	if _, err := db.ScheduleHeads(); err != nil {
		return err
	}
	ideas, err := db.Ideas()
	if err != nil {
		return err
	}
	for id, i := range ideas {
		if err := validateIdea(id, i); err != nil {
			return err
		}
	}
	loops, err := db.Loops()
	if err != nil {
		return err
	}
	for id, l := range loops {
		if err := validateLoop(id, l); err != nil {
			return err
		}
	}
	_, err = db.EventHead()
	return err
}

// Backup creates an independent verified SQLite snapshot without exposing
// a partially written file or replacing an existing backup.
func Backup(home, destination string) error {
	release, err := offline(home)
	if err != nil {
		return err
	}
	defer release()
	db, err := checked(filepath.Join(home, "tasks.db"))
	if err != nil {
		return err
	}
	defer func() { _ = db.Close() }()
	return db.backup(destination)
}

func (db *DB) backup(destination string) error {
	path, err := db.snapshot(filepath.Dir(destination))
	if err != nil {
		return err
	}
	defer func() { _ = os.Remove(path) }()
	if err = os.Link(path, destination); err != nil {
		return err
	}
	return syncPath(filepath.Dir(destination))
}

func (db *DB) snapshot(dir string) (string, error) {
	file, err := os.CreateTemp(dir, ".tasks-snapshot-*")
	if err != nil {
		return "", err
	}
	path := file.Name()
	defer func() {
		if err != nil {
			_ = os.Remove(path)
		}
	}()
	if err = file.Close(); err != nil {
		return "", err
	}
	if _, err = db.sql.Exec("VACUUM INTO ?", path); err != nil {
		return "", err
	}
	// Make the verified snapshot durable before publishing its filename.
	if err = syncPath(path); err != nil {
		return "", err
	}
	var copyDB *DB
	if copyDB, err = checked(path); err != nil {
		return "", err
	}
	if err = copyDB.Close(); err != nil {
		return "", err
	}
	return path, nil
}

func syncPath(path string) error {
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer func() { _ = f.Close() }()
	return f.Sync()
}

// Restore pauses every potentially runnable plan in an isolated copy before
// publishing it. There is no automatic replay from a stale snapshot.
func Restore(home, source string) (string, error) {
	release, err := offline(home)
	if err != nil {
		return "", err
	}
	defer release()
	if err = quiescent(home); err != nil {
		return "", err
	}
	backup, err := checked(source)
	if err != nil {
		return "", err
	}
	defer func() { _ = backup.Close() }()
	if err = backup.idle(); err != nil {
		return "", err
	}
	path, err := backup.snapshot(home)
	if err != nil {
		return "", err
	}
	defer func() { _ = os.Remove(path) }()
	if err = pauseRestored(path); err != nil {
		return "", err
	}
	current := filepath.Join(home, "tasks.db")
	previous, err := saveCurrent(home, current)
	if err != nil {
		return "", err
	}
	if err = os.Rename(path, current); err != nil {
		return previous, err
	}
	return previous, syncPath(home)
}

func saveCurrent(home, current string) (string, error) {
	if _, err := os.Lstat(current); errors.Is(err, os.ErrNotExist) {
		return "", nil
	}
	db, err := checked(current)
	if err != nil {
		return "", err
	}
	defer func() { _ = db.Close() }()
	if err = db.idle(); err != nil {
		return "", err
	}
	previous := filepath.Join(home, "tasks.db.before-restore-"+time.Now().UTC().Format("20060102T150405.000000000Z"))
	if err = db.backup(previous); err != nil {
		return "", err
	}
	return previous, nil
}

func (db *DB) idle() error {
	var n int
	err := db.sql.QueryRow(`SELECT count(*) FROM tasks WHERE
  json_extract(CAST(record AS TEXT),'$.status')='running' OR
  json_extract(CAST(record AS TEXT),'$.task.status')='running' OR
  json_extract(CAST(record AS TEXT),'$.workerId') IS NOT NULL OR
  json_extract(CAST(record AS TEXT),'$.task.workerId') IS NOT NULL`).Scan(&n)
	if err != nil {
		return err
	}
	if n > 0 {
		return errors.New("unresolved task or loop, refusing restore")
	}
	heads, err := db.ScheduleHeads()
	if err != nil {
		return err
	}
	for _, s := range heads {
		if len(s.Runs) > 0 && (s.Runs[0].Status == "running" || s.Runs[0].WorkerID != "") {
			return errors.New("unresolved scheduled run, refusing restore")
		}
	}
	return nil
}

func quiescent(home string) error {
	if err := noStandby(home); err != nil {
		return err
	}
	for _, name := range append(paths, "workflow-runs.json", "tasks.db-wal", "tasks.db-shm", "tasks.db-journal") {
		if _, err := os.Lstat(filepath.Join(home, name)); !errors.Is(err, os.ErrNotExist) {
			return fmt.Errorf("resolve %s before restoring", name)
		}
	}
	workers, err := os.ReadDir(filepath.Join(home, "idea-runs"))
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if len(workers) > 0 {
		return errors.New("worker directories present, review pending work before restoring")
	}
	return nil
}

func pauseRestored(path string) error {
	db, err := connect(path, "rw")
	if err != nil {
		return err
	}
	defer func() { _ = db.Close() }()
	db.policy.EventLimit = 10000
	ideas, err := db.Ideas()
	if err != nil {
		return err
	}
	now := time.Now().UTC().Format(time.RFC3339)
	for id, i := range ideas {
		if i.Task != nil {
			if m := i.Task.Manual; m != nil {
				i.Task.NextAt, i.Task.CheckAt, i.Task.Reason = m.NextAt, m.CheckAt, m.Reason
				i.Task.Manual = nil
			}
			if i.Task.Status == "queued" || i.Task.Status == "waiting" {
				i.Task.Status = "paused"
			}
		}
		i.Version++
		i.UpdatedAt = now
		ideas[id] = i
	}
	if err = db.SaveIdeas(ideas); err != nil {
		return err
	}
	jobs, err := db.ScheduleHeads()
	if err != nil {
		return err
	}
	for _, s := range jobs {
		if m := s.Manual; m != nil {
			s.NextRunAt = &m.NextAt
			s.Manual = nil
		}
		if s.Status == "active" {
			s.Status = "paused"
			s.PausedAt = &now
			s.UpdatedAt = now
		}
	}
	if err = db.SaveSchedules(jobs); err != nil {
		return err
	}
	return db.integrity()
}
