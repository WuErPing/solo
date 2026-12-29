package schedule

import (
	"errors"
	"strings"
	"time"

	"github.com/WuErPing/solo/daemon/internal/automation"
	"github.com/WuErPing/solo/protocol"
)

// ConfigureScheduler connects all durable queues to one host admission policy.
// The latest attempt must have succeeded. A missing or running prerequisite
// is never treated as a success.
func (s *Store) ConfigureScheduler(cfg automation.Policy, loops func(string) bool) error {
	if err := cfg.Validate(); err != nil {
		return err
	}
	s.Projects().Configure(cfg, func(key string) bool {
		kind, id, _ := strings.Cut(key, ":")
		switch kind {
		case "schedule":
			s.mu.RLock()
			defer s.mu.RUnlock()
			job := s.schedules[id]
			return s.standbyIdle(key) && scheduleSuccess(job, s.Ideas.now())
		case "loop":
			return loops != nil && loops(id)
		case "idea":
			s.Ideas.mu.Lock()
			defer s.Ideas.mu.Unlock()
			i := s.Ideas.records[id]
			return s.standbyIdle(key) && ideaSuccess(i, s.Ideas.now())
		}
		return false
	})
	return s.Ideas.validateGraph(protocol.Idea{})
}

func (s *Ideas) validateGraph(change protocol.Idea) error {
	plans := make(map[string][]string)
	for _, i := range s.records {
		if i.Task != nil && len(i.Task.Plan.DependsOn) > 0 && i.ID != change.ID {
			plans["idea:"+i.ID] = i.Task.Plan.DependsOn
		}
	}
	if change.Task != nil {
		p := change.Task.Plan
		if p.Priority < -1 || p.Priority > 1 || len(p.DependsOn) > 32 {
			return errors.New("invalid priority or too many task dependencies")
		}
		plans["idea:"+change.ID] = p.DependsOn
	}
	return s.projects.CheckGraph(plans)
}

func scheduleProviders(job protocol.StoredSchedule) []string {
	if running(&job) {
		if provider := job.Runs[len(job.Runs)-1].WorkerProvider; provider != "" {
			return []string{provider}
		}
	}
	if job.Target.Type == "new-agent" && job.Target.Config != nil {
		return []string{job.Target.Config.Provider}
	}
	return []string{job.Target.ProviderID}
}

func (s *Store) standbyIdle(key string) bool {
	if binding := s.Ideas.standby[key]; binding != nil {
		o := binding.current.Load()
		return o != nil && o.Token == "" && len(o.Pending) == 0
	}
	return true
}

// Do not let a downstream job scheduled for the same minute as its
// predecessor consume yesterday's success, even while quota is unavailable.
func scheduleSuccess(job *protocol.StoredSchedule, now time.Time) bool {
	if job == nil || job.Status == "paused" || len(job.Runs) == 0 || job.Runs[len(job.Runs)-1].Status != "succeeded" {
		return false
	}
	if job.Status != "active" || job.NextRunAt == nil || limitsReached(job, now) {
		return true
	}
	next, err := time.Parse(time.RFC3339, *job.NextRunAt)
	return err == nil && next.After(now)
}

func ideaSuccess(i protocol.Idea, now time.Time) bool {
	if len(i.Runs) == 0 || i.Runs[0].Status != "completed" {
		return false
	}
	if i.Task == nil || !isScheduled(i.Task) {
		return true
	}
	next, err := time.Parse(time.RFC3339, i.Task.NextAt)
	return err == nil && next.After(now) && i.Task.Status == "queued"
}
