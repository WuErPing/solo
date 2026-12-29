package taskdb

import (
	"bytes"
	"encoding/json"
	"errors"
	"hash/crc32"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/google/uuid"
)

type CleanupReport struct {
	Eligible int
	Skipped  int
}

func noStandby(home string) error {
	entries, err := os.ReadDir(home)
	if err != nil {
		return err
	}
	for _, entry := range entries {
		name := entry.Name()
		if name == "standby.json" || strings.HasPrefix(name, "standby-") {
			return errors.New("standby state exists, reconcile both hosts before maintenance")
		}
	}
	return nil
}

// Cleanup considers only staged tickets that provably never launched. Any
// result, recovery, unexpected file, inconsistent identity or lock conflict
// keeps the entire directory for investigation. Age alone is insufficient.
func Cleanup(home string, apply bool) (CleanupReport, error) {
	var report CleanupReport
	release, err := offline(home)
	if err != nil {
		return report, err
	}
	defer release()
	if err = noStandby(home); err != nil {
		return report, err
	}
	db, err := checked(filepath.Join(home, "tasks.db"))
	if err != nil {
		return report, err
	}
	defer func() { _ = db.Close() }()
	owners, err := db.workerOwners()
	if err != nil {
		return report, err
	}
	path := filepath.Join(home, "idea-runs")
	info, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		return report, nil
	}
	if err != nil {
		return report, err
	}
	if !info.IsDir() {
		return report, errors.New("expected local worker directory")
	}
	entries, err := os.ReadDir(path)
	if err != nil {
		return report, err
	}
	root, err := os.OpenRoot(path)
	if err != nil {
		return report, err
	}
	defer func() { _ = root.Close() }()
	cutoff := time.Now().Add(-24 * time.Hour)
	for _, entry := range entries {
		id := entry.Name()
		parsed, err := uuid.Parse(id)
		info, statErr := entry.Info()
		if err != nil || parsed.String() != id || owners[id] || statErr != nil || !info.IsDir() || info.ModTime().After(cutoff) {
			report.Skipped++
			continue
		}
		eligible, err := cleanTicket(root, id, apply)
		if err != nil {
			return report, err
		}
		if eligible {
			report.Eligible++
		} else {
			report.Skipped++
		}
	}
	return report, nil
}

func (db *DB) workerOwners() (map[string]bool, error) {
	ideas, err := db.Ideas()
	if err != nil {
		return nil, err
	}
	loops, err := db.Loops()
	if err != nil {
		return nil, err
	}
	jobs, err := db.ScheduleHeads()
	if err != nil {
		return nil, err
	}
	owners := map[string]bool{}
	for _, i := range ideas {
		if i.Task != nil {
			owners[i.Task.WorkerID] = true
		}
	}
	for _, r := range loops {
		owners[r.WorkerID] = true
	}
	for _, s := range jobs {
		if len(s.Runs) > 0 {
			owners[s.Runs[0].WorkerID] = true
		}
	}
	return owners, nil
}

func cleanTicket(root *os.Root, id string, apply bool) (bool, error) {
	dir, err := root.OpenRoot(id)
	if err != nil {
		return false, nil
	}
	defer func() { _ = dir.Close() }()
	info, err := dir.Lstat("lock")
	if err != nil || !info.Mode().IsRegular() {
		return false, nil
	}
	lock, err := dir.OpenFile("lock", os.O_RDWR, 0600)
	if err != nil {
		return false, nil
	}
	defer func() { _ = lock.Close() }()
	if tryExclusive(lock) != nil || !neverStarted(dir, id) {
		return false, nil
	}
	if apply {
		if err := root.RemoveAll(id); err != nil {
			return false, err
		}
	}
	return true, nil
}

func validStageFiles(dir *os.Root) bool {
	files, err := fs.ReadDir(dir.FS(), ".")
	if err != nil || len(files) != 3 {
		return false
	}
	for _, file := range files {
		info, err := file.Info()
		if err != nil || !info.Mode().IsRegular() || info.Size() > 2<<20 {
			return false
		}
	}
	return true
}

func neverStarted(dir *os.Root, id string) bool {
	if !validStageFiles(dir) {
		return false
	}
	var c struct {
		Version       int
		Count, Starts *int
		RequestCRC    *uint32
		Token         string
		Recovering    *bool
	}
	data, err := dir.ReadFile("checkpoint.json")
	// The pristine v1 checkpoint has no pending phase. Any future field
	// requires explicit review before cleanup can safely discard a ticket.
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	if err != nil || !json.Valid(data) || dec.Decode(&c) != nil || c.Token != id || c.Version != 1 ||
		c.Recovering == nil || *c.Recovering || c.Count == nil || *c.Count != 0 || c.Starts == nil || *c.Starts != 0 || c.RequestCRC == nil {
		return false
	}
	data, err = dir.ReadFile("request.json")
	var req struct{ Token string }
	return err == nil && json.Unmarshal(data, &req) == nil && req.Token == id && crc32.ChecksumIEEE(bytes.TrimSpace(data)) == *c.RequestCRC
}
