package agentdiscovery

import (
	"path/filepath"
	"regexp"
	"strings"
)

var (
	kimiDir        = regexp.MustCompile(`^[0-9a-fA-F]{16,64}$`)
	version        = regexp.MustCompile(`^v?[0-9]+(\.[0-9]+){1,4}$`)
	versionSuffix  = regexp.MustCompile(`-v?[0-9]+(\.[0-9]+){1,4}$`)
	runtimePattern = regexp.MustCompile(`^(node(js)?|python|pypy|bun)([0-9]+(\.[0-9]+)?)?$`)
	codexBinary    = regexp.MustCompile(`^codex-(aarch64|x86_64)-(apple-darwin|unknown-linux-(gnu|musl))$`)
	modelPattern   = regexp.MustCompile(`^[A-Za-z0-9][a-zA-Z0-9._+-]{0,63}(/[a-zA-Z0-9][a-zA-Z0-9._+-]{0,95})?(:[a-zA-Z0-9._+-]{1,32})?$`)
	secretPrefix   = regexp.MustCompile(`(?i)^(sk[-_]|gh[pousr]_|github_pat_|xox[bpar]-|bearer|token[-_]|AKIA)`)
	uuidPattern    = regexp.MustCompile(`(?i)^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)
	openCodeID     = regexp.MustCompile(`^ses_[a-zA-Z0-9]{10,64}$`)
)

func binaryName(base string) string {
	base = strings.ToLower(base)
	if codexBinary.MatchString(base) {
		return "codex"
	}
	switch name := versionSuffix.ReplaceAllString(base, ""); name {
	case "codex", "claude", "opencode", "pi", "kimi", "gemini", "aider":
		return name
	case "kimi-cli", "kimi_cli":
		return "kimi"
	case "qoder", "qodercli", "qoder-cli":
		return "qodercli"
	case "cursor", "cursor-agent":
		return "cursor"
	}
	return ""
}

func runtimeName(name string) bool { return runtimePattern.MatchString(strings.ToLower(name)) }

// Inspect only the executable, or a runtime's script/module position.
// Searching the full command line would turn prompts and shell history
// into apparent agent processes.
func identify(exe string, argv []string) candidate {
	var c candidate
	if len(argv) == 0 || strings.Contains(exe, ".app/Contents/MacOS/") {
		return c
	}
	name := filepath.Base(exe)
	c.Provider = binaryName(name)
	args := argv[1:]
	if runtimeName(name) {
		// Node CLIs such as Pi overwrite argv with process.title. Only an
		// exact title is usable. Remaining bytes no longer represent options.
		if title := binaryName(argv[0]); title != "" {
			c.Provider = title
			return c
		}
		c.wrapper = true
		c.Provider, args = script(args)
	} else if version.MatchString(name) && strings.HasSuffix(filepath.Dir(exe), "/claude/versions") {
		c.Provider = "claude"
	}
	if c.Provider != "" {
		c.options(args)
	}
	return c
}

func script(args []string) (string, []string) {
	for len(args) > 0 {
		path := args[0]
		args = args[1:]
		switch path {
		case "-u", "-B", "-I", "-E", "-s", "-m", "--no-warnings", "--enable-source-maps", "--":
			continue
		case "-r", "--require", "--import":
			if len(args) > 0 {
				args = args[1:]
			}
			continue
		}
		if strings.HasPrefix(path, "-") {
			break
		}
		switch {
		case strings.HasSuffix(path, "/@anthropic-ai/claude-code/cli.js"):
			return "claude", args
		case strings.HasSuffix(path, "/pi-coding-agent/dist/cli.js"):
			return "pi", args
		case strings.HasSuffix(path, "/@google/gemini-cli/dist/index.js"):
			return "gemini", args
		case path == "kimi_cli.cli":
			return "kimi", args
		}
		name := filepath.Base(path)
		switch ext := filepath.Ext(path); ext {
		case ".js", ".mjs", ".cjs", ".py":
			name = strings.TrimSuffix(name, ext)
		}
		return binaryName(name), args
	}
	return "", nil
}

var flags = map[string]bool{
	"--mode": true, "--sandbox": true, "--work-dir": true, "--tools": true, "--thinking": true, "--cwd": true, "--cd": true, "-C": true,
	"--permission-mode": true, "--effort": true, "--output-format": true, "--input-format": true, "--config": true, "--profile": true, "--provider": true,
	"--wire": false, "--yolo": false, "--plan": false, "--verbose": false, "--print": false, "--include-partial-messages": false,
	"--json": false, "--skip-git-repo-check": false, "--ephemeral": false, "--dangerously-skip-permissions": false, "--full-auto": false,
	"--model": true, "-m": true, "--session": true, "--session-id": true, "--resume": true, "-s": true, "-p": true,
}

func (c *candidate) options(args []string) {
	for len(args) > 0 {
		arg := args[0]
		args = args[1:]
		switch arg {
		case "app-server", "mcp-server", "mcp", "serve", "web", "auth", "login", "logout", "completion", "usage", "config", "models", "doctor", "update", "upgrade", "--help", "--version", "-h", "-V", "--mcp", "--chrome-native-host":
			c.Provider = ""
			return
		case "exec", "run", "chat":
			continue
		case "resume":
			if c.Provider != "codex" || len(args) == 0 {
				return
			}
			c.NativeID = safeSession(c.Provider, args[0])
			if c.NativeID == "" {
				return
			}
			args = args[1:]
			continue
		}
		name, value, inline := strings.Cut(arg, "=")
		needsValue, known := flags[name]
		if !known {
			return
		}
		if !inline && needsValue {
			if len(args) == 0 {
				return
			}
			value, args = args[0], args[1:]
		}
		c.option(name, value)
	}
}

func (c *candidate) option(name, value string) {
	switch name {
	case "--model", "-m":
		if modelPattern.MatchString(value) && !secretPrefix.MatchString(value) {
			c.Model = value
		}
	case "--session", "--session-id", "--resume":
		c.NativeID = safeSession(c.Provider, value)
	case "-s":
		if c.Provider == "opencode" {
			c.NativeID = safeSession(c.Provider, value)
		}
	}
}

func safeSession(provider, value string) string {
	if uuidPattern.MatchString(value) || provider == "opencode" && openCodeID.MatchString(value) {
		return value
	}
	if provider == "pi" && filepath.IsAbs(value) {
		return fileID(provider, value)
	}
	return ""
}

func fileID(provider, path string) string {
	base := filepath.Base(path)
	if !strings.HasSuffix(base, ".jsonl") {
		return ""
	}
	name := strings.TrimSuffix(base, ".jsonl")
	switch provider {
	case "kimi":
		dir := filepath.Dir(path)
		pathKey := filepath.Dir(dir)
		if (name != "wire" && name != "context") || !kimiDir.MatchString(filepath.Base(pathKey)) || !strings.HasSuffix(filepath.Dir(pathKey), "/.kimi/sessions") {
			return ""
		}
		name = filepath.Base(dir)
		if len(name) != 36 {
			return ""
		}
	case "codex":
		if !strings.Contains(path, "/.codex/sessions/") || !strings.HasPrefix(name, "rollout-") {
			return ""
		}
	case "pi":
		if !strings.Contains(path, "/.pi/agent/sessions/") {
			return ""
		}
	case "claude":
		if !strings.Contains(path, "/.claude/projects/") || len(name) != 36 {
			return ""
		}
	default:
		return ""
	}
	if len(name) < 36 {
		return ""
	}
	id := name[len(name)-36:]
	if !uuidPattern.MatchString(id) {
		return ""
	}
	return id
}

func (c *candidate) observeFile(path string) {
	if c.conflict || c.NativeID != "" && !c.fromFile {
		return
	}
	id := fileID(c.Provider, path)
	if id == "" {
		return
	}
	if c.NativeID != "" && c.NativeID != id {
		c.NativeID, c.conflict = "", true
		return
	}
	c.NativeID, c.fromFile = id, true
}

// CanResume accepts only native session identifiers supported by Solo's
// resume adapters. Never treat a path, alias, or "last" as an identifier.
func CanResume(provider, id string) bool {
	switch provider {
	case "opencode":
		return openCodeID.MatchString(id)
	case "codex", "kimi", "pi", "claude":
		return uuidPattern.MatchString(id)
	default:
		return false
	}
}
