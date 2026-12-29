package taskdb

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/WuErPing/solo/protocol"
)

func put(t *testing.T, home, name string, value any) {
	t.Helper()
	data, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(home, name), data, 0600); err != nil {
		t.Fatal(err)
	}
}

func openTest(t *testing.T, home string) *DB {
	t.Helper()
	db, err := Open(home)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return db
}

func TestMigrateOnceAndReopen(t *testing.T) {
	home := filepath.Join(t.TempDir(), "a?#b")
	if err := os.Mkdir(home, 0700); err != nil {
		t.Fatal(err)
	}
	put(t, home, "ideas.json", map[string]protocol.Idea{"i": {ID: "i", Version: 1, Runs: []protocol.IdeaRun{
		{Status: "running", StartedAt: "2026-01-02"}, {Status: "completed", StartedAt: "2026-01-01"},
	}}})
	put(t, home, "schedules.json", map[string]protocol.StoredSchedule{"s": {ID: "s", Runs: []protocol.ScheduleRun{
		{ID: "r1", Status: "succeeded"}, {ID: "r2", Status: "running", WorkerID: "worker"},
	}}})
	put(t, home, "loops.json", map[string]protocol.LoopRecord{"l": {ID: "l", TemplateID: "t", Status: "running"}})
	db := openTest(t, home)
	info, err := os.Stat(filepath.Join(home, "tasks.db"))
	if err != nil || info.Mode().Perm() != 0600 {
		t.Fatal(info, err)
	}
	for _, file := range []string{"ideas.json", "schedules.json", "loops.json"} {
		if _, err := os.Stat(filepath.Join(home, file)); !os.IsNotExist(err) {
			t.Fatal("stale runnable file", file, err)
		}
		if _, err := os.Stat(filepath.Join(home, file+".pre-sqlite")); err != nil {
			t.Fatal(err)
		}
	}
	rows, err := db.History("loop", "t", 0, 0)
	if err != nil || len(rows) != 1 || rows[0].ID != "l" {
		t.Fatal(rows, err)
	}
	ideas, err := db.Ideas()
	if err != nil || len(ideas["i"].Runs) != 2 || ideas["i"].Runs[0].ID == "" {
		t.Fatal(ideas, err)
	}
	ideas["i"].Runs[0].Status = "completed"
	if err := db.SaveIdeas(ideas, "i"); err != nil {
		t.Fatal(err)
	}
	sched, err := db.Schedules()
	if err != nil || len(sched["s"].Runs) != 2 || sched["s"].Runs[1].WorkerID != "worker" {
		t.Fatal(sched, err)
	}
	sched["s"].Runs[1].Status = "failed"
	if err := db.SaveSchedules(sched, "s"); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	db = openTest(t, home)
	rows, err = db.History("idea", "i", 0, 1)
	if err != nil || len(rows) != 1 || rows[0].ID != ideas["i"].Runs[0].ID || rows[0].Status != "completed" {
		t.Fatal(rows, err)
	}
	rows, err = db.History("idea", "i", rows[0].Seq, 5)
	if err != nil || len(rows) != 1 || rows[0].StartedAt != "2026-01-01" {
		t.Fatal(rows, err)
	}
	rows, err = db.History("schedule", "s", 0, 5)
	if err != nil || len(rows) != 2 || rows[0].Status != "failed" {
		t.Fatal(rows, err)
	}
}

func TestFailedMigrationIsAtomic(t *testing.T) {
	home := t.TempDir()
	put(t, home, "ideas.json", map[string]protocol.Idea{"a": {ID: "a", Version: 1, Runs: []protocol.IdeaRun{}}})
	put(t, home, "loops.json", map[string]any{"b": nil})
	if db, err := Open(home); err == nil {
		db.Close()
		t.Fatal("accepted malformed data")
	}
	if _, err := os.Stat(filepath.Join(home, "ideas.json")); err != nil {
		t.Fatal("removed source files", err)
	}
	put(t, home, "loops.json", map[string]protocol.LoopRecord{})
	put(t, home, "ideas.json", map[string]protocol.Idea{})
	db := openTest(t, home)
	ideas, err := db.Ideas()
	if err != nil || len(ideas) != 0 {
		t.Fatal("partial import", ideas, err)
	}
	db.Close()
	put(t, home, "schedules.json", map[string]protocol.StoredSchedule{"b": {ID: "b"}})
	if db, err := Open(home); err == nil {
		db.Close()
		t.Fatal("accepted competing snapshots after rollback")
	}
}

