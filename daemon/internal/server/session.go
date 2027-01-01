package server

import (
	"context"
	"encoding/json"
	"log/slog"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gorilla/websocket"

	"github.com/WuErPing/solo/daemon/internal/agent"
	"github.com/WuErPing/solo/daemon/internal/config"
	"github.com/WuErPing/solo/daemon/internal/loop"
	daemonmetrics "github.com/WuErPing/solo/daemon/internal/metrics"
	"github.com/WuErPing/solo/daemon/internal/push"
	"github.com/WuErPing/solo/daemon/internal/schedule"
	"github.com/WuErPing/solo/daemon/internal/terminal"
	"github.com/WuErPing/solo/daemon/internal/tmuxassist"
	"github.com/WuErPing/solo/daemon/internal/workspace"
	"github.com/WuErPing/solo/protocol"
)

// PlantUMLRenderer renders one diagram to SVG. Rendering stays on the daemon
// host; the app only ships source and receives markup.
type PlantUMLRenderer interface {
	Render(ctx context.Context, source string, dark bool) (string, error)
}

// Session represents a single client WebSocket connection.
type Session struct {
	tmuxAssist      *tmuxassist.Service
	previews        previewTransfers
	center          *agentCenter
	clientID        string
	clientType      string
	conn            WSConn
	cfg             *config.Config
	logger          *slog.Logger
	agentMgr        *agent.AgentManager
	timelineStore   *agent.InMemoryTimelineStore
	registry        *agent.ProviderRegistry
	workspaceStore  *WorkspaceStore
	terminalMgr     *terminal.TerminalManager
	projectReg      *workspace.ProjectRegistry
	workspaceReg    *workspace.WorkspaceRegistry
	gitSvc          workspace.WorkspaceGitService
	scriptMgr       *workspace.ScriptManager
	scriptProxy     *workspace.ScriptProxy
	broadcast       func(protocol.WSOutboundMessage)
	tmuxWatcher     *TmuxPaneWatcher
	tmuxScans       *tmuxScans
	previousPane    paneFrames
	coalescer       *agent.StreamCoalescer
	pushTokenStore  push.TokenStore
	activityTracker ActivityTracker

	memoryBridge  MemoryBridge
	scheduleStore *schedule.Store
	homeCache     *homeCache
	homeOnce      sync.Once
	homeUntil     atomic.Int64
	loopStore     *loop.Store
	loopEngine    *loop.Engine
	plantUML      PlantUMLRenderer

	// scheduleAssist is created lazily on the first schedule/assist request;
	// per-session instance gives per-connection rate limiting.
	scheduleAssist     *schedule.Assistant
	scheduleAssistOnce sync.Once

	workspaces   map[string]*protocol.WorkspaceDescriptor
	workspacesMu sync.RWMutex

	// Terminal slot mapping for binary frame routing (slot byte <-> terminal ID)
	slotToTerminal map[byte]*terminal.TerminalProcess
	terminalToSlot map[string]byte
	slotMu         sync.Mutex

	// Guarded by slotMu together with slot assignment.
	terminalListUnsub     func()
	terminalSubscriptions map[string]*terminalSubscription
	terminalsClosed       bool

	// Worktree setup progress tracking
	setupProgress   map[string]*workspace.SetupProgressEvent // key: workspaceID
	setupProgressMu sync.RWMutex

	paneContentHashes     map[string]string // paneID → content hash for activity detection
	paneLastContentChange map[string]int64  // paneID → unix timestamp of last content change
	paneContentHashesMu   sync.RWMutex

	done             chan struct{}
	unsub            func() // unsubscribe from agent manager events
	coalescerFlushID uint64 // registration ID for coalescer flush callback
	doneOnce         sync.Once
	cleanupOnce      sync.Once

	// graceMu protects socket membership, replay and timer ownership together.
	sockets map[string]socketEntry

	// Async send queue (mirrors Node.js ws library behavior: enqueue and return)
	sendQueue *sendQueue
	writeDone chan struct{}

	handlerRegistry *messageHandlerRegistry

	// Inbound message queue decouples ReadMessage from handler execution
	inboundQueue chan inboundQueueItem

	// Grace period: when a client disconnects, the session enters a grace state
	// instead of being immediately destroyed. If the same client reconnects within
	// gracePeriod, the session is resumed via ReplaceConn.
	gracePeriod     time.Duration
	graceTimer      *time.Timer
	graceExpired    bool
	graceMu         sync.Mutex
	graceGeneration uint64
	onGraceExpire   func() // callback to WSServer to remove session from map

	// graceCriticalBuf buffers critical messages (turn_completed, agent_update, etc.)
	// and agent_stream messages that arrive during grace period so they can be
	// replayed on ReplaceConn.
	graceCriticalBuf []sendQueueItem

	// graceExtensions tracks how many times the grace timer has been extended
	// due to a running agent. Capped to prevent infinite extension.
	graceExtensions int

	// Count resumed sockets until their read loops exit.
	attachingCount atomic.Int32

	// isRelay indicates the connection is via a relay (E2EE encrypted).
	// When true, Layer 1 WebSocket ping is skipped to avoid interfering
	// with the relay's perMessageDeflate and E2EE state machine.
	isRelay bool

	// relayRTT reports the daemon↔relay control-socket round-trip time.
	// Set only for relay sessions; nil for direct/local connections.
	relayRTT func() (rttMs int64, measuredAt time.Time, ok bool)

	// requestExit lets server-control handlers (restart/shutdown) ask the
	// daemon process to exit. Nil in tests and minimal sessions.
	requestExit func(code int, reason string)
}

