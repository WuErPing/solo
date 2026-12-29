package automation

import (
	"context"
	"log/slog"
	"path/filepath"
	"sync"
	"time"

	"github.com/WuErPing/solo/protocol"
)

type telemetryKey struct{}

type telemetry struct {
	mu         sync.Mutex
	data       protocol.TaskActivity
	dir        string
	stop, done chan struct{}
}

func ReadActivity(dir string) *protocol.TaskActivity {
	var a protocol.TaskActivity
	if readJSON(filepath.Join(dir, "activity.json"), &a) != nil || a.HeartbeatAt == "" {
		return nil
	}
	return &a
}

// A healthy process may be waiting for an unresponsive provider. Only an
// actual event or phase change advances ProgressAt. Never log event content.
func startTelemetry(ctx context.Context, dir string) context.Context {
	t := &telemetry{dir: dir, stop: make(chan struct{}), done: make(chan struct{})}
	if a := ReadActivity(dir); a != nil {
		t.data = *a
	}
	ctx = context.WithValue(ctx, telemetryKey{}, t)
	Report(ctx, "starting")
	t.flush()
	go func() {
		defer close(t.done)
		tick := time.NewTicker(10 * time.Second)
		defer tick.Stop()
		for {
			select {
			case <-t.stop:
				t.flush()
				return
			case <-ctx.Done():
				t.flush()
				return
			case <-tick.C:
				t.flush()
			}
		}
	}()
	return ctx
}

func finishTelemetry(ctx context.Context) {
	t := ctx.Value(telemetryKey{}).(*telemetry)
	close(t.stop)
	<-t.done
}

func (t *telemetry) flush() {
	t.mu.Lock()
	t.data.HeartbeatAt = time.Now().UTC().Format(time.RFC3339)
	data := t.data
	t.mu.Unlock()
	if err := Save(filepath.Join(t.dir, "activity.json"), data); err != nil {
		slog.Warn("cannot save task heartbeat", "error", err)
	}
}

func Report(ctx context.Context, phase string) {
	if t, ok := ctx.Value(telemetryKey{}).(*telemetry); ok {
		t.mu.Lock()
		t.record(phase)
		t.mu.Unlock()
	}
}

func (t *telemetry) record(phase string) {
	a := &t.data
	a.ProgressAt = time.Now().UTC().Format(time.RFC3339)
	if a.Phase == phase || phase == "" {
		return
	}
	a.Phase = phase
	if phase == "recovering" {
		a.Recoveries++
	}
	a.Events = append(a.Events, protocol.TaskEvent{At: a.ProgressAt, Phase: phase})
	if len(a.Events) > 64 {
		a.Events = a.Events[1:]
	}
}

func ProviderEvent(ctx context.Context, background *bool) {
	if t, ok := ctx.Value(telemetryKey{}).(*telemetry); ok {
		t.mu.Lock()
		defer t.mu.Unlock()
		phase := ""
		if background != nil && *background {
			phase = "waiting for background"
		} else if background != nil && t.data.Phase == "waiting for background" {
			phase = "executing"
		}
		t.record(phase)
		t.data.ProviderAt = t.data.ProgressAt
	}
}

// Advisory only. Slow tasks keep their worker, lock and original deadline.
func CheckHealth(a *protocol.TaskActivity, now time.Time, idle time.Duration) {
	if a == nil {
		return
	}
	if idle <= 0 {
		idle = 15 * time.Minute
	}
	heart, _ := time.Parse(time.RFC3339, a.HeartbeatAt)
	progress, _ := time.Parse(time.RFC3339, a.ProgressAt)
	a.Warning = ""
	if now.Sub(heart) > time.Minute {
		a.Warning = "Worker heartbeat overdue"
	} else if now.Sub(progress) > idle {
		a.Warning = "No recent progress. Check the running task."
	}
}
