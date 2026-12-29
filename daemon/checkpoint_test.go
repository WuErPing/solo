//go:build darwin || linux

package main

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/WuErPing/solo/daemon/internal/automation"
	"github.com/WuErPing/solo/protocol"
)

// Recover an actual re-exec child from the files left at four crash points.
// The fake CLI and verifier log every side effect in an isolated workspace.
func TestWorkerCheckpointRecovery(t *testing.T) {
	for _, phase := range []string{"before launch", "after reply", "after verification", "unknown", "stop before restart", "expired", "legacy"} {
		t.Run(phase, func(t *testing.T) {
			home, dir := t.TempDir(), t.TempDir()
			t.Setenv("SOLO_HOME", home)
			t.Setenv("HOME", home)
			bin := filepath.Join(home, "pi")
			t.Setenv("PI_PATH", bin)
			if err := os.WriteFile(bin, []byte(`#!/bin/sh
set -eu
echo sent >> prompts
echo '{"type":"session","id":"test"}'
echo '{"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":"complete"}]}}'
echo '{"type":"turn_end","message":{"role":"assistant","content":[{"type":"text","text":"complete"}]}}'
`), 0700); err != nil {
				t.Fatal(err)
			}
			job := protocol.StoredSchedule{ID: "test", Cwd: &dir, Prompt: "do once", Target: protocol.ScheduleTarget{Type: "provider", ProviderID: "pi"}}
			req := automation.WorkerRequest{Token: uuid.NewString(), Job: job, Plan: protocol.IdeaPlan{Cwd: dir, Provider: "pi", Attempts: 2, Check: "echo checked >> checks"}}
			if phase == "legacy" {
				req.Legacy = true
				req.Plan = protocol.IdeaPlan{}
			}
			if phase == "expired" {
				req.Deadline = time.Now().Add(-time.Second)
			}
			if err := automation.StageWorker(home, req); err != nil {
				t.Fatal(err)
			}
			path := automation.WorkerDir(home, req.Token)
			var wantPrompts, wantChecks string
			switch phase {
			case "before launch":
				wantPrompts, wantChecks = "sent\n", "checked\n"
			case "after reply", "after verification", "unknown", "legacy":
				func() {
					if phase == "unknown" {
						defer func() { _ = recover() }()
					}
					r := automation.RunWorkerTurn(path, req, func(ctx context.Context, _ string, _ automation.WorkerRequest) automation.RunResult {
						prior := automation.RunResult{Output: new("complete")}
						if req.Legacy {
							return prior
						}
						_, err := automation.Step(ctx, "executing", func() automation.RunResult {
							if phase == "unknown" {
								panic("crash before receipt")
							}
							return prior
						})
						if err != nil {
							t.Fatal(err)
						}
						if phase == "after verification" {
							if _, err := automation.Step(ctx, "verifying", func() map[string]bool { return map[string]bool{"Passed": true} }); err != nil {
								t.Fatal(err)
							}
						}
						return prior
					})
					if r.Error != nil {
						t.Fatal(*r.Error)
					}
				}()
				if phase == "after reply" {
					wantChecks = "checked\n"
				}
			case "stop before restart":
				if err := automation.StopWorker(home, req.Token); err != nil {
					t.Fatal(err)
				}
			}
			ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
			defer cancel()
			outcome, ok := automation.WaitWorker(ctx, home, req.Token, nil)
			if !ok {
				t.Fatal("worker failed to report")
			}
			switch phase {
			case "unknown":
				if outcome.Result.Activity == nil || outcome.Result.Activity.Phase != "executing" {
					t.Fatal("lost interrupted timeline")
				}
				if !outcome.Interrupted {
					t.Fatal("unknown side effect replayed")
				}
			case "stop before restart":
				if !outcome.Result.Stopped {
					t.Fatal("stop lost")
				}
			case "expired":
				if outcome.Result.Error == nil {
					t.Fatal("deadline lost")
				}
			default:
				if outcome.Result.Error != nil {
					t.Fatal(*outcome.Result.Error)
				}
				if outcome.Result.Output == nil || *outcome.Result.Output != "complete" {
					t.Fatalf("lost result: %+v", outcome)
				}
			}
			for name, want := range map[string]string{"prompts": wantPrompts, "checks": wantChecks} {
				got, err := os.ReadFile(filepath.Join(dir, name))
				if err != nil && !os.IsNotExist(err) {
					t.Fatal(err)
				}
				if string(got) != want {
					t.Errorf("%s=%q, want %q", name, got, want)
				}
			}
		})
	}
}
