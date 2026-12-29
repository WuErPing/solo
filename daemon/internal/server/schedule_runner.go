package server

import (
	"context"
	"fmt"
	"log/slog"
	"strings"

	"github.com/WuErPing/solo/daemon/internal/agent"
	"github.com/WuErPing/solo/daemon/internal/automation"
	"github.com/WuErPing/solo/daemon/internal/schedule"
	"github.com/WuErPing/solo/protocol"
)

type scheduleAgentManager interface {
	RunIdeaTurn(context.Context, *protocol.AgentSessionConfig, string, string, func(string) error) (string, error)
	GetAgent(agentID string) *agent.ManagedAgent
	SendAgentMessage(ctx context.Context, agentID, text string, images []protocol.ImageAttachment, attachments []protocol.AgentAttachment, messageID string) error
	CreateScheduledAgent(ctx context.Context, config *protocol.AgentSessionConfig, labels map[string]string) (*agent.ManagedAgent, error)
	DeleteAgent(agentID string) error
	Subscribe(handler agent.AgentEventFunc) func()
}

type daemonRunner struct {
	ctx      context.Context
	runTurn  func(context.Context, string, string) (string, error)
	agentMgr scheduleAgentManager
	logger   *slog.Logger
}

func newDaemonRunner(agentMgr scheduleAgentManager, logger *slog.Logger) *daemonRunner {
	return &daemonRunner{
		ctx:      context.Background(),
		agentMgr: agentMgr,
		logger:   logger.With("component", "schedule-runner"),
	}
}

func (r *daemonRunner) ProjectProvider(sched protocol.StoredSchedule) string {
	if ag := r.agentMgr.GetAgent(sched.Target.AgentID); ag != nil {
		return ag.ToSnapshot().Provider
	}
	return ""
}

func (r *daemonRunner) ProjectDir(sched protocol.StoredSchedule) string {
	if sched.Target.Type == "agent" {
		if ag := r.agentMgr.GetAgent(sched.Target.AgentID); ag != nil {
			return ag.ToSnapshot().Cwd
		}
	}
	return ""
}

func (r *daemonRunner) Run(sched protocol.StoredSchedule) schedule.RunResult {
	return r.run(r.ctx, sched, false)
}

// RunTask propagates the task deadline and Stop signal to the provider.
// A reviewer gets a fresh session and must return only a structured verdict.
func (r *daemonRunner) RunTask(ctx context.Context, sched protocol.StoredSchedule, review bool) schedule.RunResult {
	return r.run(ctx, sched, !review)
}

// RunIdeaAgent uses the interactive provider and its permission prompts. Keep
// the user's instructions intact and retain the conversation after the turn.
func (r *daemonRunner) RunIdeaAgent(ctx context.Context, job protocol.StoredSchedule, link func(string) error) (string, error) {
	config, err := agent.ScheduleTargetToConfig(job.Target, stringPtrValue(job.Cwd))
	if err != nil {
		return "", err
	}
	config.Title = job.Name
	if config.Provider == "codex" {
		config.Extra = map[string]interface{}{"persistSession": true}
	}
	return r.agentMgr.RunIdeaTurn(ctx, &config, strings.TrimPrefix(job.ID, "idea-"), job.Prompt, link)
}

