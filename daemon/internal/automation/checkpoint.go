package automation

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"hash/crc32"
	"net"
	"os"
	"path/filepath"
	"syscall"
	"time"
)

// One private journal per claimed worker. The directory lock serializes
// ownership across daemon crashes. A step number is reserved DURABLY before
// invoking a provider or shell command. A missing reply is ambiguous and can
// never authorize a second call. Keep large replies out of the journal head.
type checkpoint struct {
	Version      int
	Token        string
	Starts       int
	Count        int
	Recovering   bool
	RequestCRC   uint32
	PendingPhase string `json:"PendingPhase,omitempty"`
	missing      bool

	dir    string
	cursor int
}

type stepResult struct {
	Token  string
	Number int
	Phase  string
	Reply  json.RawMessage
}
type checkpointKey struct{}

const maxWorkerStarts = 4

var errUnknownOutcome = errors.New("worker exited during an external operation. Check for partial changes before retrying")

// StageWorker precedes the scheduler claim. Only a committed token can cause
// a launch. A crash between the claim and fork can therefore be recovered
// without guessing whether an old worker had already submitted a prompt.
func StageWorker(home string, req WorkerRequest) error {
	if !ValidToken(req.Token) || home == "" {
		return errors.New("invalid worker")
	}
	dir := WorkerDir(home, req.Token)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	lock, err := os.OpenFile(filepath.Join(dir, "lock"), os.O_CREATE|os.O_EXCL|os.O_RDWR, 0600)
	if err != nil {
		return err
	}
	_ = lock.Close()
	if err = stageRequest(dir, req); err != nil {
		CleanupWorker(home, req.Token)
	}
	return err
}

func stageRequest(dir string, req WorkerRequest) error {
	data, err := json.Marshal(req)
	if err != nil {
		return err
	}
	if len(data) > 1<<20 {
		return errors.New("worker request exceeds 1 MiB")
	}
	if err = Save(filepath.Join(dir, "request.json"), json.RawMessage(data)); err != nil {
		return err
	}
	return (&checkpoint{Version: 1, Token: req.Token, dir: dir, RequestCRC: crc32.ChecksumIEEE(data)}).commit()
}

func (c *checkpoint) ticket() ([]byte, WorkerRequest, error) {
	var req WorkerRequest
	data, err := os.ReadFile(filepath.Join(c.dir, "request.json"))
	if err != nil {
		return nil, req, err
	}
	data = bytes.TrimSpace(data)
	if len(data) > 1<<20 || crc32.ChecksumIEEE(data) != c.RequestCRC || json.Unmarshal(data, &req) != nil || req.Token != c.Token {
		return nil, req, errors.New("invalid worker ticket")
	}
	return data, req, nil
}

func (c *checkpoint) commit() error {
	if err := Save(filepath.Join(c.dir, "checkpoint.json"), c); err != nil {
		return err
	}
	// Force the rename (including the preceding reply, if any) to stable
	// storage before crossing a side-effect boundary.
	dir, err := os.Open(c.dir)
	if err != nil {
		return err
	}
	defer func() { _ = dir.Close() }()
	return dir.Sync()
}

func readJSON(path string, v any) error {
	b, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	return json.Unmarshal(b, v)
}

func (c *checkpoint) stepPath(n int) string {
	return filepath.Join(c.dir, fmt.Sprintf("step-%d.json", n))
}

func (c *checkpoint) reply(n int) (stepResult, error) {
	var result stepResult
	if err := readJSON(c.stepPath(n), &result); err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return result, errUnknownOutcome
		}
		return result, err
	}
	if result.Number != n || result.Token != c.Token || result.Phase == "" || len(result.Reply) == 0 || string(result.Reply) == "null" {
		return result, errUnknownOutcome
	}
	return result, nil
}

func readCheckpoint(dir, token string) (*checkpoint, error) {
	c := &checkpoint{dir: dir, Count: -1, Starts: -1}
	if err := readJSON(filepath.Join(dir, "checkpoint.json"), c); err != nil {
		return nil, err
	}
	if c.Token != token || c.Version != 1 || c.Count < 0 || c.Starts < 0 {
		return nil, errors.New("invalid worker checkpoint")
	}
	if c.Count > 0 {
		if _, err := c.reply(c.Count); err != nil {
			if !errors.Is(err, errUnknownOutcome) || !c.canInspectMissing() {
				return nil, err
			}
			c.missing = true
		}
	}
	return c, nil
}

// A recovery observer can inspect a missing provider receipt only. Never
// assume a corrupt receipt or an interrupted verification command is safe.
func (c *checkpoint) canInspectMissing() bool {
	if c.PendingPhase != "executing" {
		return false
	}
	if _, err := os.Stat(c.stepPath(c.Count)); !errors.Is(err, os.ErrNotExist) {
		return false
	}
	_, req, err := c.ticket()
	return err == nil && req.Verification != nil && req.Verification.RecoveryCheck != ""
}

