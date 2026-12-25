package codex

import (
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/WuErPing/solo/usage/provider"
)

type bucket struct {
	ID        string  `json:"limitId"`
	Name      string  `json:"limitName"`
	Plan      string  `json:"planType"`
	Primary   *window `json:"primary"`
	Secondary *window `json:"secondary"`
}

type window struct {
	Used    *float64 `json:"usedPercent"`
	Minutes int64    `json:"windowDurationMins"`
	Reset   int64    `json:"resetsAt"`
}

func snapshot(data []byte, now time.Time) (*provider.Snapshot, error) {
	var result struct {
		Legacy  bucket            `json:"rateLimits"`
		Buckets map[string]bucket `json:"rateLimitsByLimitId"`
	}
	if json.Unmarshal(data, &result) != nil {
		return nil, errors.New("codex: invalid rate limit response")
	}
	// rateLimits mirrors a bucket in the multi-bucket response. Include it
	// only for older CLIs or when the corresponding entry is missing.
	if result.Buckets == nil {
		result.Buckets = make(map[string]bucket)
	}
	id := result.Legacy.ID
	if id == "" {
		id = "codex"
	}
	if _, exists := result.Buckets[id]; !exists {
		result.Buckets[id] = result.Legacy
	}
	keys := []string{"codex"}
	for key := range result.Buckets {
		if key != "codex" {
			keys = append(keys, key)
		}
	}
	sort.Strings(keys[1:])
	s := &provider.Snapshot{Provider: "codex", FetchedAt: now}
	plan := result.Buckets["codex"].Plan
	if plan == "" {
		plan = result.Legacy.Plan
	}
	if plan != "" && plan != "unknown" {
		s.Plan = &provider.Plan{Name: strings.ToUpper(plan[:1]) + strings.ReplaceAll(plan[1:], "_", " ")}
	}
	for _, key := range keys {
		b := result.Buckets[key]
		prefix := ""
		if key != "codex" {
			prefix = b.Name
			if prefix == "" {
				prefix = key
			}
			prefix += " · "
		}
		b.Primary.appendTo(s, key+"_primary", prefix, "Primary")
		b.Secondary.appendTo(s, key+"_secondary", prefix, "Secondary")
	}
	if len(s.Quotas) == 0 {
		return nil, errors.New("codex: no usage windows available for this account")
	}
	return s, nil
}

// Codex reports percentages, not absolute request counts. A missing
// percentage is distinct from a fresh window with zero usage.
func (w *window) appendTo(s *provider.Snapshot, name, prefix, label string) {
	if w == nil || w.Used == nil || *w.Used < 0 || *w.Used > 100 {
		return
	}
	hasDuration := w.Minutes > 0 && w.Minutes <= 366*24*60
	if hasDuration {
		label = windowLabel(w.Minutes)
	}
	q := provider.Quota{Name: name, Label: prefix + label, UsedPct: w.Used}
	if w.Reset > 0 && time.Unix(w.Reset, 0).UTC().Year() <= 9999 {
		reset := time.Unix(w.Reset, 0).UTC()
		q.ResetAt = &reset
		q.ResetIn = remaining(reset.Sub(s.FetchedAt))
		if hasDuration {
			start := reset.Add(-time.Duration(w.Minutes) * time.Minute)
			q.WindowStart = &start
		}
	}
	s.Quotas = append(s.Quotas, q)
}

func windowLabel(minutes int64) string {
	switch {
	case minutes == 7*24*60:
		return "Weekly"
	case minutes == 24*60:
		return "Daily"
	case minutes%60 == 0:
		return fmt.Sprintf("%dh", minutes/60)
	default:
		return fmt.Sprintf("%dm", minutes)
	}
}

func remaining(d time.Duration) string {
	mins := max(0, int(d.Minutes()))
	if mins >= 24*60 {
		return fmt.Sprintf("%dd %dh %dm", mins/1440, mins/60%24, mins%60)
	}
	if mins >= 60 {
		return fmt.Sprintf("%dh %dm", mins/60, mins%60)
	}
	return fmt.Sprintf("%dm", mins)
}
