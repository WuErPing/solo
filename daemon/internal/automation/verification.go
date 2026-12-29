package automation

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// Verification commands are trusted configuration on the execution host.
// A task or remote standby offer cannot supply these commands.
type Verification struct {
	PreCheck        string `json:"preCheck,omitempty"`
	PostCheck       string `json:"postCheck,omitempty"`
	RecoveryCheck   string `json:"recoveryCheck,omitempty"`
	DiagnosticCheck string `json:"diagnosticCheck,omitempty"`
}

// RunVerification snapshots the policy and identity in the immutable ticket.
type RunVerification struct {
	Verification
	RunID       string
	TaskKey     string
	Cwd         string
	IdleMinutes int
}

func (cfg Policy) validateVerification() error {
	for key, v := range cfg.Verification {
		if !validKey(key) || strings.ContainsRune(key, 0) || v == (Verification{}) {
			return fmt.Errorf("invalid verification rule for %q", key)
		}
		for _, cmd := range []string{v.PreCheck, v.PostCheck, v.RecoveryCheck, v.DiagnosticCheck} {
			if len(cmd) > 4096 || strings.ContainsRune(cmd, 0) || cmd != "" && strings.TrimSpace(cmd) == "" {
				return fmt.Errorf("invalid verification command for %q", key)
			}
		}
	}
	return nil
}

func (p *Projects) BindVerification(req *WorkerRequest, runID string) {
	req.Verification = nil
	if p == nil || req.Plan.AgentSession {
		return
	}
	var key, cwd string
	switch {
	case req.Loop != nil:
		key, cwd = "loop:"+req.Loop.TemplateID, req.Loop.Cwd
	case req.Legacy:
		key = "schedule:" + req.Job.ID
		if req.Job.Cwd != nil {
			cwd = *req.Job.Cwd
		}
		if cwd == "" && req.Job.Target.Config != nil {
			cwd = req.Job.Target.Config.Cwd
		}
	default:
		key, cwd = "idea:"+strings.TrimPrefix(req.Job.ID, "idea-"), req.Plan.Cwd
		if cwd == "" && req.Job.Cwd != nil {
			cwd = *req.Job.Cwd
		}
	}
	if rule, ok := p.policy.Verification[key]; ok {
		req.Verification = &RunVerification{Verification: rule, TaskKey: key, Cwd: cwd, RunID: runID, IdleMinutes: p.policy.IdleMinutes}
	}
}

type verificationKey struct{}
type verificationState struct {
	*RunVerification
	attempt  int
	detached bool
}

// RunVerified applies the same conditions to inline and detached work.
// The absence of a policy leaves the existing provider contract intact.
func RunVerified(ctx context.Context, req WorkerRequest, run func(context.Context) RunResult) RunResult {
	execute := func(ctx context.Context) RunResult {
		if req.Loop != nil || (!req.Legacy && req.Plan.Attempts > 0) {
			return run(ctx)
		}
		result, err := ProviderResult(ctx, func() RunResult { return run(ctx) })
		if err != nil {
			return RunResult{Error: new(err.Error())}
		}
		return result
	}
	v := req.Verification
	if v == nil {
		return execute(ctx)
	}
	if !filepath.IsAbs(v.Cwd) || v.RunID == "" {
		return RunResult{Error: new("Verification requires an absolute task directory and run identity."), Unsubmitted: true}
	}
	defer startDiagnostics(ctx, v)()
	st := &verificationState{RunVerification: v, detached: req.detached}
	ctx = context.WithValue(ctx, verificationKey{}, st)
	if v.PreCheck != "" {
		if err := st.gate(ctx, "pre-check", v.PreCheck); err != nil {
			return RunResult{Error: new(err.Error()), Unsubmitted: !Replaying(ctx)}
		}
		if err := req.validateStart(time.Now(), !Replaying(ctx)); err != nil {
			return RunResult{Error: new(err.Error()), Unsubmitted: !Replaying(ctx)}
		}
	}
	result := execute(ctx)
	if st.attempt > 1 {
		result.Unsubmitted = false
	}
	if result.Stopped || result.Error != nil || ctx.Err() != nil || result.Loop != nil && result.Loop.Status != "succeeded" {
		return result
	}
	if v.PostCheck != "" {
		if err := st.gate(ctx, "post-check", v.PostCheck); err != nil {
			result.Error = new(err.Error())
		}
	}
	return result
}

func (st *verificationState) gate(ctx context.Context, phase, command string) error {
	reason, err := Step(ctx, phase, func() string {
		_, err := st.check(ctx, phase, command)
		if err != nil {
			return err.Error()
		}
		return ""
	})
	if err == nil && reason != "" {
		return errors.New(reason)
	}
	return err
}

// ProviderStep separates a repeatable read-only inspection from the
// side-effecting action. Both paths write the same type of durable receipt.
func ProviderStep[T any](ctx context.Context, call func() T, uncertain func(T) bool, fromProof func(string, error) T) (T, error) {
	st, _ := ctx.Value(verificationKey{}).(*verificationState)
	if st == nil {
		return Step(ctx, "executing", call)
	}
	st.attempt++
	// A detached child owns exactly one task. Never change the environment
	// of a shared daemon or an inline provider.
	if st.detached {
		if err := os.Setenv("SOLO_ATTEMPT", strconv.Itoa(st.attempt)); err != nil {
			var zero T
			return zero, err
		}
	}
	if st.RecoveryCheck == "" {
		return Step(ctx, "executing", call)
	}
	return guardedStep(ctx, "executing", func() T {
		value := call()
		if uncertain(value) {
			if summary, err := st.inspect(ctx); err == nil {
				return fromProof(summary, nil)
			}
		}
		return value
	}, func() T { return fromProof(st.inspect(ctx)) })
}

func (st *verificationState) inspect(ctx context.Context) (string, error) {
	if ctx.Err() != nil {
		return "", ctx.Err()
	}
	if c, ok := ctx.Value(checkpointKey{}).(*checkpoint); ok {
		if _, err := os.Stat(filepath.Join(c.dir, "stop")); !errors.Is(err, os.ErrNotExist) {
			return "", context.Canceled
		}
	}
	Report(ctx, "recovery-check")
	summary, err := st.check(ctx, "recovery-check", st.RecoveryCheck)
	if err == nil {
		Report(ctx, "recovered")
	}
	return summary, err
}

func ProviderResult(ctx context.Context, call func() RunResult) (RunResult, error) {
	st, _ := ctx.Value(verificationKey{}).(*verificationState)
	if st == nil || st.RecoveryCheck == "" {
		return ProviderStep(ctx, call, nil, nil)
	}
	return ProviderStep(ctx, func() RunResult {
		r := call()
		if r.Error == nil && !r.Stopped && (r.Output == nil || strings.TrimSpace(*r.Output) == "") {
			r.Interrupted = true
			r.Error = new("Provider finished without a reply. Check for partial changes before retrying.")
		}
		return r
	}, func(r RunResult) bool {
		return !r.Unsubmitted && !r.Stopped && r.Error != nil
	}, func(summary string, err error) RunResult {
		if err != nil {
			return RunResult{Interrupted: true, Error: new(err.Error())}
		}
		return RunResult{Output: &summary}
	})
}
