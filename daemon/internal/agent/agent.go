// Package agent provides the agent provider abstractions and lifecycle management for Solo.
package agent

import (
	"context"
	"errors"
	"strings"
	"sync"
	"time"

	"github.com/WuErPing/solo/daemon/internal/agent/base"
	"github.com/WuErPing/solo/protocol"
)

// AttentionState tracks whether an agent requires user attention.
type AttentionState struct {
	Requires  bool
	Reason    string // "finished" | "error" | "permission"
	Timestamp time.Time
}

// ManagedAgent is the in-memory representation of a live agent.
type ManagedAgent struct {
	mu sync.RWMutex

	ID           string
	Provider     string
	Cwd          string
	Capabilities protocol.AgentCapabilityFlags
	Config       *protocol.AgentSessionConfig
	RuntimeInfo  *protocol.AgentRuntimeInfo
	CreatedAt    time.Time
	UpdatedAt    time.Time

	Lifecycle         protocol.AgentStatus
	CurrentModeID     *string
	AvailableModes    []protocol.AgentMode
	Features          []protocol.AgentFeature
	Persistence       *protocol.AgentPersistenceHandle
	LastUserMessageAt *time.Time
	LastUsage         *protocol.AgentUsage
	LastError         *string
	LastFinalText     string
	Attention         AttentionState
	Internal          bool
	Labels            map[string]string
	ArchivedAt        *string

	// Session is the active agent session (nil when closed)
	Session AgentSession

	// historyPrimed is true once StreamHistory has been called for this agent.
	// Prevents re-fetching history on every timeline request.
	historyPrimed bool

	// turnSeq is incremented on every turn start. A delayed crash-recovery
	// retry compares against the captured seq so it never fires after a newer
	// turn has begun.
	turnSeq          uint64
	taskReservation  bool
	settingsRevision uint64             // guarded by mu, invalidates stale metadata reads
	runDone          chan struct{}      // closed when the provider has released its turn guard
	snapshotMu       sync.Mutex         // serialize snapshot capture and persistence
	submitMu         sync.Mutex         // serialize admission and turn finalization
	interrupted      bool               // guarded by submitMu
	cancelRun        context.CancelFunc // published before launching Run, guarded by submitMu

	// crashRetryUsed is true once the single automatic crash-recovery retry
	// has been consumed for the current turn generation. Reset when a new
	// user-initiated (non-recovery) turn starts.
	crashRetryUsed bool

	pendingPermissions map[string]pendingApproval

	// Subscribers for this agent's events
	subscribers map[uint64]AgentEventFunc
	nextSubID   uint64
}

// NewManagedAgent creates a new ManagedAgent in initializing state.
func NewManagedAgent(id string, provider string, cwd string, config *protocol.AgentSessionConfig, labels map[string]string) *ManagedAgent {
	now := time.Now()
	if labels == nil {
		labels = make(map[string]string)
	}
	return &ManagedAgent{
		ID:                 id,
		Provider:           provider,
		Cwd:                cwd,
		Config:             config,
		CreatedAt:          now,
		UpdatedAt:          now,
		Lifecycle:          protocol.AgentInitializing,
		Labels:             labels,
		pendingPermissions: make(map[string]pendingApproval),
		subscribers:        make(map[uint64]AgentEventFunc),
	}
}

type pendingApproval struct {
	request protocol.PermissionRequest
	claimed bool
}

// AddPermission records an actionable request before publishing its stream event.
func (a *ManagedAgent) AddPermission(req protocol.PermissionRequest) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.pendingPermissions == nil {
		a.pendingPermissions = make(map[string]pendingApproval)
	}
	if _, ok := a.pendingPermissions[req.ID]; !ok {
		a.pendingPermissions[req.ID] = pendingApproval{request: req}
	}
	a.Attention = AttentionState{Requires: true, Reason: "permission", Timestamp: time.Now()}
}

// ClaimPermission serializes responses from competing clients without holding
// the agent lock while the provider is contacted.
func (a *ManagedAgent) ClaimPermission(id string) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	p, ok := a.pendingPermissions[id]
	if !ok || p.claimed {
		return false
	}
	p.claimed = true
	a.pendingPermissions[id] = p
	return true
}

