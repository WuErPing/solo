package kimi

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"time"

	"github.com/WuErPing/solo/daemon/internal/agent"
	"github.com/WuErPing/solo/daemon/internal/agent/providers/streamevents"
	"github.com/WuErPing/solo/protocol"
)

// ScheduledClient selects the CLI before a run is claimed. Never retry an
// accepted prompt on another binary: the first one may already have made edits.
func (c *Client) ScheduledClient() agent.AgentClient {
	path := os.Getenv("KIMI_CODE_PATH")
	if path == "" {
		if home, err := os.UserHomeDir(); err == nil {
			bin := filepath.Join(home, ".kimi-code", "bin", "kimi")
			if _, err := os.Stat(bin); err == nil {
				path = bin
			}
		}
	}
	if path == "" {
		path, _ = exec.LookPath("kimi")
		if path == "" || sameExecutable(path, c.binaryPath) {
			return c // Wire-only installation, possibly with a kimi alias.
		}
	}
	return &acpClient{&Client{binaryPath: path, logger: c.logger}}
}

func sameExecutable(a, b string) bool {
	first, err := os.Stat(a)
	if err != nil {
		return false
	}
	second, err := os.Stat(b)
	return err == nil && os.SameFile(first, second)
}

type acpClient struct{ *Client }

func (c *acpClient) IsAvailable(_ context.Context) error {
	if !filepath.IsAbs(c.binaryPath) {
		return errors.New("KIMI_CODE_PATH must be an absolute path")
	}
	_, err := exec.LookPath(c.binaryPath)
	return err
}

func (c *acpClient) CreateSession(ctx context.Context, config *protocol.AgentSessionConfig) (agent.AgentSession, error) {
	if err := c.IsAvailable(ctx); err != nil {
		return nil, err
	}
	if !filepath.IsAbs(config.Cwd) {
		return nil, errors.New("choose a project directory for the Kimi schedule")
	}
	return &acpSession{newKimiSession(c.binaryPath, config, c.logger)}, nil
}

// Single-use scheduled sessions share the Kimi lifecycle and dispatcher with
// Wire sessions, but only accept a blocking turn and cannot be resumed as Wire.
type acpSession struct{ *kimiSession }

func (s *acpSession) StartTurn(context.Context, string, []protocol.ImageAttachment, []protocol.AgentAttachment) (<-chan agent.AgentStreamEvent, error) {
	return nil, errors.New("scheduled Kimi sessions require a blocking turn")
}

func (s *acpSession) Run(ctx context.Context, text string, _ []protocol.ImageAttachment, _ []protocol.AgentAttachment, messageID string) (*agent.AgentRunResult, error) {
	if _, err := s.turnGuard.Acquire(); err != nil {
		return nil, err
	}
	defer s.turnGuard.Release()
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	s.base.SetCancelFn(cancel)
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	for _, evt := range streamevents.New(kimiProviderName, time.Now()).UserMessage(text, messageID).Events() {
		s.dispatcher.Emit(evt)
	}
	result, err := s.runACP(ctx, text)
	if err != nil {
		return nil, err
	}
	for _, evt := range streamevents.New(kimiProviderName, time.Now()).AssistantMessage(result.FinalText).Events() {
		s.dispatcher.Emit(evt)
	}
	return result, nil
}
