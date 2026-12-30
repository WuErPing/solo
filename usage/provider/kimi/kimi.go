package kimi

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/WuErPing/solo/usage/provider"
)

const (
	defaultEndpoint = "https://api.kimi.com/coding/v1"
	userAgent       = "KimiCLI/1.6"
	httpTimeout     = 10 * time.Second
)

func init() {
	provider.Register("kimi", func(cfg provider.Config) (provider.Provider, error) {
		return New(cfg)
	})
}

type Client struct {
	apiKey   string
	endpoint string
	http     *http.Client
}

func New(cfg provider.Config) (*Client, error) {
	if cfg.APIKey == "" {
		return nil, fmt.Errorf("kimi: apiKey is required (sk-kimi-xxx)")
	}
	ep := cfg.Endpoint
	if ep == "" {
		ep = defaultEndpoint
	}
	return &Client{
		apiKey:   cfg.APIKey,
		endpoint: ep,
		http:     &http.Client{Timeout: httpTimeout},
	}, nil
}

func (c *Client) Name() string { return "kimi" }

func (c *Client) Fetch(ctx context.Context) (*provider.Snapshot, error) {
	body, err := c.get(ctx, c.endpoint+"/usages")
	if err != nil {
		return nil, err
	}

	snap := &provider.Snapshot{
		Provider:  "kimi",
		FetchedAt: time.Now(),
	}

	if !c.parseResponse(body, snap) {
		return nil, fmt.Errorf("kimi: unrecognized response format")
	}
	return snap, nil
}

func (c *Client) get(ctx context.Context, url string) (json.RawMessage, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+c.apiKey)
	req.Header.Set("User-Agent", userAgent)

	resp, err := c.http.Do(req)
	if err != nil {
		return nil, fmt.Errorf("kimi: request failed: %w", err)
	}
	defer resp.Body.Close()

	data, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, fmt.Errorf("kimi: read body: %w", err)
	}

	switch resp.StatusCode {
	case http.StatusOK:
		return data, nil
	case http.StatusUnauthorized:
		return nil, fmt.Errorf("kimi: unauthorized (401) — ensure key is sk-kimi-xxx coding plan key")
	case http.StatusForbidden:
		return nil, fmt.Errorf("kimi: forbidden (403) — quota exhausted or insufficient permissions")
	case http.StatusTooManyRequests:
		return nil, fmt.Errorf("kimi: rate limited (429) — retry later")
	default:
		return nil, fmt.Errorf("kimi: unexpected status %d", resp.StatusCode)
	}
}

// numStr handles the API returning numbers as JSON strings ("100") or numbers (100).
type numStr struct {
	val   float64
	isSet bool
}

func (n *numStr) UnmarshalJSON(data []byte) error {
	var s string
	if err := json.Unmarshal(data, &s); err == nil {
		if s == "" {
			return nil
		}
		v, err := strconv.ParseFloat(s, 64)
		if err != nil {
			return err
		}
		if math.IsNaN(v) || math.IsInf(v, 0) {
			return fmt.Errorf("kimi: expected a finite number")
		}
		n.val = v
		n.isSet = true
		return nil
	}
	var v float64
	if err := json.Unmarshal(data, &v); err != nil {
		return err
	}
	n.val = v
	n.isSet = true
	return nil
}

func (n *numStr) ptr() *float64 {
	if !n.isSet {
		return nil
	}
	return &n.val
}

type apiResponse struct {
	User struct {
		Membership struct {
			Level string `json:"level"`
		} `json:"membership"`
	} `json:"user"`
	Usages     map[string]json.RawMessage `json:"usages"`
	ExtraUsage json.RawMessage            `json:"extra_usage"`
	Usage      json.RawMessage            `json:"usage"`
	Limits     json.RawMessage            `json:"limits"`
	Parallel   struct {
		Limit numStr `json:"limit"`
	} `json:"parallel"`
}

func (c *Client) parseResponse(body json.RawMessage, snap *provider.Snapshot) bool {
	var resp apiResponse
	if err := json.Unmarshal(body, &resp); err != nil {
		return false
	}
	if hasSubscriptionWindows(resp.Usages) {
		snap.Quotas = subscriptionQuotas(resp)
	} else {
		snap.Quotas = legacyQuotas(resp)
	}
	if len(snap.Quotas) == 0 {
		return false
	}

	if resp.User.Membership.Level != "" {
		snap.Plan = &provider.Plan{
			Name: normalizeLevel(resp.User.Membership.Level),
			Tier: "member",
		}
	}

	if balance, ok := extraBalance(resp.ExtraUsage); ok {
		snap.Quotas = append(snap.Quotas, balance)
	}

	if resp.Parallel.Limit.isSet {
		pq := provider.Quota{
			Name:  "parallel",
			Label: "Parallel Limit",
			Limit: resp.Parallel.Limit.ptr(),
		}
		snap.Quotas = append(snap.Quotas, pq)
	}

	return true
}