func (a *ManagedAgent) ReleasePermission(id string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if p, ok := a.pendingPermissions[id]; ok {
		p.claimed = false
		a.pendingPermissions[id] = p
	}
}

func (a *ManagedAgent) resolvePermission(id string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	delete(a.pendingPermissions, id)
	a.clearPermissionAttentionLocked()
}

func (a *ManagedAgent) clearPermissionAttentionLocked() {
	if len(a.pendingPermissions) == 0 && a.Attention.Reason == "permission" {
		a.Attention = AttentionState{}
	}
}

// SetLifecycle transitions the agent to a new lifecycle state.
func (a *ManagedAgent) SetLifecycle(lifecycle protocol.AgentStatus) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.Lifecycle = lifecycle
	if lifecycle == protocol.AgentIdle || lifecycle == protocol.AgentError {
		clear(a.pendingPermissions)
		a.clearPermissionAttentionLocked()
	}
	a.UpdatedAt = time.Now()
}

// SetAttention sets the attention state.
func (a *ManagedAgent) SetAttention(requires bool, reason string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.Attention = AttentionState{
		Requires:  requires,
		Reason:    reason,
		Timestamp: time.Now(),
	}
}

// ClearAttention clears the unread attention marker.
func (a *ManagedAgent) ClearAttention() bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	if !a.Attention.Requires {
		return false
	}
	a.Attention = AttentionState{}
	a.UpdatedAt = time.Now()
	return true
}

// ClearAttentionUnlessPermission clears stale attention while preserving active permission prompts.
func (a *ManagedAgent) ClearAttentionUnlessPermission() bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	if !a.Attention.Requires || a.Attention.Reason == "permission" {
		return false
	}
	a.Attention = AttentionState{}
	a.UpdatedAt = time.Now()
	return true
}

// Some providers publish a terminal event before releasing the previous
// process and turn guard. The caller holds submitMu through admission.
func (a *ManagedAgent) waitForPreviousTurn(ctx context.Context) error {
	if a.runDone == nil {
		return nil
	}
	select {
	case <-a.runDone:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	case <-time.After(2 * time.Second):
		return errors.New("previous agent turn is still closing")
	}
}

// stopTurn is called under submitMu. Interrupt alone cannot stop a goroutine
// that has been admitted but has not installed its provider cancel function.
func (a *ManagedAgent) stopTurn() {
	a.interrupted = true
	if a.cancelRun != nil {
		a.cancelRun()
		a.cancelRun = nil
	}
}

// TouchUpdatedAt updates the UpdatedAt timestamp.
func (a *ManagedAgent) TouchUpdatedAt() {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.UpdatedAt = time.Now()
}

// SetError sets the last error and transitions to error state.
func (a *ManagedAgent) SetError(err string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.LastError = &err
	a.Lifecycle = protocol.AgentError
	clear(a.pendingPermissions)
	a.clearPermissionAttentionLocked()
	a.UpdatedAt = time.Now()
}

// ClearError clears the last error.
func (a *ManagedAgent) ClearError() {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.LastError = nil
}

// SetFinalText stores the final text output from the most recent completed turn.
func (a *ManagedAgent) SetFinalText(text string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.LastFinalText = text
}

// GetFinalText returns the final text output from the most recent completed turn.
func (a *ManagedAgent) GetFinalText() string {
	a.mu.RLock()
	defer a.mu.RUnlock()
	return a.LastFinalText
}

