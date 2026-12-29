package automation

import (
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/WuErPing/solo/protocol"
)

// Control data never contains prompts, credentials or provider output.
// Reserve before publishing a claim. After a crash an uncertain reservation
// counts against today's cap even when the worker never reached the provider.
type control struct {
	state   controllerState
	path    string
	warning string
	change  chan struct{}
	probe   func(string, bool) error
	reasons map[string]string
}
type controllerState struct {
	Mode  string
	Day   string
	Stats map[string]providerStats
}
type providerStats struct {
	Reserved, Succeeded, Failed, Recoveries, Streak int
	EstimatedMicros                                 int
	DurationSeconds                                 float64
	FailureCode                                     string
	OpenUntil                                       time.Time
}
type Route struct {
	Provider string `json:"provider"`
	Model    string `json:"model"`
	Fit      int    `json:"fit"`
}

func (cfg Policy) validateDispatch() error {
	for _, m := range []map[string]int{cfg.DailyRuns, cfg.EstimateMicros} {
		for name, n := range m {
			if name == "" || n < 1 || n > 1_000_000_000 {
				return fmt.Errorf("invalid provider budget for %q", name)
			}
		}
	}
	for k, routes := range cfg.AutoRoutes {
		if !strings.HasPrefix(k, "idea:") || !validKey(k) || len(routes) == 0 {
			return fmt.Errorf("invalid automatic routes for %s", k)
		}
		seen := map[string]bool{}
		for _, r := range routes {
			if !slices.Contains([]string{"kimi", "codex", "pi", "claude", "opencode"}, r.Provider) || r.Fit < 0 || r.Fit > 100 || seen[r.Provider] || strings.ContainsRune(r.Model, 0) {
				return fmt.Errorf("invalid automatic route for %s", k)
			}
			seen[r.Provider] = true
		}
	}
	return cfg.validateWorkflows()
}
func (cfg Policy) validateWorkflows() error {
	for name, g := range cfg.Workflows {
		if strings.TrimSpace(name) == "" || len(g) == 0 || len(g) > 128 {
			return errors.New("invalid workflow name or size")
		}
		for _, deps := range g {
			for _, k := range deps {
				if _, ok := g[k]; !ok {
					return fmt.Errorf("missing workflow node %s", k)
				}
			}
		}
		if err := cfg.CheckGraph(g); err != nil {
			return err
		}
	}
	return cfg.CheckGraph(nil)
}

