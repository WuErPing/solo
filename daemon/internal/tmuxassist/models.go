package tmuxassist

import (
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"regexp"
	"strings"
	"time"

	"github.com/WuErPing/solo/daemon/internal/agent/base"
	"github.com/WuErPing/solo/daemon/internal/config"
	"github.com/WuErPing/solo/daemon/internal/llm"
	"github.com/WuErPing/solo/protocol"
)

var errModelUnavailable = errors.New("model unavailable. Check the host LLM settings or use Direct")
var modelName = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,191}$`)

func assistantModels(cfg *config.TmuxAssistantConfig) []endpoint {
	if cfg == nil {
		return nil
	}
	var models []endpoint
	// Only literal loopback addresses qualify for the default. Never follow redirects.
	u, err := url.Parse(cfg.LocalURL)
	if err == nil && u.Scheme == "http" && u.User == nil && net.ParseIP(u.Hostname()).IsLoopback() &&
		u.RawQuery == "" && u.Fragment == "" && modelName.MatchString(cfg.LocalModel) {
		label := "LM Studio · " + cfg.LocalModel
		if cfg.ReasoningEffort != "" {
			label += " • " + cfg.ReasoningEffort
		}
		id := fmt.Sprintf("%x", sha256.Sum256([]byte("local\x00"+cfg.LocalURL+"\x00"+cfg.LocalModel+"\x00"+cfg.ReasoningEffort)))
		models = append(models, endpoint{
			info:    protocol.TmuxAssistModel{ID: id, Label: label, Role: "local"},
			request: llm.ChatRequest{BaseURL: cfg.LocalURL, Model: cfg.LocalModel, ReasoningEffort: cfg.ReasoningEffort, MaxTokens: 8192},
		})
	}
	if len(models) > 0 && modelName.MatchString(cfg.PiBackupProvider) && modelName.MatchString(cfg.PiBackupModel) {
		id := fmt.Sprintf("%x", sha256.Sum256([]byte("pi\x00"+cfg.PiBackupProvider+"\x00"+cfg.PiBackupModel)))
		models = append(models, endpoint{
			info:       protocol.TmuxAssistModel{ID: id, Label: cfg.PiBackupProvider + " · " + cfg.PiBackupModel, Role: "backup"},
			piProvider: cfg.PiBackupProvider, request: llm.ChatRequest{Model: cfg.PiBackupModel},
		})
	}
	return models
}

func (e endpoint) complete(ctx context.Context, body []byte) (string, error) {
	if e.piProvider != "" {
		return e.piCompletion(ctx, body)
	}
	q := e.request
	q.SystemPrompt = systemPrompt
	q.UserPrompt = string(body)
	client := &http.Client{Timeout: llm.DefaultTimeout, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	return llm.NewClient(client).ChatCompletion(ctx, q)
}

// Pi owns the provider credentials. Keep terminal output off the command line
// and disable tools, extensions, context discovery and conversation storage.
func (e endpoint) piCompletion(ctx context.Context, body []byte) (string, error) {
	binary, err := base.FindBinary("pi", "PI_PATH", []string{
		"$HOME/.bun/bin/pi", "$HOME/.local/bin/pi", "/usr/local/bin/pi", "/opt/homebrew/bin/pi",
	})
	if err != nil {
		return "", err
	}
	ctx, cancel := context.WithTimeout(ctx, llm.DefaultTimeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, binary, "--print", "--no-session", "--no-tools", "--no-extensions", "--no-mcp",
		"--no-skills", "--no-prompt-templates", "--no-context-files", "--no-approve",
		"--provider", e.piProvider, "--model", e.request.Model, "--system-prompt", systemPrompt)
	cmd.Dir = os.TempDir()
	cmd.Stdin = bytes.NewReader(body)
	cmd.WaitDelay = time.Second
	output, err := cmd.Output()
	return strings.TrimSpace(string(output)), err
}
