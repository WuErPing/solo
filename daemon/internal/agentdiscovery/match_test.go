package agentdiscovery

import (
	"strings"
	"testing"
)

const session = "019afbb3-7b9b-7f23-8253-97cff30f4012"

func TestIdentifyAtExecutablePosition(t *testing.T) {
	for _, tc := range []struct {
		exe                     string
		args                    []string
		provider, model, native string
	}{
		{"/usr/local/bin/codex", []string{"codex", "-m", "gpt-5.4", "exec", "resume", session, "secret"}, "codex", "gpt-5.4", session},
		{"/opt/homebrew/bin/node", []string{"node", "/usr/local/lib/node_modules/@openai/codex/bin/codex.js", "resume", session}, "codex", "", session},
		{"/usr/bin/node", []string{"node", "--no-warnings", "/project path/node_modules/@mariozechner/pi-coding-agent/dist/cli.js", "--model=anthropic/claude-sonnet-4", "--session", session}, "pi", "anthropic/claude-sonnet-4", session},
		{"/opt/python3.13", []string{"python3", "-m", "kimi_cli", "--wire", "--session=" + session}, "kimi", "", session},
		{"/usr/bin/python", []string{"python", "/path with space/.venv/bin/kimi-cli", "--model", "kimi-k2"}, "kimi", "kimi-k2", ""},
		{"/opt/node", []string{"node", "/opt/.bin/opencode", "run", "-s", "ses_2a6b8459421bcd"}, "opencode", "", "ses_2a6b8459421bcd"},
		{"/bin/node", []string{"node", "/opt/node_modules/@anthropic-ai/claude-code/cli.js", "--resume", session, "--print", "hidden"}, "claude", "", session},
		{"/home/me/.local/share/claude/versions/2.1.4", []string{"claude", "--permission-mode", "acceptEdits", "--model", "sonnet"}, "claude", "sonnet", ""},
		{"/opt/qodercli-1.0.22", []string{"qodercli"}, "qodercli", "", ""},
		{"/usr/bin/cursor-agent", []string{"cursor-agent"}, "cursor", "", ""},
		{"/usr/bin/codex", []string{"codex", "exec", "--", "--model", "private"}, "codex", "", ""},
		{"/usr/bin/codex", []string{"codex", "exec", "hidden", "--model=private"}, "codex", "", ""},
		{"/usr/bin/claude", []string{"claude", "-p", "--model", "private"}, "claude", "", ""},
		{"/usr/bin/kimi", []string{"kimi", "--session", "/private/path", "--model", "sk-secret-token"}, "kimi", "", ""},
		{"/usr/bin/pi", []string{"pi", "--session", "/private/my notes.jsonl"}, "pi", "", ""},
		{"/usr/bin/claude", []string{"claude", "--resume", "private-chat-name", "--model", "https://user:secret@example.com"}, "claude", "", ""},
		{"/usr/bin/grep", []string{"grep", "kimi", "codex"}, "", "", ""},
		{"/usr/bin/bash", []string{"bash", "-c", "codex exec --model private"}, "", "", ""},
		{"/usr/bin/node", []string{"node", "-e", "claude"}, "", "", ""},
		{"/usr/bin/node", []string{"node", "/other/cli.js", "pi", "opencode"}, "", "", ""},
		{"/usr/bin/python", []string{"python", "-m", "pytest", "kimi"}, "", "", ""},
		{"/bin/sleep", []string{"codex", "30"}, "", "", ""},
		{"/bin/codex-helper", []string{"codex-helper"}, "", "", ""},
		{"/bin/codex", []string{"codex", "app-server", "--listen", "stdio://"}, "", "", ""},
		{"/bin/opencode", []string{"opencode", "serve"}, "", "", ""},
		{"/bin/kimi", []string{"kimi", "login"}, "", "", ""},
		{"/bin/claude", []string{"claude", "--version"}, "", "", ""},
		{"/bin/codex", []string{"codex", "mcp-server"}, "", "", ""},
		{"/Applications/Codex.app/Contents/MacOS/Codex", []string{"Codex"}, "", "", ""},
	} {
		p := identify(tc.exe, tc.args)
		if p.Provider != tc.provider || p.Model != tc.model || p.NativeID != tc.native {
			t.Errorf("classification for %s %q = %+v", tc.exe, tc.args, p)
		}
	}
}

func TestSessionPathsRequireKnownLocationAndSingleID(t *testing.T) {
	const timestamp = "2026-12-29T09-10-44-"
	for _, path := range []string{"/tmp/rollout-" + timestamp + session + ".jsonl", "/private/" + session + ".jsonl", "/tmp/.codex/sessions/secret.jsonl", "/tmp/.codex/sessions/rollout-" + timestamp + session + ".jsonl.bak"} {
		if fileID("codex", path) != "" {
			t.Error(path)
		}
	}
	p := candidate{Process: Process{Provider: "codex"}}
	path := "/home/user/.codex/sessions/2026/12/29/rollout-" + timestamp + session + ".jsonl"
	p.observeFile(path)
	if p.NativeID != session {
		t.Fatal(p.NativeID)
	}
	p.observeFile(strings.ReplaceAll(path, session, "5dbda9ca-b1db-47e5-8ec9-4cf2adb2d701"))
	p.observeFile(path)
	if p.NativeID != "" {
		t.Fatal("conflicting files must not select an arbitrary id")
	}
}

func TestNodeTitleDoesNotInterpretErasedArgv(t *testing.T) {
	c := identify("/bin/node", []string{"pi", "", "--model", "private"})
	if c.Provider != "pi" || c.Model != "" || c.NativeID != "" {
		t.Fatal("exact process title not recognized safely", c)
	}
	if identify("/bin/node", []string{"pi prompt words"}).Provider != "" {
		t.Fatal("accepted title text")
	}
}
