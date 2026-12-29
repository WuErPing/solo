//go:build darwin || linux

package main

import (
	"context"
	"log/slog"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/WuErPing/solo/daemon/internal/schedule"
	"github.com/WuErPing/solo/protocol"
)

func TestMain(m *testing.M) {
	if len(os.Args) == 2 && os.Args[1] == "--idea-worker" {
		main()
		return
	}
	os.Exit(m.Run())
}

type noInlineRunner struct{}

func (noInlineRunner) Run(protocol.StoredSchedule) schedule.RunResult {
	err := "unexpected inline turn"
	return schedule.RunResult{Error: &err}
}

// A real child owns the ACP pipes. Replace the entire scheduler and its
// store under it, using a local fake Kimi that records every prompt.
func TestIdeaSurvivesDaemonRestart(t *testing.T) {
	for _, scenario := range []string{"running", "finished offline", "stop after restart"} {
		t.Run(scenario, func(t *testing.T) {
			home, dir := t.TempDir(), t.TempDir()
			t.Setenv("SOLO_HOME", home)
			t.Setenv("HOME", home)
			bin := filepath.Join(home, "kimi")
			t.Setenv("KIMI_CODE_PATH", bin)
			err := os.WriteFile(bin, []byte(`#!/bin/sh
set -eu
read -r msg
echo '{"id":1,"result":{"protocolVersion":1}}'
read -r msg
echo '{"id":2,"result":{"sessionId":"test"}}'
read -r msg
echo '{"id":3,"result":{}}'
read -r msg
echo sent >>calls
echo '{"method":"session/update","params":{"sessionId":"test","update":{"sessionUpdate":"tool_call","toolCallId":"a","status":"in_progress","rawInput":{"run_in_background":true}}}}'
echo '{"method":"session/update","params":{"sessionId":"test","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"started"}}}}'
echo '{"id":4,"result":{"stopReason":"end_turn"}}'
echo '{"method":"session/update","params":{"sessionId":"test","update":{"sessionUpdate":"usage_update","used":1}}}'
while ! test -f release; do sleep 0.05; done
printf '%s\n' '{"method":"session/update","params":{"sessionId":"test","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"SOLO_RUN: checked\nSOLO_RESULT: recovered"}}}}'
echo '{"method":"session/update","params":{"sessionId":"test","update":{"sessionUpdate":"usage_update","used":2}}}'
`), 0700)
			if err != nil {
				t.Fatal(err)
			}
			unblock := func() {
				if err := os.WriteFile(filepath.Join(dir, "release"), nil, 0600); err != nil {
					t.Error(err)
				}
			}
			defer unblock()
			open := func() *schedule.Store {
				return schedule.NewStore(schedule.WithTaskRecovery(), schedule.WithDataPath(filepath.Join(home, "schedules.json")))
			}
			store := open()
			apply := func(req protocol.IdeasRequest) protocol.Idea {
				t.Helper()
				items, err := store.Ideas.Apply(req)
				if err != nil || len(items) != 1 {
					t.Fatalf("%v %v", items, err)
				}
				return items[0]
			}
			list := protocol.IdeasRequest{Action: "list"}
			wait := func(check func() bool) {
				t.Helper()
				until := time.Now().Add(60 * time.Second)
				for !check() {
					if time.Now().After(until) {
						t.Fatalf("timed out, item: %+v", apply(list))
					}
					time.Sleep(25 * time.Millisecond)
				}
			}
			start := func() func() {
				ctx, cancel := context.WithCancel(t.Context())
				ex := schedule.NewExecutor(store, noInlineRunner{}, time.Second, slog.Default())
				ex.StartIdeas(ctx, noInlineRunner{}, func(context.Context, bool) []protocol.UsageQuotaSnapshot {
					used := 12.0
					return []protocol.UsageQuotaSnapshot{{Provider: "kimi", Quotas: []protocol.UsageQuota{{Name: "weekly", UsedPct: &used}}}}
				})
				return func() { cancel(); ex.Wait() }
			}
			p := protocol.IdeaPlan{Cwd: dir, Repeat: "now", Zone: "UTC", Provider: "kimi", TimeoutMinutes: 1}
			apply(protocol.IdeasRequest{Action: "enqueue", Title: "probe", Prompt: "test", Plan: &p})
			stop := start()
			defer stop()
			calls := filepath.Join(dir, "calls")
			wait(func() bool { _, err := os.Stat(calls); return err == nil })
			stop()
			current := apply(list)
			if current.Task.Status != "running" || current.Task.WorkerID == "" {
				t.Fatalf("lost worker: %+v", current)
			}
			runDir := filepath.Join(home, "idea-runs", current.Task.WorkerID)
			if scenario == "finished offline" {
				unblock()
				wait(func() bool { _, err := os.Stat(filepath.Join(runDir, "result.json")); return err == nil })
			}
			store = open()
			if release, ok := store.Projects().Try(dir); ok {
				release()
				t.Fatal("lost project lock")
			}
			defer start()()
			want := "completed"
			if scenario == "stop after restart" {
				want = "stopped"
				apply(protocol.IdeasRequest{Action: "stop", ID: current.ID, Version: current.Version})
			} else {
				unblock()
			}
			wait(func() bool { return apply(list).Task.Status != "running" })
			got := apply(list)
			b, err := os.ReadFile(calls)
			if err != nil || string(b) != "sent\n" || got.Task.WorkerID != "" || got.Task.Status != want || len(got.Runs) != 1 || (want == "completed" && got.Runs[0].Summary != "recovered") {
				t.Fatalf("calls %q, %v, got %+v", b, err, got)
			}
			if _, err := os.Stat(runDir); !os.IsNotExist(err) {
				t.Fatalf("worker data left after commit: %v", err)
			}
		})
	}
}