// When usages and usage coexist, the latter is a compatibility counter.
// It does not describe a weekly subscription limit.
func hasSubscriptionWindows(usages map[string]json.RawMessage) bool {
	return usages["limit_5h"] != nil || usages["limit_month_total"] != nil || usages["limit_month_code"] != nil
}

func subscriptionQuotas(resp apiResponse) []provider.Quota {
	burst := subscriptionWindow(resp.Usages["limit_5h"], "5h_limit", "5h Rolling", 5*time.Hour)
	if resp.Usages["limit_5h"] == nil {
		// During the transition some responses only include the rolling
		// window in limits[]. Never substitute the weekly counter.
		limits, _ := legacyLimits(resp.Limits) // Invalid fallback leaves the required window unknown.
		for _, limit := range limits {
			if limit.Name == burst.Name {
				limit.Label = burst.Label
				burst = limit
				break
			}
		}
	}
	// Both windows gate admission. Missing measurements stay unknown
	// (nil UsedPct) so the scheduler can wait for a fresh reading.
	quotas := []provider.Quota{
		burst,
		subscriptionWindow(resp.Usages["limit_month_total"], "limit_month_total", "Monthly Total", 0),
	}
	if raw := resp.Usages["limit_month_code"]; raw != nil {
		quotas = append(quotas, subscriptionWindow(raw, "limit_month_code", "Monthly Code", 0))
	}
	return quotas
}

func subscriptionWindow(raw json.RawMessage, name, label string, duration time.Duration) provider.Quota {
	q := provider.Quota{Name: name, Label: label}
	var item struct {
		Ratio     numStr `json:"used_ratio"`
		ResetTime string `json:"reset_time"`
	}
	if json.Unmarshal(raw, &item) != nil {
		return q
	}
	if r := item.Ratio; r.isSet && r.val >= 0 && r.val <= 1 {
		pct := percentage(r.val)
		q.UsedPct = &pct
	}
	// Monthly resets follow the subscription. Only the API knows the date.
	applyResetTime(&q, item.ResetTime, duration)
	return q
}

// Keep paid credit separate from subscription percentages. Do not infer a
// balance from the spending cap, a remaining ratio or an enabled flag.
func extraBalance(raw json.RawMessage) (provider.Quota, bool) {
	var extra struct {
		Balance  numStr `json:"balance"`
		Currency string `json:"currency"`
	}
	if len(raw) == 0 || json.Unmarshal(raw, &extra) != nil || !extra.Balance.isSet ||
		extra.Balance.val < 0 || len(extra.Currency) != 3 {
		return provider.Quota{}, false
	}
	for _, c := range extra.Currency {
		if c < 'A' || c > 'Z' {
			return provider.Quota{}, false
		}
	}
	return provider.Quota{
		Name: "extra_usage_balance", Label: "Extra Usage balance",
		Used: extra.Balance.ptr(), Unit: extra.Currency,
	}, true
}

type legacyDetail struct {
	Limit     numStr `json:"limit"`
	Used      numStr `json:"used"`
	Remaining numStr `json:"remaining"`
	ResetTime string `json:"resetTime"`
}

func (d legacyDetail) quota(name, label string, duration time.Duration) provider.Quota {
	q := provider.Quota{Name: name, Label: label, Used: d.Used.ptr(), Limit: d.Limit.ptr()}
	computePct(&q, d.Remaining.ptr())
	applyResetTime(&q, d.ResetTime, duration)
	return q
}

func legacyQuotas(resp apiResponse) []provider.Quota {
	// Never admit work based on just the surviving half of a malformed response.
	var usage legacyDetail
	if json.Unmarshal(resp.Usage, &usage) != nil || (!usage.Used.isSet && !usage.Limit.isSet) {
		return nil
	}
	limits, err := legacyLimits(resp.Limits)
	if err != nil {
		return nil
	}
	plan := usage.quota("weekly_usage", "Plan Usage", 7*24*time.Hour)
	return append([]provider.Quota{plan}, limits...)
}

