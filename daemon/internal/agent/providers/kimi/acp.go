package kimi

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os/exec"
	"strconv"
	"strings"
	"time"

	"github.com/WuErPing/solo/daemon/internal/agent"
)

// One process, one fresh ACP session and one prompt. The host owns the
// timeout. Do not log stderr, raw protocol frames, tool output or thoughts.
func (s *acpSession) runACP(ctx context.Context, prompt string) (*agent.AgentRunResult, error) {
	child, stop := context.WithCancel(ctx)
	defer stop()
	cmd := exec.CommandContext(child, s.binaryPath, "acp")
	cmd.Dir = s.base.Config().Cwd
	in, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	defer func() { _ = in.Close() }()
	out, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	defer func() { _ = out.Close() }()
	if err = cmd.Start(); err != nil {
		return nil, fmt.Errorf("start Kimi Code: %w", err)
	}
	// A descendant may retain the pipe after the CLI exits.
	unblock := context.AfterFunc(child, func() { _ = out.Close(); _ = in.Close() })
	defer unblock()
	defer func() {
		_ = in.Close()
		timer := time.AfterFunc(time.Second, stop)
		defer timer.Stop()
		_ = cmd.Wait() // The result is determined before closing stdin.
	}()
	conn := acpConn{input: json.NewEncoder(in), output: bufio.NewScanner(out), session: s}
	conn.output.Buffer(make([]byte, 64*1024), 8<<20)
	result, err := conn.turn(prompt)
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	return result, err
}

type acpConn struct {
	session      *acpSession
	lastProgress time.Time
	input        *json.Encoder
	output       *bufio.Scanner
	id           int
	sessionID    string
	text         strings.Builder
	usedTool     bool
	background   map[string]bool // true once counted at a usage boundary
	waiting      bool
}

type acpResult struct {
	ProtocolVersion int    `json:"protocolVersion"`
	SessionID       string `json:"sessionId"`
	StopReason      string `json:"stopReason"`
}

type acpFrame struct {
	ID     json.RawMessage `json:"id"`
	Method string          `json:"method"`
	Result *acpResult      `json:"result"`
	Error  *struct {
		Code    int    `json:"code"`
		Message string `json:"message"`
	} `json:"error"`
	Params struct {
		SessionID string `json:"sessionId"`
		Update    struct {
			Kind       string          `json:"sessionUpdate"`
			Used       int             `json:"used"`
			Content    json.RawMessage `json:"content"`
			ToolCallID string          `json:"toolCallId"`
			Status     string          `json:"status"`
			RawInput   json.RawMessage `json:"rawInput"`
		} `json:"update"`
	} `json:"params"`
}

func (c *acpConn) call(method string, params map[string]any) (*acpResult, error) {
	c.id++
	if c.sessionID != "" {
		params["sessionId"] = c.sessionID
	}
	if err := c.input.Encode(map[string]any{"jsonrpc": "2.0", "id": c.id, "method": method, "params": params}); err != nil {
		return nil, fmt.Errorf("send Kimi %s: %w", method, err)
	}
	for c.output.Scan() {
		frame, err := c.decodeFrame()
		if err != nil {
			return nil, err
		}
		if frame.Method != "" {
			continue
		}
		if string(frame.ID) != strconv.Itoa(c.id) {
			return nil, errors.New("unexpected Kimi ACP response ID")
		}
		if e := frame.Error; e != nil {
			if e.Code == -32000 { // ACP auth_required
				return nil, errors.New(kimiRequestError(401, ""))
			}
			return nil, errors.New(kimiRequestError(e.Code, e.Message))
		}
		if frame.Result == nil {
			return nil, errors.New("invalid Kimi ACP result")
		}
		return frame.Result, nil
	}
	return nil, fmt.Errorf("the Kimi Code connection closed during %s. Check the installed CLI and login", method)
}

func (c *acpConn) decodeFrame() (*acpFrame, error) {
	var frame acpFrame
	if json.Unmarshal(c.output.Bytes(), &frame) != nil {
		return nil, errors.New("invalid Kimi ACP response")
	}
	if frame.Method != "" {
		return &frame, c.handleUpdate(&frame)
	}
	return &frame, nil
}

func (f *acpFrame) updateKind(sessionID string) string {
	if f.Method != "session/update" || sessionID == "" || f.Params.SessionID != sessionID {
		return ""
	}
	return f.Params.Update.Kind
}

func (c *acpConn) handleUpdate(frame *acpFrame) error {
	if frame.Method == "session/request_permission" {
		// Never approve on behalf of an absent user, even in yolo mode.
		_ = c.input.Encode(map[string]any{"jsonrpc": "2.0", "id": frame.ID, "result": map[string]any{"outcome": map[string]string{"outcome": "cancelled"}}})
		return errors.New("manual permission required by Kimi. Review the project and continue interactively")
	}
	if len(frame.ID) > 0 {
		return errors.New("interactive input requested by Kimi during a scheduled run")
	}
	kind := frame.updateKind(c.sessionID)
	if kind == "" {
		return nil
	}
	switch kind {
	case "agent_message_chunk", "agent_thought_chunk", "tool_call":
		c.activity(false)
	case "tool_call_update":
		c.activity(c.waiting)
	default:
		return nil
	}
	if kind == "tool_call" || kind == "tool_call_update" {
		u := frame.Params.Update
		c.trackTool(u.ToolCallID, u.Status, u.RawInput)
	}
	if kind == "tool_call" {
		// Text before the latest tool call is a progress update, not a result.
		c.usedTool = true
		c.text.Reset()
	}
	if kind != "agent_message_chunk" {
		return nil
	}
	var content struct {
		Type string
		Text string
	}
	if json.Unmarshal(frame.Params.Update.Content, &content) != nil {
		return errors.New("invalid Kimi message")
	}
	if content.Type == "text" {
		if c.text.Len()+len(content.Text) > 1<<20 {
			return errors.New("scheduled Kimi output exceeded the size limit")
		}
		c.text.WriteString(content.Text)
	}
	return nil
}

