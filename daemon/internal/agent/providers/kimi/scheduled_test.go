package kimi

import (
	"context"
	"errors"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/WuErPing/solo/daemon/internal/agent"
	"github.com/WuErPing/solo/protocol"
)

// The fake CLI validates the sequence on stdin, including the absence of
// prompt text in argv. No user configuration, credentials or network needed.
const fakeACP = `#!/bin/sh
set -eu
[ "$#" = 1 ] && [ "$1" = acp ] || exit 2
request() {
  IFS= read -r input
  case "$input" in *"\"method\":\"$1\""*) ;; *) exit 3;; esac
  id=${input#*\"id\":}
  id=${id%%,*}
}
reply() { printf '{"jsonrpc":"2.0","id":%s,%s}\n' "$id" "$1"; }
request initialize
reply '"result":{"protocolVersion":1}'
request session/new
case "$input" in *"\"cwd\":\"$PWD\""*) ;; *) exit 4;; esac
reply '"result":{"sessionId":"fresh","modes":{"currentModeId":"default"}}'
`

func scheduledKimi(t *testing.T, script string, config protocol.AgentSessionConfig) agent.AgentSession {
	t.Helper()
	dir := t.TempDir()
	bin := filepath.Join(dir, "kimi")
	if err := os.WriteFile(bin, []byte(fakeACP+script), 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("KIMI_CODE_PATH", bin)
	t.Setenv("KIMI_PATH", "/usr/bin/false")
	client := NewClient("", slog.Default())
	if client.binaryPath != "/usr/bin/false" {
		t.Fatal("interactive Wire client changed")
	}
	config.Cwd = dir
	if config.ModeID == nil {
		mode := "yolo"
		config.ModeID = &mode
	}
	s, err := client.ScheduledClient().CreateSession(t.Context(), &config)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = s.Close() })
	return s
}

const yoloThenPrompt = `
request session/set_mode
case "$input" in *'"modeId":"yolo"'*) ;; *) exit 5;; esac
reply '"result":{}'
request session/prompt
case "$input" in *'"sessionId":"fresh"'*) ;; *) exit 6;; esac
`

func TestScheduledKimiUsesACPAndOnlyAssistantOutput(t *testing.T) {
	s := scheduledKimi(t, yoloThenPrompt+`
case "$input" in *'do work\n中文'*) ;; *) exit 7;; esac
echo '{"method":"session/update","params":{"sessionId":"other","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"unrelated"}}}}'
echo '{"method":"session/update","params":{"sessionId":"fresh","update":{"sessionUpdate":"agent_thought_chunk","content":{"type":"text","text":"private"}}}}'
echo '{"method":"session/update","params":{"sessionId":"fresh","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"SOLO_RUN: 检查"}}}}'
printf '%s\n' '{"method":"session/update","params":{"sessionId":"fresh","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"\nSOLO_RESULT: 通过"}}}}'
reply '"result":{"stopReason":"end_turn"}'
`, protocol.AgentSessionConfig{})
	result, err := s.Run(t.Context(), "do work\n中文", nil, nil, "")
	if err != nil || result.FinalText != "SOLO_RUN: 检查\nSOLO_RESULT: 通过" || result.SessionID != "fresh" {
		t.Fatalf("got %+v, %v", result, err)
	}
}

// Kimi Code 2.11.1 ends the prompt at a background task notification.
// Its automatic follow-up has no JSON-RPC response of its own.
const backgroundTaskEnd = yoloThenPrompt + `
update() { printf '{"method":"session/update","params":{"sessionId":"%s","update":%s}}\n' "$1" "$2"; }
update fresh '{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"checking"}}'
update fresh '{"sessionUpdate":"tool_call","title":"TaskStop"}'
reply '"result":{"stopReason":"end_turn"}'
update fresh '{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"late progress"}}'
update fresh '{"sessionUpdate":"usage_update","used":200,"size":1000}'
`

func TestScheduledKimiWaitsForNotificationReport(t *testing.T) {
	s := scheduledKimi(t, backgroundTaskEnd+`
update other '{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"unrelated"}}'
update fresh '{"sessionUpdate":"agent_thought_chunk","content":{"type":"text","text":"private"}}'
update fresh '{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"working"}}'
update fresh '{"sessionUpdate":"tool_call","title":"Bash"}'
update fresh '{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"final"}}'
update other '{"sessionUpdate":"usage_update","used":300,"size":1000}'
update fresh '{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":" report"}}'
update fresh '{"sessionUpdate":"usage_update","used":500,"size":1000}'
read -r extra
`, protocol.AgentSessionConfig{})
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancel()
	result, err := s.Run(ctx, "test", nil, nil, "")
	if err != nil || result.FinalText != "final report" || result.SessionID != "fresh" {
		t.Fatalf("got %+v, %v", result, err)
	}
}

