// Package kimi supports Wire chat sessions and Kimi Code ACP scheduled tasks.
package kimi

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/BurntSushi/toml"

	"github.com/WuErPing/solo/daemon/internal/agent"
	"github.com/WuErPing/solo/daemon/internal/agent/base"
	"github.com/WuErPing/solo/daemon/internal/agent/providers/streamevents"
	"github.com/WuErPing/solo/protocol"
)

// processManager abstracts process lifecycle for testability.
type processManager interface {
	Start(ctx context.Context, args []string, cwd string, env []string) (io.ReadCloser, io.ReadCloser, io.WriteCloser, *exec.Cmd, error)
	Stop(cmd *exec.Cmd, timeout time.Duration) error
	Interrupt(cmd *exec.Cmd) error
	Kill(cmd *exec.Cmd) error
	DrainStderr(stderr io.ReadCloser)
	WaitForExit(cmd *exec.Cmd) (int, error)
}

const kimiProviderName = "kimi"

// Client implements AgentClient for the Kimi Code CLI Wire mode.
type Client struct {
	binaryPath string
	logger     *slog.Logger
}

// NewClient creates a new Kimi agent client.
func NewClient(binaryPath string, logger *slog.Logger) *Client {
	if binaryPath == "" {
		if p, err := base.FindBinary("kimi-cli", "KIMI_PATH", []string{
			"$HOME/.local/bin/kimi-cli",
			"/usr/local/bin/kimi-cli",
			"/opt/homebrew/bin/kimi-cli",
		}); err == nil {
			binaryPath = p
		}
	}
	return &Client{
		binaryPath: binaryPath,
		logger:     logger.With("provider", kimiProviderName),
	}
}

func (c *Client) Provider() string { return kimiProviderName }

func (c *Client) IsAvailable(_ context.Context) error {
	if c.binaryPath == "" {
		return fmt.Errorf("kimi binary not found")
	}
	if _, err := os.Stat(c.binaryPath); err != nil {
		return fmt.Errorf("kimi binary not accessible: %w", err)
	}
	return nil
}

func (c *Client) CreateSession(ctx context.Context, config *protocol.AgentSessionConfig) (agent.AgentSession, error) {
	if err := c.IsAvailable(ctx); err != nil {
		return nil, err
	}
	return newKimiSession(c.binaryPath, config, c.logger), nil
}

func (c *Client) ResumeSession(ctx context.Context, handle *protocol.AgentPersistenceHandle) (agent.AgentSession, error) {
	if err := c.IsAvailable(ctx); err != nil {
		return nil, err
	}
	config := &protocol.AgentSessionConfig{
		Provider: kimiProviderName,
	}
	if handle != nil {
		if cwd, ok := handle.Metadata["cwd"].(string); ok {
			config.Cwd = cwd
		}
		if model, ok := handle.Metadata["model"].(string); ok && model != "" {
			config.Model = &model
		}
	}
	sess := newKimiSession(c.binaryPath, config, c.logger)
	if handle != nil && handle.NativeHandle != "" {
		sess.base.SetSessionID(handle.NativeHandle)
	} else if handle != nil && handle.SessionID != "" {
		sess.base.SetSessionID(handle.SessionID)
	}
	return sess, nil
}

func (c *Client) ListModels(_ context.Context, _ string) ([]protocol.AgentModelDefinition, error) {
	models, err := c.fetchModelsFromConfig()
	if err == nil && len(models) > 0 {
		return models, nil
	}
	if err != nil {
		c.logger.Warn("failed to fetch models from config, falling back to static list", "error", err)
	}
	return kimiModels(), nil
}

func (c *Client) ListModes(_ context.Context, _ string) ([]protocol.AgentMode, error) {
	return kimiModes(), nil
}