// SetExitRequester wires the callback used to request a daemon process exit.
func (s *Session) SetExitRequester(fn func(code int, reason string)) {
	s.requestExit = fn
}

// SetIsRelay marks this session as running through a relay.
func (s *Session) SetIsRelay(v bool) { s.isRelay = v }

// SetRelayRTTProvider sets the function used to read the current
// daemon↔relay leg RTT when building pong replies.
func (s *Session) SetRelayRTTProvider(fn func() (rttMs int64, measuredAt time.Time, ok bool)) {
	s.relayRTT = fn
}

type sendQueueItem struct {
	msgType int
	data    []byte
}

type inboundQueueItem struct {
	drained chan struct{} // optional fence for requests accepted before disconnect
	msgType int
	data    []byte
}

// NewSession creates a new session.
// Deprecated: use NewSessionWithConfig
func NewSession(clientID, clientType string, conn WSConn, cfg *config.Config, logger *slog.Logger, agentMgr *agent.AgentManager, timelineStore *agent.InMemoryTimelineStore, registry *agent.ProviderRegistry, workspaceStore *WorkspaceStore, terminalMgr *terminal.TerminalManager, projectReg *workspace.ProjectRegistry, workspaceReg *workspace.WorkspaceRegistry, gitSvc workspace.WorkspaceGitService, scriptMgr *workspace.ScriptManager, scriptProxy *workspace.ScriptProxy, broadcast func(protocol.WSOutboundMessage), scheduleStore *schedule.Store, loopStore *loop.Store) *Session {
	sess := &Session{
		clientID:              clientID,
		clientType:            clientType,
		conn:                  conn,
		cfg:                   cfg,
		logger:                logger.With("clientId", clientID),
		agentMgr:              agentMgr,
		timelineStore:         timelineStore,
		registry:              registry,
		workspaceStore:        workspaceStore,
		terminalMgr:           terminalMgr,
		projectReg:            projectReg,
		workspaceReg:          workspaceReg,
		gitSvc:                gitSvc,
		scriptMgr:             scriptMgr,
		scriptProxy:           scriptProxy,
		broadcast:             broadcast,
		workspaces:            make(map[string]*protocol.WorkspaceDescriptor),
		slotToTerminal:        make(map[byte]*terminal.TerminalProcess),
		terminalToSlot:        make(map[string]byte),
		setupProgress:         make(map[string]*workspace.SetupProgressEvent),
		paneContentHashes:     make(map[string]string),
		paneLastContentChange: make(map[string]int64),
		scheduleStore:         scheduleStore,
		loopStore:             loopStore,
		done:                  make(chan struct{}),
		gracePeriod:           time.Duration(protocol.SessionDisconnectGraceMs) * time.Millisecond,
		sendQueue:             newSendQueue(),
		writeDone:             make(chan struct{}),
		inboundQueue:          make(chan inboundQueueItem, 64),
	}

	// Load persisted workspaces
	for _, ws := range workspaceStore.GetAll() {
		sess.workspaces[ws.ID] = ws
	}

	// Create coalescer for batching timeline events.
	// 500ms window reduces duplicate "Thinking" entries when Claude splits
	// a single thinking block across multiple deltas spaced >200ms apart.
	sess.coalescer = agent.NewStreamCoalescer(500, func(p agent.FlushPayload) {
		sess.handleCoalescedFlush(p)
	})

	// Build handler registry for OCP-compliant message dispatch
	sess.handlerRegistry = newMessageHandlerRegistry()
	sess.registerHandlers()

	return sess
}