// ToSnapshot projects the ManagedAgent into an AgentSnapshotPayload for the wire protocol.
func (a *ManagedAgent) ToSnapshot() protocol.AgentSnapshotPayload {
	a.mu.RLock()
	defer a.mu.RUnlock()

	var lastUserMessageAt *string
	if a.LastUserMessageAt != nil {
		s := a.LastUserMessageAt.UTC().Format(time.RFC3339)
		lastUserMessageAt = &s
	}

	var attentionReason *string
	var attentionTimestamp *string
	if a.Attention.Requires {
		reason := a.Attention.Reason
		attentionReason = &reason
		ts := a.Attention.Timestamp.UTC().Format(time.RFC3339)
		attentionTimestamp = &ts
	}

	// Pending permissions as generic slice
	pendingPerms := make([]interface{}, 0, len(a.pendingPermissions))
	for _, p := range a.pendingPermissions {
		pendingPerms = append(pendingPerms, p.request)
	}
	availableModes := a.AvailableModes
	if availableModes == nil {
		availableModes = []protocol.AgentMode{}
	}
	features := a.Features
	if features == nil {
		features = []protocol.AgentFeature{}
	}
	labels := a.Labels
	if labels == nil {
		labels = map[string]string{}
	}

	var thinkingOptionID *string
	var effectiveThinkingOptionID *string
	if a.RuntimeInfo != nil {
		thinkingOptionID = a.RuntimeInfo.ThinkingOptionID
	}
	if a.Config != nil {
		effectiveThinkingOptionID = a.Config.ThinkingOptionID
	}

	return protocol.AgentSnapshotPayload{
		ID:                        a.ID,
		Provider:                  a.Provider,
		Cwd:                       a.Cwd,
		Model:                     a.model(),
		Features:                  features,
		ThinkingOptionID:          thinkingOptionID,
		EffectiveThinkingOptionID: effectiveThinkingOptionID,
		CreatedAt:                 a.CreatedAt.UTC().Format(time.RFC3339),
		UpdatedAt:                 a.UpdatedAt.UTC().Format(time.RFC3339Nano),
		LastUserMessageAt:         lastUserMessageAt,
		Status:                    protocol.AgentLifecycleStatus(a.Lifecycle),
		Capabilities:              a.Capabilities,
		CurrentModeID:             a.CurrentModeID,
		AvailableModes:            availableModes,
		PendingPermissions:        pendingPerms,
		Persistence:               a.Persistence,
		RuntimeInfo:               a.RuntimeInfo,
		LastUsage:                 a.LastUsage,
		LastError:                 a.LastError,
		Title:                     a.title(),
		Labels:                    labels,
		RequiresAttention:         a.Attention.Requires,
		AttentionReason:           attentionReason,
		AttentionTimestamp:        attentionTimestamp,
		ArchivedAt:                a.ArchivedAt,
		ProviderUnavailable:       false,
	}
}

func (a *ManagedAgent) model() *string {
	if a.RuntimeInfo != nil && a.RuntimeInfo.Model != nil {
		return a.RuntimeInfo.Model
	}
	if a.Config != nil {
		return a.Config.Model
	}
	return nil
}

func (a *ManagedAgent) title() *string {
	if a.Config != nil && a.Config.Title != nil {
		return a.Config.Title
	}
	return nil
}

// --- Agent Event Types ---

// AgentEventType distinguishes between state changes and stream events.
type AgentEventType int

const (
	EventAgentState  AgentEventType = iota // agent state changed
	EventAgentStream                       // agent stream event
)

// AgentEvent is an event emitted by the AgentManager.
type AgentEvent struct {
	Type    AgentEventType
	AgentID string
	Agent   *ManagedAgent     // set for EventAgentState
	Stream  *AgentStreamEvent // set for EventAgentStream
	Seq     *int
	Epoch   *string
}

// AgentStreamEvent wraps a protocol stream event with metadata.
//
// It is an alias of base.AgentStreamEvent: the type lives in the base package
// so that base.EventPump can emit envelope-wrapped typed terminal events
// (turn_canceled/turn_failed) without an import cycle. Being the identical
// type, pump-emitted events pass the agent.AgentStreamEvent type assertions
// in provider sessions and are recognized by IsCriticalEvent and
// applyTerminalStreamState.
type AgentStreamEvent = base.AgentStreamEvent

// AgentEventFunc is a callback for agent events.
type AgentEventFunc func(AgentEvent)

// Subscribe registers a callback for agent events.
// Returns an unsubscribe function.
func (a *ManagedAgent) Subscribe(fn AgentEventFunc) func() {
	a.mu.Lock()
	defer a.mu.Unlock()
	id := a.nextSubID
	a.nextSubID++
	a.subscribers[id] = fn
	return func() {
		a.mu.Lock()
		defer a.mu.Unlock()
		delete(a.subscribers, id)
	}
}

// Emit sends an event to all per-agent subscribers synchronously.
func (a *ManagedAgent) Emit(event AgentEvent) {
	a.mu.RLock()
	subs := make(map[uint64]AgentEventFunc, len(a.subscribers))
	for k, v := range a.subscribers {
		subs[k] = v
	}
	a.mu.RUnlock()

	for _, fn := range subs {
		fn(event)
	}
}

