// Package hostpath resolves paths on the machine running the daemon.
package hostpath

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// ExpandHome expands only the daemon user's ~ and ~/ prefixes, never shell expressions.
func ExpandHome(path string) (string, error) {
	if path != "~" && !strings.HasPrefix(path, "~/") {
		return path, nil
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return "", fmt.Errorf("resolve home directory on this host: %w", err)
	}
	return filepath.Join(home, strings.TrimPrefix(path, "~")), nil
}

// StoredDir repairs old paths stored verbatim by the project picker. Keep the
// original when the home or target is unavailable (e.g. an unmounted volume).
func StoredDir(path string) string {
	expanded, err := ExpandHome(path)
	if err != nil || expanded == path {
		return path
	}
	if info, err := os.Stat(expanded); err == nil && info.IsDir() {
		return expanded
	}
	return path
}
