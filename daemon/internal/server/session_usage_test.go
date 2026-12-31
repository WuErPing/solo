package server

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/WuErPing/solo/protocol"
	usageprovider "github.com/WuErPing/solo/usage/provider"
)

// stubUsageProvider is a fake quota provider registered via the usage
// provider registry for tests.
type stubUsageProvider struct {
	name  string
	err   error
	calls *int32
}

func (p *stubUsageProvider) Name() string { return p.name }

func (p *stubUsageProvider) Fetch(_ context.Context) (*usageprovider.Snapshot, error) {
	if p.calls != nil {
		atomic.AddInt32(p.calls, 1)
	}
	if p.err != nil {
		return nil, p.err
	}
	return &usageprovider.Snapshot{
		Provider:  p.name,
		Plan:      &usageprovider.Plan{Name: "Pro", Tier: "pro"},
		Quotas:    []usageprovider.Quota{{Name: "weekly", Label: "Weekly usage"}},
		FetchedAt: time.Now(),
	}, nil
}

func registerStubUsageProvider(name string, err error, calls *int32) {
	usageprovider.Register(name, func(_ usageprovider.Config) (usageprovider.Provider, error) {
		return &stubUsageProvider{name: name, err: err, calls: calls}, nil
	})
}

func writeUsageConfig(t *testing.T, contents string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "usage.json")
	if err := os.WriteFile(path, []byte(contents), 0o600); err != nil {
		t.Fatalf("write config: %v", err)
	}
	return path
}

func TestUsageQuotaServiceList(t *testing.T) {
	registerStubUsageProvider("stub-ok", nil, nil)
	registerStubUsageProvider("stub-fail", errors.New("boom"), nil)

	tests := []struct {
		name          string
		config        string // empty means the file does not exist
		wantSnapshots int
		wantErrKeys   []string
		wantTopErr    bool
	}{
		{
			name:          "success",
			config:        `{"providers":{"stub-ok":{"enabled":true,"apiKey":"x"}}}`,
			wantSnapshots: 1,
		},
		{
			name: "partial failure",
			config: `{"providers":{
				"stub-ok":{"enabled":true,"apiKey":"x"},
				"stub-fail":{"enabled":true,"apiKey":"x"}
			}}`,
			wantSnapshots: 1,
			wantErrKeys:   []string{"stub-fail"},
		},
		{
			name: "fetch and configuration errors are both reported",
			config: `{"providers":{
				"stub-fail":{"enabled":true},
				"xiaomimimo":{"enabled":true,"apiKey":"sk-not-a-plan-key"}
			}}`,
			wantErrKeys: []string{"stub-fail", "xiaomimimo"},
		},
		{
			name:          "all providers fail still returns a result",
			config:        `{"providers":{"stub-fail":{"enabled":true,"apiKey":"x"}}}`,
			wantSnapshots: 0,
			wantErrKeys:   []string{"stub-fail"},
		},
		{
			name:          "config missing is not an error",
			config:        "",
			wantSnapshots: 0,
		},
		{
			name:          "no enabled providers is not an error",
			config:        `{"providers":{"stub-ok":{"enabled":false,"apiKey":"x"}}}`,
			wantSnapshots: 0,
		},
		{
			name:          "unknown provider is reported per provider",
			config:        `{"providers":{"nope":{"enabled":true,"apiKey":"x"}}}`,
			wantSnapshots: 0,
			wantErrKeys:   []string{"nope"},
		},
		{
			name:       "malformed config is a top-level error",
			config:     `{not json`,
			wantTopErr: true,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			configPath := filepath.Join(t.TempDir(), "usage.json")
			if tc.config != "" {
				configPath = writeUsageConfig(t, tc.config)
			}
			svc := newUsageQuotaService(configPath, time.Minute)

			res := svc.list(context.Background(), false)

			if tc.wantTopErr {
				if res.topErr == nil {
					t.Fatal("expected a top-level error")
				}
				return
			}
			if res.topErr != nil {
				t.Fatalf("unexpected top-level error: %v", res.topErr)
			}
			if len(res.snapshots) != tc.wantSnapshots {
				t.Errorf("snapshots: got %d, want %d", len(res.snapshots), tc.wantSnapshots)
			}
			for _, key := range tc.wantErrKeys {
				if _, ok := res.errs[key]; !ok {
					t.Errorf("expected per-provider error for %q, got %v", key, res.errs)
				}
			}
			if len(tc.wantErrKeys) == 0 && len(res.errs) != 0 {
				t.Errorf("unexpected per-provider errors: %v", res.errs)
			}
			if res.cachedAt.IsZero() {
				t.Error("expected cachedAt to be set")
			}
		})
	}
}

