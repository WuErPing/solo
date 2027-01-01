package server

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/WuErPing/solo/daemon/internal/agent"
	"github.com/WuErPing/solo/daemon/internal/loop"
	"github.com/WuErPing/solo/daemon/internal/schedule"
	"github.com/WuErPing/solo/protocol"
)

func launchManual(st *schedule.Store, engine *loop.Engine, key, revision, id string, retry bool) error {
	if template, ok := strings.CutPrefix(key, "loop:"); ok {
		return engine.StartManual(template, revision, id, retry)
	}
	return st.StartManual(key, revision, id, retry)
}

func (s *Session) taskAction(m *protocol.IdeasRequest, out *protocol.IdeasResponsePayload) error {
	st := s.scheduleStore
	p := st.Projects()
	switch m.Action {
	case "dispatch":
		if err := p.SetMode(m.Mode); err != nil {
			return err
		}
		if m.Mode != "active" {
			ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
			defer cancel()
			if err := st.PauseStandby(ctx); err != nil {
				return fmt.Errorf("local dispatch suspended, standby not confirmed: %w", err)
			}
		}
	case "runNow", "retrySafe":
		return launchManual(st, s.loopEngine, m.Source+":"+m.ID, m.Expected, uuid.NewString(), m.Action == "retrySafe")
	case "workflow":
		if p.Mode() != "active" {
			return errors.New("dispatch suspended")
		}
		rows, err := taskOverview(st, s.loopStore)
		if err != nil {
			return err
		}
		if err = p.Flows.Start(m.ID, m.Expected, rows); err != nil {
			return err
		}
		p.Signal()
	case "preflight":
		checks, err := s.inspectTask(m)
		out.Checks = checks
		return err
	case "overview", "home":
		rows, err := taskOverview(st, s.loopStore)
		if err != nil {
			return err
		}
		if m.Action == "home" {
			homeSummary(rows, out)
			return nil
		}
		out.Tasks = rows
	}
	out.Scheduler = p.Snapshot()
	if m.Action == "overview" {
		out.Scheduler.Waiting = countWaiting(out.Tasks, time.Now())
	}
	if out.Scheduler.Mode != "active" && st.StandbyUnconfirmed() {
		out.Scheduler.Warning = strings.TrimSpace(out.Scheduler.Warning + " Standby pause not confirmed. An offline backup may still dispatch.")
	}
	out.Scheduler.Workflows = p.Flows.List()
	return nil
}

// Home only displays a pending count and actionable warnings. Never ship
// scheduler state, run output or event histories on this path.
func homeSummary(rows []protocol.TaskSummary, out *protocol.IdeasResponsePayload) {
	pending := 0
	for _, r := range rows {
		switch r.Status {
		case "running", "waiting", "queued":
			pending++
		}
		status := r.LastStatus
		if status == "" {
			status = r.Status
		}
		warning := r.Activity != nil && r.Activity.Warning != ""
		if !warning && (r.Status == "running" || (status != "failed" && status != "interrupted")) {
			continue
		}
		item := protocol.TaskSummary{ID: r.ID, Source: r.Source, Title: r.Title, Status: r.Status, LastStatus: r.LastStatus, LastAt: r.LastAt}
		if warning {
			item.Activity = &protocol.TaskActivity{Warning: r.Activity.Warning}
		}
		out.Tasks = append(out.Tasks, item)
	}
	out.PendingCount = &pending
}

func (s *Session) inspectTask(m *protocol.IdeasRequest) ([]string, error) {
	source := m.Source
	if source == "" {
		source = "idea"
	}
	key := source + ":" + m.ID
	var spec schedule.Inspection
	if source == "loop" && s.loopStore != nil {
		dir, names, verified, err := s.loopStore.Inspect(m.ID)
		if err != nil {
			return nil, err
		}
		spec = schedule.Inspection{Key: key, Dir: dir, Providers: names, Recoverable: schedule.WorkerSupported, Verified: verified}
	} else {
		var err error
		spec, err = s.scheduleStore.Inspect(key, m.Plan)
		if err != nil {
			return nil, err
		}
	}
	checks := s.scheduleStore.Preflight(spec)
	for _, name := range spec.Providers {
		model := spec.Model
		if spec.Auto {
			for _, r := range s.scheduleStore.Projects().Routes(key) {
				if r.Provider == name {
					model = r.Model
				}
			}
		}
		def, err := agent.GetProviderDefinition(name)
		if err != nil {
			continue
		}
		if model != "" {
			result := "custom or unconfirmed model"
			for _, known := range def.Models {
				if known.ID == model {
					result = "known model"
				}
			}
			checks = append(checks, name+" · "+result+" "+model)
		}
		if spec.Mode != "" {
			result := "custom or unconfirmed permissions"
			for _, known := range def.Modes {
				if known.ID == spec.Mode {
					result = known.Label
				}
			}
			checks = append(checks, name+" · "+result+" ("+spec.Mode+")")
		}
	}
	return checks, nil
}

// Count all due jobs, including those waiting for dependencies or quota
// before they have entered the worker-capacity queue.
func countWaiting(rows []protocol.TaskSummary, now time.Time) int {
	n := 0
	for _, row := range rows {
		switch row.Status {
		case "waiting":
			n++
		case "queued":
			if due, err := time.Parse(time.RFC3339, row.NextAt); err == nil && !due.After(now) {
				n++
			}
		}
	}
	return n
}
