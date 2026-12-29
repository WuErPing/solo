package loop

import (
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/WuErPing/solo/daemon/internal/taskdb"
	"github.com/WuErPing/solo/protocol"
)

func TestTaskDatabaseTemplates(t *testing.T) {
	home := t.TempDir()
	db, err := taskdb.Open(home)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	open := func() *Store {
		st := NewStore(WithDatabase(db), WithDataPath(filepath.Join(home, "loops.json")))
		if err := st.LoadError(); err != nil {
			t.Fatal(err)
		}
		return st
	}
	s := open()
	job, err := s.Create(protocol.LoopRunRequest{Prompt: "run", Cwd: home, Provider: new("pi")}, nil)
	if err != nil {
		t.Fatal(err)
	}
	instance, err := s.CreateInstance(job.TemplateID, protocol.LoopRunRequest{}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.Stop(job.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Stop(instance.ID); err != nil {
		t.Fatal(err)
	}
	again := open()
	rows, err := db.History("loop", job.TemplateID, 0, 5)
	if err != nil || len(rows) != 2 || rows[0].Status != "stopped" {
		t.Fatal(rows, err)
	}
	if err := again.DeleteTemplate(job.TemplateID); err != nil {
		t.Fatal(err)
	}
	rows, err = db.History("loop", job.TemplateID, 0, 5)
	if err != nil || len(rows) != 0 || len(open().List()) != 0 {
		t.Fatal(rows, err)
	}
}

func TestSQLFailureKeepsLoopState(t *testing.T) {
	home := t.TempDir()
	db, err := taskdb.Open(home)
	if err != nil {
		t.Fatal(err)
	}
	s := NewStore(WithDatabase(db), WithDataPath(filepath.Join(home, "loops.json")))
	req := protocol.LoopRunRequest{Prompt: "job", Provider: new("pi")}
	job, err := s.Create(req, nil)
	if err != nil {
		t.Fatal(err)
	}
	id := job.ID
	if err := s.AppendIteration(id, protocol.LoopIterationRecord{Index: 1, Status: "running"}); err != nil {
		t.Fatal(err)
	}
	before, _ := s.Get(id)
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	mutations := []func() error{
		func() error { _, err := s.Create(req, nil); return err },
		func() error { _, err := s.Update(id, UpdateInput{Name: new("bad")}); return err },
		func() error { _, err := s.Stop(id); return err },
		func() error { return s.AppendIteration(id, protocol.LoopIterationRecord{Index: 2}) },
		func() error { return s.UpdateIteration(id, protocol.LoopIterationRecord{Index: 1, Status: "failed"}) },
		func() error { return s.AppendLog(id, protocol.LoopLogEntry{Text: "ignored"}) },
		func() error { _, err := s.SetStatus(id, StatusFailed, new("ignored")); return err },
	}
	for index, apply := range mutations {
		if err := apply(); err == nil {
			t.Fatal("unexpected success", index)
		}
		after, ok := s.Get(id)
		if !ok || len(s.List()) != 1 || !reflect.DeepEqual(before, after) {
			t.Errorf("failed mutation %d leaked", index)
		}
	}
}

func TestTaskDatabasePreservesTemplateDependencies(t *testing.T) {
	home := t.TempDir()
	db, err := taskdb.Open(home)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	open := func() *Store { return NewStore(WithDatabase(db), WithDataPath(filepath.Join(home, "loops.json"))) }
	st := open()
	for _, prompt := range []string{"build", "deploy"} {
		job, err := st.Create(protocol.LoopRunRequest{Prompt: prompt, Cwd: home, Provider: new("pi")}, nil)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := st.Stop(job.ID); err != nil {
			t.Fatal(err)
		}
	}
	if got := open().ListTemplates(); len(got) != 2 {
		t.Fatal("distinct dependencies collapsed by shared name and project", got)
	}
}

func TestLegacyLoopLogsMigrateOnceAfterError(t *testing.T) {
	home := t.TempDir()
	path := filepath.Join(home, "loops.json")
	logs := filepath.Join(home, "logs")
	worker := NewStore(WithDataPath(path))
	job, err := worker.Create(protocol.LoopRunRequest{Prompt: "job", Provider: new("pi")}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := worker.AppendLog(job.ID, protocol.LoopLogEntry{Text: "kept"}); err != nil {
		t.Fatal(err)
	}
	db, err := taskdb.Open(home)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if err := os.WriteFile(logs, []byte("blocked"), 0600); err != nil {
		t.Fatal(err)
	}
	open := func() *Store { return NewStore(WithDatabase(db), WithDataPath(path), WithLogPath(logs)) }
	st := open()
	if st.LoadError() == nil {
		t.Fatal("silently discarded logs")
	}
	loops, err := db.Loops()
	if err != nil || len(loops[job.ID].Logs) != 2 {
		t.Fatal("partial migration", loops, err)
	}
	if err := os.Remove(logs); err != nil {
		t.Fatal(err)
	}
	if err := st.appendLogToFile(job.ID, job.Logs[0]); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		again := open()
		if err := again.LoadError(); err != nil {
			t.Fatal(err)
		}
		r, ok := again.Get(job.ID)
		if !ok || len(r.Logs) != 2 || r.Logs[1].Text != "kept" {
			t.Fatal("lost or duplicated logs", r)
		}
	}
	if got := truncateString(strings.Repeat("界", 2048), 4096); len(got) > 4096 || !utf8.ValidString(got) {
		t.Fatal("truncation exceeded budget")
	}
}
