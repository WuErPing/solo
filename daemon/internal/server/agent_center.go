package server

import (
	"context"
	"errors"
	"os"
	"slices"
	"sync"
	"syscall"
	"time"

	"github.com/WuErPing/solo/daemon/internal/agent"
	"github.com/WuErPing/solo/daemon/internal/agentdiscovery"
	"github.com/WuErPing/solo/daemon/internal/automation"
	"github.com/WuErPing/solo/daemon/internal/config"
	"github.com/WuErPing/solo/protocol"
)

// One sampler per host. Clients share observations even when one disconnects.
// The controller lock is never held while scanning or resuming a provider.
type agentCenter struct {
	manager  *agent.AgentManager
	registry *agent.ProviderRegistry
	scan     func(context.Context) ([]agentdiscovery.Process, error)
	panes    func(context.Context, []agentdiscovery.Process) map[int]centerPane
	publish  func([]automation.AgentLoad)
	mu       sync.Mutex
	history  map[processKey]observation
	last     time.Time
	entries  []protocol.AgentInstance
	warning  string
	resumeMu sync.Mutex
}

func newAgentCenter(m *agent.AgentManager, registry *agent.ProviderRegistry, cfg *config.Config) *agentCenter {
	if cfg == nil {
		cfg = &config.Config{}
	}
	names := cfg.GetTmuxAgentNames()
	return &agentCenter{
		manager: m, registry: registry, scan: agentdiscovery.Scan,
		panes: func(ctx context.Context, ps []agentdiscovery.Process) map[int]centerPane {
			return centerPanes(ctx, ps, names)
		},
	}
}

func (c *agentCenter) start(ctx context.Context, p *automation.Projects) {
	c.publish = p.SetAgentLoad
	c.refresh(true)
	go func() {
		t := time.NewTicker(12 * time.Second)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
				c.refresh(false)
			}
		}
	}()
}

func (c *agentCenter) refresh(force bool) ([]protocol.AgentInstance, string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if !force && time.Since(c.last) < 2*time.Second {
		return c.entries, c.warning
	}
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	ps, err := c.scan(ctx)
	c.last = time.Now()
	if err != nil {
		// A partial scan is not evidence that any process has exited. Don't
		// advance history or grant new resume permissions while blind.
		c.entries = c.managed()
		for i := range c.entries {
			c.entries[i].PID = 0
		}
		// Leave the last good capacity sample in place until its TTL expires.
		c.warning = "Local process scan unavailable. Showing Solo sessions only."
		return c.entries, c.warning
	}
	var panes map[int]centerPane
	if c.panes != nil {
		panes = c.panes(ctx, ps)
	}
	rows, load := c.merge(time.Now(), c.managed(), ps, panes)
	if c.publish != nil {
		c.publish(load)
	}
	c.entries, c.warning = rows, ""
	return rows, ""
}

func (s *Session) handleAgentCenter(m *protocol.AgentCenterRequest) {
	out := protocol.AgentCenterResponsePayload{RequestID: m.RequestID, Entries: []protocol.AgentInstance{}}
	switch {
	case s.center == nil:
		out.Error = "Agent Center is unavailable on this host"
	case m.Action == "list":
		out.Entries, out.Warning = s.center.refresh(false)
	case m.Action == "terminal" && m.ID != "":
		rows, warn := s.center.refresh(true)
		i := slices.IndexFunc(rows, func(r protocol.AgentInstance) bool { return r.ID == m.ID })
		if warn != "" || i < 0 || rows[i].Access != "terminal" {
			out.Error = "Foreground agent changed. Refresh Agent Center."
		} else {
			out.Entries = rows[i : i+1]
		}
	case m.Action == "resume" && m.ID != "":
		var err error
		out.AgentID, err = s.resumeDiscovered(m.ID)
		if err != nil {
			out.Error = err.Error()
		}
	default:
		out.Error = "Invalid Agent Center request"
	}
	s.sendMessage(protocol.NewSessionMessage(&protocol.AgentCenterResponse{Type: "agent_center_response", Payload: out}))
}

func originalGone(pid int) bool {
	if pid <= 0 {
		return false
	}
	p, err := os.FindProcess(pid)
	if err != nil {
		return errors.Is(err, os.ErrProcessDone)
	}
	defer func() { _ = p.Release() }()
	err = p.Signal(syscall.Signal(0))
	return errors.Is(err, os.ErrProcessDone) || errors.Is(err, syscall.ESRCH)
}

func (c *agentCenter) resumeAllowed(provider string) bool {
	if c.registry == nil {
		return true
	}
	_, err := c.registry.Get(provider)
	return err == nil && c.registry.Enabled(provider)
}

// Resume never sends a prompt. Require a new complete scan under a
// per-host resume lock, even if the previous list request just returned.
func (s *Session) resumeDiscovered(id string) (string, error) {
	c := s.center
	c.resumeMu.Lock()
	defer c.resumeMu.Unlock()
	rows, warn := c.refresh(true)
	i := slices.IndexFunc(rows, func(r protocol.AgentInstance) bool { return r.ID == id })
	if warn != "" || i < 0 || rows[i].Access != "resume" || !originalGone(rows[i].PID) {
		return "", errors.New("refresh Agent Center to check whether this session is still available")
	}
	r := rows[i]
	if _, err := s.registry.Get(r.Provider); err != nil || !s.registry.Enabled(r.Provider) {
		return "", errors.New("provider unavailable on this host")
	}
	if _, err := s.openProject(r.Cwd); err != nil {
		return "", errors.New("original workspace unavailable")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	h := &protocol.AgentPersistenceHandle{Provider: r.Provider, SessionID: r.NativeID, NativeHandle: r.NativeID, Metadata: map[string]any{"cwd": r.Cwd, "model": r.Model, "persistSession": true}}
	a, err := s.agentMgr.ResumeAgentFromPersistence(ctx, h, nil)
	if err != nil {
		return "", errors.New("cannot resume session, check provider history and credentials")
	}
	c.mu.Lock()
	for k, obs := range c.history {
		if obs.row.ID == id {
			delete(c.history, k)
		}
	}
	c.last = time.Time{}
	c.mu.Unlock()
	return a.ID, nil
}
