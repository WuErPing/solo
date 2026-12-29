package loop

import (
	"context"
	"errors"

	"github.com/WuErPing/solo/daemon/internal/automation"
	"github.com/WuErPing/solo/protocol"
)

// A resumed iteration is rebuilt from the same immutable request. A worker
// response can be used to finish verification without another provider turn.
type workerReply struct {
	StartedAt, CompletedAt string
	AgentID                *string
	Outcome                *string
	Error                  string
	Output                 string
}

func (e *Engine) checkpointWorker(ctx context.Context, record *protocol.LoopRecord, iter *protocol.LoopIterationRecord, prompt string) (*string, string, string) {
	result, err := automation.Step(ctx, "executing", func() workerReply {
		outcome, reason, output := e.runWorker(ctx, record, iter, prompt)
		return workerReply{StartedAt: iter.WorkerStartedAt, CompletedAt: nowISO(), AgentID: iter.WorkerAgentID, Outcome: outcome, Error: reason, Output: output}
	})
	if err != nil {
		return new("failed"), err.Error(), ""
	}
	if result.StartedAt != "" {
		iter.WorkerStartedAt = result.StartedAt
	}
	iter.WorkerCompletedAt = &result.CompletedAt
	iter.WorkerAgentID = result.AgentID
	return result.Outcome, result.Error, result.Output
}

type verificationReply struct {
	Review *protocol.LoopVerifyPromptResult
	Passed bool
	Reason string
	Error  string
}

func (e *Engine) checkpointVerifier(ctx context.Context, record *protocol.LoopRecord, iter *protocol.LoopIterationRecord, output string) (bool, string, error) {
	// Each shell command owns its own receipt. A crash between two checks
	// must not require re-running a previous command.
	if len(record.VerifyChecks) > 0 || record.VerifyPrompt == nil || *record.VerifyPrompt == "" {
		return e.runVerifier(ctx, record, iter, output)
	}
	result, err := automation.Step(ctx, "verifying", func() verificationReply {
		passed, reason, err := e.runVerifier(ctx, record, iter, output)
		v := verificationReply{Review: iter.VerifyPrompt, Passed: passed, Reason: reason}
		if err != nil {
			v.Error = err.Error()
		}
		return v
	})
	iter.VerifyPrompt = result.Review
	if result.Error != "" {
		err = errors.New(result.Error)
	}
	return result.Passed, result.Reason, err
}
