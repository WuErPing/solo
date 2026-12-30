// Package automation shares execution guards between scheduled tasks and legacy loops.
package automation

import (
	"context"
	"path/filepath"
	"slices"
	"sync"
	"sync/atomic"
	"time"
)

// Projects is the common admission queue. Each source retains its durable
// jobs and revalidates the record before starting a worker. No queue lock
// is held while calling a store, starting a process or checking quotas.
type Projects struct {
	load  agentUsage
	Flows *Workflows
	control
	mu              sync.Mutex
	busy            map[string]chan struct{}
	used            map[string]int
	waiting         map[string]candidate
	policy          Policy
	succeeded       func(string) bool
	onRelease       func()
	invalidateUsage func([]string)
	onUsageRelease  func([]string)
	quotaEpoch      map[string]uint64
}

type candidate struct {
	dir        string
	providers  []string
	rank, seen time.Time
}

func (p *Projects) Configure(policy Policy, succeeded func(string) bool) {
	p.policy = policy
	p.succeeded = succeeded
}

func (p *Projects) OnRelease(f func()) { p.mu.Lock(); p.onRelease = f; p.mu.Unlock() }

// QuotaHold is the estimated outstanding consumption, in percentage points.
// A completed run invalidates its pre-run reading even if the count is back to zero.
type QuotaHold struct {
	provider string
	epoch    uint64
	Percent  int
}

func (p *Projects) QuotaHold(provider string) QuotaHold {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.holdLocked(provider)
}

func (p *Projects) HoldChanged(h QuotaHold) bool {
	return p.QuotaHold(h.provider) != h
}

func (p *Projects) holdLocked(provider string) QuotaHold {
	estimate, ok := p.policy.QuotaEstimatePct[provider]
	if !ok {
		estimate = 5
	}
	return QuotaHold{provider: provider, epoch: p.quotaEpoch[provider], Percent: estimate * p.inUse(provider)}
}

// OnUsageRelease evicts cached readings before new holds become visible.
// invalidate must only evict local entries. Notify subscribers after unlocking.
func (p *Projects) OnUsageRelease(invalidate, notify func([]string)) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.invalidateUsage, p.onUsageRelease = invalidate, notify
}

func (p *Projects) invalidateLocked(names []string) func([]string) {
	if len(names) == 0 {
		return nil
	}
	if p.quotaEpoch == nil {
		p.quotaEpoch = make(map[string]uint64)
	}
	for _, name := range names {
		p.quotaEpoch[name]++
	}
	if p.invalidateUsage != nil {
		p.invalidateUsage(names)
	}
	return p.onUsageRelease
}

func (p *Projects) HasDependencies(key string) bool {
	return p != nil && len(p.policy.DependsOn[key]) > 0
}

func (p *Projects) CheckGraph(plans map[string][]string) error {
	if err := p.policy.CheckGraph(plans); err != nil {
		return err
	}
	for _, graph := range p.policy.Workflows {
		combined := make(map[string][]string, len(plans)+len(graph))
		for k, v := range plans {
			combined[k] = v
		}
		for k, v := range graph {
			combined[k] = slices.Concat(combined[k], v)
		}
		if err := p.policy.CheckGraph(combined); err != nil {
			return err
		}
	}
	return nil
}

func (p *Projects) Ready(key string, deps []string) bool {
	if p == nil {
		return len(deps) == 0
	}
	for _, list := range [][]string{deps, p.policy.DependsOn[key]} {
		for _, dep := range list {
			if p.succeeded == nil || !p.succeeded(dep) {
				p.Forget(key)
				return false
			}
		}
	}
	return true
}

func (p *Projects) Forget(key string) {
	if p != nil {
		p.mu.Lock()
		delete(p.waiting, key)
		delete(p.reasons, key)
		p.mu.Unlock()
	}
}

func canonical(dir string) string {
	if abs, err := filepath.Abs(dir); err == nil {
		dir = abs
	}
	if resolved, err := filepath.EvalSymlinks(dir); err == nil {
		dir = resolved
	}
	return filepath.Clean(dir)
}

func (p *Projects) hostLimit() int {
	if p.policy.MaxWorkers == 0 {
		return 4
	}
	return p.policy.MaxWorkers
}

func (p *Projects) providerLimit(v string) int {
	if n := p.policy.Providers[v]; n > 0 {
		return n
	}
	if v == "codex" || v == "kimi" {
		return 2
	}
	return p.hostLimit()
}

func (p *Projects) capacity(c candidate) bool {
	if p.blocked(c.providers) != "" || p.occupied() >= p.hostLimit() || p.busy[c.dir] != nil || p.agents().dirs[c.dir] {
		return false
	}
	for _, v := range c.providers {
		if p.inUse(v) >= p.providerLimit(v) {
			return false
		}
	}
	return true
}

// A waiter reserves only the last slot it actually competes for. A free
// project on another provider can still run while earlier work is waking.
func (p *Projects) competes(a, b candidate) bool {
	if a.dir == b.dir || p.occupied()+1 >= p.hostLimit() {
		return true
	}
	for _, v := range a.providers {
		if p.inUse(v)+1 >= p.providerLimit(v) && slices.Contains(b.providers, v) {
			return true
		}
	}
	return false
}

