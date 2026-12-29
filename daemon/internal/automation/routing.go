package automation

import (
	"fmt"
	"os"
	"strings"
	"time"
)

func (p *Projects) SetProbe(probe func(string, bool) error) { p.probe = probe }

func (p *Projects) Probe(dir string, names []string, interactive bool) error {
	if p == nil || p.probe == nil {
		return nil
	}
	if dir != "" {
		if info, err := os.Stat(dir); err != nil || !info.IsDir() {
			return fmt.Errorf("WORKSPACE_UNAVAILABLE · Check project directory %s", dir)
		}
	}
	for _, name := range names {
		if err := p.probe(name, interactive); err != nil {
			return fmt.Errorf("PROVIDER_UNAVAILABLE · %s: %w", name, err)
		}
	}
	return nil
}
func (p *Projects) Block(key, reason string) {
	if p == nil {
		return
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	delete(p.waiting, key)
	if p.reasons == nil {
		p.reasons = map[string]string{}
	}
	p.reasons[key] = reason
}

func (p *Projects) Reason(key string, deps []string) string {
	if p == nil {
		return ""
	}
	if m := p.Mode(); m != "active" {
		return "Dispatch " + m
	}
	for _, list := range [][]string{deps, p.policy.DependsOn[key]} {
		for _, dep := range list {
			if p.succeeded == nil || !p.succeeded(dep) {
				return "Waiting for successful prerequisite " + dep
			}
		}
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	c, ok := p.waiting[key]
	if !ok {
		return p.reasons[key]
	}
	if why := p.blocked(c.providers); why != "" {
		return why
	}
	if p.warning != "" {
		return p.warning
	}
	if p.agents().dirs[c.dir] {
		return "An active agent is using this project"
	}
	if p.busy[c.dir] != nil {
		return "Another task is using this project"
	}
	if p.occupied() >= p.hostLimit() {
		return "Waiting for a free worker on this host"
	}
	for _, name := range c.providers {
		if p.inUse(name) >= p.providerLimit(name) {
			return "Waiting for a free " + name + " worker"
		}
	}
	return "Waiting for an earlier task in the queue"
}
func (p *Projects) Routes(key string) []Route {
	if p != nil && len(p.policy.AutoRoutes[key]) > 0 {
		return p.policy.AutoRoutes[key]
	}
	return []Route{{Provider: "kimi", Fit: 50}, {Provider: "codex", Fit: 50}}
}

// Score only candidates that passed the caller's account and quota checks.
// All signals are normalised. Unknown history starts at the midpoint.
func (p *Projects) Score(route Route, remaining float64) (float64, string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	name := route.Provider
	if why := p.blocked([]string{name}); why != "" {
		return 0, why
	}
	s := p.state.Stats[name]
	success := float64(1+s.Succeeded) / float64(2+s.Succeeded+s.Failed)
	free := max(0, 1-float64(p.inUse(name))/float64(p.providerLimit(name)))
	speed := .5
	if s.DurationSeconds > 0 {
		speed = time.Minute.Seconds() / (60 + s.DurationSeconds)
	}
	score := .30*remaining + .25*success + .20*float64(route.Fit)/100 + .15*free + .10*speed
	// Prefer a free candidate to waiting on an already saturated route.
	if free == 0 {
		score--
	}
	return score, ""
}
func (p *Projects) CheckBudget(names []string) string {
	p.mu.Lock()
	defer p.mu.Unlock()
	return strings.TrimSpace(p.blocked(names))
}

func (p *Projects) VerificationChecks(key string) []string {
	var result []string
	v := p.policy.Verification[key]
	if v.PreCheck != "" {
		result = append(result, "Pre-check configured")
	}
	if v.PostCheck != "" {
		result = append(result, "Post-check configured")
	}
	if v.RecoveryCheck != "" {
		result = append(result, "Recovery evidence check configured")
	}
	if v.DiagnosticCheck != "" {
		result = append(result, "Idle diagnostics configured")
	}
	return result
}
