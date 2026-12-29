package loop

import (
	"context"
	"errors"
	"time"

	"github.com/WuErPing/solo/daemon/internal/automation"
	"github.com/WuErPing/solo/protocol"
)

// A resumed iteration is rebuilt from the same immutable request. A worker
// response can be used to finish verification without another provider turn.
type workerReply struct {
	StartedAt, CompletedAt   string
	AgentID                  *string
	Outcome                  *string
	Error                    string
	Output                   string
	Unsubmitted, Interrupted bool
}

func (e *Engine) checkpointWorker(ctx context.Context, record *protocol.LoopRecord, iter *protocol.LoopIterationRecord, prompt string) (*string, string, string) {
	result, err := automation.ProviderStep(ctx, func() workerReply {
		outcome, reason, output := e.runWorker(ctx, record, iter, prompt)
		return workerReply{Unsubmitted: iter.WorkerAgentID == nil && outcome != nil && *outcome == "failed", StartedAt: iter.WorkerStartedAt, CompletedAt: nowISO(), AgentID: iter.WorkerAgentID, Outcome: outcome, Error: reason, Output: output}
	}, func(reply workerReply) bool {
		return reply.AgentID != nil && (reply.Outcome == nil || *reply.Outcome == "failed")
	}, func(summary string, err error) workerReply {
		reply := workerReply{StartedAt: iter.WorkerStartedAt, CompletedAt: nowISO(), Outcome: new("completed"), Output: summary}
		if err != nil {
			reply.Outcome = new("failed")
			reply.Error = err.Error()
			reply.Interrupted = true
		}
		return reply
	})
	if err != nil {
		return new("failed"), err.Error(), ""
	}
	if result.Interrupted || result.Unsubmitted && iter.Index == 1 {
		e.noteFailure(record.ID, automation.RunResult{Interrupted: result.Interrupted, Unsubmitted: result.Unsubmitted, Error: &result.Error})
	}
	if result.StartedAt != "" {
		iter.WorkerStartedAt = result.StartedAt
	}
	iter.WorkerCompletedAt = &result.CompletedAt
	iter.WorkerAgentID = result.AgentID
	return result.Outcome, result.Error, result.Output
}

// Update the same record that UpdateIteration and finish will publish.
// Only first-attempt setup failures can authorize a new run.
func (e *Engine) noteFailure(id string, result automation.RunResult) {
	s := e.store
	s.mu.Lock()
	defer s.mu.Unlock()
	if r := s.records[id]; r != nil && r.StopRequestedAt == nil {
		next := copyRecord(r)
		next.Unsubmitted = result.Unsubmitted
		next.FailureCode = automation.FailureCode(result)
		s.records[id] = next
	}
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

// Embedded engines do not have a detached worker watching the stop file.
// Keep cancellation active through both host checks as well as all turns.
func (e *Engine) runInlineVerified(parent context.Context, req automation.WorkerRequest) {
	id := req.Loop.ID
	ctx, cancel := context.WithCancel(parent)
	defer cancel()
	if !req.Deadline.IsZero() {
		var stop context.CancelFunc
		ctx, stop = context.WithDeadline(ctx, req.Deadline)
		defer stop()
	}
	go func() {
		ticker := time.NewTicker(250 * time.Millisecond)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				e.store.mu.RLock()
				r := e.store.records[id]
				stopped := r == nil || r.StopRequestedAt != nil
				e.store.mu.RUnlock()
				if stopped {
					cancel()
					return
				}
			}
		}
	}()
	result := automation.RunVerified(ctx, req, func(ctx context.Context) automation.RunResult {
		if e.runIterations(ctx, req.Loop) {
			return automation.RunResult{}
		}
		r, _ := e.store.Get(id)
		return automation.RunResult{Loop: r}
	})
	current, ok := e.store.Get(id)
	if !ok || current.Status != string(StatusRunning) {
		return
	}
	switch {
	case current.StopRequestedAt != nil || errors.Is(ctx.Err(), context.Canceled):
		e.finish(id, StatusStopped, "stopped by user")
	case ctx.Err() != nil:
		e.finish(id, StatusFailed, ctx.Err().Error())
	case result.Error != nil:
		e.noteFailure(id, result)
		e.finish(id, StatusFailed, *result.Error)
	default:
		e.finish(id, StatusSucceeded, "")
	}
}