func TestUsageQuotaServiceCache(t *testing.T) {
	var calls int32
	registerStubUsageProvider("stub-cache", nil, &calls)
	configPath := writeUsageConfig(t, `{"providers":{"stub-cache":{"enabled":true,"apiKey":"x"}}}`)
	svc := newUsageQuotaService(configPath, time.Minute)

	svc.list(context.Background(), false)
	svc.list(context.Background(), false)
	if got := atomic.LoadInt32(&calls); got != 1 {
		t.Fatalf("expected cached second call, fetch count = %d", got)
	}

	// forceRefresh bypasses the cache.
	svc.list(context.Background(), true)
	if got := atomic.LoadInt32(&calls); got != 2 {
		t.Fatalf("expected forceRefresh to refetch, fetch count = %d", got)
	}

	// An expired entry is refetched.
	expiring := newUsageQuotaService(configPath, 20*time.Millisecond)
	expiring.list(context.Background(), false)
	time.Sleep(30 * time.Millisecond)
	expiring.list(context.Background(), false)
	if got := atomic.LoadInt32(&calls); got != 4 {
		t.Fatalf("expected refetch after TTL expiry, fetch count = %d", got)
	}
}

func TestHandleUsageQuotaList(t *testing.T) {
	registerStubUsageProvider("stub-ws", nil, nil)
	configPath := writeUsageConfig(t, `{"providers":{"stub-ws":{"enabled":true,"apiKey":"x"}}}`)

	old := usageQuotas
	usageQuotas = newUsageQuotaService(configPath, time.Minute)
	defer func() { usageQuotas = old }()

	_, ts := newTestWSServer(t)
	conn := dialAndHello(t, ts.URL, "client-usage-quota-list")
	defer conn.Close()
	readInitialMessages(t, conn)

	conn.WriteJSON(protocol.WSInboundMessage{
		Type: "session",
		Message: mustMarshal(map[string]interface{}{
			"type":      "usage/quota/list",
			"requestId": "req-usage-1",
		}),
	})

	resp := readUntilType(t, conn, "usage/quota/list/response")
	payload := decodeSessionPayload[protocol.UsageQuotaListResponsePayload](t, resp)
	if payload.Error != nil {
		t.Fatalf("unexpected error: %s", *payload.Error)
	}
	if len(payload.Snapshots) != 1 {
		t.Fatalf("expected 1 snapshot, got %d", len(payload.Snapshots))
	}
	snap := payload.Snapshots[0]
	if snap.Provider != "stub-ws" {
		t.Errorf("provider mismatch: got %q", snap.Provider)
	}
	if snap.Plan == nil || snap.Plan.Name != "Pro" {
		t.Errorf("plan mismatch: got %+v", snap.Plan)
	}
	if len(snap.Quotas) != 1 || snap.Quotas[0].Name != "weekly" {
		t.Errorf("quotas mismatch: got %+v", snap.Quotas)
	}
	if snap.FetchedAt == "" || payload.CachedAt == "" {
		t.Errorf("expected RFC3339 timestamps, got fetchedAt=%q cachedAt=%q", snap.FetchedAt, payload.CachedAt)
	}
	fmt.Println("snapshot:", snap.Provider, "quotas:", len(snap.Quotas))
}

