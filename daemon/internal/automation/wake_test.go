package automation

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/WuErPing/solo/protocol"
)

func TestWakeEarliestFutureSlotAndOwnership(t *testing.T) {
	now := time.Unix(2_000_000_000, 0).UTC()
	task := func(status string, delta time.Duration) protocol.TaskSummary {
		return protocol.TaskSummary{Status: status, NextAt: now.Add(delta).Format(time.RFC3339)}
	}
	due := WakeAt([]protocol.TaskSummary{task("paused", time.Minute), task("queued", -time.Hour), task("queued", time.Hour), task("waiting", time.Minute*4)}, now)
	if due.Sub(now) != time.Minute*3 {
		t.Fatal(due)
	}
	file := filepath.Join(t.TempDir(), "rtc")
	if err := os.WriteFile(file, []byte("2000000250\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := writeRTC(file, due, 0); err == nil {
		t.Fatal("replaced unrelated alarm")
	}
	data, err := os.ReadFile(file)
	if err != nil || string(data) != "2000000250\n" {
		t.Fatal("changed alarm")
	}
	if err := writeRTC(file, due, 2000000250); err != nil {
		t.Fatal(err)
	}
	if err := writeRTC(file, time.Time{}, 0); !errors.Is(err, errAlarmInUse) {
		t.Fatal(err)
	}
}
