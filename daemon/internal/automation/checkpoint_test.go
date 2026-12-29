package automation

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"syscall"
	"testing"
	"testing/synctest"
	"time"

	"github.com/google/uuid"

	"github.com/WuErPing/solo/protocol"
)

func prepared(t *testing.T) (string, WorkerRequest) {
	t.Helper()
	home := t.TempDir()
	req := WorkerRequest{Token: uuid.NewString(), Job: protocol.StoredSchedule{ID: "id", Prompt: "do once"}}
	if err := StageWorker(home, req); err != nil {
		t.Fatal(err)
	}
	return WorkerDir(home, req.Token), req
}

func openTestCheckpoint(t *testing.T, dir string, req WorkerRequest) context.Context {
	t.Helper()
	ctx, err := withCheckpoint(t.Context(), dir, req.Token)
	if err != nil {
		t.Fatal(err)
	}
	return ctx
}

func TestResumeAtVerification(t *testing.T) {
	dir, req := prepared(t)
	calls := 0
	work := func() RunResult { calls++; return RunResult{Output: new("saved report")} }
	ctx := openTestCheckpoint(t, dir, req)
	if _, err := Step(ctx, "executing", work); err != nil {
		t.Fatal(err)
	}
	ctx = openTestCheckpoint(t, dir, req)
	result, err := Step(ctx, "executing", work)
	if err != nil || *result.Output != "saved report" || calls != 1 {
		t.Fatalf("repeated invocation: %v %v", calls, err)
	}
	code, err := Step(ctx, "verifying", func() int { return 19 })
	if err != nil || code != 19 {
		t.Fatal(code, err)
	}
	ctx = openTestCheckpoint(t, dir, req)
	if _, err = Step(ctx, "executing", work); err != nil {
		t.Fatal(err)
	}
	code, err = Step(ctx, "verifying", func() int { t.Fatal("repeated verification"); return 0 })
	if err != nil || code != 19 || calls != 1 {
		t.Fatal(code, err, calls)
	}
}

func TestCrashInExternalCallNeverReplays(t *testing.T) {
	dir, req := prepared(t)
	ctx := openTestCheckpoint(t, dir, req)
	func() {
		defer func() { _ = recover() }()
		_, _ = Step(ctx, "executing", func() int { panic("simulated crash") })
	}()
	if _, err := withCheckpoint(t.Context(), dir, req.Token); err == nil {
		t.Fatal("reopened a turn with unknown side effects")
	}
}

func TestMissingOrInvalidCheckpointStopsRecovery(t *testing.T) {
	dir, req := prepared(t)
	ctx := openTestCheckpoint(t, dir, req)
	_, err := Step(ctx, "executing", func() int { return 1 })
	if err != nil {
		t.Fatal(err)
	}
	if _, err = withCheckpoint(t.Context(), dir, uuid.NewString()); err == nil {
		t.Fatal("wrong token")
	}
	ctx = openTestCheckpoint(t, dir, req)
	if _, err = Step(ctx, "verifying", func() int { t.Fatal("diverged replay"); return 2 }); err == nil {
		t.Fatal("wrong stage")
	}
	if err = os.Remove(filepath.Join(dir, "step-1.json")); err != nil {
		t.Fatal(err)
	}
	if _, err = withCheckpoint(t.Context(), dir, req.Token); err == nil {
		t.Fatal("missing step")
	}
}

func TestRetrySetup(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		calls := 0
		start := time.Now()
		result, err := RetrySetup(t.Context(), func() (string, error) {
			calls++
			if calls < 3 {
				return "", syscall.EAGAIN
			}
			return "ready", nil
		})
		if err != nil || result != "ready" || calls != 3 || time.Since(start) <= 0 {
			t.Fatal(result, err, calls)
		}
		calls = 0
		_, err = RetrySetup(t.Context(), func() (string, error) { calls++; return "", os.ErrPermission })
		if !errors.Is(err, os.ErrPermission) || calls != 1 {
			t.Fatal(calls, err)
		}
		calls = 0
		ctx, cancel := context.WithCancel(t.Context())
		_, err = RetrySetup(ctx, func() (string, error) { calls++; cancel(); return "", syscall.EAGAIN })
		if !errors.Is(err, context.Canceled) || calls != 1 {
			t.Fatal(calls, err)
		}
	})
}

func TestCheckpointRetriesOnlyTheWrite(t *testing.T) {
	dir, req := prepared(t)
	synctest.Test(t, func(t *testing.T) {
		ctx := openTestCheckpoint(t, dir, req)
		calls := 0
		failed := filepath.Join(dir, "step-1.json")
		value, err := Step(ctx, "executing", func() string {
			calls++
			if err := os.Mkdir(failed, 0700); err != nil {
				t.Fatal(err)
			}
			go func() {
				time.Sleep(time.Second)
				if err := os.Remove(failed); err != nil {
					t.Error(err)
				}
			}()
			return "done"
		})
		if err != nil || calls != 1 || value != "done" {
			t.Fatal(value, calls, err)
		}
		if _, err := withCheckpoint(t.Context(), dir, req.Token); err != nil {
			t.Fatal(err)
		}
	})
}

func TestLaunchTicketChecksClaimDeadlineAndRetryBudget(t *testing.T) {
	dir, req := prepared(t)
	if _, err := launchTicket(dir, req.Token, false); err != nil {
		t.Fatal(err)
	}
	if _, err := launchTicket(dir, req.Token, false); err == nil {
		t.Fatal("duplicate initial launch")
	}
	for range maxWorkerStarts - 1 {
		if _, err := launchTicket(dir, req.Token, true); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := launchTicket(dir, req.Token, true); err == nil {
		t.Fatal("unbounded restarts")
	}
	dir, req = prepared(t)
	req.Job.Prompt = "changed"
	if err := Save(filepath.Join(dir, "request.json"), req); err != nil {
		t.Fatal(err)
	}
	if _, err := launchTicket(dir, req.Token, true); err == nil {
		t.Fatal("changed ticket accepted")
	}
}
