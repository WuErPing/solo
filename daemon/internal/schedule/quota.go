package schedule

import (
	"context"
	"fmt"
	"math"
	"strings"
	"time"

	"github.com/WuErPing/solo/daemon/internal/automation"
	"github.com/WuErPing/solo/protocol"
)

type forceQuotaKey struct{}

// ForceQuotaRefresh marks checks between attempts, where the preceding turn
// may have consumed some of the previously measured quota.
func ForceQuotaRefresh(ctx context.Context) bool {
	return ctx.Value(forceQuotaKey{}) == true
}

type quotaDecision struct {
	provider string
	hold     automation.QuotaHold
	reason   string
	check    time.Time
	pending  []automation.QuotaHold
}

func (d *quotaDecision) wait(reason string, check time.Time) {
	if d.reason != "" {
		d.reason += "\n"
	}
	d.reason += reason
	// Any eligible route can unblock Auto, so try the earliest one.
	if d.check.IsZero() || check.Before(d.check) {
		d.check = check
	}
}

func subscriptionWindow(provider, name string) bool {
	switch provider {
	case "kimi":
		return name != "parallel" && name != "extra_usage_balance"
	case "codex":
		return name == "codex_primary" || name == "codex_secondary"
	}
	return name != "parallel"
}

// Check every relevant window, retaining measured values separately from
// the estimate for work in flight. All blocking windows on one account
// must recover before a new admission can succeed.
func (d *quotaDecision) remaining(provider string, usage []protocol.UsageQuotaSnapshot, reserve int, hold automation.QuotaHold, now time.Time) float64 {
	remaining := 101.
	var reset, heldReset time.Time
	var details []string
	unknown := false
	for _, snap := range usage {
		if snap.Provider != provider {
			continue
		}
		for _, q := range snap.Quotas {
			if !subscriptionWindow(provider, q.Name) {
				continue
			}
			label := q.Label
			if label == "" {
				label = q.Name
			}
			if q.UsedPct == nil || math.IsNaN(*q.UsedPct) || *q.UsedPct < 0 || *q.UsedPct > 100 {
				unknown = true
				details = append(details, label+" unavailable")
				continue
			}
			left := 100 - *q.UsedPct
			remaining = min(remaining, left)
			details = append(details, fmt.Sprintf("%s %g%% left", label, math.Round(left*100)/100))
			if left > float64(reserve+hold.Percent) {
				continue
			}
			var at time.Time
			if q.ResetAt != nil {
				at, _ = time.Parse(time.RFC3339, *q.ResetAt)
			}
			if at.After(now) {
				// CheckAt is stored at second precision. Never probe the old
				// window by rounding a fractional reset down.
				if at.Nanosecond() != 0 {
					at = at.Truncate(time.Second).Add(time.Second)
				}
				details[len(details)-1] += " (resets " + at.UTC().Format("Jan 2 15:04:05 UTC") + ")"
			}
			if left > float64(reserve) {
				if at.After(now) && (heldReset.IsZero() || at.Before(heldReset)) {
					heldReset = at
				}
				continue
			}
			if !at.After(now) {
				unknown = true
			}
			if at.After(reset) {
				reset = at
			}
		}
	}
	if remaining == 101 {
		unknown = true
	}
	available := remaining - float64(hold.Percent)
	if !unknown && available > float64(reserve) {
		return available
	}
	if len(details) == 0 {
		details = []string{"usage unavailable"}
	}
	reason := fmt.Sprintf("%s · %s · reserve %d%%", provider, strings.Join(details, ", "), reserve)
	if hold.Percent > 0 {
		reason += fmt.Sprintf(" · %d%% estimated in flight", hold.Percent)
		if remaining > float64(reserve) && !unknown {
			d.pending = append(d.pending, hold)
		}
	}
	if unknown || reset.IsZero() {
		reset = now.Add(5 * time.Minute)
		if !unknown && !heldReset.IsZero() && heldReset.Before(reset) {
			reset = heldReset
		}
	}
	d.wait(reason, reset)
	return 0
}
