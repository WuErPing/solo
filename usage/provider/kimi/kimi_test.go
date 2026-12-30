package kimi

import (
	"context"
	"math"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/WuErPing/solo/usage/provider"
)

func newTestClient(t *testing.T, handler http.HandlerFunc) *Client {
	t.Helper()
	srv := httptest.NewServer(handler)
	t.Cleanup(srv.Close)
	c, err := New(provider.Config{APIKey: "sk-kimi-test", Endpoint: srv.URL})
	if err != nil {
		t.Fatal(err)
	}
	return c
}

const realResponse = `{
	"user": {
		"userId": "cnsjeqg3r07068eeuki0",
		"region": "REGION_CN",
		"membership": {"level": "LEVEL_INTERMEDIATE"}
	},
	"usage": {
		"limit": "100",
		"used": "12",
		"remaining": "88",
		"resetTime": "2026-07-28T06:15:37.520232Z"
	},
	"limits": [
		{
			"window": {"duration": 300, "timeUnit": "TIME_UNIT_MINUTE"},
			"detail": {
				"limit": "100",
				"used": "3",
				"remaining": "97",
				"resetTime": "2026-07-27T15:15:37.520232Z"
			}
		}
	],
	"parallel": {"limit": "20"}
}`

func TestFetchRealFormat(t *testing.T) {
	c := newTestClient(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/usages" {
			t.Errorf("unexpected path: %s", r.URL.Path)
		}
		if got := r.Header.Get("Authorization"); got != "Bearer sk-kimi-test" {
			t.Errorf("auth header = %q", got)
		}
		if got := r.Header.Get("User-Agent"); got != userAgent {
			t.Errorf("user-agent = %q", got)
		}
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte(realResponse))
	})

	snap, err := c.Fetch(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if snap.Provider != "kimi" {
		t.Errorf("provider = %q", snap.Provider)
	}
	if snap.Plan == nil || snap.Plan.Name != "Intermediate" {
		t.Errorf("plan = %+v, want Intermediate", snap.Plan)
	}
	if len(snap.Quotas) != 3 {
		t.Fatalf("quotas = %d, want 3 (weekly + rate + parallel)", len(snap.Quotas))
	}

	weekly := snap.Quotas[0]
	if weekly.Name != "weekly_usage" {
		t.Errorf("quota[0].name = %q", weekly.Name)
	}
	if weekly.Used == nil || *weekly.Used != 12 {
		t.Errorf("quota[0].used = %v, want 12", weekly.Used)
	}
	if weekly.Limit == nil || *weekly.Limit != 100 {
		t.Errorf("quota[0].limit = %v, want 100", weekly.Limit)
	}
	if weekly.UsedPct == nil || *weekly.UsedPct != 12.0 {
		t.Errorf("quota[0].usedPct = %v, want 12.0", weekly.UsedPct)
	}
	if weekly.ResetAt == nil {
		t.Error("quota[0].resetAt is nil")
	}
	if weekly.ResetIn == "" {
		t.Error("quota[0].resetIn is empty")
	}
	if weekly.WindowStart == nil || weekly.ResetAt == nil {
		t.Fatal("quota[0].windowStart is nil")
	}
	if got := weekly.ResetAt.Sub(*weekly.WindowStart); got != 7*24*time.Hour {
		t.Errorf("quota[0] window length = %v, want 7d", got)
	}

	rate := snap.Quotas[1]
	if rate.Name != "5h_limit" {
		t.Errorf("quota[1].name = %q, want 5h_limit", rate.Name)
	}
	if rate.Label != "5h" {
		t.Errorf("quota[1].label = %q, want 5h", rate.Label)
	}
	if rate.UsedPct == nil || *rate.UsedPct != 3.0 {
		t.Errorf("quota[1].usedPct = %v, want 3.0", rate.UsedPct)
	}
	if rate.WindowStart == nil || rate.ResetAt == nil {
		t.Fatal("quota[1].windowStart is nil")
	}
	if got := rate.ResetAt.Sub(*rate.WindowStart); got != 5*time.Hour {
		t.Errorf("quota[1] window length = %v, want 5h", got)
	}

	parallel := snap.Quotas[2]
	if parallel.Name != "parallel" {
		t.Errorf("quota[2].name = %q", parallel.Name)
	}
	if parallel.Limit == nil || *parallel.Limit != 20 {
		t.Errorf("quota[2].limit = %v, want 20", parallel.Limit)
	}
	if parallel.WindowStart != nil {
		t.Errorf("quota[2].windowStart = %v, want nil", parallel.WindowStart)
	}
}

