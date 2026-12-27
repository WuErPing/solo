package server

import (
	"context"
	"slices"

	"github.com/WuErPing/solo/protocol"
)

func (s *Session) handleIdeas(m *protocol.IdeasRequest) {
	payload := protocol.IdeasResponsePayload{RequestID: m.RequestID, Ideas: []protocol.Idea{}}
	if s.scheduleStore == nil {
		payload.Error = strPtr("Ideas are unavailable on this host")
	} else if m.Action == "overview" {
		var templates []protocol.LoopTemplateSummary
		if s.loopStore != nil {
			templates = s.loopStore.ListTemplates()
		}
		tasks, err := s.scheduleStore.Overview(templates)
		payload.Tasks = tasks
		if err != nil {
			payload.Error = strPtr(err.Error())
		}
	} else if ideas, err := s.scheduleStore.Ideas.Apply(*m); err != nil {
		payload.Error = strPtr(err.Error())
	} else {
		payload.Ideas = ideas
	}
	s.sendMessage(protocol.NewSessionMessage(&protocol.IdeasResponse{Type: "ideas/response", Payload: payload}))
}

// Fetch fresh measurements only for enabled local agents, without refreshing
// other Usage integrations or publishing a partial snapshot to the Usage UI.
func (d *Daemon) ideaQuotas(ctx context.Context) []protocol.UsageQuotaSnapshot {
	result := usageQuotas.fetchProviders(ctx, func(name string) bool {
		if name != "kimi" && name != "codex" {
			return false
		}
		if !d.registry.Enabled(name) {
			return false
		}
		cli, err := d.registry.GetScheduled(name)
		return err == nil && cli.IsAvailable(ctx) == nil
	})
	// A provider may have been disabled while another quota endpoint was slow.
	return slices.DeleteFunc(result.snapshots, func(snapshot protocol.UsageQuotaSnapshot) bool {
		return !d.registry.Enabled(snapshot.Provider)
	})
}
