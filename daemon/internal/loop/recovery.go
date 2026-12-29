package loop

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"time"

	"github.com/google/uuid"

	"github.com/WuErPing/solo/daemon/internal/agent"
	"github.com/WuErPing/solo/daemon/internal/automation"
	"github.com/WuErPing/solo/protocol"
)

// RunWorker executes the same loop engine in a private store. Only the
// scheduler writes loops.json. Logs use the existing per-loop file.
func RunWorker(ctx context.Context, home, dir string, record *protocol.LoopRecord, mgr *agent.AgentManager, logger *slog.Logger) automation.RunResult {
	store := NewStore(WithDataPath(filepath.Join(dir, "loop.json")), WithLogPath(filepath.Join(home, "logs")), WithLogger(logger))
	if saved := store.records[record.ID]; saved != nil && saved.WorkerID == record.WorkerID {
		record.NextLogSeq = max(record.NextLogSeq, saved.NextLogSeq)
	}
	store.records[record.ID] = record
	engine := NewEngine(store, mgr, logger)
	engine.run(ctx, record.ID)
	final := store.truncateForStorage(store.records[record.ID])
	return automation.RunResult{Loop: final, Unsubmitted: final.Unsubmitted, Interrupted: final.FailureCode == "RESULT_UNKNOWN"}
}

// Persist a unique identity before starting even the first iteration.
func (s *Store) claimWorker(id, cwd, home string, providers []string, projects *automation.Projects, inline bool) (*protocol.LoopRecord, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	r := s.records[id]
	if r == nil || r.Status != string(StatusRunning) || r.WorkerID != "" || r.InlineClaimed || r.StopRequestedAt != nil || r.Cwd != cwd || !slices.Equal(loopProviders(r), providers) {
		return nil, nil
	}
	if inline {
		next := copyRecord(r)
		next.InlineClaimed = true
		if err := s.publishLocked(next); err != nil {
			return nil, err
		}
		return copyRecord(next), nil
	}
	r.WorkerID = uuid.NewString()
	job := copyRecord(r)
	job.Logs = nil
	if home != "" {
		req := loopRequest(job)
		projects.BindVerification(&req, job.ID)
		if err := automation.StageWorker(home, req); err != nil {
			r.WorkerID = ""
			return nil, err
		}
	}
	if err := s.saveLocked(r.ID); err != nil {
		automation.CleanupWorker(home, r.WorkerID)
		r.WorkerID = ""
		return nil, err
	}
	return job, nil
}

func loopProviders(r *protocol.LoopRecord) []string {
	list := []string{agent.LoopRecordToWorkerConfig(*r).Provider}
	if r.VerifyPrompt != nil && *r.VerifyPrompt != "" {
		list = append(list, agent.LoopRecordToVerifierConfig(*r).Provider)
	}
	return list
}

func loopRequest(job *protocol.LoopRecord) automation.WorkerRequest {
	req := automation.WorkerRequest{Token: job.WorkerID, Loop: job}
	if job.MaxTimeMs != nil && *job.MaxTimeMs > 0 {
		if start, err := time.Parse(time.RFC3339, job.StartedAt); err == nil {
			req.Deadline = start.Add(time.Duration(*job.MaxTimeMs) * time.Millisecond)
		}
	}
	return req
}

// Re-read queued settings on every admission attempt. A change of directory
// must redirect the wait, and no provider call precedes a committed claim.
func (e *Engine) acquireWorker(ctx context.Context, id string) (*protocol.LoopRecord, func()) {
	return e.acquireExecution(ctx, id, false)
}
func (e *Engine) acquireExecution(ctx context.Context, id string, inline bool) (*protocol.LoopRecord, func()) {
	key := "loop:" + id
	defer e.Projects.Forget(key)
	for ctx.Err() == nil {
		changed := e.Projects.Changed()
		fallback := 30 * time.Second
		if e.store.db == nil {
			fallback = time.Second
		}
		e.store.mu.RLock()
		r := e.store.records[id]
		if r == nil || r.Status != string(StatusRunning) || r.WorkerID != "" || r.InlineClaimed || r.StopRequestedAt != nil {
			e.store.mu.RUnlock()
			return nil, nil
		}
		dir := r.Cwd
		providers := loopProviders(r)
		template := r.TemplateID
		e.store.mu.RUnlock()
		policyKey := "loop:" + template
		if err := e.Projects.Probe(dir, providers, false); err != nil {
			e.Projects.Block(key, err.Error())
		} else if !e.Projects.Ready(policyKey, nil) {
			e.Projects.Forget(key)
		} else {
			if release, refund, ok := e.Projects.Reserve(key, dir, providers, e.Projects.Priority(policyKey, 0)); ok {
				if ctx.Err() != nil {
					refund()
					release()
					return nil, nil
				}
				job, err := e.store.claimWorker(id, dir, e.WorkerHome, providers, e.Projects, inline)
				if job != nil {
					return job, release
				}
				refund()
				release()
				if err == nil {
					continue
				}
				e.logger.Error("cannot claim loop", "error", err)
				changed = nil
				fallback = time.Second
			}
		}
		select {
		case <-ctx.Done():
			return nil, nil
		case <-changed:
		case <-time.After(fallback):
		}
	}
	return nil, nil
}

