//go:build unix

package qoder

import (
	"context"
	_ "embed"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/WuErPing/solo/usage/provider"
)

//go:embed cli.mjs
var cliScript string

// npm prepends project executables to PATH. Use host installations for both
// programs, and give the child the same search path.
func hostPath(home string) []string {
	var dirs []string
	for _, dir := range filepath.SplitList(os.Getenv("PATH")) {
		dir = filepath.Clean(dir)
		if filepath.IsAbs(dir) && !strings.Contains(strings.ToLower(dir)+"/", "/node_modules/") {
			dirs = append(dirs, dir)
		}
	}
	return append(dirs, filepath.Join(home, ".local", "bin"))
}

func findProgram(dirs []string, name string) string {
	for _, dir := range dirs {
		if path, err := exec.LookPath(filepath.Join(dir, name)); err == nil {
			return path
		}
	}
	return ""
}

func fetchCLI(ctx context.Context) (*provider.Snapshot, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return nil, fmt.Errorf("qoder: cannot locate home directory")
	}
	dir := filepath.Join(home, ".solo", "qoder-sdk")
	if _, err := os.Stat(filepath.Join(dir, "node_modules", "@qoder-ai", "qoder-agent-sdk", "package.json")); err != nil {
		return nil, fmt.Errorf("qoder: install the Qoder Agent SDK under ~/.solo/qoder-sdk (see docs/configuration.md)")
	}
	dirs := hostPath(home)
	cli := findProgram(dirs, "qodercli")
	if cli == "" {
		return nil, fmt.Errorf("qoder: install qodercli and sign in")
	}
	node := findProgram(dirs, "node")
	if node == "" {
		return nil, fmt.Errorf("qoder: Node.js 18+ is required for qodercli authentication")
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, node, "--input-type=module", "--eval", cliScript, cli)
	cmd.Dir = dir
	// Keep other provider credentials and Node preload hooks out of the SDK.
	cmd.Env = []string{"PATH=" + strings.Join(dirs, string(os.PathListSeparator))}
	for _, name := range []string{
		"HOME", "TMPDIR", "LANG", "USER", "XDG_CONFIG_HOME", "XDG_DATA_HOME",
		"HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "https_proxy", "http_proxy", "no_proxy",
		"SSL_CERT_FILE", "SSL_CERT_DIR", "NODE_EXTRA_CA_CERTS",
	} {
		if value, ok := os.LookupEnv(name); ok {
			cmd.Env = append(cmd.Env, name+"="+value)
		}
	}
	// A deadline can fire while the SDK is still starting the CLI. Stop
	// the whole isolated group, even before a daemon handle is available.
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error { return syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL) }
	cmd.WaitDelay = time.Second
	out, err := cmd.Output()
	if ctx.Err() != nil {
		return nil, fmt.Errorf("qoder: local quota lookup interrupted, retry refresh: %w", ctx.Err())
	}
	if err != nil {
		// SDK errors and subprocess stderr can include account details.
		return nil, fmt.Errorf("qoder: local quota lookup failed, check qodercli status and SDK installation")
	}
	return parseCLI(out)
}

type cliCredits struct {
	Used  *float64 `json:"used"`
	Total float64  `json:"total"`
	Unit  string   `json:"unit"`
}

func parseCLI(data []byte) (*provider.Snapshot, error) {
	var usage struct {
		Plan  cliCredits `json:"plan"`
		AddOn cliCredits `json:"addOn"`
	}
	if json.Unmarshal(data, &usage) != nil {
		return nil, fmt.Errorf("qoder: invalid local quota response")
	}
	s := &provider.Snapshot{Provider: "qoder", FetchedAt: time.Now()}
	add := func(name, label string, b cliCredits) {
		if b.Total <= 0 || b.Used == nil || *b.Used < 0 {
			return
		}
		if b.Unit == "" {
			b.Unit = "credits"
		}
		q := provider.Quota{Name: name, Label: label, Used: b.Used, Limit: &b.Total, Unit: b.Unit}
		computePct(&q)
		s.Quotas = append(s.Quotas, q)
	}
	add("plan_credits", "Plan Credits", usage.Plan)
	add("resource_package_credits", "Resource Package", usage.AddOn)
	if len(s.Quotas) == 0 {
		return nil, fmt.Errorf("qoder: no personal credits available, check qodercli status")
	}
	return s, nil
}
