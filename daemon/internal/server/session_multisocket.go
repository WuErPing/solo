package server

import (
	"encoding/json"
	"fmt"
	"sync/atomic"
	"time"

	"github.com/gorilla/websocket"

	"github.com/WuErPing/solo/protocol"
)

const initialSocketID = "initial"

// socketEntry holds per-socket send state for the multi-socket model.
type socketEntry struct {
	id        string
	conn      WSConn
	sendQueue *sendQueue
	writeDone chan struct{}
	done      chan struct{}
}

// socketSeqGlobal generates unique socket IDs across all sessions.
var socketSeqGlobal atomic.Uint64

// The inbound processor and agent subscription belong to the session.
func (s *Session) startBackgroundLoops() {
	s.graceMu.Lock()
	defer s.graceMu.Unlock()
	s.startBackgroundLoopsLocked()
}

func (s *Session) startBackgroundLoopsLocked() {
	if s.graceExpired || s.unsub != nil {
		return
	}
	s.unsub = s.agentMgr.Subscribe(s.handleAgentEvent)
	s.coalescerFlushID = s.agentMgr.RegisterCoalescerFlusher(func(agentID string) {
		s.coalescer.FlushFor(agentID)
	})
	go s.processLoop()
}

func newSocketEntry(conn WSConn) socketEntry {
	return socketEntry{
		id:        fmt.Sprintf("sock-%d", socketSeqGlobal.Add(1)),
		conn:      conn,
		sendQueue: newSendQueue(),
		writeDone: make(chan struct{}),
	}
}

// AttachSocket supports concurrent sockets. ReplaceConn additionally
// requires an unexpired grace interval at the point of registration.
func (s *Session) AttachSocket(conn WSConn) {
	if !s.serveSocket(newSocketEntry(conn), false) {
		closeWSConn(conn)
	}
}

func (s *Session) ReplaceConn(conn WSConn) error {
	if !s.serveSocket(newSocketEntry(conn), true) {
		return fmt.Errorf("session not in grace period or grace expired")
	}
	return nil
}

// Registration, replay ownership and grace cancellation are one transition.
// No socket I/O or waiting for handlers takes place under graceMu.
func (s *Session) serveSocket(entry socketEntry, requireGrace bool) bool {
	s.graceMu.Lock()
	if s.graceExpired || (requireGrace && s.graceTimer == nil) {
		s.graceMu.Unlock()
		return false
	}
	if s.graceTimer != nil {
		s.graceTimer.Stop()
		s.graceTimer = nil
		s.graceExtensions = 0
	}
	s.startBackgroundLoopsLocked()
	if s.sockets == nil {
		s.sockets = make(map[string]socketEntry)
	}
	s.sockets[entry.id] = entry
	if entry.id != initialSocketID {
		s.attachingCount.Add(1)
	}
	// Queue the backlog before any live event can overtake it. Push never
	// waits for I/O, and a fresh state snapshot follows the buffered events.
	for _, item := range s.graceCriticalBuf {
		entry.sendQueue.Push(item)
	}
	s.graceCriticalBuf = nil
	s.graceMu.Unlock()

	s.setupPingPongFor(entry)
	go s.writePumpFor(entry)
	s.pushActiveAgentsTo(entry)
	go s.sendProviderSnapshotTo(entry.sendQueue)
	s.readLoopFor(entry)
	if entry.id == initialSocketID {
		s.drainInbound()
		s.coalescer.FlushAll()
	}

	// Enter grace as soon as the last socket goes away. A delayed write pump
	// must never put a newly attached connection back into grace.
	s.graceMu.Lock()
	delete(s.sockets, entry.id)
	if entry.id != initialSocketID {
		s.attachingCount.Add(-1)
	}
	cleanup := s.enterGraceLocked()
	s.graceMu.Unlock()
	if cleanup {
		s.finishGrace()
	}
	entry.sendQueue.Close()
	closeWSConn(entry.conn)
	if !waitForWritePump(entry.writeDone, writePumpDrainTimeout) {
		s.logger.Warn("socket write pump did not stop", "socketId", entry.id)
	}
	return true
}