func (r *daemonRunner) run(ctx context.Context, sched protocol.StoredSchedule, ideaWorker bool) schedule.RunResult {
	if err := ctx.Err(); err != nil {
		msg := err.Error()
		return schedule.RunResult{Unsubmitted: true, Error: &msg}
	}
	var agentID string

	switch sched.Target.Type {
	case "agent":
		agentID = sched.Target.AgentID
		ag := r.agentMgr.GetAgent(agentID)
		if ag == nil {
			errMsg := fmt.Sprintf("agent %s not found", agentID)
			return schedule.RunResult{Unsubmitted: true, AgentID: &agentID, Error: &errMsg}
		}
		if err := r.agentMgr.SendAgentMessage(agent.WithTaskReservation(ctx), agentID, sched.Prompt, nil, nil, ""); err != nil {
			errMsg := err.Error()
			return schedule.RunResult{AgentID: &agentID, Error: &errMsg}
		}

	case "new-agent", "provider":
		cwd := ""
		if sched.Cwd != nil && *sched.Cwd != "" {
			cwd = *sched.Cwd
		}
		config, err := agent.ScheduleTargetToConfig(sched.Target, cwd)
		if err != nil {
			errMsg := err.Error()
			return schedule.RunResult{Unsubmitted: true, Error: &errMsg}
		}
		// Kimi Code's Ask When Needed mode allows routine work on Ideas.
		// Regular schedules keep their explicit or default permissions.
		if ideaWorker && config.Provider == "kimi" && config.ModeID == nil {
			config.ModeID = strPtr("yolo")
		}
		labels := map[string]string{
			"source":     "schedule",
			"scheduleId": sched.ID,
		}
		if sched.Target.Type == "provider" {
			labels["providerId"] = sched.Target.ProviderID
		}
		ag, err := automation.RetrySetup(ctx, func() (*agent.ManagedAgent, error) { return r.agentMgr.CreateScheduledAgent(ctx, &config, labels) })
		if err != nil {
			errMsg := fmt.Sprintf("create agent: %s", err.Error())
			return schedule.RunResult{Unsubmitted: true, Error: &errMsg}
		}
		agentID = ag.ID
		defer r.closeScheduleAgent(agentID)
		if r.runTurn != nil {
			prompt := sched.Prompt
			if ideaWorker {
				prompt = schedule.IdeaRunPrompt(prompt)
			}
			text, err := r.runTurn(ctx, agentID, prompt)
			result := schedule.RunResult{AgentID: &agentID, Output: &text}
			if err != nil {
				msg := err.Error()
				result.Error = &msg
			}
			return result
		}
		if err := r.agentMgr.SendAgentMessage(agent.WithTaskReservation(ctx), agentID, sched.Prompt, nil, nil, ""); err != nil {
			errMsg := err.Error()
			return schedule.RunResult{AgentID: &agentID, Error: &errMsg}
		}

	default:
		errMsg := fmt.Sprintf("unsupported target type: %s", sched.Target.Type)
		return schedule.RunResult{Unsubmitted: true, Error: &errMsg}
	}

	return r.waitForAgent(ctx, agentID)
}

func (r *daemonRunner) closeScheduleAgent(agentID string) {
	if err := r.agentMgr.DeleteAgent(agentID); err != nil {
		r.logger.Warn("failed to close schedule agent", "agentId", agentID, "error", err)
	}
}

func (r *daemonRunner) waitForAgent(ctx context.Context, agentID string) schedule.RunResult {
	ag := r.agentMgr.GetAgent(agentID)
	if ag == nil {
		errMsg := fmt.Sprintf("agent %s disappeared", agentID)
		return schedule.RunResult{AgentID: &agentID, Error: &errMsg}
	}

	snapshot := ag.ToSnapshot()
	if snapshot.Status != protocol.AgentRunning && snapshot.Status != protocol.AgentInitializing {
		return agentResult(agentID, snapshot)
	}

	done := make(chan struct{}, 1)
	unsubscribe := r.agentMgr.Subscribe(func(event agent.AgentEvent) {
		if event.Type != agent.EventAgentState || event.AgentID != agentID || event.Agent == nil {
			return
		}
		snap := event.Agent.ToSnapshot()
		if snap.Status == protocol.AgentRunning || snap.Status == protocol.AgentInitializing {
			return
		}
		select {
		case done <- struct{}{}:
		default:
		}
	})
	defer unsubscribe()

	ag = r.agentMgr.GetAgent(agentID)
	if ag == nil {
		errMsg := fmt.Sprintf("agent %s disappeared", agentID)
		return schedule.RunResult{AgentID: &agentID, Error: &errMsg}
	}
	snapshot = ag.ToSnapshot()
	if snapshot.Status != protocol.AgentRunning && snapshot.Status != protocol.AgentInitializing {
		return agentResult(agentID, snapshot)
	}

	select {
	case <-done:
		ag = r.agentMgr.GetAgent(agentID)
		if ag == nil {
			errMsg := fmt.Sprintf("agent %s disappeared", agentID)
			return schedule.RunResult{AgentID: &agentID, Error: &errMsg}
		}
		return agentResult(agentID, ag.ToSnapshot())
	case <-ctx.Done():
		errMsg := "schedule run timed out"
		return schedule.RunResult{AgentID: &agentID, Error: &errMsg}
	}
}

func agentResult(agentID string, snapshot protocol.AgentSnapshotPayload) schedule.RunResult {
	result := schedule.RunResult{AgentID: &agentID}

	if snapshot.Status == protocol.AgentError {
		errText := "agent ended with error"
		if snapshot.LastError != nil && *snapshot.LastError != "" {
			errText = *snapshot.LastError
		}
		result.Error = &errText
	}

	return result
}
