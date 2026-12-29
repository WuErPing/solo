package automation

import (
	"testing"
	"testing/synctest"
	"time"
)

func TestHostBudgetAndRecoveryAcrossKinds(t *testing.T) {
	var p Projects
	p.Configure(Policy{MaxWorkers: 2, Providers: map[string]int{"kimi": 1}}, nil)
	a, ok := p.Restore("one", []string{"kimi", "kimi"})
	if !ok {
		t.Fatal("recovery")
	}
	if _, ok = p.Admit("schedule:b", "two", []string{"kimi"}, 1); ok {
		t.Fatal("oversubscribed restored provider")
	}
	b, ok := p.Admit("idea:c", "two", []string{"pi"}, 0)
	if !ok {
		t.Fatal("bounded provider blocked independent work")
	}
	if _, ok = p.Admit("loop:d", "three", []string{"codex"}, 0); ok {
		t.Fatal("oversubscribed host")
	}
	a()
	c, ok := p.Admit("schedule:b", "one", []string{"kimi"}, 1)
	if !ok {
		t.Fatal("never woke first waiter")
	}
	b()
	c()
}

func TestPriorityAgesAndCanceledWaiterDoesNotBlock(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var p Projects
		p.Configure(Policy{MaxWorkers: 1}, nil)
		a, _ := p.Try(".")
		_, _ = p.Admit("idea:old", "x", nil, -1)
		for range 11 {
			time.Sleep(time.Minute)
			_, _ = p.Admit("idea:old", "x", nil, -1)
		}
		_, _ = p.Admit("schedule:new", "y", nil, 1)
		a()
		if _, ok := p.Admit("schedule:new", "y", nil, 1); ok {
			t.Fatal("starved old task")
		}
		p.Forget("idea:old")
		if _, ok := p.Admit("schedule:new", "y", nil, 1); !ok {
			t.Fatal("forgotten task blocked queue")
		}
	})
}

func TestDependenciesAndCycle(t *testing.T) {
	var p Projects
	policy := Policy{DependsOn: map[string][]string{"loop:a": {"idea:b"}, "idea:b": {"loop:a"}}}
	if policy.Validate() == nil {
		t.Fatal("cycle")
	}
	delete(policy.DependsOn, "idea:b")
	done := false
	p.Configure(policy, func(key string) bool { return key == "idea:b" && done })
	if _, ok := p.Admit("loop:a", ".", nil, 0); ok {
		t.Fatal("did not wait")
	}
	done = true
	if _, ok := p.Admit("loop:a", ".", nil, 0); !ok {
		t.Fatal("dependency not released")
	}
}
