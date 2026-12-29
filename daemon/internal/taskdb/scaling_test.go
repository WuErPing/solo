package taskdb

import (
	"fmt"
	"os"
	"path/filepath"
	"testing"

	"github.com/WuErPing/solo/protocol"
)

func TestEventsSurviveRestartAndRollBack(t *testing.T) {
	home := t.TempDir()
	db := openTest(t, home)
	head, err := db.EventHead()
	if err != nil || head != 0 {
		t.Fatal(head, err)
	}
	records := map[string]protocol.Idea{"i": {ID: "i", Version: 1, Runs: []protocol.IdeaRun{}}}
	if err = db.SaveIdeas(records, "i"); err != nil {
		t.Fatal(err)
	}
	if err = db.SaveIdeas(records, "i"); err != nil {
		t.Fatal(err)
	}
	select {
	case <-db.Changes():
	default:
		t.Fatal("missing committed wake")
	}
	select {
	case <-db.Changes():
		t.Fatal("wake should coalesce")
	default:
	}
	if _, err = db.sql.Exec("CREATE TRIGGER reject BEFORE INSERT ON events BEGIN SELECT RAISE(ABORT,'fail event'); END"); err != nil {
		t.Fatal(err)
	}
	delete(records, "i")
	if err = db.SaveIdeas(records, "i"); err == nil {
		t.Fatal("committed without event")
	}
	if got, err := db.Ideas(); err != nil || len(got) != 1 {
		t.Fatal("failed event changed task", got, err)
	}
	select {
	case <-db.Changes():
		t.Fatal("woke on rollback")
	default:
	}
	if _, err = db.sql.Exec("DROP TRIGGER reject"); err != nil {
		t.Fatal(err)
	}
	if err = db.SaveIdeas(records, "i"); err != nil {
		t.Fatal(err)
	}
	db.Close()
	db = openTest(t, home)
	events, err := db.Events(0, 1)
	if err != nil || len(events) != 1 || events[0].TaskID != "i" || events[0].Source != "idea" {
		t.Fatal(events, err)
	}
	head, err = db.EventHead()
	if err != nil {
		t.Fatal(err)
	}
	events, err = db.Events(events[0].Seq, 20)
	if err != nil || len(events) != 2 || events[1].Status != "deleted" || events[1].Seq != head {
		t.Fatal(events, err)
	}
}

func archiveFixture(t *testing.T, home string, n int) {
	t.Helper()
	rows := []protocol.ScheduleRun{}
	for i := 1; i <= n; i++ {
		rows = append(rows, protocol.ScheduleRun{ID: fmt.Sprintf("r%d", i), Status: "succeeded", Output: new("old result")})
	}
	put(t, home, "schedules.json", map[string]protocol.StoredSchedule{"s": {ID: "s", Status: "active", Runs: rows}})
}

func TestLoadScheduleHeadWithoutReadingOldBodies(t *testing.T) {
	home := t.TempDir()
	archiveFixture(t, home, 300)
	db := openTest(t, home)
	if _, err := db.sql.Exec("UPDATE history SET run='invalid' WHERE run_id='r1'"); err != nil {
		t.Fatal(err)
	}
	heads, err := db.ScheduleHeads()
	if err != nil || len(heads["s"].Runs) != 1 || heads["s"].Runs[0].ID != "r300" || heads["s"].ArchivedRuns != 299 {
		t.Fatal(heads, err)
	}
	if _, err = db.ScheduleRuns("s"); err == nil {
		t.Fatal("silently dropped bad retained rows")
	}
}

func TestConfiguredRetentionPreservesTotalAndLatest(t *testing.T) {
	home := t.TempDir()
	archiveFixture(t, home, 20)
	put(t, home, "task-storage.json", map[string]int{"historyPerTask": 2, "eventLimit": 3})
	db := openTest(t, home)
	heads, err := db.ScheduleHeads()
	if err != nil {
		t.Fatal(err)
	}
	for i := 21; i <= 25; i++ {
		heads["s"].Runs = []protocol.ScheduleRun{{ID: fmt.Sprintf("r%d", i), Status: "succeeded"}}
		if err := db.SaveSchedules(heads, "s"); err != nil {
			t.Fatal(err)
		}
	}
	db.Close()
	db = openTest(t, home)
	heads, err = db.ScheduleHeads()
	if err != nil || heads["s"].ArchivedRuns != 24 || heads["s"].Runs[0].ID != "r25" {
		t.Fatal(heads, err)
	}
	runs, err := db.ScheduleRuns("s")
	if err != nil || len(runs) != 2 || runs[0].ID != "r24" {
		t.Fatal(runs, err)
	}
	events, err := db.Events(0, 100)
	if err != nil || len(events) != 3 || events[2].RunID != "r25" {
		t.Fatal(events, err)
	}
	db.Close()
	if err := os.WriteFile(filepath.Join(home, "task-storage.json"), []byte("{\"historyPerTask\":-1}"), 0600); err != nil {
		t.Fatal(err)
	}
	if db, err := Open(home); err == nil {
		db.Close()
		t.Fatal("negative retention accepted")
	}
}

func TestRetentionKeepsActiveLoopsAndDoesNotResurrectOldRuns(t *testing.T) {
	home := t.TempDir()
	put(t, home, "task-storage.json", map[string]int{"historyPerTask": 1})
	db := openTest(t, home)
	loops := map[string]*protocol.LoopRecord{
		"in-flight": {ID: "in-flight", TemplateID: "t", Status: "running"},
		"old":       {ID: "old", TemplateID: "t", Status: "succeeded"},
		"new":       {ID: "new", TemplateID: "t", Status: "failed"},
	}
	if err := db.SaveLoops(loops, "in-flight", "old", "new"); err != nil {
		t.Fatal(err)
	}
	loops["old"].Archive = true
	if err := db.SaveLoops(loops, "old"); err != nil {
		t.Fatal(err)
	}
	events, err := db.History("loop", "t", 0, 10)
	if err != nil || len(events) != 2 || events[0].ID != "new" || events[1].ID != "in-flight" {
		t.Fatalf("history changed after editing a pruned loop: %+v (%v)", events, err)
	}
	if got, err := db.Loops(); err != nil || !got["old"].Archive {
		t.Fatal("retention blocked loop edit", err)
	}
}

func TestLoopRetentionWaitsForTemplateMigration(t *testing.T) {
	home := t.TempDir()
	put(t, home, "task-storage.json", map[string]int{"historyPerTask": 1})
	loops := map[string]*protocol.LoopRecord{
		"a": {ID: "a", Status: "succeeded"},
		"b": {ID: "b", Status: "failed"},
	}
	put(t, home, "loops.json", loops)
	db := openTest(t, home)
	var count int
	if err := db.sql.QueryRow("SELECT count(*) FROM history").Scan(&count); err != nil || count != 2 {
		t.Fatal("treated unrelated legacy templates as one group", count, err)
	}
}

func TestRunStatusLooksUpAnExactOccurrence(t *testing.T) {
	home := t.TempDir()
	archiveFixture(t, home, 4)
	db := openTest(t, home)
	for _, pair := range [][2]string{{"r1", "succeeded"}, {"r5", "unknown"}} {
		got, err := db.RunStatus("schedule", "s", pair[0])
		if got != pair[1] || err != nil {
			t.Fatal(got, err)
		}
	}
}
