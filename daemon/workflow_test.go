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

	"github.com/google/uuid"

	"github.com/WuErPing/solo/daemon/internal/automation"
	"github.com/WuErPing/solo/daemon/internal/loop"
	"github.com/WuErPing/solo/daemon/internal/schedule"
	"github.com/WuErPing/solo/daemon/internal/taskdb"
	"github.com/WuErPing/solo/protocol"
)

// Exercise actual detached workers across all three stores. The one-hour
// fallback ensures that workflow edges must be released by committed events.
func TestDispatchWorkflowAcrossRestart(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("SOLO_HOME", home)
	t.Setenv("PI_PATH", filepath.Join(home, "pi"))
	if err := os.WriteFile(filepath.Join(home, "pi"), []byte(`#!/bin/sh
set -eu
echo "${PWD##*/}" >> "$SOLO_HOME/calls"
echo '{"type":"session","id":"test"}'
if [ "${PWD##*/}" = first ]; then
 until [ -f "$SOLO_HOME/go" ]; do sleep 0.05; done
fi
echo '{"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":"complete"}]}}'
echo '{"type":"turn_end","message":{"role":"assistant","content":[{"type":"text","text":"complete"}]}}'
`), 0700); err != nil {
		t.Fatal(err)
	}
	release := func() {
		if err := os.WriteFile(filepath.Join(home, "go"), nil, 0600); err != nil {
			t.Fatal(err)
		}
	}
	defer release()
	dir := func(name string) string {
		path := filepath.Join(home, name)
		if err := os.Mkdir(path, 0700); err != nil {
			t.Fatal(err)
		}
		return path
	}
	var db *taskdb.DB
	var st *schedule.Store
	var ls *loop.Store
	open := func() {
		var err error
		db, err = taskdb.Open(home)
		if err != nil {
			t.Fatal(err)
		}
		st = schedule.NewStore(schedule.WithTaskRecovery(), schedule.WithDatabase(db), schedule.WithDataPath(filepath.Join(home, "schedules.json")))
		ls = loop.NewStore(loop.WithDatabase(db), loop.WithDataPath(filepath.Join(home, "loops.json")))
		if st.LoadError() != nil || ls.LoadError() != nil {
			t.Fatal(st.LoadError(), ls.LoadError())
		}
	}
	open()
	add := func(name string) string {
		id := uuid.NewString()
		_, err := st.Ideas.Apply(protocol.IdeasRequest{Action: "enqueue", ID: id, Title: name, Prompt: name, Plan: &protocol.IdeaPlan{Cwd: dir(name), Zone: "UTC", Provider: "auto", Repeat: "interval", IntervalMinutes: 60}})
		if err != nil {
			t.Fatal(err)
		}
		return "idea:" + id
	}
	a, d := add("first"), add("last")
	j, err := st.Create(protocol.ScheduleCreateRequest{Prompt: "legacy", Cwd: new(dir("legacy")), Cadence: protocol.ScheduleCadence{Type: "every", EveryMs: 3600000}, Target: protocol.ScheduleTarget{Type: "provider", ProviderID: "pi"}})
	if err != nil {
		t.Fatal(err)
	}
	l, err := ls.Create(protocol.LoopRunRequest{Cwd: dir("loop"), Prompt: "check", Provider: new("pi"), VerifyChecks: []string{"true"}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = ls.SetStatus(l.ID, loop.StatusSucceeded, nil); err != nil {
		t.Fatal(err)
	}
	b, c := "schedule:"+j.ID, "loop:"+l.TemplateID
	cfg := automation.Policy{DailyRuns: map[string]int{"pi": 4}, AutoRoutes: map[string][]automation.Route{a: {{Provider: "pi"}}, d: {{Provider: "pi"}}},
		Workflows: map[string]map[string][]string{"refresh": {a: {}, b: {a}, c: {a}, d: {b, c}}}}
	start := func(first bool) func() {
		if err := st.ConfigureScheduler(cfg, nil); err != nil {
			t.Fatal(err)
		}
		p := st.Projects()
		if err := p.OpenControl(home); err != nil {
			t.Fatal(err)
		}
		eng := loop.NewEngine(ls, nil, slog.Default())
		eng.Projects = p
		eng.WorkerHome = home
		flows, err := automation.OpenWorkflows(home, cfg, func(key, rev, id string) error {
			if key == c {
				return eng.StartManual(l.TemplateID, rev, id, false)
			}
			return st.StartManual(key, rev, id, false)
		}, func(key, id string) string {
			if key == c {
				return ls.RunStatus(l.TemplateID, id)
			}
			return st.RunStatus(key, id)
		})
		if err != nil {
			t.Fatal(err)
		}
		p.Flows = flows
		if first {
			rows, err := st.Overview(ls.ListTemplates())
			if err != nil {
				t.Fatal(err)
			}
			ls.Decorate(rows)
			if err = flows.Start("refresh", "", rows); err != nil {
				t.Fatal(err)
			}
		}
		ctx, cancel := context.WithCancel(t.Context())
		ex := schedule.NewExecutor(st, noInlineRunner{}, time.Hour, slog.Default())
		eng.Start(ctx)
		ex.Start(ctx)
		ex.StartIdeas(ctx, noInlineRunner{}, nil)
		return func() {
			cancel()
			ex.Wait()
			eng.Stop()
			if err := db.Close(); err != nil {
				t.Error(err)
			}
		}
	}
	wait := func(check func() bool) {
		t.Helper()
		until := time.Now().Add(60 * time.Second)
		for !check() {
			if time.Now().After(until) {
				t.Fatal("workflow stalled", st.Projects().Flows.List())
			}
			time.Sleep(25 * time.Millisecond)
		}
	}
	calls := func() string { data, _ := os.ReadFile(filepath.Join(home, "calls")); return string(data) }
	stop := start(true)
	wait(func() bool { return calls() == "first\n" })
	if err := st.Projects().SetMode("draining"); err != nil {
		t.Fatal(err)
	}
	stop()
	open()
	defer start(false)()
	release()
	wait(func() bool { return st.Projects().Mode() == "drained" })
	if calls() != "first\n" {
		t.Fatal("lost drain", calls())
	}
	if err := st.Projects().SetMode("active"); err != nil {
		t.Fatal(err)
	}
	wait(func() bool {
		summary := st.Projects().Flows.List()[0]
		if summary.Status == "failed" {
			t.Fatal(summary)
		}
		return summary.Status == "succeeded"
	})
	names := strings.Fields(calls())
	if len(names) != 4 || names[0] != "first" || names[3] != "last" || names[1] == names[2] {
		t.Fatal("duplicate or out of order", names)
	}
	if stats := st.Projects().Snapshot().Providers; len(stats) != 1 || stats[0].Reserved != 4 || stats[0].Succeeded != 4 {
		t.Fatal(stats)
	}
}
