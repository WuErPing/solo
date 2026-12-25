package server

import (
	"github.com/WuErPing/solo/daemon/internal/agent"
	"github.com/WuErPing/solo/daemon/internal/push"
	"github.com/WuErPing/solo/protocol"
	"time"
)

func attentionPayload(store *agent.InMemoryTimelineStore, serverID, agentID string, e protocol.AttentionRequiredStreamEvent) push.NotificationPayload {
	var preview string
	if store != nil && e.Reason == "finished" {
		if message := store.GetLastAssistantMessage(agentID); message != nil {
			preview = *message
		}
	}
	notification := push.BuildAttentionNotificationWithServerID(agentID, e.Reason, preview, serverID)
	data, _ := e.Notification["data"].(map[string]interface{})
	notification.Data.RequestID, _ = data["requestId"].(string)
	return notification
}

// Subscribe once per daemon. A disconnected phone still needs pushes, and
// multiple open WebSocket sessions must not duplicate them.
func (s *WSServer) handlePushEvent(evt agent.AgentEvent) {
	if evt.Stream == nil || s.activityTracker == nil || s.pusher == nil || s.pushTokenStore == nil {
		return
	}
	e, ok := evt.Stream.Event.(protocol.AttentionRequiredStreamEvent)
	if !ok || !ComputeNotificationPlan(s.activityTracker.GetAllStates(), evt.AgentID, e.Reason, time.Now().UnixMilli()).ShouldPush {
		return
	}
	tokens := s.pushTokenStore.GetAll()
	if len(tokens) == 0 {
		return
	}
	payload := attentionPayload(s.timelineStore, s.cfg.ServerID, evt.AgentID, e)
	go func() {
		if err := s.pusher.Send(tokens, payload); err != nil {
			s.logger.Error("failed to send push notification", "error", err, "agentId", evt.AgentID)
		}
	}()
}