func TestScheduledKimiDoesNotAcceptIncompleteNotification(t *testing.T) {
	for _, tc := range []struct{ name, script, want string }{
		{"empty", "", "no result"},
		{"partial", `update fresh '{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"partial"}}'`, "no result"},
		{"permission", `echo '{"id":"p","method":"session/request_permission","params":{"sessionId":"fresh"}}'; read -r answer`, "permission"},
		{"invalid", `echo 'not-json secret'`, "invalid"},
		{"unexpected reply", `reply '"result":{"stopReason":"end_turn"}'`, "unexpected"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := scheduledKimi(t, backgroundTaskEnd+tc.script, protocol.AgentSessionConfig{})
			result, err := s.Run(t.Context(), "test", nil, nil, "")
			if result != nil || err == nil || !strings.Contains(err.Error(), tc.want) || strings.Contains(err.Error(), "secret") {
				t.Fatalf("got %+v, %v, want sanitized %s failure", result, err, tc.want)
			}
		})
	}
}

func TestScheduledKimiFailuresDoNotReturnPartialSuccess(t *testing.T) {
	for _, tc := range []struct{ name, script, want string }{
		{"auth", `reply '"error":{"code":-32603,"message":"401 secret"}'`, "authentication"},
		{"login", `reply '"error":{"code":-32000,"message":"secret"}'`, "authentication"},
		{"approval", `echo '{"id":"p","method":"session/request_permission","params":{"sessionId":"fresh"}}'; read -r answer`, "permission"},
		{"incomplete", `reply '"result":{"stopReason":"max_tokens"}'`, "max_tokens"},
		{"empty", `reply '"result":{"stopReason":"end_turn"}'`, "no result"},
		{"rpc", `reply '"error":{"code":-32603,"message":"secret"}'`, "RPC"},
		{"crash", `exit 1`, "closed"},
		{"invalid", `echo 'not-json secret'`, "invalid"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := scheduledKimi(t, yoloThenPrompt+tc.script, protocol.AgentSessionConfig{})
			ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
			defer cancel()
			_, err := s.Run(ctx, "test", nil, nil, "")
			if err == nil || !strings.Contains(err.Error(), tc.want) || strings.Contains(err.Error(), "secret") {
				t.Fatalf("got %v, want sanitized %s failure", err, tc.want)
			}
		})
	}
}

func TestScheduledKimiCancelStopsBlockedProcess(t *testing.T) {
	for _, tc := range []struct{ name, script string }{
		{"prompt", yoloThenPrompt},
		{"waiting for notification", backgroundTaskEnd},
		{"notification active", backgroundTaskEnd + `update fresh '{"sessionUpdate":"tool_call","title":"Bash"}'`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ready := filepath.Join(t.TempDir(), "ready")
			t.Setenv("READY_FILE", ready)
			s := scheduledKimi(t, tc.script+`
echo ready > "$READY_FILE"
read -r line
`, protocol.AgentSessionConfig{})
			ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
			defer cancel()
			done := make(chan error, 1)
			go func() {
				_, err := s.Run(ctx, "test", nil, nil, "")
				done <- err
			}()
			// Don't cancel during process startup on slower hosts.
			ticker := time.NewTicker(10 * time.Millisecond)
			defer ticker.Stop()
			for {
				select {
				case err := <-done:
					if !errors.Is(err, context.Canceled) {
						t.Fatalf("got %v", err)
					}
					return
				case <-ticker.C:
					if _, err := os.Stat(ready); err == nil {
						cancel()
					}
				}
			}
		})
	}
}

