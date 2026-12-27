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
		_ = cmd.Wait() // The ACP response, not termination after stdin EOF, ends the turn.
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
			Kind    string          `json:"sessionUpdate"`
			Content json.RawMessage `json:"content"`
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
		var frame acpFrame
		if json.Unmarshal(c.output.Bytes(), &frame) != nil {
			return nil, errors.New("invalid Kimi ACP response")
		}
		if frame.Method != "" {
			if err := c.handleUpdate(&frame); err != nil {
				return nil, err
			}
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

func (c *acpConn) handleUpdate(frame *acpFrame) error {
	if frame.Method == "session/request_permission" {
		// Never approve on behalf of an absent user, even in yolo mode.
		_ = c.input.Encode(map[string]any{"jsonrpc": "2.0", "id": frame.ID, "result": map[string]any{"outcome": map[string]string{"outcome": "cancelled"}}})
		return errors.New("manual permission required by Kimi. Review the project and continue interactively")
	}
	if len(frame.ID) > 0 {
		return errors.New("interactive input requested by Kimi during a scheduled run")
	}
	u := frame.Params.Update
	if frame.Method != "session/update" || c.sessionID == "" || frame.Params.SessionID != c.sessionID {
		return nil
	}
	// Only real updates refresh the stall monitor. The overall deadline still
	// applies even when the model continues producing output.
	if time.Since(c.lastProgress) >= 15*time.Second {
		c.lastProgress = time.Now()
		c.session.dispatcher.Emit(agent.AgentStreamEvent{Event: agent.ProviderActivity{}, Timestamp: c.lastProgress})
	}
	if u.Kind == "tool_call" {
		// Text before the latest tool call is a progress update, not a result.
		c.text.Reset()
	}
	if u.Kind != "agent_message_chunk" {
		return nil
	}
	var content struct {
		Type string
		Text string
	}
	if json.Unmarshal(u.Content, &content) != nil {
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
	if strings.TrimSpace(c.text.String()) == "" {
		return nil, errors.New("scheduled Kimi task returned no result. Check the project and CLI login")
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
