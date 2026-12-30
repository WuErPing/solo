package schedule

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"time"

	"github.com/google/uuid"

	"github.com/WuErPing/solo/daemon/internal/automation"
	"github.com/WuErPing/solo/protocol"
)

type standbyReceipt struct {
	Token, Provider string
	Outcome         *automation.WorkerResult
}

// Reserve any already accepted local worker before the other dispatchers
// start, even while the shared volume is unreachable.
func (b *standbyBinding) restore() error {
	raw, err := os.ReadFile(b.receipt)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	var r standbyReceipt
	if json.Unmarshal(raw, &r) != nil || !automation.ValidToken(r.Token) || !slices.Contains(b.Providers, r.Provider) {
		return errors.New("invalid local standby receipt")
	}
	b.local, b.localProvider, b.pending = r.Token, r.Provider, r.Outcome
	if err := b.collectFinished(); err != nil {
		return err
	}
	if b.pending != nil {
		return nil
	}
	release, ok := b.store.Projects().Restore(b.dir, []string{r.Provider})
	if !ok {
		return errors.New("conflicting active standby workers on this host")
	}
	b.release = release
	return nil
}

// A child may finish while its owner is down or cannot reach the shared
// volume. Reading its atomic terminal result never restarts a worker.
func (b *standbyBinding) collectFinished() error {
	if b.local == "" || b.pending != nil {
		return nil
	}
	raw, err := os.ReadFile(filepath.Join(automation.WorkerDir(b.home, b.local), "result.json"))
	if err != nil {
		return nil // Keep the reservation until normal monitoring can confirm.
	}
	var out automation.WorkerResult
	if json.Unmarshal(raw, &out) != nil || out.FinishedAt.IsZero() {
		return nil
	}
	return b.savePending(out)
}

func (e *Executor) StartStandby(ctx context.Context, quotas QuotaSource) {
	for _, b := range e.store.Ideas.standby {
		e.wg.Go(func() {
			for ctx.Err() == nil {
				if err := b.poll(ctx, quotas, e.logger); err != nil {
					e.logger.Warn("standby task held", "task", b.Task, "error", err)
				}
				select {
				case <-ctx.Done():
					return
				case <-time.After(3 * time.Second):
				}
			}
		})
	}
}

func (b *standbyBinding) poll(ctx context.Context, quotas QuotaSource, logger *slog.Logger) error {
	if err := b.collectFinished(); err != nil {
		return err
	}
	snap, err := b.sync(time.Now())
	if err != nil {
		return err
	}
	if b.local != "" && (snap.Token != b.local || snap.Outcome != nil) {
		b.cleanup()
	}
	if snap.Token != "" && snap.Owner == b.host && snap.Outcome == nil {
		if b.local != snap.Token {
			// The owner died between claiming the slot and recording a local
			// receipt. There is no authority to redispatch.
			return b.report(snap.Token, automation.WorkerResult{Interrupted: true, FinishedAt: time.Now().UTC(), Result: taskError("Standby owner lost its local receipt. Review project changes.")})
		}
		if b.pending != nil {
			return b.sendPending()
		}
		if err = b.validate(snap.Request); err != nil {
			return err
		}
		return b.monitor(ctx, snap.Token, logger)
	}
	req, err := b.take(ctx, snap, time.Now(), quotas)
	if err != nil || req == nil {
		return err
	}
	provider := req.Job.Target.ProviderID
	if req.Legacy && req.Job.Target.Config != nil {
		provider = req.Job.Target.Config.Provider
	}
	if err = automation.Save(b.receipt, standbyReceipt{Token: req.Token, Provider: provider}); err == nil {
		b.local, b.localProvider = req.Token, provider
		b.store.Projects().BindVerification(req, req.Token)
		err = automation.StartWorker(b.home, *req)
	}
	if err != nil {
		defer b.cleanup()
		return b.report(req.Token, automation.WorkerResult{FinishedAt: time.Now().UTC(), Result: taskError("Cannot start standby worker: " + err.Error())})
	}
	return b.monitor(ctx, req.Token, logger)
}

func (b *standbyBinding) cleanup() {
	if b.local != "" {
		automation.CleanupWorker(b.home, b.local)
		if err := os.Remove(b.receipt); err != nil && !errors.Is(err, os.ErrNotExist) {
			slog.Warn("cannot remove standby receipt", "error", err)
		}
		b.local, b.localProvider, b.pending = "", "", nil
	}
	if b.release != nil {
		b.release()
		b.release = nil
	}
}

func (b *standbyBinding) monitor(ctx context.Context, token string, logger *slog.Logger) error {
	var last time.Time
	progress := func(_ string) {
		if time.Since(last) < time.Second {
			return
		}
		last = time.Now()
		var snap standbyOffer
		if err := b.update(func(o *standbyOffer) (bool, error) { snap = *o; return false, nil }); err != nil {
			logger.Warn("cannot poll standby stop", "task", b.Task, "error", err)
		} else if snap.Token == token {
			if b.host == b.Primary {
				b.current.Store(&snap)
			}
			if snap.Stop {
				if err := automation.StopWorker(b.home, token); err != nil {
					logger.Warn("cannot stop standby worker", "error", err)
				}
			}
		}
	}
	out, ok := automation.WaitWorker(ctx, b.home, token, progress)
	if !ok {
		return nil
	}
	if err := b.savePending(out); err != nil {
		return err
	}
	return b.sendPending()
}