func (p *Projects) OpenControl(home string) error {
	if home == "" {
		return nil
	}
	p.path = filepath.Join(home, "scheduler-state.json")
	b, err := os.ReadFile(p.path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if json.Unmarshal(b, &p.state) != nil || !slices.Contains([]string{"active", "paused", "draining"}, p.state.Mode) {
		return errors.New("invalid scheduler-state.json")
	}
	return nil
}

func (p *Projects) today() {
	day := time.Now().Format(time.DateOnly)
	if p.state.Mode == "" {
		p.state.Mode = "active"
	}
	if p.state.Stats == nil {
		p.state.Stats = map[string]providerStats{}
	}
	if p.state.Day == day {
		return
	}
	p.state.Day = day
	for name, s := range p.state.Stats {
		p.state.Stats[name] = providerStats{OpenUntil: s.OpenUntil, FailureCode: s.FailureCode, Streak: s.Streak}
	}
}

func (p *Projects) persist() error {
	if err := Save(p.path, p.state); err != nil {
		p.warning = "STORAGE_UNAVAILABLE · Cannot save scheduler state"
		return err
	}
	p.warning = ""
	return nil
}
func (p *Projects) SetMode(mode string) error {
	if !slices.Contains([]string{"active", "paused", "draining"}, mode) {
		return errors.New("invalid scheduler mode")
	}
	p.mu.Lock()
	p.today()
	old := p.state.Mode
	p.state.Mode = mode
	err := p.persist()
	if err != nil {
		p.state.Mode = old
	}
	wake := p.onRelease
	p.broadcastLocked()
	p.mu.Unlock()
	if wake != nil {
		wake()
	}
	return err
}
func (p *Projects) modeLocked() string {
	if p.state.Mode == "draining" && len(p.busy) == 0 {
		return "drained"
	}
	if p.state.Mode == "" {
		return "active"
	}
	return p.state.Mode
}
func (p *Projects) Mode() string {
	if p == nil {
		return "active"
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.modeLocked()
}

func (p *Projects) Changed() <-chan struct{} {
	if p == nil {
		return nil
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.change == nil {
		p.change = make(chan struct{})
	}
	return p.change
}
func (p *Projects) broadcastLocked() {
	if p.change != nil {
		close(p.change)
		p.change = nil
	}
}
func (p *Projects) Signal() {
	p.mu.Lock()
	p.broadcastLocked()
	wake := p.onRelease
	p.mu.Unlock()
	if wake != nil {
		wake()
	}
}

func (p *Projects) blocked(names []string) string {
	p.today()
	if mode := p.modeLocked(); mode != "active" {
		return "Dispatch " + mode
	}
	for _, name := range names {
		s := p.state.Stats[name]
		if n := p.policy.DailyRuns[name]; n > 0 && s.Reserved >= n {
			return "QUOTA_EXHAUSTED · " + name + " daily run limit reached"
		}
		if !s.OpenUntil.IsZero() {
			if s.OpenUntil.After(time.Now()) {
				return s.FailureCode + " · " + name + " retry after " + s.OpenUntil.Format(time.RFC3339)
			}
			if p.used[name] > 0 {
				return "Waiting for " + name + " recovery probe"
			}
		}
	}
	return ""
}
func unique(names []string) []string {
	a := slices.Clone(names)
	slices.Sort(a)
	return slices.Compact(a)
}
func (p *Projects) debit(names []string) bool {
	old := maps.Clone(p.state.Stats)
	for _, name := range unique(names) {
		s := p.state.Stats[name]
		s.Reserved++
		s.EstimatedMicros += p.policy.EstimateMicros[name]
		p.state.Stats[name] = s
	}
	if p.persist() != nil {
		p.state.Stats = old
		return false
	}
	return true
}
func (p *Projects) refund(names []string, day string) {
	if p == nil {
		return
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if day != p.state.Day {
		return
	}
	for _, name := range unique(names) {
		s := p.state.Stats[name]
		if s.Reserved > 0 {
			s.Reserved--
			s.EstimatedMicros -= p.policy.EstimateMicros[name]
			p.state.Stats[name] = s
		}
	}
	_ = p.persist()
}

func (p *Projects) Observe(provider string, result RunResult, started time.Time) {
	if p == nil || result.Stopped || provider == "" {
		return
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	p.today()
	s := p.state.Stats[provider]
	if a := result.Activity; a != nil {
		s.Recoveries += a.Recoveries
	}
	if !started.IsZero() {
		seconds := max(0, time.Since(started).Seconds())
		if s.DurationSeconds == 0 {
			s.DurationSeconds = seconds
		} else {
			s.DurationSeconds = .8*s.DurationSeconds + .2*seconds
		}
	}
	code := FailureCode(result)
	if code == "" {
		s.Succeeded++
		s.Streak = 0
		s.OpenUntil = time.Time{}
		s.FailureCode = ""
	} else {
		s.Failed++
		switch code {
		case "AUTHENTICATION_FAILED", "PROVIDER_DISCONNECTED", "PROVIDER_UNAVAILABLE", "NETWORK_UNAVAILABLE", "QUOTA_EXHAUSTED":
			s.FailureCode = code
			s.Streak++
			if s.Streak >= 3 || code == "AUTHENTICATION_FAILED" || code == "QUOTA_EXHAUSTED" {
				s.OpenUntil = time.Now().Add(time.Minute << min(5, max(0, s.Streak-3)))
			}
		}
	}
	p.state.Stats[provider] = s
	_ = p.persist()
}

func (p *Projects) Snapshot() *protocol.SchedulerSnapshot {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.today()
	snap := &protocol.SchedulerSnapshot{Mode: p.modeLocked(), Day: p.state.Day, Limit: p.hostLimit(), Running: len(p.busy), Waiting: len(p.waiting), Warning: p.warning}
	names := append(slices.Collect(maps.Keys(p.state.Stats)), slices.Collect(maps.Keys(p.used))...)
	names = append(names, slices.Collect(maps.Keys(p.policy.DailyRuns))...)
	for _, name := range unique(names) {
		s := p.state.Stats[name]
		row := protocol.ProviderUsage{Provider: name, Running: p.used[name], Limit: p.providerLimit(name), Reserved: s.Reserved, DailyLimit: p.policy.DailyRuns[name], Succeeded: s.Succeeded, Failed: s.Failed, Recoveries: s.Recoveries, FailureCode: s.FailureCode}
		if !s.OpenUntil.IsZero() {
			row.RetryAt = s.OpenUntil.Format(time.RFC3339)
		}
		snap.EstimatedMicros += s.EstimatedMicros
		snap.Providers = append(snap.Providers, row)
	}
	return snap
}
