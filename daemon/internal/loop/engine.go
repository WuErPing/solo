// Package loop provides the loop execution engine and store for the Solo daemon.
package loop

import (
	"context"
	"fmt"
	"log/slog"
	"strings"
	"sync"
	"time"

	"github.com/WuErPing/solo/daemon/internal/agent"
	"github.com/WuErPing/solo/daemon/internal/automation"
	"github.com/WuErPing/solo/protocol"
)

// defaultVerifyCheckTimeout bounds a single verify-check command. It is set
// generously because a real verification command (e.g. `make ci`) routinely
// runs builds and full test suites that take several minutes. A short timeout
// would kill legitimate checks and make the loop unable to ever pass.
const defaultVerifyCheckTimeout = 30 * time.Minute

// maxFeedbackOutputRunes caps how much of a failed check's output is fed back
// into the next worker prompt, so a huge CI log cannot blow up the prompt.
// The tail is kept because failures are usually reported at the end.
const maxFeedbackOutputRunes = 4000

// agentManager is the subset of agent.AgentManager used by the loop engine.
// It is defined as an interface so the engine can be unit-tested with a fake.
type agentManager interface {
	CreateAgent(ctx context.Context, config *protocol.AgentSessionConfig, labels map[string]string) (*agent.ManagedAgent, error)
	DeleteAgent(agentID string) error
	SendAgentMessage(ctx context.Context, agentID, text string, images []protocol.ImageAttachment, attachments []protocol.AgentAttachment, messageID string) error
	GetAgent(agentID string) *agent.ManagedAgent
	Subscribe(handler agent.AgentEventFunc) func()
}

// Scheduled loops use the non-interactive provider transport for both the
// worker and the verifier. A turn error cannot trigger a hidden prompt replay.
type scheduledAgents struct{ *agent.AgentManager }

func (a scheduledAgents) CreateAgent(ctx context.Context, cfg *protocol.AgentSessionConfig, labels map[string]string) (*agent.ManagedAgent, error) {
	return a.CreateScheduledAgent(ctx, cfg, labels)
}

func (a scheduledAgents) SendAgentMessage(ctx context.Context, id, text string, _ []protocol.ImageAttachment, _ []protocol.AgentAttachment, _ string) error {
	_, err := a.RunScheduledTurn(ctx, id, text)
	return err
}

// Engine executes loop records.
type Engine struct {
	WorkerHome    string
	Projects      *automation.Projects
	store         *Store
	agentMgr      agentManager
	logger        *slog.Logger
	verifyTimeout time.Duration

	ctx       context.Context
	cancel    context.CancelFunc
	admission sync.Mutex
	closed    bool
	wg        sync.WaitGroup
}

// NewEngine creates a new loop engine.
func NewEngine(store *Store, agentMgr *agent.AgentManager, logger *slog.Logger) *Engine {
	return &Engine{
		store:         store,
		agentMgr:      scheduledAgents{agentMgr},
		logger:        logger.With("component", "loop-engine"),
		verifyTimeout: defaultVerifyCheckTimeout,
	}
}

// NewEngineWithManager creates a new loop engine with an arbitrary agentManager
// implementation. Intended for tests.
func NewEngineWithManager(store *Store, agentMgr agentManager, logger *slog.Logger) *Engine {
	return &Engine{
		store:         store,
		agentMgr:      agentMgr,
		logger:        logger.With("component", "loop-engine"),
		verifyTimeout: defaultVerifyCheckTimeout,
	}
}

// Start activates the engine and resumes any loops that were running when the
// daemon last shut down.
func (e *Engine) Start(ctx context.Context) {
	e.ctx, e.cancel = context.WithCancel(ctx)
	e.resumeAll()
}

// Stop cancels the engine context and waits for all in-flight loops to finish.
func (e *Engine) Stop() {
	e.admission.Lock()
	e.closed = true
	e.admission.Unlock()
	if e.cancel != nil {
		e.cancel()
	}
	e.wg.Wait()
}