// SessionConfig aggregates all dependency parameters needed by NewSession.
// This reduces the parameter count from 16 to 3 (clientID, clientType, conn).
type SessionConfig struct {
	Config         *config.Config
	Logger         *slog.Logger
	AgentMgr       *agent.AgentManager
	TimelineStore  *agent.InMemoryTimelineStore
	Registry       *agent.ProviderRegistry
	WorkspaceStore *WorkspaceStore
	TerminalMgr    *terminal.TerminalManager
	ProjectReg     *workspace.ProjectRegistry
	WorkspaceReg   *workspace.WorkspaceRegistry
	GitSvc         workspace.WorkspaceGitService
	ScriptMgr      *workspace.ScriptManager
	ScriptProxy    *workspace.ScriptProxy
	Broadcast      func(protocol.WSOutboundMessage)
	ScheduleStore  *schedule.Store
	LoopStore      *loop.Store
	LoopEngine     *loop.Engine
	PlantUML       PlantUMLRenderer
}

// NewSessionWithConfig creates a new session using a SessionConfig.
func NewSessionWithConfig(clientID, clientType string, conn WSConn, cfg SessionConfig) *Session {
	sess := NewSession(
		clientID,
		clientType,
		conn,
		cfg.Config,
		cfg.Logger,
		cfg.AgentMgr,
		cfg.TimelineStore,
		cfg.Registry,
		cfg.WorkspaceStore,
		cfg.TerminalMgr,
		cfg.ProjectReg,
		cfg.WorkspaceReg,
		cfg.GitSvc,
		cfg.ScriptMgr,
		cfg.ScriptProxy,
		cfg.Broadcast,
		cfg.ScheduleStore,
		cfg.LoopStore,
	)
	sess.loopEngine = cfg.LoopEngine
	sess.plantUML = cfg.PlantUML
	return sess
}

// Run uses the same session processor and socket lifecycle as reconnects.
func (s *Session) Run() {
	if !s.serveSocket(s.initialSocket(), false) {
		closeWSConn(s.conn)
	}
}

func (s *Session) initialSocket() socketEntry {
	return socketEntry{id: initialSocketID, conn: s.conn, sendQueue: s.sendQueue, writeDone: s.writeDone}
}

// Wait for already accepted requests without closing a queue shared by
// other sockets. Only processLoop adds to and waits on the handler group.
func (s *Session) drainInbound() {
	drained := make(chan struct{})
	select {
	case s.inboundQueue <- inboundQueueItem{drained: drained}:
	case <-s.done:
		return
	}
	select {
	case <-drained:
	case <-s.done:
	}
}

// processLoop drains the inbound queue and dispatches each message to its own
// goroutine, mirroring the non-blocking behaviour of Solo's async event loop.
// One processor lives until session expiry, independent of socket count.
func (s *Session) processLoop() {
	var wg sync.WaitGroup
	defer wg.Wait()
	for {
		var item inboundQueueItem
		select {
		case <-s.done:
			return
		case item = <-s.inboundQueue:
		}
		if item.drained != nil {
			wg.Wait()
			close(item.drained)
			continue
		}
		wg.Add(1)
		daemonmetrics.MessagesReceivedTotal.Inc()
		go func() {
			defer wg.Done()
			defer func() {
				if r := recover(); r != nil {
					s.logger.Error("handler panic recovered", "panic", r)
				}
			}()
			switch item.msgType {
			case websocket.TextMessage:
				s.handleTextMessage(item.data)
			case websocket.BinaryMessage:
				s.handleBinaryMessage(item.data)
			}
		}()
	}
}

// pingInterval is how often the server sends WebSocket ping frames.
// Atomic so tests can override it for fast execution without races.
var pingInterval atomic.Int64

func init() { pingInterval.Store(int64(5 * time.Second)) }

// pingTimeout is the maximum time to wait for a pong response.
// If no pong is received within this time after a ping, the read deadline
// expires and ReadMessage() returns an error, triggering grace period.
const pingTimeout = 5 * time.Second

// mobilePingTimeout is the extended read deadline for mobile clients
// which may have their network suspended when backgrounded by the OS.
// iOS and Android can suspend network activity for up to ~30s; 60s gives
// ample headroom to survive a background/foreground cycle.
const mobilePingTimeout = 60 * time.Second

