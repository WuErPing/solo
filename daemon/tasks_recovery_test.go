//go:build darwin || linux

package main

import (
	"context"
	"log/slog"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/WuErPing/solo/daemon/internal/loop"
	"github.com/WuErPing/solo/daemon/internal/schedule"
	"github.com/WuErPing/solo/protocol"
)

// Run the actual child executable with a controlled provider. All work,
// including verification, stays in the temporary project.
func TestTaskRecoveryAcrossSchedulers(t *testing.T) {
	for _, kind := range []string{"verified", "legacy", "loop", "loop stop"} {
		t.Run(kind, func(t *testing.T) {
			home, dir := t.TempDir(), t.TempDir()
			t.Setenv("SOLO_HOME", home)
			t.Setenv("HOME", home)
			bin := filepath.Join(home, "pi")
			t.Setenv("PI_PATH", bin)
			err := os.WriteFile(bin, []byte(`#!/bin/sh
set -eu
echo call >> calls
echo '{"type":"session","id":"test"}'
until [ -f release ]; do sleep 0.05; done
echo '{"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":"complete"}]}}'
echo '{"type":"turn_end","message":{"role":"assistant","content":[{"type":"text","text":"complete"}]}}'
`), 0700)
			if err != nil {
				t.Fatal(err)
			}
			release := func() {
				if err := os.WriteFile(filepath.Join(dir, "release"), nil, 0600); err != nil {
					t.Error(err)
				}
			}
			defer release()
			wait := func(done func() bool) {
				t.Helper()
				limit := time.Now().Add(60 * time.Second)
				for !done() {
					if time.Now().After(limit) {
						t.Fatal("timed out waiting for " + kind)
					}
					time.Sleep(30 * time.Millisecond)
				}
			}
			var st *schedule.Store
			var ls *loop.Store
			var eng *loop.Engine
			var id string
			open := func() {
				st = schedule.NewStore(schedule.WithDataPath(filepath.Join(home, "schedules.json")), schedule.WithTaskRecovery())
				ls = loop.NewStore(loop.WithDataPath(filepath.Join(home, "loops.json")), loop.WithLogPath(filepath.Join(home, "logs")))
				eng = loop.NewEngine(ls, nil, slog.Default())
				eng.Projects = st.Projects()
				eng.WorkerHome = home
			}
			start := func() func() {
				ctx, cancel := context.WithCancel(t.Context())
				eng.Start(ctx)
				ex := schedule.NewExecutor(st, noInlineRunner{}, time.Hour, slog.Default())
				ex.Start(ctx)
				ex.StartIdeas(ctx, noInlineRunner{}, nil)
				return func() { cancel(); ex.Wait(); eng.Stop() }
			}
			open()
			switch kind {
			case "verified":
				p := protocol.IdeaPlan{Cwd: dir, Zone: "UTC", Provider: "pi", Repeat: "now", Attempts: 2, Check: "echo checked >> verified; test ! -f second && touch second && exit 1; exit 0"}
				if _, err := st.Ideas.Apply(protocol.IdeasRequest{Action: "enqueue", Title: "task", Prompt: "work", Plan: &p}); err != nil {
					t.Fatal(err)
				}
			case "legacy":
				job, err := st.Create(protocol.ScheduleCreateRequest{Cwd: &dir, Prompt: "task", Target: protocol.ScheduleTarget{Type: "provider", ProviderID: "pi"}, Cadence: protocol.ScheduleCadence{Type: "every", EveryMs: 1}, MaxRuns: new(1)})
				if err != nil {
					t.Fatal(err)
				}
				id = job.ID
				time.Sleep(5 * time.Millisecond)
			default:
				rec, err := ls.Create(protocol.LoopRunRequest{Cwd: dir, Prompt: "loop", Provider: new("pi"), VerifyChecks: []string{"echo checked >> verified"}}, nil)
				if err != nil {
					t.Fatal(err)
				}
				id = rec.ID
			}
			stop := start()
			calls := filepath.Join(dir, "calls")
			wait(func() bool { _, err := os.Stat(calls); return err == nil })
			stop()
			open()
			finish := start()
			defer finish()
			if unlock, ok := st.Projects().Try(dir); ok {
				unlock()
				t.Fatal("lost project lock after restart")
			}
			if kind == "loop stop" {
				if _, err := ls.Stop(id); err != nil {
					t.Fatal(err)
				}
			} else {
				release()
			}
			expected := "call\n"
			switch kind {
			case "verified":
				expected += "call\n"
				wait(func() bool {
					items, err := st.Ideas.Apply(protocol.IdeasRequest{Action: "list"})
					if err != nil {
						t.Fatal(err)
					}
					i := items[0]
					if i.Task.Status == "running" {
						return false
					}
					if len(i.Runs) != 1 || i.Runs[0].Status != "completed" || len(i.Runs[0].Attempts) != 2 || i.Runs[0].Attempts[0].Status != "rejected" || i.Runs[0].Attempts[1].Status != "passed" {
						t.Fatalf("lost verification %+v", i)
					}
					return true
				})
			case "legacy":
				wait(func() bool {
					s, _ := st.Get(id)
					if s.Runs[0].Status == "running" {
						return false
					}
					if len(s.Runs) != 1 || s.Status != "completed" || s.Runs[0].Status != "succeeded" || *s.Runs[0].Output != "complete" {
						t.Fatalf("bad legacy result %+v", s)
					}
					return true
				})
			default:
				wait(func() bool {
					r, _ := ls.Get(id)
					if r.Status == "running" {
						return false
					}
					if kind == "loop stop" {
						if r.Status != "stopped" || len(r.Iterations) > 0 && r.Iterations[0].Status == "running" {
							t.Fatal("stop lost", r.Status)
						}
					} else if r.Status != "succeeded" || len(r.Iterations) != 1 || len(r.Iterations[0].VerifyChecks) != 1 || !r.Iterations[0].VerifyChecks[0].Passed {
						t.Fatalf("loop lost result %+v", r)
					}
					return true
				})
			}
			if got, err := os.ReadFile(calls); err != nil || string(got) != expected {
				t.Fatalf("calls %q, want %q, %v", got, expected, err)
			}
		})
	}
}
