// Package automation shares execution guards between scheduled tasks and legacy loops.
package automation

import (
	"context"
	"path/filepath"
	"sync"
)

// Projects gives one automated writer at a time access to a working directory.
// The map lives on the daemon, not on a client connection.
type Projects struct {
	mu   sync.Mutex
	busy map[string]chan struct{}
}

func (p *Projects) acquire(dir string) (func(), <-chan struct{}) {
	if p == nil {
		return func() {}, nil
	}
	if abs, err := filepath.Abs(dir); err == nil {
		dir = abs
	}
	if resolved, err := filepath.EvalSymlinks(dir); err == nil {
		dir = resolved
	}
	dir = filepath.Clean(dir)
	p.mu.Lock()
	defer p.mu.Unlock()
	if done := p.busy[dir]; done != nil {
		return nil, done
	}
	if p.busy == nil {
		p.busy = make(map[string]chan struct{})
	}
	done := make(chan struct{})
	p.busy[dir] = done
	return func() { p.mu.Lock(); delete(p.busy, dir); close(done); p.mu.Unlock() }, nil
}

func (p *Projects) Try(dir string) (func(), bool) {
	release, _ := p.acquire(dir)
	return release, release != nil
}

func (p *Projects) Wait(ctx context.Context, dir string) (func(), error) {
	for {
		release, done := p.acquire(dir)
		if release != nil {
			return release, nil
		}
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-done:
		}
	}
}
