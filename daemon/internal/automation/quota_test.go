package automation

import (
	"sync"
	"sync/atomic"
	"testing"
)

func TestQuotaHoldAndSlotAreAtomic(t *testing.T) {
	p := &Projects{}
	guard := p.QuotaHold("kimi")
	var started atomic.Int32
	var wg sync.WaitGroup
	var release func()
	for _, dir := range []string{t.TempDir(), t.TempDir()} {
		wg.Go(func() {
			free, _, ok := p.ReserveChecked(dir, dir, []string{"kimi"}, 0, guard)
			if ok && started.Add(1) == 1 {
				release = free
			}
		})
	}
	wg.Wait()
	if started.Load() != 1 || p.QuotaHold("kimi").Percent != 5 || p.QuotaHold("codex").Percent != 0 {
		t.Fatalf("duplicate admission: %d", started.Load())
	}
	release()
	release()
	if p.QuotaHold("kimi").Percent != 0 || p.QuotaHold("kimi") == guard {
		t.Fatal("stale pre-release reading still valid")
	}
	undo, ok := p.Restore(t.TempDir(), []string{"kimi"})
	if !ok || p.QuotaHold("kimi").Percent != 5 {
		t.Fatal("recovery missed hold")
	}
	undo()
}

func TestQuotaEstimatePolicy(t *testing.T) {
	for _, n := range []int{-1, 101} {
		if (Policy{QuotaEstimatePct: map[string]int{"kimi": n}}).Validate() == nil {
			t.Fatal(n)
		}
	}
	p := &Projects{}
	p.Configure(Policy{QuotaEstimatePct: map[string]int{"kimi": 0}}, nil)
	p.SetAgentLoad([]AgentLoad{{Provider: "kimi"}, {Provider: "codex"}})
	if p.QuotaHold("kimi").Percent != 0 || p.QuotaHold("codex").Percent != 5 {
		t.Fatal("agent load or opt out ignored")
	}
}

func TestQuotaReleaseAndRollback(t *testing.T) {
	p := &Projects{}
	var invalidated, notified, woke int
	p.OnUsageRelease(func([]string) { invalidated++ }, func([]string) { notified++; p.QuotaHold("kimi") })
	p.OnRelease(func() { woke++ })
	start := p.QuotaHold("kimi")
	p.SetAgentLoad([]AgentLoad{{Provider: "kimi"}})
	p.SetAgentLoad(nil)
	if !p.HoldChanged(start) || invalidated != 1 || notified != 1 || woke != 1 {
		t.Fatal("external load release did not invalidate usage")
	}
	hold := p.QuotaHold("kimi")
	release, refund, ok := p.ReserveChecked("failed", t.TempDir(), []string{"kimi"}, 0, hold)
	if !ok {
		t.Fatal("reserve failed")
	}
	refund()
	release()
	if p.HoldChanged(hold) || invalidated != 1 || notified != 1 || woke != 1 {
		t.Fatal("failed claim treated as completed work")
	}
}
