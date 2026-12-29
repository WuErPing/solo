//go:build darwin || linux

package taskdb

import (
	"encoding/json"
	"hash/crc32"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/WuErPing/solo/daemon/internal/automation"

	"github.com/WuErPing/solo/protocol"
)

func TestOfflineMaintenance(t *testing.T) {
	home := t.TempDir()
	archiveFixture(t, home, 2)
	db := openTest(t, home)
	ideas := map[string]protocol.Idea{"i": {ID: "i", Title: "original", Version: 1, Runs: []protocol.IdeaRun{}, Task: &protocol.IdeaTask{Status: "queued", Manual: &protocol.ManualStart{ID: "never replay"}}}}
	if err := db.SaveIdeas(ideas, "i"); err != nil {
		t.Fatal(err)
	}
	backup := filepath.Join(t.TempDir(), "saved.db")
	if err := Backup(home, backup); err == nil {
		t.Fatal("backup ignored daemon lock")
	}
	db.Close()
	if err := Check(home); err != nil {
		t.Fatal(err)
	}
	if err := Backup(home, backup); err != nil {
		t.Fatal(err)
	}
	if err := Backup(home, backup); err == nil {
		t.Fatal("backup overwritten")
	}
	if info, err := os.Stat(backup); err != nil || info.Mode().Perm() != 0600 {
		t.Fatal(info, err)
	}
	db = openTest(t, home)
	if err := db.SaveIdeas(nil, "i"); err != nil {
		t.Fatal(err)
	}
	db.Close()
	broken := filepath.Join(t.TempDir(), "broken.db")
	if err := os.WriteFile(broken, []byte("not sqlite"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := Restore(home, broken); err == nil {
		t.Fatal("corrupt backup accepted")
	}
	if err := Check(home); err != nil {
		t.Fatal(err)
	}
	previous, err := Restore(home, backup)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = os.Stat(previous); err != nil {
		t.Fatal(err)
	}
	db = openTest(t, home)
	got, err := db.Ideas()
	if err != nil || got["i"].Title != "original" || got["i"].Task.Status != "paused" || got["i"].Task.Manual != nil {
		t.Fatal("unsafe restore", got, err)
	}
	heads, err := db.ScheduleHeads()
	if err != nil || heads["s"].Status != "paused" || heads["s"].ArchivedRuns != 1 {
		t.Fatal(heads, err)
	}
	db.Close()
	if _, err = Restore(home, previous); err != nil {
		t.Fatal(err)
	}
	db = openTest(t, home)
	got, err = db.Ideas()
	if err != nil || len(got) > 0 {
		t.Fatal("undo lost", got, err)
	}
}

func TestRestoreRejectsOutstandingWorkerAndStandby(t *testing.T) {
	home := t.TempDir()
	db := openTest(t, home)
	db.Close()
	backup := filepath.Join(t.TempDir(), "backup.db")
	if err := Backup(home, backup); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{"solo.pid", "standby.json", "standby-bindings.json", "standby-receipt.json", "tasks.db-wal", "idea-runs/" + uuid.NewString()} {
		target := filepath.Join(home, path)
		if err := os.MkdirAll(filepath.Dir(target), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(target, []byte("marker"), 0600); err != nil {
			t.Fatal(err)
		}
		if _, err := Restore(home, backup); err == nil {
			t.Fatal("restored with", path)
		}
		os.Remove(target)
	}
	db = openTest(t, home)
	r := map[string]*protocol.LoopRecord{"x": {ID: "x", TemplateID: "t", Status: "running"}}
	if err := db.SaveLoops(r, "x"); err != nil {
		t.Fatal(err)
	}
	db.Close()
	if _, err := Restore(home, backup); err == nil {
		t.Fatal("overwrite of running loop allowed")
	}
}

func staged(t *testing.T, home string, starts int) string {
	t.Helper()
	token := uuid.NewString()
	dir := filepath.Join(home, "idea-runs", token)
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	req := map[string]string{"Token": token}
	data, _ := json.Marshal(req)
	put(t, dir, "request.json", req)
	put(t, dir, "lock", "")
	put(t, dir, "checkpoint.json", map[string]any{"Token": token, "Starts": starts, "Count": 0, "Version": 1, "Recovering": false, "RequestCRC": crc32.ChecksumIEEE(data)})
	old := time.Now().Add(-48 * time.Hour)
	if err := os.Chtimes(dir, old, old); err != nil {
		t.Fatal(err)
	}
	return token
}

func TestCleanupRequiresProofOfNonSubmission(t *testing.T) {
	home := t.TempDir()
	db := openTest(t, home)
	stagedID, started, claimed, unknown, fresh := staged(t, home, 0), staged(t, home, 1), staged(t, home, 0), staged(t, home, 0), staged(t, home, 0)
	path := func(id string) string { return filepath.Join(home, "idea-runs", id) }
	os.Chtimes(path(fresh), time.Now(), time.Now())
	put(t, path(unknown), "checkpoint.json", map[string]string{"Token": unknown})
	symlink := path(uuid.NewString())
	if err := os.Symlink(path(started), symlink); err != nil {
		t.Fatal(err)
	}
	ideas := map[string]protocol.Idea{"i": {ID: "i", Version: 1, Runs: []protocol.IdeaRun{{ID: "r", Status: "running"}}, Task: &protocol.IdeaTask{Status: "running", WorkerID: claimed}}}
	if err := db.SaveIdeas(ideas, "i"); err != nil {
		t.Fatal(err)
	}
	db.Close()
	for _, apply := range []bool{false, true} {
		report, err := Cleanup(home, apply)
		if err != nil || report.Eligible != 1 || report.Skipped != 5 {
			t.Fatal("unsafe cleanup", report, err)
		}
		if _, err = os.Stat(path(stagedID)); os.IsNotExist(err) != apply {
			t.Fatal("dry-run mismatch", err)
		}
		for _, id := range []string{started, claimed, unknown, fresh} {
			if _, err = os.Stat(path(id)); err != nil {
				t.Fatal("lost worker", id, err)
			}
		}
	}
}

func TestCheckRejectsMalformedRecord(t *testing.T) {
	home := t.TempDir()
	archiveFixture(t, home, 2)
	db := openTest(t, home)
	if _, err := db.sql.Exec("UPDATE history SET run='broken' WHERE run_id='r1'"); err != nil {
		t.Fatal(err)
	}
	db.Close()
	if err := Check(home); err == nil || !strings.Contains(err.Error(), "history") {
		t.Fatal(err)
	}
}

func TestCheckRejectsNonRestorableIdea(t *testing.T) {
	home := t.TempDir()
	db := openTest(t, home)
	if err := db.SaveIdeas(map[string]protocol.Idea{"i": {ID: "i", Version: 1, Runs: []protocol.IdeaRun{}}}); err != nil {
		t.Fatal(err)
	}
	if _, err := db.sql.Exec(`UPDATE tasks SET record='{"id":"i","version":0,"runs":[]}'`); err != nil {
		t.Fatal(err)
	}
	db.Close()
	if err := Check(home); err == nil {
		t.Fatal("accepted a record that cannot start")
	}
}

func TestRestoreDropsManualSlotsAndFencesWorkflows(t *testing.T) {
	home := t.TempDir()
	db := openTest(t, home)
	next := "2027-01-01T07:00:00Z"
	now := "2026-12-29T07:00:00Z"
	m := &protocol.ManualStart{ID: "manual", At: now, NextAt: next, Status: "queued"}
	ideas := map[string]protocol.Idea{"i": {ID: "i", Version: 1, Runs: []protocol.IdeaRun{}, Task: &protocol.IdeaTask{NextAt: now, Status: "queued", Manual: m}}}
	schedules := map[string]*protocol.StoredSchedule{"s": {ID: "s", Status: "active", NextRunAt: &now, Manual: m}}
	if err := db.SaveIdeas(ideas); err != nil {
		t.Fatal(err)
	}
	if err := db.SaveSchedules(schedules); err != nil {
		t.Fatal(err)
	}
	db.Close()
	file := filepath.Join(t.TempDir(), "backup.db")
	if err := Backup(home, file); err != nil {
		t.Fatal(err)
	}
	workflowHome := t.TempDir()
	put(t, workflowHome, "workflow-runs.json", map[string]any{"pipeline": map[string]string{"status": "running"}})
	if _, err := Restore(workflowHome, file); err == nil {
		t.Error("accepted pending workflow")
	}
	target := t.TempDir()
	if _, err := Restore(target, file); err != nil {
		t.Fatal(err)
	}
	db = openTest(t, target)
	i, err := db.Ideas()
	if err != nil || i["i"].Task.Manual != nil || i["i"].Task.NextAt != next || i["i"].Task.Status != "paused" {
		t.Errorf("unsafe restored idea %+v (%v)", i["i"].Task, err)
	}
	s, err := db.ScheduleHeads()
	if err != nil || s["s"].Manual != nil || *s["s"].NextRunAt != next || s["s"].Status != "paused" {
		t.Errorf("unsafe restored schedule %+v (%v)", s["s"], err)
	}
}

func TestCleanupHonorsOnDiskWorkerTicketAndAmbiguity(t *testing.T) {
	home := t.TempDir()
	openTest(t, home).Close()
	var original string
	for _, extra := range []string{"", "PendingPhase", "unrecognized"} {
		token := uuid.NewString()
		if err := automation.StageWorker(home, automation.WorkerRequest{Token: token}); err != nil {
			t.Fatal(err)
		}
		dir := automation.WorkerDir(home, token)
		if extra == "" {
			original = dir
		} else {
			data, err := os.ReadFile(filepath.Join(dir, "checkpoint.json"))
			if err != nil {
				t.Fatal(err)
			}
			c := map[string]any{}
			if err := json.Unmarshal(data, &c); err != nil {
				t.Fatal(err)
			}
			c[extra] = "executing"
			put(t, dir, "checkpoint.json", c)
		}
		old := time.Now().Add(-48 * time.Hour)
		if err := os.Chtimes(dir, old, old); err != nil {
			t.Fatal(err)
		}
	}
	report, err := Cleanup(home, true)
	if err != nil || report.Eligible != 1 || report.Skipped != 2 {
		t.Fatal(report, err)
	}
	if _, err := os.Stat(original); !os.IsNotExist(err) {
		t.Fatal("unused worker still present", err)
	}
}
