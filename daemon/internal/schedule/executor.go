package schedule

import (
	"context"
	"log/slog"
	"sync"
	"time"

	"github.com/WuErPing/solo/protocol"
)

type Runner interface {
	Run(sched protocol.StoredSchedule) RunResult
}

type Executor struct {
	store    *Store
	runner   Runner
	interval time.Duration
	logger   *slog.Logger
	wg       sync.WaitGroup
}

func NewExecutor(store *Store, runner Runner, interval time.Duration, logger *slog.Logger) *Executor {
	return &Executor{
		store:    store,
		runner:   runner,
		interval: interval,
		logger:   logger.With("component", "schedule-executor"),
	}
}

func (e *Executor) Start(ctx context.Context) {
	e.logger.Info("schedule executor starting", "interval", e.interval)
	e.wg.Add(1)
	go func() {
		defer e.wg.Done()
		ticker := time.NewTicker(e.interval)
		defer ticker.Stop()

		for {
			select {
			case <-ctx.Done():
				e.logger.Info("schedule executor stopping")
				return
			case <-ticker.C:
				e.tick(ctx)
			}
		}
	}()
}

// StartIdeas keeps long-running idea turns independent of existing cron schedules.
func (e *Executor) StartIdeas(ctx context.Context, runner Runner, quotas QuotaSource) {
	e.wg.Add(1)
	go func() {
		defer e.wg.Done()
		ticker := time.NewTicker(e.interval)
		defer ticker.Stop()
		for {
			if err := e.store.Ideas.tick(ctx, runner, quotas); err != nil {
				e.logger.Error("idea scheduler failed", "error", err)
			}
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
			case <-e.store.Ideas.wake:
			}
		}
	}()
}

func (e *Executor) Wait() {
	e.wg.Wait()
}

func (e *Executor) tick(ctx context.Context) {
	now := time.Now().UTC()
	due := e.store.DueSchedules(now)
	if len(due) > 0 {
		e.logger.Info("found due schedules", "count", len(due), "now", now)
	}
	for _, sched := range due {
		if ctx.Err() != nil {
			return
		}
		dir := ""
		if owner, ok := e.runner.(interface {
			ProjectDir(protocol.StoredSchedule) string
		}); ok {
			dir = owner.ProjectDir(sched)
		}
		if dir == "" && sched.Cwd != nil {
			dir = *sched.Cwd
		}
		if dir == "" && sched.Target.Config != nil {
			dir = sched.Target.Config.Cwd
		}
		release, ok := e.store.Ideas.projects.Try(dir)
		if !ok {
			continue
		}
		if admitted, err := e.store.begin(sched); !admitted {
			if err != nil {
				e.logger.Error("cannot claim schedule", "id", sched.ID, "error", err)
			}
			release()
			continue
		}
		e.logger.Info("running schedule", "id", sched.ID)
		result := e.runner.Run(sched)
		release()
		e.logger.Info("schedule run complete", "id", sched.ID, "error", result.Error, "hasOutput", result.Output != nil)
		if _, err := e.store.recordRun(sched.ID, sched.NextRunAt, result); err != nil {
			e.logger.Error("failed to record run", "id", sched.ID, "error", err)
		}
	}
}
