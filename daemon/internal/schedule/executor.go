package schedule

import (
	"context"
	"log/slog"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"

	"github.com/WuErPing/solo/daemon/internal/automation"
	"github.com/WuErPing/solo/protocol"
)

type Runner interface {
	Run(sched protocol.StoredSchedule) RunResult
}

type Executor struct {
	wake     chan struct{}
	store    *Store
	runner   Runner
	interval time.Duration
	logger   *slog.Logger
	wg       sync.WaitGroup
}

func NewExecutor(store *Store, runner Runner, interval time.Duration, logger *slog.Logger) *Executor {
	wake := make(chan struct{}, 1)
	store.Projects().OnRelease(func() {
		store.Ideas.notify()
		select {
		case wake <- struct{}{}:
		default:
		}
	})
	return &Executor{
		wake:     wake,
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

		for _, claim := range e.store.recovered {
			e.launchSchedule(ctx, claim)
		}
		e.store.recovered = nil
		for {
			e.dispatchSchedules(ctx, e.launchSchedule)
			select {
			case <-ctx.Done():
				e.logger.Info("schedule executor stopping")
				return
			case <-e.wake:
			case <-ticker.C:
			}
		}
	}()
}

// StartIdeas keeps long-running idea turns independent of existing cron schedules.
func (e *Executor) StartIdeas(ctx context.Context, runner Runner, quotas QuotaSource) {
	launch := func(run func() error) {
		e.wg.Go(func() {
			if err := run(); err != nil {
				e.logger.Error("cannot save idea result", "error", err)
			}
		})
	}
	e.wg.Add(1)
	go func() {
		defer e.wg.Done()
		ticker := time.NewTicker(e.interval)
		defer ticker.Stop()
		for {
			if err := e.store.Ideas.dispatch(ctx, runner, quotas, launch); err != nil {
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

type scheduleClaim struct {
	job     protocol.StoredSchedule
	token   string
	release func()
	fresh   bool
}

func (e *Executor) launchSchedule(ctx context.Context, claim scheduleClaim) {
	e.wg.Go(func() { e.runSchedule(ctx, claim) })
}

func (e *Executor) dispatchSchedules(ctx context.Context, launch func(context.Context, scheduleClaim)) {
	batch := e.store.DueSchedules(time.Now().UTC())
	p := e.store.Projects()
	slices.SortFunc(batch, func(a, b protocol.StoredSchedule) int {
		diff := p.Priority("schedule:"+b.ID, 0) - p.Priority("schedule:"+a.ID, 0)
		if diff != 0 {
			return diff
		}
		return strings.Compare(*a.NextRunAt, *b.NextRunAt)
	})
	for _, sched := range batch {
		if e.store.Ideas.standby["schedule:"+sched.ID] != nil {
			continue
		}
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
		providers := scheduleProviders(sched)
		if resolver, ok := e.runner.(interface {
			ProjectProvider(protocol.StoredSchedule) string
		}); ok && sched.Target.Type == "agent" {
			providers = []string{resolver.ProjectProvider(sched)}
		}
		release, ok := p.Admit("schedule:"+sched.ID, dir, providers, 0)
		if !ok {
			continue
		}
		if ctx.Err() != nil {
			release()
			return
		}
		token := ""
		if e.store.recovery && sched.Target.Type != "agent" {
			token = uuid.NewString()
		}
		if admitted, err := e.store.claimSchedule(sched, token, dir); !admitted {
			if err != nil {
				e.logger.Error("cannot claim schedule", "id", sched.ID, "error", err)
			}
			release()
			continue
		}
		launch(ctx, scheduleClaim{job: sched, token: token, release: release, fresh: true})
	}
}

func (e *Executor) runSchedule(ctx context.Context, c scheduleClaim) {
	job := c.job
	slot := job.NextRunAt
	if !c.fresh {
		last := job.Runs[len(job.Runs)-1]
		if slot == nil || *slot != last.ScheduledFor {
			slot = &last.ScheduledFor
		}
		if c.release == nil {
			var err error
			c.release, err = e.store.Projects().Wait(ctx, last.WorkerCwd, scheduleProviders(job)...)
			if err != nil {
				return
			}
		}
	}
	defer c.release()
	home := filepath.Dir(e.store.dataPath)
	var result RunResult
	var finished time.Time
	if c.token == "" {
		result = e.runner.Run(job)
	} else {
		if c.fresh {
			job.Runs = nil // never send earlier prompts or results to the child
			err := automation.StartWorker(home, automation.WorkerRequest{Token: c.token, Legacy: true, Job: job})
			if err != nil {
				result = taskError("Cannot start schedule worker: " + err.Error())
			}
		}
		if result.Error == nil {
			report, ok := automation.WaitWorker(ctx, home, c.token, nil)
			if !ok {
				return
			}
			result, finished = report.Result, report.FinishedAt
		}
	}
	if finished.IsZero() {
		finished = time.Now().UTC()
	}
	for {
		_, err := e.store.completeRun(job.ID, slot, result, finished)
		if err == nil {
			if c.token != "" {
				automation.CleanupWorker(home, c.token)
			}
			return
		}
		e.logger.Error("cannot persist schedule result", "id", job.ID, "error", err)
		select {
		case <-ctx.Done():
			return
		case <-time.After(2 * time.Second):
		}
	}
}