// Run starts executing a loop in a tracked goroutine.
func (e *Engine) Run(id string) {
	e.admission.Lock()
	if e.closed {
		e.admission.Unlock()
		return
	}
	e.wg.Add(1)
	e.admission.Unlock()
	go func() {
		defer e.wg.Done()
		if e.WorkerHome != "" {
			e.startWorker(e.ctx, id)
			return
		}
		e.run(e.ctx, id)
	}()
}

func (e *Engine) resumeAll() {
	running := e.store.Running()
	if len(running) > 0 {
		e.logger.Info("resuming loops after restart", "count", len(running))
	}
	for _, rec := range running {
		if rec.WorkerID != "" && e.WorkerHome != "" {
			e.resumeWorker(rec)
		}
	}
	for _, rec := range running {
		if rec.WorkerID != "" {
			continue
		}
		if rec.InlineClaimed || len(rec.Iterations) > 0 {
			e.noteFailure(rec.ID, automation.RunResult{Interrupted: true})
			e.finish(rec.ID, StatusFailed, "Interrupted during execution. Review project changes before retrying.")
			continue
		}
		e.Run(rec.ID)
	}
}

func (e *Engine) run(ctx context.Context, id string) {
	defer func() {
		if r := recover(); r != nil {
			e.logger.Error("loop panic recovered", "loopId", id, "panic", r)
			reason := fmt.Sprintf("internal panic: %v", r)
			if _, err := e.store.SetStatus(id, StatusFailed, &reason); err != nil {
				e.logger.Error("failed to set loop failed status after panic", "loopId", id, "error", err)
			}
		}
		_ = e.store.Save()
	}()

	record, ok := e.store.Get(id)
	if !ok {
		e.logger.Warn("loop not found", "loopId", id)
		return
	}
	if record.Status != string(StatusRunning) {
		e.logger.Warn("loop is not running", "loopId", id, "status", record.Status)
		return
	}

	if e.Projects != nil && record.WorkerID == "" {
		var release func()
		record, release = e.acquireExecution(ctx, id, true)
		if record == nil {
			return
		}
		defer release()
		defer e.observeInline(record, time.Now())
	}
	if record.WorkerID == "" {
		req := loopRequest(record)
		e.Projects.BindVerification(&req, id)
		if req.Verification != nil {
			e.runInlineVerified(ctx, req)
			return
		}
	}
	if e.runIterations(ctx, record) {
		e.finish(id, StatusSucceeded, "")
	}
}