func TestUsageQuotaListStreamsOnlyWhenRequested(t *testing.T) {
	release := make(chan struct{})
	registerStubUsageProvider("quick", nil, nil)
	usageprovider.Register("waiting", func(usageprovider.Config) (usageprovider.Provider, error) {
		return quotaProbe(func(ctx context.Context) (*usageprovider.Snapshot, error) {
			select {
			case <-release:
				return nil, errors.New("quota unavailable")
			case <-ctx.Done():
				return nil, ctx.Err()
			}
		}), nil
	})
	old := usageQuotas
	usageQuotas = newUsageQuotaService(writeUsageConfig(t,
		`{"providers":{"quick":{"enabled":true},"waiting":{"enabled":true}}}`), time.Minute)
	defer func() { usageQuotas = old }()
	_, ts := newTestWSServer(t)
	conn := dialAndHello(t, ts.URL, "usage-progress")
	defer conn.Close()
	readInitialMessages(t, conn)

	send := func(id string, stream bool) {
		t.Helper()
		if err := conn.WriteJSON(protocol.WSInboundMessage{Type: "session", Message: mustMarshal(map[string]any{
			"type": "usage/quota/list", "requestId": id, "stream": stream,
		})}); err != nil {
			t.Fatal(err)
		}
	}
	read := func() protocol.UsageQuotaListResponsePayload {
		t.Helper()
		return decodeSessionPayload[protocol.UsageQuotaListResponsePayload](t, readUntilType(t, conn, "usage/quota/list/response"))
	}
	send("legacy", false)
	send("dashboard", true)
	first := read()
	close(release)
	if !first.Partial || first.RequestID != "dashboard" || len(first.Snapshots) != 1 || first.Snapshots[0].Provider != "quick" {
		t.Fatalf("expected a usable card while the other provider was blocked, got %+v", first)
	}
	want := map[string]bool{"legacy": true, "dashboard": true}
	for range 2 {
		final := read()
		if !want[final.RequestID] || final.Partial || len(final.Snapshots) != 1 || final.Errors["waiting"] != "quota unavailable" {
			t.Fatalf("expected one complete response per reader, got %+v", final)
		}
		delete(want, final.RequestID)
	}
}

func TestSharedQuotaCacheIsolatedByProvider(t *testing.T) {
	var a, b int32
	registerStubUsageProvider("metered-a", nil, &a)
	registerStubUsageProvider("other-b", nil, &b)
	path := writeUsageConfig(t, `{"providers":{"metered-a":{"enabled":true,"apiKey":"a"},"other-b":{"enabled":true,"apiKey":"b"}}}`)
	svc := newUsageQuotaService(path, time.Minute)
	onlyA := func(name string) bool { return name == "metered-a" }
	read := func() {
		t.Helper()
		got := svc.fetchProviders(t.Context(), onlyA, false)
		if len(got.snapshots) != 1 || got.snapshots[0].Provider != "metered-a" {
			t.Fatal("bad partial result")
		}
	}
	read()
	if atomic.LoadInt32(&b) != 0 {
		t.Fatal("admission queried unrelated account")
	}
	if len(svc.list(t.Context(), false).snapshots) != 2 {
		t.Fatal("filtered result leaked into full list")
	}
	read()
	if a != 1 || b != 1 {
		t.Fatalf("readings not shared: %d %d", a, b)
	}
	svc.invalidate([]string{"metered-a"})
	svc.list(t.Context(), false)
	if a != 2 || b != 1 {
		t.Fatal("task completion should invalidate only its provider")
	}
	svc.fetchProviders(t.Context(), onlyA, true)
	if a != 3 || b != 1 {
		t.Fatal("retry must take a fresh measurement")
	}
	if err := os.WriteFile(path, []byte(`{"providers":{"metered-a":{"enabled":true,"apiKey":"new"}}}`), 0600); err != nil {
		t.Fatal(err)
	}
	if len(svc.list(t.Context(), false).snapshots) != 1 || a != 4 {
		t.Fatal("configuration change served previous account")
	}
}

type quotaProbe func(context.Context) (*usageprovider.Snapshot, error)

func (p quotaProbe) Name() string                                               { return "probe" }
func (p quotaProbe) Fetch(ctx context.Context) (*usageprovider.Snapshot, error) { return p(ctx) }

