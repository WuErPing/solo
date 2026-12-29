package schedule

import (
	"path/filepath"
	"testing"
	"time"

	"github.com/WuErPing/solo/daemon/internal/taskdb"
	"github.com/WuErPing/solo/protocol"
)

func TestTaskDatabaseAcrossQueues(t *testing.T) {
	home := t.TempDir()
	db, err := taskdb.Open(home)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	open := func() *Store {
		st := NewStore(WithDatabase(db), WithDataPath(filepath.Join(home, "schedules.json")))
		if err := st.LoadError(); err != nil {
			t.Fatal(err)
		}
		return st
	}
	st := open()
	_, err = st.Ideas.Apply(protocol.IdeasRequest{Action: "enqueue", Title: "job", Prompt: "work", Plan: &protocol.IdeaPlan{Repeat: "now", Zone: "UTC", Cwd: home, Provider: "pi"}})
	if err != nil {
		t.Fatal(err)
	}
	for _, i := range st.Ideas.records {
		job, err := st.Ideas.claim(i, st.Ideas.now(), time.Time{}, "pi")
		if err != nil || job == nil {
			t.Fatal(err)
		}
		if err = st.Ideas.finish(i.ID, RunResult{Output: new("done")}); err != nil {
			t.Fatal(err)
		}
		rows, err := open().History("idea", i.ID, 0, 10)
		if err != nil || len(rows) != 1 || rows[0].Status != "completed" {
			t.Fatal(rows, err)
		}
	}
	job, err := st.Create(protocol.ScheduleCreateRequest{Prompt: "work", Cadence: protocol.ScheduleCadence{Type: "every", EveryMs: 1000}, Target: protocol.ScheduleTarget{Type: "provider", ProviderID: "pi"}})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.RecordRun(job.ID, RunResult{Output: new("stored")}); err != nil {
		t.Fatal(err)
	}
	reopened := open()
	if item, ok := reopened.Get(job.ID); !ok || len(item.Runs) != 1 || *item.Runs[0].Output != "stored" {
		t.Fatal(item)
	}
	if err := reopened.Delete(job.ID); err != nil {
		t.Fatal(err)
	}
	if _, ok := open().Get(job.ID); ok {
		t.Fatal("delete lost")
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err := st.Pause(job.ID); err == nil {
		t.Fatal("paused while storage unavailable")
	}
	if r, _ := st.Get(job.ID); r.Status != "active" {
		t.Fatal("failed write published")
	}
}

func TestLazyScheduleMaxRunsAndHydration(t *testing.T) {
	home := t.TempDir()
	db, err := taskdb.Open(home)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	open := func() *Store { return NewStore(WithDatabase(db), WithDataPath(filepath.Join(home, "schedules.json"))) }
	st := open()
	job, err := st.Create(protocol.ScheduleCreateRequest{Prompt: "work", Cadence: protocol.ScheduleCadence{Type: "every", EveryMs: 1000}, Target: protocol.ScheduleTarget{Type: "provider", ProviderID: "pi"}, MaxRuns: new(4)})
	if err != nil {
		t.Fatal(err)
	}
	for range 3 {
		if _, err := st.RecordRun(job.ID, RunResult{}); err != nil {
			t.Fatal(err)
		}
	}
	st = open()
	if len(st.schedules[job.ID].Runs) != 1 {
		t.Fatal("loaded historical bodies")
	}
	if all, ok := st.Get(job.ID); !ok || len(all.Runs) != 3 {
		t.Fatal("legacy history missing", all)
	}
	if _, err := st.RecordRun(job.ID, RunResult{}); err != nil {
		t.Fatal(err)
	}
	if all, ok := open().Get(job.ID); !ok || all.Status != "completed" || len(all.Runs) != 4 {
		t.Fatal("run count lost", all)
	}
}
