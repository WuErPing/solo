package server

import (
	"context"
	"slices"

	"github.com/WuErPing/solo/daemon/internal/agent"
	"github.com/WuErPing/solo/daemon/internal/schedule"
	"github.com/WuErPing/solo/protocol"
)

func (s *Session) handleIdeas(m *protocol.IdeasRequest) {
	payload := protocol.IdeasResponsePayload{RequestID: m.RequestID, Ideas: []protocol.Idea{}}
	if s.scheduleStore == nil {
		payload.Error = strPtr("Ideas are unavailable on this host")
	} else if m.Action == "history" {
		var err error
		payload.History, err = s.scheduleStore.History(m.Source, m.ID, m.Before, 25)
		if err != nil {
			payload.Error = strPtr(err.Error())
		}
	} else if slices.Contains([]string{"home", "overview", "dispatch", "runNow", "retrySafe", "preflight", "workflow"}, m.Action) {
		if err := s.taskAction(m, &payload); err != nil {
			payload.Error = strPtr(err.Error())
		}
	} else if ideas, err := s.scheduleStore.Ideas.Apply(*m); err != nil {
		payload.Error = strPtr(err.Error())
	} else {
		payload.Ideas = ideas
		if m.Plan != nil {
			payload.Checks, _ = s.inspectTask(m)
		}
		// The Agent route resolves its workspace by cwd. A typed project
		// path may never have been opened in Projects on this host.
		if m.Action == "plan" && m.Plan != nil && m.Plan.AgentSession {
			for _, idea := range ideas {
				if idea.ID == m.ID && idea.Task != nil {
					if _, err := s.ensureWorkspaceForCwd(idea.Task.Plan.Cwd); err != nil {
						s.logger.Warn("could not register Idea workspace", "error", err)
					}
					break
				}
			}
		}
	}
	s.sendMessage(protocol.NewSessionMessage(&protocol.IdeasResponse{Type: "ideas/response", Payload: payload}))
}

// Read shared measurements only for enabled local agents, without refreshing
// other Usage integrations or publishing a partial snapshot to the Usage UI.
func (d *Daemon) ideaQuotas(ctx context.Context, agentSession bool) []protocol.UsageQuotaSnapshot {
	return quotaSource(d.registry)(ctx, agentSession)
}

func quotaSource(registry *agent.ProviderRegistry) schedule.QuotaSource {
	return func(ctx context.Context, agentSession bool) []protocol.UsageQuotaSnapshot {
		resolve := registry.GetScheduled
		if agentSession {
			resolve = registry.Get
		}
		result := usageQuotas.fetchProviders(ctx, func(name string) bool {
			if requested := schedule.QuotaProvider(ctx); requested != "" && requested != "auto" && requested != name {
				return false
			}
			if name != "kimi" && name != "codex" {
				return false
			}
			if !registry.Enabled(name) {
				return false
			}
			cli, err := resolve(name)
			return err == nil && cli.IsAvailable(ctx) == nil
		}, schedule.ForceQuotaRefresh(ctx))
		// A provider may have been disabled while another quota endpoint was slow.
		return slices.DeleteFunc(result.snapshots, func(snapshot protocol.UsageQuotaSnapshot) bool {
			return !registry.Enabled(snapshot.Provider)
		})
	}
}
