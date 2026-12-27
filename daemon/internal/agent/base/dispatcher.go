package base

import (
	"fmt"
	"log/slog"
	"sync"
	"sync/atomic"
	"time"

	"github.com/WuErPing/solo/protocol"
)

// CriticalEvent is implemented by events that must never be dropped.
// Implementations should return true for terminal/lifecycle events.
type CriticalEvent interface {
	IsCriticalEvent() bool
}

// SemiCriticalEvent is implemented by events that should survive transient
// backpressure (e.g., reasoning/thinking timeline events). Unlike critical
// events which block for up to 5s, semi-critical events use a short 100ms
// timeout — long enough to survive momentary channel fullness, short enough
// to not block the dispatcher under sustained load.
type SemiCriticalEvent interface {
	IsSemiCriticalEvent() bool
}

const criticalSendTimeout = 5 * time.Second
const semiCriticalSendTimeout = 100 * time.Millisecond

// EventDispatcher abstracts event distribution mechanisms.
type EventDispatcher interface {
	// Emit sends an event to all subscribers.
	Emit(evt interface{})
	// Close shuts down the dispatcher.
	Close()
}

// Each destination owns its send/close boundary. Closing done wakes a
// blocked send before close waits for the read lock. An old subscriber
// snapshot can only observe the closed signal, never send to a closed ch.
type eventChannel struct {
	mu   sync.RWMutex
	ch   chan interface{}
	done chan struct{}
}

func newEventChannel(capacity int) *eventChannel {
	return &eventChannel{ch: make(chan interface{}, capacity), done: make(chan struct{})}
}

// Only the dispatcher that owns this channel may close it, under d.mu.
func (c *eventChannel) close() {
	close(c.done)
	c.mu.Lock()
	close(c.ch)
	c.mu.Unlock()
}

// send returns false only on backpressure. Shutdown is intentional.
func (c *eventChannel) send(evt interface{}, timeout time.Duration) bool {
	c.mu.RLock()
	defer c.mu.RUnlock()
	select {
	case <-c.done:
		return true
	default:
	}
	select {
	case c.ch <- evt:
		return true
	default:
	}
	if timeout <= 0 {
		return false
	}
	select {
	case c.ch <- evt:
		return true
	case <-c.done:
		return true
	case <-time.After(timeout):
		return false
	}
}

// ChannelDispatcher uses one main channel and optional independent subscribers.
type ChannelDispatcher struct {
	main            *eventChannel
	subscribers     map[<-chan interface{}]*eventChannel
	mu              sync.RWMutex
	logger          *slog.Logger
	closed          bool
	hasMainConsumer atomic.Bool
}

func NewChannelDispatcher(logger *slog.Logger) *ChannelDispatcher {
	return &ChannelDispatcher{
		main:        newEventChannel(256),
		subscribers: make(map[<-chan interface{}]*eventChannel),
		logger:      logger,
	}
}

func (d *ChannelDispatcher) Subscribe() <-chan interface{} {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.closed {
		ch := make(chan interface{})
		close(ch)
		return ch
	}
	sub := newEventChannel(2560)
	d.subscribers[sub.ch] = sub
	return sub.ch
}

func (d *ChannelDispatcher) Unsubscribe(ch <-chan interface{}) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if sub := d.subscribers[ch]; sub != nil {
		delete(d.subscribers, ch)
		sub.close()
	}
}

// Snapshot destinations under the registry lock, release it before any
// potentially blocking send. A slow subscriber cannot delay shutdown.
func (d *ChannelDispatcher) Emit(evt interface{}) {
	d.mu.RLock()
	if d.closed {
		d.mu.RUnlock()
		return
	}
	subs := make([]*eventChannel, 0, len(d.subscribers))
	for _, sub := range d.subscribers {
		subs = append(subs, sub)
	}
	d.mu.RUnlock()

	// OpenCode uses Subscribe only. Never wait for a nonexistent main reader.
	if d.hasMainConsumer.Load() {
		d.deliver(d.main, evt, criticalSendTimeout)
	}
	for _, sub := range subs {
		d.deliver(sub, evt, 500*time.Millisecond)
	}
}

func (d *ChannelDispatcher) deliver(dest *eventChannel, evt interface{}, criticalTimeout time.Duration) {
	switch evt.(type) {
	case CriticalEvent:
		if !dest.send(evt, criticalTimeout) {
			d.logger.Error("event channel full, CRITICAL event timed out")
		}
	case SemiCriticalEvent:
		if !dest.send(evt, semiCriticalSendTimeout) {
			d.logger.Warn("event channel full, semi-critical event timed out")
		}
	default:
		if !dest.send(evt, 0) {
			d.logger.Warn("event channel full, dropping event")
		}
	}
}

func (d *ChannelDispatcher) Close() {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.closed {
		return
	}
	d.closed = true
	d.main.close()
	for _, sub := range d.subscribers {
		sub.close()
	}
	clear(d.subscribers)
}

func (d *ChannelDispatcher) Events() <-chan interface{} {
	d.hasMainConsumer.Store(true)
	return d.main.ch
}