// effectivePingTimeout returns the appropriate ping timeout for this session's
// client type. Mobile clients get a longer timeout to survive OS-level network
// suspension when the app is backgrounded.
func (s *Session) effectivePingTimeout() time.Duration {
	if s.clientType == string(protocol.ClientMobile) {
		return mobilePingTimeout
	}
	return pingTimeout
}

func (s *Session) setupPingPong() {
	s.setupPingPongFor(s.initialSocket())
}

func (s *Session) writePump() {
	s.writePumpFor(s.initialSocket())
}

func (s *Session) handleTextMessage(data []byte) {
	var wsMsg protocol.WSInboundMessage
	if err := json.Unmarshal(data, &wsMsg); err != nil {
		s.logger.Warn("invalid JSON message", "error", err)
		return
	}

	switch wsMsg.Type {
	case "ping":
		s.sendPong()
	case "session":
		s.handleSessionMessage(wsMsg.Message)
	case "recording_state":
	default:
		s.logger.Warn("unknown WS message type", "type", wsMsg.Type)
	}
}

func (s *Session) handleBinaryMessage(data []byte) {
	frame := protocol.DecodeTerminalFrame(data)
	if frame == nil {
		s.logger.Warn("invalid binary frame")
		return
	}
	switch frame.Opcode {
	case protocol.TerminalInput:
		s.handleTerminalInputBinary(frame.Slot, frame.Payload)
	case protocol.TerminalResize:
		s.handleTerminalResizeBinary(frame.Slot, frame.Payload)
	default:
		s.logger.Debug("unhandled binary opcode", "opcode", frame.Opcode)
	}
}

func (s *Session) handleSessionMessage(raw json.RawMessage) {
	// Extract requestId/type up front so error replies (undecodable or
	// unhandled messages) stay correlated with the caller's pending request.
	requestID, reqType := extractRequestMeta(raw)
	msg, err := protocol.DecodeSessionInboundMessage(raw)
	if err != nil {
		s.logger.Warn("invalid session message", "error", err)
		s.sendRPCError(requestID, reqType, err.Error(), nil)
		return
	}

	s.handlerRegistry.Handle(s, msg, requestID)
}

// extractRequestMeta extracts requestId and type from a raw JSON message.
func extractRequestMeta(raw json.RawMessage) (requestID, msgType string) {
	var envelope struct {
		RequestID string `json:"requestId"`
		Type      string `json:"type"`
	}
	if err := json.Unmarshal(raw, &envelope); err != nil {
		return "", ""
	}
	return envelope.RequestID, envelope.Type
}

// --- Message Handlers ---

// relayRTTFreshness is the maximum age of a relay-leg RTT measurement for
// it to be included in a pong reply. The control keepalive pings every 10s,
// so 30s tolerates one missed cycle before the value is dropped.
const relayRTTFreshness = 30 * time.Second

func (s *Session) handlePing(m *protocol.PingMessage) {
	now := time.Now().UnixMilli()
	payload := protocol.PongPayload{
		RequestID:        m.RequestID,
		ServerReceivedAt: now,
		ServerSentAt:     now,
	}
	if s.isRelay && s.relayRTT != nil {
		if rttMs, measuredAt, ok := s.relayRTT(); ok && time.Since(measuredAt) <= relayRTTFreshness {
			payload.RelayRttMs = &rttMs
		}
	}
	pong := protocol.NewSessionMessage(&protocol.PongMessage{
		Type:    "pong",
		Payload: payload,
	})
	s.sendMessage(pong)
}

// --- Grace Period ---

// enterGrace transitions the session into the grace state. The session's
// agent subscriptions and terminal subscriptions are preserved. A timer is
// started; if it fires before ReplaceConn is called, the session is fully
// cleaned up.
func (s *Session) enterGrace() {
	s.graceMu.Lock()
	cleanup := s.enterGraceLocked()
	s.graceMu.Unlock()
	if cleanup {
		s.finishGrace()
	}
}

// enterGraceLocked returns true when cleanup must run outside graceMu.
func (s *Session) enterGraceLocked() bool {
	if s.graceExpired || s.graceTimer != nil || len(s.sockets) > 0 {
		return false
	}
	if s.gracePeriod <= 0 {
		s.graceExpired = true
		return true
	}
	s.armGraceLocked()
	return false
}

func (s *Session) armGraceLocked() {
	s.graceGeneration++
	generation := s.graceGeneration
	s.graceTimer = time.AfterFunc(s.gracePeriod, func() { s.expireGrace(generation) })
}

// maxGraceExtensions caps the number of grace timer extensions to prevent a
// stuck agent from keeping the session alive indefinitely. Each extension is
// one gracePeriod; 10 extensions at 90s = 15 minutes max extra time.
const maxGraceExtensions = 10