// IsBusy returns true if the agent is in initializing or running state.
func (a *ManagedAgent) IsBusy() bool {
	a.mu.RLock()
	defer a.mu.RUnlock()
	return a.Lifecycle == protocol.AgentInitializing || a.Lifecycle == protocol.AgentRunning
}

// GetLifecycle returns the current lifecycle state under the read lock.
func (a *ManagedAgent) GetLifecycle() protocol.AgentStatus {
	a.mu.RLock()
	defer a.mu.RUnlock()
	return a.Lifecycle
}

// GetSession returns the current session under the read lock.
func (a *ManagedAgent) GetSession() AgentSession {
	a.mu.RLock()
	defer a.mu.RUnlock()
	return a.Session
}

// SetSession replaces the session under the write lock.
func (a *ManagedAgent) SetSession(s AgentSession) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.Session = s
}

// tryStartTurn atomically transitions the agent from a non-running state to
// running and returns the new turn sequence. It returns false if a turn is
// already in progress. Recovery turns (isRecovery) inherit the exhausted
// crash-retry budget so at most one automatic retry happens per crash chain.
func (a *ManagedAgent) tryStartTurn(isRecovery, reserved bool) (uint64, bool) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.Lifecycle == protocol.AgentRunning {
		return a.turnSeq, false
	}
	a.Lifecycle = protocol.AgentRunning
	a.turnSeq++
	a.taskReservation = reserved
	a.LastError = nil
	a.LastFinalText = ""
	now := time.Now()
	a.LastUserMessageAt = &now
	if !isRecovery {
		a.crashRetryUsed = false
	}
	a.UpdatedAt = time.Now()
	return a.turnSeq, true
}

// HasTaskReservation distinguishes scheduler-owned turns from subsequent
// interactive messages in the same session. Both may share a provider PID.
func (a *ManagedAgent) HasTaskReservation() bool {
	a.mu.RLock()
	defer a.mu.RUnlock()
	return a.Lifecycle == protocol.AgentRunning && a.taskReservation
}

func (a *ManagedAgent) ownsTurn(seq uint64) bool {
	a.mu.RLock()
	defer a.mu.RUnlock()
	return seq == a.turnSeq && a.Lifecycle != protocol.AgentClosed
}

func (a *ManagedAgent) staleEvent(event AgentStreamEvent) bool {
	a.mu.RLock()
	defer a.mu.RUnlock()
	return a.turnSeq > 0 && (a.Lifecycle == protocol.AgentClosed || (a.LastUserMessageAt != nil && !event.Timestamp.IsZero() && event.Timestamp.Before(*a.LastUserMessageAt)))
}

// claimCrashRetry returns true at most once per turn generation, granting the
// caller the single automatic crash-recovery retry.
func (a *ManagedAgent) claimCrashRetry() bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.crashRetryUsed {
		return false
	}
	a.crashRetryUsed = true
	return true
}

// readyForCrashRetry reports whether a delayed crash-recovery retry for turn
// seq may proceed: the agent must still be in the error state left by the
// crash, no newer turn may have started, and the session must still be alive.
func (a *ManagedAgent) readyForCrashRetry(seq uint64) bool {
	a.mu.RLock()
	defer a.mu.RUnlock()
	return a.Lifecycle == protocol.AgentError && a.turnSeq == seq && a.Session != nil
}

// IsActive returns true if the agent has an active session.
func (a *ManagedAgent) IsActive() bool {
	return a.GetSession() != nil
}

// ShortID returns the first 8 chars of the agent ID for display.
func (a *ManagedAgent) ShortID() string {
	if len(a.ID) > 8 {
		return a.ID[:8]
	}
	return a.ID
}

// DisplayTitle returns a human-readable title for the agent.
func (a *ManagedAgent) DisplayTitle() string {
	if t := a.title(); t != nil && *t != "" {
		return *t
	}
	// Fallback: use cwd basename + provider
	parts := strings.Split(a.Cwd, "/")
	if len(parts) > 0 {
		return parts[len(parts)-1]
	}
	return a.Provider
}