func legacyLimits(raw json.RawMessage) ([]provider.Quota, error) {
	if len(raw) == 0 {
		return nil, nil
	}
	var limits []struct {
		Window struct {
			Duration float64 `json:"duration"`
			TimeUnit string  `json:"timeUnit"`
		} `json:"window"`
		Detail legacyDetail `json:"detail"`
	}
	if err := json.Unmarshal(raw, &limits); err != nil {
		return nil, err
	}
	var quotas []provider.Quota
	for _, limit := range limits {
		d, unit := limit.Window.Duration, normalizeTimeUnit(limit.Window.TimeUnit)
		quotas = append(quotas, limit.Detail.quota(windowName(d, unit), windowLabel(d, unit), windowDuration(d, unit)))
	}
	return quotas, nil
}

// Remove floating point noise before the scheduler compares against an
// integer reserve. For example, 0.58 * 100 can be just below 58.
func percentage(ratio float64) float64 {
	pct := ratio * 100
	if rounded := math.Round(pct); math.Abs(pct-rounded) < 1e-12 {
		return rounded
	}
	return pct
}

func computePct(q *provider.Quota, remaining *float64) {
	// Some accounts only report remaining and limit. A missing remaining
	// value cannot be interpreted as a fresh or exhausted window.
	if q.Used == nil && q.Limit != nil && remaining != nil && *remaining >= 0 && *remaining <= *q.Limit {
		used := *q.Limit - *remaining
		q.Used = &used
	}
	if q.Used != nil && q.Limit != nil && *q.Limit > 0 {
		pct := percentage(*q.Used / *q.Limit)
		q.UsedPct = &pct
	}
}

func applyResetTime(q *provider.Quota, resetTime string, window time.Duration) {
	if resetTime == "" {
		return
	}
	t, err := time.Parse(time.RFC3339, resetTime)
	if err != nil {
		t, err = time.Parse(time.RFC3339Nano, resetTime)
		if err != nil {
			return
		}
	}
	q.ResetAt = &t
	q.ResetIn = formatDuration(time.Until(t))
	if window > 0 {
		start := t.Add(-window)
		q.WindowStart = &start
	}
}

// windowDuration converts the API's window spec (duration + TIME_UNIT_*) to a
// time.Duration. MONTH is approximated as 30 days. Unknown units yield 0.
func windowDuration(duration float64, unit string) time.Duration {
	switch unit {
	case "MINUTE":
		return time.Duration(duration * float64(time.Minute))
	case "HOUR":
		return time.Duration(duration * float64(time.Hour))
	case "DAY":
		return time.Duration(duration * 24 * float64(time.Hour))
	case "MONTH":
		return time.Duration(duration * 30 * 24 * float64(time.Hour))
	default:
		return 0
	}
}

// normalizeTimeUnit converts "TIME_UNIT_MINUTE" → "MINUTE".
func normalizeTimeUnit(unit string) string {
	return strings.TrimPrefix(unit, "TIME_UNIT_")
}

// normalizeLevel converts "LEVEL_INTERMEDIATE" → "Intermediate".
func normalizeLevel(level string) string {
	s := strings.TrimPrefix(level, "LEVEL_")
	s = strings.ToLower(s)
	if len(s) > 0 {
		s = strings.ToUpper(s[:1]) + s[1:]
	}
	return s
}

func windowName(duration float64, unit string) string {
	return fmt.Sprintf("%s_limit", windowLabel(duration, unit))
}

func windowLabel(duration float64, unit string) string {
	switch unit {
	case "MINUTE":
		if duration >= 60 {
			return fmt.Sprintf("%.0fh", duration/60)
		}
		return fmt.Sprintf("%.0fm", duration)
	case "HOUR":
		return fmt.Sprintf("%.0fh", duration)
	case "DAY":
		return fmt.Sprintf("%.0fd", duration)
	case "MONTH":
		return fmt.Sprintf("%.0fmo", duration)
	default:
		return fmt.Sprintf("%.0f%s", duration, unit)
	}
}

func formatDuration(d time.Duration) string {
	if d < 0 {
		d = 0
	}
	days := int(d.Hours()) / 24
	hours := int(d.Hours()) % 24
	mins := int(d.Minutes()) % 60

	switch {
	case days > 0:
		return fmt.Sprintf("%dd %dh %dm", days, hours, mins)
	case hours > 0:
		return fmt.Sprintf("%dh %dm", hours, mins)
	default:
		return fmt.Sprintf("%dm", mins)
	}
}