func (c *Client) ListClientCommands(ctx context.Context, _ string) ([]protocol.AgentSlashCommand, error) {
	if err := c.IsAvailable(ctx); err != nil {
		return nil, err
	}
	// Static list based on Kimi CLI v1.43.0 --wire initialize response.
	// TODO: dynamically fetch from initialize handshake for version accuracy.
	return []protocol.AgentSlashCommand{
		{Name: "init", Description: "Analyze the codebase and generate an AGENTS.md file", ArgumentHint: ""},
		{Name: "compact", Description: "Compact the context (optionally with a custom focus)", ArgumentHint: "[focus]"},
		{Name: "clear", Description: "Clear the context", ArgumentHint: ""},
		{Name: "yolo", Description: "Toggle YOLO mode (auto-approve all actions)", ArgumentHint: ""},
		{Name: "afk", Description: "Toggle afk mode (auto-dismiss AskUserQuestion, auto-approve tool calls)", ArgumentHint: ""},
		{Name: "plan", Description: "Toggle plan mode", ArgumentHint: "[on|off|view|clear]"},
		{Name: "add-dir", Description: "Add a directory to the workspace", ArgumentHint: "[path]"},
		{Name: "export", Description: "Export current session context to a markdown file", ArgumentHint: ""},
		{Name: "import", Description: "Import context from a file or session ID", ArgumentHint: "<source>"},
	}, nil
}

type kimiConfig struct {
	DefaultModel string                    `toml:"default_model"`
	Models       map[string]kimiModelEntry `toml:"models"`
}

type kimiModelEntry struct {
	Model        string   `toml:"model"`
	DisplayName  string   `toml:"display_name"`
	MaxContext   int      `toml:"max_context_size"`
	Capabilities []string `toml:"capabilities"`
}

func (c *Client) fetchModelsFromConfig() ([]protocol.AgentModelDefinition, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return nil, err
	}
	configPaths := []string{
		filepath.Join(home, ".kimi-code", "config.toml"),
		filepath.Join(home, ".kimi", "config.toml"),
	}
	var cfg kimiConfig
	var lastErr error
	for _, configPath := range configPaths {
		data, err := os.ReadFile(configPath)
		if err != nil {
			lastErr = err
			continue
		}
		var candidate kimiConfig
		if err := toml.Unmarshal(data, &candidate); err != nil {
			lastErr = err
			continue
		}
		if len(candidate.Models) == 0 {
			lastErr = fmt.Errorf("no models found in %s", configPath)
			continue
		}
		cfg = candidate
		lastErr = nil
		break
	}
	if lastErr != nil {
		return nil, lastErr
	}

	var models []protocol.AgentModelDefinition
	// Always include an Auto option.
	models = append(models, protocol.AgentModelDefinition{
		Provider:    kimiProviderName,
		ID:          "auto",
		Label:       "Auto",
		Description: "Use Kimi's default model",
		IsDefault:   true,
	})
	for key, entry := range cfg.Models {
		label := entry.DisplayName
		if label == "" {
			label = entry.Model
		}
		isDefault := key == cfg.DefaultModel
		models = append(models, protocol.AgentModelDefinition{
			Provider:    kimiProviderName,
			ID:          key,
			Label:       label,
			Description: fmt.Sprintf("%s (context: %d)", entry.Model, entry.MaxContext),
			IsDefault:   isDefault,
		})
	}
	return models, nil
}

func kimiModels() []protocol.AgentModelDefinition {
	return []protocol.AgentModelDefinition{
		{Provider: kimiProviderName, ID: "auto", Label: "Auto", Description: "Use Kimi's default model", IsDefault: true},
	}
}

func kimiModes() []protocol.AgentMode {
	return []protocol.AgentMode{
		{ID: "default", Label: "Default", Description: "Standard mode"},
		{ID: "bypassPermissions", Label: "Bypass Permissions", Description: "Skip all permission prompts"},
		{ID: "plan", Label: "Plan", Description: "Planning mode"},
	}
}

// --- Kimi Session ---

type kimiSession struct {
	base.ProcessIdentity
	mu sync.Mutex

	base        *base.BaseSession
	dispatcher  *base.ChannelDispatcher
	permissions *base.PermissionManager
	process     processManager
	binaryPath  string

	cmd        *exec.Cmd
	stdoutPipe io.ReadCloser
	stdinPipe  io.WriteCloser
	stderrPipe io.ReadCloser

	turnGuard *base.TurnGuard
}

