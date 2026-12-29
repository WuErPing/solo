package automation

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/WuErPing/solo/protocol"
)

// WakeAt asks for a single wake a minute before the next known start. An
// overdue task is handled immediately by the dispatcher, never by the RTC.
func WakeAt(rows []protocol.TaskSummary, now time.Time) time.Time {
	var next time.Time
	for _, row := range rows {
		if row.Status != "queued" && row.Status != "waiting" {
			continue
		}
		due, err := time.Parse(time.RFC3339, row.NextAt)
		if err != nil || !due.After(now) {
			continue
		}
		if next.IsZero() || due.Before(next) {
			next = due
		}
	}
	if next.Sub(now) > time.Minute {
		return next.Add(-time.Minute)
	}
	return next
}

var errAlarmInUse = errors.New("RTC alarm already in use")

func writeRTC(path string, next time.Time, previous int64) error {
	raw, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	alarm := strings.TrimSpace(string(raw))
	write := func(value int64) error {
		f, err := os.OpenFile(path, os.O_WRONLY, 0)
		if err != nil {
			return err
		}
		defer func() { _ = f.Close() }()
		_, err = fmt.Fprintln(f, value)
		return err
	}
	if alarm != "" && alarm != "0" {
		if alarm != strconv.FormatInt(previous, 10) {
			return errAlarmInUse
		}
		if err = write(0); err != nil {
			return err
		}
	}
	if next.IsZero() {
		return nil
	}
	return write(next.Unix())
}

type WakeTimer struct {
	home     string
	previous time.Time
	retryAt  time.Time
}

func NewWakeTimer(home string) *WakeTimer {
	w := &WakeTimer{home: home}
	_ = readJSON(filepath.Join(home, "task-wake.json"), &w.previous)
	return w
}

func (w *WakeTimer) Reconcile(ctx context.Context, next time.Time) error {
	if w.previous.Equal(next) || time.Now().Before(w.retryAt) {
		return nil
	}
	w.retryAt = time.Now().Add(time.Minute)
	switch runtime.GOOS {
	case "darwin":
		if err := w.pmset(ctx, next); err != nil {
			return err
		}
	case "linux":
		if err := writeRTC("/sys/class/rtc/rtc0/wakealarm", next, w.previous.Unix()); err != nil {
			return err
		}
	default:
		return errors.New("system wake is unsupported on this host")
	}
	w.retryAt = time.Time{}
	w.previous = next
	return Save(filepath.Join(w.home, "task-wake.json"), next)
}

func (w *WakeTimer) pmset(ctx context.Context, next time.Time) error {
	run := func(at time.Time, cancel bool) error {
		args := []string{"schedule"}
		if cancel {
			args = append(args, "cancel")
		}
		args = append(args, "wakeorpoweron", at.Local().Format("01/02/06 15:04:05"), "com.solo.scheduler")
		return exec.CommandContext(ctx, "/usr/bin/pmset", args...).Run()
	}
	if w.previous.After(time.Now()) {
		if err := run(w.previous, true); err != nil {
			return fmt.Errorf("cancel Solo wake: %w", err)
		}
		w.previous = time.Time{}
	}
	if next.IsZero() {
		return nil
	}
	return run(next, false)
}