// Uploading a result must not hold worker capacity or the project lock. Save
// delivery state locally first, so a restart retries only the upload.
func (b *standbyBinding) savePending(out automation.WorkerResult) error {
	if err := automation.Save(b.receipt, standbyReceipt{Token: b.local, Provider: b.localProvider, Outcome: &out}); err != nil {
		return err
	}
	b.pending = &out
	if b.release != nil {
		b.release()
		b.release = nil
	}
	return nil
}

func (b *standbyBinding) sendPending() error {
	if err := b.report(b.local, *b.pending); err != nil {
		return err
	}
	b.cleanup()
	return nil
}

func (b *standbyBinding) eligible(o standbyOffer, now time.Time) bool {
	if o.Hold || (b.host == b.Primary && len(o.Pending) > 0) || o.Due == "" || o.Token != "" || o.Revision == "" || o.Seen.IsZero() {
		return false
	}
	due, err := time.Parse(time.RFC3339, o.Due)
	if err != nil || now.Before(due) {
		return false
	}
	if b.host == b.Primary {
		return true
	}
	return !now.Before(o.Seen.Add(b.grace)) && (!now.Before(due.Add(b.grace)) || b.shouldContinue(o) && len(o.Pending) > 0)
}

func (b *standbyBinding) prepare(ctx context.Context, offer standbyOffer, now time.Time, source QuotaSource) (automation.WorkerRequest, quotaDecision, string, error) {
	req := offer.Request
	if offer.Hosted != b.Hosted || b.Hosted && b.Credentials != "local-cli" {
		return req, quotaDecision{}, "", errors.New("both hosts must explicitly authorize hosted execution and local credentials")
	}
	if err := b.validate(req); err != nil {
		return req, quotaDecision{}, "", err
	}
	canonicalDir, err := filepath.EvalSymlinks(b.dir)
	if err != nil || canonicalDir != filepath.Clean(b.dir) {
		return req, quotaDecision{}, "", errors.New("standby working directory must exist and be canonical")
	}
	req.Job.Cwd = new(b.dir)
	if req.Legacy {
		if limitsReached(&req.Job, now) {
			return req, quotaDecision{}, "", nil
		}
		provider := req.Job.Target.ProviderID
		if cfg := req.Job.Target.Config; cfg != nil {
			copyCfg := *cfg
			copyCfg.Cwd = b.dir
			req.Job.Target.Config = &copyCfg
			provider = cfg.Provider
		}
		return req, quotaDecision{provider: provider}, offer.Due, b.store.Projects().Probe(b.dir, []string{provider}, false)
	}
	req.Plan.Cwd = b.dir
	if err := validatePlan(req.Plan); err != nil {
		return req, quotaDecision{}, "", err
	}
	at, end, err := currentSlot(protocol.IdeaTask{Plan: req.Plan, NextAt: offer.Due}, now)
	if err != nil || !withinWindow(now, end) {
		return req, quotaDecision{}, "", err
	}
	req.End = end
	ideas := b.store.Ideas
	decision, err := ideas.chooseAllowed(ctx, b.Task, req.Plan, source, b.Providers)
	if err != nil {
		return req, quotaDecision{}, "", err
	}
	req.Plan = ideas.selectedPlan(b.Task, req.Plan, decision.provider)
	req.Job.Target.ProviderID = decision.provider
	return req, decision, stamp(at), nil
}

func (b *standbyBinding) take(ctx context.Context, offer standbyOffer, now time.Time, source QuotaSource) (*automation.WorkerRequest, error) {
	projects := b.store.Projects()
	if !b.eligible(offer, now) {
		projects.Forget(b.Task)
		return nil, nil
	}
	begin := time.Now()
	req, decision, scheduled, err := b.prepare(ctx, offer, now, source)
	provider := decision.provider
	if err != nil {
		projects.Block(b.Task, err.Error())
		return nil, err
	}
	if provider == "" || ctx.Err() != nil {
		projects.Forget(b.Task)
		return nil, nil
	}
	if !slices.Contains(b.Providers, provider) {
		return nil, errors.New("selected provider is not allowed by standby configuration")
	}
	release, refund, ok := projects.ReserveChecked(b.Task, b.dir, []string{provider}, req.Plan.Priority, decision.hold)
	if !ok {
		return nil, nil
	}
	// The primary may have withdrawn or replaced the offer during a slow
	// quota check. Validate the generation and eligibility inside the lock.
	var claimed standbyOffer
	err = b.update(func(o *standbyOffer) (bool, error) {
		start := now.Add(time.Since(begin)).UTC()
		if ctx.Err() != nil || projects.Mode() != "active" || o.Hosted != offer.Hosted || o.Revision != offer.Revision || !b.eligible(*o, start) || !withinWindow(start, req.End) || (req.Legacy && limitsReached(&req.Job, start)) {
			return false, nil
		}
		o.Token, o.Owner, o.Started, o.Provider, o.Scheduled = uuid.NewString(), b.host, start, provider, scheduled
		o.Model = req.Plan.Model
		claimed = *o
		return true, nil
	})
	if err != nil || claimed.Token == "" {
		refund()
		release()
		return nil, err
	}
	b.release = release
	req.Token = claimed.Token
	if req.Plan.TimeoutMinutes > 0 {
		req.Deadline = claimed.Started.Add(time.Duration(req.Plan.TimeoutMinutes) * time.Minute)
	}
	if b.host == b.Primary {
		b.current.Store(&claimed)
	}
	return &req, nil
}