func withCheckpoint(ctx context.Context, dir, token string) (context.Context, error) {
	c, err := readCheckpoint(dir, token)
	if err != nil {
		return nil, err
	}
	return context.WithValue(ctx, checkpointKey{}, c), nil
}

// Recovering includes an interrupted launch where the original runner may
// not have submitted any work. Re-check prerequisites on newly started calls.
func Recovering(ctx context.Context) bool {
	c, _ := ctx.Value(checkpointKey{}).(*checkpoint)
	return c != nil && c.Recovering
}

// Replaying means the next operation is already reserved. Never submit it again.
func Replaying(ctx context.Context) bool {
	c, _ := ctx.Value(checkpointKey{}).(*checkpoint)
	return c != nil && c.cursor < c.Count
}

// Step is sequential within a worker. On recovery it supplies saved replies
// in order until execution reaches the first unstarted operation. Callers
// must never issue an external action outside the callback or nest steps.
func Step[T any](ctx context.Context, phase string, call func() T) (T, error) {
	return guardedStep(ctx, phase, call, nil)
}

func guardedStep[T any](ctx context.Context, phase string, call, inspect func() T) (T, error) {
	var zero T
	if err := ctx.Err(); err != nil {
		return zero, err
	}
	c, _ := ctx.Value(checkpointKey{}).(*checkpoint)
	if c == nil {
		return call(), nil
	}
	c.cursor++
	if c.missing && c.cursor == c.Count {
		if inspect == nil || phase != c.PendingPhase {
			return zero, errUnknownOutcome
		}
		return saveStep(ctx, c, phase, inspect())
	}
	if c.cursor <= c.Count {
		saved, err := c.reply(c.cursor)
		if err != nil {
			return zero, err
		}
		if saved.Phase != phase {
			return zero, errors.New("worker checkpoint phase changed")
		}
		var value T
		if err := json.Unmarshal(saved.Reply, &value); err != nil {
			return zero, err
		}
		return value, nil
	}
	if _, err := os.Stat(filepath.Join(c.dir, "stop")); err == nil {
		return zero, context.Canceled
	} else if !errors.Is(err, os.ErrNotExist) {
		return zero, err
	}
	c.Count = c.cursor
	c.PendingPhase = phase
	if err := c.commit(); err != nil {
		return zero, err
	}
	Report(ctx, phase)
	if err := ctx.Err(); err != nil {
		return zero, err
	}
	return saveStep(ctx, c, phase, call())
}

func saveStep[T any](ctx context.Context, c *checkpoint, phase string, value T) (T, error) {
	var zero T
	data, err := json.Marshal(value)
	if err != nil {
		return zero, err
	}
	saved := stepResult{Token: c.Token, Number: c.Count, Phase: phase, Reply: data}
	if err := c.saveReply(ctx, saved); err != nil {
		return zero, err
	}
	c.missing = false
	return value, nil
}

// Keep the reply in memory until storage recovers. A transient write
// failure must never request another expensive or side-effecting turn.
func (c *checkpoint) saveReply(ctx context.Context, saved stepResult) error {
	for attempt := 0; ; attempt++ {
		err := Save(c.stepPath(saved.Number), saved)
		if err == nil {
			return nil
		}
		if _, statErr := os.Stat(filepath.Join(c.dir, "lock")); errors.Is(statErr, os.ErrNotExist) {
			return fmt.Errorf("worker directory removed: %w", err)
		}
		if attempt == 0 {
			Report(ctx, "saving result")
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(2 * time.Second):
		}
	}
}

// RetrySetup applies only to pre-submission operations. A transport error
// after sending a prompt (even a timeout) must never be retried here.
func RetrySetup[T any](ctx context.Context, create func() (T, error)) (T, error) {
	var zero T
	for attempt := 0; ; attempt++ {
		if err := ctx.Err(); err != nil {
			return zero, err
		}
		result, err := create()
		if err == nil || attempt >= 2 || !transientSetup(err) {
			return result, err
		}
		Report(ctx, "retrying")
		select {
		case <-ctx.Done():
			return zero, ctx.Err()
		case <-time.After(time.Second << attempt):
		}
	}
}

func transientSetup(err error) bool {
	var netErr net.Error
	return errors.Is(err, syscall.EAGAIN) || errors.Is(err, syscall.ENETUNREACH) || errors.Is(err, syscall.ECONNREFUSED) || errors.Is(err, syscall.ECONNRESET) || errors.As(err, &netErr) && netErr.Timeout()
}
