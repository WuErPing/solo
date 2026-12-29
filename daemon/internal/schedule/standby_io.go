package schedule

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"time"

	"github.com/WuErPing/solo/daemon/internal/automation"
)

var errStandbyBusy = errors.New("standby coordination in progress; try again")

// A network filesystem can block inside open/read/rename even with nonblocking
// flock. Allow at most one outstanding filesystem operation per binding. Keep
// the transaction callback on the caller's goroutine: an abandoned read cannot
// later publish a stale snapshot, acquire a project slot or change the store.
func (b *standbyBinding) exchange(ctx context.Context, spool automation.StandbySpool, fn func([]byte) ([]byte, error)) error {
	if !b.ioBusy.CompareAndSwap(false, true) {
		return errStandbyBusy
	}
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	transport := spool.Update
	if b.transport != nil {
		transport = b.transport
	}
	type response struct {
		data []byte
		err  error
	}
	read := make(chan []byte)
	commit := make(chan response)
	done := make(chan error, 1)
	go func() {
		err := transport(func(data []byte) ([]byte, error) {
			select {
			case read <- data:
			case <-ctx.Done():
				return nil, ctx.Err()
			}
			select {
			case next := <-commit:
				return next.data, next.err
			case <-ctx.Done():
				return nil, ctx.Err()
			}
		})
		b.ioBusy.Store(false)
		done <- err
	}()
	select {
	case err := <-done:
		return err
	case <-ctx.Done():
		return ctx.Err()
	case data := <-read:
		if err := ctx.Err(); err != nil {
			return err
		}
		next, err := fn(data)
		if ctx.Err() != nil {
			return ctx.Err()
		}
		select {
		case commit <- response{data: next, err: err}:
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	select {
	case err := <-done:
		return err
	case <-ctx.Done():
		return ctx.Err()
	}
}

// Local mutators enter with their own store locked. Never wait for the shared
// volume while holding it. A per-binding guard fences concurrent edits, sync
// and imports for this task; unrelated jobs continue through the store.
func (b *standbyBinding) outside(lock sync.Locker, fn func() error) error {
	if b == nil {
		return nil
	}
	if !b.gate.TryLock() {
		return errStandbyBusy
	}
	defer b.gate.Unlock()
	lock.Unlock()
	defer lock.Lock()
	return fn()
}

func (b *standbyBinding) withdrawLocked(lock sync.Locker) error {
	if b == nil {
		return nil
	}
	return b.outside(lock, b.withdraw)
}

// PauseStandby fences outstanding primary offers after local admission was
// paused. Accepted work keeps its owner. If the remote acknowledgement cannot
// be confirmed, surface that fact and let normal polling retry.
func (st *Store) PauseStandby(ctx context.Context) error {
	errs := make(chan error, len(st.Ideas.standby))
	pending := 0
	for _, b := range st.Ideas.standby {
		if b.host != b.Primary {
			continue
		}
		pending++
		go func() {
			err := b.pause(ctx)
			if err != nil {
				err = fmt.Errorf("%s: %w", b.Task, err)
			}
			errs <- err
		}()
	}
	var result error
	for range pending {
		select {
		case err := <-errs:
			result = errors.Join(result, err)
		case <-ctx.Done():
			return errors.Join(result, ctx.Err())
		}
	}
	return result
}

func (b *standbyBinding) pause(ctx context.Context) error {
	if !b.gate.TryLock() {
		return errStandbyBusy
	}
	defer b.gate.Unlock()
	var snapshot standbyOffer
	err := b.updateContext(ctx, func(o *standbyOffer) (bool, error) {
		o.Hold = true
		snapshot = *o
		return true, nil
	})
	if err == nil {
		b.current.Store(&snapshot)
	}
	return err
}

// A local pause is not an acknowledgement from the shared coordinator.
// Keep showing the warning across reconnects until every primary offer is fenced.
func (st *Store) StandbyUnconfirmed() bool {
	for _, b := range st.Ideas.standby {
		if b.host != b.Primary {
			continue
		}
		o := b.current.Load()
		if o == nil || (!o.Hold && o.Due != "") {
			return true
		}
	}
	return false
}
