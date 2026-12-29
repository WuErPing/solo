//go:build darwin || linux

package main

import (
	"context"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/WuErPing/solo/daemon/internal/automation"
	"github.com/WuErPing/solo/daemon/internal/schedule"
	"github.com/WuErPing/solo/daemon/internal/taskdb"
	"github.com/WuErPing/solo/protocol"
)

// Two independent task stores share only a private spool. The actual child
// executable and a local fake provider exercise the backup's own working dir.
func TestStandbyOfflinePrimaryCollectsOneRun(t *testing.T) {
	primary, backup, spool := t.TempDir(), t.TempDir(), t.TempDir()
	work := func() string {
		path, err := filepath.EvalSymlinks(t.TempDir())
		if err != nil {
			t.Fatal(err)
		}
		return path
	}
	first, other := work(), work()
	write := func(path, contents string) {
		if err := os.WriteFile(path, []byte(contents), 0700); err != nil {
			t.Fatal(err)
		}
	}
	write(filepath.Join(spool, ".solo-standby"), "test")
	bin := filepath.Join(backup, "pi")
	write(bin, `#!/bin/sh
set -eu
echo job >> calls
echo '{"type":"session","id":"test"}'
echo '{"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":"backup report"}]}}'
echo '{"type":"turn_end","message":{"role":"assistant","content":[{"type":"text","text":"backup report"}]}}'
`)
	t.Setenv("SOLO_HOME", backup)
	t.Setenv("HOME", backup)
	t.Setenv("PI_PATH", bin)
	open := func(home string) *schedule.Store {
		db, err := taskdb.Open(home)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = db.Close() })
		return schedule.NewStore(schedule.WithDataPath(filepath.Join(home, "schedules.json")), schedule.WithTaskRecovery(), schedule.WithDatabase(db))
	}
	a, b := open(primary), open(backup)
	job, err := a.Create(protocol.ScheduleCreateRequest{Prompt: "offline test", Cwd: &first, Target: protocol.ScheduleTarget{Type: "provider", ProviderID: "pi"}, Cadence: protocol.ScheduleCadence{Type: "every", EveryMs: 5000}, MaxRuns: new(1)})
	if err != nil {
		t.Fatal(err)
	}
	config := map[string]any{"directory": spool, "cluster": "test", "graceSeconds": 10, "bindings": []map[string]any{{
		"task": "schedule:" + job.ID, "primary": "first", "backup": "other", "primaryCwd": first, "backupCwd": other, "providers": []string{"pi"}, "secret": strings.Repeat("ab", 32),
	}}}
	for host, home := range map[string]string{"first": primary, "other": backup} {
		if err := automation.Save(filepath.Join(home, "standby.json"), config); err != nil {
			t.Fatal(err)
		}
		store := a
		if host == "other" {
			store = b
		}
		if err := store.ConfigureStandby(home, host); err != nil {
			t.Fatal(err)
		}
	}
	start := func(store *schedule.Store) func() {
		ctx, cancel := context.WithCancel(t.Context())
		ex := schedule.NewExecutor(store, noInlineRunner{}, 100*time.Millisecond, slog.Default())
		ex.StartStandby(ctx, nil)
		ex.Start(ctx)
		return func() { cancel(); ex.Wait() }
	}
	wait := func(predicate func() bool) {
		t.Helper()
		deadline := time.Now().Add(time.Minute)
		for !predicate() {
			if time.Now().After(deadline) {
				t.Fatal("standby timed out")
			}
			time.Sleep(30 * time.Millisecond)
		}
	}
	stop := start(a)
	defer stop()
	wait(func() bool { files, _ := filepath.Glob(filepath.Join(spool, "*.json")); return len(files) == 1 })
	stop()
	defer start(b)()
	wait(func() bool { _, err := os.Stat(filepath.Join(other, "calls")); return err == nil })
	defer start(a)()
	wait(func() bool { s, _ := a.Get(job.ID); return len(s.Runs) > 0 })
	got, _ := a.Get(job.ID)
	if len(got.Runs) != 1 || got.Status != "completed" || got.Runs[0].Status != "succeeded" || got.Runs[0].Output == nil || *got.Runs[0].Output != "backup report" {
		t.Fatalf("wrong imported result %+v", got)
	}
	if data, err := os.ReadFile(filepath.Join(other, "calls")); err != nil || string(data) != "job\n" {
		t.Fatal("duplicate or missing backup run", err)
	}
	if _, err := os.Stat(filepath.Join(first, "calls")); !os.IsNotExist(err) {
		t.Fatal("primary also executed")
	}
}
