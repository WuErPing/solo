// Package codex reads the rate limits of the locally signed-in Codex account.
package codex

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"time"

	"github.com/WuErPing/solo/usage/internal/localcli"
	"github.com/WuErPing/solo/usage/provider"
)

func init() {
	provider.Register("codex", func(cfg provider.Config) (provider.Provider, error) {
		if cfg.APIKey != "" || cfg.Endpoint != "" || len(cfg.Extra) > 0 {
			return nil, errors.New("codex: use only enabled=true and sign in to the local CLI with ChatGPT")
		}
		return client{}, nil
	})
}

type client struct{}

func (client) Name() string { return "codex" }

func (client) Fetch(ctx context.Context) (*provider.Snapshot, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return nil, errors.New("codex: cannot locate the CLI home directory")
	}
	bin := localcli.Find(home, "codex")
	if bin == "" {
		return nil, errors.New("codex: install the Codex CLI on the host and sign in with ChatGPT")
	}
	ctx, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()
	cmd := localcli.Command(ctx, home, bin, "app-server", "--listen", "stdio://")
	if dir := os.Getenv("CODEX_HOME"); dir != "" {
		if !filepath.IsAbs(dir) {
			return nil, errors.New("codex: CODEX_HOME must be an absolute path")
		}
		cmd.Env = append(cmd.Env, "CODEX_HOME="+dir)
	}
	input, err := cmd.StdinPipe()
	if err != nil {
		return nil, errors.New("codex: cannot open CLI input")
	}
	defer func() { _ = input.Close() }()
	output, err := cmd.StdoutPipe()
	if err != nil {
		return nil, errors.New("codex: cannot open CLI output")
	}
	if err := cmd.Start(); err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, errors.New("codex: cannot start the local CLI")
	}
	// An inherited stdout descriptor can survive the wrapper process.
	// Unblock the reader on cancellation even if the pipe never reaches EOF.
	stop := context.AfterFunc(ctx, func() { _ = output.Close() })
	data, readErr := readLimits(input, output)
	stop()
	// EOF shuts down this private app-server. No thread or turn was started.
	_ = input.Close()
	_ = output.Close()
	_ = cmd.Wait()
	if ctx.Err() != nil {
		return nil, fmt.Errorf("codex: rate limit query interrupted: %w", ctx.Err())
	}
	if readErr != nil {
		return nil, readErr
	}
	return snapshot(data, time.Now())
}

// The stdio protocol is newline-delimited JSON-RPC. Ignore notifications
// and never include server messages, account details or stderr in errors.
func readLimits(in io.Writer, out io.Reader) (json.RawMessage, error) {
	lines := bufio.NewScanner(io.LimitReader(out, 4<<20))
	lines.Buffer(make([]byte, 4096), 1<<20)
	const initialize = `{"id":1,"method":"initialize","params":{"clientInfo":{"name":"solo_usage","title":"Solo Usage","version":"1.0"}}}`
	const ready = `{"method":"initialized","params":{}}`
	const read = `{"id":2,"method":"account/rateLimits/read"}`
	if _, err := fmt.Fprintln(in, initialize); err != nil || response(lines, 1) == nil {
		return nil, errors.New("codex: cannot initialize app-server, check the installed CLI version")
	}
	if _, err := fmt.Fprintln(in, ready+"\n"+read); err == nil {
		if data := response(lines, 2); data != nil {
			return data, nil
		}
	}
	return nil, errors.New("codex: rate limits unavailable, check connectivity and ChatGPT login with codex login status")
}

func response(lines *bufio.Scanner, id int) json.RawMessage {
	for lines.Scan() {
		var msg struct {
			ID     int             `json:"id"`
			Method string          `json:"method"`
			Result json.RawMessage `json:"result"`
		}
		if json.Unmarshal(lines.Bytes(), &msg) == nil && msg.Method == "" && msg.ID == id {
			return msg.Result
		}
	}
	return nil
}
