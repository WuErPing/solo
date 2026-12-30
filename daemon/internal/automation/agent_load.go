package automation

import (
	"maps"
	"time"
)

// AgentLoad accounts for work outside the scheduler. Never charge it to
// scheduled budgets or wait for it to finish when draining task workers.
type AgentLoad struct{ Provider, Cwd string }

type agentUsage struct {
	until     time.Time
	dirs      map[string]bool
	providers map[string]int
	total     int
}

func (p *Projects) SetAgentLoad(active []AgentLoad) {
	load := agentUsage{total: len(active), dirs: map[string]bool{}, providers: map[string]int{}, until: time.Now().Add(45 * time.Second)}
	for _, a := range active {
		if a.Cwd != "" {
			load.dirs[canonical(a.Cwd)] = true
		}
		load.providers[a.Provider]++
	}
	p.mu.Lock()
	changed := !maps.Equal(p.load.dirs, load.dirs) || !maps.Equal(p.load.providers, load.providers)
	var released []string
	for name, count := range p.load.providers {
		if load.providers[name] < count {
			released = append(released, name)
		}
	}
	notify := p.invalidateLocked(released)
	p.load = load
	waiting := len(p.waiting) > 0
	p.mu.Unlock()
	if notify != nil {
		notify(released)
	}
	if len(released) > 0 || changed && waiting {
		p.Signal()
	}
}

// Called under the admission lock. A failed or stopped monitor must never
// leave a phantom reservation behind.
func (p *Projects) agents() agentUsage {
	if time.Now().After(p.load.until) {
		return agentUsage{}
	}
	return p.load
}

func (p *Projects) inUse(provider string) int {
	return p.used[provider] + p.agents().providers[provider]
}
func (p *Projects) occupied() int { return len(p.busy) + p.agents().total }
