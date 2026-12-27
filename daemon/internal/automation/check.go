package automation

import (
	"context"
	"os/exec"
	"time"
)

// Keep a bounded tail even when a build prints many megabytes.
type tail []byte

func (b *tail) Write(p []byte) (int, error) {
	const limit = 64 << 10
	n := len(p)
	if n >= limit {
		*b = append((*b)[:0], p[n-limit:]...)
	} else {
		if drop := len(*b) + n - limit; drop > 0 {
			*b = (*b)[drop:]
		}
		*b = append(*b, p...)
	}
	return n, nil
}

func Check(ctx context.Context, cwd, command string, timeout time.Duration) (int, string, string, error) {
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, "bash", "-c", command)
	cmd.Dir = cwd
	cmd.WaitDelay = 2 * time.Second
	configureCheck(cmd)
	var out, stderr tail
	cmd.Stdout = &out
	cmd.Stderr = &stderr
	err := cmd.Run()
	if ctx.Err() != nil {
		return -1, string(out), string(stderr), ctx.Err()
	}
	code := cmd.ProcessState.ExitCode()
	// A successful shell can still leave an output pipe open. Never
	// interpret an I/O failure as permission to run the worker again.
	if code == 0 && err != nil {
		code = -1
	}
	return code, string(out), string(stderr), err
}