func TestHistoryRetentionAndAtomicity(t *testing.T) {
	db := openTest(t, t.TempDir())
	recs := map[string]protocol.Idea{"i": {ID: "i", Version: 1, Runs: []protocol.IdeaRun{{ID: "one", Status: "running"}}}}
	if err := db.SaveIdeas(recs, "i"); err != nil {
		t.Fatal(err)
	}
	if _, err := db.sql.Exec("CREATE TRIGGER reject BEFORE UPDATE ON history BEGIN SELECT RAISE(ABORT,'history blocked'); END"); err != nil {
		t.Fatal(err)
	}
	recs["i"].Runs[0].Status = "completed"
	if err := db.SaveIdeas(recs, "i"); err == nil || !strings.Contains(err.Error(), "blocked") {
		t.Fatal("history failure", err)
	}
	ideas, err := db.Ideas()
	if err != nil || ideas["i"].Runs[0].Status != "running" {
		t.Fatal("partial commit", ideas, err)
	}
	if _, err = db.sql.Exec("DROP TRIGGER reject"); err != nil {
		t.Fatal(err)
	}
	recs["i"].Runs[0] = protocol.IdeaRun{ID: "two", Status: "completed"}
	if err := db.SaveIdeas(recs, "i"); err != nil {
		t.Fatal(err)
	}
	rows, err := db.History("idea", "i", 0, 100)
	if err != nil || len(rows) != 2 {
		t.Fatal("lost archived runs", rows, err)
	}
	delete(recs, "i")
	if err := db.SaveIdeas(recs, "i"); err != nil {
		t.Fatal(err)
	}
	rows, err = db.History("idea", "i", 0, 100)
	if err != nil || len(rows) != 0 {
		t.Fatal("deleted task retained history", rows, err)
	}
}

func TestRefuseAmbiguousLegacyRuns(t *testing.T) {
	home := t.TempDir()
	put(t, home, "schedules.json", map[string]protocol.StoredSchedule{"s": {ID: "s", Runs: []protocol.ScheduleRun{
		{ID: "same", Status: "succeeded"}, {ID: "same", Status: "running"},
	}}})
	if db, err := Open(home); err == nil {
		db.Close()
		t.Fatal("duplicate run IDs overwrote another run")
	}
}

func TestRestartBetweenMigrationCommitAndRename(t *testing.T) {
	home := t.TempDir()
	put(t, home, "ideas.json", map[string]protocol.Idea{"i": {ID: "i", Version: 1, Runs: []protocol.IdeaRun{{Status: "completed"}}}})
	db := openTest(t, home)
	path := filepath.Join(home, "ideas.json")
	if err := os.Rename(path+".pre-sqlite", path); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	digest := sha256.Sum256(data)
	if _, err = db.sql.Exec("INSERT INTO pending_import VALUES(?,?)", "ideas.json", digest[:]); err != nil {
		t.Fatal(err)
	}
	db.Close()
	db = openTest(t, home)
	if rows, err := db.History("idea", "i", 0, 50); err != nil || len(rows) != 1 {
		t.Fatal(rows, err)
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatal(err)
	}
	db.Close()
	if err := os.Remove(filepath.Join(home, "tasks.db")); err != nil {
		t.Fatal(err)
	}
	if db, err := Open(home); err == nil {
		db.Close()
		t.Fatal("silently reset lost database")
	}
}

func TestPersistActivityAndBoundPages(t *testing.T) {
	home := t.TempDir()
	var runs []protocol.ScheduleRun
	for i := 0; i < 101; i++ {
		runs = append(runs, protocol.ScheduleRun{ID: fmt.Sprint(i), Status: "succeeded", Output: new(strings.Repeat("界", 1024)), Activity: &protocol.TaskActivity{Phase: "executing"}})
	}
	put(t, home, "schedules.json", map[string]protocol.StoredSchedule{"s": {ID: "s", Runs: runs}})
	db := openTest(t, home)
	page, err := db.History("schedule", "s", 0, 200)
	if err != nil || len(page) != 100 || page[0].ID != "100" || page[0].Activity.Phase != "executing" || len([]rune(page[0].Summary)) != 513 {
		t.Fatal(len(page), err)
	}
	next, err := db.History("schedule", "s", page[len(page)-1].Seq, 200)
	if err != nil || len(next) != 1 || next[0].ID != "0" {
		t.Fatal(next, err)
	}
	if _, err := db.History("invalid", "s", 0, 1); err == nil {
		t.Fatal("invalid history filter accepted")
	}
}