func TestSharedQuotaCancellationResetAndInvalidation(t *testing.T) {
	started, finish := make(chan struct{}), make(chan struct{})
	var calls atomic.Int32
	usageprovider.Register("probe", func(usageprovider.Config) (usageprovider.Provider, error) {
		return quotaProbe(func(ctx context.Context) (*usageprovider.Snapshot, error) {
			n := calls.Add(1)
			reset := time.Now().Add(time.Hour)
			if n == 1 {
				close(started)
				select {
				case <-finish:
				case <-ctx.Done():
					return nil, ctx.Err()
				}
			}
			if n == 2 {
				reset = time.Now().Add(-time.Second)
			}
			return &usageprovider.Snapshot{Provider: "probe", Quotas: []usageprovider.Quota{{ResetAt: &reset}}, FetchedAt: time.Now()}, nil
		}), nil
	})
	svc := newUsageQuotaService(writeUsageConfig(t, `{"providers":{"probe":{"enabled":true}}}`), time.Minute)
	ctx, cancel := context.WithCancel(t.Context())
	left := make(chan struct{})
	go func() { defer close(left); svc.list(ctx, false) }()
	<-started
	cancel()
	select {
	case <-left:
	case <-time.After(time.Second):
		t.Fatal("caller cancellation blocked")
	}
	svc.invalidate([]string{"probe"})
	if len(svc.list(t.Context(), false).snapshots) != 1 || calls.Load() != 2 {
		t.Fatal("new read joined invalidated fetch")
	}
	close(finish)
	svc.list(t.Context(), false)
	svc.list(t.Context(), false)
	if calls.Load() != 3 {
		t.Fatal("cache served a previous window or stale in-flight value", calls.Load())
	}
}

func TestQuotaRetrySkipsPriorTurnRead(t *testing.T) {
	started, finish := make(chan struct{}), make(chan struct{})
	var calls atomic.Int32
	reset := time.Now().Truncate(time.Second).Add(time.Minute + 450*time.Millisecond)
	usageprovider.Register("probe", func(usageprovider.Config) (usageprovider.Provider, error) {
		return quotaProbe(func(ctx context.Context) (*usageprovider.Snapshot, error) {
			if calls.Add(1) == 1 {
				close(started)
				select {
				case <-finish:
				case <-ctx.Done():
					return nil, ctx.Err()
				}
			}
			return &usageprovider.Snapshot{Provider: "probe", Quotas: []usageprovider.Quota{{ResetAt: &reset}}, FetchedAt: time.Now()}, nil
		}), nil
	})
	svc := newUsageQuotaService(writeUsageConfig(t, `{"providers":{"probe":{"enabled":true}}}`), time.Minute)
	first := make(chan usageQuotaResult, 1)
	go func() { first <- svc.list(t.Context(), false) }()
	<-started
	ctx, cancel := context.WithTimeout(t.Context(), time.Second)
	defer cancel()
	res := svc.fetchProviders(ctx, func(string) bool { return true }, true)
	close(finish)
	if len(res.snapshots) != 1 || calls.Load() != 2 || *res.snapshots[0].Quotas[0].ResetAt != reset.Format(time.RFC3339Nano) {
		t.Fatal("stale retry or lost reset precision")
	}
	if len((<-first).snapshots) != 1 || calls.Load() != 2 {
		t.Fatal("dashboard did not adopt newer result")
	}
}

func TestSharedQuotaWindowResetsDuringAutoLookup(t *testing.T) {
	var calls atomic.Int32
	first := make(chan time.Time, 1)
	for _, provider := range []string{"fast-probe", "slow-probe"} {
		usageprovider.Register(provider, func(usageprovider.Config) (usageprovider.Provider, error) {
			return quotaProbe(func(ctx context.Context) (*usageprovider.Snapshot, error) {
				reset := time.Now().Add(time.Hour)
				if provider == "fast-probe" && calls.Add(1) == 1 {
					reset = time.Now().Add(10 * time.Millisecond)
					first <- reset
				}
				if provider == "slow-probe" {
					select {
					case deadline := <-first:
						<-time.After(time.Until(deadline))
					case <-ctx.Done():
						return nil, ctx.Err()
					}
				}
				return &usageprovider.Snapshot{Provider: provider, Quotas: []usageprovider.Quota{{ResetAt: &reset}}, FetchedAt: time.Now()}, nil
			}), nil
		})
	}
	svc := newUsageQuotaService(writeUsageConfig(t, `{"providers":{"fast-probe":{"enabled":true},"slow-probe":{"enabled":true}}}`), time.Minute)
	res := svc.fetchProviders(t.Context(), func(string) bool { return true }, false)
	if calls.Load() != 2 || len(res.snapshots) != 2 {
		t.Fatal("expired result escaped concurrent lookup", calls.Load())
	}
}