// Publish success only after any host-level post-check has passed.
func (e *Engine) runIterations(ctx context.Context, record *protocol.LoopRecord) (succeeded bool) { //nolint:gocyclo // grandfathered iteration state machine
	id := record.ID
	var ok bool
	maxIterations := 10
	if record.MaxIterations != nil {
		maxIterations = *record.MaxIterations
	}

	deadline := time.Time{}
	if record.MaxTimeMs != nil && *record.MaxTimeMs > 0 {
		started, err := time.Parse(time.RFC3339, record.StartedAt)
		if err == nil {
			deadline = started.Add(time.Duration(*record.MaxTimeMs) * time.Millisecond)
		}
	}

	// prevIter carries the previous iteration's verification result so its
	// failure output can be fed back to the next worker. nil on the first pass.
	var prevIter *protocol.LoopIterationRecord

	for i := 0; i < maxIterations; i++ {
		record, ok = e.store.Get(id)
		if !ok {
			return
		}

		if ctx.Err() != nil {
			e.finish(id, StatusStopped, "stopped by user")
			return
		}
		if record.StopRequestedAt != nil {
			e.finish(id, StatusStopped, "stopped by user")
			return
		}
		if !deadline.IsZero() && time.Now().UTC().After(deadline) {
			e.finish(id, StatusFailed, "max time exceeded")
			return
		}

		iterIndex := len(record.Iterations) + 1
		now := nowISO()
		iter := protocol.LoopIterationRecord{
			Index:           iterIndex,
			WorkerStartedAt: now,
			Status:          string(StatusRunning),
		}

		if err := e.store.AppendIteration(id, iter); err != nil {
			e.finish(id, StatusFailed, "failed to record iteration")
			return
		}

		restoredWorker := automation.Replaying(ctx)
		if !restoredWorker {
			e.log(id, iterIndex, "loop", "info", fmt.Sprintf("Starting iteration %d", iterIndex))
		}

		workerPrompt := buildWorkerPrompt(record.Prompt, prevIter)
		outcome, workerErr, workerOutput := e.checkpointWorker(ctx, record, &iter, workerPrompt)
		if outcome != nil {
			iter.WorkerOutcome = outcome
		}

		if workerErr != "" {
			e.log(id, iterIndex, "worker", "error", workerErr)
		} else if !restoredWorker && outcome != nil {
			e.log(id, iterIndex, "worker", "info", fmt.Sprintf("Worker finished: %s", *outcome))
		}

		if ctx.Err() != nil {
			_ = e.store.UpdateIteration(id, iter)
			e.finish(id, StatusStopped, "stopped by user")
			return
		}

		// Worker failures can leave partial side effects. Never hide a failed
		// invocation behind a passing check or replay it as a failed test.
		if workerErr != "" || outcome == nil || *outcome != "completed" {
			if workerErr == "" {
				workerErr = "worker did not complete"
			}
			iter.Status = string(StatusFailed)
			_ = e.store.UpdateIteration(id, iter)
			e.finish(id, StatusFailed, workerErr)
			return
		}
		restoredVerifier := automation.Replaying(ctx)
		passed, reason, verifyErr := e.checkpointVerifier(ctx, record, &iter, workerOutput)
		if ctx.Err() != nil {
			iter.Status = string(StatusStopped)
			_ = e.store.UpdateIteration(id, iter)
			e.finish(id, StatusStopped, "stopped by user")
			return
		}
		if verifyErr != nil {
			iter.Status = string(StatusFailed)
			_ = e.store.UpdateIteration(id, iter)
			e.finish(id, StatusFailed, verifyErr.Error())
			return
		}
		if !restoredVerifier {
			e.log(id, iterIndex, "verifier", "info", fmt.Sprintf("Verifier result: passed=%v reason=%s", passed, reason))
		}

		if !passed {
			iter.Status = string(StatusFailed)
		}
		if err := e.store.UpdateIteration(id, iter); err != nil {
			e.logger.Error("failed to update iteration", "loopId", id, "iteration", iterIndex, "error", err)
		}

		if passed {
			iter.Status = string(StatusSucceeded)
			_ = e.store.UpdateIteration(id, iter)
			return true
		}

		if i == maxIterations-1 {
			iter.Status = string(StatusFailed)
			_ = e.store.UpdateIteration(id, iter)
			e.finish(id, StatusFailed, "max iterations reached")
			return
		}

		// Carry this iteration's verification failure into the next worker
		// prompt so the agent can act on what actually failed.
		iterCopy := iter
		prevIter = &iterCopy

		if record.SleepMs > 0 && !automation.Replaying(ctx) {
			select {
			case <-ctx.Done():
				e.finish(id, StatusStopped, "stopped by user")
				return
			case <-time.After(time.Duration(record.SleepMs) * time.Millisecond):
			}
		}
	}

	e.finish(id, StatusFailed, "max iterations reached")
	return false
}

