//go:build darwin || linux

package taskdb

import (
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"syscall"
)

// The daemon and offline tools lock a stable sibling of the database.
// SQLite alone cannot protect the interval when a restore replaces its inode.
func ownerLock(home string, _ bool) (func(), error) {
	f, err := os.OpenFile(filepath.Join(home, "tasks.db.lock"), os.O_RDWR|os.O_CREATE|syscall.O_NOFOLLOW, 0600)
	if err != nil {
		return nil, err
	}
	if err = tryExclusive(f); err != nil {
		_ = f.Close()
		return nil, fmt.Errorf("task storage already in use: %w", err)
	}
	return sync.OnceFunc(func() { _ = f.Close() }), nil
}

func tryExclusive(f *os.File) error {
	return syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB)
}
