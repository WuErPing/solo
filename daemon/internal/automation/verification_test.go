package automation

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/google/uuid"

	"github.com/WuErPing/solo/protocol"
)

const goodEvidence = `printf '{"runId":"%s","attempt":%s,"completed":true,"summary":"confirmed"}' "$SOLO_RUN_ID" "$SOLO_ATTEMPT"`

func configuredWorker(t *testing.T, v Verification) (string, WorkerRequest) {
	t.Helper()
	home, dir := t.TempDir(), t.TempDir()
	req := WorkerRequest{Token: uuid.NewString(), Job: protocol.StoredSchedule{ID: "idea-test", Cwd: &dir}, Plan: protocol.IdeaPlan{Cwd: dir}}
	p := &Projects{}
	p.Configure(Policy{Verification: map[string]Verification{"idea:test": v}}, nil)
	p.BindVerification(&req, "this-run")
	if err := StageWorker(home, req); err != nil {
		t.Fatal(err)
	}
	return WorkerDir(home, req.Token), req
}

func TestVerificationPolicyAndHostBinding(t *testing.T) {
	home := t.TempDir()
	file := filepath.Join(home, "scheduler.json")
	for _, bad := range []string{`{"verification":{"idea:x":{}}}`, `{"verification":{"bogus":{"preCheck":"true"}}}`, `{"verification":{"loop:x":{"preCheck":"  "}}}`, `{"verification":{"schedule:x":{"postCheck":"x\u0000"}}}`} {
		if err := os.WriteFile(file, []byte(bad), 0600); err != nil {
			t.Fatal(err)
		}
		if _, err := ReadPolicy(home); err == nil {
			t.Fatal("accepted", bad)
		}
	}
	if err := os.WriteFile(file, []byte(`{"verification":{"idea:x":{"preCheck":"local"},"schedule:x":{"postCheck":"check"},"loop:t":{"recoveryCheck":"prove"}}}`), 0600); err != nil {
		t.Fatal(err)
	}
	cfg, err := ReadPolicy(home)
	if err != nil {
		t.Fatal(err)
	}
	p := &Projects{}
	p.Configure(cfg, nil)
	req := WorkerRequest{Job: protocol.StoredSchedule{ID: "idea-x", Cwd: new(home)}}
	p.BindVerification(&req, "one")
	if req.Verification == nil || req.Verification.PreCheck != "local" || req.Verification.RunID != "one" {
		t.Fatal(req.Verification)
	}
	req.Job.ID = "x"
	req.Legacy = true
	p.BindVerification(&req, "two")
	if req.Verification == nil || req.Verification.PostCheck != "check" {
		t.Fatal(req.Verification)
	}
	req.Loop = &protocol.LoopRecord{TemplateID: "t", Cwd: home}
	p.BindVerification(&req, "three")
	if req.Verification == nil || req.Verification.RecoveryCheck != "prove" {
		t.Fatal(req.Verification)
	}
	(&Projects{}).BindVerification(&req, "other")
	if req.Verification != nil {
		t.Fatal("untrusted verification retained")
	}
}

func TestVerificationGatesAndEvidence(t *testing.T) {
	for _, tc := range []struct {
		name             string
		rules            Verification
		calls            int
		wantErr, notSent bool
	}{
		{"precheck", Verification{PreCheck: "echo private >&2; exit 42"}, 0, true, true},
		{"uncertain", Verification{PostCheck: "true"}, 1, true, false},
		{"stale", Verification{PostCheck: `echo '{"runId":"old","attempt":1,"completed":true}'`}, 1, true, false},
		{"wrong attempt", Verification{PostCheck: `echo '{"runId":"this-run","attempt":2,"completed":true}'`}, 1, true, false},
		{"bad exit", Verification{PostCheck: goodEvidence + "; exit 3"}, 1, true, false},
		{"confirmed", Verification{PreCheck: `test "$SOLO_TASK_KEY" = idea:test`, PostCheck: goodEvidence}, 1, false, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir, req := configuredWorker(t, tc.rules)
			calls := 0
			for range 2 {
				r := RunWorkerTurn(dir, req, func(context.Context, string, WorkerRequest) RunResult {
					calls++
					return RunResult{Output: new("report")}
				})
				if (r.Error != nil) != tc.wantErr || calls != tc.calls || r.Unsubmitted != tc.notSent {
					t.Fatalf("result=%+v calls=%d", r, calls)
				}
				if r.Error != nil && strings.Contains(*r.Error, "private") {
					t.Fatal("leaked diagnostic")
				}
			}
		})
	}
}

