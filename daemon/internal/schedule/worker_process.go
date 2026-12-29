package schedule

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"time"

	"github.com/WuErPing/solo/daemon/internal/automation"
	"github.com/WuErPing/solo/protocol"
)

const WorkerSupported = automation.WorkerSupported

func (s *Ideas) restoreWorker(i protocol.Idea) error {
	if !automation.ValidToken(i.Task.WorkerID) || !enabled(i.Task.Plan.KeepRunning) || i.Runs[0].Status != "running" {
		return errors.New("invalid running worker")
	}
	// Reserve before any legacy schedule or loop can enter this directory.
	release, ok := s.projects.Restore(i.Task.Plan.Cwd, []string{i.Runs[0].Provider})
	if !ok {
		return errors.New("multiple workers for the same project")
	}
	s.active[i.ID] = &ideaExecution{resumeRelease: release, stopRequested: i.Task.Reason == "Stopping…"}
	return nil
}

func (s *Ideas) resumeWorkers(ctx context.Context, launch func(func() error)) {
	s.mu.Lock()
	var watches []func() error
	if s.loadErr == nil {
		for id, run := range s.active {
			release := run.resumeRelease
			if release == nil {
				continue
			}
			run.resumeRelease = nil
			token := s.records[id].Task.WorkerID
			watches = append(watches, func() error {
				defer s.notify()
				defer release()
				return s.watchWorker(ctx, id, token)
			})
		}
	}
	s.mu.Unlock()
	for _, watch := range watches {
		launch(watch)
	}
}

func ideaRequest(i protocol.Idea, job protocol.StoredSchedule, end time.Time) (automation.WorkerRequest, error) {
	p := i.Task.Plan
	if p.Provider == "auto" && len(i.Runs) > 0 {
		p.Model = i.Runs[0].Model
	}
	req := automation.WorkerRequest{Plan: p, End: end, Token: i.Task.WorkerID, Job: job}
	if p.TimeoutMinutes > 0 {
		start, err := time.Parse(time.RFC3339, i.Runs[0].StartedAt)
		if err != nil {
			return req, err
		}
		req.Deadline = start.Add(time.Duration(p.TimeoutMinutes) * time.Minute)
	}
	return req, nil
}

func (s *Ideas) startWorker(ctx context.Context, id string, job protocol.StoredSchedule, end time.Time) error {
	s.mu.Lock()
	i := s.records[id]
	stopping := s.active[id].stopRequested
	s.mu.Unlock()
	if !stopping && ctx.Err() != nil {
		return nil
	}
	if stopping {
		return s.finish(id, taskError("Canceled before dispatch"))
	}
	if s.path == "" {
		return s.finish(id, taskError("Restart recovery requires persistent storage"))
	}
	req, err := ideaRequest(i, job, end)
	if err != nil {
		return s.finish(id, taskError("Invalid worker start time"))
	}
	s.projects.BindVerification(&req, i.Runs[0].ID)
	if err := automation.StartWorker(filepath.Dir(s.path), req); err != nil {
		return s.finish(id, RunResult{Unsubmitted: true, Error: new("Cannot start task worker: " + err.Error())})
	}
	return s.watchWorker(ctx, id, req.Token)
}

func (s *Ideas) requestWorkerStop(token string) error {
	return automation.StopWorker(filepath.Dir(s.path), token)
}
func (s *Ideas) cleanupWorker(token string) { automation.CleanupWorker(filepath.Dir(s.path), token) }

func (s *Ideas) watchWorker(ctx context.Context, id, token string) error {
	s.mu.Lock()
	verify := s.records[id].Task.Plan.Attempts > 0
	s.mu.Unlock()
	var progress func(string)
	if verify {
		progress = func(dir string) {
			buf, err := os.ReadFile(filepath.Join(dir, "attempts.json"))
			var attempts []protocol.TaskAttempt
			if err != nil || json.Unmarshal(buf, &attempts) != nil {
				return
			}
			s.mu.Lock()
			defer s.mu.Unlock()
			i := s.records[id]
			if slices.Equal(i.Runs[0].Attempts, attempts) {
				return
			}
			i.Runs = slices.Clone(i.Runs)
			i.Runs[0].Attempts = attempts
			s.records[id] = i
		}
	}
	outcome, ok := automation.WaitWorker(ctx, filepath.Dir(s.path), token, progress)
	if !ok {
		return nil
	}
	return s.finishAt(id, outcome.Result, outcome.FinishedAt, outcome.Interrupted)
}

func (e *Executor) runInline(ctx context.Context, job protocol.StoredSchedule) RunResult {
	req := automation.WorkerRequest{Job: job, Legacy: true}
	if owner, ok := e.runner.(interface {
		ProjectDir(protocol.StoredSchedule) string
	}); ok && job.Target.Type == "agent" {
		if cwd := owner.ProjectDir(job); cwd != "" {
			req.Job.Cwd = &cwd
		}
	}
	s, ok := e.store.latestSchedule(job.ID)
	if !ok || !running(s) {
		return taskError("Schedule claim is no longer active")
	}
	e.store.Projects().BindVerification(&req, s.Runs[len(s.Runs)-1].ID)
	return automation.RunVerified(ctx, req, func(context.Context) RunResult { return e.runner.Run(job) })
}