func TestScheduledKimiKeepsModelThinkingAndPlan(t *testing.T) {
	model, thinking, mode := "custom", "high", "plan"
	s := scheduledKimi(t, `
request session/set_config_option
case "$input" in *'"configId":"model"'*'"value":"custom"'*) ;; *) exit 7;; esac
reply '"result":{}'
request session/set_config_option
case "$input" in *'"configId":"thinking"'*'"value":"high"'*) ;; *) exit 8;; esac
reply '"result":{}'
request session/set_mode
case "$input" in *'"modeId":"plan"'*) ;; *) exit 9;; esac
reply '"result":{}'
request session/prompt
echo '{"method":"session/update","params":{"sessionId":"fresh","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"working"}}}}'
echo '{"method":"session/update","params":{"sessionId":"fresh","update":{"sessionUpdate":"tool_call","content":[]}}}'
echo '{"method":"session/update","params":{"sessionId":"fresh","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"done"}}}}'
reply '"result":{"stopReason":"end_turn"}'
`, protocol.AgentSessionConfig{Model: &model, ThinkingOptionID: &thinking, ModeID: &mode})
	events := s.Subscribe()
	result, err := s.Run(t.Context(), "do work", nil, nil, "")
	if err != nil || result.FinalText != "done" {
		t.Fatalf("got %+v, %v", result, err)
	}
	_ = s.Close()
	for event := range events {
		if _, ok := event.Event.(agent.ProviderActivity); ok {
			return
		}
	}
	t.Fatal("missing activity for the stall monitor")
}

func TestScheduledKimiSelection(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("HOME", dir)
	t.Setenv("PATH", dir)
	t.Setenv("KIMI_CODE_PATH", "")
	client := NewClient("/usr/bin/false", slog.Default())
	if client.ScheduledClient() != client {
		t.Fatal("expected legacy client when only Wire is installed")
	}
	if err := os.Symlink("/usr/bin/false", filepath.Join(dir, "kimi")); err != nil {
		t.Fatal(err)
	}
	if client.ScheduledClient() != client {
		t.Fatal("expected Wire for an alias of the same binary")
	}
	t.Setenv("KIMI_CODE_PATH", filepath.Join(dir, "missing"))
	if err := client.ScheduledClient().IsAvailable(t.Context()); err == nil {
		t.Fatal("must not ignore an invalid override")
	}
	t.Setenv("KIMI_CODE_PATH", "relative/path")
	if err := client.ScheduledClient().IsAvailable(t.Context()); err == nil {
		t.Fatal("relative override accepted")
	}
}

// A reply acknowledging background work is not its result. The ACP server
// sends a usage boundary after each subsequent notification turn.
func TestScheduledKimiBackgroundNotifications(t *testing.T) {
	const started = yoloThenPrompt + `
update() { printf '{"method":"session/update","params":{"sessionId":"fresh","update":%s}}\n' "$1"; }
progress() { update '{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"started"}}'; }
boundary() { update '{"sessionUpdate":"usage_update","used":200,"size":1000}'; }
background() {
  update '{"sessionUpdate":"tool_call","toolCallId":"'"$1"'","status":"pending","kind":"execute"}'
  update '{"sessionUpdate":"tool_call_update","toolCallId":"'"$1"'","status":"in_progress","rawInput":{"run_in_background":true}}'
}
background first
`
	const end = `
progress
reply '"result":{"stopReason":"end_turn"}'
boundary
`
	const final = `
update '{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"done"}}'
boundary
`
	for _, tc := range []struct{ name, script, want string }{
		{"delayed", end + final, "done"},
		{"two tasks", "background second\n" + end + "progress\nboundary\n" + final, "done"},
		{"duplicate boundary", "background second\n" + end + "boundary\nprogress\nboundary\n" + final, "done"},
		{"coalesced replies", "background second\n" + end + `update '{"sessionUpdate":"usage_update","used":225,"size":1000}'` + final, "done"},
		{"repeated background update", end + `update '{"sessionUpdate":"tool_call_update","toolCallId":"first","status":"in_progress","rawInput":{"run_in_background":true}}'` + final, "done"},
		{"nested", end + "background nested\nprogress\nboundary\n" + final, "done"},
		{"already finished", `update '{"sessionUpdate":"tool_call_update","toolCallId":"first","status":"completed"}'` + end, "started"},
		{"lost session", end, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := scheduledKimi(t, started+tc.script, protocol.AgentSessionConfig{})
			result, err := s.Run(t.Context(), "test", nil, nil, "")
			if tc.want == "" {
				if err == nil || result != nil {
					t.Fatal("accepted a progress message on disconnect")
				}
			} else if err != nil || result.FinalText != tc.want {
				t.Fatalf("got %+v, %v, want %q", result, err, tc.want)
			}
		})
	}
}
