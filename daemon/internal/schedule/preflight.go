package schedule

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/WuErPing/solo/daemon/internal/hostpath"
	"github.com/WuErPing/solo/protocol"
)

// Inspection uses local metadata only. Do not invoke a verification command,
// refresh provider sessions, reserve a worker or write a test file.
type Inspection struct {
	Key, Dir, Model, Mode                    string
	Providers, Deps                          []string
	Auto, Interactive, Recoverable, Verified bool
}

func (st *Store) Inspect(key string, plan *protocol.IdeaPlan) (Inspection, error) {
	spec := Inspection{Key: key}
	kind, id, _ := strings.Cut(key, ":")
	if plan == nil && kind == "schedule" {
		return st.inspectSchedule(id, spec)
	}
	if kind != "idea" {
		return spec, errors.New("unknown task source")
	}
	if plan == nil {
		st.Ideas.mu.Lock()
		t := st.Ideas.records[id].Task
		st.Ideas.mu.Unlock()
		if t == nil {
			return spec, errors.New("no active task definition")
		}
		plan = &t.Plan
	}
	p := *plan
	dir, err := hostpath.ExpandHome(p.Cwd)
	if err != nil {
		return spec, err
	}
	p.Cwd = dir
	if st.recovery {
		setRecoveryDefaults(&p)
	}
	if err = validatePlan(p); err != nil {
		return spec, err
	}
	if id == "" {
		id = "preview"
	}
	st.Ideas.mu.Lock()
	err = st.Ideas.validateGraph(protocol.Idea{ID: id, Task: &protocol.IdeaTask{Plan: p}})
	st.Ideas.mu.Unlock()
	if err != nil {
		return spec, err
	}
	spec.Dir, spec.Model, spec.Mode, spec.Deps = p.Cwd, p.Model, p.ModeID, p.DependsOn
	spec.Recoverable = enabled(p.KeepRunning)
	spec.Interactive = p.AgentSession
	spec.Verified = p.Attempts > 0
	spec.Auto = p.Provider == "auto"
	return st.inspectRoutes(p, spec)
}
func (st *Store) inspectRoutes(p protocol.IdeaPlan, spec Inspection) (Inspection, error) {
	if spec.Auto {
		for _, r := range st.Projects().Routes(spec.Key) {
			if metered(r.Provider) || p.Reserve == 0 {
				spec.Providers = append(spec.Providers, r.Provider)
			}
		}
	} else {
		spec.Providers = []string{p.Provider}
	}
	if b := st.Ideas.standby[spec.Key]; b != nil {
		spec.Providers = slices.DeleteFunc(spec.Providers, func(name string) bool { return !slices.Contains(b.Providers, name) })
	}
	if len(spec.Providers) == 0 {
		return spec, errors.New("no eligible provider under current reserve and standby rules")
	}
	return spec, nil
}

func (st *Store) Preflight(spec Inspection) []string {
	checks := []string{}
	if spec.Dir != "" {
		if info, err := os.Stat(spec.Dir); err != nil || !info.IsDir() {
			checks = append(checks, "WORKSPACE_UNAVAILABLE · Project directory not accessible")
		} else {
			checks = append(checks, "Project directory found")
			if info.Mode().Perm()&0222 == 0 {
				checks = append(checks, "Workspace appears read-only")
			}
		}
	}
	if st.dataPath != "" {
		if info, err := os.Stat(filepath.Dir(st.dataPath)); err != nil || info.Mode().Perm()&0222 == 0 {
			checks = append(checks, "STORAGE_UNAVAILABLE · Check host storage permissions")
		}
	}
	p := st.Projects()
	for _, name := range spec.Providers {
		if err := p.Probe("", []string{name}, spec.Interactive); err != nil {
			checks = append(checks, err.Error())
			continue
		}
		if why := p.CheckBudget([]string{name}); why != "" {
			checks = append(checks, why)
			continue
		}
		checks = append(checks, name+" · CLI available")
	}
	if why := p.Reason(spec.Key, spec.Deps); why != "" {
		checks = append(checks, why)
	}
	if spec.Recoverable {
		checks = append(checks, "Detached worker with restart recovery")
	} else {
		checks = append(checks, "No detached worker recovery")
	}
	if spec.Verified {
		checks = append(checks, "Task verification configured")
	}
	if !spec.Interactive || !strings.HasPrefix(spec.Key, "idea:") {
		checks = append(checks, p.VerificationChecks(spec.Key)...)
	}
	if b := st.Ideas.standby[spec.Key]; b != nil {
		state := "no confirmed state"
		if snap := b.current.Load(); snap != nil {
			state = "last known offer " + snap.Due
		}
		checks = append(checks, fmt.Sprintf("Standby %s · %s", b.Backup, state))
	}
	checks = append(checks, "Offline inspection only. Login, remaining quota and effective permissions require live checks.")
	return checks
}