func (e *Engine) runWorker(ctx context.Context, record *protocol.LoopRecord, iter *protocol.LoopIterationRecord, prompt string) (*string, string, string) {
	config := agent.LoopRecordToWorkerConfig(*record)

	ag, err := automation.RetrySetup(ctx, func() (*agent.ManagedAgent, error) {
		return e.agentMgr.CreateAgent(ctx, &config, map[string]string{"source": "loop"})
	})
	if err != nil {
		reason := fmt.Sprintf("create worker agent: %s", err.Error())
		outcome := "failed"
		return &outcome, reason, ""
	}
	agentID := ag.ID
	iter.WorkerAgentID = &agentID

	defer func() {
		if err := e.agentMgr.DeleteAgent(agentID); err != nil {
			e.logger.Warn("failed to delete worker agent", "agentId", agentID, "error", err)
		}
	}()

	if err := e.agentMgr.SendAgentMessage(ctx, agentID, prompt, nil, nil, ""); err != nil {
		reason := fmt.Sprintf("send worker message: %s", err.Error())
		outcome := "failed"
		return &outcome, reason, ""
	}

	status, _ := e.waitForAgent(ctx, agentID)

	var finalText string
	if ag := e.agentMgr.GetAgent(agentID); ag != nil {
		finalText = ag.GetFinalText()
	}

	var outcome string
	switch status {
	case protocol.AgentIdle:
		outcome = "completed"
	case protocol.AgentError:
		outcome = "failed"
	case protocol.AgentClosed:
		outcome = "canceled"
	default:
		outcome = "failed"
	}

	if ctx.Err() != nil {
		outcome = "canceled"
	}

	return &outcome, "", finalText
}

func (e *Engine) waitForAgent(ctx context.Context, agentID string) (protocol.AgentLifecycleStatus, error) {
	ag := e.agentMgr.GetAgent(agentID)
	if ag == nil {
		return protocol.AgentError, fmt.Errorf("agent %s disappeared", agentID)
	}

	snapshot := ag.ToSnapshot()
	if snapshot.Status != protocol.AgentRunning && snapshot.Status != protocol.AgentInitializing {
		return snapshot.Status, nil
	}

	done := make(chan struct{}, 1)
	unsubscribe := e.agentMgr.Subscribe(func(event agent.AgentEvent) {
		if event.Type != agent.EventAgentState || event.AgentID != agentID || event.Agent == nil {
			return
		}
		snap := event.Agent.ToSnapshot()
		if snap.Status == protocol.AgentRunning || snap.Status == protocol.AgentInitializing {
			return
		}
		select {
		case done <- struct{}{}:
		default:
		}
	})
	defer unsubscribe()

	ag = e.agentMgr.GetAgent(agentID)
	if ag == nil {
		return protocol.AgentError, fmt.Errorf("agent %s disappeared", agentID)
	}
	snapshot = ag.ToSnapshot()
	if snapshot.Status != protocol.AgentRunning && snapshot.Status != protocol.AgentInitializing {
		return snapshot.Status, nil
	}

	select {
	case <-done:
		ag = e.agentMgr.GetAgent(agentID)
		if ag == nil {
			return protocol.AgentError, fmt.Errorf("agent %s disappeared", agentID)
		}
		return ag.ToSnapshot().Status, nil
	case <-ctx.Done():
		return protocol.AgentError, ctx.Err()
	}
}

func (e *Engine) runVerifier(ctx context.Context, record *protocol.LoopRecord, iter *protocol.LoopIterationRecord, workerOutput string) (bool, string, error) {
	if len(record.VerifyChecks) > 0 {
		return e.runVerifyChecks(ctx, record, iter)
	}
	if record.VerifyPrompt != nil && *record.VerifyPrompt != "" {
		return e.runVerifyPrompt(ctx, record, iter, workerOutput)
	}
	return true, "no verification configured", nil
}