func TestFetchNumericJSON(t *testing.T) {
	c := newTestClient(t, func(w http.ResponseWriter, _ *http.Request) {
		w.Write([]byte(`{
			"usage": {"limit": 200, "used": 50, "remaining": 150, "resetTime": "2026-08-01T00:00:00Z"},
			"limits": []
		}`))
	})

	snap, err := c.Fetch(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	q := snap.Quotas[0]
	if q.Used == nil || *q.Used != 50 {
		t.Errorf("used = %v, want 50", q.Used)
	}
	if q.UsedPct == nil || *q.UsedPct != 25.0 {
		t.Errorf("usedPct = %v, want 25.0", q.UsedPct)
	}
}

func TestFetchUnauthorized(t *testing.T) {
	c := newTestClient(t, func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusUnauthorized)
	})

	_, err := c.Fetch(context.Background())
	if err == nil {
		t.Fatal("expected error for 401")
	}
}

func TestFetchRateLimited(t *testing.T) {
	c := newTestClient(t, func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusTooManyRequests)
	})

	_, err := c.Fetch(context.Background())
	if err == nil {
		t.Fatal("expected error for 429")
	}
}

func TestFetchInvalidFormat(t *testing.T) {
	c := newTestClient(t, func(w http.ResponseWriter, _ *http.Request) {
		w.Write([]byte(`{"unknown": true}`))
	})

	_, err := c.Fetch(context.Background())
	if err == nil {
		t.Fatal("expected error for unrecognized format")
	}
}

func TestNewRequiresAPIKey(t *testing.T) {
	_, err := New(provider.Config{})
	if err == nil {
		t.Fatal("expected error for empty apiKey")
	}
}

