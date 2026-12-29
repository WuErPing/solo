package server

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/WuErPing/solo/daemon/internal/config"
)

func TestTaskDatabaseLifecycle(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("SOLO_HOME", home)
	cfg := &config.Config{SoloHome: home, ServerID: "test"}
	standby := filepath.Join(home, "standby.json")
	if err := os.WriteFile(standby, []byte("{}"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := NewDaemon(cfg, newTestLogger()); err == nil || !strings.Contains(err.Error(), "standby") {
		t.Fatal("expected configuration error", err)
	}
	if err := os.Remove(standby); err != nil {
		t.Fatal(err)
	}
	d, err := NewDaemon(cfg, newTestLogger())
	if err != nil {
		t.Fatal(err)
	}
	if _, err = d.scheduleStore.History("idea", "missing", 0, 1); err != nil {
		t.Fatal(err)
	}
	if err = d.Stop(t.Context()); err != nil {
		t.Fatal(err)
	}
	if _, err = d.scheduleStore.History("idea", "missing", 0, 1); err == nil {
		t.Fatal("database still open")
	}
}