func (st *Store) inspectSchedule(id string, spec Inspection) (Inspection, error) {
	st.mu.RLock()
	defer st.mu.RUnlock()
	j := st.schedules[id]
	if j == nil {
		return spec, errors.New("schedule not found")
	}
	row := scheduledOverview(j)
	spec.Dir = row.Cwd
	spec.Interactive = j.Target.Type == "agent"
	spec.Recoverable = !spec.Interactive && st.recovery
	if !spec.Interactive {
		spec.Providers = scheduleProviders(*j)
	}
	if cfg := j.Target.Config; cfg != nil {
		if cfg.Model != nil {
			spec.Model = *cfg.Model
		}
		if cfg.ModeID != nil {
			spec.Mode = *cfg.ModeID
		}
	}
	return spec, nil
}

// Only observe committed revisions. This goroutine never participates in
// admission. Queue claims still perform a fresh check before reserving.
func (e *Executor) auditChanges(ctx context.Context) {
	seq := -1
	for ctx.Err() == nil {
		changed := e.store.Projects().Changed()
		next, err := e.audit(seq)
		if err != nil {
			e.logger.Warn("cannot inspect task changes", "error", err)
		} else {
			seq = next
		}
		select {
		case <-ctx.Done():
			return
		case <-changed:
		case <-time.After(5 * time.Minute):
			seq = -1
		}
	}
}

func (e *Executor) audit(after int) (int, error) {
	st := e.store
	head, err := st.db.EventHead()
	if err != nil || head == after {
		return after, err
	}
	keys := map[string]bool{}
	if after >= 0 && head > after && head-after <= 500 {
		events, err := st.db.Events(after, 500)
		if err != nil {
			return after, err
		}
		if len(events) > 0 && events[0].Seq == after+1 {
			for _, event := range events {
				if event.Source != "loop" {
					keys[event.Source+":"+event.TaskID] = true
				}
			}
			for k := range keys {
				st.auditOne(k)
			}
			return head, nil
		}
	}
	st.mu.RLock()
	for id := range st.schedules {
		keys["schedule:"+id] = true
	}
	st.mu.RUnlock()
	st.Ideas.mu.Lock()
	for id, i := range st.Ideas.records {
		if i.Task != nil {
			keys["idea:"+id] = true
		}
	}
	st.Ideas.mu.Unlock()
	st.preflight.Clear()
	for key := range keys {
		st.auditOne(key)
	}
	return head, nil
}

func (st *Store) auditOne(key string) {
	st.preflight.Delete(key)
	spec, err := st.Inspect(key, nil)
	if err != nil {
		if strings.Contains(err.Error(), "project directory") {
			st.preflight.Store(key, "WORKSPACE_UNAVAILABLE · "+err.Error())
		}
		return
	}
	for _, name := range spec.Providers {
		err = st.Projects().Probe(spec.Dir, []string{name}, spec.Interactive)
		if err == nil {
			return
		}
	}
	if err != nil {
		st.preflight.Store(key, err.Error())
	}
}