// readLoopFor is the per-socket read loop. Returns when the socket errors or closes.
func (s *Session) readLoopFor(entry socketEntry) {
	for {
		msgType, data, err := entry.conn.ReadMessage()
		if err != nil {
			if websocket.IsUnexpectedCloseError(err, websocket.CloseGoingAway, websocket.CloseNormalClosure) {
				s.logger.Info("socket read error", "socketId", entry.id, "error", err)
			} else {
				s.logger.Info("socket closed", "socketId", entry.id)
			}
			return
		}

		select {
		case <-s.done:
			return
		case s.inboundQueue <- inboundQueueItem{msgType: msgType, data: data}:
		default:
			s.logger.Warn("inbound queue full, dropping message", "socketId", entry.id, "type", msgType)
		}
	}
}

// writePumpFor drains a socket entry's send queue and writes to the WebSocket.
// Runs as a goroutine; closes entry.writeDone when it exits.
func (s *Session) writePumpFor(entry socketEntry) {
	defer close(entry.writeDone)

	// Start a dedicated ping loop for this socket.
	if pc, ok := entry.conn.(PingableConn); ok && !s.isRelay {
		go s.pingLoopFor(pc, entry)
	}

	for {
		item, ok := entry.sendQueue.Pop()
		if !ok {
			return
		}
		if err := writeMessageWithDeadline(entry.conn, item.msgType, item.data); err != nil {
			s.logger.Warn("socket write error, closing", "socketId", entry.id, "error", err)
			go func() { _ = entry.conn.Close() }()
			entry.sendQueue.Drain()
			return
		}
	}
}

// pingLoopFor sends periodic WebSocket ping frames for a specific socket.
// Exits when the socket's done channel is closed (sendQueue closed by AttachSocket).
func (s *Session) pingLoopFor(pc PingableConn, entry socketEntry) {
	ticker := time.NewTicker(time.Duration(pingInterval.Load()))
	defer ticker.Stop()
	for {
		select {
		case <-ticker.C:
			deadline := time.Now().Add(time.Duration(pingInterval.Load()))
			if err := pc.WriteControl(websocket.PingMessage, nil, deadline); err != nil {
				s.logger.Warn("socket ping failed", "socketId", entry.id, "error", err)
				go func() { _ = entry.conn.Close() }()
				return
			}
		case <-entry.writeDone:
			return
		case <-s.done:
			return
		}
	}
}

// setupPingPongFor configures the pong handler and initial read deadline for a socket.
func (s *Session) setupPingPongFor(entry socketEntry) {
	pc, ok := entry.conn.(PingableConn)
	if !ok {
		return
	}
	timeout := s.effectivePingTimeout()
	// On each pong, extend deadline to allow the next full ping-pong cycle.
	pc.SetPongHandler(func(_ string) error {
		return pc.SetReadDeadline(time.Now().Add(time.Duration(pingInterval.Load()) + timeout))
	})
	// Initial deadline covers the first full ping-pong cycle.
	_ = pc.SetReadDeadline(time.Now().Add(time.Duration(pingInterval.Load()) + timeout))
}

// Push a snapshot only to the newly attached socket.
func (s *Session) pushActiveAgentsTo(entry socketEntry) {
	for _, ag := range s.agentMgr.ListAgentsWithPersisted() {
		snapshot := ag.ToSnapshot()
		msg := protocol.NewSessionMessage(&protocol.AgentUpdateMessage{
			Type: "agent_update",
			Payload: protocol.AgentUpdatePayload{
				Kind:    "upsert",
				Agent:   &snapshot,
				Project: s.projectPlacementForAgent(ag),
			},
		})
		data, err := json.Marshal(msg)
		if err != nil {
			continue
		}
		entry.sendQueue.Push(sendQueueItem{msgType: websocket.TextMessage, data: data})
	}
}

// Capture the original queue before model discovery. Push ignores a closed
// queue, so a late response never reaches a replacement connection.
func (s *Session) sendProviderSnapshotTo(queue *sendQueue) {
	entries := s.registry.ToProviderSnapshotEntries()
	msg := protocol.NewSessionMessage(&protocol.ProvidersSnapshotUpdate{
		Type: "providers_snapshot_update",
		Payload: protocol.ProvidersSnapshotPayload{
			Entries:     entries,
			GeneratedAt: time.Now().UTC().Format(time.RFC3339Nano),
		},
	})
	data, err := json.Marshal(msg)
	if err != nil {
		return
	}
	queue.Push(sendQueueItem{msgType: websocket.TextMessage, data: data})
}