func newKimiSession(binaryPath string, config *protocol.AgentSessionConfig, logger *slog.Logger) *kimiSession {
	return &kimiSession{
		base:        base.NewBaseSession(kimiProviderName, config, logger),
		dispatcher:  base.NewChannelDispatcher(logger),
		permissions: base.NewPermissionManager(),
		process:     base.NewProcessManager(binaryPath, logger),
		binaryPath:  binaryPath,
		turnGuard:   base.NewTurnGuard(),
	}
}

func (s *kimiSession) Run(ctx context.Context, text string, _ []protocol.ImageAttachment, _ []protocol.AgentAttachment, messageID string) (*agent.AgentRunResult, error) {
	runCtx, cancel := context.WithCancel(ctx)

	if _, err := s.turnGuard.Acquire(); err != nil {
		cancel()
		return nil, fmt.Errorf("a turn is already active")
	}
	s.base.SetCancelFn(cancel)

	s.mu.Lock()
	if err := s.startProcessLocked(runCtx, text); err != nil {
		s.turnGuard.Release()
		s.mu.Unlock()
		cancel()
		return nil, err
	}
	stdoutPipe := s.stdoutPipe
	s.mu.Unlock()

	defer func() {
		s.turnGuard.Release()
		cancel()
	}()

	// Proactively emit thread_started and user_message so all connected
	// clients see the turn start and prompt immediately. The Kimi Wire
	// protocol does not echo the user prompt back.
	now := time.Now()
	s.dispatcher.Emit(agent.AgentStreamEvent{
		Event: protocol.ThreadStartedStreamEvent{
			Provider:  kimiProviderName,
			SessionID: s.base.SessionID(),
		},
		Timestamp: now,
	})
	if text != "" {
		s.dispatcher.Emit(agent.AgentStreamEvent{
			Event: protocol.TimelineStreamEvent{
				Item:     protocol.TimelineItem{Type: "user_message", Text: text, MessageID: messageID},
				Provider: kimiProviderName,
			},
			Timestamp: now,
		})
	}

	pump := base.NewEventPump(s.base.Logger(), s.dispatcher)
	pump.SetProvider(kimiProviderName)
	translator := &kimiWireTranslator{session: s, threadStartedEmitted: true}
	detector := streamevents.TerminalDetector{}

	result, err := pump.RunBlocking(runCtx, stdoutPipe, translator, detector)
	if err != nil {
		return nil, err
	}

	return &agent.AgentRunResult{
		SessionID: s.base.SessionID(),
		Canceled:  result.Canceled,
		FinalText: translator.output.String(),
	}, nil
}

func (s *kimiSession) StartTurn(ctx context.Context, text string, _ []protocol.ImageAttachment, _ []protocol.AgentAttachment) (<-chan agent.AgentStreamEvent, error) {
	runCtx, cancel := context.WithCancel(ctx)

	if _, err := s.turnGuard.Acquire(); err != nil {
		cancel()
		return nil, fmt.Errorf("a turn is already active")
	}
	s.base.SetCancelFn(cancel)

	s.mu.Lock()
	if err := s.startProcessLocked(runCtx, text); err != nil {
		s.turnGuard.Release()
		s.mu.Unlock()
		cancel()
		return nil, err
	}
	stdoutPipe := s.stdoutPipe
	s.mu.Unlock()

	baseCh := s.dispatcher.Subscribe()
	ch := make(chan agent.AgentStreamEvent, 256)
	go func() {
		for evt := range baseCh {
			if e, ok := evt.(agent.AgentStreamEvent); ok {
				ch <- e
			}
		}
		close(ch)
	}()

	pump := base.NewEventPump(s.base.Logger(), s.dispatcher)
	pump.SetProvider(kimiProviderName)
	translator := &kimiWireTranslator{session: s}
	detector := streamevents.TerminalDetector{}
	go func() {
		_, _ = pump.RunBlocking(runCtx, stdoutPipe, translator, detector)
		s.dispatcher.Unsubscribe(baseCh)
	}()

	return ch, nil
}

