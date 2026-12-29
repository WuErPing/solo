package schedule

import (
	"path/filepath"
	"time"

	"github.com/WuErPing/solo/daemon/internal/automation"
	"github.com/WuErPing/solo/protocol"
)

// Load only a worker referenced by a running record. Activity is advisory,
// never evidence that a claim is safe to release or that a turn can replay.
func (s *Store) Activity(token, started string) *protocol.TaskActivity {
	if s.dataPath == "" || !automation.ValidToken(token) {
		return nil
	}
	a := automation.ReadActivity(automation.WorkerDir(filepath.Dir(s.dataPath), token))
	if a == nil {
		start, err := time.Parse(time.RFC3339, started)
		if err != nil || time.Since(start) < time.Minute {
			return nil
		}
		return &protocol.TaskActivity{Phase: "unknown", Warning: "Worker heartbeat unavailable"}
	}
	automation.CheckHealth(a, time.Now(), s.Projects().IdleThreshold())
	return a
}
func (s *Store) waitingReason(key string, deps []string) string {
	if !s.Projects().Ready(key, deps) {
		return "Waiting for successful prerequisites"
	}
	if s.Projects().Waiting(key) {
		return "Waiting for project or worker capacity"
	}
	return ""
}