func (e *Engine) runVerifyChecks(ctx context.Context, record *protocol.LoopRecord, iter *protocol.LoopIterationRecord) (bool, string, error) {
	allPassed := true
	results := make([]protocol.LoopVerifyCheckResult, 0, len(record.VerifyChecks))

	for _, command := range record.VerifyChecks {
		var runErr error
		check, err := automation.Step(ctx, "verifying", func() protocol.LoopVerifyCheckResult {
			started := nowISO()
			code, out, stderr, err := runShellCheck(ctx, record.Cwd, command, e.verifyTimeout)
			runErr = err
			return protocol.LoopVerifyCheckResult{Command: command, ExitCode: code, Passed: code == 0 && err == nil, Stdout: out, Stderr: stderr, StartedAt: started, CompletedAt: nowISO()}
		})
		if err != nil {
			return false, "", err
		}
		if check.Command != command {
			return false, "", fmt.Errorf("verification checkpoint command changed")
		}
		allPassed = allPassed && check.Passed
		results = append(results, check)
		if check.ExitCode < 0 {
			iter.VerifyChecks = results
			if runErr != nil {
				return false, "", fmt.Errorf("verification interrupted: %w", runErr)
			}
			return false, "", fmt.Errorf("verification interrupted before recovery")
		}
	}

	iter.VerifyChecks = results
	if allPassed {
		return true, "all checks passed", nil
	}
	return false, "one or more checks failed", nil
}

func (e *Engine) runVerifyPrompt(ctx context.Context, record *protocol.LoopRecord, iter *protocol.LoopIterationRecord, workerOutput string) (bool, string, error) {
	config := agent.LoopRecordToVerifierConfig(*record)

	ag, err := automation.RetrySetup(ctx, func() (*agent.ManagedAgent, error) {
		return e.agentMgr.CreateAgent(ctx, &config, map[string]string{"source": "loop-verifier"})
	})
	if err != nil {
		iter.VerifyPrompt = &protocol.LoopVerifyPromptResult{
			Passed:    false,
			Reason:    fmt.Sprintf("create verifier agent: %s", err.Error()),
			StartedAt: nowISO(),
		}
		return false, "", fmt.Errorf("create verifier agent: %w", err)
	}
	agentID := ag.ID
	defer func() {
		if err := e.agentMgr.DeleteAgent(agentID); err != nil {
			e.logger.Warn("failed to delete verifier agent", "agentId", agentID, "error", err)
		}
	}()

	prompt := fmt.Sprintf(
		"Original goal: %s\nWorker output: %s\nVerification instruction: %s\nRespond with JSON {\"passed\":bool, \"reason\":string}.",
		record.Prompt,
		workerOutput,
		*record.VerifyPrompt,
	)

	startedAt := nowISO()
	if err := e.agentMgr.SendAgentMessage(ctx, agentID, prompt, nil, nil, ""); err != nil {
		iter.VerifyPrompt = &protocol.LoopVerifyPromptResult{
			Passed:      false,
			Reason:      fmt.Sprintf("send verifier message: %s", err.Error()),
			StartedAt:   startedAt,
			CompletedAt: nowISO(),
		}
		return false, "", fmt.Errorf("send verifier message: %w", err)
	}

	if status, err := e.waitForAgent(ctx, agentID); err != nil || status != protocol.AgentIdle {
		return false, "", fmt.Errorf("verifier did not complete")
	}

	var verifierText string
	if ag := e.agentMgr.GetAgent(agentID); ag != nil {
		verifierText = ag.GetFinalText()
	}

	passed, reason, err := parseVerifyResult(verifierText)
	if err != nil {
		reason = err.Error()
	}
	iter.VerifyPrompt = &protocol.LoopVerifyPromptResult{
		Passed:          passed,
		Reason:          reason,
		VerifierAgentID: &agentID,
		StartedAt:       startedAt,
		CompletedAt:     nowISO(),
	}
	return passed, reason, err
}

func (e *Engine) log(id string, iteration int, source, level, text string) {
	entry := protocol.LoopLogEntry{
		Timestamp: nowISO(),
		Iteration: &iteration,
		Source:    source,
		Level:     level,
		Text:      text,
	}
	if err := e.store.AppendLog(id, entry); err != nil {
		e.logger.Warn("failed to append log", "loopId", id, "error", err)
	}
}