func TestVerificationOnLostProviderReply(t *testing.T) {
	for _, tc := range []struct {
		name, evidence string
		wantSuccess    bool
	}{
		{"confirmed", goodEvidence, true},
		{"wrong run", `echo '{"runId":"old","attempt":1,"completed":true}'`, false},
		{"wrong attempt", `echo '{"runId":"this-run","attempt":2,"completed":true}'`, false},
		{"missing", "false", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir, req := configuredWorker(t, Verification{RecoveryCheck: "echo probe >>probes; " + tc.evidence, PostCheck: goodEvidence})
			calls := 0
			turn := func(context.Context, string, WorkerRequest) RunResult {
				calls++
				panic("crash after provider submission")
			}
			func() { defer func() { _ = recover() }(); RunWorkerTurn(dir, req, turn) }()
			for range 2 {
				result := RunWorkerTurn(dir, req, turn)
				if (result.Error == nil) != tc.wantSuccess || calls != 1 || result.Unsubmitted {
					t.Fatalf("result=%+v calls=%d", result, calls)
				}
				if tc.wantSuccess && (result.Output == nil || *result.Output != "confirmed") {
					t.Fatal("receipt not imported")
				}
			}
			if probes, err := os.ReadFile(filepath.Join(req.Plan.Cwd, "probes")); err != nil || string(probes) != "probe\n" {
				t.Fatalf("unexpected diagnostics %q, %v", probes, err)
			}
		})
	}
}

func TestVerificationLiveErrorAndStop(t *testing.T) {
	for _, action := range []string{"lost", "stop", "never submitted"} {
		t.Run(action, func(t *testing.T) {
			dir, req := configuredWorker(t, Verification{RecoveryCheck: "echo probe >>probes; " + goodEvidence})
			result := RunWorkerTurn(dir, req, func(context.Context, string, WorkerRequest) RunResult {
				if action == "stop" {
					if err := Save(filepath.Join(dir, "stop"), true); err != nil {
						t.Fatal(err)
					}
				}
				return RunResult{Error: new("lost reply"), Unsubmitted: action == "never submitted"}
			})
			if result.Stopped != (action == "stop") || result.Unsubmitted != (action == "never submitted") {
				t.Fatal(result)
			}
			if _, err := os.Stat(filepath.Join(req.Plan.Cwd, "probes")); errors.Is(err, os.ErrNotExist) != (action != "lost") {
				t.Fatal("unexpected probe", err)
			}
			if action == "lost" && result.Error != nil {
				t.Fatal(*result.Error)
			}
		})
	}
}

func TestDiagnosticDoesNotAdvanceProgress(t *testing.T) {
	dir, req := configuredWorker(t, Verification{DiagnosticCheck: "exit 1"})
	synctest.Test(t, func(t *testing.T) {
		req.Verification.IdleMinutes = 1
		r := RunWorkerTurn(dir, req, func(ctx context.Context, _ string, _ WorkerRequest) RunResult {
			time.Sleep(3 * time.Minute)
			if ctx.Err() != nil {
				t.Errorf("implicit deadline %v", ctx.Err())
			}
			return RunResult{Output: new("late")}
		})
		a := ReadActivity(dir)
		CheckHealth(a, time.Now(), time.Minute)
		if r.Error != nil || a.Warning == "" || a.Phase != "executing" {
			t.Fatal(r, a)
		}
		count := 0
		for _, event := range a.Events {
			if event.Phase == "diagnostic failed" {
				count++
			}
		}
		if count != 1 {
			t.Fatalf("diagnostics %d %+v", count, a)
		}
	})
}

func TestVerificationRejectsWritablePolicy(t *testing.T) {
	home := t.TempDir()
	path := filepath.Join(home, "scheduler.json")
	if err := os.WriteFile(path, []byte(`{"verification":{"idea:run":{"preCheck":"true"}}}`), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(path, 0666); err != nil {
		t.Fatal(err)
	}
	if _, err := ReadPolicy(home); err == nil {
		t.Fatal("accepted commands writable by others")
	}
}

func TestVerificationEmptyReplyNeedsPositiveEvidence(t *testing.T) {
	dir, req := configuredWorker(t, Verification{RecoveryCheck: "false"})
	for range 2 {
		r := RunWorkerTurn(dir, req, func(context.Context, string, WorkerRequest) RunResult { return RunResult{Output: new("  ")} })
		if !r.Interrupted || r.Error == nil || r.Unsubmitted {
			t.Fatalf("unconfirmed empty reply became success: %+v", r)
		}
	}
}

func TestVerificationRejectsCorruptReceiptAndMissingCheck(t *testing.T) {
	for _, stage := range []string{"corrupt reply", "missing post-check"} {
		t.Run(stage, func(t *testing.T) {
			dir, req := configuredWorker(t, Verification{PostCheck: goodEvidence, RecoveryCheck: "touch probed; " + goodEvidence})
			calls := 0
			turn := func(context.Context, string, WorkerRequest) RunResult { calls++; return RunResult{Output: new("done")} }
			if r := RunWorkerTurn(dir, req, turn); r.Error != nil {
				t.Fatal(*r.Error)
			}
			file := filepath.Join(dir, "step-2.json")
			if stage == "missing post-check" {
				if err := os.Remove(file); err != nil {
					t.Fatal(err)
				}
			} else if err := os.WriteFile(filepath.Join(dir, "step-1.json"), []byte("{}"), 0600); err != nil {
				t.Fatal(err)
			}
			if r := RunWorkerTurn(dir, req, turn); r.Error == nil || r.Unsubmitted || calls != 1 {
				t.Fatal("failed to reject", r, calls)
			}
			if _, err := os.Stat(filepath.Join(req.Plan.Cwd, "probed")); !errors.Is(err, os.ErrNotExist) {
				t.Fatal("probed non-provider failure", err)
			}
		})
	}
}
