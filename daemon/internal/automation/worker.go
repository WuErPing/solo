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
	"syscall"
	"time"

	"github.com/google/uuid"

	"github.com/WuErPing/solo/protocol"
)

type RunResult struct {
	Activity *protocol.TaskActivity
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
	dir := WorkerDir(home, req.Token)
	// Standby dispatchers can supply a fresh token without a local claim.
	if _, err := os.Stat(filepath.Join(dir, "lock")); errors.Is(err, os.ErrNotExist) {
		if err := StageWorker(home, req); err != nil {
			return err
		}
	}
	return launchWorker(dir, req.Token, false)
}

var errWorkerBusy = errors.New("worker is already running")

// Reacquire the original lock before inspecting a restart ticket. Only a
// matching persisted claim may call this, never a directory scan.
func launchWorker(dir, token string, restart bool) error {
	lock, err := os.OpenFile(filepath.Join(dir, "lock"), os.O_RDWR, 0600)
	if err != nil {
		return err
	}
	defer func() { _ = lock.Close() }()
	bin, err := os.Executable()
	if err != nil {
		return err
	}
	cmd := exec.Command(bin, "--idea-worker")
	if err = prepareWorker(cmd, lock); err != nil {
		if errors.Is(err, syscall.EWOULDBLOCK) {
			return errWorkerBusy
		}
		return err
	}
	data, err := launchTicket(dir, token, restart)
	if err != nil {
		return err
	}
	cmd.Stdin = bytes.NewReader(data)
	if err = cmd.Start(); err != nil {
		return err
	}
	go func() { _ = cmd.Wait() }()
	return nil
}

func launchTicket(dir, token string, restart bool) ([]byte, error) {
	c, err := readCheckpoint(dir, token)
	if err != nil {
		return nil, err
	}
	if c.Starts >= maxWorkerStarts || (!restart && c.Starts != 0) {
		return nil, errors.New("worker launch limit reached")
	}
	if _, err = os.Stat(filepath.Join(dir, "result.json")); !errors.Is(err, os.ErrNotExist) {
		return nil, errors.New("worker result exists or cannot be read")
	}
	if _, err = os.Stat(filepath.Join(dir, "stop")); err == nil {
		return nil, context.Canceled
	} else if !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	data, req, err := c.ticket()
	if err != nil {
		return nil, err
	}
	if err := req.validateStart(time.Now(), restart && c.Count == 0); err != nil {
		return nil, err
	}
	c.Recovering = restart
	c.Starts++
	if err = c.commit(); err != nil {
		return nil, err
	}
	return data, nil
}

func (req WorkerRequest) validateStart(now time.Time, unstarted bool) error {
	if !req.Deadline.IsZero() && !now.Before(req.Deadline) {
		return context.DeadlineExceeded
	}
	if unstarted && !req.End.IsZero() && !now.Before(req.End) {
		return errors.New("start window closed before recovery")
	}
	if unstarted && req.Legacy && req.Job.ExpiresAt != nil && *req.Job.ExpiresAt != "" {
		end, err := time.Parse(time.RFC3339, *req.Job.ExpiresAt)
		if err != nil || !now.Before(end) {
			return errors.New("schedule expired before recovery")
		}
	}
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
	result.Activity = ReadActivity(dir)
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
	ctx = startTelemetry(ctx, dir)
	defer finishTelemetry(ctx)
	var err error
	ctx, err = withCheckpoint(ctx, dir, req.Token)
	if err != nil {
		msg := err.Error()
		return RunResult{Error: &msg}
	}
	if Recovering(ctx) {
		Report(ctx, "recovering")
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
	var result RunResult
	if req.Loop == nil && (req.Legacy || req.Plan.Attempts == 0) {
		result, err = Step(ctx, "executing", func() RunResult { return turn(ctx, dir, req) })
		if err != nil {
			result = RunResult{Error: new(err.Error())}
		}
	} else {
		// Verified tasks and loops checkpoint each provider call and check.
		result = turn(ctx, dir, req)
	}
	if stopped() {
		result.Stopped = true
	} else if ctx.Err() != nil {
		msg := ctx.Err().Error()
		result.Error = &msg
		result.Output = nil
	}
	return result
}

// WaitWorker watches the original child. After a crash, launchWorker may
// continue from durable replies, never from an unacknowledged operation.
// A canceled watcher detaches, preserving the claim and eventual report.
func WaitWorker(ctx context.Context, home, token string, progress func(string)) (report WorkerResult, ready bool) {
	if !ValidToken(token) || home == "" {
		return interrupted("Invalid worker identity."), true
	}
	dir := WorkerDir(home, token)
	// Preserve the last confirmed phase on an abrupt process exit too.
	defer func() {
		if ready && report.Result.Activity == nil {
			report.Result.Activity = ReadActivity(dir)
		}
	}()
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
				if ctx.Err() != nil {
					return WorkerResult{}, false
				}
				if result, done := recoverWorker(dir, token); done {
					return result, true
				}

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

// A competing watcher may already have resumed a process. In that case
// continue observing the lease, leaving both ownership and state intact.
func recoverWorker(dir, token string) (WorkerResult, bool) {
	err := launchWorker(dir, token, true)
	switch {
	case err == nil, errors.Is(err, errWorkerBusy):
		return WorkerResult{}, false
	case errors.Is(err, context.Canceled):
		return WorkerResult{Result: RunResult{Stopped: true}, FinishedAt: time.Now().UTC()}, true
	case errors.Is(err, context.DeadlineExceeded):
		return WorkerResult{Result: RunResult{Error: new(err.Error())}, FinishedAt: time.Now().UTC()}, true
	case errors.Is(err, os.ErrNotExist):
		return interrupted("Worker exited without a checkpoint. Check for partial changes before retrying."), true
	default:
		return interrupted("Cannot safely resume worker: " + err.Error()), true
	}
}

func interrupted(reason string) WorkerResult {
	return WorkerResult{Interrupted: true, Result: RunResult{Error: &reason}, FinishedAt: time.Now().UTC()}
}