func (c *acpConn) activity(waiting bool) {
	if c.waiting == waiting && time.Since(c.lastProgress) < 15*time.Second {
		return
	}
	c.waiting = waiting
	c.lastProgress = time.Now()
	c.session.dispatcher.Emit(agent.AgentStreamEvent{
		Event: agent.ProviderActivity{WaitingForBackground: waiting}, Timestamp: c.lastProgress,
	})
}

// Only suspend inactivity checks for explicitly backgrounded tools. A slow
// foreground command or an empty reply still has ordinary stall detection.
func (c *acpConn) trackTool(id, status string, raw json.RawMessage) {
	if id == "" || c.background[id] {
		return
	}
	switch status {
	case "completed", "failed":
		delete(c.background, id)
	case "in_progress":
		var input struct {
			Background bool `json:"run_in_background"`
		}
		if len(raw) != 0 && json.Unmarshal(raw, &input) == nil && input.Background {
			if c.background == nil {
				c.background = make(map[string]bool)
			}
			c.background[id] = false
		}
	}
}

func (c *acpConn) newBackgroundTasks() int {
	n := 0
	for id, counted := range c.background {
		if !counted {
			c.background[id] = true
			n++
		}
	}
	return n
}

// Kimi 2.11.1 sends one usage_update for the original prompt and one for
// each automatic notification turn. Those turns have no RPC response or
// originating tool ID. Never submit a second prompt to obtain the result.
func (c *acpConn) waitForNotification() error {
	promptClosed := false
	pending := 0
	lastUsed := 0
	hasActivity := false
	for c.output.Scan() {
		frame, err := c.decodeFrame()
		if err != nil {
			return err
		}
		if frame.Method == "" {
			return errors.New("unexpected Kimi ACP response after end_turn")
		}
		switch frame.updateKind(c.sessionID) {
		case "agent_message_chunk", "agent_thought_chunk", "tool_call":
			hasActivity = true
		case "usage_update":
			// When replies are batched, the first notification can advance
			// usage without any visible content. Ignore duplicate boundaries.
			used := frame.Params.Update.Used
			if promptClosed && pending > 0 && (hasActivity || used > lastUsed) {
				pending--
			}
			lastUsed = used
			pending += c.newBackgroundTasks()
			if promptClosed && pending == 0 && strings.TrimSpace(c.text.String()) != "" {
				return nil
			}
			promptClosed = true
			hasActivity = false
			c.text.Reset() // Never return a launch acknowledgement or partial report.
			if c.waiting != (pending > 0) {
				c.activity(pending > 0)
			}
		}
	}
	return errors.New("scheduled Kimi task returned no result after tool use. Check the project for partial changes before retrying")
}

func (c *acpConn) turn(prompt string) (*agent.AgentRunResult, error) {
	init, err := c.call("initialize", map[string]any{"protocolVersion": 1, "clientCapabilities": map[string]any{}})
	if err != nil {
		return nil, err
	}
	if init.ProtocolVersion != 1 {
		return nil, errors.New("unsupported Kimi ACP version")
	}
	session, err := c.call("session/new", map[string]any{"cwd": c.session.base.Config().Cwd, "mcpServers": []any{}})
	if err != nil {
		return nil, err
	}
	if session.SessionID == "" {
		return nil, errors.New("missing Kimi session ID")
	}
	c.sessionID = session.SessionID
	if err := c.configure(); err != nil {
		return nil, err
	}
	reply, err := c.call("session/prompt", map[string]any{"prompt": []map[string]string{{"type": "text", "text": prompt}}})
	if err != nil {
		return nil, err
	}
	switch reply.StopReason {
	case "end_turn":
	case "max_tokens", "max_turn_requests", "refusal", "cancelled":
		return nil, fmt.Errorf("scheduled Kimi task stopped early (%s)", reply.StopReason)
	default:
		return nil, errors.New("missing Kimi task completion confirmation")
	}
	if len(c.background) > 0 || strings.TrimSpace(c.text.String()) == "" {
		if !c.usedTool && len(c.background) == 0 {
			return nil, errors.New("scheduled Kimi task returned no result. Check the project and CLI login")
		}
		if err := c.waitForNotification(); err != nil {
			return nil, err
		}
	}
	return &agent.AgentRunResult{SessionID: c.sessionID, FinalText: c.text.String()}, nil
}

func (c *acpConn) configure() error {
	s := c.session
	for _, opt := range []struct{ key, value string }{{"model", s.base.CurrentModel()}, {"thinking", s.base.CurrentThinking()}} {
		if opt.value == "" || opt.value == "auto" {
			continue
		}
		if _, err := c.call("session/set_config_option", map[string]any{"configId": opt.key, "value": opt.value}); err != nil {
			return err
		}
	}
	mode := s.base.CurrentMode()
	switch mode {
	case "":
		mode = "default"
	case "bypassPermissions", "yolo":
		mode = "yolo"
	case "default", "plan":
	default:
		return errors.New("unsupported Kimi schedule permission mode")
	}
	_, err := c.call("session/set_mode", map[string]any{"modeId": mode})
	return err
}
