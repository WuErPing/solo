package server

import (
	"cmp"
	"os"
	"path/filepath"
	"slices"
	"time"

	"github.com/google/uuid"

	"github.com/WuErPing/solo/daemon/internal/agentdiscovery"
	"github.com/WuErPing/solo/daemon/internal/automation"
	"github.com/WuErPing/solo/protocol"
)

// Neither a cwd nor a bare PID uniquely identifies a session. Keep observations
// only in this daemon and never retain command lines or terminal transcripts.
type processKey struct {
	pid      int
	provider string
	started  int64
}

type observation struct {
	row             protocol.AgentInstance
	changed, exited time.Time
	cpu             time.Duration
	hash            string
	active, worker  bool
}

const (
	recentExit = 30 * time.Minute
	maxHistory = 128
	quietAfter = 10 * time.Minute
)

func managedInstance(s protocol.AgentSnapshotPayload, progress bool) protocol.AgentInstance {
	r := protocol.AgentInstance{
		ID: "solo:" + s.ID, AgentID: s.ID, Source: "managed", Access: "managed",
		Provider: s.Provider, Cwd: s.Cwd, StartedAt: s.CreatedAt, Status: string(s.Status),
	}
	if s.Persistence != nil {
		r.NativeID = cmp.Or(s.Persistence.NativeHandle, s.Persistence.SessionID)
	}
	if s.RuntimeInfo != nil && s.RuntimeInfo.SessionID != nil {
		r.NativeID = cmp.Or(*s.RuntimeInfo.SessionID, r.NativeID)
	}
	if s.Model != nil {
		r.Model = *s.Model
	}
	if s.Title != nil {
		r.Title = *s.Title
	}
	switch {
	case len(s.PendingPermissions) > 0:
		r.Status, r.Detail = "waiting", "Approval required"
	case s.Status == protocol.AgentRunning && !progress:
		r.Status, r.Detail = "stalled", "No recent stream events"
	case s.Status == protocol.AgentRunning:
		r.Status = "busy"
	case s.Status == protocol.AgentError:
		r.Status = "failed"
		if automation.FailureCode(automation.RunResult{Error: s.LastError}) == "QUOTA_EXHAUSTED" {
			r.Status = "quota"
		}
	case s.Status == protocol.AgentClosed:
		r.Status = "exited"
	}
	return r
}

func (c *agentCenter) managed() []protocol.AgentInstance {
	rows := []protocol.AgentInstance{}
	if c.manager == nil {
		return rows
	}
	for _, a := range c.manager.ListAgentsWithPersisted() {
		if a.Internal {
			continue
		}
		snap := a.ToSnapshot()
		if snap.ArchivedAt != nil {
			continue
		}
		r := managedInstance(snap, snap.Status != protocol.AgentRunning || c.manager.HasRecentProgress(a.ID))
		if proc, ok := a.GetSession().(interface{ ProcessID() int }); ok {
			r.PID = proc.ProcessID()
		}
		if c.manager.GetAgent(a.ID) == nil {
			if r.Status == "busy" || r.Status == "stalled" || r.Status == "waiting" {
				r.Status = "exited"
			}
			r.Detail = "Saved Solo session"
		}
		rows = append(rows, r)
	}
	slices.SortFunc(rows, func(a, b protocol.AgentInstance) int { return cmp.Compare(a.ID, b.ID) })
	return rows
}

// Link each launch PID to at most one observed tool. Match the original
// process or its closest wrapper descendant. A native ID can be shared with
// a saved session and is never enough to grant control over another process.
func managedOwners(rows []protocol.AgentInstance, ps []agentdiscovery.Process) map[int]int {
	result := make(map[int]int)
	for i, r := range rows {
		if r.PID <= 0 {
			continue
		}
		best, depth := 0, 66
		for _, p := range ps {
			if p.Worker || r.Provider != p.Provider || !slices.Contains(p.Ancestors, os.Getpid()) {
				continue
			}
			if r.NativeID != "" && p.NativeID != "" && r.NativeID != p.NativeID {
				continue
			}
			d := 0
			if p.PID != r.PID {
				d = slices.Index(p.Ancestors, r.PID) + 1
				if d == 0 {
					continue
				}
			}
			if d < depth {
				best, depth = p.PID, d
			} else if d == depth {
				best = 0
			}
		}
		if best > 0 {
			result[best] = i
		}
	}
	return result
}

func (c *agentCenter) merge(now time.Time, managed []protocol.AgentInstance, procs []agentdiscovery.Process, panes map[int]centerPane) ([]protocol.AgentInstance, []automation.AgentLoad) {
	rows := slices.Clone(managed)
	live := make(map[processKey]observation, len(procs))
	var load []automation.AgentLoad
	owners := managedOwners(managed, procs)
	for i := range rows {
		rows[i].PID = 0
	}
	for _, p := range procs {
		if i, ok := owners[p.PID]; ok {
			rows[i].PID = p.PID
			rows[i].NativeID = cmp.Or(rows[i].NativeID, p.NativeID)
			continue
		}
		key := processKey{p.PID, p.Provider, p.StartedAt.UnixNano()}
		pane := lookupPane(p, panes)
		obs := observe(now, c.history[key], p, pane)
		live[key] = obs
		rows = append(rows, obs.row)
		if !obs.worker && obs.row.Status == "busy" {
			load = append(load, automation.AgentLoad{Provider: p.Provider, Cwd: obs.row.Cwd})
		}
	}
	load = c.managedLoad(load, rows[:len(managed)])
	rows = c.appendHistory(now, rows, live)
	c.history = live
	return rows, load
}