func (p *Projects) Priority(key string, fallback int) int {
	if p != nil {
		if v, ok := p.policy.Priority[key]; ok {
			return v
		}
	}
	return fallback
}

// A priority step buys five minutes, never an unlimited bypass. Give the
// oldest eligible waiter first refusal when a worker releases its slot.
func (p *Projects) Admit(key, dir string, providers []string, priority int) (func(), bool) {
	release, _, ok := p.Reserve(key, dir, providers, priority)
	return release, ok
}

// Reserve binds a refund to exactly one admission and one accounting day.
// The caller may refund only when it failed to acquire the durable claim.
func (p *Projects) Reserve(key, dir string, providers []string, priority int) (release, refund func(), ok bool) {
	return p.ReserveChecked(key, dir, providers, priority, QuotaHold{})
}

// ReserveChecked validates the reading's hold and acquires capacity in one
// critical section. Losing a race must never debit the daily budget.
func (p *Projects) ReserveChecked(key, dir string, providers []string, priority int, hold QuotaHold) (release, refund func(), ok bool) {
	if p == nil {
		return func() {}, func() {}, true
	}
	if !p.Ready(key, nil) {
		return nil, nil, false
	}
	now := time.Now()
	c := candidate{dir: canonical(dir), providers: providers, seen: now, rank: now.Add(-time.Duration(p.Priority(key, priority)) * 5 * time.Minute)}
	p.mu.Lock()
	defer p.mu.Unlock()
	delete(p.reasons, key)
	if hold.provider != "" && (!slices.Contains(providers, hold.provider) || hold != p.holdLocked(hold.provider)) {
		return nil, nil, false
	}
	if p.modeLocked() != "active" {
		delete(p.waiting, key)
		return nil, nil, false
	}
	if p.waiting == nil {
		p.waiting = make(map[string]candidate)
	}
	if prev, ok := p.waiting[key]; ok {
		c.rank = prev.rank
	}
	p.waiting[key] = c
	for k, other := range p.waiting {
		if now.Sub(other.seen) > 90*time.Second {
			delete(p.waiting, k)
			continue
		}
		if other.rank.Before(c.rank) && p.capacity(other) && p.competes(c, other) {
			return nil, nil, false
		}
	}
	if !p.capacity(c) {
		return nil, nil, false
	}
	if !p.debit(providers) {
		return nil, nil, false
	}
	delete(p.waiting, key)
	day := p.state.Day
	var refunded atomic.Bool
	return p.reserve(c.dir, providers, &refunded), sync.OnceFunc(func() {
		refunded.Store(true)
		p.refund(providers, day)
	}), true
}

func (p *Projects) reserve(dir string, providers []string, refunded *atomic.Bool) func() {
	if p.busy == nil {
		p.busy = make(map[string]chan struct{})
		p.used = make(map[string]int)
	}
	done := make(chan struct{})
	p.busy[dir] = done
	names := slices.Clone(providers)
	slices.Sort(names)
	names = slices.Compact(names)
	for _, v := range names {
		p.used[v]++
	}
	return sync.OnceFunc(func() {
		p.mu.Lock()
		delete(p.busy, dir)
		for _, v := range names {
			p.used[v]--
		}
		// A failed claim consumed no quota. Retrying it immediately here
		// would spin on a persistent storage error.
		var changed func([]string)
		var wake func()
		if refunded == nil || !refunded.Load() {
			changed = p.invalidateLocked(names)
			wake = p.onRelease
		}
		close(done)
		p.broadcastLocked()
		p.mu.Unlock()
		if changed != nil {
			changed(names)
		}
		if wake != nil {
			wake()
		}
	})
}

// Restore accounts for already running work even if limits were lowered
// during restart. It must never wait behind jobs that haven't started yet.
func (p *Projects) acquire(dir string, providers []string) (func(), <-chan struct{}) {
	if p == nil {
		return func() {}, nil
	}
	dir = canonical(dir)
	p.mu.Lock()
	defer p.mu.Unlock()
	if done := p.busy[dir]; done != nil {
		return nil, done
	}
	return p.reserve(dir, providers, nil), nil
}

func (p *Projects) Restore(dir string, providers []string) (func(), bool) {
	release, _ := p.acquire(dir, providers)
	return release, release != nil
}

func (p *Projects) Try(dir string) (func(), bool) { return p.Restore(dir, nil) }

func (p *Projects) Wait(ctx context.Context, dir string, providers ...string) (func(), error) {
	for {
		release, done := p.acquire(dir, providers)
		if release != nil {
			return release, nil
		}
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-done:
		}
	}
}

func (p *Projects) IdleThreshold() time.Duration {
	return time.Duration(p.policy.IdleMinutes) * time.Minute
}

func (p *Projects) Waiting(key string) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	_, ok := p.waiting[key]
	return ok
}
