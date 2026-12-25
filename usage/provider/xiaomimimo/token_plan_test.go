package xiaomimimo

import (
	"context"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/WuErPing/solo/usage/provider"
)

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

const planJSON = `{"object":"token_plan","plan_code":"lite:year",
	"period":{"start_at":"2026-07-10 00:00:00","end_at":"2027-07-09 23:59:59"},
	"quota":{"total_credits":2000,"used_credits":500,"remaining_credits":1500}}`

func TestTokenPlan(t *testing.T) {
	c, err := New(provider.Config{APIKey: "tp-example", Extra: map[string]string{"cookie": "old"}})
	if err != nil {
		t.Fatal(err)
	}
	c.http.Transport = roundTripFunc(func(r *http.Request) (*http.Response, error) {
		if r.Method != "GET" || r.URL.String() != "https://token-plan-cn.xiaomimimo.com/v1/platform/token_plan" ||
			r.Header.Get("Authorization") != "Bearer tp-example" || r.Header.Get("Cookie") != "" {
			t.Fatal("wrong endpoint or authentication")
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(planJSON))}, nil
	})
	s, err := c.Fetch(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if len(s.Quotas) != 1 || s.Plan == nil || s.Plan.Name != "lite:year" {
		t.Fatalf("unexpected plan: %+v", s)
	}
	q := s.Quotas[0]
	if *q.Used != 500 || *q.Limit != 2000 || *q.UsedPct != 25 || q.Unit != "credits" ||
		q.WindowStart.Format(time.RFC3339) != "2026-07-10T00:00:00Z" || q.ResetAt.Format(time.RFC3339) != "2027-07-09T23:59:59Z" {
		t.Fatalf("unexpected quota: %+v", q)
	}
}

func TestLegacyCookieWithUnrelatedAPIKey(t *testing.T) {
	for _, key := range []string{"sk-legacy", "${UNSET}"} {
		c, err := New(provider.Config{APIKey: key, Extra: map[string]string{"cookie": "legacy"}})
		if err != nil || c.cookie != "legacy" || c.apiKey != "" {
			t.Fatal("legacy cookie config no longer works")
		}
	}
}

func TestMiMoCodeReadsCurrentKey(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("XDG_DATA_HOME", dir)
	if err := os.Mkdir(filepath.Join(dir, "mimocode"), 0700); err != nil {
		t.Fatal(err)
	}
	cfg := provider.Config{Extra: map[string]string{"auth": "mimocode"}}
	for _, key := range []string{"tp-first", "tp-second", "sk-unsupported"} {
		body := `{"xiaomi":{"type":"api","key":"` + key + `"},"other":{"key":"tp-wrong"}}`
		if err := os.WriteFile(filepath.Join(dir, "mimocode", "auth.json"), []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
		c, err := New(cfg)
		if key == "sk-unsupported" {
			if err == nil || strings.Contains(err.Error(), key) {
				t.Fatal("expected a redacted error for a non-plan key")
			}
			continue
		}
		if err != nil {
			t.Fatal(err)
		}
		c.http.Transport = roundTripFunc(func(r *http.Request) (*http.Response, error) {
			if r.Header.Get("Authorization") != "Bearer "+key {
				t.Fatal("did not read current Xiaomi key")
			}
			return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(planJSON))}, nil
		})
		if _, err := c.Fetch(context.Background()); err != nil {
			t.Fatal(err)
		}
	}
}

func TestTokenPlanFailsClosed(t *testing.T) {
	for _, cfg := range []provider.Config{
		{APIKey: "tp-example", Endpoint: "https://example.org"},
		{APIKey: "sk-example"},
		{Extra: map[string]string{"auth": "typo", "cookie": "old"}},
	} {
		if _, err := New(cfg); err == nil {
			t.Fatal("expected invalid configuration to fail")
		}
	}
	for _, tc := range []struct {
		status int
		body   string
	}{
		{200, `{"object":"token_plan","quota":{"total_credits":10}}`},
		{200, `{"object":"token_plan","quota":{"total_credits":0,"used_credits":0}}`},
		{401, "tp-example"},
		{302, ""},
	} {
		c, err := New(provider.Config{APIKey: "tp-example"})
		if err != nil {
			t.Fatal(err)
		}
		c.http.Transport = roundTripFunc(func(r *http.Request) (*http.Response, error) {
			if r.URL.Path != "/v1/platform/token_plan" {
				t.Fatal("unexpected redirect")
			}
			return &http.Response{StatusCode: tc.status, Header: http.Header{"Location": {"/redirect"}}, Body: io.NopCloser(strings.NewReader(tc.body))}, nil
		})
		_, err = c.Fetch(context.Background())
		if err == nil || strings.Contains(err.Error(), "tp-example") || strings.Contains(err.Error(), "cookie") {
			t.Fatalf("expected redacted API error, got %v", err)
		}
	}
}
