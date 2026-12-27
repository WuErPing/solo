package agent

import (
	"context"
	"fmt"
	"sync"
	"time"

	"github.com/google/uuid"

	"github.com/WuErPing/solo/protocol"
)

// MockAgentClient is a test-only AgentClient that creates MockAgentSessions.
type MockAgentClient struct {
	mu       sync.Mutex
	sessions []*MockAgentSession
}

func NewMockAgentClient() *MockAgentClient {
	return &MockAgentClient{}
}

func (m *MockAgentClient) Provider() string { return "mock" }

func (m *MockAgentClient) IsAvailable(_ context.Context) error { return nil }

func (m *MockAgentClient) CreateSession(_ context.Context, _ *protocol.AgentSessionConfig) (AgentSession, error) {
	s := &MockAgentSession{
		events:    make(chan AgentStreamEvent, 64),
		mode:      "default",
		model:     "mock-model",
		sessionID: uuid.NewString(),
	}
	m.mu.Lock()
	m.sessions = append(m.sessions, s)
	m.mu.Unlock()
	return s, nil
}

func (m *MockAgentClient) ResumeSession(ctx context.Context, _ *protocol.AgentPersistenceHandle) (AgentSession, error) {
	return m.CreateSession(ctx, &protocol.AgentSessionConfig{Provider: "mock"})
}

func (m *MockAgentClient) ListModels(_ context.Context, _ string) ([]protocol.AgentModelDefinition, error) {
	return []protocol.AgentModelDefinition{
		{Provider: "mock", ID: "mock-model", Label: "Mock Model", IsDefault: true},
	}, nil
}

func (m *MockAgentClient) ListModes(_ context.Context, _ string) ([]protocol.AgentMode, error) {
	return []protocol.AgentMode{
		{ID: "default", Label: "Default", Description: "Mock default mode"},
	}, nil
}

func (m *MockAgentClient) ListClientCommands(_ context.Context, _ string) ([]protocol.AgentSlashCommand, error) {
	return nil, nil
}

// MockAgentSession is a test-only AgentSession.
type MockAgentSession struct {
	mu        sync.Mutex
	events    chan AgentStreamEvent
	mode      string
	model     string
	closed    bool
	sessionID string
}

func (s *MockAgentSession) Run(_ context.Context, text string, _ []protocol.ImageAttachment, _ []protocol.AgentAttachment, messageID string) (*AgentRunResult, error) {
	if !s.emit(AgentStreamEvent{
		Event: protocol.ThreadStartedStreamEvent{
			Provider:  "mock",
			SessionID: s.sessionID,
		},
		Timestamp: time.Now(),
	}) {
		return &AgentRunResult{SessionID: s.sessionID, Canceled: true}, nil
	}

	if !s.emit(AgentStreamEvent{
		Event: protocol.TimelineStreamEvent{
			Provider: "mock",
			Item:     TimelineItem{Type: "user_message", Text: text, MessageID: messageID},
		},
		Timestamp: time.Now(),
	}) {
		return &AgentRunResult{SessionID: s.sessionID, Canceled: true}, nil
	}

	if !s.emit(AgentStreamEvent{
		Event: protocol.TimelineStreamEvent{
			Provider: "mock",
			Item:     TimelineItem{Type: "assistant_message", Text: fmt.Sprintf("Mock response to: %s", text)},
		},
		Timestamp: time.Now(),
	}) {
		return &AgentRunResult{SessionID: s.sessionID, Canceled: true}, nil
	}

	if !s.emit(AgentStreamEvent{
		Event: protocol.TurnCompletedStreamEvent{
			Provider: "mock",
		},
		Timestamp: time.Now(),
	}) {
		return &AgentRunResult{SessionID: s.sessionID, Canceled: true}, nil
	}

	return &AgentRunResult{
		SessionID: s.sessionID,
		FinalText: fmt.Sprintf("Mock response to: %s", text),
		Canceled:  false,
	}, nil
}

func (s *MockAgentSession) StartTurn(ctx context.Context, text string, images []protocol.ImageAttachment, attachments []protocol.AgentAttachment) (<-chan AgentStreamEvent, error) {
	s.mu.Lock()
	if s.closed {
		s.closed = false
		s.events = make(chan AgentStreamEvent, 64)
	}
	s.mu.Unlock()
	go func() {
		_, _ = s.Run(ctx, text, images, attachments, "")
	}()
	return s.events, nil
}

func (s *MockAgentSession) Subscribe() <-chan AgentStreamEvent {
	return s.events
}

func (s *MockAgentSession) Interrupt(_ context.Context) error { return nil }

func (s *MockAgentSession) Close() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.closed {
		s.closed = true
		close(s.events)
	}
	return nil
}

func (s *MockAgentSession) emit(event AgentStreamEvent) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return false
	}
	s.events <- event
	return true
}

func (s *MockAgentSession) RespondPermission(_ string, _ protocol.AgentPermissionResponse) error {
	return nil
}

func (s *MockAgentSession) GetRuntimeInfo(_ context.Context) (*protocol.AgentRuntimeInfo, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return &protocol.AgentRuntimeInfo{
		Provider:  "mock",
		SessionID: &s.sessionID,
		Model:     strPtr(s.model),
		ModeID:    strPtr(s.mode),
	}, nil
}

func (s *MockAgentSession) GetAvailableModes(_ context.Context) ([]protocol.AgentMode, error) {
	return []protocol.AgentMode{
		{ID: "default", Label: "Default", Description: "Mock default mode"},
	}, nil
}

func (s *MockAgentSession) GetCurrentMode(_ context.Context) (*string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return strPtr(s.mode), nil
}

func (s *MockAgentSession) SetMode(modeID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.mode = modeID
	return nil
}

func (s *MockAgentSession) SetModel(modelID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.model = modelID
	return nil
}

func (s *MockAgentSession) SetThinkingOption(_ string) error { return nil }

func (s *MockAgentSession) DescribePersistence() *protocol.AgentPersistenceHandle {
	return &protocol.AgentPersistenceHandle{
		Provider:     "mock",
		SessionID:    s.sessionID,
		NativeHandle: s.sessionID,
	}
}

func (s *MockAgentSession) GetPendingPermissions() []interface{} {
	return nil
}

func (s *MockAgentSession) ListCommands(_ context.Context) ([]protocol.AgentSlashCommand, error) {
	return nil, nil
}

func (s *MockAgentSession) StreamHistory(_ context.Context) ([]AgentStreamEvent, error) {
	return nil, nil
}