func (s *kimiSession) Subscribe() <-chan agent.AgentStreamEvent {
	baseCh := s.dispatcher.Events()
	ch := make(chan agent.AgentStreamEvent, 256)
	go func() {
		for evt := range baseCh {
			if e, ok := evt.(agent.AgentStreamEvent); ok {
				ch <- e
			}
		}
		close(ch)
	}()
	return ch
}

func (s *kimiSession) Interrupt(_ context.Context) error {
	s.mu.Lock()
	s.base.Cancel()
	if s.stdinPipe != nil {
		if err := s.writeJSONRPCRequest("cancel", nil); err != nil {
			s.base.Logger().Warn("failed to send cancel request", "error", err)
		}
	}
	s.mu.Unlock()
	s.turnGuard.Release()

	s.dispatcher.Emit(agent.AgentStreamEvent{
		Event: protocol.TurnCanceledStreamEvent{
			Provider: kimiProviderName,
			Reason:   "user_cancel",
		},
		Timestamp: time.Now(),
	})
	return nil
}

func (s *kimiSession) Close() error {
	if s.base.IsClosed() {
		return nil
	}

	s.turnGuard.Release()

	closeErr := s.base.Close()

	s.mu.Lock()
	cmd := s.cmd
	s.mu.Unlock()

	if s.process != nil && cmd != nil {
		_ = s.process.Kill(cmd)
		_, _ = s.process.WaitForExit(cmd)
	}
	s.dispatcher.Close()
	return closeErr
}

func (s *kimiSession) RespondPermission(requestID string, response protocol.AgentPermissionResponse) error {
	behavior := "reject"
	if response.Behavior == "allow" {
		behavior = "approve"
	}
	resp := map[string]interface{}{
		"request_id": requestID,
		"response":   behavior,
	}
	if response.Message != "" {
		resp["feedback"] = response.Message
	}
	return s.writeJSONRPCResponse(requestID, resp)
}

// startProcessLocked starts a new kimi --wire process and sends initialize + prompt.
// Must be called with s.mu held.
func (s *kimiSession) startProcessLocked(ctx context.Context, prompt string) error {
	args := s.buildArgs()
	stdout, stderr, stdin, cmd, err := s.process.Start(ctx, args, s.base.Config().Cwd, os.Environ())
	if err != nil {
		return err
	}

	s.stdoutPipe = stdout
	s.stderrPipe = stderr
	s.stdinPipe = stdin
	s.cmd = cmd
	s.TrackProcess(cmd)

	go s.process.DrainStderr(stderr)

	// Send initialize handshake.
	initReq := map[string]interface{}{
		"jsonrpc": "2.0",
		"method":  "initialize",
		"id":      "init-1",
		"params": map[string]interface{}{
			"protocol_version": "1.10",
			"client": map[string]interface{}{
				"name":    "solo",
				"version": "0.1.0",
			},
			"capabilities": map[string]interface{}{
				"supports_question":  true,
				"supports_plan_mode": true,
			},
		},
	}
	if err := s.writeJSONRPC(initReq); err != nil {
		return fmt.Errorf("send initialize: %w", err)
	}

	// Send prompt request.
	promptReq := map[string]interface{}{
		"jsonrpc": "2.0",
		"method":  "prompt",
		"id":      "prompt-1",
		"params": map[string]interface{}{
			"user_input": prompt,
		},
	}
	if err := s.writeJSONRPC(promptReq); err != nil {
		return fmt.Errorf("send prompt: %w", err)
	}

	return nil
}

func (s *kimiSession) buildArgs() []string {
	args := []string{"--wire"}

	config := s.base.Config()
	if config != nil && config.Cwd != "" {
		args = append(args, "--work-dir", config.Cwd)
	}

	model := s.base.CurrentModel()
	if model != "" && model != "auto" {
		args = append(args, "--model", model)
	}

	mode := s.base.CurrentMode()
	if mode == "plan" {
		args = append(args, "--plan")
	}
	if mode == "bypassPermissions" {
		args = append(args, "--yolo")
	}

	if s.base.SessionID() != "" {
		args = append(args, "--session", s.base.SessionID())
	}

	return args
}