func (e *Engine) startWorker(ctx context.Context, id string) {
	job, release := e.acquireWorker(ctx, id)
	if job == nil {
		return
	}
	defer release()
	if ctx.Err() != nil {
		return
	}
	req := loopRequest(job)
	e.Projects.BindVerification(&req, job.ID)
	if err := automation.StartWorker(e.WorkerHome, req); err != nil {
		reason := "Cannot start loop worker: " + err.Error()
		e.commitWorker(ctx, job, automation.WorkerResult{Result: automation.RunResult{Error: &reason, Unsubmitted: true}, FinishedAt: time.Now().UTC()})
		return
	}
	e.watchWorker(ctx, job)
}

func (e *Engine) resumeWorker(r *protocol.LoopRecord) {
	release, _ := e.Projects.Restore(r.Cwd, loopProviders(r))
	e.wg.Go(func() {
		if release == nil {
			var err error
			release, err = e.Projects.Wait(e.ctx, r.Cwd, loopProviders(r)...)
			if err != nil {
				return
			}
		}
		defer release()
		e.watchWorker(e.ctx, r)
	})
}

func (e *Engine) watchWorker(ctx context.Context, r *protocol.LoopRecord) {
	progress := func(dir string) {
		b, err := os.ReadFile(filepath.Join(dir, "loop.json"))
		var records map[string]*protocol.LoopRecord
		if err != nil || json.Unmarshal(b, &records) != nil {
			return
		}
		snap := records[r.ID]
		if snap == nil || snap.WorkerID != r.WorkerID {
			return
		}
		e.store.mu.Lock()
		defer e.store.mu.Unlock()
		if item := e.store.records[r.ID]; item != nil && item.WorkerID == r.WorkerID {
			item.Iterations, item.NextLogSeq, item.ActiveIteration = snap.Iterations, snap.NextLogSeq, snap.ActiveIteration
			item.ActiveWorkerAgentID, item.ActiveVerifierAgentID = snap.ActiveWorkerAgentID, snap.ActiveVerifierAgentID
		}
	}
	outcome, ok := automation.WaitWorker(ctx, e.WorkerHome, r.WorkerID, progress)
	if ok {
		e.commitWorker(ctx, r, outcome)
	}
}

func (e *Engine) commitWorker(ctx context.Context, r *protocol.LoopRecord, outcome automation.WorkerResult) {
	for {
		err := e.store.mergeResult(r, outcome)
		if err == nil {
			started, _ := time.Parse(time.RFC3339, r.StartedAt)
			e.Projects.Observe(loopProviders(r)[0], outcome.Result, started)
			automation.CleanupWorker(e.WorkerHome, r.WorkerID)
			return
		}
		e.logger.Error("cannot save loop result", "error", err)
		select {
		case <-ctx.Done():
			return
		case <-time.After(2 * time.Second):
		}
	}
}

func (s *Store) mergeResult(job *protocol.LoopRecord, outcome automation.WorkerResult) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	prev := s.records[job.ID]
	if prev == nil || prev.WorkerID != job.WorkerID {
		return errors.New("loop worker claim changed")
	}
	r := copyRecord(prev)
	r.WorkerID = ""
	r.ActiveIteration, r.ActiveWorkerAgentID, r.ActiveVerifierAgentID = nil, nil, nil
	r.UpdatedAt = outcome.FinishedAt.UTC().Format(time.RFC3339)
	r.CompletedAt = &r.UpdatedAt
	r.Status = string(StatusFailed)
	result := outcome.Result
	r.Activity = result.Activity
	r.FailureCode = automation.FailureCode(result)
	r.Unsubmitted = result.Unsubmitted
	if outcome.Interrupted {
		r.FailureCode = "RESULT_UNKNOWN"
		r.Unsubmitted = false
	}
	if final := result.Loop; final != nil && final.ID == job.ID && final.WorkerID == job.WorkerID {
		r.Iterations, r.NextLogSeq = final.Iterations, final.NextLogSeq
		if final.Status == string(StatusSucceeded) && result.Error == nil {
			r.Status = final.Status
		}
	}
	if result.Stopped || r.StopRequestedAt != nil {
		r.Status = string(StatusStopped)
	}
	if n := len(r.Iterations); n > 0 && r.Iterations[n-1].Status == string(StatusRunning) {
		r.Iterations[n-1].Status = r.Status
	}
	s.records[job.ID] = r
	if err := s.saveLocked(r.ID); err != nil {
		s.records[job.ID] = prev
		return err
	}
	if result.Error != nil && s.logPath != "" {
		if err := s.appendLogToFile(r.ID, protocol.LoopLogEntry{Seq: r.NextLogSeq, Timestamp: r.UpdatedAt, Source: "loop", Level: "error", Text: *result.Error}); err != nil && s.logger != nil {
			s.logger.Warn("cannot save loop failure detail", "error", err)
		}
	}
	return nil
}
