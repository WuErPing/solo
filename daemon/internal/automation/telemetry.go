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
	t.appendEvent(a.ProgressAt, phase)
}

func (t *telemetry) appendEvent(at, phase string) {
	a := &t.data
	a.Events = append(a.Events, protocol.TaskEvent{At: at, Phase: phase})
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

// A diagnostic is an advisory read, never evidence of completion or a
// heartbeat from the provider. Probe at most once per period of no progress.
func startDiagnostics(ctx context.Context, v *RunVerification) func() {
	t, _ := ctx.Value(telemetryKey{}).(*telemetry)
	if t == nil || v.DiagnosticCheck == "" {
		return func() {}
	}
	ctx, cancel := context.WithCancel(ctx)
	done := make(chan struct{})
	go func() {
		defer close(done)
		tick := time.NewTicker(15 * time.Second)
		defer tick.Stop()
		idle := time.Duration(v.IdleMinutes) * time.Minute
		if idle == 0 {
			idle = 15 * time.Minute
		}
		last := ""
		for {
			select {
			case <-ctx.Done():
				return
			case now := <-tick.C:
				t.mu.Lock()
				at := t.data.ProgressAt
				t.mu.Unlock()
				when, err := time.Parse(time.RFC3339, at)
				if err != nil || at == last || now.Sub(when) < idle {
					continue
				}
				last = at
				t.diagnose(ctx, v)
			}
		}
	}()
	return func() { cancel(); <-done }
}

func (t *telemetry) diagnose(ctx context.Context, v *RunVerification) {
	st := verificationState{RunVerification: v}
	phase := "diagnostic passed"
	if _, err := st.check(ctx, "diagnostic", v.DiagnosticCheck); err != nil {
		phase = "diagnostic failed"
	}
	if ctx.Err() != nil {
		return
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	t.appendEvent(time.Now().UTC().Format(time.RFC3339), phase)
}
