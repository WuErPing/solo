package loop

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/WuErPing/solo/daemon/internal/automation"
	"github.com/WuErPing/solo/protocol"
)

// Copy only reusable configuration. In particular, never copy stop flags,
// worker IDs, partial iterations or receipts into a new instance.
func freshInstance(r *protocol.LoopRecord) *protocol.LoopRecord {
	return &protocol.LoopRecord{TemplateID: r.TemplateID, Name: r.Name, Cwd: r.Cwd, Prompt: r.Prompt,
		VerifyPrompt: r.VerifyPrompt, VerifyChecks: r.VerifyChecks, Archive: r.Archive, SleepMs: r.SleepMs, MaxIterations: r.MaxIterations, MaxTimeMs: r.MaxTimeMs,
		AgentTemplate: r.AgentTemplate, WorkerAgentTemplate: r.WorkerAgentTemplate, VerifierAgentTemplate: r.VerifierAgentTemplate,
		Provider: r.Provider, Model: r.Model, WorkerProvider: r.WorkerProvider, WorkerModel: r.WorkerModel, VerifierProvider: r.VerifierProvider, VerifierModel: r.VerifierModel,
		Iterations: []protocol.LoopIterationRecord{}, Logs: []protocol.LoopLogEntry{}, NextLogSeq: 1, Status: string(StatusRunning)}
}
func revision(r *protocol.LoopRecord, count int) string {
	b, _ := json.Marshal([]any{freshInstance(r), r.ID, r.UpdatedAt, r.Status, count})
	return fmt.Sprintf("%x", sha256.Sum256(b))
}

type latestTemplate struct {
	record  *protocol.LoopRecord
	count   int
	running bool
}

func (a *latestTemplate) add(r *protocol.LoopRecord) {
	a.count++
	a.running = a.running || r.Status == string(StatusRunning)
	prev := a.record
	if prev == nil || r.UpdatedAt > prev.UpdatedAt || r.UpdatedAt == prev.UpdatedAt && r.ID > prev.ID {
		a.record = r
	}
}
func (s *Store) Decorate(rows []protocol.TaskSummary) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	templates := map[string]*latestTemplate{}
	for _, r := range s.records {
		if templates[r.TemplateID] == nil {
			templates[r.TemplateID] = &latestTemplate{}
		}
		templates[r.TemplateID].add(r)
	}
	for i, row := range rows {
		if row.Source != "loop" {
			continue
		}
		latest := templates[row.ID]
		if latest == nil || latest.running {
			continue
		}
		r := latest.record
		rows[i].Revision = revision(r, latest.count)
		rows[i].FailureCode = r.FailureCode
		rows[i].Status, rows[i].LastStatus = r.Status, r.Status
		rows[i].Cwd, rows[i].Provider = r.Cwd, loopProviders(r)[0]
		rows[i].RunNow = true
		rows[i].RetrySafe = r.Unsubmitted && r.Status == "failed"
	}
}

func (e *Engine) StartManual(template, expected, runID string, retry bool) error {
	if e == nil || !automation.ValidToken(runID) || e.Projects.Mode() != "active" {
		return errors.New("loop scheduler unavailable")
	}
	s := e.store
	s.mu.Lock()
	defer s.mu.Unlock()
	var latest latestTemplate
	for _, r := range s.records {
		if r.TemplateID == template {
			latest.add(r)
		}
	}
	r := latest.record
	if r == nil || latest.running || s.records[runID] != nil || revision(r, latest.count) != expected || retry && (!r.Unsubmitted || r.Status != "failed") {
		return errors.New("loop changed or already running")
	}
	job := freshInstance(r)
	now := nowISO()
	job.ID, job.CreatedAt, job.UpdatedAt, job.StartedAt = runID, now, now, now
	if err := s.publishLocked(job); err != nil {
		return err
	}
	e.Run(runID)
	return nil
}

func (s *Store) RunStatus(template, id string) string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	if r := s.records[id]; r != nil && r.TemplateID == template {
		return r.Status
	}
	return "unknown"
}

func (s *Store) Inspect(template string) (string, []string, bool, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	var latest latestTemplate
	for _, r := range s.records {
		if r.TemplateID == template {
			latest.add(r)
		}
	}
	if r := latest.record; r != nil {
		return r.Cwd, loopProviders(r), len(r.VerifyChecks) > 0 || r.VerifyPrompt != nil, nil
	}
	return "", nil, false, errors.New("loop template not found")
}

func (e *Engine) observeInline(job *protocol.LoopRecord, started time.Time) {
	r, ok := e.store.Get(job.ID)
	if !ok || r.Status == string(StatusRunning) {
		return
	}
	e.Projects.Observe(loopProviders(job)[0], automation.RunResult{Loop: r, Stopped: r.Status == string(StatusStopped)}, started)
}