// Stop cannot retract a callback that is already waiting for graceMu.
func (s *Session) expireGrace(generation uint64) {
	s.graceMu.Lock()
	if s.graceTimer == nil || s.graceGeneration != generation || s.graceExpired {
		s.graceMu.Unlock()
		return
	}
	if s.graceExtensions < maxGraceExtensions && s.hasRunningAgentsWithProgress() {
		s.graceExtensions++
		s.armGraceLocked()
		s.graceMu.Unlock()
		return
	}
	s.graceExpired = true
	s.graceTimer = nil
	s.graceCriticalBuf = nil
	s.graceMu.Unlock()
	s.finishGrace()
}

func (s *Session) finishGrace() {
	s.closeDone()
	s.fullCleanup()
	if s.onGraceExpire != nil {
		s.onGraceExpire()
	}
}

// hasRunningAgentsWithProgress returns true if any agent is
// LifecycleRunning AND has produced stream events recently (i.e. is not
// stalled). This prevents stuck agents from keeping the session alive.
func (s *Session) hasRunningAgentsWithProgress() bool {
	if s.agentMgr == nil {
		return false
	}
	return s.agentMgr.HasRunningAgentsWithRecentProgress()
}

// fullCleanup tears down all subscriptions and state. Called either on grace
// expiry or on server shutdown.
func (s *Session) fullCleanup() {
	s.cleanupOnce.Do(func() {
		s.closeTerminalSubscriptions()
		if s.unsub != nil {
			s.unsub()
			s.unsub = nil
			// The first flusher has ID zero, which is also a valid registration.
			s.agentMgr.UnregisterCoalescerFlusher(s.coalescerFlushID)
		}
		s.cleanupActivityTracker()
	})
}

// IsInGrace reports whether the session is in the grace period — i.e. the
// client has disconnected but the session is waiting for a potential reconnect.
func (s *Session) IsInGrace() bool {
	s.graceMu.Lock()
	defer s.graceMu.Unlock()
	return s.graceTimer != nil && !s.graceExpired
}

// IsAttaching reports whether a resumed connection is still being served.
func (s *Session) IsAttaching() bool {
	return s.attachingCount.Load() > 0
}

func (s *Session) closeDone() {
	s.doneOnce.Do(func() {
		close(s.done)
	})
}

func (s *Session) closeSendQueue() {
	s.graceMu.Lock()
	defer s.graceMu.Unlock()
	s.sendQueue.Close()
}

func (s *Session) shutdownForReplacement() {
	s.graceMu.Lock()
	if s.graceTimer != nil {
		s.graceTimer.Stop()
		s.graceTimer = nil
	}
	s.graceExpired = true
	s.graceCriticalBuf = nil
	sockets := s.sockets
	s.sockets = nil
	s.graceMu.Unlock()

	s.closeDone()
	s.closeSendQueue()
	closeWSConn(s.conn)
	for _, entry := range sockets {
		entry.sendQueue.Close()
		if entry.id != initialSocketID {
			closeWSConn(entry.conn)
		}
	}
	s.fullCleanup()
}

// --- Push Notification ---

// SetPushTokenStore sets the push token store for this session.
func (s *Session) SetPushTokenStore(store push.TokenStore) {
	s.pushTokenStore = store
}

// SetActivityTracker sets the activity tracker for this session.
func (s *Session) SetActivityTracker(tracker ActivityTracker) {
	s.activityTracker = tracker
}

// cleanupActivityTracker removes this session's client from the activity tracker.
func (s *Session) cleanupActivityTracker() {
	if s.activityTracker != nil && s.clientID != "" {
		s.activityTracker.Remove(s.clientID)
	}
}

// handleRegisterPushToken handles register_push_token messages.
func (s *Session) handleRegisterPushToken(msg *protocol.RegisterPushTokenMessage) {
	if s.pushTokenStore == nil {
		s.logger.Warn("push token store not configured, ignoring registration")
		return
	}
	if msg.Token == "" {
		s.logger.Warn("empty push token received, ignoring")
		return
	}

	if msg.ShowPreview != nil {
		s.pushTokenStore.RegisterPreferences(msg.Token, *msg.ShowPreview)
	} else {
		s.pushTokenStore.Register(msg.Token)
	}
	s.logger.Info("push token registered", "tokenPrefix", msg.Token[:minInt(len(msg.Token), 8)])
}

func minInt(a, b int) int {
	if a < b {
		return a
	}
	return b
}
