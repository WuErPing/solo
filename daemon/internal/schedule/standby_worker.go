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

type standbyReceipt struct{ Token, Provider string }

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
	release, ok := b.store.Projects().Restore(b.dir, []string{r.Provider})
	if !ok {
		return errors.New("conflicting active standby workers on this host")
	}
	b.release = release
	b.local = r.Token
	return nil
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
		b.local = req.Token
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
		b.local = ""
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
	if err := b.report(token, out); err != nil {
		return err
	}
	b.cleanup()
	return nil
}

func (b *standbyBinding) report(token string, out automation.WorkerResult) error {
	return b.update(func(o *standbyOffer) (bool, error) {
		if o.Token != token || o.Owner != b.host || o.Outcome != nil {
			return false, errors.New("standby claim changed before saving result")
		}
		o.Outcome = &out
		return true, nil
	})
}

func (b *standbyBinding) eligible(o standbyOffer, now time.Time) bool {
	if o.Due == "" || o.Token != "" || o.Revision == "" || o.Seen.IsZero() {
		return false
	}
	due, err := time.Parse(time.RFC3339, o.Due)
	if err != nil || now.Before(due) {
		return false
	}
	return b.host == b.Primary || (!now.Before(o.Seen.Add(b.grace)) && !now.Before(due.Add(b.grace)))
}

func (b *standbyBinding) prepare(ctx context.Context, offer standbyOffer, now time.Time, source QuotaSource) (automation.WorkerRequest, string, string, error) {
	req := offer.Request
	if err := b.validate(req); err != nil {
		return req, "", "", err
	}
	canonicalDir, err := filepath.EvalSymlinks(b.dir)
	if err != nil || canonicalDir != filepath.Clean(b.dir) {
		return req, "", "", errors.New("standby working directory must exist and be canonical")
	}
	req.Job.Cwd = new(b.dir)
	if req.Legacy {
		if limitsReached(&req.Job, now) {
			return req, "", "", nil
		}
		provider := req.Job.Target.ProviderID
		if cfg := req.Job.Target.Config; cfg != nil {
			copyCfg := *cfg
			copyCfg.Cwd = b.dir
			req.Job.Target.Config = &copyCfg
			provider = cfg.Provider
		}
		return req, provider, offer.Due, nil
	}
	req.Plan.Cwd = b.dir
	if err := validatePlan(req.Plan); err != nil {
		return req, "", "", err
	}
	at, end, err := currentSlot(protocol.IdeaTask{Plan: req.Plan, NextAt: offer.Due}, now)
	if err != nil || !withinWindow(now, end) {
		return req, "", "", err
	}
	req.End = end
	var usage []protocol.UsageQuotaSnapshot
	if metered(req.Plan.Provider) {
		if source == nil {
			return req, "", "", errors.New("quota source unavailable")
		}
		for _, q := range source(ctx, false) {
			if slices.Contains(b.Providers, q.Provider) {
				usage = append(usage, q)
			}
		}
	}
	provider := availableProvider(req.Plan, usage)
	req.Job.Target.ProviderID = provider
	return req, provider, stamp(at), nil
}

func (b *standbyBinding) take(ctx context.Context, offer standbyOffer, now time.Time, source QuotaSource) (*automation.WorkerRequest, error) {
	projects := b.store.Projects()
	if !b.eligible(offer, now) {
		projects.Forget(b.Task)
		return nil, nil
	}
	begin := time.Now()
	req, provider, scheduled, err := b.prepare(ctx, offer, now, source)
	if err != nil || provider == "" || ctx.Err() != nil {
		projects.Forget(b.Task)
		return nil, err
	}
	if !slices.Contains(b.Providers, provider) {
		return nil, errors.New("selected provider is not allowed by standby configuration")
	}
	release, ok := projects.Admit(b.Task, b.dir, []string{provider}, req.Plan.Priority)
	if !ok {
		return nil, nil
	}
	// The primary may have withdrawn or replaced the offer during a slow
	// quota check. Validate the generation and eligibility inside the lock.
	var claimed standbyOffer
	err = b.update(func(o *standbyOffer) (bool, error) {
		start := now.Add(time.Since(begin)).UTC()
		if ctx.Err() != nil || o.Revision != offer.Revision || !b.eligible(*o, start) || !withinWindow(start, req.End) || (req.Legacy && limitsReached(&req.Job, start)) {
			return false, nil
		}
		o.Token, o.Owner, o.Started, o.Provider, o.Scheduled = uuid.NewString(), b.host, start, provider, scheduled
		claimed = *o
		return true, nil
	})
	if err != nil || claimed.Token == "" {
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