func (c *agentCenter) managedLoad(load []automation.AgentLoad, rows []protocol.AgentInstance) []automation.AgentLoad {
	for _, r := range rows {
		if r.Status != "busy" && r.Status != "waiting" && r.Status != "stalled" {
			continue
		}
		if c.manager != nil {
			if a := c.manager.GetAgent(r.AgentID); a != nil && a.HasTaskReservation() {
				continue
			}
		}
		load = append(load, automation.AgentLoad{Provider: r.Provider, Cwd: r.Cwd})
	}
	return load
}

func observe(now time.Time, prev observation, p agentdiscovery.Process, pane centerPane) observation {
	r := protocol.AgentInstance{
		ID: prev.row.ID, PID: p.PID, Provider: p.Provider, Cwd: p.Cwd,
		NativeID: p.NativeID, Model: p.Model, Access: "observe", Source: "process", Status: "running",
	}
	if !p.StartedAt.IsZero() {
		r.StartedAt = p.StartedAt.UTC().Format(time.RFC3339)
	}
	worker := p.Worker || prev.worker
	if pane.id != "" && !worker {
		r.Source, r.Access, r.PaneID, r.PanePID, r.SessionName = "tmux", "terminal", pane.id, pane.pid, pane.session
	}
	if worker {
		r.Detail = "Scheduled worker"
	}
	if r.ID == "" || !prev.exited.IsZero() {
		r.ID = uuid.NewString()
		prev = observation{changed: now}
	} else {
		r.NativeID = cmp.Or(r.NativeID, prev.row.NativeID)
		r.Cwd = cmp.Or(r.Cwd, prev.row.Cwd)
		r.Model = cmp.Or(r.Model, prev.row.Model)
		prev.activity(&r, now, p.CPUTime, pane.hash)
	}
	if pane.signal != "" {
		r.Status, r.Detail = pane.signal, "Inferred from terminal output"
		prev.active = false
	}
	if p.State == "T" {
		r.Status, r.Detail = "waiting", "Process suspended"
	}
	if r.Status == "idle" || r.Status == "busy" {
		r.Detail = cmp.Or(r.Detail, "Estimated from process or terminal activity")
	}
	return observation{row: r, changed: prev.changed, cpu: p.CPUTime, hash: pane.hash, active: prev.active, worker: worker}
}

// Allow a short silence between bursts of terminal or CPU activity, e.g.
// while an agent waits for the next response. A stall is only a hint.
func (o *observation) activity(r *protocol.AgentInstance, now time.Time, cpu time.Duration, hash string) {
	if cpu-o.cpu >= 100*time.Millisecond || (hash != "" && o.hash != "" && hash != o.hash) {
		o.changed, o.active = now, true
	}
	switch {
	case o.active && now.Sub(o.changed) < 30*time.Second:
		r.Status = "busy"
	case o.active && now.Sub(o.changed) > quietAfter:
		r.Status, r.Detail = "stalled", "No observed progress for 10 min · inferred"
	default:
		r.Status = "idle"
	}
}

func (c *agentCenter) appendHistory(now time.Time, rows []protocol.AgentInstance, live map[processKey]observation) []protocol.AgentInstance {
	var ended []processKey
	for key, o := range c.history {
		if _, found := live[key]; found {
			continue
		}
		if o.exited.IsZero() {
			o.exited = now
			c.history[key] = o
		}
		if now.Sub(o.exited) < recentExit {
			ended = append(ended, key)
		}
	}
	slices.SortFunc(ended, func(a, b processKey) int {
		return cmp.Or(c.history[b].exited.Compare(c.history[a].exited), cmp.Compare(b.pid, a.pid))
	})
	for _, k := range ended[:min(maxHistory, len(ended))] {
		obs := c.history[k]
		r := obs.row
		r.Status, r.Access, r.Detail = "exited", "observe", "Process ended · outcome unknown"
		r.PaneID, r.PanePID, r.SessionName = "", 0, ""
		if !obs.worker && canResume(r, rows) && c.resumeAllowed(r.Provider) {
			r.Access = "resume"
		}
		live[k] = obs
		rows = append(rows, r)
	}
	return rows
}

func canResume(r protocol.AgentInstance, rows []protocol.AgentInstance) bool {
	if !filepath.IsAbs(r.Cwd) || !agentdiscovery.CanResume(r.Provider, r.NativeID) {
		return false
	}
	for _, a := range rows {
		if a.Provider != r.Provider {
			continue
		}
		if a.NativeID == r.NativeID {
			return false
		}
		if a.Status != "exited" && a.NativeID == "" && (a.Cwd == "" || a.Cwd == r.Cwd) {
			return false
		}
	}
	return true
}
