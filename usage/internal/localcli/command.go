// Package localcli runs quota queries using host-installed tools with a restricted environment.
package localcli

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

// npm prepends project executables to PATH. Use host installations for both
// programs, and give the child the same search path.
func hostPath(home string) []string {
	var dirs []string
	for _, dir := range filepath.SplitList(os.Getenv("PATH")) {
		dir = filepath.Clean(dir)
		if filepath.IsAbs(dir) && !strings.Contains(strings.ToLower(filepath.ToSlash(dir))+"/", "/node_modules/") {
			dirs = append(dirs, dir)
		}
	}
	return append(dirs, filepath.Join(home, ".local", "bin"))
}

// Find locates an installed executable outside npm's project bin directories.
func Find(home, name string) string {
	dirs := hostPath(home)
	for _, dir := range dirs {
		if path, err := exec.LookPath(filepath.Join(dir, name)); err == nil {
			return path
		}
	}
	return ""
}

// Command isolates a provider lookup from credentials and runtime hooks for other tools.
func Command(ctx context.Context, home, executable string, args ...string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, executable, args...)
	cmd.Dir = home
	dirs := hostPath(home)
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
	isolate(cmd)
	cmd.WaitDelay = time.Second
	return cmd
}
