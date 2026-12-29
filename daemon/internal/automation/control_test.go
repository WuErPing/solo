package automation

import (
	"testing"
	"testing/synctest"
	"time"
)

func TestDurableDrainBudgetAndRefund(t *testing.T) {
	home := t.TempDir()
	var p Projects
	cfg := Policy{DailyRuns: map[string]int{"pi": 1}, EstimateMicros: map[string]int{"pi": 123}}
	p.Configure(cfg, nil)
	if err := p.OpenControl(home); err != nil {
		t.Fatal(err)
	}
	providers := []string{"pi"}
	release, ok := p.Admit("idea:1", "a", providers, 0)
	if !ok {
		t.Fatal("no slot")
	}
	if _, ok = p.Admit("schedule:2", "b", providers, 0); ok {
		t.Fatal("overspent")
	}
	if err := p.SetMode("draining"); err != nil || p.Mode() != "draining" {
		t.Fatal(err)
	}
	release()
	if p.Mode() != "drained" {
		t.Fatal("still draining")
	}
	var q Projects
	q.Configure(cfg, nil)
	if err := q.OpenControl(home); err != nil || q.Mode() != "drained" {
		t.Fatal(err)
	}
	if _, ok = q.Admit("idea:3", "a", []string{"kimi"}, 0); ok {
		t.Fatal("drain lost on restart")
	}
	if err := q.SetMode("active"); err != nil {
		t.Fatal(err)
	}
	if _, ok = q.Admit("idea:2", "a", providers, 0); ok {
		t.Fatal("budget lost on restart")
	}
	if q.Snapshot().EstimatedMicros != 123 {
		t.Fatal(q.Snapshot())
	}
	q.refund(providers, q.state.Day)
	if _, ok = q.Admit("idea:2", "a", providers, 0); !ok {
		t.Fatal("refund lost")
	}
}
func TestProviderBreaker(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var p Projects
		for range 3 {
			p.Observe("kimi", RunResult{Error: new("connection refused")}, time.Now())
		}
		if _, ok := p.Admit("idea:1", "a", []string{"kimi"}, 0); ok {
			t.Fatal("open circuit")
		}
		if _, ok := p.Admit("idea:2", "b", []string{"pi"}, 0); !ok {
			t.Fatal("blocked independent provider")
		}
		time.Sleep(2 * time.Minute)
		release, ok := p.Admit("idea:1", "a", []string{"kimi"}, 0)
		if !ok {
			t.Fatal("missing probe")
		}
		if _, ok = p.Admit("idea:3", "c", []string{"kimi"}, 0); ok {
			t.Fatal("more than one probe")
		}
		p.Observe("kimi", RunResult{}, time.Now())
		release()
		if _, ok = p.Admit("idea:3", "c", []string{"kimi"}, 0); !ok {
			t.Fatal("not reset")
		}
	})
}

func TestRefundOnlyAppliesOnceToOriginalDay(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var p Projects
		release, refund, ok := p.Reserve("idea:1", "a", []string{"pi"}, 0)
		if !ok {
			t.Fatal("reserve")
		}
		release()
		time.Sleep(24 * time.Hour)
		release, undo, ok := p.Reserve("idea:2", "b", []string{"pi"}, 0)
		if !ok {
			t.Fatal("new day")
		}
		defer release()
		refund()
		if p.Snapshot().Providers[0].Reserved != 1 {
			t.Fatal("removed today's reservation")
		}
		undo()
		undo()
		if p.Snapshot().Providers[0].Reserved != 0 {
			t.Fatal("refund count")
		}
	})
}
func TestClassifySchedulerFailures(t *testing.T) {
	for message, want := range map[string]string{
		"service unavailable": "PROVIDER_UNAVAILABLE", "connection refused": "NETWORK_UNAVAILABLE",
		"429 too many requests": "QUOTA_EXHAUSTED", "not logged in": "AUTHENTICATION_FAILED",
		"chdir": "WORKSPACE_UNAVAILABLE", "start loop worker": "WORKER_CRASHED", "broken pipe": "PROVIDER_DISCONNECTED",
		"post-check": "VERIFICATION_FAILED", "agent returned no result": "RESULT_UNKNOWN", "disk full": "STORAGE_UNAVAILABLE",
		"bad input": "TASK_FAILED",
	} {
		if got := FailureCode(RunResult{Error: &message}); got != want {
			t.Errorf("%q: %s", message, got)
		}
	}
}

func TestAutomaticRoutingLimitsAndSignals(t *testing.T) {
	invalid := []Policy{
		{DailyRuns: map[string]int{"pi": -1}},
		{AutoRoutes: map[string][]Route{"loop:a": {{Provider: "pi"}}}},
		{AutoRoutes: map[string][]Route{"idea:a": {{Provider: "bad"}}}},
		{Workflows: map[string]map[string][]string{"broken": {"idea:a": {"idea:b"}}}},
		{Workflows: map[string]map[string][]string{"broken": {"idea:a": {"idea:b"}, "idea:b": {"idea:a"}}}},
	}
	for _, cfg := range invalid {
		if cfg.Validate() == nil {
			t.Fatal(cfg)
		}
	}
	var p Projects
	cfg := Policy{Providers: map[string]int{"pi": 1}, Workflows: map[string]map[string][]string{"wf": {"idea:a": {"idea:b"}, "idea:b": {}}}}
	if err := cfg.Validate(); err != nil {
		t.Fatal(err)
	}
	p.Configure(cfg, nil)
	if p.CheckGraph(map[string][]string{"idea:b": {"idea:a"}}) == nil {
		t.Fatal("workflow and app dependency together form a cycle")
	}
	pi := Route{Provider: "pi", Fit: 90}
	good, _ := p.Score(pi, 0.8)
	other, _ := p.Score(Route{Provider: "codex", Fit: 10}, 0.8)
	if good <= other {
		t.Fatal("ignored suitability")
	}
	release, ok := p.Admit("idea:x", "x", []string{"pi"}, 0)
	if !ok {
		t.Fatal("no slot")
	}
	defer release()
	if score, _ := p.Score(pi, .9); score >= other {
		t.Fatal("saturated provider")
	}
	if _, ok := p.Admit("schedule:y", "y", []string{"pi"}, 0); ok || p.Reason("schedule:y", nil) != "Waiting for a free pi worker" {
		t.Fatal("provider limit")
	}
	if _, ok := p.Admit("idea:z", "x", []string{"claude"}, 0); ok || p.Reason("idea:z", nil) != "Another task is using this project" {
		t.Fatal("directory limit")
	}
}