func (e *Engine) finish(id string, status Status, reason string) {
	var reasonPtr *string
	if reason != "" {
		reasonPtr = &reason
	}
	if _, err := e.store.SetStatus(id, status, reasonPtr); err != nil {
		e.logger.Error("failed to set loop status", "loopId", id, "status", status, "error", err)
	}
	_ = e.store.Save()
}

// runShellCheck runs a shell command, bounded by the given timeout.
func runShellCheck(ctx context.Context, cwd, command string, timeout time.Duration) (exitCode int, stdout, stderr string, err error) {
	return automation.Check(ctx, cwd, command, timeout)
}

// buildWorkerPrompt augments the loop's base prompt with feedback from the
// previous iteration's failed verification, so a fresh worker can act on what
// actually went wrong instead of blindly repeating the same instruction.
func buildWorkerPrompt(basePrompt string, prev *protocol.LoopIterationRecord) string {
	if prev == nil {
		return basePrompt
	}
	feedback := buildVerificationFeedback(prev)
	if feedback == "" {
		return basePrompt
	}
	return basePrompt + "\n\n" + feedback
}

// buildVerificationFeedback renders the previous iteration's verification
// failures (failed checks and/or verifier reason) into a worker-facing block.
// It returns "" when there is nothing actionable to report.
func buildVerificationFeedback(prev *protocol.LoopIterationRecord) string {
	var b strings.Builder
	wrote := false

	for _, c := range prev.VerifyChecks {
		if c.Passed {
			continue
		}
		wrote = true
		fmt.Fprintf(&b, "\n$ %s\n(exit code %d)\n", c.Command, c.ExitCode)
		if out := combineOutput(c.Stdout, c.Stderr); out != "" {
			b.WriteString(truncateTail(out, maxFeedbackOutputRunes))
			b.WriteString("\n")
		}
	}

	if prev.VerifyPrompt != nil && !prev.VerifyPrompt.Passed && prev.VerifyPrompt.Reason != "" {
		wrote = true
		fmt.Fprintf(&b, "\nVerifier feedback: %s\n", prev.VerifyPrompt.Reason)
	}

	if !wrote {
		return ""
	}

	return "The previous attempt did not pass verification. " +
		"Fix the problems below, then make sure every check passes.\n" + b.String()
}

// combineOutput joins non-empty trimmed stdout and stderr with a newline.
func combineOutput(stdout, stderr string) string {
	parts := make([]string, 0, 2)
	if s := strings.TrimSpace(stdout); s != "" {
		parts = append(parts, s)
	}
	if s := strings.TrimSpace(stderr); s != "" {
		parts = append(parts, s)
	}
	return strings.Join(parts, "\n")
}

// truncateTail keeps the last maxRunes runes of s, prefixed with a marker when
// truncation occurs. The tail is kept because command failures are typically
// reported at the end of the output.
func truncateTail(s string, maxRunes int) string {
	r := []rune(s)
	if len(r) <= maxRunes {
		return s
	}
	return "...(truncated)\n" + string(r[len(r)-maxRunes:])
}

// parseVerifyResult extracts the pass/fail outcome from a verifier agent's
// text response. It tolerates markdown code fences and surrounding prose.
func parseVerifyResult(text string) (bool, string, error) {
	text = strings.TrimSpace(text)
	if text == "" {
		return false, "", fmt.Errorf("verifier produced no output")
	}
	if idx := strings.Index(text, "{"); idx >= 0 {
		text = text[idx:]
	}
	if idx := strings.LastIndex(text, "}"); idx >= 0 {
		text = text[:idx+1]
	}
	passed, reason, err := automation.Verdict(text)
	if err != nil {
		return false, "", fmt.Errorf("verifier output not valid JSON with a boolean passed field: %s", truncateTail(text, 200))
	}
	return passed, reason, nil
}