func (s *kimiSession) writeJSONRPC(req map[string]interface{}) error {
	if s.stdinPipe == nil {
		return fmt.Errorf("stdin pipe not available")
	}
	data, err := json.Marshal(req)
	if err != nil {
		return err
	}
	data = append(data, '\n')
	_, err = s.stdinPipe.Write(data)
	return err
}

func (s *kimiSession) writeJSONRPCRequest(method string, params interface{}) error {
	req := map[string]interface{}{
		"jsonrpc": "2.0",
		"method":  method,
	}
	if params != nil {
		req["params"] = params
	}
	return s.writeJSONRPC(req)
}

func (s *kimiSession) writeJSONRPCResponse(id string, result interface{}) error {
	resp := map[string]interface{}{
		"jsonrpc": "2.0",
		"id":      id,
		"result":  result,
	}
	return s.writeJSONRPC(resp)
}

func (s *kimiSession) GetRuntimeInfo(_ context.Context) (*protocol.AgentRuntimeInfo, error) {
	return s.base.GetRuntimeInfo(), nil
}

func (s *kimiSession) GetAvailableModes(_ context.Context) ([]protocol.AgentMode, error) {
	return kimiModes(), nil
}

func (s *kimiSession) GetCurrentMode(_ context.Context) (*string, error) {
	return s.base.GetCurrentModePtr(), nil
}

func (s *kimiSession) SetMode(modeID string) error {
	return s.base.SetMode(modeID)
}

func (s *kimiSession) SetModel(modelID string) error {
	return s.base.SetModel(modelID)
}

func (s *kimiSession) SetThinkingOption(optionID string) error {
	return s.base.SetThinkingOption(optionID)
}

func (s *kimiSession) DescribePersistence() *protocol.AgentPersistenceHandle {
	return s.base.DescribePersistence()
}

func (s *kimiSession) GetPendingPermissions() []interface{} {
	return nil
}

func (s *kimiSession) ListCommands(_ context.Context) ([]protocol.AgentSlashCommand, error) {
	// Return the same static list as the client-level command list.
	// TODO: cache commands parsed from the initialize response for accuracy.
	return []protocol.AgentSlashCommand{
		{Name: "init", Description: "Analyze the codebase and generate an AGENTS.md file", ArgumentHint: ""},
		{Name: "compact", Description: "Compact the context (optionally with a custom focus)", ArgumentHint: "[focus]"},
		{Name: "clear", Description: "Clear the context", ArgumentHint: ""},
		{Name: "yolo", Description: "Toggle YOLO mode (auto-approve all actions)", ArgumentHint: ""},
		{Name: "afk", Description: "Toggle afk mode (auto-dismiss AskUserQuestion, auto-approve tool calls)", ArgumentHint: ""},
		{Name: "plan", Description: "Toggle plan mode", ArgumentHint: "[on|off|view|clear]"},
		{Name: "add-dir", Description: "Add a directory to the workspace", ArgumentHint: "[path]"},
		{Name: "export", Description: "Export current session context to a markdown file", ArgumentHint: ""},
		{Name: "import", Description: "Import context from a file or session ID", ArgumentHint: "<source>"},
	}, nil
}

func (s *kimiSession) StreamHistory(_ context.Context) ([]agent.AgentStreamEvent, error) {
	return nil, nil
}

// --- Wire Translator ---

type kimiToolCallState struct {
	name  string
	input interface{}
	args  strings.Builder
}

// kimiToolDetailNames maps Kimi CLI tool names onto the generic names that
// base.DeriveToolCallDetail knows how to type.
var kimiToolDetailNames = map[string]string{
	"Shell":          "shell",
	"ReadFile":       "read_file",
	"WriteFile":      "write_file",
	"StrReplaceFile": "edit",
	"Glob":           "glob",
	"Grep":           "grep",
	"SearchWeb":      "web_search",
	"FetchURL":       "web_fetch",
}

