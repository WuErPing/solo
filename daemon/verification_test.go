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
	"github.com/WuErPing/solo/daemon/internal/loop"
	"github.com/WuErPing/solo/protocol"
)

func TestWorkerRecoversFromBoundEvidence(t *testing.T) {
	for _, kind := range []string{"idea", "schedule", "loop"} {
		t.Run(kind, func(t *testing.T) {
			home, dir := t.TempDir(), t.TempDir()
			t.Setenv("SOLO_HOME", home)
			t.Setenv("HOME", home)
			t.Setenv("PI_PATH", filepath.Join(home, "missing"))
			id := uuid.NewString()
			check := "echo verify >>log"
			req := automation.WorkerRequest{Token: uuid.NewString(), Job: protocol.StoredSchedule{ID: "idea-x", Cwd: &dir, Target: protocol.ScheduleTarget{Type: "provider", ProviderID: "pi"}}, Plan: protocol.IdeaPlan{Cwd: dir, Provider: "pi", Attempts: 2, Check: check}}
			if kind == "schedule" {
				req.Job.ID = "x"
				req.Legacy = true
				req.Plan = protocol.IdeaPlan{}
			}
			if kind == "loop" {
				job, err := loop.NewStore().Create(protocol.LoopRunRequest{Cwd: dir, Provider: new("pi"), Prompt: "task", VerifyChecks: []string{check}}, nil)
				if err != nil {
					t.Fatal(err)
				}
				job.WorkerID = req.Token
				job.TemplateID = "x"
				req.Loop = job
				id = job.ID
			}
			p := &automation.Projects{}
			probe := `echo "$SOLO_CHECK_PHASE" >> log; cat proof`
			p.Configure(automation.Policy{Verification: map[string]automation.Verification{kind + ":x": {PreCheck: "echo prepare >>log", RecoveryCheck: probe, PostCheck: probe}}}, nil)
			p.BindVerification(&req, id)
			if err := automation.StageWorker(home, req); err != nil {
				t.Fatal(err)
			}
			path := automation.WorkerDir(home, req.Token)
			// The remote service applied this operation, but Solo did not get a reply.
			crash := func() automation.RunResult {
				if err := os.WriteFile(filepath.Join(dir, "proof"), []byte(`{"completed":true,"runId":"`+id+`","attempt":1}`), 0600); err != nil {
					t.Fatal(err)
				}
				panic("lost provider reply")
			}
			func() {
				defer func() { _ = recover() }()
				automation.RunWorkerTurn(path, req, func(ctx context.Context, _ string, _ automation.WorkerRequest) automation.RunResult {
					if req.Legacy {
						return crash()
					}
					_, _ = automation.ProviderResult(ctx, crash)
					t.Fatal("provider should have run")
					return automation.RunResult{}
				})
			}()
			ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
			defer cancel()
			r, ok := automation.WaitWorker(ctx, home, req.Token, nil)
			if !ok || r.Interrupted || r.Result.Error != nil || r.Result.Stopped {
				t.Fatalf("recovery did not complete %+v", r)
			}
			if kind == "loop" && (r.Result.Loop == nil || r.Result.Loop.Status != "succeeded") {
				t.Fatalf("loop did not complete %+v", r.Result.Loop)
			}
			want := "prepare\nrecovery-check\nverify\npost-check\n"
			if kind == "schedule" {
				want = "prepare\nrecovery-check\npost-check\n"
			}
			if b, err := os.ReadFile(filepath.Join(dir, "log")); err != nil || string(b) != want {
				t.Fatalf("unexpected stages %q %v", b, err)
			}
		})
	}
}

func TestWorkerExportsCurrentAttemptToProvider(t *testing.T) {
	home, dir := t.TempDir(), t.TempDir()
	t.Setenv("SOLO_HOME", home)
	t.Setenv("HOME", home)
	bin := filepath.Join(home, "pi")
	t.Setenv("PI_PATH", bin)
	if err := os.WriteFile(bin, []byte(`#!/bin/sh
set -eu
echo "$SOLO_TASK_KEY" "$SOLO_RUN_ID" "$SOLO_ATTEMPT" >> attempts
printf '{"completed":true,"runId":"%s","attempt":%s}' "$SOLO_RUN_ID" "$SOLO_ATTEMPT" > proof
echo '{"type":"session","id":"test"}'
echo '{"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":"complete"}]}}'
echo '{"type":"turn_end","message":{"role":"assistant","content":[{"type":"text","text":"complete"}]}}'
`), 0700); err != nil {
		t.Fatal(err)
	}
	req := automation.WorkerRequest{Token: uuid.NewString(), Job: protocol.StoredSchedule{ID: "idea-x", Prompt: "do", Cwd: &dir, Target: protocol.ScheduleTarget{Type: "provider", ProviderID: "pi"}}, Plan: protocol.IdeaPlan{Cwd: dir, Provider: "pi", Attempts: 2, Check: "test $(wc -l < attempts) -ge 2"}}
	req.Verification = &automation.RunVerification{RunID: "test", TaskKey: "idea:x", Cwd: dir, Verification: automation.Verification{PostCheck: "cat proof"}}
	if err := automation.StartWorker(home, req); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	r, ok := automation.WaitWorker(ctx, home, req.Token, nil)
	if !ok || r.Result.Error != nil {
		t.Fatal("did not obtain proof", r)
	}
	data, err := os.ReadFile(filepath.Join(dir, "attempts"))
	if err != nil || string(data) != "idea:x test 1\nidea:x test 2\n" {
		t.Fatalf("attempt metadata %q %v", data, err)
	}
}
