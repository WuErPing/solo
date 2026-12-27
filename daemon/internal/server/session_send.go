package server

import (
	"encoding/json"

	"github.com/gorilla/websocket"

	daemonmetrics "github.com/WuErPing/solo/daemon/internal/metrics"
	"github.com/WuErPing/solo/protocol"
)

// --- Send helpers ---

func (s *Session) sendPong() {
	s.sendMessage(protocol.NewPongMessage())
}

// isCriticalMessage returns true for messages that must never be dropped:
// - agent_update (lifecycle state changes like idle/error after turn completes)
// - agent_stream with terminal events (turn_completed, turn_failed, turn_canceled)
func isCriticalMessage(msg protocol.WSOutboundMessage) bool {
	if msg.Type != "session" {
		return false
	}
	sessionMsg, ok := msg.Message.(protocol.SessionOutboundMessage)
	if !ok {
		return false
	}
	switch sessionMsg.MsgType() {
	case "agent_update":
		return true
	case "agent_stream":
		if m, ok := sessionMsg.(*protocol.AgentStreamMessage); ok {
			switch m.Payload.Event.(type) {
			case protocol.TurnCompletedStreamEvent,
				protocol.TurnFailedStreamEvent,
				protocol.TurnCanceledStreamEvent:
				return true
			}
		}
	}
	return false
}

// isAgentStreamMessage returns true for agent_stream messages that should be
// buffered during grace period (e.g., timeline events with assistant text or
// tool call results). This ensures the client sees the complete turn output
// even when it reconnects mid-turn.
func isAgentStreamMessage(msg protocol.WSOutboundMessage) bool {
	if msg.Type != "session" {
		return false
	}
	sessionMsg, ok := msg.Message.(protocol.SessionOutboundMessage)
	if !ok {
		return false
	}
	return sessionMsg.MsgType() == "agent_stream"
}

func (s *Session) sendMessage(msg protocol.WSOutboundMessage) {
	daemonmetrics.MessagesSentTotal.Inc()
	data, err := json.Marshal(msg)
	if err != nil {
		s.logger.Error("cannot marshal message", "error", err)
		return
	}
	item := sendQueueItem{msgType: websocket.TextMessage, data: data}
	critical := isCriticalMessage(msg)

	s.enqueue(item, critical || isAgentStreamMessage(msg))
}

func (s *Session) sendRPCError(requestID, requestType, errMsg string, code *string) {
	s.sendMessage(protocol.NewSessionMessage(&protocol.RPCErrorMessage{
		Type: "rpc_error",
		Payload: protocol.RPCErrorPayload{
			RequestID:   requestID,
			RequestType: &requestType,
			Error:       errMsg,
			Code:        code,
		},
	}))
}

func (s *Session) SendBinaryFrame(frame protocol.TerminalStreamFrame) {
	daemonmetrics.MessagesSentTotal.Inc()
	data := protocol.EncodeTerminalFrame(frame)
	item := sendQueueItem{msgType: websocket.BinaryMessage, data: data}

	s.enqueue(item, false)
}

// Serialize queue selection and replay buffering with the grace transition.
// Push is non-blocking and reports a concurrent queue close.
func (s *Session) enqueue(item sendQueueItem, replay bool) {
	s.graceMu.Lock()
	defer s.graceMu.Unlock()
	if s.graceExpired {
		return
	}
	if len(s.sockets) > 0 {
		for _, entry := range s.sockets {
			entry.sendQueue.Push(item)
		}
		return
	}
	if s.graceTimer == nil && s.sendQueue != nil && s.sendQueue.Push(item) {
		return
	}
	if replay {
		s.graceCriticalBuf = append(s.graceCriticalBuf, item)
	}
}