func TestNormalizeTimeUnit(t *testing.T) {
	cases := []struct{ in, want string }{
		{"TIME_UNIT_MINUTE", "MINUTE"},
		{"TIME_UNIT_HOUR", "HOUR"},
		{"MINUTE", "MINUTE"},
	}
	for _, tc := range cases {
		if got := normalizeTimeUnit(tc.in); got != tc.want {
			t.Errorf("normalizeTimeUnit(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

func TestNormalizeLevel(t *testing.T) {
	cases := []struct{ in, want string }{
		{"LEVEL_INTERMEDIATE", "Intermediate"},
		{"LEVEL_BASIC", "Basic"},
	}
	for _, tc := range cases {
		if got := normalizeLevel(tc.in); got != tc.want {
			t.Errorf("normalizeLevel(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

func TestWindowLabel(t *testing.T) {
	cases := []struct {
		duration float64
		unit     string
		want     string
	}{
		{300, "MINUTE", "5h"},
		{60, "MINUTE", "1h"},
		{30, "MINUTE", "30m"},
		{5, "HOUR", "5h"},
		{1, "DAY", "1d"},
		{1, "MONTH", "1mo"},
	}
	for _, tc := range cases {
		if got := windowLabel(tc.duration, tc.unit); got != tc.want {
			t.Errorf("windowLabel(%v, %q) = %q, want %q", tc.duration, tc.unit, got, tc.want)
		}
	}
}

func TestFormatDuration(t *testing.T) {
	cases := []struct {
		d    time.Duration
		want string
	}{
		{25*time.Hour + 30*time.Minute, "1d 1h 30m"},
		{2 * time.Hour, "2h 0m"},
		{5 * time.Minute, "5m"},
		{0, "0m"},
		{-time.Hour, "0m"},
	}
	for _, tc := range cases {
		if got := formatDuration(tc.d); got != tc.want {
			t.Errorf("formatDuration(%v) = %q, want %q", tc.d, got, tc.want)
		}
	}
}

func TestQuotaFromRemaining(t *testing.T) {
	c := &Client{}
	var snap provider.Snapshot
	body := []byte(`{"usage":{"limit":"100","remaining":"75"},"limits":[
 {"detail":{"limit":200,"remaining":0}},
 {"detail":{"limit":200}},
 {"detail":{"limit":100,"remaining":130}},
 {"detail":{"limit":20,"remaining":5,"used":10}}
 ]}`)
	if !c.parseResponse(body, &snap) || len(snap.Quotas) != 5 {
		t.Fatal("unexpected snapshot")
	}
	for i, want := range []float64{25, 100, -1, -1, 50} {
		q := snap.Quotas[i]
		if want < 0 {
			if q.UsedPct != nil || q.Used != nil {
				t.Errorf("quota %d should be unknown", i)
			}
			continue
		}
		if q.UsedPct == nil || *q.UsedPct != want {
			t.Errorf("quota %d expected %v%%", i, want)
		}
	}
}

func TestSubscriptionWindowsSupersedeLegacy(t *testing.T) {
	c := newTestClient(t, func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`{
			"usage":{"limit":"100","remaining":"100"},
			"limits":[{"window":{"duration":300,"timeUnit":"TIME_UNIT_MINUTE"},"detail":{"used":13,"limit":100}}],
			"usages":{
				"limit_month_code":{"used_ratio":"0.3429","reset_time":"2027-01-19T06:15:49Z"},
				"limit_5h":{"used_ratio":0.1287,"reset_time":"2026-12-29T10:15:36.123Z"},
				"limit_month_total":{"used_ratio":0.3429,"reset_time":"2027-01-19T06:15:49Z"},
				"unknown":{"used_ratio":1}
			}
		}`))
	})
	snap, err := c.Fetch(t.Context())
	if err != nil || len(snap.Quotas) != 3 {
		t.Fatalf("unexpected result %+v: %v", snap, err)
	}
	for i, name := range []string{"5h_limit", "limit_month_total", "limit_month_code"} {
		q := snap.Quotas[i]
		pct := []float64{12.87, 34.29, 34.29}[i]
		if q.Name != name || q.UsedPct == nil || math.Abs(*q.UsedPct-pct) > 1e-8 || q.Used != nil || q.Limit != nil || q.ResetAt == nil {
			t.Errorf("unexpected window: %+v", q)
		}
		if i > 0 && (q.WindowStart != nil || q.ResetAt.Format(time.RFC3339) != "2027-01-19T06:15:49Z") {
			t.Errorf("do not infer a monthly cycle: %+v", q)
		}
	}
	first := snap.Quotas[0]
	if first.WindowStart == nil || first.ResetAt.Sub(*first.WindowStart) != 5*time.Hour {
		t.Fatal("expected rolling five-hour window")
	}
}

func TestPartialSubscriptionWindows(t *testing.T) {
	for _, tc := range []struct {
		body string
		want []float64
	}{
		{`{"usages":{"limit_month_total":{"used_ratio":0},"limit_5h":{"used_ratio":1}}}`, []float64{100, 0}},
		{`{"usages":{"limit_month_total":{"used_ratio":0.42}},"limits":[{"window":{"duration":5,"timeUnit":"TIME_UNIT_HOUR"},"detail":{"limit":200,"remaining":198}}]}`, []float64{1, 42}},
		{`{"usages":{"limit_5h":{"used_ratio":0.2},"limit_month_total":{"used_ratio":null,"reset_time":"bad"}}}`, []float64{20, -1}},
		{`{"usages":{"limit_5h":{"used_ratio":0},"limit_month_total":{"used_ratio":"NaN"},"limit_month_code":{"used_ratio":0.95}}}`, []float64{0, -1, 95}},
		{`{"usages":{"limit_5h":{"used_ratio":-0.01},"limit_month_total":{"used_ratio":1.5}}}`, []float64{-1, -1}},
		{`{"usages":{"limit_5h":{"used_ratio":0.75}},"usage":{"limit":100,"remaining":100}}`, []float64{75, -1}},
		{`{"usages":{"limit_month_total":{"used_ratio":0.6}}}`, []float64{-1, 60}},
	} {
		var snap provider.Snapshot
		if !(&Client{}).parseResponse([]byte(tc.body), &snap) || len(snap.Quotas) != len(tc.want) {
			t.Errorf("unexpected snapshot for %s: %+v", tc.body, snap)
			continue
		}
		for i, want := range tc.want {
			pct := snap.Quotas[i].UsedPct
			if (want < 0 && pct != nil) || (want >= 0 && (pct == nil || *pct != want)) {
				t.Errorf("%s quota %d: want %v, got %+v", tc.body, i, want, snap.Quotas[i])
			}
		}
	}
}

func TestExtraUsageOnlyWithExplicitBalanceAndCurrency(t *testing.T) {
	for _, tc := range []struct {
		extra  string
		amount float64
	}{
		{`{"balance":"21.35","currency":"CNY"}`, 21.35},
		{`{"balance":0,"currency":"CNY"}`, 0},
		{`{"balance":12}`, -1},
		{`{"balance":"NaN","currency":"CNY"}`, -1},
		{`{"enabled":true,"currency":"CNY"}`, -1},
	} {
		var snap provider.Snapshot
		body := `{"usages":{"limit_5h":{"used_ratio":0},"limit_month_total":{"used_ratio":0}},"extra_usage":` + tc.extra + `}`
		if !(&Client{}).parseResponse([]byte(body), &snap) {
			t.Fatal("usage must survive invalid extra data")
		}
		if tc.amount < 0 {
			if len(snap.Quotas) != 2 {
				t.Fatal("unexpected balance")
			}
			continue
		}
		if len(snap.Quotas) != 3 {
			t.Fatal("missing balance")
		}
		q := snap.Quotas[2]
		if q.Name != "extra_usage_balance" || q.Used == nil || *q.Used != tc.amount || q.Unit != "CNY" || q.UsedPct != nil || q.Limit != nil {
			t.Errorf("invalid balance %+v", q)
		}
	}
}

func TestCorruptLegacyWindowCannotBypassLimit(t *testing.T) {
	for _, body := range []string{
		`{"usage":{"limit":100,"used":0},"limits":[{"window":{"duration":5,"timeUnit":"HOUR"},"detail":{"used":100,"limit":100}},{"detail":{"used":"bad"}}]}`,
		`{"usage":{"limit":100,"used":"bad"},"limits":[{"window":{"duration":5,"timeUnit":"HOUR"},"detail":{"used":0,"limit":100}}]}`,
		`{"usage":{"limit":100,"used":"NaN"}}`,
	} {
		if (&Client{}).parseResponse([]byte(body), &provider.Snapshot{}) {
			t.Errorf("accepted a partially corrupt legacy response: %s", body)
		}
	}
}

func TestPercentPreservesExactReserveBoundary(t *testing.T) {
	for _, body := range []string{
		`{"usages":{"limit_5h":{"used_ratio":0.58},"limit_month_total":{"used_ratio":0}}}`,
		`{"usage":{"limit":100,"used":58}}`,
	} {
		var snap provider.Snapshot
		if !(&Client{}).parseResponse([]byte(body), &snap) || *snap.Quotas[0].UsedPct != 58 {
			t.Errorf("expected exactly 42%% left: %s", body)
		}
	}
}
