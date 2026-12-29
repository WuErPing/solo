package automation

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"time"

	"github.com/google/uuid"

	"github.com/WuErPing/solo/protocol"
)

type RunResult struct {
	Attempts []protocol.TaskAttempt
	Loop     *protocol.LoopRecord
	Stopped  bool
	AgentID  *string
	Output   *string
	Error    *string
}

// WorkerRequest describes one claimed unit of work. The application owns the
// queue, while the child owns the entire execution, including verification.
type WorkerRequest struct {
	Token    string
	Plan     protocol.IdeaPlan
	End      time.Time
	Legacy   bool
	Loop     *protocol.LoopRecord
	Job      protocol.StoredSchedule
	Deadline time.Time
}

type WorkerResult struct {
	Interrupted bool
	Result      RunResult
	FinishedAt  time.Time
}

func WorkerDir(home, token string) string {
	return filepath.Join(home, "idea-runs", token)
}

func ValidToken(token string) bool {
	id, err := uuid.Parse(token)
	return err == nil && id.String() == token
}

func StartWorker(home string, req WorkerRequest) error {
	if !ValidToken(req.Token) || home == "" {
		return errors.New("invalid worker")
	}
	bin, err := os.Executable()
	if err != nil {
		return err
	}
	data, err := json.Marshal(req)
	if err != nil {
		return err
	}
	dir := WorkerDir(home, req.Token)
	if err = os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	lock, err := os.OpenFile(filepath.Join(dir, "lock"), os.O_CREATE|os.O_EXCL|os.O_RDWR, 0600)
	if err != nil {
		return err
	}
	defer func() { _ = lock.Close() }()
	cmd := exec.Command(bin, "--idea-worker")
	cmd.Stdin = bytes.NewReader(data)
	// Acquire before fork so there is no gap where a restarted host could
	// mistake a starting worker for a dead one. The last close unlocks.
	if err = prepareWorker(cmd, lock); err != nil {
		return err
	}
	if err = cmd.Start(); err != nil {
		return err
	}
	go func() { _ = cmd.Wait() }()
	return nil
}

func StopWorker(home, token string) error {
	if !ValidToken(token) || home == "" {
		return errors.New("invalid worker")
	}
	dir := WorkerDir(home, token)
	if _, err := os.Stat(filepath.Join(dir, "result.json")); err == nil {
		return errors.New("worker already finished. Waiting to save the result")
	}
	return Save(filepath.Join(dir, "stop"), true)
}

func CleanupWorker(home, token string) {
	if home != "" && ValidToken(token) {
		if err := os.RemoveAll(WorkerDir(home, token)); err != nil {
			slog.Warn("cannot remove completed task files", "error", err)
		}
	}
}

type WorkerTurn func(context.Context, string, WorkerRequest) RunResult

// ServeWorker is the internal child entry point. The request travels only
// over stdin and the inherited descriptor must refer to this exact run.
func ServeWorker(home string, turn WorkerTurn) error {
	var req WorkerRequest
	if err := json.NewDecoder(io.LimitReader(os.Stdin, 1<<20)).Decode(&req); err != nil || !ValidToken(req.Token) {
		return errors.New("invalid worker request")
	}
	dir := WorkerDir(home, req.Token)
	lock, err := inheritedLock(filepath.Join(dir, "lock"))
	if err != nil {
		return err
	}
	defer func() { _ = lock.Close() }()
	result := RunWorkerTurn(dir, req, turn)
	outcome := WorkerResult{Result: result, FinishedAt: time.Now().UTC()}
	for {
		err = Save(filepath.Join(dir, "result.json"), outcome)
		if err == nil {
			return nil
		}
		if _, statErr := os.Stat(filepath.Join(dir, "lock")); errors.Is(statErr, os.ErrNotExist) {
			return fmt.Errorf("worker directory removed: %w", err)
		}
		time.Sleep(2 * time.Second) // Retry only the write, never another turn.
	}
}

func RunWorkerTurn(dir string, req WorkerRequest, turn WorkerTurn) RunResult {
	ctx := context.Background()
	if !req.Deadline.IsZero() {
		var cancel context.CancelFunc
		ctx, cancel = context.WithDeadline(ctx, req.Deadline)
		defer cancel()
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	stopped := func() bool {
		_, err := os.Stat(filepath.Join(dir, "stop"))
		return err == nil
	}
	if stopped() {
		return RunResult{Stopped: true}
	}
	if ctx.Err() != nil {
		msg := ctx.Err().Error()
		return RunResult{Error: &msg}
	}
	go func() {
		ticker := time.NewTicker(250 * time.Millisecond)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				if stopped() {
					cancel()
					return
				}
			}
		}
	}()
	result := turn(ctx, dir, req)
	if stopped() {
		result.Stopped = true
	} else if ctx.Err() != nil {
		msg := ctx.Err().Error()
		result.Error = &msg
		result.Output = nil
	}
	return result
}

// WaitWorker observes the original child without resubmitting work. A
// canceled watcher detaches, preserving the claim and eventual report.
func WaitWorker(ctx context.Context, home, token string, progress func(string)) (WorkerResult, bool) {
	if !ValidToken(token) || home == "" {
		return interrupted("Invalid worker identity."), true
	}
	dir := WorkerDir(home, token)
	ticker := time.NewTicker(500 * time.Millisecond)
	defer ticker.Stop()
	for {
		alive, err := workerAlive(filepath.Join(dir, "lock"))
		// A process can exit after its last checkpoint but before writing
		// the final result. Collect even that last progress snapshot.
		if progress != nil {
			progress(dir)
		}
		if err == nil && !alive {
			b, readErr := os.ReadFile(filepath.Join(dir, "result.json"))
			var outcome WorkerResult
			switch {
			case errors.Is(readErr, os.ErrNotExist):
				return interrupted("Worker exited without a result. Check for partial changes before retrying."), true
			case readErr == nil:
				if json.Unmarshal(b, &outcome) != nil || outcome.FinishedAt.IsZero() {
					return interrupted("Invalid worker result. Check for partial changes before retrying."), true
				}
				return outcome, true
			}
		}
		// A temporary I/O error cannot prove that the worker is dead.
		select {
		case <-ctx.Done():
			return WorkerResult{}, false
		case <-ticker.C:
		}
	}
}

func interrupted(reason string) WorkerResult {
	return WorkerResult{Interrupted: true, Result: RunResult{Error: &reason}, FinishedAt: time.Now().UTC()}
}
