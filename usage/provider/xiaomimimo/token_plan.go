package xiaomimimo

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/WuErPing/solo/usage/provider"
)

// Read only the selected provider on each config load. Never import the
// credentials into usage.json or include the source file in an error.
func mimoCodeKey() (string, error) {
	dir := os.Getenv("XDG_DATA_HOME")
	if !filepath.IsAbs(dir) {
		home, err := os.UserHomeDir()
		if err != nil {
			return "", fmt.Errorf("xiaomimimo: cannot locate MiMo Code data directory")
		}
		dir = filepath.Join(home, ".local", "share")
	}
	var auth struct {
		Xiaomi struct {
			Type string `json:"type"`
			Key  string `json:"key"`
		} `json:"xiaomi"`
	}
	data, err := os.ReadFile(filepath.Join(dir, "mimocode", "auth.json"))
	if err != nil || json.Unmarshal(data, &auth) != nil || auth.Xiaomi.Type != "api" || strings.TrimSpace(auth.Xiaomi.Key) == "" {
		return "", fmt.Errorf("xiaomimimo: configure a Xiaomi Token Plan key in MiMo Code")
	}
	return strings.TrimSpace(auth.Xiaomi.Key), nil
}

// https://mimo.mi.com/docs/zh-CN/api/asset/credits-get
func (c *Client) fetchTokenPlan(ctx context.Context) (*provider.Snapshot, error) {
	body, err := c.get(ctx, "https://token-plan-cn.xiaomimimo.com/v1/platform/token_plan")
	if err != nil {
		return nil, err
	}
	var plan struct {
		Object string `json:"object"`
		Code   string `json:"plan_code"`
		Period struct {
			Start string `json:"start_at"`
			End   string `json:"end_at"`
		} `json:"period"`
		Quota struct {
			Total float64  `json:"total_credits"`
			Used  *float64 `json:"used_credits"`
		} `json:"quota"`
	}
	if json.Unmarshal(body, &plan) != nil || plan.Object != "token_plan" ||
		plan.Quota.Total <= 0 || plan.Quota.Used == nil || *plan.Quota.Used < 0 {
		return nil, fmt.Errorf("xiaomimimo: missing or invalid Token Plan quota")
	}
	pct := *plan.Quota.Used / plan.Quota.Total * 100
	q := provider.Quota{
		Name: "token_plan", Label: "Plan Usage", Unit: "credits",
		Used: plan.Quota.Used, Limit: &plan.Quota.Total, UsedPct: &pct,
	}
	// Both timestamps are UTC. Use the actual billing period, including
	// any adjustments, even if the plan name doesn't encode its length.
	start, startErr := time.Parse(time.DateTime, plan.Period.Start)
	end, endErr := time.Parse(time.DateTime, plan.Period.End)
	if startErr == nil && endErr == nil && end.After(start) {
		q.WindowStart, q.ResetAt, q.ResetIn = &start, &end, formatDuration(time.Until(end))
	}
	s := &provider.Snapshot{Provider: c.Name(), FetchedAt: time.Now(), Quotas: []provider.Quota{q}}
	if plan.Code != "" {
		s.Plan = &provider.Plan{Name: plan.Code}
	}
	return s, nil
}
