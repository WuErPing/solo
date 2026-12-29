package loop

import (
	"context"
	"log/slog"
	"os"
	"path/filepath"
	"testing"

	"github.com/google/uuid"

	"github.com/WuErPing/solo/daemon/internal/automation"
	"github.com/WuErPing/solo/protocol"
)

func TestWorkerReplyResumesLoopVerificationOnce(t *testing.T) {
	home, dir := t.TempDir(), t.TempDir()
	job, err := NewStore().Create(protocol.LoopRunRequest{Cwd: dir, Provider: new("pi"), Prompt: "edit", VerifyChecks: []string{"echo first >>checks", "echo checked >>checks"}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	job.WorkerID = uuid.NewString()
	req := loopRequest(job)
	if err := automation.StageWorker(home, req); err != nil {
		t.Fatal(err)
	}
	path := automation.WorkerDir(home, req.Token)
	// Simulate a worker crash between the first and second command.
	automation.RunWorkerTurn(path, req, func(ctx context.Context, _ string, _ automation.WorkerRequest) automation.RunResult {
		_, err := automation.Step(ctx, "executing", func() workerReply {
			return workerReply{AgentID: new("original"), Outcome: new("completed"), Output: "edited"}
		})
		if err != nil {
			t.Fatal(err)
		}
		if _, err := automation.Step(ctx, "verifying", func() protocol.LoopVerifyCheckResult {
			return protocol.LoopVerifyCheckResult{Command: "echo first >>checks", Passed: true}
		}); err != nil {
			t.Fatal(err)
		}
		return automation.RunResult{}
	})
	for range 2 {
		result := automation.RunWorkerTurn(path, req, func(ctx context.Context, _ string, _ automation.WorkerRequest) automation.RunResult {
			return RunWorker(ctx, home, path, copyRecord(job), nil, slog.Default())
		})
		if result.Error != nil || result.Loop == nil || result.Loop.Status != string(StatusSucceeded) || len(result.Loop.Iterations) != 1 {
			t.Fatalf("loop recovery failed: %+v", result.Loop)
		}
		iter := result.Loop.Iterations[0]
		if iter.WorkerAgentID == nil || *iter.WorkerAgentID != "original" || len(iter.VerifyChecks) != 2 || !iter.VerifyChecks[0].Passed || !iter.VerifyChecks[1].Passed {
			t.Fatalf("lost checkpoint: %+v", iter)
		}
	}
	got, err := os.ReadFile(filepath.Join(dir, "checks"))
	if err != nil || string(got) != "checked\n" {
		t.Fatalf("repeated verification: %s %v", got, err)
	}
}
