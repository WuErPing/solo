package codex

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/WuErPing/solo/usage/provider"
)

func TestQuotaWindows(t *testing.T) {
	now := time.Unix(1800000000, 0)
	s, err := snapshot([]byte(`{
		"accountId":"sensitive-account",
		"rateLimits":{"planType":"pro","primary":{"usedPercent":47}},
		"rateLimitsByLimitId":{
			"codex":{"planType":"pro","primary":{"usedPercent":0,"windowDurationMins":300,"resetsAt":1800003600},
				"secondary":{"usedPercent":31,"windowDurationMins":10080,"resetsAt":1800172800}},
			"extra":{"limitName":"Extra","primary":{"usedPercent":100,"windowDurationMins":60}}
		}
	}`), now)
	if err != nil {
		t.Fatal(err)
	}
	if s.Provider != "codex" || s.Plan == nil || s.Plan.Name != "Pro" || len(s.Quotas) != 3 {
		t.Fatalf("bad snapshot: %+v", s)
	}
	a, b, c := s.Quotas[0], s.Quotas[1], s.Quotas[2]
	if a.Label != "5h" || *a.UsedPct != 0 || a.Used != nil || a.Limit != nil || a.ResetAt.Unix() != 1800003600 || a.ResetAt.Sub(*a.WindowStart) != 5*time.Hour || a.ResetIn == "" {
		t.Errorf("bad short window: %+v", a)
	}
	if b.Label != "Weekly" || *b.UsedPct != 31 || b.ResetAt.Sub(*b.WindowStart) != 7*24*time.Hour || a.Name == b.Name {
		t.Errorf("bad weekly window: %+v", b)
	}
	if c.Label != "Extra · 1h" || *c.UsedPct != 100 || c.WindowStart != nil || c.ResetAt != nil {
		t.Errorf("bad additional limit: %+v", c)
	}
	if data, _ := json.Marshal(s); strings.Contains(string(data), "sensitive-account") {
		t.Fatal("leaked account ID")
	}
}

func TestSingleBucketAndMissingLimits(t *testing.T) {
	s, err := snapshot([]byte(`{"rateLimits":{"primary":{"usedPercent":21,"windowDurationMins":10080}}}`), time.Now())
	if err != nil || len(s.Quotas) != 1 || s.Quotas[0].Label != "Weekly" || *s.Quotas[0].UsedPct != 21 {
		t.Fatalf("bad single bucket: %v %v", s, err)
	}
	for _, body := range []string{`"bad"`, `{}`, `{"rateLimits":{"primary":{"windowDurationMins":300}}}`, `{"rateLimits":{"primary":{"usedPercent":-1}}}`} {
		if _, err := snapshot([]byte(body), time.Now()); err == nil {
			t.Error("expected empty or malformed quota to fail")
		}
	}
}

func TestReadOnlyCLI(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("shell fixture")
	}
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("CODEX_HOME", "")
	t.Setenv("PATH", home)
	t.Setenv("OPENAI_API_KEY", "must-not-be-inherited")
	fake := filepath.Join(home, "codex")
	write := func(body string) {
		t.Helper()
		if err := os.WriteFile(fake, []byte("#!/bin/sh\nset -eu\n"+body), 0700); err != nil {
			t.Fatal(err)
		}
	}
	c, err := provider.Create("codex", provider.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := c.Fetch(context.Background()); err == nil || !strings.Contains(err.Error(), "install") {
		t.Fatal("missing CLI should have an actionable message")
	}
	const init = `
[ "$1" = app-server ] && [ "$2" = --listen ] && [ "$3" = stdio:// ] || exit 1
[ -z "${OPENAI_API_KEY:-}" ] || exit 2
read -r init
case "$init" in *'"initialize"'*) ;; *) exit 3;; esac
echo '{"id":1,"result":{}}'
read -r ready
case "$ready" in *'"initialized"'*) ;; *) exit 4;; esac
read -r request
case "$request" in *'"account/rateLimits/read"'*) ;; *) exit 5;; esac
echo '{"method":"some/notification","params":{"private":"ignored"}}'
`
	write(init + `echo '{"id":2,"result":{"rateLimits":{"primary":{"usedPercent":8,"windowDurationMins":300}}}}'`)
	t.Setenv("CODEX_HOME", "relative")
	if _, err := c.Fetch(context.Background()); err == nil || !strings.Contains(err.Error(), "CODEX_HOME") {
		t.Fatal("a relative CODEX_HOME must not silently fall back to a different account")
	}
	t.Setenv("CODEX_HOME", home)
	s, err := c.Fetch(context.Background())
	if err != nil || len(s.Quotas) != 1 || *s.Quotas[0].UsedPct != 8 {
		t.Fatalf("unexpected result: %v %v", s, err)
	}
	write(init + `echo 'sensitive-error' >&2
echo '{"id":2,"error":{"code":-1,"message":"sensitive-error"}}'`)
	if _, err := c.Fetch(context.Background()); err == nil || strings.Contains(err.Error(), "sensitive-error") {
		t.Fatalf("expected redacted RPC error, got %v", err)
	}
	write(`exec /bin/sleep 10`)
	ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
	defer cancel()
	if _, err := c.Fetch(ctx); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("expected timeout: %v", err)
	}
}