func kimiDetailToolName(name string) string {
	if mapped, ok := kimiToolDetailNames[name]; ok {
		return mapped
	}
	return name
}

type kimiWireTranslator struct {
	output               strings.Builder
	session              *kimiSession
	threadStartedEmitted bool
	toolCalls            map[string]*kimiToolCallState
	// pendingToolCallID is the ToolCall whose arguments are still streaming
	// via ToolCallPart; its "running" item is deferred until they complete.
	pendingToolCallID string
}

func (t *kimiWireTranslator) emitToolCall(b *streamevents.Builder, id string, call *kimiToolCallState, output interface{}, status string) {
	detail := base.DeriveToolCallDetail(kimiDetailToolName(call.name), call.input, output)
	b.ToolCall(id, call.name, detail, status)
}

func (t *kimiWireTranslator) flushPendingToolCall(b *streamevents.Builder, emit bool) {
	id := t.pendingToolCallID
	if id == "" {
		return
	}
	t.pendingToolCallID = ""
	call := t.toolCalls[id]
	if call == nil {
		return
	}
	if call.input == nil && call.args.Len() > 0 {
		call.input = call.args.String()
	}
	if emit {
		t.emitToolCall(b, id, call, nil, "running")
	}
}

func kimiRequestError(code int, message string) string {
	lower := strings.ToLower(message)
	if code == 401 || strings.Contains(lower, "401") || strings.Contains(lower, "invalid_authentication") {
		return "Kimi authentication failed. Sign in to the Kimi CLI on this host again."
	}
	return fmt.Sprintf("Kimi request failed (RPC %d). Check the CLI on this host.", code)
}

func (t *kimiWireTranslator) Translate(raw []byte, timestamp time.Time) ([]interface{}, bool, error) {
	if len(raw) == 0 {
		return nil, false, nil
	}

	var msg struct {
		JSONRPC string          `json:"jsonrpc"`
		ID      json.RawMessage `json:"id"`
		Error   *struct {
			Code    int    `json:"code"`
			Message string `json:"message"`
		} `json:"error"`
		Method string `json:"method"`
		Params struct {
			Type    string          `json:"type"`
			Payload json.RawMessage `json:"payload"`
		} `json:"params"`
	}
	if err := json.Unmarshal(raw, &msg); err != nil {
		return nil, false, fmt.Errorf("parse JSON-RPC: %w", err)
	}

	// JSON-RPC failures can precede TurnEnd. An error response must win
	// without persisting the provider's raw payload or credential details.
	if msg.Error != nil && (string(msg.ID) == `"prompt-1"` || string(msg.ID) == `"init-1"`) {
		reason := kimiRequestError(msg.Error.Code, msg.Error.Message)
		failed := streamevents.New(kimiProviderName, timestamp).TurnFailed(reason)
		return failed.Events(), true, nil
	}

	if msg.Method != "event" && msg.Method != "request" {
		return nil, false, nil
	}

	b := streamevents.New(kimiProviderName, timestamp)

	switch msg.Params.Type {
	case "ToolCallPart":
	case "ToolResult":
		t.flushPendingToolCall(b, false)
	default:
		t.flushPendingToolCall(b, true)
	}

	switch msg.Params.Type {
	case "TurnBegin":
		if !t.threadStartedEmitted {
			b.ThreadStarted(t.session.base.SessionID())
		}

	case "ContentPart":
		var payload struct {
			Type  string `json:"type"`
			Text  string `json:"text"`
			Think string `json:"think"`
		}
		_ = json.Unmarshal(msg.Params.Payload, &payload)

		if payload.Type == "think" {
			b.Reasoning(payload.Think)
		} else {
			t.output.WriteString(payload.Text)
			b.AssistantMessage(payload.Text)
		}

	case "ToolCall":
		t.handleToolCall(b, msg.Params.Payload)

	case "ToolCallPart":
		t.handleToolCallPart(b, msg.Params.Payload)

	case "ToolResult":
		t.handleToolResult(b, msg.Params.Payload)

	case "TurnEnd":
		b.TurnCompleted(nil)

	case "ApprovalRequest":
		var payload struct {
			ID          string `json:"id"`
			ToolCallID  string `json:"tool_call_id"`
			Sender      string `json:"sender"`
			Action      string `json:"action"`
			Description string `json:"description"`
		}
		_ = json.Unmarshal(msg.Params.Payload, &payload)
		b.PermissionRequested(protocol.PermissionRequest{
			ID:       payload.ID,
			Provider: kimiProviderName,
			Name:     payload.Sender,
			Kind:     "tool",
			Title:    payload.Action,
			Input: map[string]interface{}{
				"tool":        payload.Sender,
				"description": payload.Description,
			},
			Description: payload.Description,
		})

	case "CompactionBegin":
		b.Timeline(protocol.TimelineItem{Type: "compaction", CompactionStatus: "loading"})

	case "CompactionEnd":
		b.Timeline(protocol.TimelineItem{Type: "compaction", CompactionStatus: "completed"})

	case "StepRetry":
		var payload struct {
			N           int    `json:"n"`
			NextAttempt int    `json:"next_attempt"`
			MaxAttempts int    `json:"max_attempts"`
			WaitS       int    `json:"wait_s"`
			ErrorType   string `json:"error_type"`
		}
		_ = json.Unmarshal(msg.Params.Payload, &payload)
		b.Timeline(protocol.TimelineItem{Type: "error", Text: fmt.Sprintf("Step %d retry %d/%d after %ds: %s", payload.N, payload.NextAttempt, payload.MaxAttempts, payload.WaitS, payload.ErrorType)})
	}

	return b.Events(), b.Terminal(), nil
}

