package schedule

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"

	"github.com/WuErPing/solo/daemon/internal/automation"
)

// Each completed hosted run has a signed, immutable receipt. The shared
// coordination record contains only its token until the primary acknowledges
// it. Never advance the schedule before the full report is durable.
func (b *standbyBinding) reportSpool(token string) automation.StandbySpool {
	return b.spool.Receipt(token)
}

func (b *standbyBinding) saveReport(o standbyOffer) (standbyOffer, error) {
	o.Pending = nil
	err := b.exchange(context.Background(), b.reportSpool(o.Token), func(raw []byte) ([]byte, error) {
		if raw == nil {
			return json.Marshal(o)
		}
		var saved standbyOffer
		if json.Unmarshal(raw, &saved) != nil || saved.Token != o.Token || saved.Revision != o.Revision || saved.Outcome == nil {
			return nil, errors.New("conflicting hosted task receipt")
		}
		o = saved
		return nil, nil
	})
	return o, err
}

func (b *standbyBinding) importPending(token string) error {
	if !automation.ValidToken(token) {
		return errors.New("invalid standby report reference")
	}
	var saved standbyOffer
	err := b.exchange(context.Background(), b.reportSpool(token), func(raw []byte) ([]byte, error) {
		if json.Unmarshal(raw, &saved) != nil || saved.Token != token || saved.Owner != b.Backup || saved.Outcome == nil {
			return nil, errors.New("missing or invalid hosted task receipt")
		}
		return nil, nil
	})
	if err != nil {
		return err
	}
	defer b.lockStore()()
	return b.importResult(saved)
}

// Record a hosted response and the next authorized occurrence together. This
// path cannot run for a missing result. Time never transfers an active claim.
func (b *standbyBinding) finishHosted(completed standbyOffer) error {
	saved, err := b.saveReport(completed)
	if err != nil {
		return err
	}
	return b.update(func(o *standbyOffer) (bool, error) {
		if o.Token != saved.Token || o.Revision != saved.Revision || o.Owner != b.host || o.Outcome != nil {
			return false, errors.New("hosted claim changed before publication")
		}
		pending := append(o.Pending, o.Token)
		next, req := nextHosted(saved)
		*o = standbyOffer{Hosted: true, Hold: o.Hold, Pending: pending, Revision: uuid.NewString(), Due: next, Request: req, Seen: o.Seen, Through: o.Scheduled}
		return true, nil
	})
}

func nextHosted(o standbyOffer) (string, automation.WorkerRequest) {
	req := o.Request
	end := o.Outcome.FinishedAt
	if end.Before(o.Started) || o.Outcome.Interrupted || o.Outcome.Result.Interrupted {
		return "", req
	}
	var next *time.Time
	if req.Legacy {
		if req.Job.MaxRuns != nil {
			req.Job.MaxRuns = new(*req.Job.MaxRuns - 1)
		}
		if !limitsReached(&req.Job, end) {
			next = NextRunAt(req.Job.Cadence, end)
		}
	} else if req.Plan.Repeat != "once" && req.Plan.Repeat != "now" {
		if at, err := nextIdeaStart(req.Plan, end); err == nil {
			next = &at
		}
	}
	if next == nil || stamp(*next) <= o.Scheduled {
		return "", req
	}
	due := stamp(*next)
	if req.Legacy {
		req.Job.NextRunAt = &due
	}
	return due, req
}

func (b *standbyBinding) report(token string, out automation.WorkerResult) error {
	out.Interrupted = out.Interrupted || out.Result.Interrupted
	var completed standbyOffer
	err := b.update(func(o *standbyOffer) (bool, error) {
		if o.Token != token || o.Owner != b.host || o.Outcome != nil {
			return false, errors.New("standby claim changed before saving result")
		}
		o.Outcome = &out
		completed = *o
		return !b.shouldContinue(*o), nil
	})
	if err != nil {
		return err
	}
	if b.shouldContinue(completed) {
		if err = b.finishHosted(completed); err != nil {
			return fmt.Errorf("advance hosted task: %w", err)
		}
	}
	b.store.Projects().Observe(completed.Provider, out.Result, completed.Started)
	return nil
}

func (b *standbyBinding) shouldContinue(o standbyOffer) bool {
	return b.host == b.Backup && o.Hosted && b.Hosted && b.Credentials == "local-cli"
}