// CallbackDispatcher uses callback functions (OpenCode style).
type CallbackDispatcher struct {
	subscribers map[uint64]func(interface{})
	nextSubID   uint64
	mu          sync.RWMutex
	logger      *slog.Logger
	closed      bool
}

// NewCallbackDispatcher creates a new callback-based dispatcher.
func NewCallbackDispatcher(logger *slog.Logger) *CallbackDispatcher {
	return &CallbackDispatcher{
		subscribers: make(map[uint64]func(interface{})),
		logger:      logger,
	}
}

// Subscribe registers a callback and returns an unsubscribe function.
func (d *CallbackDispatcher) Subscribe(cb func(interface{})) func() {
	d.mu.Lock()
	id := d.nextSubID
	d.nextSubID++
	d.subscribers[id] = cb
	d.mu.Unlock()

	return func() {
		d.mu.Lock()
		delete(d.subscribers, id)
		d.mu.Unlock()
	}
}

// Emit sends an event to all registered callbacks.
func (d *CallbackDispatcher) Emit(evt interface{}) {
	d.mu.RLock()
	if d.closed {
		d.mu.RUnlock()
		return
	}

	// Copy subscribers to avoid holding lock during callbacks
	subs := make([]func(interface{}), 0, len(d.subscribers))
	for _, cb := range d.subscribers {
		subs = append(subs, cb)
	}
	d.mu.RUnlock()

	for _, cb := range subs {
		cb(evt)
	}
}

// Close shuts down the dispatcher.
func (d *CallbackDispatcher) Close() {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.closed = true
	d.subscribers = make(map[uint64]func(interface{}))
}

// --- Permission Manager ---

// PermissionManager tracks pending permission requests.
type PermissionManager struct {
	pending map[string]chan protocol.AgentPermissionResponse
	timers  map[string]*time.Timer
	mu      sync.Mutex
}

// NewPermissionManager creates a new permission manager.
func NewPermissionManager() *PermissionManager {
	return &PermissionManager{
		pending: make(map[string]chan protocol.AgentPermissionResponse),
		timers:  make(map[string]*time.Timer),
	}
}

// Register registers a new pending permission request.
func (pm *PermissionManager) Register(requestID string) <-chan protocol.AgentPermissionResponse {
	pm.mu.Lock()
	defer pm.mu.Unlock()

	ch := make(chan protocol.AgentPermissionResponse, 1)
	pm.pending[requestID] = ch
	return ch
}

// RegisterWithTimeout registers a pending permission request with an automatic
// timeout. If no response is received within the timeout, the request is
// auto-rejected with "deny" and the optional onTimeout callback is invoked.
func (pm *PermissionManager) RegisterWithTimeout(requestID string, timeout time.Duration, onTimeout func()) <-chan protocol.AgentPermissionResponse {
	pm.mu.Lock()
	defer pm.mu.Unlock()

	ch := make(chan protocol.AgentPermissionResponse, 1)
	pm.pending[requestID] = ch

	pm.timers[requestID] = time.AfterFunc(timeout, func() {
		pm.mu.Lock()
		defer pm.mu.Unlock()

		// Only auto-reject if the request is still pending.
		if _, ok := pm.pending[requestID]; !ok {
			return
		}

		ch <- protocol.AgentPermissionResponse{Behavior: "deny"}
		delete(pm.pending, requestID)
		delete(pm.timers, requestID)

		if onTimeout != nil {
			onTimeout()
		}
	})

	return ch
}

// Respond responds to a pending permission request.
func (pm *PermissionManager) Respond(requestID string, response protocol.AgentPermissionResponse) error {
	pm.mu.Lock()
	defer pm.mu.Unlock()

	ch, ok := pm.pending[requestID]
	if !ok {
		return fmt.Errorf("no pending permission for request %s", requestID)
	}

	// Stop the timeout timer if one exists.
	if t, ok := pm.timers[requestID]; ok {
		t.Stop()
		delete(pm.timers, requestID)
	}

	ch <- response
	delete(pm.pending, requestID)
	return nil
}

// GetPending returns all pending permission request IDs.
func (pm *PermissionManager) GetPending() []interface{} {
	pm.mu.Lock()
	defer pm.mu.Unlock()

	result := make([]interface{}, 0, len(pm.pending))
	for reqID := range pm.pending {
		result = append(result, map[string]interface{}{
			"requestId": reqID,
		})
	}
	return result
}

// RejectAll rejects all pending permissions with "deny".
func (pm *PermissionManager) RejectAll() {
	pm.mu.Lock()
	defer pm.mu.Unlock()

	for reqID, ch := range pm.pending {
		ch <- protocol.AgentPermissionResponse{Behavior: "deny"}
		delete(pm.pending, reqID)
	}
	for _, t := range pm.timers {
		t.Stop()
	}
	pm.timers = make(map[string]*time.Timer)
}

// Close closes all pending permission channels.
func (pm *PermissionManager) Close() {
	pm.mu.Lock()
	defer pm.mu.Unlock()

	for _, ch := range pm.pending {
		close(ch)
	}
	for _, t := range pm.timers {
		t.Stop()
	}
	pm.pending = make(map[string]chan protocol.AgentPermissionResponse)
	pm.timers = make(map[string]*time.Timer)
}