func (t *kimiWireTranslator) handleToolCall(b *streamevents.Builder, raw json.RawMessage) {
	var payload struct {
		ID       string `json:"id"`
		Function struct {
			Name      string `json:"name"`
			Arguments string `json:"arguments"`
		} `json:"function"`
	}
	_ = json.Unmarshal(raw, &payload)
	if t.toolCalls == nil {
		t.toolCalls = make(map[string]*kimiToolCallState)
	}
	call := &kimiToolCallState{name: payload.Function.Name}
	t.toolCalls[payload.ID] = call
	if payload.Function.Arguments == "" {
		t.pendingToolCallID = payload.ID
		return
	}
	if err := json.Unmarshal([]byte(payload.Function.Arguments), &call.input); err != nil {
		call.input = payload.Function.Arguments
	}
	t.emitToolCall(b, payload.ID, call, nil, "running")
}

func (t *kimiWireTranslator) handleToolCallPart(b *streamevents.Builder, raw json.RawMessage) {
	id := t.pendingToolCallID
	call := t.toolCalls[id]
	if call == nil {
		return
	}
	var payload struct {
		ArgumentsPart string `json:"arguments_part"`
	}
	_ = json.Unmarshal(raw, &payload)
	call.args.WriteString(payload.ArgumentsPart)
	var input interface{}
	if err := json.Unmarshal([]byte(call.args.String()), &input); err != nil {
		return
	}
	call.input = input
	t.pendingToolCallID = ""
	t.emitToolCall(b, id, call, nil, "running")
}

func (t *kimiWireTranslator) handleToolResult(b *streamevents.Builder, raw json.RawMessage) {
	var payload struct {
		ToolCallID  string                 `json:"tool_call_id"`
		ReturnValue map[string]interface{} `json:"return_value"`
	}
	_ = json.Unmarshal(raw, &payload)
	status := "completed"
	if isError, _ := payload.ReturnValue["is_error"].(bool); isError {
		status = "failed"
	}
	call := t.toolCalls[payload.ToolCallID]
	if call == nil {
		call = &kimiToolCallState{}
	}
	t.emitToolCall(b, payload.ToolCallID, call, payload.ReturnValue, status)
	delete(t.toolCalls, payload.ToolCallID)
}

// --- Terminal Detector ---
//
// Terminal detection is handled by the shared streamevents.TerminalDetector.
